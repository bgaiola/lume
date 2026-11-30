pub mod capture;
pub mod input;
pub mod assistance;
mod commands;

pub fn run() {
    tauri::Builder::default()
        .manage(assistance::Assistance::default())
        .invoke_handler(tauri::generate_handler![
            commands::share_windows, commands::begin_share, commands::share_displays,
            commands::begin_display_share, commands::share_frame,
            commands::grant_control, commands::manual_input, commands::revoke_control, commands::end_share
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lume desktop");
}
