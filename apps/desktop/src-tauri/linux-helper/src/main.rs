//! Private child of the Linux application. Reads the pipe of its parent, with no network listener.
//!
//! Every message begins with the length of the rest. Numbers are 4 bytes long, little endian.
//!
//!  - It reads: the number of the request, who asks (1 byte), the length of the JSON, the JSON and the
//!    content that goes apart.
//!  - It writes: the number of the request, the kind of answer (1 byte: 0 error, 1 JSON, 2 bytes) and the
//!    answer.
use lume_engine::{code_in_arguments, may_open, Answer, Engine, Request};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, ErrorKind, Read, Write},
    os::fd::{FromRawFd, OwnedFd, RawFd},
    panic::{catch_unwind, AssertUnwindSafe},
    path::Path,
    sync::{Arc, Mutex, PoisonError},
    thread,
};

/// More than any piece of a file that the page sends.
const LONGEST: usize = 4 * 1024 * 1024;

/// Asked by the application itself. The page cannot.
#[derive(Debug, Deserialize)]
#[serde(tag = "command", rename_all = "snake_case", deny_unknown_fields)]
enum Own {
    /// The code of the session in the command line of the application.
    CodeIn {
        arguments: Vec<String>,
    },
    MayOpen {
        url: String,
    },
    FilePath {
        token: u32,
    },
    SharedArea,
    /// The page has gone away.
    Stop,
}

#[derive(Debug)]
enum Asked {
    Own(Own),
    Page {
        request: Request,
        focused: bool,
        bytes: Vec<u8>,
    },
}

/// The number of a message, and what it asks unless it cannot be understood.
struct Message(u32, Result<Asked, String>);

impl Message {
    fn read(input: &mut impl Read) -> io::Result<Self> {
        const START: usize = 9;
        let mut length = [0; 4];
        input.read_exact(&mut length)?;
        let length = u32::from_le_bytes(length) as usize;
        if !(START..=LONGEST).contains(&length) {
            return Err(ErrorKind::InvalidData.into());
        }
        let mut start = [0; START];
        input.read_exact(&mut start)?;
        let mut rest = vec![0; length - START];
        input.read_exact(&mut rest)?;
        let [a, b, c, d, who, e, f, g, h] = start;
        let json = u32::from_le_bytes([e, f, g, h]) as usize;
        if json > rest.len() {
            return Err(ErrorKind::InvalidData.into());
        }
        let bytes = rest.split_off(json);
        let number = u32::from_le_bytes([a, b, c, d]);
        Ok(Self(number, understand(who, &rest, bytes)))
    }
}
fn understand(who: u8, json: &[u8], bytes: Vec<u8>) -> Result<Asked, String> {
    let unknown = |_| "Unknown action".to_owned();
    match who {
        0 => serde_json::from_slice(json)
            .map(Asked::Own)
            .map_err(unknown),
        1 | 2 => {
            let mut arguments: Value = serde_json::from_slice(json).map_err(unknown)?;
            let command = arguments.get_mut("command").map(Value::take);
            let command = command.as_ref().and_then(Value::as_str);
            Ok(Asked::Page {
                request: Request::read(command.unwrap_or_default(), arguments)?,
                focused: who == 2,
                bytes,
            })
        }
        _ => Err("Unknown action".into()),
    }
}

fn answer(engine: &Engine, asked: Asked) -> Result<Answer, String> {
    let own = match asked {
        Asked::Own(own) => own,
        Asked::Page {
            request,
            focused,
            bytes,
        } => return engine.answer(request, focused, &bytes),
    };
    Ok(Answer::Json(match own {
        Own::CodeIn { arguments } => json!(code_in_arguments(arguments)),
        Own::MayOpen { url } if may_open(&url) => Value::Null,
        Own::MayOpen { .. } => return Err("Address not allowed".into()),
        Own::FilePath { token } => json!(engine.downloads.path(token)?),
        Own::SharedArea => {
            let area = engine.shared_area();
            json!(area.map(|a| [a.x, a.y, a.width as i32, a.height as i32]))
        }
        Own::Stop => {
            stop(engine);
            Value::Null
        }
    }))
}

fn write(output: &mut impl Write, number: u32, answer: Result<Answer, String>) -> io::Result<()> {
    let (kind, bytes) = match answer {
        Err(why) => (0, why.into_bytes()),
        Ok(Answer::Json(value)) => (1, value.to_string().into_bytes()),
        Ok(Answer::Bytes(bytes)) => (2, bytes),
    };
    output.write_all(&(bytes.len() as u32 + 5).to_le_bytes())?;
    output.write_all(&number.to_le_bytes())?;
    output.write_all(&[kind])?;
    output.write_all(&bytes)?;
    output.flush()
}

fn stop(engine: &Engine) {
    engine.stop();
    engine.downloads.abandon();
}

/// Chromium leaves to its children whatever it has open. While one end of the pipe of its page is also open
/// here, the window does not find out that the page has died.
fn let_go_of_what_is_not_ours() {
    let all = Path::new("/proc/self/fd");
    let Ok(open) = fs::read_dir(all) else {
        return;
    };
    let number = |file: fs::DirEntry| file.file_name().to_str()?.parse::<RawFd>().ok();
    let open: Vec<_> = open.flatten().filter_map(number).collect();
    for number in open.into_iter().filter(|number| *number > 2) {
        // The list itself was one of them, and it is closed by now.
        if all.join(number.to_string()).is_symlink() {
            // SAFETY: this is the first thing the process does, so none of them is in use.
            drop(unsafe { OwnedFd::from_raw_fd(number) });
        }
    }
}

fn main() {
    let_go_of_what_is_not_ours();
    let owner = std::env::args().nth(1).and_then(|pid| pid.parse().ok());
    let Some(owner) = owner else {
        return;
    };
    let engine = Arc::new(Engine::new(owner));
    let output = Arc::new(Mutex::new(io::stdout()));
    let mut input = io::stdin().lock();
    while let Ok(Message(number, asked)) = Message::read(&mut input) {
        let (engine, output) = (engine.clone(), output.clone());
        let in_order = match &asked {
            Ok(Asked::Page { request, .. }) => request.is_decision(),
            _ => true,
        };
        let work = move || {
            let answer = catch_unwind(AssertUnwindSafe(|| answer(&engine, asked?)));
            let answer = answer.unwrap_or_else(|_| Err("Unexpected failure".into()));
            let mut output = output.lock().unwrap_or_else(PoisonError::into_inner);
            // If nobody reads it, the application has finished, and this is about to.
            let _ = write(&mut *output, number, answer);
        };
        if in_order {
            work();
        } else {
            thread::spawn(work);
        }
    }
    // The application has finished, in whatever way. Nothing can stay pressed.
    stop(&engine);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(who: u8, json: &str, bytes: &[u8]) -> Vec<u8> {
        let mut rest = 7u32.to_le_bytes().to_vec();
        rest.push(who);
        rest.extend((json.len() as u32).to_le_bytes());
        rest.extend(json.as_bytes());
        rest.extend(bytes);
        [&(rest.len() as u32).to_le_bytes(), rest.as_slice()].concat()
    }
    fn ask(who: u8, json: &str) -> Result<Answer, String> {
        let Message(_, asked) = Message::read(&mut message(who, json, b"").as_slice()).unwrap();
        answer(&Engine::new(1), asked?)
    }

    #[test]
    fn reads_the_json_and_what_goes_apart() {
        let write = r#"{"command":"file_write","token":1}"#;
        let Message(number, asked) =
            Message::read(&mut message(2, write, b"abc").as_slice()).unwrap();
        assert_eq!(number, 7);
        let Ok(Asked::Page { focused, bytes, .. }) = asked else {
            panic!("{asked:?}");
        };
        assert!(focused);
        assert_eq!(bytes, b"abc");
        for broken in [
            &[][..],
            &[1, 0, 0],
            &[8, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1],
            &[255, 255, 255, 255],
            &message(1, "{}", b"")[..12],
        ] {
            assert!(Message::read(&mut &broken[..]).is_err());
        }
        // A JSON longer than its message.
        let mut lying = message(1, "{}", b"");
        lying[9] = 200;
        assert!(Message::read(&mut lying.as_slice()).is_err());
    }

    #[test]
    fn the_page_and_the_application_ask_different_things() {
        let code = r#"{"command":"code_in","arguments":["lume","lume://K7M2P"]}"#;
        assert_eq!(ask(0, code), Ok(Answer::Json(json!("K7M2P"))));
        let unknown = Err("Unknown action".into());
        assert_eq!(ask(1, code), unknown);
        assert_eq!(ask(2, r#"{"command":"stop"}"#), unknown);
        assert_eq!(ask(3, r#"{"command":"stop"}"#), unknown);
        assert_eq!(ask(0, r#"{"command":"share_displays"}"#), unknown);
        for json in ["", "[]", "{}", r#"{"command":1}"#] {
            assert_eq!(ask(1, json), unknown, "{json}");
        }
        let allowed = r#"{"command":"may_open","url":"https://lumeapp.es/ayuda"}"#;
        assert_eq!(ask(0, allowed), Ok(Answer::Json(Value::Null)));
        assert!(ask(0, r#"{"command":"may_open","url":"file:///etc/passwd"}"#).is_err());
    }

    #[test]
    fn only_the_click_of_the_person_gives_permission() {
        let session = "11111111-1111-4111-8111-111111111111";
        let begin =
            format!(r#"{{"command":"begin_display_share","session":"{session}","displayId":1}}"#);
        assert_eq!(ask(1, &begin), Err("Local approval required".into()));
        // It cannot be said from inside the JSON either.
        let begin = begin.replace("{\"command", "{\"focused\":true,\"command");
        assert_eq!(ask(1, &begin), Err("Unknown action".into()));
    }

    #[test]
    fn answers_say_how_long_they_are() {
        let mut written = Vec::new();
        write(&mut written, 9, Ok(Answer::Bytes(vec![1, 2, 3]))).unwrap();
        assert_eq!(written, [8, 0, 0, 0, 9, 0, 0, 0, 2, 1, 2, 3]);
        written.clear();
        write(&mut written, 9, Err("no".into())).unwrap();
        assert_eq!(written, [7, 0, 0, 0, 9, 0, 0, 0, 0, b'n', b'o']);
    }
}
