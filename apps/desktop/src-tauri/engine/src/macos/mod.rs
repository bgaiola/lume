//! macOS 13 and later.
mod access;
mod eye;
mod hands;
mod keyboard;
mod screen;

use crate::{
    action::{Held, ManualInput},
    desktop::*,
    share::Permit,
};
use dispatch2::DispatchQueue;
use hands::Hands;
use objc2::{rc::autoreleasepool, MainThreadMarker};
use objc2_foundation::{NSDictionary, NSString, NSURLQuarantinePropertiesKey, NSURL};
use std::{path::Path, process::Command, sync::mpsc::channel, time::Duration};

pub use hands::keep_out;

/// How long the thread that draws the window can take to answer.
const PATIENCE: Duration = Duration::from_millis(500);

pub(crate) struct System {
    owner: i32,
    hands: Hands,
}

impl System {
    pub fn new(owner: u32) -> Self {
        let owner = owner as i32;
        Self {
            owner,
            hands: Hands::new(owner),
        }
    }
}

impl Desktop for System {
    fn monitors(&self) -> Result<Vec<Monitor>, String> {
        let monitors = autoreleasepool(|_| screen::monitors());
        if monitors.is_empty() {
            return Err("Monitor list unavailable".into());
        }
        Ok(monitors)
    }
    fn windows(&self) -> Result<Vec<OpenWindow>, String> {
        // Without the permission the system gives them without a title.
        access::may_show(false)?;
        Ok(autoreleasepool(|_| screen::windows(self.owner)))
    }
    fn may_show(&self, ask: bool) -> Result<(), String> {
        access::may_show(ask)
    }
    fn may_act(&self, ask: bool) -> Result<(), String> {
        autoreleasepool(|_| access::may_act(ask))
    }
    fn capture(&self, source: Source) -> Result<Box<dyn Capture>, Lost> {
        Ok(Box::new(eye::Eye::open(source, self.owner)))
    }
    fn target(&self, point: Option<(i32, i32)>) -> Option<Target> {
        // The person may have gone to a password while a program was answering.
        if keyboard::is_private() {
            return None;
        }
        autoreleasepool(|_| match point {
            Some(point) => screen::window_at(point).map(|window| Target(window.into())),
            None => screen::in_front(&screen::screens()).map(|front| front.target()),
        })
    }
    fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal> {
        autoreleasepool(|_| self.hands.act(aim, action, permit))
    }
    fn let_go(&self, held: &Held) -> bool {
        autoreleasepool(|_| self.hands.let_go(held));
        true
    }
}

/// Some questions only have an answer in the main thread, the one that draws the window. When it is busy
/// for too long there is none.
fn on_main<T: Send + 'static>(
    ask: impl FnOnce(MainThreadMarker) -> T + Send + 'static,
) -> Option<T> {
    if let Some(main) = MainThreadMarker::new() {
        return Some(ask(main));
    }
    let (tell, told) = channel();
    DispatchQueue::main().exec_async(move || {
        if let Some(main) = MainThreadMarker::new() {
            let _ = tell.send(ask(main));
        }
    });
    told.recv_timeout(PATIENCE).ok()
}

/// Opens the folder of a file with the file selected.
pub(crate) fn reveal(path: &Path) -> Result<(), String> {
    let shown = Command::new("/usr/bin/open").arg("-R").arg(path).status();
    if shown.is_ok_and(|status| status.success()) {
        Ok(())
    } else {
        Err("Folder unavailable".into())
    }
}

/// The system asks the person before opening for the first time what came from outside.
pub(crate) fn quarantine(path: &Path) {
    autoreleasepool(|_| {
        let file = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        let about = NSDictionary::from_slices(
            &[
                &*NSString::from_str("LSQuarantineType"),
                &*NSString::from_str("LSQuarantineAgentName"),
            ],
            &[
                &*NSString::from_str("LSQuarantineTypeOtherDownload"),
                &*NSString::from_str("Lume"),
            ],
        );
        // SAFETY: this property is a dictionary with those two texts.
        let _ = unsafe {
            file.setResourceValue_forKey_error(Some(&about), NSURLQuarantinePropertiesKey)
        };
    });
}
