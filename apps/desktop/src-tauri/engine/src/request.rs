//! What the interface can ask for, the same on every system. The names are those that
//! apps/client-web/src/lib/desktop-share.ts uses, and tests/commands.json keeps both in agreement.
use crate::{action::ManualInput, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Deserialize)]
#[serde(
    tag = "command",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    ShareWindows,
    ShareDisplays,
    BeginShare {
        session: String,
        window_id: u32,
    },
    BeginDisplayShare {
        session: String,
        display_id: u32,
    },
    ShareFrame {
        session: String,
        after: u32,
    },
    SwitchDisplay {
        session: String,
        display_id: u32,
    },
    EndShare {
        session: String,
    },
    GrantControl {
        session: String,
        id: String,
    },
    RevokeControl {
        session: String,
    },
    ManualInput {
        session: String,
        id: String,
        generation: u32,
        event: ManualInput,
    },
    GrantClipboard {
        session: String,
        id: String,
    },
    RevokeClipboard {
        session: String,
    },
    ClipboardRead {
        session: String,
        id: String,
    },
    ClipboardWrite {
        session: String,
        id: String,
        text: String,
    },
    FileBegin {
        name: String,
        size: u64,
    },
    /// The content comes apart.
    FileWrite {
        token: u32,
    },
    FileFinish {
        token: u32,
    },
    FileCancel {
        token: u32,
    },
}

impl Request {
    /// `arguments` is the object that came with the name of the command, or nothing.
    pub fn read(command: &str, arguments: Value) -> Result<Self, String> {
        let unknown = || "Unknown action".to_owned();
        let mut fields = match arguments {
            Value::Object(fields) => fields,
            Value::Null => Map::new(),
            _ => return Err(unknown()),
        };
        fields.insert("command".into(), command.into());
        serde_json::from_value(Value::Object(fields)).map_err(|_| unknown())
    }

    /// Whether it is something the person decides. These have to be carried out one by one and in the order
    /// they were decided: taking a permission away right after giving it must not arrive first. They are
    /// quick. The rest can wait for a picture, a disk or another program, and goes on its own.
    pub fn is_decision(&self) -> bool {
        matches!(
            self,
            Self::BeginShare { .. }
                | Self::BeginDisplayShare { .. }
                | Self::SwitchDisplay { .. }
                | Self::EndShare { .. }
                | Self::GrantControl { .. }
                | Self::RevokeControl { .. }
                | Self::GrantClipboard { .. }
                | Self::RevokeClipboard { .. }
        )
    }
}

#[derive(Debug, PartialEq)]
pub enum Answer {
    Json(Value),
    Bytes(Vec<u8>),
}

const DONE: Answer = Answer::Json(Value::Null);
fn json(value: impl Serialize) -> Result<Answer, String> {
    let value = serde_json::to_value(value).map_err(|_| "Unreadable answer")?;
    Ok(Answer::Json(value))
}

impl Engine {
    /// `focused`: the person is using Lume's window. `bytes`: the content that came apart.
    pub fn answer(&self, request: Request, focused: bool, bytes: &[u8]) -> Result<Answer, String> {
        match request {
            Request::ShareWindows => return json(self.share_windows()?),
            Request::ShareDisplays => return json(self.share_displays()?),
            Request::BeginShare { session, window_id } => {
                self.begin_share(focused, &session, window_id)?;
            }
            Request::BeginDisplayShare {
                session,
                display_id,
            } => self.begin_display_share(focused, &session, display_id)?,
            Request::ShareFrame { session, after } => {
                return self.share_frame(&session, after).map(Answer::Bytes)
            }
            Request::SwitchDisplay {
                session,
                display_id,
            } => self.switch_display(focused, &session, display_id)?,
            Request::EndShare { session } => self.end_share(&session),
            Request::GrantControl { session, id } => self.grant_control(focused, &session, &id)?,
            Request::RevokeControl { session } => self.revoke_control(&session),
            Request::ManualInput {
                session,
                id,
                generation,
                event,
            } => self.manual_input(&session, &id, generation, &event)?,
            Request::GrantClipboard { session, id } => {
                self.grant_clipboard(focused, &session, &id)?;
            }
            Request::RevokeClipboard { session } => self.revoke_clipboard(&session),
            Request::ClipboardRead { session, id } => {
                return json(self.clipboard_read(&session, &id)?)
            }
            Request::ClipboardWrite { session, id, text } => {
                self.clipboard_write(&session, &id, text)?;
            }
            Request::FileBegin { name, size } => return json(self.downloads.begin(&name, size)?),
            Request::FileWrite { token } => self.downloads.write(token, bytes)?,
            // The page has no use for the path. `file_reveal` opens the folder.
            Request::FileFinish { token } => drop(self.downloads.finish(token)?),
            Request::FileCancel { token } => self.downloads.cancel(token),
        }
        Ok(DONE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fake::Handle;
    use serde_json::json;
    use std::sync::Arc;

    #[derive(Deserialize)]
    struct Sample {
        command: String,
        #[serde(default)]
        args: Value,
        /// Answered by the application around the engine.
        #[serde(default)]
        shell: bool,
    }

    fn samples() -> Vec<Sample> {
        serde_json::from_str(include_str!("../tests/commands.json")).unwrap()
    }

    #[test]
    fn understands_everything_the_interface_sends() {
        assert!(samples().len() > 20);
        for sample in samples() {
            let request = Request::read(&sample.command, sample.args);
            assert_eq!(request.is_err(), sample.shell, "{}", sample.command);
        }
    }

    #[test]
    fn refuses_what_it_does_not_know() {
        for (command, arguments) in [
            ("stop", json!({})),
            ("", Value::Null),
            ("share_frame", json!({ "session": "a" })),
            ("share_frame", json!({ "session": "a", "after": -1 })),
            ("end_share", json!({ "session": "a", "focused": true })),
            ("end_share", json!(["a"])),
            ("grant_control", json!({ "session": 1, "id": "b" })),
        ] {
            let request = Request::read(command, arguments);
            assert_eq!(request.unwrap_err(), "Unknown action", "{command}");
        }
        // The name is the one the application received, whatever comes inside.
        let request = Request::read("end_share", json!({ "command": "x", "session": "a" }));
        assert!(matches!(request, Ok(Request::EndShare { .. })));
    }

    #[test]
    fn the_person_decides_with_a_click_and_their_decisions_keep_their_order() {
        const GIVES: [&str; 5] = [
            "begin_share",
            "begin_display_share",
            "switch_display",
            "grant_control",
            "grant_clipboard",
        ];
        const TAKES: [&str; 3] = ["end_share", "revoke_control", "revoke_clipboard"];
        let mut decisions = 0;
        for Sample { command, args, .. } in samples().into_iter().filter(|s| !s.shell) {
            let ask = || Request::read(&command, args.clone()).unwrap();
            let engine = Engine::with(Arc::new(Handle(Arc::default())));
            let without_a_click = engine.answer(ask(), false, b"");
            let approval = Err("Local approval required".into());
            if GIVES.contains(&command.as_str()) {
                assert_eq!(without_a_click, approval, "{command}");
                assert_ne!(engine.answer(ask(), true, b""), approval, "{command}");
            } else {
                assert_ne!(without_a_click, approval, "{command}");
            }
            let decides = [&GIVES[..], &TAKES].concat().contains(&command.as_str());
            assert_eq!(ask().is_decision(), decides, "{command}");
            decisions += usize::from(decides);
        }
        assert_eq!(decisions, GIVES.len() + TAKES.len());
    }
}
