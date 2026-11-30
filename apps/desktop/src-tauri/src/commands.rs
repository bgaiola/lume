use crate::assistance::{self, Assistance, Choice, ManualEvent};
use tauri::{ipc::Response, State, WebviewWindow};

fn local(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| "Invalid window")?;
    if window.label() == "main" && url.path() == "/support/index.html" {
        Ok(())
    } else {
        Err("Open the customer application".into())
    }
}

#[tauri::command]
pub fn share_windows(window: WebviewWindow) -> Result<Vec<Choice>, String> {
    local(&window)?;
    assistance::share_windows(std::process::id())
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
        window.is_focused().unwrap_or(false),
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
    assistance::grant_control(window.is_focused().unwrap_or(false), &state, session, id)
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
        window.is_focused().unwrap_or(true),
        &state,
        session,
        id,
        event,
    )
}
