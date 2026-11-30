//! Private child of the Linux application. Reads the parent's pipe, with no network listener.
use base64::{engine::general_purpose::STANDARD, Engine};
use lume_desktop_lib::assistance::{self, Assistance, ManualEvent};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    ShareWindows,
    ShareDisplays,
    BeginDisplayShare {
        session: String,
        #[serde(rename = "displayId")]
        display_id: u32,
        focused: bool,
    },
    BeginShare {
        session: String,
        #[serde(rename = "windowId")]
        window_id: u32,
        focused: bool,
    },
    ShareFrame {
        session: String,
    },
    GrantControl {
        session: String,
        id: String,
        focused: bool,
    },
    ManualInput {
        session: String,
        id: String,
        event: ManualEvent,
        focused: bool,
    },
    RevokeControl {
        session: String,
    },
    EndShare {
        session: String,
    },
}

fn dispatch(command: Command, state: &Assistance, owner: u32) -> Result<Value, String> {
    match command {
        Command::ShareDisplays => return Ok(json!(assistance::share_displays()?)),
        Command::BeginDisplayShare { session, display_id, focused } =>
            assistance::begin_display_share(focused, state, session, display_id)?,
        Command::ShareWindows => return Ok(json!(assistance::share_windows(owner)?)),
        Command::BeginShare {
            session,
            window_id,
            focused,
        } => assistance::begin_share(focused, owner, state, session, window_id)?,
        Command::ShareFrame { session } => {
            return Ok(json!(
                STANDARD.encode(assistance::share_frame(state, session)?)
            ))
        }
        Command::GrantControl {
            session,
            id,
            focused,
        } => assistance::grant_control(focused, state, session, id)?,
        Command::ManualInput {
            session,
            id,
            event,
            focused,
        } => assistance::manual_input(focused, state, session, id, event)?,
        Command::RevokeControl { session } => assistance::revoke_control(state, session),
        Command::EndShare { session } => assistance::end_share(state, session),
    }
    Ok(Value::Null)
}

fn main() {
    let Some(owner) = std::env::args().nth(1).and_then(|v| v.parse::<u32>().ok()) else {
        return;
    };
    let state = Assistance::default();
    let mut out = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let result = serde_json::from_str::<Command>(&line)
            .map_err(|_| "Unknown action".into())
            .and_then(|command| dispatch(command, &state, owner));
        if writeln!(out, "{}", json!(result)).is_err() || out.flush().is_err() {
            break;
        }
    }
}
