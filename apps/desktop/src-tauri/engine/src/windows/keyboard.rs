//! Which key writes each thing in the keyboard of the program that will receive it.
use crate::action::{Key, Stroke};
use windows::Win32::{
    Foundation::HWND,
    UI::{
        Input::KeyboardAndMouse::{
            GetKeyboardLayout, MapVirtualKeyExW, VkKeyScanExW, HKL, MAPVK_VK_TO_VSC_EX,
            VIRTUAL_KEY, VK_APPS, VK_BACK, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1, VK_HOME,
            VK_INSERT, VK_LEFT, VK_LWIN, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SNAPSHOT,
            VK_TAB, VK_UP,
        },
        WindowsAndMessaging::GetWindowThreadProcessId,
    },
};

/// In a scan code, that the key is one of those added after the first keyboards.
pub(super) const EXTENDED: u16 = 0xE000;

/// A key, by its place and by the name Windows gives it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Found {
    pub name: VIRTUAL_KEY,
    pub stroke: Stroke,
}

/// Each window can have a language of its own.
pub(super) fn layout_of(window: HWND) -> HKL {
    // SAFETY: only questions.
    unsafe { GetKeyboardLayout(GetWindowThreadProcessId(window, None)) }
}

pub(super) fn find(key: Key, layout: HKL) -> Option<Found> {
    let (name, code, state) = match key {
        Key::Named(name) => {
            let (name, code) = named(name)?;
            (name, code, 0)
        }
        Key::Character(letter) => {
            let (name, state) = written(letter, layout)?;
            // SAFETY: only a question.
            let code = unsafe { MapVirtualKeyExW(name.0.into(), MAPVK_VK_TO_VSC_EX, Some(layout)) };
            (name, code as u16, state)
        }
    };
    const SHIFT: u8 = 1;
    const CONTROL_AND_ALT: u8 = 6;
    Some(Found {
        name,
        stroke: Stroke {
            code,
            shift: state & SHIFT != 0,
            third: state & CONTROL_AND_ALT == CONTROL_AND_ALT,
        },
    })
}
/// The key that writes a letter, and what has to be held with it.
fn written(letter: char, layout: HKL) -> Option<(VIRTUAL_KEY, u8)> {
    let mut units = [0; 2];
    let [unit] = letter.encode_utf16(&mut units) else {
        return None;
    };
    // SAFETY: only a question.
    let answer = unsafe { VkKeyScanExW(*unit, layout) };
    if answer != -1 {
        let [name, state] = answer.to_le_bytes();
        return Some((VIRTUAL_KEY(name.into()), state));
    }
    // Greek or Russian keyboards write other letters, and their combinations go by the Latin ones.
    letter.is_ascii_alphanumeric().then(|| {
        let name = letter.to_ascii_uppercase() as u16;
        (VIRTUAL_KEY(name), 0)
    })
}
fn named(name: &str) -> Option<(VIRTUAL_KEY, u16)> {
    let extended = |name, code| (name, EXTENDED | code);
    Some(match name {
        "Enter" => (VK_RETURN, 0x1C),
        "Tab" => (VK_TAB, 0x0F),
        "Escape" => (VK_ESCAPE, 0x01),
        "Backspace" => (VK_BACK, 0x0E),
        "Delete" => extended(VK_DELETE, 0x53),
        "Insert" => extended(VK_INSERT, 0x52),
        "ArrowLeft" => extended(VK_LEFT, 0x4B),
        "ArrowRight" => extended(VK_RIGHT, 0x4D),
        "ArrowUp" => extended(VK_UP, 0x48),
        "ArrowDown" => extended(VK_DOWN, 0x50),
        "Home" => extended(VK_HOME, 0x47),
        "End" => extended(VK_END, 0x4F),
        "PageUp" => extended(VK_PRIOR, 0x49),
        "PageDown" => extended(VK_NEXT, 0x51),
        "Meta" => extended(VK_LWIN, 0x5B),
        "ContextMenu" => extended(VK_APPS, 0x5D),
        "PrintScreen" => extended(VK_SNAPSHOT, 0x37),
        _ => {
            let number: u16 = name.strip_prefix('F')?.parse().ok()?;
            let code = match number {
                1..=10 => 0x3A + number,
                11 | 12 => 0x4C + number,
                _ => return None,
            };
            (VIRTUAL_KEY(VK_F1.0 + number - 1), code)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::action::NAMED_KEYS;
    use windows::{
        core::w,
        Win32::UI::Input::KeyboardAndMouse::{
            LoadKeyboardLayoutW, KLF_NOTELLSHELL, VK_C, VK_F11, VK_F12, VK_OEM_5, VK_SPACE,
        },
    };

    fn layout(name: windows::core::PCWSTR) -> HKL {
        // SAFETY: a layout stays loaded and harms nobody.
        unsafe { LoadKeyboardLayoutW(name, KLF_NOTELLSHELL) }.unwrap()
    }
    fn stroke(letter: char, layout: HKL) -> Option<Stroke> {
        find(Key::Character(letter), layout).map(|found| found.stroke)
    }

    #[test]
    fn every_key_with_a_name_is_somewhere() {
        for name in NAMED_KEYS {
            assert!(named(name).is_some(), "{name}");
        }
        assert_eq!(named("F1").map(|(_, code)| code), Some(0x3B));
        assert_eq!(named("F10").map(|(_, code)| code), Some(0x44));
        assert_eq!(named("F11"), Some((VK_F11, 0x57)));
        assert_eq!(named("F12"), Some((VK_F12, 0x58)));
        assert_eq!(named("F13"), None);
    }

    #[test]
    fn signs_are_looked_for_in_the_keyboard_of_the_window() {
        let plain = |code| Stroke {
            code,
            shift: false,
            third: false,
        };
        let american = layout(w!("00000409"));
        assert_eq!(stroke('`', american), Some(plain(0x29)));
        let shifted = Stroke {
            shift: true,
            ..plain(0x29)
        };
        assert_eq!(stroke('~', american), Some(shifted));
        assert_eq!(stroke(' ', american), Some(plain(0x39)));
        let c = find(Key::Character('c'), american).unwrap();
        assert_eq!((c.name, c.stroke), (VK_C, plain(0x2E)));

        if super::super::process::is_wine() {
            eprintln!("SKIPPED: Wine always has the keyboard of the computer where it is");
            return;
        }
        let spanish = layout(w!("0000040A"));
        assert_eq!(stroke('º', spanish), Some(plain(0x29)));
        assert_eq!(stroke('ª', spanish), Some(shifted));
        let third = Stroke {
            third: true,
            ..plain(0x29)
        };
        let slash = find(Key::Character('\\'), spanish).unwrap();
        assert_eq!((slash.name, slash.stroke), (VK_OEM_5, third));
        assert_eq!(stroke('+', spanish), Some(plain(0x1B)));
        assert_eq!(stroke('@', spanish).map(|s| s.third), Some(true));
        let space = find(Key::Character(' '), spanish).unwrap();
        assert_eq!((space.name, space.stroke.code), (VK_SPACE, 0x39));

        let russian = layout(w!("00000419"));
        assert_eq!(stroke('c', russian), Some(plain(0x2E)));
        assert_eq!(stroke('😀', russian), None);
    }
}
