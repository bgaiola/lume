//! Whether the person's session is locked. X11 does not know, so this asks the rest of the system over
//! D-Bus. Only a handful of messages are needed, too few to bring in a library.
//!
//! What cannot be known counts as locked: the technician must never act on the screen that asks for the
//! password.
use super::link::Link;
use std::{
    io::{self, ErrorKind, Read, Write},
    os::{
        linux::net::SocketAddrExt,
        unix::net::{SocketAddr, UnixStream},
    },
    sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

const PACE: Duration = Duration::from_millis(300);
/// A desktop that is busy takes its time to answer.
const PATIENCE: Duration = Duration::from_millis(if cfg!(test) { 200 } else { 1_000 });
/// After this, an answer says nothing about now.
const STALE: Duration = Duration::from_millis(1_600);
const UNUSED: Duration = Duration::from_secs(5);

/// Asked from a thread of its own, so nobody waits for a desktop that does not answer.
pub(super) struct SessionLock(Arc<Watch>);
struct Watch {
    owner: u32,
    news: Mutex<News>,
    told: Condvar,
}
#[derive(Default)]
struct News {
    locked: bool,
    asked: Option<Instant>,
    wanted: Option<Instant>,
    /// Number of the thread that asks. Another one takes over when it changes.
    watcher: u32,
    watching: bool,
}

impl SessionLock {
    pub fn new(owner: u32) -> Self {
        Self(Arc::new(Watch {
            owner,
            news: Mutex::default(),
            told: Condvar::new(),
        }))
    }

    pub fn is_locked(&self) -> bool {
        let mut news = self.0.news();
        news.wanted = Some(Instant::now());
        if !news.watching {
            news.watching = true;
            news.asked = None;
            news.watcher += 1;
            let (watch, number) = (self.0.clone(), news.watcher);
            thread::spawn(move || watch.run(number));
        }
        // Only the first time there is nothing to go by.
        let first = |news: &mut News| news.asked.is_none();
        let (news, _) = self
            .0
            .told
            .wait_timeout_while(news, PATIENCE, first)
            .unwrap_or_else(PoisonError::into_inner);
        news.locked || news.asked.is_none_or(|asked| asked.elapsed() > STALE)
    }

    /// The person has just used Lume's window, so whatever was believed before no longer counts.
    pub fn start_over(&self) {
        let mut news = self.0.news();
        news.watching = false;
        news.watcher += 1;
    }
}

impl Watch {
    fn news(&self) -> MutexGuard<'_, News> {
        self.news.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn run(&self, number: u32) {
        let (owner, mut link) = (self.owner, None);
        let screen = move || {
            let open = match link.take() {
                Some(open) => open,
                None => Link::open(owner)?,
            };
            let locked = open.has_locker()?;
            // One that failed is opened again the next time.
            link = Some(open);
            Ok(locked)
        };
        let mut state = State::new(
            &std::env::var("DBUS_SYSTEM_BUS_ADDRESS").unwrap_or(SYSTEM_BUS.into()),
            &session_bus(),
            screen,
        );
        loop {
            let locked = state.ask();
            let mut news = self.news();
            if news.watcher != number {
                return;
            }
            if news.wanted.is_none_or(|wanted| wanted.elapsed() > UNUSED) {
                news.watching = false;
                return;
            }
            news.locked = locked;
            news.asked = Some(Instant::now());
            drop(news);
            self.told.notify_all();
            thread::sleep(PACE);
        }
    }
}

const SYSTEM_BUS: &str = "unix:path=/run/dbus/system_bus_socket";
/// Programs started from a terminal of another user or from a script may not have the variable.
fn session_bus() -> String {
    std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap_or_else(|_| {
        // SAFETY: asks for a number and cannot fail.
        let user = unsafe { libc::getuid() };
        format!("unix:path=/run/user/{user}/bus")
    })
}

/// Something that can lock the session, and the answer that means that it did.
struct Question {
    destination: &'static str,
    path: &'static str,
    interface: &'static str,
    member: &'static str,
    texts: &'static [&'static str],
    locked: bool,
}
const fn login(texts: &'static [&'static str], locked: bool) -> Question {
    Question {
        destination: "org.freedesktop.login1",
        path: "/org/freedesktop/login1/session/auto",
        interface: "org.freedesktop.DBus.Properties",
        member: "Get",
        texts,
        locked,
    }
}
const fn saver(destination: &'static str, path: &'static str, interface: &'static str) -> Question {
    Question {
        destination,
        path,
        interface,
        member: "GetActive",
        texts: &[],
        locked: true,
    }
}

const SYSTEM: &[Question] = &[
    login(&["org.freedesktop.login1.Session", "LockedHint"], true),
    // Another person may be using the computer while this session waits behind.
    login(&["org.freedesktop.login1.Session", "Active"], false),
];
/// Each desktop has its own, with the same question.
const SESSION: &[Question] = &[
    saver(
        "org.gnome.Shell.ScreenShield",
        "/org/gnome/ScreenSaver",
        "org.gnome.ScreenSaver",
    ),
    saver(
        "org.gnome.ScreenSaver",
        "/org/gnome/ScreenSaver",
        "org.gnome.ScreenSaver",
    ),
    saver(
        "org.freedesktop.ScreenSaver",
        "/ScreenSaver",
        "org.freedesktop.ScreenSaver",
    ),
    saver(
        "org.cinnamon.ScreenSaver",
        "/org/cinnamon/ScreenSaver",
        "org.cinnamon.ScreenSaver",
    ),
    saver(
        "org.mate.ScreenSaver",
        "/org/mate/ScreenSaver",
        "org.mate.ScreenSaver",
    ),
    saver(
        "org.xfce.ScreenSaver",
        "/org/xfce/ScreenSaver",
        "org.xfce.ScreenSaver",
    ),
];

/// What is known about one of them.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Known {
    /// It has never been possible to ask.
    Nothing,
    /// From the beginning, the bus has said that there is no such thing here.
    Missing,
    Open,
    /// It said that the session was open, and then it went away.
    Gone,
    Locked,
}
impl Known {
    /// `answer` is nothing when the bus says that nobody can answer.
    fn after(self, answer: Option<bool>) -> Self {
        match (answer, self) {
            (Some(true), _) => Self::Locked,
            (Some(false), _) => Self::Open,
            (None, Self::Nothing | Self::Missing) => Self::Missing,
            (None, Self::Open | Self::Gone) => Self::Gone,
            // Perhaps it failed with the session locked. Only itself can say that it is open.
            (None, Self::Locked) => Self::Locked,
        }
    }
}

struct Line {
    address: String,
    bus: Option<Bus>,
    questions: &'static [Question],
    known: Vec<Known>,
    /// The last time it was not possible to ask.
    silent: bool,
}
impl Line {
    fn new(address: &str, questions: &'static [Question]) -> Self {
        Self {
            address: address.into(),
            bus: None,
            questions,
            known: vec![Known::Nothing; questions.len()],
            silent: false,
        }
    }
    fn ask(&mut self) {
        // A connection that broke is opened again at once. Failing twice is not knowing.
        self.silent = self.try_to_ask().is_err() && self.try_to_ask().is_err();
    }
    fn try_to_ask(&mut self) -> io::Result<()> {
        let mut bus = match self.bus.take().map_or_else(|| Bus::open(&self.address), Ok) {
            Ok(bus) => bus,
            Err(error) => {
                let absent = [ErrorKind::NotFound, ErrorKind::ConnectionRefused];
                let never = [Known::Nothing, Known::Missing];
                // There is no bus, and nobody ever locked through it.
                if absent.contains(&error.kind()) && self.known.iter().all(|k| never.contains(k)) {
                    self.known.fill(Known::Missing);
                    return Ok(());
                }
                return Err(error);
            }
        };
        for (question, known) in self.questions.iter().zip(&mut self.known) {
            let answer = bus.ask(question)?;
            *known = known.after(answer.map(|answer| answer == question.locked));
        }
        self.bus = Some(bus);
        Ok(())
    }
}

struct State {
    system: Line,
    session: Line,
    /// Looks for the programs that cover the screen and tell nobody.
    screen: Box<dyn FnMut() -> Result<bool, String>>,
}
impl State {
    fn new(
        system: &str,
        session: &str,
        screen: impl FnMut() -> Result<bool, String> + 'static,
    ) -> Self {
        Self {
            system: Line::new(system, SYSTEM),
            session: Line::new(session, SESSION),
            screen: Box::new(screen),
        }
    }
    /// Whether the session is locked, as far as it can be known.
    fn ask(&mut self) -> bool {
        self.system.ask();
        self.session.ask();
        // Not being able to look is not knowing either.
        (self.screen)().unwrap_or(true)
            || self.system.silent
            || self.session.silent
            || is_locked(&[&self.system.known[..], &self.session.known].concat())
    }
}
fn is_locked(known: &[Known]) -> bool {
    let any = |what| known.contains(&what);
    any(Known::Locked) || any(Known::Nothing) || (any(Known::Gone) && !any(Known::Open))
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
        let hello = Question {
            destination: "org.freedesktop.DBus",
            path: "/org/freedesktop/DBus",
            interface: "org.freedesktop.DBus",
            member: "Hello",
            texts: &[],
            locked: false,
        };
        bus.ask(&hello)?;
        Ok(bus)
    }

    /// The answer when it is a yes or a no, and nothing when nobody can answer.
    fn ask(&mut self, question: &Question) -> io::Result<Option<bool>> {
        self.serial += 1;
        let mut body = Vec::new();
        let texts = question.texts.iter();
        texts.for_each(|text| put_text(&mut body, text));
        let message = write_message(
            (METHOD_CALL, NO_AUTO_START),
            self.serial,
            &[
                (PATH, Field::Path(question.path)),
                (INTERFACE, Field::Text(question.interface)),
                (MEMBER, Field::Text(question.member)),
                (DESTINATION, Field::Text(question.destination)),
            ],
            &"s".repeat(question.texts.len()),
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
            atomic::{AtomicU8, Ordering},
            Arc,
        },
    };

    /// A real bus, which refuses any message that is not well made.
    struct Daemon {
        child: Child,
        address: String,
    }
    impl Daemon {
        fn start(name: &str) -> Self {
            let file = std::env::temp_dir().join(format!("lume-{}-{name}", std::process::id()));
            let _ = std::fs::remove_file(&file);
            let mut child = Command::new("dbus-daemon")
                .args(["--session", "--nofork", "--print-address"])
                .arg(format!("--address=unix:path={}", file.display()))
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .expect("dbus-daemon is not installed");
            let mut address = String::new();
            BufReader::new(child.stdout.take().unwrap())
                .read_line(&mut address)
                .unwrap();
            Self {
                child,
                address: address.trim().into(),
            }
        }
    }
    impl Drop for Daemon {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    /// With nobody covering the screen.
    fn state(system: &str, session: &str) -> State {
        State::new(system, session, || Ok(false))
    }

    const SILENT: u8 = 2;
    /// A service that answers to anything with what it holds: no, yes or, when it is `SILENT`, nothing.
    fn serve(address: &str, name: &'static str, variant: bool) -> Arc<AtomicU8> {
        let says = Arc::<AtomicU8>::default();
        let answer = says.clone();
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
        while read_message(&mut bus.stream).unwrap().1 != Some(9) {}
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
            let says = answer.load(Ordering::SeqCst);
            if start[0..2] != [LITTLE_ENDIAN, METHOD_CALL] || says == SILENT {
                continue;
            }
            let text = String::from_utf8_lossy(&rest);
            let sender = text.find(":1.").unwrap();
            let sender = text[sender..].split('\0').next().unwrap();
            // An active session is one that is not locked.
            let yes = (says == 1) != (variant && text.contains("Active\0"));
            let mut body = if variant { vec![1, b'b', 0, 0] } else { vec![] };
            body.extend(u32::from(yes).to_le_bytes());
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
        says
    }
    fn say(service: &AtomicU8, what: u8) {
        service.store(what, Ordering::SeqCst);
    }

    #[test]
    fn asks_a_real_bus_whether_the_session_is_locked() {
        let (system, session) = (Daemon::start("a"), Daemon::start("b"));
        let mut state = state(&system.address, &session.address);
        // Each bus has answered that there is nobody who can lock the session.
        assert!(!state.ask());
        let login = serve(&system.address, "org.freedesktop.login1", true);
        let saver = serve(&session.address, "org.cinnamon.ScreenSaver", false);
        assert!(!state.ask());
        for service in [&login, &saver] {
            say(service, 1);
            assert!(state.ask());
            say(service, 0);
            assert!(!state.ask());
        }
    }

    #[test]
    fn a_lock_is_not_forgotten_when_nobody_answers() {
        let (system, session) = (Daemon::start("c"), Daemon::start("d"));
        let mut state = state(&system.address, &session.address);
        let saver = serve(&session.address, "org.cinnamon.ScreenSaver", false);
        assert!(!state.ask());
        say(&saver, 1);
        assert!(state.ask());
        // It stops answering, fails, and the bus with it.
        say(&saver, SILENT);
        assert!(state.ask());
        drop(session);
        assert!(state.ask());
        let session = Daemon::start("d");
        assert!(state.ask());
        // Only whoever locked can say that it is open, and there is no wait to believe it.
        serve(&session.address, "org.cinnamon.ScreenSaver", false);
        assert!(!state.ask());
    }

    #[test]
    fn silence_is_not_an_open_session() {
        // Somebody listens and says nothing.
        let file = std::env::temp_dir().join(format!("lume-{}-mute", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let _mute = std::os::unix::net::UnixListener::bind(&file).unwrap();
        let mute = format!("unix:path={}", file.display());
        assert!(state("", &mute).ask());
        assert!(state(&mute, "").ask());
        // Without a bus nobody could lock through it.
        assert!(!state("", "").ask());
        assert!(!state("unix:path=/nowhere", "").ask());

        // It worked, and from one moment to the next there is no way to know.
        let session = Daemon::start("e");
        let mut state = state("", &session.address);
        let saver = serve(&session.address, "org.mate.ScreenSaver", false);
        assert!(!state.ask());
        say(&saver, SILENT);
        assert!(state.ask());
        say(&saver, 0);
        assert!(!state.ask());
        drop(session);
        assert!(state.ask());
    }

    #[test]
    fn a_screen_that_cannot_be_looked_at_is_locked() {
        let mut answers = [Ok(false), Err("Gone".into()), Ok(false), Ok(true)].into_iter();
        let mut state = State::new("", "", move || answers.next().unwrap());
        let locked: Vec<_> = (0..4).map(|_| state.ask()).collect();
        assert_eq!(locked, [false, true, false, true]);
    }

    #[test]
    fn only_what_is_known_to_be_open_is_open() {
        use Known::*;
        for (known, locked) in [
            (&[Missing, Missing][..], false),
            (&[Missing, Open], false),
            (&[Open, Locked], true),
            (&[Open, Nothing], true),
            // The desktop started again, and there is still somebody who knows.
            (&[Open, Gone], false),
            (&[Missing, Gone], true),
        ] {
            assert_eq!(is_locked(known), locked, "{known:?}");
        }
        assert_eq!(Nothing.after(None), Missing);
        assert_eq!(Open.after(None), Gone);
        assert_eq!(Gone.after(None), Gone);
        assert_eq!(Locked.after(None), Locked);
        assert_eq!(Locked.after(Some(false)), Open);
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
