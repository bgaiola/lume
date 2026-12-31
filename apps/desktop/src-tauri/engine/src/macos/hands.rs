//! Moves the pointer and presses keys the way a mouse and a keyboard do.
//!
//! The mouse goes through the session, like the one of the person, because the Dock and the menus do not
//! listen to anything else. Keys go straight to the program they were meant for, so what comes to the
//! front meanwhile never receives them. Only what belongs to the system, like Command and Tab, goes
//! through the session too.
use super::{
    access::{Questions, DIGESTION, PATIENCE},
    keyboard::{self, Keyboard},
    screen::{self, Front, Standing},
};
use crate::{
    action::{keystrokes, together, Button, Held, Key, ManualInput, Modifier, Step, Stroke},
    desktop::{Aim, Goal, Refusal, Source, Target, LUME_IN_FRONT},
    share::Permit,
    shortcuts::Platform,
};
use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSEvent, NSEventMask};
use objc2_core_foundation::{CFRetained, CGPoint};
use objc2_core_graphics::{
    CGEvent, CGEventField, CGEventFilterMask, CGEventFlags, CGEventSource, CGEventSourceStateID,
    CGEventSuppressionState, CGEventTapLocation, CGEventType, CGMouseButton, CGScrollEventUnit,
};
use std::{
    ptr::NonNull,
    sync::{Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

/// Letters sent at once. Between one group and the next there is time to stop.
const GROUP: usize = 12;
const BREATH: Duration = Duration::from_millis(6);
/// What a wheel with notches moves with each one.
const LINES: i32 = 3;
/// Two clicks further apart than this are never a double click.
const NEAR: f64 = 4.0;
/// Goes in everything Lume sends, so its own window can ignore it.
const MARK: i64 = 0x4C55_4D45;

const UNAVAILABLE: &str = "Mouse and keyboard unavailable";

type Event = CFRetained<CGEvent>;

pub(super) struct Hands {
    owner: i32,
    questions: Questions,
    keyboard: Mutex<Keyboard>,
    /// Apart from the keyboard, so letting go never waits for something being written.
    mouse: Mutex<Mouse>,
}

/// Where the keys go.
#[derive(Clone, Copy)]
enum Road {
    Session,
    Program(i32),
}
impl Road {
    fn send(self, event: &CGEvent) {
        match self {
            Self::Session => CGEvent::post(CGEventTapLocation::SessionEventTap, Some(event)),
            Self::Program(pid) => CGEvent::post_to_pid(pid, Some(event)),
        }
    }
}

fn open<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Hands {
    pub fn new(owner: i32) -> Self {
        Self {
            owner,
            questions: Questions::default(),
            keyboard: Mutex::default(),
            mouse: Mutex::default(),
        }
    }

    pub fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal> {
        let only_passes = matches!(action, ManualInput::Move { .. } | ManualInput::Up { .. });
        if (screen::is_secure() && !action.lets_go()) || (keyboard::is_private() && !only_passes) {
            return Err(Refusal::Ignored);
        }
        if let Some(text) = action.text() {
            return self.write(aim.source, &keystrokes(text), permit);
        }
        let (mut key, mut goal) = (None, Goal::default());
        if action.uses_keyboard() {
            let front = self.keyboard_goes_to(aim.source, PATIENCE)?;
            goal.keyboard = Some(front.target());
            if let Some(wanted) = action.key() {
                let mut keyboard = open(&self.keyboard);
                keyboard.refresh();
                // This keyboard may not have it.
                let stroke = keyboard.find(wanted.unshifted()).ok_or(Refusal::Ignored)?;
                let system = action.belongs_to_system(Platform::MacOs, &[], &[stroke]);
                let road = if system {
                    Road::Session
                } else {
                    Road::Program(front.pid)
                };
                key = Some((stroke, road));
            }
        }
        if let Some(fraction) = action.point() {
            let bounds = match aim.source {
                Source::Display { id } => screen::display(id),
                Source::Window { id, .. } => screen::window(id).map(|window| window.bounds),
            };
            if let Some(bounds) = bounds.filter(|bounds| bounds.size() == aim.size) {
                let place = bounds.at(fraction)?;
                let under = if permit.continues_drag()? {
                    self.may_pass(place)
                } else {
                    self.may_touch(aim.source, place, !only_passes)?
                };
                goal.pointer = under.map(|under| (place, under));
            }
            if goal.pointer.is_none() && !action.lets_go() {
                return Err(Refusal::Ignored);
            }
        }
        let point = goal.pointer.map(|(point, _)| point);
        permit.post(goal, key.map(|(stroke, _)| stroke), |steps| {
            open(&self.mouse).post(steps, point, key)
        })
    }

    /// The window that would receive the action, when it is allowed there.
    fn may_touch(
        &self,
        source: Source,
        place: (i32, i32),
        presses: bool,
    ) -> Result<Option<Target>, Refusal> {
        let window = screen::window_at(place).and_then(screen::window);
        let shared = |window: &screen::Row| match source {
            Source::Display { .. } => true,
            Source::Window { id, .. } => window.number == id && screen::is_in_front(window),
        };
        let Some(window) = window.filter(shared) else {
            return Ok(None);
        };
        let Some(program) = screen::program_of(&window, self.owner) else {
            return Ok(None);
        };
        if presses {
            self.questions.may_press(program, place)?;
        }
        Ok(Some(Target(window.number.into())))
    }
    /// The same while something is being dragged, which can go over almost anything.
    fn may_pass(&self, place: (i32, i32)) -> Option<Target> {
        let window = screen::window_at(place).and_then(screen::window)?;
        screen::can_pass(&window, self.owner).then(|| Target(window.number.into()))
    }

    /// The program that would receive the keys, when it is allowed there.
    fn keyboard_goes_to(&self, source: Source, patience: Duration) -> Result<Front, Refusal> {
        let screens = screen::screens();
        let front = screen::in_front(&screens).ok_or(Refusal::Ignored)?;
        match screen::standing(front.pid, self.owner) {
            // It can be in another monitor, out of what is shared.
            Standing::Lume => return Err(LUME_IN_FRONT.into()),
            // What is written has to be seen by who writes it.
            Standing::Application if front.is_seen(source, &screens) => {}
            _ => return Err(Refusal::Ignored),
        }
        self.questions
            .may_type(&front, source, &screens, patience)?;
        Ok(front)
    }

    fn write(&self, source: Source, keys: &[Key], permit: &Permit) -> Result<(), Refusal> {
        let events = source_of_events()?;
        open(&self.keyboard).refresh();
        let mut rest = keys;
        let mut asked: Option<Front> = None;
        let mut patience = PATIENCE;
        while !rest.is_empty() {
            let group;
            (group, rest) = rest.split_at(together(rest, GROUP).len());
            if screen::is_secure() || keyboard::is_private() {
                return Err(Refusal::Ignored);
            }
            // Asking a program takes a while, and only an Enter or a Tab can take the keyboard elsewhere.
            // The one that is kept has answered everything.
            let front = match asked.take() {
                Some(front) => front,
                None => self.keyboard_goes_to(source, patience)?,
            };
            patience = DIGESTION;
            let mut strokes = Vec::new();
            let mut sent = Vec::with_capacity(group.len() * 2);
            for key in group {
                let keyboard = open(&self.keyboard);
                match key {
                    Key::Named(_) => {
                        let stroke = keyboard.find(*key).ok_or(Refusal::Ignored)?;
                        strokes.push(stroke);
                        for down in [true, false] {
                            sent.push(press(&events, stroke, down, CGEventFlags::empty())?);
                        }
                    }
                    Key::Character(letter) => {
                        let stroke = keyboard.direct(*letter);
                        for down in [true, false] {
                            sent.push(letter_event(&events, *letter, stroke, down)?);
                        }
                    }
                }
            }
            let goal = Goal {
                keyboard: Some(front.target()),
                ..Goal::default()
            };
            permit.send(goal, &strokes, || {
                let road = Road::Program(front.pid);
                sent.iter().for_each(|event| road.send(event));
                Ok(())
            })?;
            if !matches!(group.last(), Some(Key::Named(_))) {
                asked = Some(front);
            }
            if !rest.is_empty() {
                permit.rest(group.last(), BREATH);
            }
        }
        Ok(())
    }

    pub fn let_go(&self, held: &Held) {
        open(&self.mouse).let_go(held);
    }
}

/// What everything Lume sends comes from. It never stops the mouse of the person.
fn source_of_events() -> Result<CFRetained<CGEventSource>, Refusal> {
    let source = CGEventSource::new(CGEventSourceStateID::Private).ok_or(UNAVAILABLE)?;
    let everything = CGEventFilterMask::PermitLocalMouseEvents
        | CGEventFilterMask::PermitLocalKeyboardEvents
        | CGEventFilterMask::PermitSystemDefinedEvents;
    for state in [
        CGEventSuppressionState::EventSuppressionStateSuppressionInterval,
        CGEventSuppressionState::EventSuppressionStateRemoteMouseDrag,
    ] {
        CGEventSource::set_local_events_filter_during_suppression_state(
            Some(&source),
            everything,
            state,
        );
    }
    CGEventSource::set_local_events_suppression_interval(Some(&source), 0.0);
    CGEventSource::set_user_data(Some(&source), MARK);
    Ok(source)
}

/// The bits of each modifier: the one that programs read, and the one of the key on the left.
fn flags(modifier: Modifier) -> (u16, CGEventFlags) {
    let (code, flag, left) = match modifier {
        Modifier::Control => (keyboard::CONTROL, CGEventFlags::MaskControl, 0x01),
        Modifier::Shift => (keyboard::SHIFT, CGEventFlags::MaskShift, 0x02),
        Modifier::Meta => (keyboard::COMMAND, CGEventFlags::MaskCommand, 0x08),
        Modifier::Alt => (keyboard::OPTION, CGEventFlags::MaskAlternate, 0x20),
    };
    (code, flag | CGEventFlags::from_bits_retain(left))
}

fn press(
    source: &CGEventSource,
    stroke: Stroke,
    down: bool,
    mut held: CGEventFlags,
) -> Result<Event, Refusal> {
    let event = CGEvent::new_keyboard_event(Some(source), stroke.code, down).ok_or(UNAVAILABLE)?;
    let (arrow, special) = keyboard::nature(stroke.code);
    for (needed, flag) in [
        (stroke.shift, CGEventFlags::MaskShift),
        (stroke.third, CGEventFlags::MaskAlternate),
        (arrow, CGEventFlags::MaskNumericPad),
        (special, CGEventFlags::MaskSecondaryFn),
    ] {
        held.set(flag, needed || held.contains(flag));
    }
    CGEvent::set_flags(Some(&event), held);
    Ok(event)
}
/// The letter arrives as it is, whatever the language of the keyboard. The key is for programs that only
/// look at that.
fn letter_event(
    source: &CGEventSource,
    letter: char,
    stroke: Option<Stroke>,
    down: bool,
) -> Result<Event, Refusal> {
    let nothing = Stroke {
        code: 0,
        shift: false,
        third: false,
    };
    let event = press(
        source,
        stroke.unwrap_or(nothing),
        down,
        CGEventFlags::empty(),
    )?;
    let mut units = [0; 2];
    let units = letter.encode_utf16(&mut units);
    // SAFETY: the length is the one of `units`, which are copied.
    unsafe {
        CGEvent::keyboard_set_unicode_string(Some(&event), units.len() as _, units.as_ptr());
    }
    Ok(event)
}

/// What the mouse and the modifiers of Lume are doing.
struct Mouse {
    /// With how many clicks in a row it was pressed.
    down: Option<(Button, i64)>,
    /// Where Lume left it. The system takes a moment to say the same.
    place: Option<CGPoint>,
    held: CGEventFlags,
    clicks: Clicks,
}
impl Default for Mouse {
    fn default() -> Self {
        Self {
            down: None,
            place: None,
            held: CGEventFlags::empty(),
            clicks: Clicks::default(),
        }
    }
}
impl Mouse {
    fn post(
        &mut self,
        steps: &[Step],
        point: Option<(i32, i32)>,
        key: Option<(Stroke, Road)>,
    ) -> Result<(), Refusal> {
        let source = source_of_events()?;
        let mut place = CGEvent::location(CGEvent::new(None).as_deref());
        for step in steps {
            match *step {
                Step::Point => {
                    if let Some((x, y)) = point {
                        let to = CGPoint::new(x.into(), y.into());
                        // Letting go where it was pressed is a click, and not a drag.
                        if self.down.is_none() || self.place != Some(to) {
                            self.go(&source, place, to)?;
                        }
                        place = to;
                    }
                }
                Step::Button(button, down) => self.click(&source, button, down, place)?,
                // Between keys that go straight to a program, they are only said.
                Step::Modifier(modifier, down) => {
                    let really = !matches!(key, Some((_, Road::Program(_))));
                    self.hold(&source, modifier, down, really)?;
                }
                Step::Wheel(dx, dy) => self.turn(&source, dx, dy, place)?,
                Step::Key(_, down) => {
                    if let Some((stroke, road)) = key {
                        let event = press(&source, stroke, down, self.held)?;
                        road.send(&event);
                    }
                }
            }
        }
        Ok(())
    }

    fn send(&self, event: &CGEvent) {
        CGEvent::set_flags(Some(event), self.held);
        Road::Session.send(event);
    }
    fn go(&mut self, source: &CGEventSource, from: CGPoint, to: CGPoint) -> Result<(), Refusal> {
        let (kind, button) = match self.down.map(|(button, _)| button) {
            None => (CGEventType::MouseMoved, CGMouseButton::Left),
            Some(Button::Left) => (CGEventType::LeftMouseDragged, CGMouseButton::Left),
            Some(Button::Right) => (CGEventType::RightMouseDragged, CGMouseButton::Right),
            Some(Button::Middle) => (CGEventType::OtherMouseDragged, CGMouseButton::Center),
        };
        let event = CGEvent::new_mouse_event(Some(source), kind, to, button).ok_or(UNAVAILABLE)?;
        let clicks = self.down.map_or(0, |(_, clicks)| clicks);
        for (field, value) in [
            (CGEventField::MouseEventDeltaX, (to.x - from.x) as i64),
            (CGEventField::MouseEventDeltaY, (to.y - from.y) as i64),
            (CGEventField::MouseEventClickState, clicks),
        ] {
            CGEvent::set_integer_value_field(Some(&event), field, value);
        }
        self.send(&event);
        self.place = Some(to);
        Ok(())
    }
    fn click(
        &mut self,
        source: &CGEventSource,
        button: Button,
        down: bool,
        place: CGPoint,
    ) -> Result<(), Refusal> {
        let (kind, which) = match (button, down) {
            (Button::Left, true) => (CGEventType::LeftMouseDown, CGMouseButton::Left),
            (Button::Left, false) => (CGEventType::LeftMouseUp, CGMouseButton::Left),
            (Button::Right, true) => (CGEventType::RightMouseDown, CGMouseButton::Right),
            (Button::Right, false) => (CGEventType::RightMouseUp, CGMouseButton::Right),
            (Button::Middle, true) => (CGEventType::OtherMouseDown, CGMouseButton::Center),
            (Button::Middle, false) => (CGEventType::OtherMouseUp, CGMouseButton::Center),
        };
        let event =
            CGEvent::new_mouse_event(Some(source), kind, place, which).ok_or(UNAVAILABLE)?;
        let clicks = if down {
            let apart = Duration::from_secs_f64(NSEvent::doubleClickInterval().clamp(0.0, 5.0));
            self.clicks.count(button, place, Instant::now(), apart)
        } else {
            self.down.map_or(1, |(_, clicks)| clicks)
        };
        self.down = down.then_some((button, clicks));
        CGEvent::set_integer_value_field(Some(&event), CGEventField::MouseEventClickState, clicks);
        self.send(&event);
        Ok(())
    }
    fn turn(
        &self,
        source: &CGEventSource,
        dx: i32,
        dy: i32,
        place: CGPoint,
    ) -> Result<(), Refusal> {
        // Up and left are positive for the system.
        let notches = (0..dy.abs()).map(|_| (0, -dy.signum() * LINES));
        let sideways = (0..dx.abs()).map(|_| (-dx.signum() * LINES, 0));
        for (x, y) in notches.chain(sideways) {
            let unit = CGScrollEventUnit::Line;
            let event = CGEvent::new_scroll_wheel_event2(Some(source), unit, 2, y, x, 0);
            let event = event.ok_or(UNAVAILABLE)?;
            CGEvent::set_location(Some(&event), place);
            self.send(&event);
        }
        Ok(())
    }
    fn hold(
        &mut self,
        source: &CGEventSource,
        modifier: Modifier,
        down: bool,
        really: bool,
    ) -> Result<(), Refusal> {
        let (code, flag) = flags(modifier);
        self.held.set(flag, down);
        if really {
            let event = CGEvent::new_keyboard_event(Some(source), code, down).ok_or(UNAVAILABLE)?;
            self.send(&event);
        }
        Ok(())
    }

    fn let_go(&mut self, held: &Held) {
        let Ok(source) = source_of_events() else {
            return;
        };
        let place = CGEvent::location(CGEvent::new(None).as_deref());
        for button in &held.buttons {
            let _ = self.click(&source, *button, false, place);
        }
        for modifier in &held.modifiers {
            let _ = self.hold(&source, *modifier, false, true);
        }
        *self = Self::default();
    }
}

/// Programs read in each click how many there have been in a row.
#[derive(Default)]
struct Clicks(Option<(Button, CGPoint, Instant, i64)>);
impl Clicks {
    fn count(&mut self, button: Button, place: CGPoint, now: Instant, apart: Duration) -> i64 {
        let follows = |(before, at, when, _): &(Button, CGPoint, Instant, i64)| {
            *before == button
                && now.saturating_duration_since(*when) <= apart
                && (at.x - place.x).abs().max((at.y - place.y).abs()) <= NEAR
        };
        let clicks = self.0.filter(follows).map_or(1, |(.., clicks)| clicks + 1);
        self.0 = Some((button, place, now, clicks));
        clicks
    }
}

/// Makes this program deaf to what Lume sends. The engine never aims at its window. This is for what was
/// already on its way when the window came to the front.
pub fn keep_out(_: MainThreadMarker) {
    let listen = RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit gives an event that lives longer than this call.
        let sent = unsafe { event.as_ref() }.CGEvent();
        let mark = CGEvent::integer_value_field(sent.as_deref(), CGEventField::EventSourceUserData);
        if mark == MARK {
            std::ptr::null_mut()
        } else {
            event.as_ptr()
        }
    });
    // SAFETY: the answer is the event itself, or nothing for it to be dropped.
    let listening =
        unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::Any, &listen) };
    // For as long as the program runs.
    std::mem::forget(listening);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_quick_clicks_in_the_same_place_are_a_double_one() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let apart = Duration::from_millis(500);
        let place = CGPoint::new(100.0, 80.0);
        let mut clicks = Clicks::default();
        let mut press = |button, place, ms| clicks.count(button, place, at(ms), apart);
        assert_eq!(press(Button::Left, place, 0), 1);
        assert_eq!(press(Button::Left, CGPoint::new(102.0, 79.0), 200), 2);
        assert_eq!(press(Button::Left, place, 400), 3);
        assert_eq!(press(Button::Right, place, 500), 1);
        assert_eq!(press(Button::Left, place, 600), 1);
        assert_eq!(press(Button::Left, place, 1_200), 1);
        assert_eq!(press(Button::Left, CGPoint::new(110.0, 80.0), 1_300), 1);
    }

    #[test]
    fn keys_say_what_a_real_keyboard_would() {
        let source = source_of_events().unwrap();
        let stroke = |code, shift, third| Stroke { code, shift, third };
        let flags = |stroke, held| {
            let event = press(&source, stroke, true, held).unwrap();
            CGEvent::flags(Some(&event))
        };
        let nothing = CGEventFlags::empty();
        assert_eq!(flags(stroke(1, false, false), nothing), nothing);
        assert_eq!(
            flags(stroke(1, true, false), CGEventFlags::MaskCommand),
            CGEventFlags::MaskShift | CGEventFlags::MaskCommand
        );
        assert_eq!(
            flags(stroke(123, false, false), nothing),
            CGEventFlags::MaskNumericPad | CGEventFlags::MaskSecondaryFn
        );
        let event = letter_event(&source, 'ñ', None, true).unwrap();
        let mark = CGEvent::integer_value_field(Some(&event), CGEventField::EventSourceUserData);
        assert_eq!(mark, MARK);
    }
}
