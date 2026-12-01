use crate::input::{self, ButtonAction, InputPermission, KeyAction, MouseButton};
use image::{codecs::jpeg::JpegEncoder, DynamicImage};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
#[cfg(any(target_os = "macos", windows))]
use xcap::Monitor;
use xcap::Window;

#[cfg(windows)]
mod windows_display;

#[derive(Default)]
pub struct Assistance(Mutex<Option<Share>>);
struct Share {
    session: String,
    source: Source,
    control: Option<Arc<str>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    Window {
        id: u32,
        pid: u32,
    },
    #[cfg(any(target_os = "macos", windows))]
    Display {
        id: u32,
    },
}

#[derive(Serialize)]
pub struct DisplayChoice {
    id: u32,
    title: String,
}

#[derive(Serialize)]
pub struct Choice {
    id: u32,
    title: String,
    app: String,
}

fn available() -> Result<Vec<Window>, String> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return Err("This build requires an X11 session".into());
    }
    Window::all().map_err(|_| "Window list unavailable".into())
}

pub fn share_windows(owner_pid: u32) -> Result<Vec<Choice>, String> {
    Ok(available()?
        .into_iter()
        .filter_map(|w| {
            if w.pid().ok()? == owner_pid || w.is_minimized().ok()? {
                return None;
            }
            let title = w.title().ok()?;
            if title.trim().is_empty() {
                return None;
            }
            Some(Choice {
                id: w.id().ok()?,
                title,
                app: w.app_name().ok()?,
            })
        })
        .collect())
}

#[cfg(any(target_os = "macos", windows))]
fn displays() -> Result<Vec<Monitor>, String> {
    Monitor::all().map_err(|_| "Display list unavailable".into())
}

pub fn share_displays() -> Result<Vec<DisplayChoice>, String> {
    #[cfg(any(target_os = "macos", windows))]
    {
        displays()?
            .into_iter()
            .enumerate()
            .map(|(index, display)| {
                let id = display.id().map_err(|_| "Display unavailable")?;
                let title = match display.name() {
                    Ok(name) if !name.trim().is_empty() => {
                        format!("Pantalla {} · {}", index + 1, name)
                    }
                    _ => format!("Pantalla {}", index + 1),
                };
                Ok(DisplayChoice { id, title })
            })
            .collect()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    Ok(Vec::new())
}

#[cfg(any(target_os = "macos", windows))]
fn selected_display(id: u32) -> Result<Monitor, String> {
    displays()?
        .into_iter()
        .find(|d| d.id().ok() == Some(id))
        .ok_or_else(|| "Selected display disconnected".into())
}

pub fn begin_display_share(
    focused: bool,
    state: &Assistance,
    session: String,
    display_id: u32,
) -> Result<(), String> {
    if !focused || session.len() != 36 {
        return Err("Local selection required".into());
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        selected_display(display_id)?;
        #[cfg(target_os = "macos")]
        macos::screen_permission(true)?;
        #[cfg(windows)]
        windows_display::require_user_desktop()?;
        *state.0.lock().map_err(|_| "Session unavailable")? = Some(Share {
            session,
            source: Source::Display { id: display_id },
            control: None,
        });
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (state, display_id);
        Err("Display sharing is unavailable on this platform".into())
    }
}

pub fn begin_share(
    focused: bool,
    owner_pid: u32,
    state: &Assistance,
    session: String,
    window_id: u32,
) -> Result<(), String> {
    if !focused || session.len() != 36 {
        return Err("Local selection required".into());
    }
    #[cfg(target_os = "macos")]
    macos::screen_permission(true)?;
    let selected = available()?
        .into_iter()
        .find(|w| w.id().ok() == Some(window_id))
        .ok_or("Window closed")?;
    let pid = selected.pid().map_err(|_| "Window owner unavailable")?;
    if pid == owner_pid || selected.is_minimized().unwrap_or(true) {
        return Err("Choose another window".into());
    }
    *state.0.lock().map_err(|_| "Session unavailable")? = Some(Share {
        session,
        source: Source::Window { id: window_id, pid },
        control: None,
    });
    Ok(())
}

fn selected_window_visible(windows: &[Window], index: usize) -> Result<bool, String> {
    let target = &windows[index];
    if !target
        .is_focused()
        .map_err(|_| "Window focus unavailable")?
        || target
            .is_minimized()
            .map_err(|_| "Window state unavailable")?
    {
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    {
        // xcap reports the active application on macOS. Its windows are listed front to back.
        let owner = target.pid().map_err(|_| "Window owner unavailable")?;
        for other in &windows[..index] {
            if other.pid().map_err(|_| "Window owner unavailable")? == owner {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

pub fn share_frame(state: &Assistance, session: String) -> Result<Vec<u8>, String> {
    let source = {
        let guard = state.0.lock().map_err(|_| "Session unavailable")?;
        guard
            .as_ref()
            .filter(|s| s.session == session)
            .ok_or("Session ended")?
            .source
    };
    #[cfg(any(target_os = "macos", windows))]
    let close = |message: &str| -> String {
        if let Ok(mut guard) = state.0.lock() {
            if guard
                .as_ref()
                .is_some_and(|s| s.session == session && s.source == source)
            {
                *guard = None;
            }
        }
        format!("Session ended: {message}")
    };
    #[cfg(target_os = "macos")]
    macos::screen_permission(false).map_err(|message| close(message))?;
    #[cfg(windows)]
    if matches!(source, Source::Display { .. }) {
        windows_display::require_user_desktop().map_err(|why| close(why))?;
    }
    let pixels = match source {
        Source::Window { id, pid } => {
            let windows = available()?;
            match windows
                .iter()
                .position(|w| w.id().ok() == Some(id) && w.pid().ok() == Some(pid))
            {
                Some(index) if selected_window_visible(&windows, index)? => Some(
                    windows[index]
                        .capture_image()
                        .map_err(|_| "Window capture failed")?,
                ),
                Some(_) => None,
                None => {
                    #[cfg(target_os = "macos")]
                    if macos::owned_window_exists(id, pid)? {
                        None
                    } else {
                        return Err(close("Window closed"));
                    }
                    #[cfg(not(target_os = "macos"))]
                    return Err("Window closed".into());
                }
            }
        }
        #[cfg(any(target_os = "macos", windows))]
        Source::Display { id } => {
            let display = selected_display(id).map_err(|err| {
                if err == "Selected display disconnected" {
                    close(&err)
                } else {
                    err
                }
            })?;
            // xcap captures a rectangle in global coordinates. Drop frames if displays moved during capture.
            let bounds = || -> Result<_, &str> {
                Ok((
                    display.x().map_err(|_| "Display bounds unavailable")?,
                    display.y().map_err(|_| "Display bounds unavailable")?,
                    display.width().map_err(|_| "Display bounds unavailable")?,
                    display.height().map_err(|_| "Display bounds unavailable")?,
                ))
            };
            let original = bounds()?;
            if original.2 == 0 || original.3 == 0 {
                return Err("Display bounds unavailable".into());
            }
            let pixels = display
                .capture_image()
                .map_err(|_| "Display capture failed")?;
            if original != bounds()? {
                return Err("Display layout changed".into());
            }
            Some(pixels)
        }
    };
    // An empty response is an explicit privacy pause. A black JPEG may be real content.
    let bytes = if let Some(pixels) = pixels {
        let frame = DynamicImage::ImageRgba8(pixels);
        let frame = if frame.width() > 1600 || frame.height() > 1000 {
            frame.thumbnail(1600, 1000)
        } else {
            frame
        };
        let mut data = Vec::new();
        JpegEncoder::new_with_quality(&mut data, 77)
            .encode_image(&frame.to_rgb8())
            .map_err(|_| "Frame encoding failed")?;
        data
    } else {
        Vec::new()
    };
    #[cfg(target_os = "macos")]
    macos::screen_permission(false).map_err(|message| close(message))?;
    #[cfg(windows)]
    if matches!(source, Source::Display { .. }) {
        windows_display::require_user_desktop().map_err(|why| close(why))?;
    }
    let guard = state.0.lock().map_err(|_| "Session unavailable")?;
    if !guard
        .as_ref()
        .is_some_and(|s| s.session == session && s.source == source)
    {
        return Err("Session ended".into());
    }
    Ok(bytes)
}

pub fn grant_control(
    focused: bool,
    state: &Assistance,
    session: String,
    id: String,
) -> Result<(), String> {
    if !focused || id.len() != 36 {
        return Err("Local approval and accessibility permission required".into());
    }
    let mut guard = state.0.lock().map_err(|_| "Session unavailable")?;
    let share = guard
        .as_mut()
        .filter(|s| s.session == session)
        .ok_or("Session ended")?;
    #[cfg(target_os = "macos")]
    {
        macos::screen_permission(false)?;
        if let Source::Display { id } = share.source {
            selected_display(id)?;
        }
    }
    #[cfg(windows)]
    if let Source::Display { id } = share.source {
        windows_display::require_user_desktop()?;
        selected_display(id)?;
    }
    if input::check_permission() != InputPermission::Granted {
        return Err("Local approval and accessibility permission required".into());
    }
    share.control = Some(Arc::from(id));
    Ok(())
}

pub fn revoke_control(state: &Assistance, session: String) {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(share) = guard.as_mut().filter(|s| s.session == session) {
            share.control = None;
        }
    }
}
pub fn end_share(state: &Assistance, session: String) {
    if let Ok(mut guard) = state.0.lock() {
        if guard.as_ref().is_some_and(|s| s.session == session) {
            *guard = None;
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum ManualEvent {
    Move { x: f64, y: f64 },
    Click { x: f64, y: f64, button: MouseButton },
    Key { key: String },
}

fn position(origin: i32, size: u32, fraction: f64) -> Result<i32, String> {
    if !(0.0..=1.0).contains(&fraction) || size == 0 {
        return Err("Invalid position".into());
    }
    origin
        .checked_add((fraction * f64::from(size - 1)).round() as i32)
        .ok_or_else(|| "Invalid position".into())
}

fn manual_key(key: &str) -> Result<(), String> {
    if key.chars().count() == 1 && !key.chars().any(char::is_control) {
        return input::type_text(key).map_err(|_| "Keyboard unavailable".into());
    }
    if matches!(
        key,
        "Backspace"
            | "Enter"
            | "Delete"
            | "ArrowLeft"
            | "ArrowRight"
            | "ArrowUp"
            | "ArrowDown"
            | "Home"
            | "End"
    ) {
        return input::key(key, KeyAction::Click).map_err(|_| "Keyboard unavailable".into());
    }
    Err("Unsupported key".into())
}

pub fn manual_input(
    focused: bool,
    state: &Assistance,
    session: String,
    id: String,
    event: ManualEvent,
) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "Session unavailable")?;
    let share = guard
        .as_mut()
        .filter(|s| s.session == session && s.control.as_deref() == Some(id.as_str()))
        .ok_or("Permission ended")?;
    #[cfg(target_os = "macos")]
    if macos::screen_permission(false).is_err()
        || input::check_permission() != InputPermission::Granted
    {
        share.control = None;
        return Err("Permission ended".into());
    }
    let (window_id, pid) = match share.source {
        Source::Window { id, pid } => (id, pid),
        #[cfg(windows)]
        Source::Display { id } => {
            if windows_display::require_user_desktop().is_err() {
                share.control = None;
                return Err("Permission ended".into());
            }
            let display = selected_display(id).map_err(|why| {
                share.control = None;
                why
            })?;
            return windows_display::apply(&display, event);
        }
        #[cfg(target_os = "macos")]
        Source::Display { id: display_id } => {
            if selected_display(display_id).is_err() {
                share.control = None;
                return Err("Selected display disconnected".into());
            }
            if focused && matches!(event, ManualEvent::Key { .. }) {
                return Ok(());
            }
            let grant = share.control.clone().ok_or("Permission ended")?;
            drop(guard);
            return macos_display_input(state, &session, &grant, display_id, event);
        }
    };
    if focused {
        return Ok(());
    }
    let windows = available()?;
    let index = windows
        .iter()
        .position(|w| w.id().ok() == Some(window_id) && w.pid().ok() == Some(pid))
        .ok_or("Window closed")?;
    let target = &windows[index];
    if !selected_window_visible(&windows, index)? {
        return Ok(());
    }

    if let ManualEvent::Key { key } = event {
        return manual_key(&key);
    }
    let (x, y, button) = match event {
        ManualEvent::Click { x, y, button } => (x, y, Some(button)),
        ManualEvent::Move { x, y } => (x, y, None),
        ManualEvent::Key { .. } => unreachable!(),
    };
    let x = position(
        target.x().map_err(|_| "Unknown position")?,
        target.width().map_err(|_| "Unknown size")?,
        x,
    )?;
    let y = position(
        target.y().map_err(|_| "Unknown position")?,
        target.height().map_err(|_| "Unknown size")?,
        y,
    )?;
    // Another window, including an always-on-top prompt, can cover part of the focused window.
    for other in &windows[..index] {
        if other.is_minimized().unwrap_or(false) {
            continue;
        }
        let (Ok(left), Ok(top), Ok(w), Ok(h)) =
            (other.x(), other.y(), other.width(), other.height())
        else {
            return Ok(());
        };
        if i64::from(x) >= i64::from(left)
            && i64::from(x) < i64::from(left) + i64::from(w)
            && i64::from(y) >= i64::from(top)
            && i64::from(y) < i64::from(top) + i64::from(h)
        {
            return Ok(());
        }
    }
    input::move_mouse_absolute(x, y).map_err(|_| "Pointer unavailable")?;
    if let Some(button) = button {
        input::mouse_button(button, ButtonAction::Click).map_err(|_| "Pointer unavailable")?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn same_display_grant(share: &Share, session: &str, display: u32, grant: &Arc<str>) -> bool {
    share.session == session
        && share.source == (Source::Display { id: display })
        && share
            .control
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, grant))
}

#[cfg(target_os = "macos")]
fn macos_display_input(
    state: &Assistance,
    session: &str,
    grant: &Arc<str>,
    display_id: u32,
    event: ManualEvent,
) -> Result<(), String> {
    use std::{ffi::c_void, sync::MutexGuard};
    struct Pending<'a> {
        state: &'a Assistance,
        session: &'a str,
        grant: &'a Arc<str>,
        display: u32,
        dispatch_guard: Option<MutexGuard<'a, Option<Share>>>,
    }
    // AX hit testing can involve another application. Revocation can complete while that
    // app is replying. Only the final delivery shares a short lock with local stop/revoke.
    type Allow = extern "C" fn(*mut c_void) -> bool;
    extern "C" fn allow(raw: *mut c_void) -> bool {
        // Native calls are synchronous on this Rust stack. Release the movement guard
        // before waiting for WindowServer and request a new guard for the button.
        let pending = unsafe { &mut *raw.cast::<Pending<'_>>() };
        if pending.dispatch_guard.is_some() {
            return false;
        }
        let Ok(lock) = pending.state.0.lock() else {
            return false;
        };
        if !lock
            .as_ref()
            .is_some_and(|s| same_display_grant(s, pending.session, pending.display, pending.grant))
        {
            return false;
        }
        pending.dispatch_guard = Some(lock);
        true
    }
    extern "C" fn release(raw: *mut c_void) {
        let pending = unsafe { &mut *raw.cast::<Pending<'_>>() };
        pending.dispatch_guard.take();
    }
    let mut pending = Pending {
        state,
        session,
        grant,
        display: display_id,
        dispatch_guard: None,
    };
    let context = (&mut pending as *mut Pending<'_>).cast::<c_void>();
    extern "C" {
        fn lume_display_pointer(
            display: u32,
            x: f64,
            y: f64,
            button: i32,
            context: *mut c_void,
            allow: Allow,
            release: extern "C" fn(*mut c_void),
        ) -> bool;
        fn lume_display_key(
            display: u32,
            code: u16,
            text: *const u16,
            length: usize,
            context: *mut c_void,
            allow: Allow,
        ) -> bool;
    }
    match event {
        ManualEvent::Move { x, y } | ManualEvent::Click { x, y, .. } => {
            if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
                return Err("Invalid position".into());
            }
            let button = match event {
                ManualEvent::Click {
                    button: MouseButton::Left,
                    ..
                } => 0,
                ManualEvent::Click {
                    button: MouseButton::Right,
                    ..
                } => 1,
                ManualEvent::Click {
                    button: MouseButton::Middle,
                    ..
                } => 2,
                _ => -1,
            };
            unsafe { lume_display_pointer(display_id, x, y, button, context, allow, release) }
        }
        ManualEvent::Key { key } => {
            let code = match key.as_str() {
                "Backspace" => 51,
                "Enter" => 36,
                "Delete" => 117,
                "ArrowLeft" => 123,
                "ArrowRight" => 124,
                "ArrowDown" => 125,
                "ArrowUp" => 126,
                "Home" => 115,
                "End" => 119,
                _ if key.chars().count() == 1 && !key.chars().any(char::is_control) => 0,
                _ => return Err("Unsupported key".into()),
            };
            let text: Vec<u16> = if code == 0 {
                key.encode_utf16().collect()
            } else {
                Vec::new()
            };
            unsafe { lume_display_key(display_id, code, text.as_ptr(), text.len(), context, allow) }
        }
    };
    // A protected or unfocused target ignores input without revoking the active grant.
    Ok(())
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
        fn CGWindowListCopyWindowInfo(options: u32, relative: u32) -> *const c_void;
        static kCGWindowNumber: *const c_void;
        static kCGWindowOwnerPID: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFNumberGetValue(number: *const c_void, kind: isize, value: *mut c_void) -> u8;
        fn CFRelease(object: *const c_void);
    }
    pub fn screen_permission(request: bool) -> Result<(), &'static str> {
        // The request is made only during an explicit local selection, never on a polling tick.
        if unsafe {
            CGPreflightScreenCaptureAccess() || (request && CGRequestScreenCaptureAccess())
        } {
            Ok(())
        } else {
            Err("Screen recording permission required")
        }
    }

    pub fn owned_window_exists(id: u32, pid: u32) -> Result<bool, &'static str> {
        // Both the picker and OptionIncludingWindow omit minimised windows on macOS.
        // OptionAll retains offscreen identities. Read only number and owner, never their pixels.
        const ALL_WINDOWS: u32 = 0;
        const SIGNED_64: isize = 4;
        unsafe {
            let rows = CGWindowListCopyWindowInfo(ALL_WINDOWS, 0);
            if rows.is_null() {
                return Err("Window list unavailable");
            }
            let exists = (0..CFArrayGetCount(rows)).any(|index| {
                let row = CFArrayGetValueAtIndex(rows, index);
                let number = |key| {
                    let raw = CFDictionaryGetValue(row, key);
                    let mut value: i64 = 0;
                    if raw.is_null()
                        || CFNumberGetValue(raw, SIGNED_64, (&mut value as *mut i64).cast()) == 0
                    {
                        None
                    } else {
                        u32::try_from(value).ok()
                    }
                };
                number(kCGWindowNumber) == Some(id) && number(kCGWindowOwnerPID) == Some(pid)
            });
            CFRelease(rows);
            Ok(exists)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn display_needs_local_control_approval_and_stop_revokes_the_source() {
        let session = "12345678-1234-1234-1234-123456789012".to_owned();
        let state = Assistance(Mutex::new(Some(Share {
            session: session.clone(),
            source: Source::Display { id: 7451 },
            control: None,
        })));
        assert_eq!(
            grant_control(false, &state, session.clone(), session.clone()).unwrap_err(),
            "Local approval and accessibility permission required"
        );
        assert!(manual_input(
            false,
            &state,
            session.clone(),
            session.clone(),
            ManualEvent::Move { x: 0.5, y: 0.5 }
        )
        .is_err());
        end_share(&state, session.clone());
        assert_eq!(share_frame(&state, session).unwrap_err(), "Session ended");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_input_resolved_before_revocation_cannot_use_a_new_grant_or_display() {
        let first = Arc::<str>::from("permission");
        let mut share = Share {
            session: "session".into(),
            source: Source::Display { id: 12 },
            control: Some(first.clone()),
        };
        assert!(same_display_grant(&share, "session", 12, &first));
        assert!(!same_display_grant(&share, "other", 12, &first));
        assert!(!same_display_grant(&share, "session", 13, &first));
        share.control = None;
        assert!(!same_display_grant(&share, "session", 12, &first));
        share.control = Some(Arc::from("permission"));
        assert!(!same_display_grant(&share, "session", 12, &first));
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    #[test]
    fn display_capture_is_unavailable_on_linux() {
        let session = "12345678-1234-1234-1234-123456789012".to_owned();
        let state = Assistance::default();
        assert!(share_displays().unwrap().is_empty());
        assert!(begin_display_share(true, &state, session.clone(), 1).is_err());
        assert_eq!(share_frame(&state, session).unwrap_err(), "Session ended");
    }

    #[test]
    fn maps_only_points_inside_the_shared_window() {
        assert_eq!(position(-400, 400, 0.0), Ok(-400));
        assert_eq!(position(-400, 400, 1.0), Ok(-1));
        for value in [-0.01, 1.01, f64::NAN] {
            assert!(position(0, 100, value).is_err());
        }
        assert!(position(0, 0, 0.5).is_err());
    }
}

#[cfg(all(test, windows))]
mod windows_session_tests {
    use super::*;
    #[test]
    fn customer_can_share_a_monitor_then_stop_it() {
        let session = "12345678-1234-1234-1234-123456789012".to_owned();
        let state = Assistance::default();
        let choices = share_displays().expect("Windows display picker");
        let monitor = choices
            .first()
            .expect("Expected a selectable Windows monitor")
            .id;
        assert!(begin_display_share(false, &state, session.clone(), monitor).is_err());
        begin_display_share(true, &state, session.clone(), monitor).expect("Local display consent");
        let bytes = share_frame(&state, session.clone()).expect("First monitor frame");
        assert_eq!(&bytes[..2], &[0xff, 0xd8]);
        let grant = "87654321-4321-4321-4321-210987654321".to_owned();
        assert!(manual_input(
            false,
            &state,
            session.clone(),
            grant.clone(),
            ManualEvent::Move { x: 0.5, y: 0.5 }
        )
        .is_err());
        grant_control(true, &state, session.clone(), grant.clone()).expect("Local control consent");
        revoke_control(&state, session.clone());
        assert!(manual_input(
            false,
            &state,
            session.clone(),
            grant,
            ManualEvent::Move { x: 0.5, y: 0.5 }
        )
        .is_err());
        end_share(&state, session.clone());
        assert!(share_frame(&state, session).is_err());
    }
}
