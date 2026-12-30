//! The page of the window. It is local and complete, and it is the only one that can be shown or ask for
//! anything.

/// Where the window finds its own files.
const HOME: &str = if cfg!(dev) {
    "http://localhost:5175"
} else if cfg!(windows) {
    "http://tauri.localhost"
} else {
    "tauri://localhost"
};

/// The page and, when Lume was opened for one, the session it goes to.
pub fn path(code: Option<&str>) -> String {
    let session = code.map(|code| format!("?code={code}"));
    format!("index.html{}", session.unwrap_or_default())
}
pub fn address(code: &str) -> String {
    format!("{HOME}/{}", path(Some(code)))
}

/// The page writes what it likes after its own name: the session and the language.
pub fn is_ours(address: &str) -> bool {
    let place = address.split(['?', '#']).next().unwrap_or_default();
    matches!(place.strip_prefix(HOME), Some("" | "/" | "/index.html"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_is_a_part_of_the_address_of_the_page() {
        assert_eq!(path(None), "index.html");
        assert_eq!(path(Some("K7M2P")), "index.html?code=K7M2P");
        assert!(is_ours(&address("K7M2P")));
    }

    #[test]
    fn no_other_page_is_shown() {
        for rest in [
            "",
            "/",
            "/index.html",
            "/?code=K7M2P",
            "/index.html?lang=pt#x",
        ] {
            assert!(is_ours(&format!("{HOME}{rest}")), "{rest}");
        }
        for rest in [
            "/licencias.txt",
            "/index.html/x",
            ".example.com/",
            ":81/",
            "@example.com/",
        ] {
            assert!(!is_ours(&format!("{HOME}{rest}")), "{rest}");
        }
        for address in [
            "",
            "about:blank",
            "https://lumeapp.es/",
            "https://example.com/index.html",
            "file:///index.html",
            "ipc://localhost/",
            "https://tauri.localhost/",
        ] {
            assert!(!is_ours(address), "{address}");
        }
    }
}
