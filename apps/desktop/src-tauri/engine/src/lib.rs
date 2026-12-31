//! What Lume does on the customer's computer: shows the monitor or the window they chose and acts for
//! the technician while they allow it. Knows nothing about the application that draws the interface.
//!
//! The person always decides. Every permission needs Lume's window in front, Lume's own windows are
//! never touched, and stopping lets go of whatever was pressed.
mod action;
mod capture;
mod clipboard;
mod desktop;
mod downloads;
mod links;
mod picture;
mod request;
mod share;
mod shortcuts;

#[cfg_attr(target_os = "linux", path = "linux/mod.rs")]
#[cfg_attr(target_os = "macos", path = "macos/mod.rs")]
#[cfg_attr(windows, path = "windows/mod.rs")]
mod system;

#[cfg(test)]
mod fake;
#[cfg(test)]
mod tests;

pub use action::{Button, ManualInput, Modifier};
pub use desktop::Rect;
pub use links::{code_in_arguments, code_in_link, may_open, session_code};
pub use request::{Answer, Request};
#[cfg(windows)]
pub use system::is_elevated;
#[cfg(target_os = "macos")]
pub use system::keep_out;

use clipboard::Clipboard;
use desktop::{Desktop, Source};
use downloads::Downloads;
use serde::Serialize;
use share::Share;
use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    thread,
};
use system::System;

#[derive(Debug, PartialEq, Serialize)]
pub struct WindowChoice {
    pub id: u32,
    pub title: String,
    pub app: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct DisplayChoice {
    pub id: u32,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

pub struct Engine {
    desktop: Arc<dyn Desktop>,
    share: Mutex<Option<Arc<Share>>>,
    clipboard: Clipboard,
    pub downloads: Downloads,
}

impl Engine {
    /// `owner` is the process whose windows are Lume's own.
    pub fn new(owner: u32) -> Self {
        Self::with(Arc::new(System::new(owner)))
    }
    fn with(desktop: Arc<dyn Desktop>) -> Self {
        Self {
            desktop,
            share: Mutex::default(),
            clipboard: Clipboard::default(),
            downloads: Downloads::default(),
        }
    }

    fn slot(&self) -> MutexGuard<'_, Option<Arc<Share>>> {
        self.share.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn share(&self, session: &str) -> Result<Arc<Share>, String> {
        self.slot()
            .as_ref()
            .filter(|share| share.session == session)
            .cloned()
            .ok_or_else(|| "Session ended".into())
    }

    pub fn share_windows(&self) -> Result<Vec<WindowChoice>, String> {
        let windows = self.desktop.windows()?.into_iter();
        Ok(windows
            .map(|w| WindowChoice {
                id: w.id,
                title: w.title,
                app: w.app,
            })
            .collect())
    }

    pub fn share_displays(&self) -> Result<Vec<DisplayChoice>, String> {
        let mut monitors = self.desktop.monitors()?;
        // Each system has an order of its own. This one can be explained over the phone.
        monitors.sort_by_key(|m| (!m.primary, m.bounds.x, m.bounds.y));
        Ok(monitors
            .into_iter()
            .enumerate()
            .map(|(index, monitor)| DisplayChoice {
                id: monitor.id,
                title: title(index + 1, &monitor.name),
                width: monitor.bounds.width,
                height: monitor.bounds.height,
                primary: monitor.primary,
            })
            .collect())
    }

    pub fn begin_share(&self, focused: bool, session: &str, window: u32) -> Result<(), String> {
        approve(focused, session)?;
        self.desktop.may_show(true)?;
        let windows = self.desktop.windows()?;
        let chosen = windows.iter().find(|w| w.id == window);
        let Some(chosen) = chosen else {
            return Err("Window closed".into());
        };
        let source = Source::Window {
            id: window,
            pid: chosen.pid,
        };
        self.begin(session, source, chosen.bounds);
        Ok(())
    }

    pub fn begin_display_share(
        &self,
        focused: bool,
        session: &str,
        display: u32,
    ) -> Result<(), String> {
        approve(focused, session)?;
        self.desktop.may_show(true)?;
        let area = self.place_of(display)?;
        self.begin(session, Source::Display { id: display }, area);
        Ok(())
    }

    fn place_of(&self, display: u32) -> Result<Rect, String> {
        let monitors = self.desktop.monitors()?;
        let monitor = monitors.iter().find(|m| m.id == display);
        monitor
            .map(|m| m.bounds)
            .ok_or_else(|| "Monitor disconnected".into())
    }

    fn begin(&self, session: &str, source: Source, area: Rect) {
        let share = Share::new(self.desktop.clone(), session.into(), source, area);
        // Only one share at a time. A page that was reloaded may have left the previous one.
        if let Some(previous) = self.slot().replace(share.clone()) {
            previous.end("Another share began");
        }
        thread::spawn(move || capture::run(&share));
    }

    /// Waits up to a quarter of a second for something newer than `after`. The answer is the kind (0
    /// covered, 1 picture, 2 the same picture, 3 secure screen), its number, where the pointer is as two
    /// fractions, the generation and, for a picture, a JPEG. Numbers are little endian, 4 bytes each.
    pub fn share_frame(&self, session: &str, after: u32) -> Result<Vec<u8>, String> {
        self.share(session)?.frame(after)
    }

    /// Another monitor takes an answer in Lume's window. Going back to one already shown does not, and
    /// Lume is seldom in front by then: whoever controls has clicked on something else.
    pub fn switch_display(&self, focused: bool, session: &str, display: u32) -> Result<(), String> {
        let share = self.share(session);
        let shown = share.as_ref().is_ok_and(|s| s.has_shown(display));
        approve(focused || shown, session)?;
        let share = share?;
        if matches!(share.source(), Source::Window { .. }) {
            return Err("Only a window is being shared".into());
        }
        let area = self.place_of(display)?;
        share.change(Source::Display { id: display }, area)?;
        if !shown {
            self.give_way(&share);
        }
        Ok(())
    }
    /// Only while somebody else is using the keyboard.
    fn give_way(&self, share: &Share) {
        if share.is_controlled() {
            self.desktop.give_way(share.source());
        }
    }

    pub fn grant_control(&self, focused: bool, session: &str, id: &str) -> Result<(), String> {
        approve(focused, id)?;
        let share = self.share(session)?;
        self.desktop.may_act(true)?;
        share.grant_control(id.into())?;
        self.give_way(&share);
        Ok(())
    }
    pub fn revoke_control(&self, session: &str) {
        if let Ok(share) = self.share(session) {
            share.revoke_control();
        }
    }

    /// `generation` is the one of the picture the technician was looking at. What was aimed at another is
    /// dropped, except letting go of a button.
    pub fn manual_input(
        &self,
        session: &str,
        id: &str,
        generation: u32,
        event: &ManualInput,
    ) -> Result<(), String> {
        self.share(session)?.act(id, generation, event)
    }

    pub fn grant_clipboard(&self, focused: bool, session: &str, id: &str) -> Result<(), String> {
        approve(focused, id)?;
        let share = self.share(session)?;
        share.grant_clipboard(id.into())?;
        self.give_way(&share);
        Ok(())
    }
    pub fn revoke_clipboard(&self, session: &str) {
        if let Ok(share) = self.share(session) {
            share.revoke_clipboard();
        }
    }
    pub fn clipboard_read(&self, session: &str, id: &str) -> Result<String, String> {
        let share = self.share(session)?;
        share.may_use_clipboard(id)?;
        let text = self.clipboard.read()?;
        // Another program can take seconds to answer, and the customer may have changed their mind.
        share.may_use_clipboard(id)?;
        Ok(text)
    }
    pub fn clipboard_write(&self, session: &str, id: &str, text: String) -> Result<(), String> {
        self.share(session)?.may_use_clipboard(id)?;
        self.clipboard.write(text)
    }

    pub fn end_share(&self, session: &str) {
        let mut slot = self.slot();
        if slot.as_ref().is_some_and(|share| share.session == session) {
            if let Some(share) = slot.take() {
                share.end("Stopped");
            }
        }
    }
    /// Ends whatever is being shared, for when the window closes or the page goes away.
    pub fn stop(&self) {
        if let Some(share) = self.slot().take() {
            share.end("Stopped");
        }
    }

    /// Where what is being shared is, so Lume's window can stay out of it.
    pub fn shared_area(&self) -> Option<Rect> {
        self.slot().as_ref().map(|share| share.area())
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Permissions are given with a click in Lume's window, and each one has its own identifier.
fn approve(focused: bool, id: &str) -> Result<(), String> {
    if !focused {
        Err("Local approval required".into())
    } else if id.len() != 36 {
        Err("Invalid identifier".into())
    } else {
        Ok(())
    }
}

/// Shown to the customer and to the technician. The protocol accepts 80 characters.
fn title(number: usize, name: &str) -> String {
    let name: String = name.trim().chars().take(60).collect();
    if name.is_empty() {
        format!("Monitor {number}")
    } else {
        format!("Monitor {number} · {name}")
    }
}
