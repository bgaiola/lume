use crate::input::{self, ButtonAction, InputPermission, KeyAction, MouseButton};
use image::{codecs::jpeg::JpegEncoder, DynamicImage};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use xcap::Window;

#[derive(Default)]
pub struct Assistance(Mutex<Option<Share>>);
struct Share {
    session: String,
    window_id: u32,
    pid: u32,
    control: Option<String>,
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
        window_id,
        pid,
        control: None,
    });
    Ok(())
}

fn matches_window(w: &Window, share: &Share) -> bool {
    w.id().ok() == Some(share.window_id) && w.pid().ok() == Some(share.pid)
}

fn selected_window_visible(windows: &[Window], index: usize) -> Result<bool, String> {
    let target = &windows[index];
    if !target.is_focused().map_err(|_| "Window focus unavailable")?
        || target.is_minimized().map_err(|_| "Window state unavailable")?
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
    let (id, pid) = {
        let guard = state.0.lock().map_err(|_| "Session unavailable")?;
        let share = guard
            .as_ref()
            .filter(|s| s.session == session)
            .ok_or("Session ended")?;
        (share.window_id, share.pid)
    };
    let bytes = {
        let windows = available()?;
        let index = windows.iter()
            .position(|w| w.id().ok() == Some(id) && w.pid().ok() == Some(pid))
            .ok_or("Window closed")?;
        // An empty response is an explicit privacy pause. A black JPEG may be real content.
        if !selected_window_visible(&windows, index)? {
            return Ok(Vec::new());
        }
        let frame = DynamicImage::ImageRgba8(
            windows[index].capture_image().map_err(|_| "Window capture failed")?,
        );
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
    };
    let guard = state.0.lock().map_err(|_| "Session unavailable")?;
    if !guard.as_ref().is_some_and(|s| s.session == session && s.window_id == id && s.pid == pid) {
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
    if !focused || id.len() != 36 || input::check_permission() != InputPermission::Granted {
        return Err("Local approval and accessibility permission required".into());
    }
    let mut guard = state.0.lock().map_err(|_| "Session unavailable")?;
    let share = guard
        .as_mut()
        .filter(|s| s.session == session)
        .ok_or("Session ended")?;
    share.control = Some(id);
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

pub fn manual_input(
    focused: bool,
    state: &Assistance,
    session: String,
    id: String,
    event: ManualEvent,
) -> Result<(), String> {
    let guard = state.0.lock().map_err(|_| "Session unavailable")?;
    let share = guard
        .as_ref()
        .filter(|s| s.session == session && s.control.as_ref() == Some(&id))
        .ok_or("Permission ended")?;
    if focused {
        return Ok(());
    }
    let windows = available()?;
    let index = windows
        .iter()
        .position(|w| matches_window(w, share))
        .ok_or("Window closed")?;
    let target = &windows[index];
    if !selected_window_visible(&windows, index)? {
        return Ok(());
    }

    if let ManualEvent::Key { key } = event {
        if key.chars().count() == 1 && !key.chars().any(char::is_control) {
            return input::type_text(&key).map_err(|_| "Keyboard unavailable".into());
        }
        if matches!(
            key.as_str(),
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
            return input::key(&key, KeyAction::Click).map_err(|_| "Keyboard unavailable".into());
        }
        return Err("Unsupported key".into());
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

#[cfg(test)]
mod tests {
    use super::*;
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
