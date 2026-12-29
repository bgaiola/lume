//! The window of Lume for Windows and macOS. What is done on the customer's computer is in `lume-engine`,
//! and what the customer sees is the page of apps/client-web.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(windows, target_os = "macos"))]
mod app;
#[cfg(any(windows, target_os = "macos", test))]
mod asked;
#[cfg(any(windows, target_os = "macos", test))]
mod page;
#[cfg(any(windows, target_os = "macos", test))]
mod place;

#[cfg_attr(target_os = "macos", path = "macos.rs")]
#[cfg_attr(windows, path = "windows.rs")]
#[cfg(any(windows, target_os = "macos"))]
mod system;

#[cfg(any(windows, target_os = "macos"))]
fn main() {
    app::run();
}
#[cfg(not(any(windows, target_os = "macos")))]
fn main() {
    eprintln!("Lume for Linux is in apps/desktop/linux.");
    std::process::exit(1);
}
