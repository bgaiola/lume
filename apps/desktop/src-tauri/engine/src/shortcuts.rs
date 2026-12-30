//! Combinations that the system answers to, whatever program is in front.
use crate::action::{keystrokes, Key, ManualInput, Modifier, Stroke};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Platform {
    Linux,
    MacOs,
    Windows,
}
impl Platform {
    pub const HERE: Self = if cfg!(windows) {
        Self::Windows
    } else if cfg!(target_os = "macos") {
        Self::MacOs
    } else {
        Self::Linux
    };

    /// Whether the system would answer. `key` is what was asked for, and `stroke` the key of this keyboard
    /// that writes it: Windows and macOS look at which one it is, not at the sign that comes out. Without
    /// them, it is about the modifiers alone.
    fn answers(self, key: Option<Key>, stroke: Option<Stroke>, modifiers: &[Modifier]) -> bool {
        let key = key.map(Key::unshifted);
        let is = |name: &str| matches!(key, Some(Key::Named(known)) if known == name);
        let function = match key {
            Some(Key::Named(name)) => name.strip_prefix('F').and_then(|n| n.parse().ok()),
            _ => None,
        };
        let function = |from: u8, to: u8| function.is_some_and(|n| (from..=to).contains(&n));
        let number = |codes: &[u16]| stroke.is_some_and(|s| codes.contains(&s.code));
        let with = |modifier| modifiers.contains(&modifier);
        let (control, alt, meta) = (
            with(Modifier::Control),
            with(Modifier::Alt),
            with(Modifier::Meta),
        );
        let third = stroke.is_some_and(|s| s.third);
        match self {
            Self::Linux => {
                const ABOVE_TAB: u16 = 49;
                const SPACE: u16 = 65;
                // Some desktops look for the key that writes one of these, wherever it is.
                let sign = matches!(
                    key,
                    Some(Key::Character('`' | '~' | 'º' | 'ª' | ' ' | '\u{A0}'))
                );
                let switches = is("Tab") || is("Escape") || function(1, 12) || sign;
                meta || is("Meta")
                    || is("PrintScreen")
                    || (control && alt)
                    || (control && is("Escape"))
                    || (alt && (switches || number(&[ABOVE_TAB, SPACE])))
                    // Xfce and KDE change of desktop or show every window with them.
                    || (control && (function(1, 4) || function(7, 10) || function(12, 12)))
            }
            Self::Windows => {
                const ABOVE_TAB: u16 = 0x29;
                const SPACE: u16 = 0x39;
                let switches = is("Tab") || is("Escape");
                meta || is("Meta")
                    || is("PrintScreen")
                    // Alt Gr is both.
                    || (control && alt)
                    || third
                    || (control && is("Escape"))
                    || (alt && (switches || number(&[ABOVE_TAB, SPACE])))
            }
            Self::MacOs => {
                // The second one is in the keyboards of most of Europe.
                const ABOVE_TAB: [u16; 2] = [50, 10];
                const SPACE: u16 = 49;
                const NUMBERS_3_TO_6: [u16; 4] = [20, 21, 23, 22];
                const D: u16 = 2;
                const Q: u16 = 12;
                let option = alt || third;
                let shift = with(Modifier::Shift) || stroke.is_some_and(|s| s.shift);
                let arrow = is("ArrowLeft") || is("ArrowRight") || is("ArrowUp") || is("ArrowDown");
                // It is somewhere else in French keyboards, and menus go by the letter.
                let q = key == Some(Key::Character('q')) || number(&[Q]);
                (meta && (is("Tab") || function(5, 5) || number(&[SPACE]) || number(&ABOVE_TAB)))
                    || (meta && option && (is("Escape") || number(&[D])))
                    || (meta && (control || shift || option) && q)
                    || (meta && shift && number(&NUMBERS_3_TO_6))
                    || (control && (arrow || function(1, 8) || number(&[SPACE])))
                    || function(11, 11)
            }
        }
    }
}

impl ManualInput {
    /// Whether the system would answer instead of the program in front, with those modifiers already held
    /// and the keys that this keyboard has for it.
    pub(crate) fn belongs_to_system(
        &self,
        platform: Platform,
        held: &[Modifier],
        strokes: &[Stroke],
    ) -> bool {
        let modifiers = match self {
            Self::Move { .. } | Self::Click { .. } | Self::Up { .. } => return false,
            Self::Key { .. } | Self::Text { .. } => held.to_vec(),
            Self::Press { modifiers, .. }
            | Self::Down { modifiers, .. }
            | Self::Wheel { modifiers, .. } => [held, modifiers].concat(),
        };
        let keys = match self {
            Self::Text { text } => keystrokes(text),
            _ => self.key().into_iter().collect(),
        };
        platform.answers(None, None, &modifiers)
            || keys
                .iter()
                .any(|key| platform.answers(Some(*key), None, &modifiers))
            || strokes
                .iter()
                .any(|stroke| platform.answers(self.key(), Some(*stroke), &modifiers))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Button;
    use Platform::*;

    /// `Control+Shift+Escape` as the panel would send it. What this keyboard has for a sign goes behind:
    /// `Alt+~=41s`, with `s` for Shift and `g` for Alt Gr. The space bar is `Space`.
    fn read(combination: &str) -> (String, Vec<Modifier>, Vec<Stroke>) {
        let (combination, stroke) = combination
            .split_once('=')
            .map_or((combination, None), |(keys, stroke)| (keys, Some(stroke)));
        let stroke = stroke.map(|stroke| Stroke {
            code: stroke.trim_end_matches(['s', 'g']).parse().unwrap(),
            shift: stroke.contains('s'),
            third: stroke.contains('g'),
        });
        let mut parts: Vec<_> = combination.split('+').collect();
        let key = parts.pop().unwrap().replace("Space", " ");
        let modifiers = parts.into_iter().map(|part| match part {
            "Control" => Modifier::Control,
            "Shift" => Modifier::Shift,
            "Alt" => Modifier::Alt,
            "Meta" => Modifier::Meta,
            other => panic!("{other}"),
        });
        (key, modifiers.collect(), stroke.into_iter().collect())
    }
    fn check(platform: Platform, combinations: &str, expected: bool) {
        for combination in combinations.split_ascii_whitespace() {
            let (key, modifiers, strokes) = read(combination);
            Key::read(&key).unwrap();
            let press = ManualInput::Press {
                key: key.clone(),
                modifiers: modifiers.clone(),
            };
            let answers = press.belongs_to_system(platform, &[], &strokes);
            assert_eq!(answers, expected, "{platform:?} {combination}");
            // The same when the modifiers come from a button that is held.
            let press = ManualInput::Key { key };
            let answers = press.belongs_to_system(platform, &modifiers, &strokes);
            assert_eq!(answers, expected, "{platform:?} {combination}, held");
        }
    }

    #[test]
    fn linux_keeps_its_own() {
        let kept = "Meta Meta+e Meta+Shift+ArrowUp Alt+Meta+F8 Alt+Tab Alt+Shift+Tab Alt+Escape \
            Alt+F1 Alt+F2 Alt+F3 Alt+F4 Alt+F5 Alt+F6 Alt+F7 Alt+F8 Alt+F9 Alt+F10 Alt+F11 Alt+F12 \
            Control+Alt+t Control+Alt+T Control+Alt+Delete Control+Alt+ArrowLeft Control+Alt+Tab \
            Control+Alt+F3 Control+Escape Control+Shift+Escape PrintScreen Shift+PrintScreen \
            Alt+PrintScreen Control+F1 Control+F4 Control+F7 Control+F10 Control+F12 Alt+Space=65";
        check(Linux, kept, true);
        let free = "a Enter Tab Shift+Tab Escape F1 F5 F11 Control+c Control+V Control+Shift+t \
            Control+F5 Control+Tab Control+Space=65 Alt+f=41 Alt+ArrowLeft Alt+Enter Shift+F10 \
            ContextMenu Delete Control+Home Control+`=49 º=49";
        check(Linux, free, false);
    }

    #[test]
    fn windows_keeps_its_own() {
        let kept = "Meta Meta+r Meta+L Meta+Shift+s Meta+ArrowUp Alt+Tab Alt+Shift+Tab Alt+Escape \
            Control+Alt+Tab Control+Alt+Delete Control+Alt+a Control+Escape Control+Shift+Escape \
            PrintScreen Alt+PrintScreen Shift+PrintScreen Alt+Space=57 Control+@=3g";
        check(Windows, kept, true);
        let free =
            "a Enter Tab Escape F1 F5 F11 Control+c=46 Control+Shift+N=49 Control+F4 Control+F5 \
            Control+Tab Alt+F4 Alt+f=33 Alt+Enter Alt+ArrowLeft Shift+F10 ContextMenu Shift+Delete";
        check(Windows, free, false);
    }

    #[test]
    fn macos_keeps_its_own() {
        let kept = "Meta+Tab Meta+Shift+Tab Meta+Space=49 Meta+Alt+Space=49 Control+Space=49 \
            Meta+Alt+Escape Meta+Shift+3=20 Meta+Shift+4=21 Meta+Shift+5=23 Meta+Shift+6=22 \
            Control+ArrowLeft Control+ArrowRight Control+ArrowUp Control+ArrowDown Control+F2 \
            Control+F3 Meta+Control+q=12 Meta+Control+Q=12 Meta+Shift+q=12 Meta+Shift+Q=12s \
            Meta+Shift+q=0 Meta+Alt+Shift+Q=12 Meta+œ=12g Meta+Alt+d=2 Meta+∂=2g Meta+F5 F11";
        check(MacOs, kept, true);
        let free = "a Enter Tab Escape Meta F5 Meta+c=8 Meta+V=9 Meta+q=12 Meta+h=4 Meta+w Meta+m \
            Meta+Shift+n=45 Meta+3=20 Meta+ArrowLeft Alt+ArrowLeft Control+a=0 Meta+Alt+i=34 \
            Shift+ArrowLeft Meta+Enter";
        check(MacOs, free, false);
    }

    #[test]
    fn what_is_written_on_a_key_does_not_matter() {
        // The key above Tab in the United States and in Spain, and the space bar with the space that does
        // not break a line.
        let key = "Alt+`=49 Alt+~=49s Alt+º=49 Alt+ª=49s Alt+\\=49g Alt+\u{A0}=65s Alt+\u{A0}=65g";
        check(Linux, key, true);
        let key = "Alt+`=41 Alt+~=41s Alt+º=41 Alt+ª=41s Alt+\\=41g Alt+\u{A0}=57g";
        check(Windows, key, true);
        // Apple puts there < and > in Spain, and º and ª next to the 1.
        let key = "Meta+`=50 Meta+~=50s Meta+<=50 Meta+>=50s Meta+º=10 Meta+ª=10s Meta+\\=10g \
            Meta+#=20s Meta+·=20s Meta+$=21s Meta+%=23s Meta+&=22s Meta+^=22s Meta+\u{A0}=49g";
        check(MacOs, key, true);
        // The same signs, on another key. Some desktops of Linux ask for the key that writes them, wherever
        // it is.
        check(
            Linux,
            "Alt+`=34g Alt+~=11g Alt+º=49 Alt+ª=11 Alt+\u{A0}=66",
            true,
        );
        check(Linux, "Alt+\\=51 Control+`=16g", false);
        check(Windows, "Alt+`=26 Alt+\\=43", false);
        check(MacOs, "Meta+<=43s Meta+`=33 Meta+$=30", false);
    }

    #[test]
    fn text_and_the_mouse_can_complete_a_combination_too() {
        let text = |text: &str| ManualInput::Text { text: text.into() };
        let alt = [Modifier::Alt];
        assert!(!text("a\tb @ñ\n").belongs_to_system(Windows, &[], &[]));
        assert!(text("a\tb").belongs_to_system(Windows, &alt, &[]));
        assert!(!text("ab").belongs_to_system(Windows, &alt, &[]));
        let above_tab = Stroke {
            code: 49,
            shift: true,
            third: false,
        };
        assert!(text("aª").belongs_to_system(Linux, &alt, &[above_tab]));
        assert!(!text("aª").belongs_to_system(Linux, &[], &[above_tab]));

        let (x, y, button) = (0.5, 0.5, Button::Left);
        let down = |modifiers: &[Modifier]| ManualInput::Down {
            x,
            y,
            button,
            modifiers: modifiers.into(),
        };
        for platform in [Linux, Windows] {
            assert!(down(&[Modifier::Meta]).belongs_to_system(platform, &[], &[]));
            assert!(down(&alt).belongs_to_system(platform, &[Modifier::Control], &[]));
            assert!(!down(&[Modifier::Control]).belongs_to_system(platform, &[], &[]));
        }
        // Command with a click opens a link in another tab.
        assert!(!down(&[Modifier::Meta]).belongs_to_system(MacOs, &[], &[]));
        let up = ManualInput::Up { x, y, button };
        assert!(!up.belongs_to_system(Linux, &[Modifier::Meta], &[]));
    }
}
