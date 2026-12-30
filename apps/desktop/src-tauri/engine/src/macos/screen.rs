//! Which monitors and windows there are, and whose they are. Everything here is a question to the system:
//! no other program has to answer, so it can be asked at any moment.
use super::on_main;
use crate::desktop::{Monitor, OpenWindow, Rect, Source, Target};
use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker};
use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication, NSScreen, NSWindow};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGPoint, CGRect,
};
use objc2_core_graphics::{
    kCGWindowAlpha, kCGWindowBounds, kCGWindowIsOnscreen, kCGWindowLayer, kCGWindowName,
    kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID, CGDisplayBounds,
    CGDisplayCopyDisplayMode, CGDisplayIsAsleep, CGDisplayMode, CGError, CGEvent,
    CGGetActiveDisplayList, CGMainDisplayID, CGRectMakeWithDictionaryRepresentation,
    CGSessionCopyCurrentDictionary, CGWindowListCopyWindowInfo,
    CGWindowListCreateDescriptionFromArray, CGWindowListOption,
};
use objc2_foundation::{ns_string, NSNumber};
use std::{
    collections::{HashMap, HashSet},
    ffi::{c_void, CStr},
    mem::transmute,
    ptr::null,
    sync::OnceLock,
};

type Entry = CFDictionary<CFString, CFType>;

/// The heights at which the system draws windows.
const ORDINARY: i32 = 0;
const DIALOG: i32 = 8;
const MENU_BAR: i32 = 24;
/// The highest title of a window, with its buttons.
const TITLE: i64 = 80;
/// What a camera takes at the top of the screen, where no window goes.
const CAMERA: i64 = 48;
const WINDOW_SERVER: &str = "Window Server";

/// Where permissions, passwords and accounts are. Whatever begins like one of these.
const PROTECTED: [&str; 12] = [
    "app.lume.desktop",
    "com.apple.systempreferences",
    "com.apple.systemsettings",
    "com.apple.securityagent",
    "com.apple.securityui",
    "com.apple.authorization",
    "com.apple.loginwindow",
    "com.apple.localauthentication",
    "com.apple.installer",
    "com.apple.keychainaccess",
    "com.apple.passwords",
    "com.apple.security.keychainaccess",
];
const DOCK: &str = "/System/Library/CoreServices/Dock.app/";
/// The windows to open and save files are drawn by a program of the system for the one that asks.
const FILE_PANELS: &str = "/com.apple.appkit.xpc.openAndSavePanelService.xpc/";
const SYSTEM: &str = "/System/Library/";

pub(super) fn rect(from: CGRect) -> Rect {
    Rect {
        x: from.origin.x.round() as i32,
        y: from.origin.y.round() as i32,
        width: from.size.width.round() as u32,
        height: from.size.height.round() as u32,
    }
}

/// Whether the person is not looking at their session: it is locked, there is another in front, or the
/// monitor is off. Not knowing counts as one of those.
pub(super) fn is_secure() -> bool {
    let Some(session) = CGSessionCopyCurrentDictionary() else {
        return true;
    };
    // SAFETY: every key is a text.
    let session = unsafe { CFRetained::cast_unchecked::<Entry>(session) };
    let says = |what: &'static str| {
        let answer = session.get(&CFString::from_static_str(what))?;
        flag(&answer)
    };
    says("CGSSessionScreenIsLocked") == Some(true)
        || says("kCGSSessionOnConsoleKey") != Some(true)
        || CGDisplayIsAsleep(CGMainDisplayID())
}
fn flag(value: &CFType) -> Option<bool> {
    let number = || value.downcast_ref::<CFNumber>()?.as_i32();
    let known = value.downcast_ref::<CFBoolean>().map(CFBoolean::as_bool);
    known.or_else(|| number().map(|number| number != 0))
}

pub(super) fn pointer() -> Option<(i32, i32)> {
    let place = CGEvent::location(CGEvent::new(None).as_deref());
    Some((place.x.floor() as i32, place.y.floor() as i32))
}

fn displays() -> Vec<u32> {
    let mut found = [0; 32];
    let mut count = 0;
    // SAFETY: there is room for as many as it says.
    let known =
        unsafe { CGGetActiveDisplayList(found.len() as u32, found.as_mut_ptr(), &mut count) };
    if known != CGError::Success {
        return Vec::new();
    }
    found[..count as usize].to_vec()
}
/// Where each monitor is.
pub(super) fn screens() -> Vec<(u32, Rect)> {
    let place = |id| (id, rect(CGDisplayBounds(id)));
    displays().into_iter().map(place).collect()
}
pub(super) fn monitors() -> Vec<Monitor> {
    let names = on_main(names).unwrap_or_default();
    let main = CGMainDisplayID();
    let monitor = |(id, bounds)| Monitor {
        id,
        name: names.get(&id).cloned().unwrap_or_default(),
        bounds,
        primary: id == main,
    };
    screens().into_iter().map(monitor).collect()
}
/// Nothing when it was unplugged.
pub(super) fn display(id: u32) -> Option<Rect> {
    let screen = screens().into_iter().find(|(screen, _)| *screen == id);
    screen.map(|(_, bounds)| bounds)
}
/// How many pixels something takes, which are more than its points in most Macs.
pub(super) fn pixels(source: Source, bounds: &Rect) -> (usize, usize) {
    let monitor = match source {
        Source::Display { id } => Some(id),
        Source::Window { .. } => {
            let (x, y) = (bounds.width as i32 / 2, bounds.height as i32 / 2);
            let middle = (bounds.x.saturating_add(x), bounds.y.saturating_add(y));
            let shows = |id: &u32| rect(CGDisplayBounds(*id)).contains(middle);
            displays().into_iter().find(shows)
        }
    };
    let points = |id| CGDisplayBounds(id).size.width;
    let real = |id| CGDisplayMode::pixel_width(CGDisplayCopyDisplayMode(id).as_deref()) as f64;
    let scale = monitor.map_or(1.0, |id| real(id) / points(id));
    let scale = if (1.0..=4.0).contains(&scale) {
        scale
    } else {
        1.0
    };
    let side = |length: u32| (f64::from(length) * scale).round() as usize;
    (side(bounds.width), side(bounds.height))
}
fn names(main: MainThreadMarker) -> HashMap<u32, String> {
    let named = |screen: Retained<NSScreen>| {
        let number = screen
            .deviceDescription()
            .objectForKey(ns_string!("NSScreenNumber"))?;
        let number: &AnyObject = &number;
        let id = number.downcast_ref::<NSNumber>()?.unsignedIntValue();
        Some((id, screen.localizedName().to_string()))
    };
    NSScreen::screens(main).iter().filter_map(named).collect()
}

/// A window, of whoever it is.
#[derive(Debug)]
pub(super) struct Row {
    pub number: u32,
    pub pid: i32,
    pub layer: i32,
    pub bounds: Rect,
    /// Not minimised, nor hidden, nor in another desktop.
    pub shown: bool,
    transparent: bool,
    title: String,
    app: String,
}
impl Row {
    fn has_title(&self) -> bool {
        !self.title.trim().is_empty()
    }
}

/// From front to back.
fn read(list: CFRetained<CFArray>) -> Vec<Row> {
    // SAFETY: it is a list of dictionaries, and every key is a text.
    let list = unsafe { CFRetained::cast_unchecked::<CFArray<Entry>>(list) };
    list.iter().filter_map(|entry| row(&entry)).collect()
}
fn row(entry: &Entry) -> Option<Row> {
    let number = |key: &CFString| {
        let value = entry.get(key)?;
        value.downcast_ref::<CFNumber>()?.as_f64()
    };
    let text = |key: &CFString| {
        let value = entry.get(key);
        let text = value.as_ref().and_then(|value| value.downcast_ref());
        text.map(CFString::to_string).unwrap_or_default()
    };
    // SAFETY: the keys are constants of the system, and the area is written where it is said.
    unsafe {
        let mut bounds = CGRect::ZERO;
        let area = entry.get(kCGWindowBounds)?;
        let area = area.downcast_ref::<CFDictionary>();
        if !CGRectMakeWithDictionaryRepresentation(area, &mut bounds) {
            return None;
        }
        Some(Row {
            number: number(kCGWindowNumber)? as u32,
            pid: number(kCGWindowOwnerPID)? as i32,
            layer: number(kCGWindowLayer)? as i32,
            bounds: rect(bounds),
            shown: entry
                .get(kCGWindowIsOnscreen)
                .and_then(|value| flag(&value))
                == Some(true),
            transparent: number(kCGWindowAlpha).is_some_and(|alpha| alpha <= 0.0),
            title: text(kCGWindowName),
            app: text(kCGWindowOwnerName),
        })
    }
}
/// Also when it is minimised or in another space. Nothing when it does not exist any more.
pub(super) fn window(number: u32) -> Option<Row> {
    // The list has the numbers themselves, where others have pointers.
    let mut numbers = [number as usize as *const c_void];
    // SAFETY: there is one, and nobody follows it.
    let described = unsafe {
        let numbers = CFArray::new(None, numbers.as_mut_ptr(), 1, null());
        CGWindowListCreateDescriptionFromArray(numbers.as_deref())
    };
    let mut rows = read(described?).into_iter();
    rows.find(|row| row.number == number)
}
fn shown() -> Vec<Row> {
    let list = CGWindowListCopyWindowInfo(CGWindowListOption::OptionOnScreenOnly, 0);
    let mut rows = list.map_or_else(Vec::new, read);
    let badges: Vec<u32> = rows
        .iter()
        .enumerate()
        .filter(|(at, row)| {
            let mut behind = rows[at + 1..].iter();
            let behind = behind.find(|other| other.pid == row.pid && other.layer == row.layer);
            behind.is_some_and(|behind| is_badge(&row.bounds, &behind.bounds))
        })
        .map(|(_, row)| row.number)
        .collect();
    rows.retain(|row| !badges.contains(&row.number));
    rows
}
/// The system says that a window is being captured with a small button on its title. For the system it is
/// one more window of that program, and it would look as if it covered the one below.
fn is_badge(row: &Rect, behind: &Rect) -> bool {
    let (left, top) = (row.x - behind.x, row.y - behind.y);
    let fits = |start: i32, length: u32, room: u32| {
        start >= 0 && i64::from(start) + i64::from(length) <= i64::from(room)
    };
    row.height <= 32
        && row.width <= 120
        && top <= 32
        && fits(left, row.width, behind.width)
        && fits(top, row.height, behind.height)
}

/// The ones that can be shown. Those of the settings and the passwords too: the technician can say what
/// to do in them, although only the person can do it.
pub(super) fn windows(owner: i32) -> Vec<OpenWindow> {
    let mut rows = shown();
    rows.retain(|row| {
        let empty = row.bounds.width == 0 || row.bounds.height == 0;
        row.layer == ORDINARY && !row.transparent && !empty
    });
    // Some programs give no title to their only window. For the rest, one without a title is a part of
    // another one.
    let mut known: HashSet<i32> = rows
        .iter()
        .filter(|r| r.has_title())
        .map(|r| r.pid)
        .collect();
    rows.retain(|row| {
        let large = row.bounds.width >= 200 && row.bounds.height >= 150;
        row.has_title() || large && known.insert(row.pid)
    });
    rows.into_iter()
        .filter(|row| match standing(row.pid, owner) {
            Standing::Lume => false,
            Standing::Application | Standing::Protected => true,
            Standing::Other => row.has_title(),
        })
        .map(|row| OpenWindow {
            id: row.number,
            pid: row.pid as u32,
            title: if row.has_title() {
                row.title
            } else {
                row.app.clone()
            },
            app: row.app,
            bounds: row.bounds,
        })
        .collect()
}

/// The program the person is using, and the first of its windows, if it has any.
#[derive(Debug)]
pub(super) struct Front {
    pub pid: i32,
    pub window: Option<Row>,
}
impl Front {
    pub fn target(&self) -> Target {
        let window = self.window.as_ref().map_or(0, |window| window.number);
        Target(u64::from(self.pid as u32) << 32 | u64::from(window))
    }
    /// Whether what is written in it is seen by who looks at `source`.
    pub fn is_seen(&self, source: Source, screens: &[(u32, Rect)]) -> bool {
        match (source, &self.window) {
            (Source::Window { id, pid }, Some(window)) => {
                (window.number, self.pid) == (id, pid as i32)
                    && is_shown_in(source, &window.bounds, screens)
            }
            (Source::Window { .. }, None) => false,
            (_, Some(window)) => is_shown_in(source, &window.bounds, screens),
            // Only its menus, or the desktop, can receive it.
            (Source::Display { id }, None) => screens.iter().any(|(screen, _)| *screen == id),
        }
    }
    /// The same when the program itself says where the window that has the keyboard is. It can be a panel
    /// that floats above the first one.
    pub fn is_seen_at(&self, place: &Rect, source: Source, screens: &[(u32, Rect)]) -> bool {
        let near = |one: i64, other: i64| (one - other).abs() <= 1;
        match (source, &self.window) {
            (Source::Window { .. }, Some(Row { bounds, .. })) => {
                near(place.x.into(), bounds.x.into())
                    && near(place.y.into(), bounds.y.into())
                    && near(place.width.into(), bounds.width.into())
                    && near(place.height.into(), bounds.height.into())
            }
            _ => is_shown_in(source, place, screens),
        }
    }
}
/// Whether some of a place is in the monitor that is shared or, when it is a window, in any of them.
fn is_shown_in(source: Source, place: &Rect, screens: &[(u32, Rect)]) -> bool {
    screens.iter().any(|(screen, bounds)| {
        let looks = match source {
            Source::Display { id } => *screen == id,
            Source::Window { .. } => true,
        };
        looks && bounds.touches(place)
    })
}
/// Nothing when it cannot be known.
pub(super) fn in_front(screens: &[(u32, Rect)]) -> Option<Front> {
    front(program_in_front()?, shown(), screens)
}
/// Chooses it among everything that is shown, from front to back. A window that nobody sees can have the
/// keyboard too, so it is never passed over in favour of the one behind.
fn front(pid: i32, mut rows: Vec<Row>, screens: &[(u32, Rect)]) -> Option<Front> {
    if rows.is_empty() || screens.is_empty() {
        return None;
    }
    // Menus and tools float above it, and are part of what is being done in it.
    rows.retain(|row| row.pid == pid && matches!(row.layer, ORDINARY | DIALOG));
    let counts = |(at, row): &(usize, &Row)| {
        !row.transparent && !is_put_away(&row.bounds, &rows[at + 1..], screens)
    };
    let first = rows.iter().enumerate().find(counts).map(|(at, _)| at);
    if first.is_none() && !rows.is_empty() {
        return None;
    }
    let window = first.map(|first| rows.swap_remove(first));
    Some(Front { pid, window })
}
/// A window that takes the whole screen keeps its title above it, out of sight, until somebody looks for
/// it, and with the title goes the button that says that it is being captured.
fn is_put_away(row: &Rect, behind: &[Row], screens: &[(u32, Rect)]) -> bool {
    let right = |area: &Rect| i64::from(area.x) + i64::from(area.width);
    let bottom = |area: &Rect| i64::from(area.y) + i64::from(area.height);
    let near = |from: i64, to: i64, most: i64| (0..=most).contains(&(to - from));
    let takes_one = |window: &Rect| {
        screens.iter().any(|(_, screen)| {
            (window.x, right(window), bottom(window)) == (screen.x, right(screen), bottom(screen))
                && near(screen.y.into(), window.y.into(), CAMERA)
        })
    };
    let is_above = |window: &Rect| {
        row.x >= window.x
            && right(row) <= right(window)
            && near(bottom(row), window.y.into(), TITLE)
            && i64::from(row.height) <= TITLE
    };
    let mut behind = behind.iter().map(|row| &row.bounds);
    !screens.iter().any(|(_, screen)| screen.touches(row))
        && behind.any(|window| takes_one(window) && is_above(window))
}
/// Whether it is the one the person is using, and they can see it.
pub(super) fn is_in_front(window: &Row) -> bool {
    let (screens, pid) = (screens(), window.pid as u32);
    let source = Source::Window {
        id: window.number,
        pid,
    };
    in_front(&screens).is_some_and(|front| front.is_seen(source, &screens))
}

/// Any function of the system that newer versions could no longer have.
fn find(name: &CStr) -> Option<*mut c_void> {
    // SAFETY: only looks for the name.
    let place = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    (!place.is_null()).then_some(place)
}
/// AppKit also knows it, but only when the main thread has had time to hear about the change.
fn program_in_front() -> Option<i32> {
    #[repr(C)]
    #[derive(Default)]
    struct Serial(u32, u32);
    type Front = unsafe extern "C" fn(*mut Serial) -> i16;
    type Process = unsafe extern "C" fn(*const Serial, *mut i32) -> i32;
    static FOUND: OnceLock<Option<(Front, Process)>> = OnceLock::new();
    // SAFETY: that is how the system declares them.
    let found = FOUND.get_or_init(|| unsafe {
        let front = find(c"GetFrontProcess")?;
        let process = find(c"GetProcessPID")?;
        Some((
            transmute::<*mut c_void, Front>(front),
            transmute::<*mut c_void, Process>(process),
        ))
    });
    if let Some((front, process)) = found {
        let (mut serial, mut pid) = (Serial::default(), 0);
        // SAFETY: both only write where they are told.
        let known = unsafe { front(&mut serial) == 0 && process(&serial, &mut pid) == 0 };
        return (known && pid > 0).then_some(pid);
    }
    let front = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication();
    front.map(|front| front.processIdentifier())
}

/// The window that a click would reach, of whoever it is. Those that let clicks through do not count, and
/// the pointer never leaves the monitors: what is aimed outside would land somewhere else.
pub(super) fn window_at((x, y): (i32, i32)) -> Option<u32> {
    if !screens().iter().any(|(_, screen)| screen.contains((x, y))) {
        return None;
    }
    // AppKit counts from the bottom of the main monitor.
    let bottom = CGDisplayBounds(CGMainDisplayID()).size.height;
    let place = CGPoint::new(x.into(), bottom - f64::from(y));
    // SAFETY: it asks the system and touches no window of this program, so it can be any thread.
    let main = unsafe { MainThreadMarker::new_unchecked() };
    let number = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(place, 0, main);
    u32::try_from(number).ok().filter(|number| *number > 0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Standing {
    Lume,
    /// Only the person can touch it.
    Protected,
    Application,
    /// Notices of the system, icons next to the clock and the like.
    Other,
}

fn file_of(pid: i32) -> String {
    let mut file = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: it writes up to the size it is given, and says how much.
    let length = unsafe { libc::proc_pidpath(pid, file.as_mut_ptr().cast(), file.len() as u32) };
    String::from_utf8_lossy(&file[..length.max(0) as usize]).into_owned()
}
/// The program for which another one works.
fn responsible_for(pid: i32) -> Option<i32> {
    type Responsible = unsafe extern "C" fn(i32) -> i32;
    static FOUND: OnceLock<Option<Responsible>> = OnceLock::new();
    let found = FOUND.get_or_init(|| {
        let place = find(c"responsibility_get_pid_responsible_for_pid")?;
        // SAFETY: that is how browsers declare it. The system does not document it.
        Some(unsafe { transmute::<*mut c_void, Responsible>(place) })
    });
    // SAFETY: only a question.
    let found = found.map(|responsible| unsafe { responsible(pid) })?;
    (found > 0 && found != pid).then_some(found)
}
fn is_protected(bundle: &str) -> bool {
    let bundle = bundle.to_ascii_lowercase();
    PROTECTED.iter().any(|known| bundle.starts_with(known))
}

pub(super) fn standing(pid: i32, owner: i32) -> Standing {
    if pid == owner {
        return Standing::Lume;
    }
    let file = file_of(pid);
    if file.starts_with(DOCK) {
        return Standing::Application;
    }
    if file.starts_with(SYSTEM) && file.contains(FILE_PANELS) {
        return match responsible_for(pid) {
            Some(program) => standing(program, owner),
            None => Standing::Protected,
        };
    }
    let program = NSRunningApplication::runningApplicationWithProcessIdentifier(pid);
    let Some(program) = program else {
        return Standing::Other;
    };
    match program.bundleIdentifier() {
        Some(bundle) if is_protected(&bundle.to_string()) => Standing::Protected,
        Some(_) if program.activationPolicy() == NSApplicationActivationPolicy::Regular => {
            Standing::Application
        }
        _ => Standing::Other,
    }
}

/// The program that a click on this window reaches, when it is one that can be touched.
pub(super) fn program_of(window: &Row, owner: i32) -> Option<i32> {
    let program = if window.layer == MENU_BAR && window.app == WINDOW_SERVER {
        // The bar is of the system, and what is in it of the program in front.
        program_in_front()?
    } else {
        window.pid
    };
    may_be_used(program, owner).then_some(program)
}
/// Whatever is being shared, a window or the whole monitor.
pub(super) fn may_be_used(program: i32, owner: i32) -> bool {
    standing(program, owner) == Standing::Application
}
/// Whether something that is being dragged can pass over this window.
pub(super) fn can_pass(window: &Row, owner: i32) -> bool {
    !matches!(
        standing(window.pid, owner),
        Standing::Lume | Standing::Protected
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permissions_and_passwords_are_only_for_the_person() {
        for bundle in [
            "com.apple.systempreferences",
            "com.apple.systempreferences.legacyLoader",
            "com.apple.SecurityAgent",
            "com.apple.Passwords",
            "com.apple.keychainaccess",
            "com.apple.LocalAuthentication.UIAgent",
            "app.lume.desktop",
        ] {
            assert!(is_protected(bundle), "{bundle}");
        }
        for bundle in [
            "com.apple.finder",
            "com.apple.TextEdit",
            "org.mozilla.firefox",
            "",
        ] {
            assert!(!is_protected(bundle), "{bundle}");
        }
    }

    #[test]
    fn the_button_that_says_a_window_is_captured_does_not_cover_it() {
        let window = area(60, 60, 600, 400);
        assert!(is_badge(&area(68, 64, 52, 20), &window));
        assert!(is_badge(&area(66, 66, 66, 20), &window));
        // A dialog, a bar of tools, and what is beside the window.
        assert!(!is_badge(&area(160, 90, 260, 120), &window));
        assert!(!is_badge(&area(60, 60, 600, 32), &window));
        assert!(!is_badge(&area(66, 200, 66, 20), &window));
        assert!(!is_badge(&area(40, 66, 66, 20), &window));
    }

    fn area(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }
    const SHARED: u32 = 7;
    const PROGRAM: i32 = 40;
    fn window(number: u32, bounds: Rect) -> Row {
        Row {
            number,
            pid: PROGRAM,
            layer: ORDINARY,
            bounds,
            shown: true,
            transparent: false,
            title: String::new(),
            app: String::new(),
        }
    }
    /// Which window receives the keys with a window shared, and with the first monitor.
    fn receives(rows: Vec<Row>, screens: &[Rect]) -> [Option<u32>; 2] {
        let screens: Vec<_> = (1..).zip(screens.iter().copied()).collect();
        let one = Source::Window {
            id: SHARED,
            pid: PROGRAM as u32,
        };
        let copy = |row: &Row| Row {
            title: String::new(),
            app: String::new(),
            ..*row
        };
        [one, Source::Display { id: 1 }].map(|source| {
            let front = front(PROGRAM, rows.iter().map(copy).collect(), &screens)?;
            let number = front.window.as_ref().map_or(0, |window| window.number);
            front.is_seen(source, &screens).then_some(number)
        })
    }

    #[test]
    fn what_nobody_sees_receives_no_keys() {
        let (left, right) = (area(0, 0, 1440, 900), area(1440, 0, 1920, 1080));
        let both = [left, right];
        let place = area(100, 100, 600, 400);
        let shared = || window(SHARED, place);
        let bar = || Row {
            layer: MENU_BAR,
            pid: 1,
            ..window(1, area(0, 0, 1440, 24))
        };
        assert_eq!(receives(vec![bar(), shared()], &both), [Some(SHARED); 2]);

        // It is in front of the shared one, wherever it is.
        for far in [
            area(-3000, 100, 600, 400),
            area(100, -500, 600, 400),
            area(100, -40, 300, 30),
        ] {
            let alone = || vec![bar(), window(8, far)];
            assert_eq!(receives(alone(), &both), [None; 2], "{far:?}");
            let before = alone().into_iter().chain([shared()]).collect();
            assert_eq!(receives(before, &both), [None; 2], "{far:?}");
        }
        // In the other monitor it can only be seen by who looks at it.
        let beside = window(SHARED, area(1500, 100, 600, 400));
        assert_eq!(receives(vec![bar(), beside], &both), [Some(SHARED), None]);
        let across = window(SHARED, area(1400, 100, 600, 400));
        assert_eq!(receives(vec![bar(), across], &both), [Some(SHARED); 2]);

        // Without monitors, or without a list of what there is, nothing is known.
        assert_eq!(receives(vec![bar(), shared()], &[]), [None; 2]);
        assert_eq!(receives(Vec::new(), &both), [None; 2]);
        // A program without windows is its menus and the desktop.
        assert_eq!(receives(vec![bar()], &both), [None, Some(0)]);
        // One that cannot be seen is not the same as none.
        let glass = || Row {
            transparent: true,
            ..window(9, place)
        };
        assert_eq!(receives(vec![bar(), glass()], &both), [None; 2]);
        assert_eq!(
            receives(vec![bar(), glass(), shared()], &both),
            [Some(SHARED); 2]
        );
    }

    #[test]
    fn a_window_that_takes_the_whole_screen_is_in_front_of_its_title() {
        let screen = area(0, 0, 1024, 768);
        let title = || Row {
            transparent: true,
            ..window(8, area(0, -44, 1024, 44))
        };
        let button = || window(9, area(8, -68, 52, 20));
        let whole = || window(SHARED, screen);
        assert_eq!(
            receives(vec![button(), title(), whole()], &[screen]),
            [Some(SHARED); 2]
        );
        // With a camera at the top.
        let below = window(SHARED, area(0, 32, 1024, 736));
        assert_eq!(
            receives(vec![window(9, area(8, -36, 52, 20)), below], &[screen]),
            [Some(SHARED); 2]
        );

        // Without a window like that behind, or anywhere else, it is one more window.
        for rows in [
            vec![button()],
            vec![button(), title(), window(SHARED, area(0, 30, 1000, 700))],
            vec![window(9, area(8, -300, 52, 20)), title(), whole()],
            vec![window(9, area(8, -200, 400, 200)), title(), whole()],
            vec![window(9, area(-60, -68, 52, 20)), title(), whole()],
        ] {
            assert_eq!(receives(rows, &[screen]), [None; 2]);
        }
        // Another monitor above shows it.
        let above = area(0, -768, 1024, 768);
        let rows = vec![button(), title(), whole()];
        assert_eq!(receives(rows, &[screen, above]), [None; 2]);
    }

    #[test]
    fn the_program_says_which_of_its_windows_has_the_keyboard() {
        let screens = [(1, area(0, 0, 1440, 900)), (2, area(1440, 0, 1920, 1080))];
        let shared = area(100, 100, 600, 400);
        let front = Front {
            pid: PROGRAM,
            window: Some(window(SHARED, shared)),
        };
        let one = Source::Window {
            id: SHARED,
            pid: PROGRAM as u32,
        };
        let monitor = Source::Display { id: 1 };
        assert!(front.is_seen_at(&shared, one, &screens));
        assert!(front.is_seen_at(&shared, monitor, &screens));
        let panel = area(200, 200, 300, 200);
        assert!(!front.is_seen_at(&panel, one, &screens));
        assert!(front.is_seen_at(&panel, monitor, &screens));
        for far in [area(1500, 200, 300, 200), area(-900, 200, 300, 200)] {
            assert!(!front.is_seen_at(&far, one, &screens));
            assert!(!front.is_seen_at(&far, monitor, &screens));
        }
    }

    #[test]
    fn knows_this_program() {
        let own = std::process::id() as i32;
        assert_eq!(standing(own, own), Standing::Lume);
        // It is not an application a person would open.
        assert_eq!(standing(own, 1), Standing::Other);
        assert!(file_of(own).contains("lume"), "{}", file_of(own));
        assert_eq!(file_of(-1), "");
    }
}
