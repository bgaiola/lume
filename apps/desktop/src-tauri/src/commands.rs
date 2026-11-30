use crate::assistance::{self, Assistance, Choice, DisplayChoice, ManualEvent};
use tauri::{ipc::Response, State, WebviewWindow};

fn local(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| "Invalid window")?;
    if window.label() == "main" && url.path() == "/support/index.html" {
        Ok(())
    } else {
        Err("Open the customer application".into())
    }
}

#[cfg(windows)]
fn customer_window_focused(window: &WebviewWindow) -> Result<bool, String> {
    use std::ffi::c_void;

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
    }

    let customer = window.hwnd().map_err(|_| "Customer window unavailable")?;
    // The WebView2 child can have keyboard focus while its parent is the foreground window.
    // SAFETY: GetForegroundWindow takes no arguments and returns a borrowed window handle.
    let foreground = unsafe { GetForegroundWindow() };
    if foreground.is_null() {
        return Err("Foreground window unavailable".into());
    }
    Ok(foreground == customer.0)
}

#[cfg(not(windows))]
fn customer_window_focused(window: &WebviewWindow) -> Result<bool, String> {
    window.is_focused().map_err(|_| "Window focus unavailable".into())
}

#[tauri::command]
pub fn share_windows(window: WebviewWindow) -> Result<Vec<Choice>, String> {
    local(&window)?;
    assistance::share_windows(std::process::id())
}
#[tauri::command]
pub fn share_displays(window: WebviewWindow) -> Result<Vec<DisplayChoice>, String> {
    local(&window)?;
    assistance::share_displays()
}
#[tauri::command]
pub fn begin_display_share(
    window: WebviewWindow,
    state: State<Assistance>,
    session: String,
    display_id: u32,
) -> Result<(), String> {
    local(&window)?;
    assistance::begin_display_share(customer_window_focused(&window)?, &state, session, display_id)
}
#[tauri::command]
pub fn begin_share(
    window: WebviewWindow,
    state: State<Assistance>,
    session: String,
    window_id: u32,
) -> Result<(), String> {
    local(&window)?;
    assistance::begin_share(
        customer_window_focused(&window)?,
        std::process::id(),
        &state,
        session,
        window_id,
    )
}
#[tauri::command]
pub async fn share_frame(
    window: WebviewWindow,
    state: State<'_, Assistance>,
    session: String,
) -> Result<Response, String> {
    local(&window)?;
    assistance::share_frame(&state, session).map(Response::new)
}
#[tauri::command]
pub fn grant_control(
    window: WebviewWindow,
    state: State<Assistance>,
    session: String,
    id: String,
) -> Result<(), String> {
    local(&window)?;
    assistance::grant_control(customer_window_focused(&window)?, &state, session, id)
}
#[tauri::command]
pub fn revoke_control(state: State<Assistance>, session: String) {
    assistance::revoke_control(&state, session);
}
#[tauri::command]
pub fn end_share(state: State<Assistance>, session: String) {
    assistance::end_share(&state, session);
}
#[tauri::command]
pub fn manual_input(
    window: WebviewWindow,
    state: State<Assistance>,
    session: String,
    id: String,
    event: ManualEvent,
) -> Result<(), String> {
    local(&window)?;
    assistance::manual_input(
        customer_window_focused(&window)?,
        &state,
        session,
        id,
        event,
    )
}
