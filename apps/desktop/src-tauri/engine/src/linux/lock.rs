//! Whether the person's session is locked. X11 does not know, so this asks the rest of the system over
//! D-Bus. Only a handful of messages are needed, too few to bring in a library.
use std::{
    io::{self, ErrorKind, Read, Write},
    os::{
        linux::net::SocketAddrExt,
        unix::net::{SocketAddr, UnixStream},
    },
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

const FRESH: Duration = Duration::from_millis(300);
const RETRY: Duration = Duration::from_secs(5);
/// Nobody waits longer than this for a bus that does not answer.
const PATIENCE: Duration = Duration::from_millis(150);

const SYSTEM_BUS: &str = "unix:path=/run/dbus/system_bus_socket";
const SESSION: &str = "org.freedesktop.login1.Session";
/// Each desktop has its own, with the same question.
const SCREEN_SAVERS: [(&str, &str); 5] = [
    ("org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"),
    ("org.freedesktop.ScreenSaver", "/ScreenSaver"),
    ("org.cinnamon.ScreenSaver", "/org/cinnamon/ScreenSaver"),
    ("org.mate.ScreenSaver", "/org/mate/ScreenSaver"),
    ("org.xfce.ScreenSaver", "/org/xfce/ScreenSaver"),
];

#[derive(Default)]
pub(super) struct SessionLock(Mutex<State>);
#[derive(Default)]
struct State {
    locked: bool,
    asked: Option<Instant>,
    system: Line,
    session: Line,
}
/// A bus that may not be there, or may come back.
#[derive(Default)]
struct Line {
    bus: Option<Bus>,
    tried: Option<Instant>,
}

impl SessionLock {
    pub fn is_locked(&self) -> bool {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if state.asked.is_none_or(|last| last.elapsed() >= FRESH) {
            state.locked = state.ask();
            state.asked = Some(Instant::now());
        }
        state.locked
    }
}

impl State {
    fn ask(&mut self) -> bool {
        let address = std::env::var("DBUS_SYSTEM_BUS_ADDRESS").unwrap_or(SYSTEM_BUS.into());
        let locked = self.system.with(&address, |bus| {
            let mut property = |name| {
                bus.ask(
                    &Call {
                        destination: "org.freedesktop.login1",
                        path: "/org/freedesktop/login1/session/auto",
                        interface: "org.freedesktop.DBus.Properties",
                        member: "Get",
                    },
                    &[SESSION, name],
                )
            };
            // Another person may be using the computer while this session waits behind.
            Ok(property("LockedHint")? == Some(true) || property("Active")? == Some(false))
        });
        let address = std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap_or_default();
        locked
            || self.session.with(&address, |bus| {
                for (name, path) in SCREEN_SAVERS {
                    let call = Call {
                        destination: name,
                        path,
                        interface: name,
                        member: "GetActive",
                    };
                    if bus.ask(&call, &[])? == Some(true) {
                        return Ok(true);
                    }
                }
                Ok(false)
            })
    }
}

impl Line {
    fn with(&mut self, address: &str, run: impl FnOnce(&mut Bus) -> io::Result<bool>) -> bool {
        if self.bus.is_none() && self.tried.is_none_or(|last| last.elapsed() >= RETRY) {
            self.tried = Some(Instant::now());
            self.bus = Bus::open(address).ok();
        }
        let Some(bus) = &mut self.bus else {
            return false;
        };
        run(bus).unwrap_or_else(|_| {
            self.bus = None;
            false
        })
    }
}

struct Call<'a> {
    destination: &'a str,
    path: &'a str,
    interface: &'a str,
    member: &'a str,
}

struct Bus {
    stream: UnixStream,
    serial: u32,
}

const METHOD_CALL: u8 = 1;
const METHOD_RETURN: u8 = 2;
const NO_AUTO_START: u8 = 2;
const LITTLE_ENDIAN: u8 = b'l';
const LONGEST: usize = 64 * 1024;

fn unreadable() -> io::Error {
    ErrorKind::InvalidData.into()
}

impl Bus {
    fn open(address: &str) -> io::Result<Self> {
        let stream = address
            .split(';')
            .find_map(|option| connect(option).ok())
            .ok_or(ErrorKind::NotFound)?;
        stream.set_read_timeout(Some(PATIENCE))?;
        stream.set_write_timeout(Some(PATIENCE))?;
        let mut bus = Self { stream, serial: 0 };
        // SAFETY: asks for a number and cannot fail.
        let user = unsafe { libc::getuid() }.to_string();
        let user: String = user.bytes().map(|digit| format!("{digit:02x}")).collect();
        write!(bus.stream, "\0AUTH EXTERNAL {user}\r\n")?;
        let mut answer = Vec::new();
        while !answer.ends_with(b"\r\n") {
            let mut byte = [0];
            bus.stream.read_exact(&mut byte)?;
            answer.push(byte[0]);
            if answer.len() > 512 {
                return Err(unreadable());
            }
        }
        if !answer.starts_with(b"OK ") {
            return Err(ErrorKind::PermissionDenied.into());
        }
        bus.stream.write_all(b"BEGIN\r\n")?;
        let hello = Call {
            destination: "org.freedesktop.DBus",
            path: "/org/freedesktop/DBus",
            interface: "org.freedesktop.DBus",
            member: "Hello",
        };
        bus.ask(&hello, &[])?;
        Ok(bus)
    }

    /// The answer when it is a yes or a no, and nothing when nobody can answer.
    fn ask(&mut self, call: &Call, texts: &[&str]) -> io::Result<Option<bool>> {
        self.serial += 1;
        let mut body = Vec::new();
        texts.iter().for_each(|text| put_text(&mut body, text));
        let message = write_message(
            (METHOD_CALL, NO_AUTO_START),
            self.serial,
            &[
                (PATH, Field::Path(call.path)),
                (INTERFACE, Field::Text(call.interface)),
                (MEMBER, Field::Text(call.member)),
                (DESTINATION, Field::Text(call.destination)),
            ],
            &"s".repeat(texts.len()),
            &body,
        );
        self.stream.write_all(&message)?;
        // Other messages can arrive before the answer.
        for _ in 0..64 {
            let (kind, answered, body) = read_message(&mut self.stream)?;
            if answered == Some(self.serial) {
                return Ok((kind == METHOD_RETURN).then(|| yes_or_no(&body)).flatten());
            }
        }
        Err(unreadable())
    }
}

fn connect(address: &str) -> io::Result<UnixStream> {
    let options = address.strip_prefix("unix:").ok_or(ErrorKind::NotFound)?;
    for option in options.split(',') {
        if let Some(path) = option.strip_prefix("path=") {
            return UnixStream::connect(path);
        }
        if let Some(name) = option.strip_prefix("abstract=") {
            return UnixStream::connect_addr(&SocketAddr::from_abstract_name(name)?);
        }
    }
    Err(ErrorKind::NotFound.into())
}

fn align(bytes: &mut Vec<u8>, to: usize) {
    bytes.resize(bytes.len().next_multiple_of(to), 0);
}
fn put_text(bytes: &mut Vec<u8>, text: &str) {
    align(bytes, 4);
    bytes.extend((text.len() as u32).to_le_bytes());
    bytes.extend(text.as_bytes());
    bytes.push(0);
}

#[derive(Clone, Copy)]
enum Field<'a> {
    Path(&'a str),
    Text(&'a str),
    #[cfg(test)]
    Number(u32),
}
const PATH: u8 = 1;
const INTERFACE: u8 = 2;
const MEMBER: u8 = 3;
const REPLY_SERIAL: u8 = 5;
const DESTINATION: u8 = 6;
const SIGNATURE: u8 = 8;

/// `signature` has a letter for each value in the body.
fn write_message(
    (kind, flags): (u8, u8),
    serial: u32,
    given: &[(u8, Field)],
    signature: &str,
    body: &[u8],
) -> Vec<u8> {
    // Each field starts at a multiple of eight, counted from the beginning of the message. The part
    // before them is 16 bytes long, so counting from here gives the same.
    let mut fields = Vec::new();
    for (code, value) in given {
        align(&mut fields, 8);
        let (letter, text) = match value {
            Field::Path(text) => (b'o', text),
            Field::Text(text) => (b's', text),
            #[cfg(test)]
            Field::Number(number) => {
                fields.extend([*code, 1, b'u', 0]);
                fields.extend(number.to_le_bytes());
                continue;
            }
        };
        fields.extend([*code, 1, letter, 0]);
        put_text(&mut fields, text);
    }
    if !signature.is_empty() {
        align(&mut fields, 8);
        fields.extend([SIGNATURE, 1, b'g', 0, signature.len() as u8]);
        fields.extend(signature.bytes());
        fields.push(0);
    }
    let mut message = vec![LITTLE_ENDIAN, kind, flags, 1];
    message.extend((body.len() as u32).to_le_bytes());
    message.extend(serial.to_le_bytes());
    message.extend((fields.len() as u32).to_le_bytes());
    message.extend(fields);
    align(&mut message, 8);
    message.extend(body);
    message
}

/// Its kind, the message it answers and what it says.
fn read_message(stream: &mut impl Read) -> io::Result<(u8, Option<u32>, Vec<u8>)> {
    let mut start = [0; 16];
    stream.read_exact(&mut start)?;
    let length = |at: usize| {
        let bytes = [start[at], start[at + 1], start[at + 2], start[at + 3]];
        u32::from_le_bytes(bytes) as usize
    };
    let (body, fields) = (length(4), length(12));
    if start[0] != LITTLE_ENDIAN || body > LONGEST || fields > LONGEST {
        return Err(unreadable());
    }
    let mut rest = vec![0; fields.next_multiple_of(8) + body];
    stream.read_exact(&mut rest)?;
    let said = rest.split_off(fields.next_multiple_of(8));
    Ok((start[1], answers_to(&rest[..fields]), said))
}

/// The field that tells which message is being answered.
fn answers_to(fields: &[u8]) -> Option<u32> {
    let number = |at: usize| Some(u32::from_le_bytes(fields.get(at..at + 4)?.try_into().ok()?));
    let mut at: usize = 0;
    loop {
        at = at.next_multiple_of(8);
        let code = *fields.get(at)?;
        let kind = *fields.get(at + 2)?;
        at = (at + 4).next_multiple_of(if kind == b'g' { 1 } else { 4 });
        match kind {
            b'u' if code == REPLY_SERIAL => return number(at),
            b'u' => at += 4,
            b's' | b'o' => at += 4 + number(at)? as usize + 1,
            b'g' => at += 1 + usize::from(*fields.get(at)?) + 1,
            _ => return None,
        }
    }
}

/// A boolean, alone or inside a variant.
fn yes_or_no(body: &[u8]) -> Option<bool> {
    let value = match body {
        [1, b'b', 0, _, value @ ..] => value,
        value => value,
    };
    Some(u32::from_le_bytes(value.try_into().ok()?) != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        process::{Child, Command, Stdio},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        thread,
    };

    struct Daemon(Child, String);
    impl Daemon {
        /// A real bus, which refuses any message that is not well made.
        fn start() -> Option<Self> {
            let mut child = Command::new("dbus-daemon")
                .args(["--session", "--nofork", "--print-address"])
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            let mut address = String::new();
            BufReader::new(child.stdout.take()?)
                .read_line(&mut address)
                .ok()?;
            Some(Self(child, address.trim().into()))
        }
    }
    impl Drop for Daemon {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    /// Answers to anything with a boolean, alone or inside a variant.
    fn serve(address: &str, name: &'static str, variant: bool, active: Arc<AtomicBool>) {
        let mut bus = Bus::open(address).unwrap();
        let mut body = Vec::new();
        put_text(&mut body, name);
        align(&mut body, 4);
        body.extend([0; 4]);
        let request = write_message(
            (METHOD_CALL, 0),
            9,
            &[
                (PATH, Field::Path("/org/freedesktop/DBus")),
                (INTERFACE, Field::Text("org.freedesktop.DBus")),
                (MEMBER, Field::Text("RequestName")),
                (DESTINATION, Field::Text("org.freedesktop.DBus")),
            ],
            "su",
            &body,
        );
        bus.stream.write_all(&request).unwrap();
        bus.stream.set_read_timeout(None).unwrap();
        thread::spawn(move || loop {
            let mut start = [0; 16];
            if bus.stream.read_exact(&mut start).is_err() {
                return;
            }
            let number = |at: usize| u32::from_le_bytes(start[at..at + 4].try_into().unwrap());
            let fields = number(12) as usize;
            let mut rest = vec![0; fields.next_multiple_of(8) + number(4) as usize];
            bus.stream.read_exact(&mut rest).unwrap();
            if start[0..2] != [LITTLE_ENDIAN, METHOD_CALL] {
                continue;
            }
            let text = String::from_utf8_lossy(&rest);
            let sender = text.find(":1.").unwrap();
            let sender = text[sender..].split('\0').next().unwrap();
            let value = match active.load(Ordering::SeqCst) {
                // An active session is one that is not locked.
                on if text.contains("Active\0") && variant => !on,
                on => on,
            };
            let mut body = if variant { vec![1, b'b', 0, 0] } else { vec![] };
            body.extend(u32::from(value).to_le_bytes());
            let answer = write_message(
                (METHOD_RETURN, 1),
                77,
                &[
                    (REPLY_SERIAL, Field::Number(number(8))),
                    (DESTINATION, Field::Text(sender)),
                ],
                if variant { "v" } else { "b" },
                &body,
            );
            bus.stream.write_all(&answer).unwrap();
        });
    }

    #[test]
    fn asks_a_real_bus_whether_the_session_is_locked() {
        let (Some(system), Some(session)) = (Daemon::start(), Daemon::start()) else {
            eprintln!("SKIPPED: there is no dbus-daemon");
            return;
        };
        std::env::set_var("DBUS_SYSTEM_BUS_ADDRESS", &system.1);
        std::env::set_var("DBUS_SESSION_BUS_ADDRESS", &session.1);
        let (login, saver) = (Arc::<AtomicBool>::default(), Arc::<AtomicBool>::default());
        let mut state = State::default();
        // Nobody answers yet, and that is not being locked.
        assert!(!state.ask());
        serve(&system.1, "org.freedesktop.login1", true, login.clone());
        serve(&session.1, "org.cinnamon.ScreenSaver", false, saver.clone());
        thread::sleep(Duration::from_millis(100));
        assert!(!state.ask());
        login.store(true, Ordering::SeqCst);
        assert!(state.ask());
        login.store(false, Ordering::SeqCst);
        assert!(!state.ask());
        saver.store(true, Ordering::SeqCst);
        assert!(state.ask());
        assert!(state.system.bus.is_some() && state.session.bus.is_some());
        drop(session);
        assert!(!state.ask());
        assert!(state.session.bus.is_none());
    }

    #[test]
    fn a_strange_answer_is_no_answer() {
        assert_eq!(yes_or_no(&[1, 0, 0, 0]), Some(true));
        assert_eq!(yes_or_no(&[1, b'b', 0, 0, 0, 0, 0, 0]), Some(false));
        assert_eq!(yes_or_no(&[1, b's', 0, 0, 0, 0, 0, 0]), None);
        assert_eq!(yes_or_no(&[]), None);
        assert_eq!(answers_to(&[5, 1, b'u', 0, 9, 0, 0, 0]), Some(9));
        for broken in [
            &[5][..],
            &[5, 1, b'u', 0, 9],
            &[1, 1, b's', 0, 255, 255, 255, 255],
        ] {
            assert_eq!(answers_to(broken), None);
        }
        let endless = [
            LITTLE_ENDIAN,
            2,
            0,
            1,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            255,
            255,
            255,
            255,
        ];
        assert!(read_message(&mut &endless[..]).is_err());
        assert!(Bus::open("tcp:host=localhost").is_err());
    }
}
