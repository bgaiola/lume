//! Which keys write a text with the layout this person has. What the layout cannot write goes on keys
//! that nobody uses, for as long as Lume runs.
use super::link::{Link, GONE};
use crate::action::{Key, Modifier};
use std::{collections::HashMap, thread, time::Duration};
use x11rb::{
    connection::Connection,
    protocol::{
        xkb::{ConnectionExt as _, ID},
        xproto::{ConnectionExt as _, ModMask},
    },
};
use xkeysym::Keysym;

/// Programs read the new keys when they get to that message, and there is no way to know when.
const LEARN: Duration = Duration::from_millis(20);
const FORGET: Duration = Duration::from_millis(80);
const THIRD_LEVEL: u32 = 0xFE03;

/// A key and what has to be held with it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Stroke {
    pub code: u8,
    pub shift: bool,
    pub third: bool,
}

#[derive(Default)]
pub(super) struct Keyboard {
    /// The first key that has each symbol, by the column it is in.
    symbols: HashMap<(u32, usize), u8>,
    letters: HashMap<(char, usize), u8>,
    /// Keys without any symbol.
    unused: Vec<u8>,
    lent: Vec<(u8, u32)>,
    third: Option<u8>,
}

/// The first two columns are for the main layout, the next two for the second one, and then come the
/// signs of the main one that need Alt Gr.
const PLAIN: [usize; 2] = [0, 2];
const THIRD: usize = 4;

fn symbol(name: &str) -> u32 {
    match name {
        "Enter" => 0xFF0D,
        "Tab" => 0xFF09,
        "Escape" => 0xFF1B,
        "Backspace" => 0xFF08,
        "Delete" => 0xFFFF,
        "Insert" => 0xFF63,
        "Home" => 0xFF50,
        "ArrowLeft" => 0xFF51,
        "ArrowUp" => 0xFF52,
        "ArrowRight" => 0xFF53,
        "ArrowDown" => 0xFF54,
        "PageUp" => 0xFF55,
        "PageDown" => 0xFF56,
        "End" => 0xFF57,
        "PrintScreen" => 0xFF61,
        "ContextMenu" => 0xFF67,
        "Meta" => 0xFFEB,
        _ => {
            let number: Option<u32> = name.strip_prefix('F').and_then(|n| n.parse().ok());
            number.map_or(0, |number| 0xFFBD + number)
        }
    }
}

fn sign(key: Key) -> u32 {
    match key {
        Key::Named(name) => symbol(name),
        Key::Character(letter) => match letter as u32 {
            code @ (0x20..=0x7E | 0xA0..=0xFF) => code,
            code => 0x0100_0000 | code,
        },
    }
}

impl Keyboard {
    /// Reads the layout there is now, which the person can change at any time. Costs less than following
    /// its changes. The keys that were lent are kept while nobody else took them.
    pub fn load(&mut self, link: &Link) -> Result<(), String> {
        let setup = link.x.setup();
        let first = setup.min_keycode;
        let count = setup.max_keycode - first + 1;
        let map = link
            .x
            .get_keyboard_mapping(first, count)
            .map_err(|_| GONE)?;
        let holds = link.x.get_modifier_mapping().map_err(|_| GONE)?;
        let map = map.reply().map_err(|_| GONE)?;
        let holds = holds.reply().map_err(|_| GONE)?.keycodes;
        self.read(first, map.keysyms_per_keycode.into(), &map.keysyms, &holds);
        Ok(())
    }

    fn read(&mut self, first: u8, width: usize, map: &[u32], holds: &[u8]) {
        let lent = std::mem::take(&mut self.lent);
        *self = Self::default();
        for (code, row) in (first..=u8::MAX).zip(map.chunks_exact(width.max(1))) {
            if let Some(ours) = lent.iter().find(|(ours, _)| *ours == code) {
                if row.starts_with(&[ours.1; 2]) {
                    self.lent.push(*ours);
                    continue;
                }
            }
            if row.iter().all(|symbol| *symbol == 0) && !holds.contains(&code) {
                self.unused.push(code);
            }
            for (column, symbol) in row.iter().enumerate().filter(|(_, symbol)| **symbol != 0) {
                self.symbols.entry((*symbol, column)).or_insert(code);
                // The numbers of the keypad depend on another key being locked.
                if let (0..=0xFEFF, Some(letter)) =
                    (*symbol & 0xFFFF, Keysym::new(*symbol).key_char())
                {
                    self.letters.entry((letter, column)).or_insert(code);
                }
            }
        }
        self.third = self.symbols.get(&(THIRD_LEVEL, 0)).copied();
    }

    /// The left one, or the right one when it is the only one.
    pub fn modifier(&self, modifier: Modifier) -> Option<u8> {
        let symbols = match modifier {
            Modifier::Control => [0xFFE3, 0xFFE4],
            Modifier::Shift => [0xFFE1, 0xFFE2],
            Modifier::Alt => [0xFFE9, 0xFFEA],
            Modifier::Meta => [0xFFEB, 0xFFEC],
        };
        symbols
            .iter()
            .find_map(|s| self.symbols.get(&(*s, 0)))
            .copied()
    }
    pub fn third(&self) -> Option<u8> {
        self.third
    }

    /// How this layout writes something, if it can.
    fn own(&self, key: Key, group: usize) -> Option<Stroke> {
        let stroke = |code: &u8, shift, third| Stroke {
            code: *code,
            shift,
            third,
        };
        let letter = match key {
            Key::Named(name) => {
                let symbol = symbol(name);
                let key = (0..=THIRD).find_map(|column| self.symbols.get(&(symbol, column)));
                return key.map(|code| stroke(code, false, false));
            }
            Key::Character(letter) => letter,
        };
        let find = |column, shift, third| {
            let code = self.letters.get(&(letter, column + usize::from(shift)))?;
            Some(stroke(code, shift, third))
        };
        let plain = *PLAIN.get(group)?;
        let has_third = group == 0 && self.third.is_some();
        find(plain, false, false)
            .or_else(|| find(plain, true, false))
            .or_else(|| find(THIRD, false, true).filter(|_| has_third))
            .or_else(|| find(THIRD, true, true).filter(|_| has_third))
    }
    fn borrowed(&self, sign: u32) -> Option<Stroke> {
        let (code, _) = self.lent.iter().find(|(_, lent)| *lent == sign)?;
        Some(Stroke {
            code: *code,
            shift: false,
            third: false,
        })
    }

    /// The strokes for the keys that can be written at once, at least one, and whether Caps Lock is on.
    pub fn strokes(&mut self, link: &Link, keys: &[Key]) -> Result<(Vec<Stroke>, bool), String> {
        self.load(link)?;
        let state = link.x.xkb_get_state(ID::USE_CORE_KBD.into()).ok();
        let state = state.and_then(|cookie| cookie.reply().ok());
        let group = state.as_ref().map_or(0, |s| u8::from(s.group).into());
        let capitals = state.is_some_and(|s| s.locked_mods.contains(ModMask::LOCK));

        let mut strokes = Vec::with_capacity(keys.len());
        let mut learning = false;
        for key in keys {
            let sign = sign(*key);
            if let Some(stroke) = self.own(*key, group).or_else(|| self.borrowed(sign)) {
                strokes.push(stroke);
                continue;
            }
            if self.unused.is_empty() {
                if !strokes.is_empty() {
                    break;
                }
                // What was written before may still be on its way to the program.
                thread::sleep(FORGET);
                self.give_back(link);
            }
            let code = self.unused.pop().ok_or("Keyboard unavailable")?;
            // The same alone and with Shift, in the two layouts.
            let lend = link.x.change_keyboard_mapping(1, code, 4, &[sign; 4]);
            lend.map_err(|_| GONE)?;
            self.lent.push((code, sign));
            strokes.extend(self.borrowed(sign));
            learning = true;
        }
        if learning {
            // Asking something makes sure the server got here.
            let last = link.x.get_input_focus().map_err(|_| GONE)?;
            last.reply().map_err(|_| GONE)?;
            thread::sleep(LEARN);
        }
        Ok((strokes, capitals))
    }

    /// Leaves the keyboard as it was.
    pub fn give_back(&mut self, link: &Link) {
        for (code, _) in self.lent.drain(..) {
            let _ = link.x.change_keyboard_mapping(1, code, 4, &[0; 4]);
            self.unused.push(code);
        }
        let _ = link.x.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::action::NAMED_KEYS;

    /// Part of a Spanish keyboard with a Russian one as second layout.
    fn spanish() -> Keyboard {
        let rows: [[u32; 8]; 9] = [
            [0; 8],
            [0x31, 0x21, 0x31, 0x21, 0x7C, 0xA1, 0, 0],
            [0x32, 0x22, 0x32, 0x22, 0x40, 0, 0, 0],
            [0x61, 0x41, 0x6C6, 0x6E6, 0xE6, 0, 0, 0],
            [0xF1, 0xD1, 0x6D6, 0x6F6, 0x7E, 0, 0, 0],
            [0x65, 0x45, 0x6D5, 0x6F5, 0x20AC, 0, 0, 0],
            [0xFFB1, 0, 0, 0, 0, 0, 0, 0],
            [THIRD_LEVEL, 0, 0, 0, 0, 0, 0, 0],
            [0xFFE1, 0, 0, 0, 0, 0, 0, 0],
        ];
        let mut keyboard = Keyboard::default();
        keyboard.read(8, 8, &rows.concat(), &[15]);
        keyboard
    }
    fn stroke(code: u8, shift: bool, third: bool) -> Option<Stroke> {
        Some(Stroke { code, shift, third })
    }

    #[test]
    fn writes_with_the_keys_the_person_has() {
        let keyboard = spanish();
        let own = |letter, group| keyboard.own(Key::Character(letter), group);
        assert_eq!(own('a', 0), stroke(11, false, false));
        assert_eq!(own('Ñ', 0), stroke(12, true, false));
        assert_eq!(own('"', 0), stroke(10, true, false));
        assert_eq!(own('@', 0), stroke(10, false, true));
        assert_eq!(own('¡', 0), stroke(9, true, true));
        assert_eq!(own('€', 0), stroke(13, false, true));
        // With the second layout active, the letters of the first cannot be written.
        assert_eq!(own('ж', 1), stroke(12, false, false));
        assert_eq!(own('a', 1), None);
        assert_eq!(own('@', 1), None);
        assert_eq!(own('ж', 0), None);
        assert_eq!(own('a', 2), None);
        assert_eq!(own('漢', 0), None);
        assert_eq!(keyboard.unused, [8]);
        assert_eq!(keyboard.modifier(Modifier::Shift), Some(16));
        assert_eq!(keyboard.modifier(Modifier::Meta), None);
    }

    #[test]
    fn a_lent_key_is_kept_until_somebody_else_takes_it() {
        let mut keyboard = spanish();
        let lent = sign(Key::Character('漢'));
        keyboard.lent.push((8, lent));
        let mut rows = vec![0; 16];
        rows[..4].copy_from_slice(&[lent; 4]);
        keyboard.read(8, 8, &rows, &[]);
        assert_eq!(keyboard.borrowed(lent), stroke(8, false, false));
        assert_eq!(keyboard.unused, [9]);
        rows[0] = 0x61;
        keyboard.read(8, 8, &rows, &[]);
        assert_eq!(keyboard.borrowed(lent), None);
    }

    #[test]
    fn every_key_with_a_name_has_a_symbol() {
        let mut symbols: Vec<_> = NAMED_KEYS.iter().map(|name| symbol(name)).collect();
        assert!(symbols.iter().all(|symbol| *symbol > 0xFF00));
        assert_eq!(symbol("F1"), 0xFFBE);
        assert_eq!(symbol("F12"), 0xFFC9);
        symbols.sort_unstable();
        symbols.dedup();
        assert_eq!(symbols.len(), NAMED_KEYS.len());
    }
}
