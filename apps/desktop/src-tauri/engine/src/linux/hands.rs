//! Moves the pointer and presses keys through the extension the X server has for it.
use super::{
    keyboard::Keyboard,
    link::{Link, GONE},
    lock::SessionLock,
};
use crate::{
    action::{keystrokes, together, Button, Held, Key, ManualInput, Modifier, Step, Stroke},
    desktop::{Aim, Goal, Refusal, Source, Target, LUME_IN_FRONT},
    share::Permit,
};
use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    thread,
    time::Duration,
};
use x11rb::{
    protocol::{
        xkb::{ConnectionExt as _, Group, ID},
        xproto::{self, ConnectionExt as _, ModMask},
        xtest::ConnectionExt as _,
    },
    wrapper::ConnectionExt as _,
    CURRENT_TIME,
};

/// Letters sent at once. Between one group and the next there is time to stop.
const GROUP: usize = 24;
const BREATH: Duration = Duration::from_millis(4);
/// Window managers that show a list with Alt and Tab miss the end of the combination when it comes sooner.
/// Short enough to spend it with the permission locked.
const CHORD: Duration = Duration::from_millis(20);

pub(super) struct Hands {
    pub link: Link,
    lock: Arc<SessionLock>,
    keyboard: Mutex<Keyboard>,
    /// Apart from the keyboard, so letting go never waits for something being written.
    holds: Mutex<Holds>,
}
#[derive(Clone, Default)]
struct Holds {
    control: Option<u8>,
    shift: Option<u8>,
    alt: Option<u8>,
    meta: Option<u8>,
    third: Option<u8>,
    /// Logical buttons 1, 2 and 3, for people who swap them.
    buttons: [u8; 3],
}
impl Holds {
    fn modifier(&self, modifier: Modifier) -> Option<u8> {
        match modifier {
            Modifier::Control => self.control,
            Modifier::Shift => self.shift,
            Modifier::Alt => self.alt,
            Modifier::Meta => self.meta,
        }
    }
    fn button(&self, button: Button) -> u8 {
        self.buttons[match button {
            Button::Left => 0,
            Button::Middle => 1,
            Button::Right => 2,
        }]
    }
}

/// Where there is no window.
const DESKTOP: Target = Target(0);
fn target(window: xproto::Window) -> Target {
    Target(window.into())
}

fn open<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Hands {
    pub fn new(link: Link, lock: Arc<SessionLock>) -> Result<Self, String> {
        let version = link.x.xtest_get_version(2, 2).map_err(|_| GONE)?;
        version
            .reply()
            .map_err(|_| "Mouse and keyboard unavailable")?;
        // Some desktops stop listening to everybody else while a window is being moved, and only the
        // button that started it can end that.
        link.x.xtest_grab_control(true).map_err(|_| GONE)?;
        if let Ok(cookie) = link.x.xkb_use_extension(1, 0) {
            let _ = cookie.reply();
        }
        let hands = Self {
            link,
            lock,
            keyboard: Mutex::default(),
            holds: Mutex::default(),
        };
        hands.learn_holds()?;
        Ok(hands)
    }

    /// Never while something is pressed, which has to be released with the same keys.
    fn learn_holds(&self) -> Result<(), String> {
        let mut keyboard = open(&self.keyboard);
        keyboard.load(&self.link)?;
        let mapping = self.link.x.get_pointer_mapping().ok();
        let mapping = mapping.and_then(|cookie| cookie.reply().ok());
        let physical = |logical: u8| {
            let map = mapping.as_ref().map(|m| m.map.as_slice()).unwrap_or(&[]);
            let place = map.iter().position(|button| *button == logical);
            place.map_or(logical, |place| place as u8 + 1)
        };
        *open(&self.holds) = Holds {
            control: keyboard.modifier(Modifier::Control),
            shift: keyboard.modifier(Modifier::Shift),
            alt: keyboard.modifier(Modifier::Alt),
            meta: keyboard.modifier(Modifier::Meta),
            third: keyboard.third(),
            buttons: [physical(1), physical(2), physical(3)],
        };
        Ok(())
    }

    pub fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal> {
        if self.lock.is_locked() && !action.lets_go() {
            return Err(Refusal::Ignored);
        }
        if !matches!(action, ManualInput::Move { .. }) && !permit.is_pressing()? {
            self.learn_holds()?;
        }
        if let Some(text) = action.text() {
            return self.write(aim, &keystrokes(text), permit);
        }
        let mut goal = Goal::default();
        if action.uses_keyboard() {
            goal.keyboard = Some(self.keyboard_goes_to(aim.source)?);
        }
        if let Some(fraction) = action.point() {
            let bounds = match aim.source {
                Source::Display { id } => self.link.monitor(id),
                Source::Window { id, .. } => self.link.bounds(id).map(|(bounds, _)| bounds),
            };
            if let Some(bounds) = bounds.filter(|bounds| bounds.size() == aim.size) {
                let place = bounds.at(fraction)?;
                goal.pointer = self
                    .may_touch(aim.source, place, permit.continues_drag()?)
                    .map(|under| (place, under));
            }
            if goal.pointer.is_none() && !action.lets_go() {
                return Err(Refusal::Ignored);
            }
        }
        let stroke = match action.key() {
            Some(key) => {
                let mut keyboard = open(&self.keyboard);
                keyboard.strokes(&self.link, &[key.unshifted()])?.0.pop()
            }
            None => None,
        };
        let point = goal.pointer.map(|(point, _)| point);
        permit.post(goal, stroke, |steps| self.post(steps, point, stroke))
    }

    /// What would receive the action, when it is allowed there.
    fn may_touch(&self, source: Source, point: (i32, i32), dragging: bool) -> Option<Target> {
        let under = self.link.window_at(point)?;
        let shared = match source {
            // Once a button is down everything goes to the window where it was pressed.
            Source::Window { id, .. } if !dragging => {
                under.is_some() && self.link.in_front(id) && self.link.top(id) == under
            }
            _ => true,
        };
        let lume = under.is_some_and(|under| self.link.is_lume(under));
        (shared && !lume).then_some(under.map_or(DESKTOP, target))
    }
    pub fn target(&self, point: Option<(i32, i32)>) -> Option<Target> {
        match point {
            Some(point) => Some(self.link.window_at(point)?.map_or(DESKTOP, target)),
            None => self.link.focused().map(target),
        }
    }
    /// The window that would receive the keys, when it is allowed there.
    fn keyboard_goes_to(&self, source: Source) -> Result<Target, Refusal> {
        let focused = self.link.focused().ok_or(Refusal::Ignored)?;
        // It can be in another monitor, out of what is shared.
        if self.link.is_lume(focused) {
            return Err(LUME_IN_FRONT.into());
        }
        // What is written has to be seen by who writes it.
        let seen = match source {
            Source::Display { id } => self.link.is_written_in(focused, id),
            Source::Window { id, .. } => {
                self.link.in_front(id) && self.link.top(id) == Some(focused)
            }
        };
        seen.then_some(target(focused)).ok_or(Refusal::Ignored)
    }

    fn write(&self, aim: Aim, keys: &[Key], permit: &Permit) -> Result<(), Refusal> {
        // The letters that need a key of their own have it from the beginning. Programs learn them better
        // while the first ones arrive.
        open(&self.keyboard).strokes(&self.link, keys)?;
        let mut rest = keys;
        while !rest.is_empty() {
            let group = together(rest, GROUP);
            let (strokes, capitals) = open(&self.keyboard).strokes(&self.link, group)?;
            if self.lock.is_locked() {
                return Err(Refusal::Ignored);
            }
            let keyboard = Some(self.keyboard_goes_to(aim.source)?);
            let goal = Goal {
                keyboard,
                ..Goal::default()
            };
            permit.send(goal, &strokes, || {
                let holds = open(&self.holds).clone();
                if capitals {
                    self.lock_capitals(false)?;
                }
                for stroke in &strokes {
                    self.stroke(&holds, *stroke, true)?;
                    self.stroke(&holds, *stroke, false)?;
                }
                if capitals {
                    self.lock_capitals(true)?;
                }
                self.finish()
            })?;
            let done;
            (done, rest) = rest.split_at(strokes.len());
            if !rest.is_empty() {
                permit.rest(done.last(), BREATH);
            }
        }
        Ok(())
    }

    fn lock_capitals(&self, locked: bool) -> Result<(), Refusal> {
        let nothing = ModMask::from(0u16);
        let lock = if locked { ModMask::LOCK } else { nothing };
        self.link
            .x
            .xkb_latch_lock_state(
                ID::USE_CORE_KBD.into(),
                ModMask::LOCK,
                lock,
                false,
                Group::M1,
                nothing,
                false,
                0,
            )
            .map_err(|_| GONE)?;
        Ok(())
    }
    fn fake(&self, kind: u8, detail: u8, (x, y): (i32, i32)) -> Result<(), Refusal> {
        let root = self.link.root();
        self.link
            .x
            .xtest_fake_input(kind, detail, CURRENT_TIME, root, x as i16, y as i16, 0)
            .map_err(|_| GONE)?;
        Ok(())
    }
    fn button(&self, number: u8, down: bool) -> Result<(), Refusal> {
        let kind = if down {
            xproto::BUTTON_PRESS_EVENT
        } else {
            xproto::BUTTON_RELEASE_EVENT
        };
        self.fake(kind, number, (0, 0))
    }
    fn key(&self, code: Option<u8>, down: bool) -> Result<(), Refusal> {
        let kind = if down {
            xproto::KEY_PRESS_EVENT
        } else {
            xproto::KEY_RELEASE_EVENT
        };
        code.map_or(Ok(()), |code| self.fake(kind, code, (0, 0)))
    }
    fn stroke(&self, holds: &Holds, stroke: Stroke, down: bool) -> Result<(), Refusal> {
        let shift = holds.shift.filter(|_| stroke.shift);
        let third = holds.third.filter(|_| stroke.third);
        let code = Some(stroke.code as u8);
        if down {
            self.key(shift, true)?;
            self.key(third, true)?;
            self.key(code, true)
        } else {
            self.key(code, false)?;
            self.key(third, false)?;
            self.key(shift, false)
        }
    }
    /// Whoever asked finds it done, not on its way. Only the server has to answer.
    fn finish(&self) -> Result<(), Refusal> {
        self.link.x.sync().map_err(|_| GONE.into())
    }

    fn post(
        &self,
        steps: &[Step],
        point: Option<(i32, i32)>,
        stroke: Option<Stroke>,
    ) -> Result<(), Refusal> {
        let holds = open(&self.holds).clone();
        for step in steps {
            match *step {
                Step::Point => {
                    if let Some(point) = point {
                        self.fake(xproto::MOTION_NOTIFY_EVENT, 0, point)?;
                    }
                }
                Step::Button(button, down) => self.button(holds.button(button), down)?,
                Step::Modifier(modifier, down) => self.key(holds.modifier(modifier), down)?,
                Step::Wheel(dx, dy) => {
                    for (turns, button) in [(-dy, 4), (dy, 5), (-dx, 6), (dx, 7)] {
                        for _ in 0..turns {
                            self.button(button, true)?;
                            self.button(button, false)?;
                        }
                    }
                }
                Step::Key(_, down) => {
                    if let Some(stroke) = stroke {
                        self.stroke(&holds, stroke, down)?;
                    }
                    if down && steps.len() > 2 {
                        self.finish()?;
                        thread::sleep(CHORD);
                    }
                }
            }
        }
        self.finish()
    }

    pub fn let_go(&self, held: &Held) {
        let holds = open(&self.holds).clone();
        for button in &held.buttons {
            let _ = self.button(holds.button(*button), false);
        }
        for modifier in &held.modifiers {
            let _ = self.key(holds.modifier(*modifier), false);
        }
        let _ = self.finish();
    }
}

impl Drop for Hands {
    fn drop(&mut self) {
        open(&self.keyboard).give_back(&self.link);
    }
}
