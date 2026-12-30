//! What may come in from a link or a command line, and which addresses may be opened.

/// `SESSION_CODE_ALPHABET` in packages/shared/src/session-code.ts.
const ALPHABET: &str = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const LENGTH: usize = 5;

/// A session code, also when a browser made the link lowercase.
pub fn session_code(text: &str) -> Option<String> {
    let code = text.to_ascii_uppercase();
    (code.len() == LENGTH && code.chars().all(|letter| ALPHABET.contains(letter))).then_some(code)
}

/// The code in `lume://K7M2P`. Some systems add a slash at the end.
pub fn code_in_link(link: &str) -> Option<String> {
    let (scheme, rest) = link.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("lume") {
        return None;
    }
    session_code(rest.strip_suffix('/').unwrap_or(rest))
}

/// The code Lume was opened with, by a link or by itself with `--code=K7M2P`.
pub fn code_in_arguments(arguments: impl IntoIterator<Item = String>) -> Option<String> {
    arguments
        .into_iter()
        .find_map(|argument| match argument.strip_prefix("--code=") {
            Some(code) => session_code(code),
            None => code_in_link(&argument),
        })
}

const PAGES: [&str; 3] = [
    "https://lumeapp.es/",
    "https://app.lumeapp.es/",
    "https://api.lumeapp.es/v1/downloads/",
];

/// Only Lume's own pages and downloads can be opened from the application.
pub fn may_open(url: &str) -> bool {
    let harmless = |letter: char| letter.is_ascii_graphic() && !"\"'<>\\^`{|}".contains(letter);
    let steps_back = |part: &str| {
        let part = part.to_ascii_lowercase().replace("%2e", ".");
        part == "." || part == ".."
    };
    PAGES.iter().any(|page| url.starts_with(page))
        && url.len() <= 2_048
        && url.chars().all(harmless)
        && !url.split(['/', '?', '#']).any(steps_back)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_comes_from_a_link_or_from_the_command_line() {
        for link in ["lume://K7M2P", "lume://K7M2P/", "LUME://k7m2p"] {
            assert_eq!(code_in_link(link).as_deref(), Some("K7M2P"), "{link}");
        }
        let arguments = |list: &[&str]| code_in_arguments(list.iter().map(|a| a.to_string()));
        assert_eq!(
            arguments(&["lume.exe", "--code=K7M2P"]).as_deref(),
            Some("K7M2P")
        );
        assert_eq!(
            arguments(&["/opt/lume/lume", "--no-sandbox", "lume://K7M2P"]).as_deref(),
            Some("K7M2P")
        );
        assert_eq!(arguments(&["lume.exe", "K7M2P"]), None);
    }

    #[test]
    fn anything_that_is_not_exactly_a_code_is_ignored() {
        for link in [
            "",
            "K7M2P",
            "lume:K7M2P",
            "lume://",
            "lume://K7M2",
            "lume://K7M2PP",
            "lume://K7M20",
            "lume://K7M2I",
            "lume://K7M2P//",
            "lume://K7M2P?x=1",
            "lume://K7M2P#x",
            "lume://K7M2P --code",
            "lume://app/support/index.html",
            "lume://ÑÑ2",
            "https://K7M2P",
            "xlume://K7M2P",
        ] {
            assert_eq!(code_in_link(link), None, "{link}");
        }
        let arguments = |list: &[&str]| code_in_arguments(list.iter().map(|a| a.to_string()));
        assert_eq!(arguments(&["--code=K7M2P&x=1"]), None);
        assert_eq!(arguments(&["--code=", "--code"]), None);
    }

    #[test]
    fn only_opens_pages_and_downloads_of_lume() {
        for url in [
            "https://lumeapp.es/",
            "https://lumeapp.es/ayuda/mac?desde=app#permisos",
            "https://app.lumeapp.es/historial",
            "https://api.lumeapp.es/v1/downloads/windows",
        ] {
            assert!(may_open(url), "{url}");
        }
        for url in [
            "http://lumeapp.es/",
            "https://lumeapp.es",
            "https://lumeapp.es.example.com/",
            "https://lumeapp.es@example.com/",
            "https://example.com/https://lumeapp.es/",
            "https://api.lumeapp.es/v1/sessions",
            "https://api.lumeapp.es/v1/downloads/../auth/logout",
            "https://api.lumeapp.es/v1/downloads/%2e%2E/auth/logout",
            "https://api.lumeapp.es/v1/downloads/.%2e/auth",
            "https://lumeapp.es/a b",
            "https://lumeapp.es/\"&calc",
            "https://lumeapp.es/\\..\\x",
            "https://lumeapp.es/\n",
            "file:///etc/passwd",
            "ms-settings:privacy",
            "",
        ] {
            assert!(!may_open(url), "{url}");
        }
        assert!(!may_open(&format!(
            "https://lumeapp.es/{}",
            "a".repeat(2_048)
        )));
    }
}
