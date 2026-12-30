//! Text only, and only while the customer allows it.
use arboard::Error;
use std::{
    sync::{mpsc::channel, Arc, Mutex, PoisonError},
    thread,
    time::Duration,
};

/// `clipboardTextLimit` in packages/protocol/src/assistance.ts.
const LIMIT: usize = 64_000;
/// The text can belong to a program that does not answer, and nobody should wait for it.
const PATIENCE: Duration = Duration::from_secs(1);

const UNAVAILABLE: &str = "Clipboard unavailable";

/// Kept open because on X11 a copied text lives in the program that copied it.
#[derive(Default)]
pub(crate) struct Clipboard(Arc<Mutex<Option<arboard::Clipboard>>>);

impl Clipboard {
    fn with<T: Send + 'static>(
        &self,
        run: impl FnOnce(&mut arboard::Clipboard) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, String> {
        let clipboard = self.0.clone();
        let (tell, told) = channel();
        let asking = Arc::new(());
        let asked = Arc::downgrade(&asking);
        thread::spawn(move || {
            let mut open = clipboard.lock().unwrap_or_else(PoisonError::into_inner);
            // While the one before did not answer, whoever wanted this could have given up.
            if asked.strong_count() > 0 {
                let _ = tell.send(attempt(&mut open, run));
            }
        });
        let answer = told.recv_timeout(PATIENCE);
        drop(asking);
        answer.unwrap_or_else(|_| Err(UNAVAILABLE.into()))
    }

    pub fn read(&self) -> Result<String, String> {
        let text = self.with(arboard::Clipboard::get_text)?;
        if text.is_empty() {
            return Err("No text in clipboard".into());
        }
        // The page separates the lines as browsers do.
        let text = if cfg!(windows) {
            text.replace("\r\n", "\n")
        } else {
            text
        };
        fits(&text)?;
        Ok(text)
    }

    pub fn write(&self, text: String) -> Result<(), String> {
        if text.is_empty() {
            return Err("Invalid text".into());
        }
        fits(&text)?;
        let text = if cfg!(windows) {
            text.replace("\r\n", "\n").replace('\n', "\r\n")
        } else {
            text
        };
        self.with(|clipboard| clipboard.set_text(text))
    }
}

fn attempt<T>(
    open: &mut Option<arboard::Clipboard>,
    run: impl FnOnce(&mut arboard::Clipboard) -> Result<T, Error>,
) -> Result<T, String> {
    let clipboard = match open {
        Some(clipboard) => clipboard,
        None => open.insert(arboard::Clipboard::new().map_err(|_| UNAVAILABLE)?),
    };
    run(clipboard).map_err(|error| match error {
        Error::ContentNotAvailable | Error::ConversionFailure => "No text in clipboard".into(),
        _ => UNAVAILABLE.into(),
    })
}

/// The protocol counts UTF-16 units, as browsers do. Half a text would look like a whole one.
fn fits(text: &str) -> Result<(), String> {
    if text.encode_utf16().count() > LIMIT {
        return Err("Text too long".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_does_not_fit_is_refused_whole() {
        let mut text = "ñ".repeat(LIMIT);
        assert_eq!(fits(&text), Ok(()));
        text.push('\n');
        assert_eq!(fits(&text), Err("Text too long".into()));
        // It counts for two.
        let mut text = "😀".repeat(LIMIT / 2);
        assert_eq!(fits(&text), Ok(()));
        text.push('a');
        assert_eq!(fits(&text), Err("Text too long".into()));
    }

    #[test]
    fn nothing_and_too_much_are_never_copied() {
        let clipboard = Clipboard::default();
        assert_eq!(clipboard.write(String::new()), Err("Invalid text".into()));
        let long = "a".repeat(LIMIT + 1);
        assert_eq!(clipboard.write(long), Err("Text too long".into()));
        assert!(clipboard.0.lock().unwrap().is_none());
    }
}
