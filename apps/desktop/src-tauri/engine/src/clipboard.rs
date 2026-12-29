//! Text only, and only while the customer allows it.
use arboard::Error;
use std::sync::{Mutex, PoisonError};

/// `clipboardTextLimit` in packages/protocol/src/assistance.ts.
const LIMIT: usize = 8_000;

/// Kept open because on X11 a copied text lives in the program that copied it.
#[derive(Default)]
pub(crate) struct Clipboard(Mutex<Option<arboard::Clipboard>>);

impl Clipboard {
    fn with<T>(
        &self,
        run: impl FnOnce(&mut arboard::Clipboard) -> Result<T, Error>,
    ) -> Result<T, String> {
        let mut open = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let clipboard = match &mut *open {
            Some(clipboard) => clipboard,
            None => {
                let new = arboard::Clipboard::new().map_err(|_| "Clipboard unavailable")?;
                open.insert(new)
            }
        };
        run(clipboard).map_err(|error| match error {
            Error::ContentNotAvailable | Error::ConversionFailure => "No text in clipboard".into(),
            _ => "Clipboard unavailable".into(),
        })
    }

    pub fn read(&self) -> Result<String, String> {
        let mut text = self.with(arboard::Clipboard::get_text)?;
        if text.is_empty() {
            return Err("No text in clipboard".into());
        }
        shorten(&mut text);
        Ok(text)
    }

    pub fn write(&self, text: String) -> Result<(), String> {
        if text.is_empty() || text.encode_utf16().count() > LIMIT {
            return Err("Invalid text".into());
        }
        self.with(|clipboard| clipboard.set_text(text))
    }
}

/// The protocol counts UTF-16 units, as browsers do.
fn shorten(text: &mut String) {
    let mut units = 0;
    let end = text.char_indices().find_map(|(index, letter)| {
        units += letter.len_utf16();
        (units > LIMIT).then_some(index)
    });
    if let Some(end) = end {
        text.truncate(end);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_texts_are_cut_without_breaking_a_character() {
        let mut text = "a".repeat(LIMIT);
        shorten(&mut text);
        assert_eq!(text.len(), LIMIT);
        text.push('b');
        shorten(&mut text);
        assert_eq!(text.len(), LIMIT);

        let mut text = format!("{}😀b", "a".repeat(LIMIT - 1));
        shorten(&mut text);
        assert_eq!(text, "a".repeat(LIMIT - 1));
    }
}
