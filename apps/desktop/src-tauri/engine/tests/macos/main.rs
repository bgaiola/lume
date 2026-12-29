//! The real thing on macOS: a program with a window and a box to write in, seen and controlled the way a
//! technician would. It takes the mouse and the keyboard of this computer while it lasts.
//!
//! AppKit only works in the main thread of a program, which is why these tests bring their own harness.
#[cfg(target_os = "macos")]
mod board;
#[cfg(target_os = "macos")]
mod cases;
#[cfg(target_os = "macos")]
#[path = "../common/mod.rs"]
mod common;
#[cfg(target_os = "macos")]
mod probe;
#[cfg(target_os = "macos")]
mod system;

fn main() {
    #[cfg(target_os = "macos")]
    cases::main();
}
