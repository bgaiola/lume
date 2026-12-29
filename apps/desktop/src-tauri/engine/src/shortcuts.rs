//! Combinations that the system answers to, whatever program is in front.
use crate::action::{keystrokes, Key, ManualInput, Modifier};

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

    /// Whether the system would answer. `key` is nothing when the combination ends with the mouse.
    fn answers(self, key: Option<Key>, modifiers: &[Modifier]) -> bool {
        let key = key.map(Key::unshifted);
        let with = |modifier| modifiers.contains(&modifier);
        let (control, alt, meta) = (
            with(Modifier::Control),
            with(Modifier::Alt),
            with(Modifier::Meta),
        );
        let is = |name: &str| matches!(key, Some(Key::Named(known)) if known == name);
        let one_of = |letters: &str| matches!(key, Some(Key::Character(c)) if letters.contains(c));
        let function = match key {
            Some(Key::Named(name)) => name.strip_prefix('F').and_then(|n| n.parse().ok()),
            _ => None,
        };
        let function = |from: u8, to: u8| function.is_some_and(|n| (from..=to).contains(&n));
        match self {
            Self::Linux => {
                meta || is("Meta")
                    || is("PrintScreen")
                    || (control && alt)
                    || (control && is("Escape"))
                    // The last two are the key above Tab in most keyboards.
                    || (alt && (is("Tab") || is("Escape") || function(1, 12) || one_of(" `º")))
                    // Xfce and KDE change of desktop or show every window with them.
                    || (control && (function(1, 4) || function(7, 10) || function(12, 12)))
            }
            Self::Windows => {
                meta || is("Meta")
                    || is("PrintScreen")
                    || (control && alt)
                    || (control && is("Escape"))
                    || (alt && (is("Tab") || is("Escape") || one_of(" ")))
            }
            Self::MacOs => {
                let shift = with(Modifier::Shift);
                let arrow = is("ArrowLeft") || is("ArrowRight") || is("ArrowUp") || is("ArrowDown");
                (meta && (is("Tab") || one_of(" ") || function(5, 5)))
                    || (meta && alt && (is("Escape") || one_of("d")))
                    || (meta && (control || shift) && one_of("q"))
                    // Screenshots, also with the signs that some keyboards have on those numbers.
                    || (meta && shift && one_of("3456"))
                    || (meta && one_of("#$%^&·£"))
                    || (control && (arrow || function(1, 8) || one_of(" ")))
                    || function(11, 11)
            }
        }
    }
}

impl ManualInput {
    /// Whether the system would answer instead of the program in front, with those modifiers already held.
    /// The customer who shares a single window has not allowed anything outside it.
    pub(crate) fn belongs_to_system(&self, platform: Platform, held: &[Modifier]) -> bool {
        let answers =
            |key, modifiers: &[Modifier]| platform.answers(key, &[held, modifiers].concat());
        match self {
            Self::Key { key } => answers(Key::read(key).ok(), &[]),
            Self::Press { key, modifiers } => answers(Key::read(key).ok(), modifiers),
            Self::Text { text } => keystrokes(text).iter().any(|key| answers(Some(*key), &[])),
            Self::Down { modifiers, .. } | Self::Wheel { modifiers, .. } => {
                answers(None, modifiers)
            }
            Self::Move { .. } | Self::Click { .. } | Self::Up { .. } => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Button;
    use Platform::*;

    /// `Control+Shift+Escape` as the panel would send it. The space bar is `Space`.
    fn read(combination: &str) -> (String, Vec<Modifier>) {
        let mut parts: Vec<_> = combination.split('+').collect();
        let key = parts.pop().unwrap().replace("Space", " ");
        let modifiers = parts.into_iter().map(|part| match part {
            "Control" => Modifier::Control,
            "Shift" => Modifier::Shift,
            "Alt" => Modifier::Alt,
            "Meta" => Modifier::Meta,
            other => panic!("{other}"),
        });
        (key, modifiers.collect())
    }
    fn check(platform: Platform, combinations: &str, expected: bool) {
        for combination in combinations.split_whitespace() {
            let (key, modifiers) = read(combination);
            Key::read(&key).unwrap();
            let press = ManualInput::Press {
                key: key.clone(),
                modifiers: modifiers.clone(),
            };
            let answers = press.belongs_to_system(platform, &[]);
            assert_eq!(answers, expected, "{platform:?} {combination}");
            // The same when the modifiers come from a button that is held.
            let press = ManualInput::Key { key };
            let answers = press.belongs_to_system(platform, &modifiers);
            assert_eq!(answers, expected, "{platform:?} {combination}, held");
        }
    }

    #[test]
    fn linux_keeps_its_own() {
        let kept = "Meta Meta+e Meta+Shift+ArrowUp Alt+Meta+F8 Alt+Tab Alt+Shift+Tab Alt+Escape \
            Alt+Space Alt+` Alt+º Alt+F1 Alt+F2 Alt+F3 Alt+F4 Alt+F5 Alt+F6 Alt+F7 Alt+F8 Alt+F9 Alt+F10 \
            Alt+F11 Alt+F12 Control+Alt+t Control+Alt+T Control+Alt+Delete Control+Alt+ArrowLeft \
            Control+Alt+Tab Control+Alt+F3 Control+Escape Control+Shift+Escape PrintScreen \
            Shift+PrintScreen Alt+PrintScreen Control+F1 Control+F4 Control+F7 Control+F10 Control+F12";
        check(Linux, kept, true);
        let free = "a Enter Tab Shift+Tab Escape F1 F5 F11 Control+c Control+V Control+Shift+t \
            Control+F5 Control+Tab Control+Space Alt+f Alt+ArrowLeft Alt+Enter Shift+F10 ContextMenu \
            Delete Control+Home";
        check(Linux, free, false);
    }

    #[test]
    fn windows_keeps_its_own() {
        let kept = "Meta Meta+r Meta+L Meta+Shift+s Meta+ArrowUp Alt+Tab Alt+Shift+Tab Alt+Escape \
            Alt+Space Control+Alt+Tab Control+Alt+Delete Control+Alt+a Control+Escape \
            Control+Shift+Escape PrintScreen Alt+PrintScreen Shift+PrintScreen";
        check(Windows, kept, true);
        let free = "a Enter Tab Escape F1 F5 F11 Control+c Control+Shift+N Control+F4 Control+F5 \
            Control+Tab Alt+F4 Alt+f Alt+Enter Alt+ArrowLeft Shift+F10 ContextMenu Shift+Delete";
        check(Windows, free, false);
    }

    #[test]
    fn macos_keeps_its_own() {
        let kept = "Meta+Tab Meta+Shift+Tab Meta+Space Meta+Alt+Space Control+Space Meta+Alt+Escape \
            Meta+Shift+3 Meta+Shift+4 Meta+Shift+5 Meta+Shift+# Meta+Shift+$ Meta+Shift+% Meta+Shift+· \
            Control+ArrowLeft Control+ArrowRight Control+ArrowUp Control+ArrowDown Control+F2 Control+F3 \
            Meta+Control+q Meta+Control+Q Meta+Shift+q Meta+Shift+Q Meta+Alt+Shift+Q Meta+Alt+d Meta+F5 F11";
        check(MacOs, kept, true);
        let free =
            "a Enter Tab Escape Meta F5 Meta+c Meta+V Meta+q Meta+h Meta+w Meta+m Meta+Shift+n \
            Meta+3 Meta+ArrowLeft Alt+ArrowLeft Control+a Meta+Alt+i Shift+ArrowLeft Meta+Enter";
        check(MacOs, free, false);
    }

    #[test]
    fn text_and_the_mouse_can_complete_a_combination_too() {
        let text = |text: &str| ManualInput::Text { text: text.into() };
        assert!(!text("a\tb @ñ\n").belongs_to_system(Windows, &[]));
        assert!(text("a\tb").belongs_to_system(Windows, &[Modifier::Alt]));
        assert!(!text("ab").belongs_to_system(Windows, &[Modifier::Alt]));

        let (x, y, button) = (0.5, 0.5, Button::Left);
        let down = |modifiers: &[Modifier]| ManualInput::Down {
            x,
            y,
            button,
            modifiers: modifiers.into(),
        };
        for platform in [Linux, Windows] {
            assert!(down(&[Modifier::Meta]).belongs_to_system(platform, &[]));
            assert!(down(&[Modifier::Alt]).belongs_to_system(platform, &[Modifier::Control]));
            assert!(!down(&[Modifier::Control]).belongs_to_system(platform, &[]));
        }
        // Command with a click opens a link in another tab.
        assert!(!down(&[Modifier::Meta]).belongs_to_system(MacOs, &[]));
        let up = ManualInput::Up { x, y, button };
        assert!(!up.belongs_to_system(Linux, &[Modifier::Meta]));
    }
}
