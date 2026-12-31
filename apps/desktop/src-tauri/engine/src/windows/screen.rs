//! Which monitors and windows there are, and which ones belong to Lume.
use super::process;
use crate::desktop::{Monitor, OpenWindow, Rect};
use std::{
    collections::HashMap,
    ffi::c_void,
    mem::{size_of, size_of_val},
    path::Path,
    slice,
    time::{Duration, Instant},
};
use windows::{
    core::{h, BOOL, HSTRING},
    Win32::{
        Devices::Display::{
            DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
            DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
            DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
            DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME,
            QDC_ONLY_ACTIVE_PATHS,
        },
        Foundation::{ERROR_SUCCESS, E_NOTIMPL, HANDLE, HWND, LPARAM, POINT, RECT},
        Graphics::{
            Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS},
            Gdi::{
                EnumDisplayMonitors, GetMonitorInfoW, MonitorFromPoint, MonitorFromRect, HDC,
                HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONULL,
            },
        },
        Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW},
        System::StationsAndDesktops::{
            CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_CONTROL_FLAGS,
            DESKTOP_READOBJECTS, UOI_NAME,
        },
        UI::{
            HiDpi::{
                GetWindowDpiAwarenessContext, SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT,
                DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
            },
            WindowsAndMessaging::{
                EnumWindows, GetAncestor, GetClassNameW, GetForegroundWindow, GetWindow,
                GetWindowLongPtrW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
                IsIconic, IsWindowVisible, WindowFromPoint, GA_ROOT, GWL_EXSTYLE, GW_OWNER,
                MONITORINFOF_PRIMARY, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
            },
        },
    },
};

/// Asking which monitor is each one takes a while, so it is not done for every movement.
const REVIEW: Duration = Duration::from_secs(1);
/// Owners do not go in circles. This only stops a broken one.
const DEPTH: usize = 32;

/// While it lives, this thread measures in a way of its own, whatever the program around says about itself.
pub(super) struct Measure(DPI_AWARENESS_CONTEXT);
impl Measure {
    /// In the real pixels of each monitor.
    pub fn in_pixels() -> Self {
        Self::with(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
    }
    /// Like the program of a window.
    fn like(window: HWND) -> Self {
        // SAFETY: only a question.
        Self::with(unsafe { GetWindowDpiAwarenessContext(window) })
    }
    fn with(way: DPI_AWARENESS_CONTEXT) -> Self {
        // SAFETY: only changes how this thread measures.
        Self(unsafe { SetThreadDpiAwarenessContext(way) })
    }
}
impl Drop for Measure {
    fn drop(&mut self) {
        // SAFETY: puts back what there was.
        unsafe { SetThreadDpiAwarenessContext(self.0) };
    }
}

/// Whether the system is showing a screen of its own: the question before changing the computer, the lock
/// or the way in. Not being able to ask is what happens then, so it counts as one.
pub(super) fn is_secure() -> bool {
    let mut name = [0u16; 64];
    // SAFETY: only asks for the name. It never joins that desktop nor changes to it.
    let known = unsafe {
        let nothing = DESKTOP_CONTROL_FLAGS(0);
        OpenInputDesktop(nothing, false, DESKTOP_READOBJECTS).and_then(|desktop| {
            let known = GetUserObjectInformationW(
                HANDLE(desktop.0),
                UOI_NAME,
                Some(name.as_mut_ptr().cast()),
                size_of_val(&name) as u32,
                None,
            );
            let _ = CloseDesktop(desktop);
            known
        })
    };
    known.is_err() || text(&name) != "Default"
}

fn text(units: &[u16]) -> String {
    let end = units.iter().position(|unit| *unit == 0);
    String::from_utf16_lossy(&units[..end.unwrap_or(units.len())])
}
fn rect(rect: &RECT) -> Rect {
    Rect {
        x: rect.left,
        y: rect.top,
        width: rect.right.saturating_sub(rect.left).max(0) as u32,
        height: rect.bottom.saturating_sub(rect.top).max(0) as u32,
    }
}

pub(super) struct Screen {
    handle: isize,
    /// `\\.\DISPLAY1`. It says where it is plugged and not which one it is.
    device: String,
    pub monitor: Monitor,
}

pub(super) fn screens() -> Vec<Screen> {
    unsafe extern "system" fn note(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        // SAFETY: the list given below, which is waiting for this to finish.
        unsafe { (*(list.0 as *mut Vec<HMONITOR>)).push(m) };
        true.into()
    }
    let mut handles: Vec<HMONITOR> = Vec::new();
    // SAFETY: `note` only runs during the call.
    let _ =
        unsafe { EnumDisplayMonitors(None, None, Some(note), LPARAM(&raw mut handles as isize)) };
    let names = names();
    handles
        .into_iter()
        .filter_map(|handle| {
            let (device, bounds, primary) = about(handle)?;
            let named = names.iter().find(|named| named.device == device);
            let monitor = Monitor {
                id: number(named.map_or(&device, |named| &named.path)),
                name: named.map(|named| named.name.clone()).unwrap_or_default(),
                bounds,
                primary,
            };
            Some(Screen {
                handle: handle.0 as isize,
                device,
                monitor,
            })
        })
        .collect()
}
/// Fails when the monitor is no longer there.
fn about(monitor: HMONITOR) -> Option<(String, Rect, bool)> {
    let mut about = MONITORINFOEXW::default();
    about.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    // SAFETY: the size says which of the two structures it is.
    let known = unsafe { GetMonitorInfoW(monitor, (&raw mut about).cast::<MONITORINFO>()) };
    let primary = about.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0;
    known.as_bool().then(|| {
        (
            text(&about.szDevice),
            rect(&about.monitorInfo.rcMonitor),
            primary,
        )
    })
}
/// The same path always gives the same number, also after changing the order of the monitors.
fn number(path: &str) -> u32 {
    path.bytes().fold(0x811C_9DC5, |number: u32, byte| {
        (number ^ u32::from(byte)).wrapping_mul(0x0100_0193)
    })
}

struct Named {
    device: String,
    /// What the monitor calls itself. Empty in those of laptops.
    name: String,
    path: String,
}
/// The ones that show something now.
fn paths() -> Vec<DISPLAYCONFIG_PATH_INFO> {
    let which = QDC_ONLY_ACTIVE_PATHS;
    // They can change between one question and the other.
    for _ in 0..3 {
        let (mut some, mut others) = (0, 0);
        // SAFETY: there is room for as many as the system said.
        unsafe {
            if GetDisplayConfigBufferSizes(which, &mut some, &mut others) != ERROR_SUCCESS {
                break;
            }
            let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); some as usize];
            let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); others as usize];
            let (path, mode) = (paths.as_mut_ptr(), modes.as_mut_ptr());
            let answer = QueryDisplayConfig(which, &mut some, path, &mut others, mode, None);
            if answer == ERROR_SUCCESS {
                paths.truncate(some as usize);
                return paths;
            }
        }
    }
    Vec::new()
}
fn names() -> Vec<Named> {
    let named = |path: &DISPLAYCONFIG_PATH_INFO| {
        let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
            header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                size: size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
                adapterId: path.sourceInfo.adapterId,
                id: path.sourceInfo.id,
            },
            ..Default::default()
        };
        let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME {
            header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
                size: size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32,
                adapterId: path.targetInfo.adapterId,
                id: path.targetInfo.id,
            },
            ..Default::default()
        };
        // SAFETY: each header says which structure it is at the beginning of.
        let known = unsafe {
            DisplayConfigGetDeviceInfo(&mut source.header) == 0
                && DisplayConfigGetDeviceInfo(&mut target.header) == 0
        };
        known.then(|| Named {
            device: text(&source.viewGdiDeviceName),
            name: text(&target.monitorFriendlyDeviceName),
            path: text(&target.monitorDevicePath),
        })
    };
    let paths = paths();
    let named = paths.iter().filter_map(named);
    named.filter(|named| !named.path.is_empty()).collect()
}

/// Where each monitor is.
#[derive(Default)]
pub(super) struct Screens {
    known: Vec<Screen>,
    asked: Option<Instant>,
}
impl Screens {
    /// Nothing when it was unplugged. While the arrangement changes there can be none at all.
    pub fn find(&mut self, id: u32) -> Result<Option<(HMONITOR, Rect)>, &'static str> {
        let fresh = self.asked.is_some_and(|asked| asked.elapsed() < REVIEW);
        if let Some(place) = self.place(id).filter(|_| fresh) {
            return Ok(Some(place));
        }
        self.known = screens();
        if self.known.is_empty() {
            self.asked = None;
            return Err("Monitor list unavailable");
        }
        self.asked = Some(Instant::now());
        Ok(self.place(id))
    }
    fn place(&self, id: u32) -> Option<(HMONITOR, Rect)> {
        let screen = self.known.iter().find(|screen| screen.monitor.id == id)?;
        let handle = HMONITOR(screen.handle as *mut c_void);
        let (device, bounds, _) = about(handle)?;
        (device == screen.device).then_some((handle, bounds))
    }
}

/// Windows only uses 32 bits of them.
pub(super) fn window(id: u32) -> HWND {
    HWND(id as i32 as isize as *mut c_void)
}
pub(super) fn process_of(window: HWND) -> u32 {
    let mut pid = 0;
    // SAFETY: a window that no longer exists has no process.
    unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    pid
}
/// Hidden by the system, like the ones in another desktop. One that is gone is not seen either.
fn is_cloaked(window: HWND) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: this attribute is one number.
    let answer = unsafe {
        let place = (&raw mut cloaked).cast();
        DwmGetWindowAttribute(window, DWMWA_CLOAKED, place, size_of::<u32>() as u32)
    };
    match answer {
        Ok(()) => cloaked != 0,
        // This system does not hide them.
        Err(why) => why.code() != E_NOTIMPL,
    }
}
/// Not minimised, nor hidden, nor in another desktop.
fn is_shown(window: HWND) -> bool {
    // SAFETY: only questions.
    let open = unsafe { IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() };
    open && !is_cloaked(window)
}
/// Whether some of a window can be seen in a monitor. Without one, in any of them.
pub(super) fn is_seen(window: HWND, monitor: Option<&Rect>) -> bool {
    let place = frame(window).filter(|_| is_shown(window));
    place.is_some_and(|(_, seen)| match monitor {
        Some(monitor) => seen.touches(monitor),
        None => {
            let area = RECT {
                left: seen.x,
                top: seen.y,
                right: seen.x.saturating_add_unsigned(seen.width),
                bottom: seen.y.saturating_add_unsigned(seen.height),
            };
            // SAFETY: only a question.
            !unsafe { MonitorFromRect(&area, MONITOR_DEFAULTTONULL) }.is_invalid()
        }
    })
}
/// The window the person is using, which can be one that nobody sees. There is none for an instant when it
/// changes.
pub(super) fn in_front() -> Option<HWND> {
    // SAFETY: only a question.
    let window = unsafe { GetForegroundWindow() };
    (!window.is_invalid()).then_some(window)
}
/// Whether it is that one, and they can see it.
pub(super) fn is_in_front(window: HWND) -> bool {
    in_front() == Some(window) && is_seen(window, None)
}
/// Everything the window takes, and what is seen of it. Around there is an edge that nobody sees.
pub(super) fn frame(window: HWND) -> Option<(Rect, Rect)> {
    let (mut all, mut seen) = (RECT::default(), RECT::default());
    // SAFETY: both structures have the size that is said.
    unsafe {
        GetWindowRect(window, &mut all).ok()?;
        let place = (&raw mut seen).cast();
        let size = size_of::<RECT>() as u32;
        if DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, place, size).is_err() {
            seen = all;
        }
    }
    let (all, seen) = (rect(&all), rect(&seen));
    let inside = all.contains((seen.x, seen.y))
        && all.contains((
            seen.x + seen.width as i32 - 1,
            seen.y + seen.height as i32 - 1,
        ));
    Some((all, if inside { seen } else { all }))
}

/// How large a window believes that it is. Where things are shown larger, the system enlarges what paint the
/// programs from before that.
pub(super) fn own_size(window: HWND) -> Option<(u32, u32)> {
    let _like_it = Measure::like(window);
    let mut all = RECT::default();
    // SAFETY: only a question.
    unsafe { GetWindowRect(window, &mut all) }.ok()?;
    Some(rect(&all).size())
}

/// The window under a point. The pointer never leaves the monitors: what is aimed outside would land
/// somewhere else.
pub(super) fn window_at((x, y): (i32, i32)) -> Option<HWND> {
    let point = POINT { x, y };
    // SAFETY: only questions.
    let (monitor, window) = unsafe {
        (
            MonitorFromPoint(point, MONITOR_DEFAULTTONULL),
            WindowFromPoint(point),
        )
    };
    (!monitor.is_invalid() && !window.is_invalid()).then_some(window)
}
pub(super) fn root(window: HWND) -> HWND {
    // SAFETY: only a question.
    unsafe { GetAncestor(window, GA_ROOT) }
}

/// Whether touching this window would be touching Lume: its own ones, those of the browser that draws its
/// page, which is another program, and those that depend on any of them, like the dialog to choose a file.
/// A window that is gone could have been one.
pub(super) fn is_lume(window: HWND, owner: u32) -> bool {
    let mut next = window;
    for _ in 0..DEPTH {
        let top = root(next);
        for window in [next, top] {
            let pid = process_of(window);
            if pid == 0 || is_own(pid, owner) {
                return true;
            }
        }
        // SAFETY: only a question.
        match unsafe { GetWindow(top, GW_OWNER) } {
            Ok(above) if !above.is_invalid() => next = above,
            _ => return false,
        }
    }
    true
}
fn is_own(pid: u32, owner: u32) -> bool {
    pid == owner
        || (process::parent(pid) == Some(owner)
            && process::file(pid).is_none_or(|file| is_browser(&file)))
}
fn is_browser(file: &str) -> bool {
    let name = file.rsplit(['\\', '/']).next().unwrap_or_default();
    name.eq_ignore_ascii_case("msedgewebview2.exe")
}

/// From front to back.
pub(super) fn windows(owner: u32) -> Result<Vec<OpenWindow>, String> {
    unsafe extern "system" fn note(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: the list given below, which is waiting for this to finish.
        unsafe { (*(list.0 as *mut Vec<HWND>)).push(window) };
        true.into()
    }
    let mut found: Vec<HWND> = Vec::new();
    // SAFETY: `note` only runs during the call.
    unsafe { EnumWindows(Some(note), LPARAM(&raw mut found as isize)) }
        .map_err(|_| "Window list unavailable")?;
    let mut apps = HashMap::new();
    Ok(found
        .into_iter()
        .filter(|window| is_shown(*window) && !is_part_of_the_desktop(*window))
        .filter_map(|window| {
            let mut title = [0u16; 256];
            // SAFETY: of another program it only reads what the system keeps, so it never waits for it.
            let length = unsafe { GetWindowTextW(window, &mut title) };
            let title = String::from_utf16_lossy(title.get(..length.max(0) as usize)?);
            let bounds = frame(window)?.1;
            if title.trim().is_empty() || bounds.width == 0 || bounds.height == 0 {
                return None;
            }
            if is_lume(window, owner) {
                return None;
            }
            let pid = process_of(window);
            let app = apps.entry(pid).or_insert_with(|| app(pid)).clone();
            Some(OpenWindow {
                id: window.0 as usize as u32,
                pid,
                title,
                app,
                bounds,
            })
        })
        .collect())
}
/// Above all the others, whichever is being used.
pub(super) fn floats(window: HWND) -> bool {
    // SAFETY: only a question.
    let style = unsafe { GetWindowLongPtrW(window, GWL_EXSTYLE) };
    style as u32 & WS_EX_TOPMOST.0 != 0
}
/// The kind of window that it is, as its program calls it.
pub(super) fn class(window: HWND) -> String {
    let mut class = [0u16; 64];
    // SAFETY: only a question.
    let length = unsafe { GetClassNameW(window, &mut class) };
    String::from_utf16_lossy(&class[..length.max(0) as usize])
}
fn is_part_of_the_desktop(window: HWND) -> bool {
    // SAFETY: only a question.
    let style = unsafe { GetWindowLongPtrW(window, GWL_EXSTYLE) };
    style as u32 & WS_EX_TOOLWINDOW.0 != 0
        || matches!(
            class(window).as_str(),
            "Progman"
                | "WorkerW"
                | "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "Windows.UI.Core.CoreWindow"
        )
}

/// The name people know a program by, or the one of its file.
fn app(pid: u32) -> String {
    let Some(file) = process::file(pid) else {
        return String::new();
    };
    description(&file).unwrap_or_else(|| {
        let name = Path::new(&file).file_stem();
        name.map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default()
    })
}
fn description(file: &str) -> Option<String> {
    let file = HSTRING::from(file);
    // SAFETY: what is asked for points inside `about`, which outlives it, and says its own length: in
    // bytes the languages, and in letters the texts.
    unsafe {
        let size = GetFileVersionInfoSizeW(&file, None);
        let mut about = vec![0u8; size as usize];
        GetFileVersionInfoW(&file, None, size, about.as_mut_ptr().cast()).ok()?;
        let find = |what: &HSTRING| {
            let (mut place, mut length) = (std::ptr::null_mut(), 0);
            let found = VerQueryValueW(about.as_ptr().cast(), what, &mut place, &mut length);
            (found.as_bool() && !place.is_null()).then_some((place.cast::<u16>(), length as usize))
        };
        let (language, bytes) = find(h!("\\VarFileInfo\\Translation"))?;
        let language = slice::from_raw_parts(language, bytes / 2);
        let (language, page) = (language.first()?, language.get(1)?);
        let what = format!("\\StringFileInfo\\{language:04x}{page:04x}\\FileDescription");
        let (name, length) = find(&what.into())?;
        let name = text(slice::from_raw_parts(name, length));
        let name = name.trim();
        (!name.is_empty()).then(|| name.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_browser_of_the_page_is_part_of_lume() {
        let folder = "C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\131.0\\";
        assert!(is_browser(&format!("{folder}msedgewebview2.exe")));
        assert!(is_browser("C:\\X\\MSEDGEWEBVIEW2.EXE"));
        for other in [
            "C:\\Windows\\explorer.exe",
            "msedgewebview2.exe.bak",
            "",
            "msedge.exe",
        ] {
            assert!(!is_browser(other), "{other}");
        }
    }

    #[test]
    fn nobody_sees_a_window_that_is_gone() {
        assert!(is_cloaked(HWND::default()));
    }

    #[test]
    fn a_monitor_keeps_its_number() {
        let _pixels = Measure::in_pixels();
        let first = screens();
        assert!(!first.is_empty());
        let mut screens = Screens::default();
        for screen in &first {
            let (_, bounds) = screens.find(screen.monitor.id).unwrap().unwrap();
            assert_eq!(bounds, screen.monitor.bounds);
        }
        assert!(screens.find(1).unwrap().is_none());
        assert_ne!(number("\\\\?\\DISPLAY#A"), number("\\\\?\\DISPLAY#B"));
    }
}
