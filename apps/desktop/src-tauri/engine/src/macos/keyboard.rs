//! Which key writes each character with the layout this person has.
use super::on_main;
use crate::action::{Key, Stroke};
use objc2_core_foundation::{CFData, CFRetained, CFString, CFType};
use std::{
    collections::HashMap,
    ffi::{c_ulong, c_void},
    ptr::NonNull,
};

type InputSource = NonNull<CFType>;

// The part of the old interface of the system that has no replacement.
#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyInputSourceID: *const CFString;
    static kTISPropertyUnicodeKeyLayoutData: *const CFString;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> Option<InputSource>;
    fn TISCopyCurrentASCIICapableKeyboardLayoutInputSource() -> Option<InputSource>;
    fn TISGetInputSourceProperty(source: InputSource, what: *const CFString) -> *const c_void;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        layout: *const c_void,
        code: u16,
        action: u16,
        modifiers: u32,
        keyboard: u32,
        options: u32,
        dead: *mut u32,
        room: c_ulong,
        length: *mut c_ulong,
        text: *mut u16,
    ) -> i32;
    fn IsSecureEventInputEnabled() -> u8;
}

pub(super) const COMMAND: u16 = 55;
pub(super) const SHIFT: u16 = 56;
pub(super) const OPTION: u16 = 58;
pub(super) const CONTROL: u16 = 59;

const F_KEYS: [u16; 12] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
const LEFT: u16 = 123;
const RIGHT: u16 = 124;
const DOWN: u16 = 125;
const UP: u16 = 126;

/// Keys that a Mac does not have go to the one that is in their place.
fn code(name: &str) -> Option<u16> {
    let function = || {
        let number: usize = name.strip_prefix('F')?.parse().ok()?;
        F_KEYS.get(number.checked_sub(1)?).copied()
    };
    Some(match name {
        "Enter" => 36,
        "Tab" => 48,
        "Escape" => 53,
        "Backspace" => 51,
        "Delete" => 117,
        "Insert" => 114,
        "ArrowLeft" => LEFT,
        "ArrowRight" => RIGHT,
        "ArrowDown" => DOWN,
        "ArrowUp" => UP,
        "Home" => 115,
        "End" => 119,
        "PageUp" => 116,
        "PageDown" => 121,
        "Meta" => COMMAND,
        "ContextMenu" => 110,
        "PrintScreen" => 105,
        _ => return function(),
    })
}
/// What a real keyboard says of itself with these keys: that they are arrows, and that they are not letters.
pub(super) fn nature(code: u16) -> (bool, bool) {
    let arrow = (LEFT..=UP).contains(&code);
    let named = matches!(code, 114..=117 | 119 | 121) || F_KEYS.contains(&code);
    (arrow, arrow || named)
}

/// Whether somebody is writing something that nobody else should read, like a password.
pub(super) fn is_private() -> bool {
    // SAFETY: only a question.
    unsafe { IsSecureEventInputEnabled() != 0 }
}

/// The keys that write each character, with as little as possible held.
type Letters = HashMap<char, Stroke>;

#[derive(Default)]
pub(super) struct Keyboard {
    name: String,
    letters: Letters,
    /// Russian and Greek keyboards have another one for the combinations.
    latin: Letters,
}

impl Keyboard {
    /// The person can change of language at any time. If the main thread is busy, the last one is used.
    pub fn refresh(&mut self) {
        let known = self.name.clone();
        let new = on_main(move |_| {
            // SAFETY: this is the main thread, the only one that can ask. What is copied is given back.
            unsafe {
                let source = CFRetained::from_raw(TISCopyCurrentKeyboardLayoutInputSource()?);
                let name = name(&source)?;
                if name == known {
                    return None;
                }
                let latin = TISCopyCurrentASCIICapableKeyboardLayoutInputSource();
                let latin = latin.map(|latin| CFRetained::from_raw(latin));
                let kind = LMGetKbdType().into();
                Some(Self {
                    name,
                    letters: letters(&source, kind),
                    latin: latin.map(|latin| letters(&latin, kind)).unwrap_or_default(),
                })
            }
        });
        if let Some(Some(new)) = new {
            *self = new;
        }
    }

    /// The key for a combination.
    pub fn find(&self, key: Key) -> Option<Stroke> {
        match key {
            Key::Named(name) => code(name).map(|code| Stroke {
                code,
                shift: false,
                third: false,
            }),
            Key::Character(letter) => {
                let letters = [&self.letters, &self.latin].into_iter();
                letters
                    .filter_map(|letters| letters.get(&letter))
                    .next()
                    .copied()
            }
        }
    }
    /// The key for a text, when it does not need Option: programs could take that for a combination.
    pub fn direct(&self, letter: char) -> Option<Stroke> {
        let stroke = self.letters.get(&letter);
        stroke.filter(|stroke| !stroke.third).copied()
    }
}

/// # Safety
/// In the main thread.
unsafe fn name(source: &CFRetained<CFType>) -> Option<String> {
    let name = TISGetInputSourceProperty(CFRetained::as_ptr(source), kTISPropertyInputSourceID);
    let name = name.cast::<CFString>().as_ref()?;
    Some(name.to_string())
}
/// # Safety
/// In the main thread.
unsafe fn letters(source: &CFRetained<CFType>, kind: u32) -> Letters {
    let what = kTISPropertyUnicodeKeyLayoutData;
    let layout = TISGetInputSourceProperty(CFRetained::as_ptr(source), what);
    let Some(layout) = layout.cast::<CFData>().as_ref() else {
        return Letters::default();
    };
    read(layout.byte_ptr().cast(), kind)
}

/// # Safety
/// `layout` has to be one of the system.
unsafe fn read(layout: *const c_void, kind: u32) -> Letters {
    let mut letters = Letters::default();
    for (shift, third) in [(false, false), (true, false), (false, true), (true, true)] {
        for code in (0..128).filter(|code| !is_in_the_keypad(*code)) {
            if let Some(letter) = written(layout, kind, code, shift, third) {
                letters
                    .entry(letter)
                    .or_insert(Stroke { code, shift, third });
            }
        }
    }
    letters
}
fn is_in_the_keypad(code: u16) -> bool {
    matches!(code, 65 | 67 | 69 | 71 | 75 | 76 | 78 | 81..=92)
}
/// # Safety
/// `layout` has to be one of the system.
unsafe fn written(
    layout: *const c_void,
    kind: u32,
    code: u16,
    shift: bool,
    third: bool,
) -> Option<char> {
    const PRESS: u16 = 0;
    const SHIFTED: u32 = 0x02;
    const OPTIONED: u32 = 0x08;
    let modifiers = u32::from(shift) * SHIFTED + u32::from(third) * OPTIONED;
    let (mut dead, mut length, mut text) = (0, 0, [0; 4]);
    let known = UCKeyTranslate(
        layout,
        code,
        PRESS,
        modifiers,
        kind,
        0,
        &mut dead,
        text.len() as c_ulong,
        &mut length,
        text.as_mut_ptr(),
    );
    // An accent waits for the letter it goes on.
    if known != 0 || dead != 0 {
        return None;
    }
    let mut letters = char::decode_utf16(text.into_iter().take(length as usize));
    match (letters.next(), letters.next()) {
        (Some(Ok(letter)), None) if !letter.is_control() => Some(letter),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::action::NAMED_KEYS;

    #[test]
    fn every_key_with_a_name_is_somewhere() {
        let keyboard = Keyboard::default();
        let mut codes: Vec<_> = NAMED_KEYS
            .iter()
            .map(|name| keyboard.find(Key::Named(name)).expect(name).code)
            .collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), NAMED_KEYS.len());
        assert_eq!(code("F13"), None);
        assert_eq!(code("F0"), None);
        assert_eq!(nature(code("ArrowUp").unwrap()), (true, true));
        assert_eq!(nature(code("PageDown").unwrap()), (false, true));
        assert_eq!(nature(code("Enter").unwrap()), (false, false));
    }
}
