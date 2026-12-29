//! What a technician can do on the customer's computer. The shapes are those of `manualInput` in
//! packages/protocol/src/assistance.ts, and tests/manual-input.json keeps both sides in agreement.
use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Middle,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Modifier {
    Control,
    Shift,
    Alt,
    /// The Windows key or Command.
    Meta,
}

/// Points are fractions of what is being shown.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum ManualInput {
    Move {
        x: f64,
        y: f64,
    },
    Click {
        x: f64,
        y: f64,
        button: Button,
    },
    Key {
        key: String,
    },
    Down {
        x: f64,
        y: f64,
        button: Button,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
    Up {
        x: f64,
        y: f64,
        button: Button,
    },
    /// Notches of an ordinary wheel. Positive is right and down.
    Wheel {
        x: f64,
        y: f64,
        dx: i32,
        dy: i32,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
    Press {
        key: String,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
    Text {
        text: String,
    },
}

pub const NAMED_KEYS: [&str; 29] = [
    "Enter",
    "Tab",
    "Escape",
    "Backspace",
    "Delete",
    "Insert",
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Meta",
    "ContextMenu",
    "PrintScreen",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
];
const TEXT_LIMIT: usize = 2_000;
const WHEEL_LIMIT: i32 = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Key {
    Named(&'static str),
    Character(char),
}
impl Key {
    pub fn read(name: &str) -> Result<Self, String> {
        if let Some(named) = NAMED_KEYS.iter().find(|known| **known == name) {
            return Ok(Self::Named(named));
        }
        let mut letters = name.chars();
        match (letters.next(), letters.next()) {
            (Some(letter), None) if !letter.is_control() => Ok(Self::Character(letter)),
            _ => Err("Unsupported key".into()),
        }
    }
    /// The key itself: in a combination, only an explicit Shift counts for a letter.
    pub fn unshifted(self) -> Self {
        match self {
            Self::Character(letter) if letter.is_uppercase() => {
                Self::Character(letter.to_lowercase().next().unwrap_or(letter))
            }
            key => key,
        }
    }
    /// Whether it is a sign that needs other keys on each keyboard: `+` is a key of its own in Spain
    /// and Shift with another one in the United States.
    fn is_sign(self) -> bool {
        matches!(self, Self::Character(c) if !c.is_whitespace() && !c.is_lowercase() && !c.is_uppercase())
    }
}

/// What the technician keeps pressed from one action to the next.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Held {
    pub buttons: Vec<Button>,
    pub modifiers: Vec<Modifier>,
}
impl Held {
    pub fn is_empty(&self) -> bool {
        self.buttons.is_empty() && self.modifiers.is_empty()
    }
    pub fn add(&mut self, other: &Self) {
        for button in &other.buttons {
            if !self.buttons.contains(button) {
                self.buttons.push(*button);
            }
        }
        for modifier in &other.modifiers {
            if !self.modifiers.contains(modifier) {
                self.modifiers.push(*modifier);
            }
        }
    }
}

/// The smallest things a mouse and a keyboard do.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Step {
    /// Take the pointer to where the action is.
    Point,
    Button(Button, bool),
    Modifier(Modifier, bool),
    Wheel(i32, i32),
    Key(Key, bool),
}

/// The key that this keyboard has for something, whatever the level it is written at.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Stroke {
    /// Its number for the system: keycode in X11, scan code in Windows, virtual key in macOS.
    pub code: u16,
    /// What has to be held with it. The last one is Alt Gr, or Option.
    pub shift: bool,
    pub third: bool,
}

/// Everything the steps press, or let go of.
pub(crate) fn touched(steps: &[Step], pressed: bool) -> Held {
    let mut held = Held::default();
    for step in steps {
        match step {
            Step::Button(button, down) if *down == pressed => held.add(&Held {
                buttons: vec![*button],
                ..Held::default()
            }),
            Step::Modifier(modifier, down) if *down == pressed => held.add(&Held {
                modifiers: vec![*modifier],
                ..Held::default()
            }),
            _ => {}
        }
    }
    held
}

fn down(modifiers: &[Modifier]) -> impl Iterator<Item = Step> + '_ {
    modifiers.iter().map(|m| Step::Modifier(*m, true))
}
fn up(modifiers: &[Modifier]) -> impl Iterator<Item = Step> + '_ {
    modifiers.iter().rev().map(|m| Step::Modifier(*m, false))
}
fn release(held: &Held) -> impl Iterator<Item = Step> + '_ {
    held.buttons
        .iter()
        .map(|b| Step::Button(*b, false))
        .chain(up(&held.modifiers))
}

impl ManualInput {
    pub(crate) fn check(&self) -> Result<(), String> {
        if let Some((x, y)) = self.point() {
            if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
                return Err("Invalid position".into());
            }
        }
        match self {
            Self::Key { key } | Self::Press { key, .. } => {
                Key::read(key)?;
            }
            Self::Text { text } if text.is_empty() || text.encode_utf16().count() > TEXT_LIMIT => {
                return Err("Invalid text".into());
            }
            Self::Wheel { dx, dy, .. }
                if dx.unsigned_abs().max(dy.unsigned_abs()) > WHEEL_LIMIT as u32 =>
            {
                return Err("Invalid wheel".into());
            }
            _ => {}
        }
        match self {
            Self::Down { modifiers, .. }
            | Self::Wheel { modifiers, .. }
            | Self::Press { modifiers, .. }
                if modifiers.len() > 4 =>
            {
                Err("Invalid modifiers".into())
            }
            _ => Ok(()),
        }
    }

    pub(crate) fn point(&self) -> Option<(f64, f64)> {
        match *self {
            Self::Move { x, y }
            | Self::Click { x, y, .. }
            | Self::Down { x, y, .. }
            | Self::Up { x, y, .. }
            | Self::Wheel { x, y, .. } => Some((x, y)),
            Self::Key { .. } | Self::Press { .. } | Self::Text { .. } => None,
        }
    }

    pub(crate) fn key(&self) -> Option<Key> {
        match self {
            Self::Key { key } | Self::Press { key, .. } => Key::read(key).ok(),
            _ => None,
        }
    }

    /// Whether some key goes to the window that has the keyboard, even if the action is on another.
    pub(crate) fn uses_keyboard(&self) -> bool {
        match self {
            Self::Down { modifiers, .. } | Self::Wheel { modifiers, .. } => !modifiers.is_empty(),
            _ => self.point().is_none(),
        }
    }

    /// Whether another window can come to the front a moment later because of it. `held` is what is
    /// already pressed.
    pub(crate) fn stirs(&self, held: &[Modifier]) -> bool {
        let chord = |modifiers: &[Modifier]| modifiers.iter().any(|m| *m != Modifier::Shift);
        let stirs = |key: &str, modifiers: &[Modifier]| {
            let function = key.len() > 1 && key.starts_with('F');
            chord(held)
                || chord(modifiers)
                || matches!(key, "Enter" | "Tab" | "Escape" | "Meta" | "PrintScreen")
                || (function && !modifiers.is_empty())
        };
        match self {
            Self::Click { .. } | Self::Down { .. } | Self::Up { .. } => true,
            Self::Move { .. } | Self::Wheel { .. } => false,
            Self::Key { key } => stirs(key, &[]),
            Self::Press { key, modifiers } => stirs(key, modifiers),
            Self::Text { text } => chord(held) || text.contains(['\r', '\n', '\t']),
        }
    }

    /// Whether it does something to the window it finds.
    pub(crate) fn presses(&self) -> bool {
        !matches!(
            self,
            Self::Move { .. } | Self::Wheel { .. } | Self::Up { .. }
        )
    }

    /// Letting go is always welcome, also when the picture is old or hidden.
    pub(crate) fn lets_go(&self) -> bool {
        matches!(self, Self::Up { .. })
    }

    /// What has to be typed as text, whatever the layout of the keyboard.
    pub(crate) fn text(&self) -> Option<&str> {
        match self {
            Self::Text { text } => Some(text),
            Self::Key { key } => matches!(Key::read(key), Ok(Key::Character(_))).then_some(key),
            Self::Press { key, modifiers } => (modifiers.is_empty()
                && matches!(Key::read(key), Ok(Key::Character(_))))
            .then_some(key),
            _ => None,
        }
    }

    /// The steps of this action when `held` is already pressed, and what stays pressed after them.
    pub(crate) fn steps(&self, held: &Held) -> (Vec<Step>, Held) {
        let mut after = held.clone();
        let steps = match self {
            Self::Move { .. } => vec![Step::Point],
            Self::Click { button, .. } => {
                let mut steps = vec![Step::Point];
                if let Some(index) = after.buttons.iter().position(|b| b == button) {
                    after.buttons.remove(index);
                    steps.push(Step::Button(*button, false));
                }
                steps.extend([Step::Button(*button, true), Step::Button(*button, false)]);
                steps
            }
            Self::Down {
                button, modifiers, ..
            } => {
                // The end of the previous one was lost on the way.
                let mut steps: Vec<_> = release(held).collect();
                after = Held::default();
                after.add(&Held {
                    buttons: vec![*button],
                    modifiers: modifiers.clone(),
                });
                steps.push(Step::Point);
                steps.extend(down(&after.modifiers));
                steps.push(Step::Button(*button, true));
                steps
            }
            Self::Up { button, .. } => {
                if !held.buttons.contains(button) {
                    return (Vec::new(), after);
                }
                after = Held::default();
                std::iter::once(Step::Point).chain(release(held)).collect()
            }
            Self::Wheel {
                dx, dy, modifiers, ..
            } => std::iter::once(Step::Point)
                .chain(down(modifiers))
                .chain([Step::Wheel(*dx, *dy)])
                .chain(up(modifiers))
                .collect(),
            Self::Key { key } => stroke(key, &[]),
            Self::Press { key, modifiers } => stroke(key, modifiers),
            Self::Text { .. } => Vec::new(),
        };
        (steps, after)
    }
}

fn stroke(key: &str, modifiers: &[Modifier]) -> Vec<Step> {
    let Ok(key) = Key::read(key) else {
        return Vec::new();
    };
    // Shift was only there to write the sign. Each system adds what this keyboard needs.
    let modifiers: Vec<_> = modifiers
        .iter()
        .filter(|modifier| **modifier != Modifier::Shift || !key.is_sign())
        .copied()
        .collect();
    down(&modifiers)
        .chain([Step::Key(key, true), Step::Key(key, false)])
        .chain(up(&modifiers))
        .collect()
}

/// Text as somebody would type it: one Enter per line, and nothing that cannot be typed.
pub(crate) fn keystrokes(text: &str) -> Vec<Key> {
    let mut keys = Vec::with_capacity(text.len());
    let mut previous = ' ';
    for letter in text.chars() {
        match letter {
            '\n' if previous == '\r' => {}
            '\n' | '\r' => keys.push(Key::Named("Enter")),
            '\t' => keys.push(Key::Named("Tab")),
            _ if letter.is_control() => {}
            _ => keys.push(Key::Character(letter)),
        }
        previous = letter;
    }
    keys
}

/// The first keys of a text that can go together, `most` as a maximum. An Enter or a Tab may put another
/// window in front, so it is always the last one.
pub(crate) fn together(keys: &[Key], most: usize) -> &[Key] {
    let most = keys.len().min(most);
    let named = |key: &Key| matches!(key, Key::Named(_));
    &keys[..keys[..most]
        .iter()
        .position(named)
        .map_or(most, |at| at + 1)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use Modifier::{Control, Shift};

    fn at(kind: &str, rest: &str) -> ManualInput {
        serde_json::from_str(&format!(r#"{{"kind":"{kind}","x":0.5,"y":0.5{rest}}}"#)).unwrap()
    }
    fn press(key: &str, modifiers: &[Modifier]) -> ManualInput {
        ManualInput::Press {
            key: key.into(),
            modifiers: modifiers.into(),
        }
    }

    /// The interface hands over what the technician sent without touching it. The same samples are
    /// checked against the protocol in apps/client-web/src/lib/desktop-share.test.ts.
    #[test]
    fn accepts_exactly_what_the_protocol_does() {
        let samples: serde_json::Value =
            serde_json::from_str(include_str!("../tests/manual-input.json")).unwrap();
        assert_eq!(samples["namedKeys"], serde_json::json!(NAMED_KEYS));
        let read = |sample: &serde_json::Value| {
            serde_json::from_value::<ManualInput>(sample.clone())
                .map_err(|error| error.to_string())
                .and_then(|input| input.check())
        };
        for sample in samples["accepted"].as_array().unwrap() {
            assert_eq!(read(sample), Ok(()), "{sample}");
        }
        for sample in samples["refused"].as_array().unwrap() {
            assert!(read(sample).is_err(), "{sample}");
        }
        let extra = serde_json::json!({ "kind": "move", "x": 0, "y": 0, "button": "left" });
        assert!(read(&extra).is_err());
        for key in samples["unknownKeys"].as_array().unwrap() {
            let sample = serde_json::json!({ "kind": "press", "key": key });
            assert_eq!(read(&sample), Err("Unsupported key".into()));
        }
    }

    #[test]
    fn a_combination_lets_go_of_its_modifiers_in_reverse() {
        let (steps, after) = press("Delete", &[Control, Shift]).steps(&Held::default());
        let key = Key::Named("Delete");
        assert_eq!(
            steps,
            [
                Step::Modifier(Control, true),
                Step::Modifier(Shift, true),
                Step::Key(key, true),
                Step::Key(key, false),
                Step::Modifier(Shift, false),
                Step::Modifier(Control, false),
            ]
        );
        assert!(after.is_empty());
        assert_eq!(touched(&steps, true).modifiers, [Control, Shift]);
    }

    #[test]
    fn shift_belongs_to_letters_and_not_to_signs() {
        let modifiers = |key| {
            touched(
                &press(key, &[Control, Shift]).steps(&Held::default()).0,
                true,
            )
        };
        for key in ["a", "Ñ", " ", "F5"] {
            assert_eq!(modifiers(key).modifiers, [Control, Shift], "{key}");
        }
        for key in ["+", "1", "¿", "€"] {
            assert_eq!(modifiers(key).modifiers, [Control], "{key}");
        }
    }

    #[test]
    fn dragging_keeps_the_button_and_its_modifiers_until_the_end() {
        let nothing = Held::default();
        let grab = at("down", r#","button":"left","modifiers":["shift","shift"]"#);
        let (steps, held) = grab.steps(&nothing);
        assert_eq!(
            steps,
            [
                Step::Point,
                Step::Modifier(Shift, true),
                Step::Button(Button::Left, true)
            ]
        );
        assert_eq!(at("move", "").steps(&held).1, held);

        let (steps, after) = at("up", r#","button":"left""#).steps(&held);
        assert_eq!(
            steps,
            [
                Step::Point,
                Step::Button(Button::Left, false),
                Step::Modifier(Shift, false)
            ]
        );
        assert!(after.is_empty());
        // The end of a drag that is over already, or of another button.
        assert!(at("up", r#","button":"left""#).steps(&nothing).0.is_empty());
        assert!(at("up", r#","button":"right""#).steps(&held).0.is_empty());
    }

    #[test]
    fn a_new_press_first_lets_go_of_what_was_forgotten() {
        let held = Held {
            buttons: vec![Button::Right],
            modifiers: vec![Control],
        };
        let (steps, after) = at("down", r#","button":"left""#).steps(&held);
        assert_eq!(
            steps,
            [
                Step::Button(Button::Right, false),
                Step::Modifier(Control, false),
                Step::Point,
                Step::Button(Button::Left, true)
            ]
        );
        assert_eq!(after.buttons, [Button::Left]);
        assert!(after.modifiers.is_empty());
    }

    #[test]
    fn knows_what_can_put_another_window_in_front() {
        use Modifier::{Alt, Meta};
        let write = |text: &str| ManualInput::Text { text: text.into() };
        let button = r#","button":"left""#;
        for action in [
            at("click", button),
            at("down", button),
            at("up", button),
            press("Tab", &[Alt]),
            press("c", &[Control]),
            press("s", &[Shift, Meta]),
            press("Meta", &[]),
            press("Enter", &[]),
            press("Escape", &[Shift]),
            press("F4", &[Shift]),
            write("hola\n"),
        ] {
            assert!(action.stirs(&[]), "{action:?}");
        }
        for action in [
            at("move", ""),
            at("wheel", r#","dx":0,"dy":1"#),
            press("A", &[Shift]),
            press("F", &[Shift]),
            press("F4", &[]),
            press("ArrowDown", &[Shift]),
            write("hola"),
        ] {
            assert!(!action.stirs(&[]), "{action:?}");
        }
        // With Alt held since a button was pressed.
        assert!(write("hola").stirs(&[Alt]) && press("a", &[]).stirs(&[Alt]));
        assert!(!at("move", "").stirs(&[Alt]) && !press("a", &[]).stirs(&[Shift]));
    }

    #[test]
    fn nothing_goes_after_an_enter_or_a_tab() {
        let mut rest = keystrokes("uno\ndos\t\ntres mil\n").leak() as &[Key];
        let mut groups = Vec::new();
        while !rest.is_empty() {
            let group;
            (group, rest) = rest.split_at(together(rest, 5).len());
            groups.push(group.len());
        }
        assert_eq!(groups, [4, 4, 1, 5, 4]);
        assert!(together(&[], 5).is_empty());
    }

    #[test]
    fn letters_without_modifiers_are_text_and_the_rest_are_keys() {
        assert_eq!(press("ñ", &[]).text(), Some("ñ"));
        assert_eq!(press("ñ", &[Control]).text(), None);
        assert_eq!(press("Enter", &[]).text(), None);
        assert_eq!(ManualInput::Key { key: "€".into() }.text(), Some("€"));
    }

    #[test]
    fn text_is_typed_the_way_a_person_would() {
        assert_eq!(
            keystrokes("a\r\nb\n\tñ\u{7}\r"),
            [
                Key::Character('a'),
                Key::Named("Enter"),
                Key::Character('b'),
                Key::Named("Enter"),
                Key::Named("Tab"),
                Key::Character('ñ'),
                Key::Named("Enter"),
            ]
        );
    }

    #[test]
    fn refuses_what_no_mouse_or_keyboard_can_do() {
        for value in [-0.01, 1.01, f64::NAN, f64::INFINITY] {
            assert!(ManualInput::Move { x: value, y: 0.5 }.check().is_err());
            assert!(ManualInput::Move { x: 0.5, y: value }.check().is_err());
        }
        assert!(at("wheel", r#","dx":0,"dy":-20"#).check().is_ok());
        assert!(at("wheel", r#","dx":21,"dy":0"#).check().is_err());
        assert!(at("wheel", r#","dx":0,"dy":-2147483648"#).check().is_err());
        for key in ["", "F13", "ab", "\u{1b}", "enter"] {
            assert_eq!(press(key, &[]).check(), Err("Unsupported key".into()));
        }
        let text = |text: String| ManualInput::Text { text }.check();
        assert!(text("a".repeat(2_000)).is_ok());
        assert!(text("a".repeat(2_001)).is_err());
        // The protocol counts UTF-16 units, as browsers do.
        assert!(text("😀".repeat(1_001)).is_err());
    }
}
