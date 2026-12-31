//! Moves the pointer and presses keys the way a mouse and a keyboard do.
use super::{
    keyboard::{self, Found, EXTENDED},
    process,
    screen::{self, Screens},
};
use crate::{
    action::{keystrokes, together, touched, Button, Held, Key, ManualInput, Modifier, Step},
    desktop::{Aim, Goal, Rect, Refusal, Source, Target, LUME_IN_FRONT},
    share::Permit,
};
use std::{
    mem::size_of,
    sync::{Mutex, PoisonError},
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    System::Threading::{AttachThreadInput, GetCurrentThreadId},
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, GetKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE,
            KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP,
            KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
            MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
            MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
            MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY, VK_LBUTTON, VK_LCONTROL, VK_LMENU,
            VK_LSHIFT, VK_LWIN, VK_MBUTTON, VK_RBUTTON, VK_RMENU,
        },
        WindowsAndMessaging::{
            GetGUIThreadInfo, GetSystemMetrics, GetWindowThreadProcessId, SendMessageTimeoutW,
            SetForegroundWindow, GUITHREADINFO, SMTO_ABORTIFHUNG, SM_CXVIRTUALSCREEN,
            SM_CYVIRTUALSCREEN, SM_SWAPBUTTON, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WHEEL_DELTA,
        },
    },
};

/// Letters sent at once. Between one group and the next there is time to stop.
const GROUP: usize = 24;
const BREATH: Duration = Duration::from_millis(4);
/// The box of Notepad in Windows 11. When a word ends it looks at it, and what comes from the keyboard
/// meanwhile gets mixed, whoever sends it. The slower the computer, the longer that takes.
const NOTEPAD: &str = "RichEditD2DPT";
const EM_REPLACESEL: u32 = 0xC2;
/// A key that no keyboard has, and that programs do nothing with.
const SIGN: Found = held(VIRTUAL_KEY(0xE8), 0);
/// How long a program that is busy is waited for.
const PATIENCE: Duration = Duration::from_secs(1);
/// What the mouse takes to arrive. In Windows 10 it goes by a way of its own, and the keys that were let go of
/// behind it could arrive before.
const TURN: Duration = Duration::from_millis(4);

const ELEVATED: &str = "Elevated window";

pub(super) struct Hands {
    owner: u32,
    /// How far Lume can go.
    level: Option<u32>,
    screens: Mutex<Screens>,
}

impl Hands {
    pub fn new(owner: u32) -> Self {
        Self {
            owner,
            level: process::level(std::process::id()),
            screens: Mutex::default(),
        }
    }

    pub fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal> {
        if screen::is_secure() && !action.lets_go() {
            return Err(Refusal::Ignored);
        }
        let deaf = self.is_deaf();
        if deaf && !action.lets_go() {
            return Err(ELEVATED.into());
        }
        if let Some(text) = action.text() {
            return self.write(aim.source, &keystrokes(text), permit);
        }
        let (mut key, mut goal) = (None, Goal::default());
        if action.uses_keyboard() {
            let (window, _) = self.keyboard_goes_to(aim.source)?;
            goal.keyboard = Some(target(window));
            if let Some(wanted) = action.key() {
                let found = keyboard::find(wanted.unshifted(), keyboard::layout_of(window));
                // This keyboard does not have it.
                key = Some(found.ok_or(Refusal::Ignored)?);
            }
        }
        if let Some(fraction) = action.point() {
            let bounds = match aim.source {
                Source::Display { id } => self.monitor(id),
                Source::Window { id, .. } => {
                    screen::frame(screen::window(id)).map(|(_, seen)| seen)
                }
            };
            if let Some(bounds) = bounds.filter(|bounds| bounds.size() == aim.size) {
                let place = bounds.at(fraction)?;
                let under = self.may_touch(aim.source, place, permit.continues_drag()?);
                let only_passes =
                    matches!(action, ManualInput::Move { .. } | ManualInput::Up { .. });
                if under.is_some_and(|under| !only_passes && self.is_above(under)) {
                    return Err(ELEVATED.into());
                }
                goal.pointer = under.map(|under| (place, target(under)));
            }
            if goal.pointer.is_none() && !action.lets_go() {
                return Err(Refusal::Ignored);
            }
        }
        let point = goal.pointer.map(|(point, _)| point);
        permit.post(goal, key.map(|key| key.stroke), |steps| {
            if !deaf {
                let (steps, letting_go) = steps.split_at(up_to_the_mouse(steps));
                send(&inputs(steps, point, key))?;
                if !letting_go.is_empty() {
                    thread::sleep(TURN);
                    send(&inputs(letting_go, point, key))?;
                }
            }
            // What could not be let go of now is let go of as soon as it can be.
            if action.lets_go() && (deaf || !are_up(&touched(steps, false))) {
                return Err(ELEVATED.into());
            }
            Ok(())
        })
    }

    /// Nothing when it was unplugged, or while the arrangement of the monitors changes.
    fn monitor(&self, id: u32) -> Option<Rect> {
        let mut screens = self.screens.lock().unwrap_or_else(PoisonError::into_inner);
        let found = screens.find(id).ok().flatten();
        found.map(|(_, bounds)| bounds)
    }

    /// The window that would receive the action, when it is allowed there.
    fn may_touch(&self, source: Source, point: (i32, i32), dragging: bool) -> Option<HWND> {
        let under = screen::window_at(point)?;
        let shared = match source {
            // Once a button is down everything goes to the window where it was pressed.
            Source::Window { id, .. } if !dragging => {
                let window = screen::window(id);
                screen::root(under) == window && screen::is_in_front(window)
            }
            _ => true,
        };
        (shared && !screen::is_lume(under, self.owner)).then_some(under)
    }

    /// The window that would receive the keys, when it is allowed there, and which part of it.
    fn keyboard_goes_to(&self, source: Source) -> Result<(HWND, HWND), Refusal> {
        let front = screen::in_front().ok_or(Refusal::Ignored)?;
        // It can be in another monitor, out of what is shared.
        if screen::is_lume(front, self.owner) {
            return Err(LUME_IN_FRONT.into());
        }
        // What is written has to be seen by who writes it.
        let seen = match source {
            Source::Display { id } => {
                let monitor = self.monitor(id).ok_or(Refusal::Ignored)?;
                screen::is_seen(front, Some(&monitor))
            }
            Source::Window { id, .. } => front == screen::window(id) && screen::is_in_front(front),
        };
        if !seen {
            return Err(Refusal::Ignored);
        }
        if self.is_above(front) {
            return Err(ELEVATED.into());
        }
        let mut about = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        // SAFETY: only a question, about the window in front.
        let known = unsafe { GetGUIThreadInfo(0, &mut about) };
        let focus = about.hwndFocus;
        if known.is_err() || (!focus.is_invalid() && screen::is_lume(focus, self.owner)) {
            return Err(Refusal::Ignored);
        }
        Ok((front, focus))
    }

    /// Puts in front what the person was using before the window of Lume. Windows only lets the program in
    /// front do it.
    pub fn give_way(&self, source: Source) {
        if !screen::in_front().is_some_and(|front| screen::is_lume(front, self.owner)) {
            return;
        }
        let mut windows = screen::windows(self.owner).unwrap_or_default().into_iter();
        let before = match source {
            // A call or a note that floats above everything is not what they were working on.
            Source::Display { id } => self.monitor(id).and_then(|monitor| {
                windows
                    .filter(|window| window.bounds.touches(&monitor))
                    .min_by_key(|window| screen::floats(screen::window(window.id)))
            }),
            Source::Window { id, .. } => windows.find(|window| window.id == id),
        };
        let before = before.map(|window| screen::window(window.id));
        // In front of one that can go further, not even the pointer would move.
        if let Some(window) = before.filter(|window| !self.is_above(*window)) {
            // SAFETY: only asks for it. The system can say no, and then whoever writes is told.
            let _ = unsafe { SetForegroundWindow(window) };
        }
    }

    /// Whether a window belongs to a program that can go further than Lume.
    fn is_above(&self, window: HWND) -> bool {
        goes_further(process::level(screen::process_of(window)), self.level)
    }
    /// While one of those is in front, the system drops what Lume sends, wherever it was going, and not
    /// even the pointer moves.
    fn is_deaf(&self) -> bool {
        screen::in_front().is_some_and(|front| self.is_above(front))
    }

    fn write(&self, source: Source, keys: &[Key], permit: &Permit) -> Result<(), Refusal> {
        let mut rest = keys;
        while !rest.is_empty() {
            if screen::is_secure() {
                return Err(Refusal::Ignored);
            }
            let (window, focus) = self.keyboard_goes_to(source)?;
            let goal = Goal {
                keyboard: Some(target(window)),
                ..Goal::default()
            };
            // The wait takes nothing from whoever wants to stop. If it is too long, only what comes from the
            // keyboard keeps its turn.
            if screen::class(focus) == NOTEPAD {
                let sign = [true, false].map(|down| press(SIGN, down));
                if has_caught_up(focus, || permit.send(goal, &[], || send(&sign)))? {
                    return permit.send(goal, &[], || {
                        insert(focus, rest);
                        Ok(())
                    });
                }
            }
            let group;
            (group, rest) = rest.split_at(together(rest, GROUP).len());
            let layout = keyboard::layout_of(window);
            let mut inputs = Vec::with_capacity(group.len() * 2);
            let mut strokes = Vec::new();
            for key in group {
                match key {
                    // The letter arrives as it is, whatever the language of the keyboard.
                    Key::Character(letter) => {
                        for unit in letter.encode_utf16(&mut [0; 2]) {
                            inputs.extend([true, false].map(|down| unicode(*unit, down)));
                        }
                    }
                    Key::Named(_) => {
                        let found = keyboard::find(*key, layout).ok_or(Refusal::Ignored)?;
                        strokes.push(found.stroke);
                        inputs.extend([true, false].map(|down| press(found, down)));
                    }
                }
            }
            permit.send(goal, &strokes, || send(&inputs))?;
            if !rest.is_empty() {
                permit.rest(group.last(), BREATH);
            }
        }
        Ok(())
    }

    /// False while the secure screen or a program that can go further is in front.
    pub fn let_go(&self, held: &Held) -> bool {
        let buttons = held.buttons.iter().map(|button| click(*button, false));
        let modifiers = held.modifiers.iter().map(|m| press(modifier(*m), false));
        let inputs: Vec<_> = buttons.chain(modifiers).collect();
        !screen::is_secure() && !self.is_deaf() && send(&inputs).is_ok() && are_up(held)
    }
}

/// Leaves a text in a box as one change, in the place of what is selected there.
fn insert(focus: HWND, keys: &[Key]) {
    let mut text = Vec::with_capacity(keys.len() + 1);
    for key in keys {
        match key {
            Key::Character(letter) => text.extend_from_slice(letter.encode_utf16(&mut [0; 2])),
            Key::Named("Tab") => text.push(u16::from(b'\t')),
            Key::Named(_) => text.extend("\r\n".encode_utf16()),
        }
    }
    text.push(0);
    let place = LPARAM(text.as_ptr() as isize);
    let (how, patience) = (SMTO_ABORTIFHUNG, PATIENCE.as_millis() as u32);
    // SAFETY: a text that ends in zero, which stays where it is.
    let heard =
        unsafe { SendMessageTimeoutW(focus, EM_REPLACESEL, WPARAM(1), place, how, patience, None) };
    if heard.0 == 0 {
        // It may be reading it yet.
        std::mem::forget(text);
    }
}
/// Whether a program has already attended to everything that the mouse and the keyboard did before. What it is
/// told goes ahead of that. The sign waits its turn behind, and Windows takes note of it when it comes.
fn has_caught_up(
    window: HWND,
    send_the_sign: impl FnOnce() -> Result<(), Refusal>,
) -> Result<bool, Refusal> {
    let Some(beside) = Beside::the_program_of(window) else {
        return Ok(false);
    };
    let before = beside.noted();
    send_the_sign()?;
    let began = Instant::now();
    while beside.noted() == before {
        if began.elapsed() > PATIENCE {
            return Ok(false);
        }
        thread::sleep(Duration::from_millis(1));
    }
    Ok(true)
}

/// While it lives, this thread knows of the keyboard what the one of another program knows.
struct Beside {
    own: u32,
    other: u32,
}
impl Beside {
    fn the_program_of(window: HWND) -> Option<Self> {
        // SAFETY: only questions, and what `drop` undoes.
        unsafe {
            let own = GetCurrentThreadId();
            let other = GetWindowThreadProcessId(window, None);
            let together = AttachThreadInput(own, other, true);
            together.as_bool().then_some(Self { own, other })
        }
    }
    /// It changes each time that the sign arrives.
    fn noted(&self) -> i16 {
        // SAFETY: only a question.
        unsafe { GetKeyState(SIGN.name.0.into()) & 1 }
    }
}
impl Drop for Beside {
    fn drop(&mut self) {
        // SAFETY: undoes what was done when it began.
        let _ = unsafe { AttachThreadInput(self.own, self.other, false) };
    }
}

pub(super) fn target(window: HWND) -> Target {
    Target(window.0 as usize as u64)
}

/// All together, so nothing the person does falls in between.
fn send(inputs: &[INPUT]) -> Result<(), Refusal> {
    // SAFETY: the size is the one of each element.
    let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("Mouse and keyboard unavailable".into())
    }
}

/// A window that can go further than Lume swallows what it is sent, without saying so. Then what was
/// held is still down for everybody. The wait is short enough to spend it with the permission locked.
fn are_up(held: &Held) -> bool {
    let buttons = held.buttons.iter().map(|button| physical(*button));
    let modifiers = held.modifiers.iter().map(|which| modifier(*which).name);
    let keys: Vec<_> = buttons.chain(modifiers).collect();
    // SAFETY: only a question.
    let up = |key: &VIRTUAL_KEY| unsafe { GetAsyncKeyState(key.0.into()) } >= 0;
    (0..10).any(|attempt| {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(2));
        }
        keys.iter().all(up)
    })
}

/// How many steps there are until the last one of the mouse, or all of them.
fn up_to_the_mouse(steps: &[Step]) -> usize {
    let mouse = |step: &Step| matches!(step, Step::Button(..) | Step::Wheel(..));
    let last = steps.iter().rposition(mouse);
    last.map_or(steps.len(), |at| at + 1)
}

fn inputs(steps: &[Step], point: Option<(i32, i32)>, key: Option<Found>) -> Vec<INPUT> {
    let mut inputs = Vec::new();
    for step in steps {
        match *step {
            Step::Point => inputs.extend(point.map(go)),
            Step::Button(button, down) => inputs.push(click(button, down)),
            Step::Modifier(which, down) => inputs.push(press(modifier(which), down)),
            Step::Wheel(dx, dy) => {
                // Away from the person is positive for Windows, and it is up.
                for (turns, axis) in [(-dy, MOUSEEVENTF_WHEEL), (dx, MOUSEEVENTF_HWHEEL)] {
                    let notch = mouse(axis, turns.signum() * WHEEL_DELTA as i32, (0, 0));
                    inputs.extend((0..turns.abs()).map(|_| notch));
                }
            }
            Step::Key(_, down) => {
                let Some(key) = key else { continue };
                let mut chord = Vec::new();
                if key.stroke.third {
                    // What Alt Gr does: both at the same time.
                    chord.extend([modifier(Modifier::Control), ALT_GR]);
                }
                if key.stroke.shift {
                    chord.push(modifier(Modifier::Shift));
                }
                chord.push(key);
                if !down {
                    chord.reverse();
                }
                inputs.extend(chord.into_iter().map(|key| press(key, down)));
            }
        }
    }
    inputs
}

/// What cannot be asked does.
fn goes_further(level: Option<u32>, own: Option<u32>) -> bool {
    level.zip(own).is_none_or(|(level, own)| level > own)
}

fn mouse(what: MOUSE_EVENT_FLAGS, data: i32, (dx, dy): (i32, i32)) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data as u32,
                dwFlags: what,
                ..Default::default()
            },
        },
    }
}
/// Takes the pointer to a point of any monitor.
fn go((x, y): (i32, i32)) -> INPUT {
    // SAFETY: only questions.
    let [left, top, width, height] = unsafe {
        [
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        ]
    };
    let place = (along(x - left, width), along(y - top, height));
    let what = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    mouse(what, 0, place)
}
/// Windows divides everything the monitors take in 65536 parts. This one is the middle of the pixel.
fn along(pixel: i32, length: i32) -> i32 {
    let middle = (i64::from(pixel) * 2 + 1) * 32_768;
    (middle / i64::from(length.max(1))) as i32
}
/// Which button of the mouse it is. Left-handed people can have them changed.
fn physical(button: Button) -> VIRTUAL_KEY {
    // SAFETY: only a question.
    let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
    match button {
        Button::Middle => VK_MBUTTON,
        button if (button == Button::Left) != swapped => VK_LBUTTON,
        _ => VK_RBUTTON,
    }
}
fn click(button: Button, down: bool) -> INPUT {
    let what = match (physical(button), down) {
        (VK_LBUTTON, true) => MOUSEEVENTF_LEFTDOWN,
        (VK_LBUTTON, false) => MOUSEEVENTF_LEFTUP,
        (VK_RBUTTON, true) => MOUSEEVENTF_RIGHTDOWN,
        (VK_RBUTTON, false) => MOUSEEVENTF_RIGHTUP,
        (_, true) => MOUSEEVENTF_MIDDLEDOWN,
        (_, false) => MOUSEEVENTF_MIDDLEUP,
    };
    mouse(what, 0, (0, 0))
}

const fn held(name: VIRTUAL_KEY, code: u16) -> Found {
    Found {
        name,
        stroke: crate::action::Stroke {
            code,
            shift: false,
            third: false,
        },
    }
}
const ALT_GR: Found = held(VK_RMENU, EXTENDED | 0x38);
fn modifier(modifier: Modifier) -> Found {
    match modifier {
        Modifier::Control => held(VK_LCONTROL, 0x1D),
        Modifier::Shift => held(VK_LSHIFT, 0x2A),
        Modifier::Alt => held(VK_LMENU, 0x38),
        Modifier::Meta => held(VK_LWIN, EXTENDED | 0x5B),
    }
}
fn stroke(name: VIRTUAL_KEY, code: u16, mut what: KEYBD_EVENT_FLAGS, down: bool) -> INPUT {
    if !down {
        what |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: name,
                wScan: code,
                dwFlags: what,
                ..Default::default()
            },
        },
    }
}
fn press(key: Found, down: bool) -> INPUT {
    let code = key.stroke.code;
    let extended = if code & 0xFF00 == EXTENDED {
        KEYEVENTF_EXTENDEDKEY
    } else {
        KEYBD_EVENT_FLAGS(0)
    };
    stroke(key.name, code & 0xFF, extended, down)
}
fn unicode(unit: u16, down: bool) -> INPUT {
    stroke(VIRTUAL_KEY(0), unit, KEYEVENTF_UNICODE, down)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_cannot_be_asked_goes_further_than_lume() {
        let (user, administrator) = (Some(0x2000), Some(process::ADMINISTRATOR));
        assert!(!goes_further(user, user));
        assert!(!goes_further(user, administrator));
        assert!(goes_further(administrator, user));
        for (level, own) in [(None, administrator), (user, None), (None, None)] {
            assert!(goes_further(level, own));
        }
    }

    #[test]
    fn every_pixel_can_be_reached() {
        for length in [1, 800, 1920, 3840, 5760, 15360] {
            for pixel in 0..length {
                // What Windows does with it.
                let reached = i64::from(along(pixel, length)) * i64::from(length) / 65_536;
                assert_eq!(reached, i64::from(pixel), "{length}");
            }
        }
    }

    #[test]
    fn a_combination_presses_what_the_keyboard_needs_and_lets_go_in_reverse() {
        let find = |stroke| Found {
            name: VIRTUAL_KEY(0x32),
            stroke,
        };
        let at = find(crate::action::Stroke {
            code: 0x03,
            shift: false,
            third: true,
        });
        let action = ManualInput::Press {
            key: "@".into(),
            modifiers: vec![Modifier::Meta],
        };
        let (steps, _) = action.steps(&Held::default());
        let sent: Vec<_> = inputs(&steps, None, Some(at))
            .iter()
            .map(|input| {
                // SAFETY: every one of them is of the keyboard.
                let key = unsafe { input.Anonymous.ki };
                let down = key.dwFlags & KEYEVENTF_KEYUP == KEYBD_EVENT_FLAGS(0);
                (key.wVk, down)
            })
            .collect();
        let keys = [VK_LWIN, VK_LCONTROL, VK_RMENU, VIRTUAL_KEY(0x32)];
        let down = keys.iter().map(|key| (*key, true));
        let up = keys.iter().rev().map(|key| (*key, false));
        assert_eq!(sent, down.chain(up).collect::<Vec<_>>());
    }
}
