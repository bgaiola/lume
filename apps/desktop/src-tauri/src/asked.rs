//! What the page asks for. The engine knows most of it, and the rest is about the window.
use lume_engine::{may_open, session_code, Request};
use serde_json::Value;

#[derive(Debug)]
pub enum Asked {
    Window(Own),
    Engine(Request),
}

#[derive(Debug, PartialEq)]
pub enum Own {
    DeviceInfo,
    SharingWindow { compact: bool },
    RestartElevated { code: String },
    OpenExternal { url: String },
    FileReveal { token: u32 },
}

pub fn read(command: &str, arguments: Value) -> Result<Asked, String> {
    match own(command, &arguments) {
        Some(own) => Ok(Asked::Window(own)),
        None => Request::read(command, arguments).map(Asked::Engine),
    }
}

/// Nothing also when it asks for something that cannot be, as another address. For the engine it is
/// unknown too.
fn own(command: &str, arguments: &Value) -> Option<Own> {
    let text = |name: &str| arguments[name].as_str();
    Some(match command {
        "device_info" => Own::DeviceInfo,
        "sharing_window" => Own::SharingWindow {
            compact: arguments["compact"].as_bool()?,
        },
        "restart_elevated" => Own::RestartElevated {
            code: session_code(text("code")?)?,
        },
        "open_external" => Own::OpenExternal {
            url: text("url").filter(|url| may_open(url))?.into(),
        },
        "file_reveal" => Own::FileReveal {
            token: arguments["token"].as_u64()?.try_into().ok()?,
        },
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn understands_everything_the_page_sends() {
        let samples: Value =
            serde_json::from_str(include_str!("../engine/tests/commands.json")).unwrap();
        for sample in samples.as_array().unwrap() {
            let command = sample["command"].as_str().unwrap();
            let asked = read(command, sample["args"].clone());
            let ours = sample["shell"].as_bool().unwrap_or_default();
            match asked {
                Ok(Asked::Window(own)) => assert!(ours, "{command}: {own:?}"),
                Ok(Asked::Engine(request)) => assert!(!ours, "{command}: {request:?}"),
                Err(why) => panic!("{command}: {why}"),
            }
        }
    }

    #[test]
    fn refuses_what_cannot_be() {
        for (command, arguments) in [
            ("", Value::Null),
            ("stop", Value::Null),
            ("sharing_window", json!({})),
            ("sharing_window", json!({ "compact": "yes" })),
            ("restart_elevated", json!({ "code": "K7M2" })),
            ("restart_elevated", json!({ "code": "K7M2P --after=1" })),
            ("open_external", json!({ "url": "https://example.com/" })),
            ("open_external", json!({ "url": "file:///etc/passwd" })),
            ("file_reveal", json!({ "token": -1 })),
            ("file_reveal", json!(["/etc/passwd"])),
        ] {
            let asked = read(command, arguments);
            assert_eq!(asked.unwrap_err(), "Unknown action", "{command}");
        }
    }
}
