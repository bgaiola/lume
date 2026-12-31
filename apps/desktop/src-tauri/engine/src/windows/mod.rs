//! Windows 10 and later.
mod eye;
mod hands;
mod keyboard;
mod process;
mod screen;

use crate::{
    action::{Held, ManualInput},
    desktop::*,
    share::Permit,
};
use hands::Hands;
use screen::Measure;
use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    core::PCWSTR,
    Win32::{
        System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName},
    },
};

pub(crate) struct System {
    owner: u32,
    hands: Hands,
}

impl System {
    pub fn new(owner: u32) -> Self {
        Self {
            owner,
            hands: Hands::new(owner),
        }
    }
}

impl Desktop for System {
    fn monitors(&self) -> Result<Vec<Monitor>, String> {
        let _pixels = Measure::in_pixels();
        let screens = screen::screens();
        if screens.is_empty() {
            return Err("Monitor list unavailable".into());
        }
        Ok(screens.into_iter().map(|screen| screen.monitor).collect())
    }
    fn windows(&self) -> Result<Vec<OpenWindow>, String> {
        let _pixels = Measure::in_pixels();
        screen::windows(self.owner)
    }
    /// Every program can see the others.
    fn may_show(&self, _ask: bool) -> Result<(), String> {
        Ok(())
    }
    /// And touch them, except those opened as administrator. That is known when it happens.
    fn may_act(&self, _ask: bool) -> Result<(), String> {
        Ok(())
    }
    fn capture(&self, source: Source) -> Result<Box<dyn Capture>, Lost> {
        Ok(Box::new(eye::Eye::open(source)))
    }
    fn target(&self, point: Option<(i32, i32)>) -> Option<Target> {
        let _pixels = Measure::in_pixels();
        let window = match point {
            Some(point) => screen::window_at(point),
            None => screen::in_front(),
        };
        window.map(hands::target)
    }
    fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal> {
        let _pixels = Measure::in_pixels();
        self.hands.act(aim, action, permit)
    }
    fn give_way(&self, source: Source) {
        let _pixels = Measure::in_pixels();
        self.hands.give_way(source);
    }
    fn let_go(&self, held: &Held) -> bool {
        self.hands.let_go(held)
    }
}

/// Whether this program was opened as administrator.
pub fn is_elevated() -> bool {
    process::level(std::process::id()).is_some_and(|level| level >= process::ADMINISTRATOR)
}

/// Opens the folder of a file with the file selected.
pub(crate) fn reveal(path: &Path) -> Result<(), String> {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: `name` ends in zero and outlives the call, and what is received is given back.
    let shown = unsafe {
        let ready = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let mut item = std::ptr::null_mut();
        let shown = SHParseDisplayName(PCWSTR(name.as_ptr()), None, &mut item, 0, None)
            .and_then(|()| SHOpenFolderAndSelectItems(item, None, 0));
        CoTaskMemFree(Some(item.cast()));
        if ready {
            CoUninitialize();
        }
        shown
    };
    shown.map_err(|_| "Folder unavailable".into())
}
