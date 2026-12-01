//! Attended control on the monitor selected in Lume's local picker.
use super::{input, manual_key, position, ButtonAction, ManualEvent};
use std::mem::{size_of, size_of_val};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
    System::StationsAndDesktops::{
        CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS, UOI_NAME,
    },
    UI::WindowsAndMessaging::{
        GetAncestor, GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetGUIThreadInfo,
        GetPhysicalCursorPos, GetShellWindow, GetWindowThreadProcessId, SetPhysicalCursorPos,
        WindowFromPhysicalPoint, GA_ROOT, GA_ROOTOWNER, GUITHREADINFO,
    },
};
use xcap::Monitor;

pub(super) fn require_user_desktop() -> Result<(), &'static str> {
    // Query only the active desktop name. Never attach to or switch desktops.
    unsafe {
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if !desktop.is_null() {
            let mut name = [0u16; 64];
            let mut used = 0;
            let ok = GetUserObjectInformationW(
                desktop,
                UOI_NAME,
                name.as_mut_ptr().cast(),
                size_of_val(&name) as u32,
                &mut used,
            );
            CloseDesktop(desktop);
            if ok != 0
                && name
                    .split(|&v| v == 0)
                    .next()
                    .is_some_and(|s| s.iter().copied().eq("Default".encode_utf16()))
            {
                return Ok(());
            }
        }
    }
    Err("Interactive desktop unavailable")
}

fn application_window(hwnd: HWND) -> Option<HWND> {
    if hwnd.is_null() {
        return None;
    }
    unsafe {
        let root = GetAncestor(hwnd, GA_ROOT);
        let owner = GetAncestor(hwnd, GA_ROOTOWNER);
        if root.is_null()
            || owner.is_null()
            || root == GetDesktopWindow()
            || root == GetShellWindow()
        {
            return None;
        }
        for window in [root, owner] {
            let mut pid = 0;
            GetWindowThreadProcessId(window, &mut pid);
            if pid == 0 || pid == std::process::id() {
                return None;
            }
        }
        let mut class = [0u16; 128];
        let count = GetClassNameW(root, class.as_mut_ptr(), class.len() as i32);
        if count <= 0 {
            return None;
        }
        let class = String::from_utf16_lossy(&class[..count as usize]);
        if matches!(
            class.as_str(),
            "#32770" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "Progman" | "WorkerW"
        ) {
            return None;
        }
        Some(root)
    }
}

fn inside(bounds: (i32, i32, u32, u32), rect: RECT) -> bool {
    let (left, top, width, height) = bounds;
    rect.left >= left
        && rect.top >= top
        && rect.right > rect.left
        && rect.bottom > rect.top
        && i64::from(rect.right) <= i64::from(left) + i64::from(width)
        && i64::from(rect.bottom) <= i64::from(top) + i64::from(height)
}

pub(super) fn apply(display: &Monitor, event: ManualEvent) -> Result<(), String> {
    let bounds = (
        display.x().map_err(|_| "Display bounds unavailable")?,
        display.y().map_err(|_| "Display bounds unavailable")?,
        display.width().map_err(|_| "Display bounds unavailable")?,
        display.height().map_err(|_| "Display bounds unavailable")?,
    );
    let mut focus = GUITHREADINFO::default();
    focus.cbSize = size_of::<GUITHREADINFO>() as u32;
    // Windows may direct input to a menu, a dragged window or another mouse capture.
    if unsafe { GetGUIThreadInfo(0, &mut focus) } == 0
        || !focus.hwndCapture.is_null()
        || !focus.hwndMenuOwner.is_null()
        || !focus.hwndMoveSize.is_null()
    {
        return Ok(());
    }
    match event {
        ManualEvent::Key { key } => {
            let front = unsafe { GetForegroundWindow() };
            if application_window(front) != Some(front)
                || application_window(focus.hwndFocus) != Some(front)
            {
                return Ok(());
            }
            let mut rect = RECT::default();
            let result = unsafe {
                DwmGetWindowAttribute(
                    front,
                    DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                    (&mut rect as *mut RECT).cast(),
                    size_of::<RECT>() as u32,
                )
            };
            if result >= 0 && inside(bounds, rect) && unsafe { GetForegroundWindow() } == front {
                manual_key(&key)?;
            }
        }
        ManualEvent::Move { x, y } | ManualEvent::Click { x, y, .. } => {
            let point = POINT {
                x: position(bounds.0, bounds.2, x)?,
                y: position(bounds.1, bounds.3, y)?,
            };
            let target = || application_window(unsafe { WindowFromPhysicalPoint(point) });
            let Some(window) = target() else {
                return Ok(());
            };
            // enigo's absolute mode maps to the primary screen. Use physical desktop pixels here.
            if unsafe { SetPhysicalCursorPos(point.x, point.y) } == 0 {
                return Err("Pointer unavailable".into());
            }
            if let ManualEvent::Click { button, .. } = event {
                let mut actual = POINT::default();
                if unsafe { GetPhysicalCursorPos(&mut actual) } != 0
                    && actual.x == point.x
                    && actual.y == point.y
                    && target() == Some(window)
                {
                    require_user_desktop()?;
                    input::mouse_button(button, ButtonAction::Click)
                        .map_err(|_| "Pointer unavailable")?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keyboard_stays_on_the_selected_monitor() {
        let monitor = (-1920, 0, 1920, 1080);
        let mut rect = RECT {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
        };
        assert!(inside(monitor, rect));
        rect.right = 1;
        assert!(!inside(monitor, rect));
        rect.left = 10;
        assert!(!inside(monitor, rect));
    }
}
