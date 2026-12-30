//! What is tried, one after another.
use crate::{
    board::{self, NAME, RED},
    common::*,
    system,
};
use lume_engine::{Button, ManualInput, Modifier, Rect};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    ops::Deref,
    panic::catch_unwind,
    process::{exit, id, Child, ChildStdin, Command, Stdio},
    sync::{mpsc::channel, Arc, Mutex, MutexGuard, OnceLock, PoisonError},
    thread,
    time::{Duration, Instant},
};

const BLUE: u32 = 0x1E_78_C8;
const PERMISSION: &str = "33333333-3333-4333-8333-333333333333";
/// The first program of the system: the window of the test is then of somebody else.
const NOBODY: u32 = 1;
const PLACE: Rect = Rect {
    x: 60,
    y: 60,
    width: 600,
    height: 400,
};
/// More than any of these can last.
const LIMIT: Duration = Duration::from_secs(90);

pub fn main() {
    let main = MainThreadMarker::new().unwrap();
    if let Ok(about) = env::var(NAME) {
        board::run(main, &about);
    }
    let arguments: Vec<String> = env::args().skip(1).collect();
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    thread::spawn(move || exit(i32::from(!try_all(&arguments))));
    app.run();
}

macro_rules! cases {
    ($($name:ident),* $(,)?) => { vec![$((stringify!($name), $name as fn())),*] };
}

/// The same arguments as any other test: names, and `--ignored` for the ones that only measure.
fn try_all(arguments: &[String]) -> bool {
    let mut cases = if arguments.iter().any(|argument| argument == "--ignored") {
        cases![measure]
    } else {
        cases![
            a_real_window_is_seen_and_controlled,
            keys_go_to_the_program_in_front,
            text_arrives_as_it_is,
            signs_are_where_this_keyboard_has_them,
            what_was_copied_goes_both_ways,
            a_shared_window_is_only_seen_and_touched_in_front,
            what_nobody_sees_receives_no_keys,
            what_no_monitor_shows_of_a_window_is_not_touched,
            a_second_monitor_is_seen_and_touched_in_its_place,
            who_is_busy_receives_nothing,
            browsers_are_controlled_too,
            a_window_that_is_only_for_the_person_can_be_seen,
            dialogs_and_menus_answer_too,
            the_dock_and_the_desktop_answer_too,
            stopping_lets_go_at_once,
            the_windows_of_lume_are_out_of_reach,
            what_follows_a_change_of_window_never_reaches_lume,
            what_is_only_for_the_person_is_not_touched,
            what_was_on_its_way_does_not_reach_lume,
        ]
    };
    let names: Vec<_> = arguments
        .iter()
        .filter(|name| !name.starts_with('-'))
        .collect();
    cases.retain(|(name, _)| names.is_empty() || names.iter().any(|wanted| name.contains(*wanted)));
    let viewer = Viewer::new(NOBODY);
    println!("{:?}", viewer.engine.share_displays());
    if let Err(why) = viewer.engine.share_windows() {
        println!("SKIPPED: this Mac does not let these tests see it ({why})");
        return env::var_os("LUME_REQUIRE_DISPLAY").is_none();
    }
    system::describe();

    let mut failed = Vec::new();
    for (name, case) in &cases {
        let (tell, told) = channel();
        let case = *case;
        let began = Instant::now();
        thread::spawn(move || tell.send(catch_unwind(case).is_ok()));
        let well = told.recv_timeout(LIMIT);
        println!(
            "test {name} ... {} ({:.1} s)",
            if well == Ok(true) { "ok" } else { "FAILED" },
            began.elapsed().as_secs_f64()
        );
        if well != Ok(true) {
            failed.push(*name);
            system::photograph(name);
            system::describe();
        }
        if well.is_err() {
            println!("It did not end.");
            break;
        }
    }
    println!(
        "test result: {} passed, {} failed {failed:?}",
        cases.len() - failed.len(),
        failed.len()
    );
    let _ = fs::remove_dir_all(folder());
    failed.is_empty()
}

fn folder() -> std::path::PathBuf {
    env::temp_dir().join(format!("lume-tests-{}", id()))
}
fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Another program with a window of its own.
struct Board {
    child: Child,
    orders: Mutex<ChildStdin>,
    heard: Arc<Mutex<Vec<String>>>,
    inside: Rect,
}
impl Board {
    fn open(name: &str, place: Rect) -> Self {
        Self::open_as(&format!("es.lume.test.{name}"), name, place)
    }
    fn open_as(identifier: &str, name: &str, place: Rect) -> Self {
        // For the system it is only an application if it comes in a bundle with an identifier.
        let bundle = folder().join(format!("{name}.app/Contents"));
        let program = bundle.join("MacOS/tablero");
        if !program.exists() {
            fs::create_dir_all(bundle.join("MacOS")).unwrap();
            fs::copy(env::current_exe().unwrap(), &program).unwrap();
            let about = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>{identifier}</string>
<key>CFBundleName</key><string>{name}</string>
<key>CFBundleExecutable</key><string>tablero</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>"#
            );
            fs::write(bundle.join("Info.plist"), about).unwrap();
        }
        let Rect {
            x,
            y,
            width,
            height,
        } = place;
        let mut child = Command::new(program)
            .env(NAME, format!("{name};{x};{y};{width};{height}"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let heard = Arc::<Mutex<Vec<String>>>::default();
        let (lines, notes) = (BufReader::new(child.stdout.take().unwrap()), heard.clone());
        thread::spawn(move || {
            for line in lines.lines().map_while(Result::ok) {
                lock(&notes).push(line);
            }
        });
        let mut board = Self {
            orders: Mutex::new(child.stdin.take().unwrap()),
            child,
            heard,
            inside: Rect::default(),
        };
        let ready = board.wait_for("ready ");
        let ready: Vec<i32> = ready.split(' ').map(|part| part.parse().unwrap()).collect();
        board.inside = Rect {
            x: ready[0],
            y: ready[1],
            width: ready[2] as u32,
            height: ready[3] as u32,
        };
        board.front();
        board
    }
    fn pid(&self) -> i32 {
        self.child.id() as i32
    }
    fn tell(&self, order: &str) {
        writeln!(lock(&self.orders), "{order}").unwrap();
    }
    /// The rest of the line that begins like that.
    fn wait_for(&self, beginning: &str) -> String {
        let limit = Instant::now() + Duration::from_secs(10);
        loop {
            let mut heard = lock(&self.heard);
            if let Some(at) = heard.iter().position(|line| line.starts_with(beginning)) {
                return heard.remove(at)[beginning.len()..].to_string();
            }
            assert!(
                Instant::now() < limit,
                "Never said: {beginning}, but {heard:?}"
            );
            drop(heard);
            thread::sleep(Duration::from_millis(10));
        }
    }
    fn front(&self) {
        until("the program in front", || {
            let ready = system::front() == self.pid();
            if !ready {
                self.tell("front");
                system::bring(self.pid());
                thread::sleep(Duration::from_millis(100));
            }
            ready
        });
        // The window takes a little longer than its program.
        thread::sleep(Duration::from_millis(150));
    }
    /// A point of the inside of the window, on the screen.
    fn place(&self, x: i32, y: i32) -> (i32, i32) {
        (self.inside.x + x, self.inside.y + y)
    }

    fn heard(&self) -> Vec<String> {
        let mut heard = lock(&self.heard).clone();
        // As many movements as the system wants.
        heard.dedup_by(|one, other| one == other && one.ends_with("drag"));
        heard
    }
    /// Waits until it has received this, and nothing else, since the last time.
    #[track_caller]
    fn hears(&self, expected: &[&str]) {
        let limit = Instant::now() + Duration::from_secs(5);
        while self.heard() != expected && Instant::now() < limit {
            thread::sleep(Duration::from_millis(10));
        }
        thread::sleep(Duration::from_millis(50));
        let heard = self.heard();
        lock(&self.heard).clear();
        assert_eq!(heard, expected);
    }
    /// The system can join two turns of the wheel that come together.
    #[track_caller]
    fn rolls(&self, expected: (f64, f64)) {
        let turned = || {
            let heard = self.heard();
            let turns = heard.iter().filter_map(|line| {
                let (x, y) = line.strip_prefix("wheel ")?.split_once(' ')?;
                Some((x.parse::<f64>().ok()?, y.parse::<f64>().ok()?))
            });
            turns.fold((0.0, 0.0), |sum, turn| (sum.0 + turn.0, sum.1 + turn.1))
        };
        until("the turn of the wheel", || turned() == expected);
        lock(&self.heard).clear();
    }
    #[track_caller]
    fn hears_nothing(&self) {
        thread::sleep(Duration::from_millis(300));
        self.hears(&[]);
    }
    #[track_caller]
    fn has_written(&self, expected: &str) {
        let expected = format!("{expected:?}");
        let limit = Instant::now() + Duration::from_secs(5);
        loop {
            self.tell("read");
            let written = self.wait_for("written ");
            if written == expected || Instant::now() > limit {
                assert_eq!(written, expected);
                return;
            }
            thread::sleep(Duration::from_millis(30));
        }
    }
}
impl Drop for Board {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The window of this program, which is Lume when the engine is told so.
struct Own;
static OWN: Mutex<Vec<String>> = Mutex::new(Vec::new());
impl Own {
    fn show(place: Rect) -> Self {
        static OPEN: OnceLock<()> = OnceLock::new();
        OPEN.get_or_init(|| {
            system::on_main(move |main| {
                board::open(main, "Lume", place, |what| lock(&OWN).push(what.into()));
            });
        });
        let Rect {
            x,
            y,
            width,
            height,
        } = place;
        let own = Self;
        own.order(&format!("move {x} {y} {width} {height}"));
        own.front();
        own
    }
    fn order(&self, order: &str) {
        let order = order.to_string();
        system::on_main(move |main| board::order(main, &order));
    }
    fn front(&self) {
        let own = id() as i32;
        until("Lume in front", || {
            let ready = system::front() == own;
            if !ready {
                self.order("front");
                system::bring(own);
                thread::sleep(Duration::from_millis(100));
            }
            ready
        });
        thread::sleep(Duration::from_millis(150));
    }
    /// Nothing of what the technician did.
    #[track_caller]
    fn received_nothing(&self) {
        thread::sleep(Duration::from_millis(300));
        let received = std::mem::take(&mut *lock(&OWN));
        assert_eq!(received, [""; 0]);
        assert_eq!(system::on_main(|_| board::written()), "");
    }
}
impl Drop for Own {
    fn drop(&mut self) {
        self.order("hide");
        lock(&OWN).clear();
    }
}

struct Mac {
    viewer: Viewer,
    board: Board,
    screen: Rect,
}
impl Deref for Mac {
    type Target = Viewer;
    fn deref(&self) -> &Viewer {
        &self.viewer
    }
}
impl Mac {
    /// `owner`: whose windows are the ones of Lume.
    fn start(owner: u32) -> Self {
        let viewer = Viewer::new(owner);
        let main = viewer.engine.share_displays().unwrap().remove(0);
        assert!(main.primary);
        Self {
            viewer,
            board: Board::open("Tablero", PLACE),
            screen: Rect {
                x: 0,
                y: 0,
                width: main.width,
                height: main.height,
            },
        }
    }
    /// Waits until the system has it in its list, which can take a moment.
    fn share_window(&self, title: &str) {
        let mut found = None;
        until("the window in the list", || {
            let windows = self.engine.share_windows().unwrap();
            found = windows.into_iter().find(|window| window.title == title);
            found.is_some()
        });
        let found = found.unwrap();
        if title == "Tablero" {
            assert_eq!(found.app, title);
        }
        self.engine.begin_share(true, SESSION, found.id).unwrap();
    }
    /// Whether the picture has that colour at a point of the screen.
    fn shows(&self, area: Rect, place: (i32, i32), colour: u32) -> bool {
        let picture = self.picture(0);
        let (width, height) = picture.size();
        let along = |value: i32, start: i32, length: u32, seen: u32| {
            (f64::from(value - start) / f64::from(length) * f64::from(seen)) as u32
        };
        let x = along(place.0, area.x, area.width, width);
        let y = along(place.1, area.y, area.height, height);
        picture.has((x, y), colour)
    }
}

fn press(area: Rect, place: (i32, i32), button: Button) -> [ManualInput; 2] {
    let (x, y) = within(area, place);
    let modifiers = Vec::new();
    [
        ManualInput::Down {
            x,
            y,
            button,
            modifiers,
        },
        ManualInput::Up { x, y, button },
    ]
}
impl Technician {
    /// A click the way the panel sends it.
    fn clicks(&self, area: Rect, place: (i32, i32)) {
        press(area, place, Button::Left)
            .into_iter()
            .for_each(|step| self.does(step));
    }
}

fn a_real_window_is_seen_and_controlled() {
    let mac = Mac::start(NOBODY);
    let (board, screen) = (&mac.board, mac.screen);
    mac.share_monitor("Monitor 1");
    let place = board.place(100, 100);
    until("the board", || mac.shows(screen, place, RED));
    board.tell("paint 1E78C8");
    until("another colour", || mac.shows(screen, place, BLUE));

    let technician = mac.control();
    technician.does(go(screen, place));
    until("the pointer there", || system::pointer() == place);
    let expected = within(screen, place);
    until("the pointer in the picture", || {
        let (x, y) = mac.frame(0).pointer;
        (f64::from(x) - expected.0).abs() < 0.002 && (f64::from(y) - expected.1).abs() < 0.002
    });

    technician.does(click(screen, place));
    board.hears(&["down", "up"]);
    let other = board.place(200, 200);
    technician.does(click(screen, other));
    technician.does(click(screen, other));
    board.hears(&["down", "up", "down 2", "up"]);
    technician.clicks(screen, place);
    board.hears(&["down", "up"]);

    // Far from the last click, or it would be a double one.
    technician.does(down(screen, board.place(100, 200), &[Modifier::Shift]));
    for step in 1..6 {
        technician.does(go(screen, board.place(100 + step * 20, 200)));
    }
    technician.does(up(screen, board.place(210, 200)));
    board.hears(&[
        "holds Shift",
        "Shift+down",
        "Shift+drag",
        "Shift+up",
        "holds ",
    ]);

    technician.does(wheel(screen, place, 0, 2));
    board.rolls((0.0, -6.0));
    technician.does(wheel(screen, place, -1, 0));
    board.rolls((3.0, 0.0));
}

fn keys_go_to_the_program_in_front() {
    let mac = Mac::start(NOBODY);
    let board = &mac.board;
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let before = system::use_layout("com.apple.keylayout.US");
    println!("The layout was {before}");
    technician.presses("k", &[Modifier::Meta]);
    board.hears(&["Meta+40 k"]);
    technician.presses("k", &[Modifier::Meta, Modifier::Shift]);
    board.hears(&["Shift+Meta+40 K"]);
    technician.presses("k", &[Modifier::Control]);
    board.hears(&["Control+40 k"]);
    for (name, code) in [
        ("F5", "96"),
        ("Delete", "117"),
        ("ArrowLeft", "123"),
        ("Enter", "36"),
    ] {
        technician.presses(name, &[]);
        board.hears(&[code]);
    }
    technician.types("sí");
    board.hears(&["1 s", "0 í"]);
    // What the menus of the program answer to.
    technician.presses("j", &[Modifier::Meta]);
    board.hears(&["chosen Abrir"]);
    assert_eq!(system::modifiers(), 0);
}

fn text_arrives_as_it_is() {
    let mac = Mac::start(NOBODY);
    let board = &mac.board;
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    board.tell("write");
    let text = "Señor: ¿añadimos 3 €? «Sí», ÁÜÇ ß 日本 😀\n\tfin (1/2) [a] {b} \\ @ #";
    let began = Instant::now();
    technician.types(text);
    println!("Letters of several alphabets in {:?}", began.elapsed());
    board.has_written(text);
    board.tell("clear");
    let long = "Una línea con ñ y acentos áéíóú. ".repeat(50);
    let began = Instant::now();
    technician.types(&long);
    println!("{} letters in {:?}", long.chars().count(), began.elapsed());
    board.has_written(&long);
}

fn signs_are_where_this_keyboard_has_them() {
    struct Layout(String);
    impl Drop for Layout {
        fn drop(&mut self) {
            system::use_layout(&self.0);
        }
    }
    let mac = Mac::start(NOBODY);
    let board = &mac.board;
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let _before = Layout(system::use_layout("com.apple.keylayout.Spanish-ISO"));
    thread::sleep(Duration::from_millis(500));
    for (sign, heard) in [
        ("-", "Meta+44 -"),
        ("+", "Meta+30 +"),
        ("ñ", "Meta+41 ñ"),
        ("=", "Shift+Meta+29 ="),
        (";", "Shift+Meta+43 ;"),
    ] {
        technician.presses(sign, &[Modifier::Meta]);
        board.hears(&[heard]);
    }
    // The system looks for the Help menu with this one, as with a real keyboard.
    technician.presses("/", &[Modifier::Meta]);
    thread::sleep(Duration::from_millis(300));
    println!(
        "Meta and / gives {:?}",
        std::mem::take(&mut *lock(&board.heard))
    );
    technician.types("ñ-@");
    board.hears(&["41 ñ", "44 -", "0 @"]);
    system::use_layout("com.apple.keylayout.Russian");
    thread::sleep(Duration::from_millis(500));
    // Each program looks for the letter of its own menus in that key.
    technician.presses("k", &[Modifier::Meta]);
    technician.types("щ");
    technician.presses("j", &[Modifier::Meta]);
    board.hears(&["Meta+40 л", "31 щ", "chosen Abrir"]);
}

fn what_was_copied_goes_both_ways() {
    let mac = Mac::start(NOBODY);
    let board = &mac.board;
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let engine = &mac.engine;
    engine.grant_clipboard(true, SESSION, PERMISSION).unwrap();
    board.tell("write");
    let text = "Copiado aquí: 3 €\nY pegado allí";
    engine
        .clipboard_write(SESSION, PERMISSION, text.into())
        .unwrap();
    technician.presses("v", &[Modifier::Meta]);
    board.has_written(text);
    technician.types(".");
    technician.presses("a", &[Modifier::Meta]);
    technician.presses("c", &[Modifier::Meta]);
    until("the text", || {
        engine.clipboard_read(SESSION, PERMISSION) == Ok(format!("{text}."))
    });

    let read = || engine.clipboard_read(SESSION, PERMISSION);
    let line = "Línea de un registro: 5 €, «ñandú»\n";
    let longest: String = line.repeat(2_000).chars().take(64_000).collect();
    let refused = Err("Text too long".to_owned());
    let write = |text: &str| engine.clipboard_write(SESSION, PERMISSION, text.into());
    write(&longest).unwrap();
    assert!(read().as_ref() == Ok(&longest));
    assert_eq!(
        write(&format!("{longest}a")),
        refused.clone().map(drop::<String>)
    );
    system::copy(&longest);
    // As often as the page asks after a copy.
    let began = Instant::now();
    for _ in 0..15 {
        assert!(read().as_ref() == Ok(&longest));
    }
    println!("Read 15 times in {:?}", began.elapsed());
    system::copy(&format!("{longest}a"));
    assert_eq!(read(), refused);
}

fn a_shared_window_is_only_seen_and_touched_in_front() {
    let mac = Mac::start(NOBODY);
    let board = &mac.board;
    mac.share_window("Tablero");
    let technician = mac.control();
    let area = mac.engine.shared_area().unwrap();
    assert_eq!(area, PLACE);
    let place = board.place(100, 100);
    assert!(mac.shows(area, place, RED));
    technician.clicks(area, place);
    technician.presses("k", &[Modifier::Meta]);
    board.hears(&["down", "up", "Meta+40 k"]);
    // They belong to the system.
    technician.presses("Tab", &[Modifier::Meta]);
    technician.presses(" ", &[Modifier::Meta]);
    technician.presses("ArrowUp", &[Modifier::Control]);
    board.hears_nothing();
    assert_eq!(system::front(), board.pid());

    let beside = Rect {
        x: 500,
        y: 100,
        width: 400,
        height: 300,
    };
    let other = Board::open("Otra", beside);
    until("a pause", || mac.frame(0).kind == 0);
    technician.clicks(area, place);
    technician.presses("k", &[Modifier::Meta]);
    board.hears_nothing();
    other.hears_nothing();
    board.front();
    until("the picture again", || mac.frame(0).kind == 1);
    assert!(
        mac.shows(area, board.place(500, 250), RED),
        "What covered it is seen"
    );

    board.tell("minimise");
    until("a pause", || mac.frame(0).kind == 0);
    thread::sleep(Duration::from_secs(4));
    assert_eq!(mac.frame(0).kind, 0);
    board.tell("restore");
    board.front();
    until("the picture again", || mac.frame(0).kind == 1);

    board.tell("whole");
    until("the whole screen", || {
        mac.engine
            .shared_area()
            .is_some_and(|area| area.width == mac.screen.width)
    });
    thread::sleep(Duration::from_secs(1));
    let technician = mac.technician();
    lock(&board.heard).clear();
    let area = mac.engine.shared_area().unwrap();
    technician.clicks(area, (150, 300));
    board.hears(&["down", "up"]);
    board.tell("whole");
    thread::sleep(Duration::from_secs(2));

    // Its program keeps it, and for the system it is only hidden.
    board.tell("close");
    until("a pause", || mac.frame(0).kind == 0);
    other.front();
    mac.share_window("Otra");
    until("the other one", || mac.frame(0).kind == 1);
    drop(other);
    until("the end", || {
        let answer = mac.engine.share_frame(SESSION, 0);
        answer.is_err_and(|why| why.starts_with("Session ended"))
    });
}

/// A window that has the keyboard can be out of sight, and then neither the technician nor the person in
/// front would know where the letters go.
fn what_nobody_sees_receives_no_keys() {
    let mac = Mac::start(NOBODY);
    let board = &mac.board;
    let writes = |technician: &Technician, when: &str, heard: bool| {
        thread::sleep(Duration::from_millis(300));
        lock(&board.heard).clear();
        technician.types("a");
        technician.presses("k", &[Modifier::Meta]);
        let expected: &[&str] = if heard { &["0 a", "Meta+40 k"] } else { &[] };
        println!("{when}");
        if heard {
            board.hears(expected);
        } else {
            board.hears_nothing();
        }
    };

    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    board.tell("aside 0 700 300");
    writes(&technician, "another window", true);
    board.tell("aside 0 -3000 300");
    writes(&technician, "out of the screen", false);
    board.tell("hide");
    writes(&technician, "and nothing else left", false);
    // At another height, like a panel with tools, only the program knows that it has the keyboard.
    board.tell("front");
    board.tell("aside 3 -3000 300");
    writes(&technician, "a panel out of the screen", false);
    board.tell("aside 3 700 300");
    writes(&technician, "a panel in sight", true);
    board.tell("alone");
    board.tell("front");
    writes(&technician, "the first one again", true);

    mac.share_window("Tablero");
    let technician = mac.control();
    writes(&technician, "the shared window", true);
    board.tell("aside 0 -3000 300");
    until("a pause", || mac.frame(0).kind == 0);
    writes(&technician, "another one out of the screen", false);
    board.tell("aside 3 700 300");
    until("the picture again", || mac.frame(0).kind == 1);
    let technician = mac.technician();
    writes(&technician, "a panel that was not shared", false);
    board.tell("front");
    writes(&technician, "the shared window, beside the panel", true);
    board.tell("alone");
    board.tell(&format!("move -3000 60 {} {}", PLACE.width, PLACE.height));
    until("a pause", || mac.frame(0).kind == 0);
    writes(&technician, "the shared window out of the screen", false);
}

/// Only the program knows which of its windows has the keyboard, and while it is busy it does not say.
fn who_is_busy_receives_nothing() {
    let mac = Mac::start(NOBODY);
    let (board, screen) = (&mac.board, mac.screen);
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    // A panel that nobody sees has it.
    board.tell("aside 3 -3000 300");
    thread::sleep(Duration::from_millis(300));
    lock(&board.heard).clear();
    let began = Instant::now();
    board.tell("busy 6000");
    thread::sleep(Duration::from_millis(200));
    technician.types("a");
    technician.presses("k", &[Modifier::Meta]);
    for _ in 0..10 {
        technician.clicks(screen, board.place(100, 100));
    }
    let took = began.elapsed();
    println!("Not answering took {took:?}");
    // The first question waits for an answer, and the other ones hardly do.
    assert!(took < Duration::from_secs(5));
    thread::sleep(Duration::from_secs(7).saturating_sub(took));
    board.hears_nothing();

    board.tell("alone");
    board.tell("front");
    thread::sleep(Duration::from_millis(300));
    lock(&board.heard).clear();
    technician.types("a");
    technician.clicks(screen, board.place(100, 100));
    board.hears(&["0 a", "down", "up"]);
    // The ones that only need a moment get everything.
    board.tell("busy 1000");
    thread::sleep(Duration::from_millis(100));
    technician.types("b");
    technician.presses("k", &[Modifier::Meta]);
    board.hears(&["11 b", "Meta+40 k"]);
}

fn browsers_are_controlled_too() {
    let viewer = Viewer::new(NOBODY);
    let bring = |program| system::bring(program as i32);
    browser::try_all(
        &viewer,
        bring,
        |browser, technician, area, [text, secret]| {
            // What is written there is only for the person, who is also the one that leaves it.
            let written = browser.title(&viewer);
            technician.clicks(area, secret);
            until("the password", system::is_private);
            technician.types("secreto");
            technician.clicks(area, text);
            thread::sleep(Duration::from_millis(500));
            assert_eq!(browser.title(&viewer), written);
            assert!(system::is_private());
            system::click(text);
            until("the end of the password", || !system::is_private());
        },
    );
}

/// The system leaves the pointer at the edge when it is sent out of the monitors, and there it could be
/// over any other window.
fn what_no_monitor_shows_of_a_window_is_not_touched() {
    let mac = Mac::start(NOBODY);
    let (board, edge) = (&mac.board, mac.screen.width as i32);
    let place = Rect {
        x: edge - 200,
        ..PLACE
    };
    board.tell(&format!(
        "move {} {} {} {}",
        place.x, place.y, place.width, place.height
    ));
    mac.share_window("Tablero");
    let technician = mac.control();
    let area = mac.engine.shared_area().unwrap();
    assert_eq!(area, place);
    let (seen, hidden) = ((edge - 100, 200), (edge + 60, 200));
    technician.clicks(area, seen);
    board.hears(&["down", "up"]);
    let before = system::pointer();
    technician.clicks(area, hidden);
    technician.does(go(area, hidden));
    board.hears_nothing();
    assert_eq!(system::pointer(), before);
}

/// Another monitor, with four pixels for each point like those of the Macs, until it is dropped.
struct Second {
    cable: Child,
    place: Rect,
}
impl Second {
    /// Nothing when these tests were not told who plugs it. See apps/desktop/test/monitor.m.
    fn plug() -> Option<Self> {
        let mut cable = Command::new(env::var_os("LUME_TEST_MONITOR")?)
            .args(["960", "600", "2"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut said = String::new();
        let mut lines = BufReader::new(cable.stdout.take().unwrap());
        lines.read_line(&mut said).unwrap();
        let place = said.trim().strip_prefix("ready ").expect(&said).split(' ');
        let place: Vec<i32> = place.map(|part| part.parse().unwrap()).collect();
        let place = Rect {
            x: place[0],
            y: place[1],
            width: place[2] as u32,
            height: place[3] as u32,
        };
        Some(Self { cable, place })
    }
}
impl Drop for Second {
    fn drop(&mut self) {
        drop(self.cable.stdin.take());
        let _ = self.cable.wait();
    }
}

fn a_second_monitor_is_seen_and_touched_in_its_place() {
    let Some(second) = Second::plug() else {
        println!("SKIPPED: there is nobody here to plug another monitor");
        return;
    };
    let area = second.place;
    let mac = Mac::start(NOBODY);
    let (engine, board, screen) = (&mac.engine, &mac.board, mac.screen);
    let monitors = engine.share_displays().unwrap();
    println!("{monitors:?}, the second one in {area:?}");
    let other = monitors.iter().find(|monitor| !monitor.primary).unwrap();
    let dense = |(width, height): (u32, u32)| (width * 2, height * 2);

    mac.share_monitor("Monitor 2");
    assert_eq!(engine.shared_area(), Some(area));
    assert_eq!(mac.picture(0).size(), dense(area.size()));
    let technician = mac.control();
    let last = |start: i32, length: u32| start + length as i32 - 1;
    for corner in [
        (area.x, area.y),
        (last(area.x, area.width), last(area.y, area.height)),
    ] {
        technician.does(go(area, corner));
        until("the pointer in the corner", || system::pointer() == corner);
    }

    // The same program in one and in the other.
    let put = |(x, y): (i32, i32)| {
        let Rect { width, height, .. } = PLACE;
        board.tell(&format!("move {x} {y} {width} {height}"));
        let (across, down) = (board.inside.x - PLACE.x + x, board.inside.y - PLACE.y + y);
        [(20, 20), (280, 340)].map(|(x, y)| (across + x, down + y))
    };
    let there = (area.x + 100, area.y + 90);
    let is_used = |area: Rect, technician: &Technician, places: [(i32, i32); 2]| {
        until("the board", || {
            places.iter().all(|place| mac.shows(area, *place, RED))
        });
        for place in places {
            technician.clicks(area, place);
            board.hears(&["down", "up"]);
            assert_eq!(system::pointer(), place);
        }
    };
    let places = put(there);
    is_used(area, &mac.technician(), places);
    engine
        .switch_display(true, SESSION, monitors[0].id)
        .unwrap();
    let places = put((PLACE.x, PLACE.y));
    is_used(screen, &mac.technician(), places);
    engine.switch_display(true, SESSION, other.id).unwrap();

    // Alone, in each of them.
    for (corner, dense) in [(there, 2), ((PLACE.x, PLACE.y), 1)] {
        let places = put(corner);
        mac.share_window("Tablero");
        let technician = mac.control();
        let area = engine.shared_area().unwrap();
        assert_eq!((area.x, area.y), corner);
        let expected = (area.width * dense, area.height * dense);
        until("its size", || mac.picture(0).size() == expected);
        is_used(area, &technician, places);
    }

    // The cable comes out.
    mac.share_monitor("Monitor 2");
    mac.control();
    drop(second);
    until("the end", || {
        let answer = engine.share_frame(SESSION, 0);
        answer.is_err_and(|why| why == "Session ended: Monitor disconnected")
    });
    assert_eq!(engine.share_displays().unwrap().len(), 1);
}

/// The permissions, the passwords and whatever is another Lume: they can be shown, but not used.
fn a_window_that_is_only_for_the_person_can_be_seen() {
    let mac = Mac::start(NOBODY);
    let share = |title: &str| {
        mac.share_window(title);
        (mac.control(), mac.engine.shared_area().unwrap())
    };

    let place = Rect {
        x: 300,
        y: 200,
        width: 500,
        height: 300,
    };
    let board = Board::open_as("app.lume.desktop.test", "Permisos", place);
    let (technician, area) = share("Permisos");
    let inside = board.place(100, 100);
    assert!(mac.shows(area, inside, RED));
    let before = system::pointer();
    technician.clicks(area, inside);
    technician.does(click(area, inside));
    technician.does(wheel(area, inside, 0, 1));
    technician.presses("Enter", &[]);
    technician.presses("k", &[Modifier::Meta]);
    technician.types("hola");
    board.hears_nothing();
    assert_eq!(system::pointer(), before);
    mac.engine.end_share(SESSION);
    drop(board);

    // Its window has no title.
    let settings = open_settings();
    let (technician, area) = share("System Settings");
    let before = (system::focused(settings.0), system::pointer());
    let middle = (
        area.x + area.width as i32 / 2,
        area.y + area.height as i32 / 2,
    );
    technician.clicks(area, middle);
    technician.types("a");
    technician.presses("Enter", &[]);
    thread::sleep(Duration::from_millis(500));
    println!("What has the keyboard there: {:?}", before.0);
    assert_eq!((system::focused(settings.0), system::pointer()), before);
}

/// The settings of the system, which are closed when this is dropped.
struct Settings(i32);
fn open_settings() -> Settings {
    let opened = Command::new("/usr/bin/open")
        .args(["-b", "com.apple.systempreferences"])
        .status();
    assert!(opened.unwrap().success());
    let mut program = 0;
    until("the settings", || {
        program = system::program_called("System Settings").unwrap_or_default();
        program != 0 && system::front() == program && system::focused(program).is_some()
    });
    thread::sleep(Duration::from_secs(2));
    Settings(program)
}
impl Drop for Settings {
    fn drop(&mut self) {
        let _ = Command::new("/bin/kill").arg(self.0.to_string()).status();
        thread::sleep(Duration::from_millis(500));
    }
}

/// Where something of a program is, once it is there.
fn find(program: i32, role: &str, title: &str) -> (i32, i32) {
    let mut found = None;
    until(title, || {
        found = system::find(program, role, title);
        found.is_some()
    });
    // It may be moving still.
    thread::sleep(Duration::from_millis(400));
    system::find(program, role, title).or(found).unwrap()
}

fn dialogs_and_menus_answer_too() {
    let mac = Mac::start(NOBODY);
    let (board, screen) = (&mac.board, mac.screen);
    mac.share_monitor("Monitor 1");
    let technician = mac.control();

    technician.clicks(screen, find(board.pid(), "AXMenuBarItem", "Pedido"));
    let item = find(board.pid(), "AXMenuItem", "Guardar");
    technician.clicks(screen, item);
    board.hears(&["chosen Guardar"]);

    let place = board.place(60, 60);
    press(screen, place, Button::Right)
        .into_iter()
        .for_each(|step| technician.does(step));
    board.hears(&["menu"]);
    thread::sleep(Duration::from_millis(400));
    // The second one, which is below.
    technician.clicks(screen, (place.0 + 30, place.1 + 38));
    board.hears(&["chosen Borrar"]);

    board.tell("ask");
    let button = find(board.pid(), "AXButton", "Cancelar");
    technician.clicks(screen, button);
    board.hears(&["answered 1001"]);

    board.tell("choose");
    thread::sleep(Duration::from_secs(2));
    let button = ["Cancel", "Cancelar"]
        .iter()
        .find_map(|name| system::find(board.pid(), "AXButton", name));
    println!("The button to cancel is at {button:?}");
    match button {
        Some(button) => technician.clicks(screen, button),
        None => technician.presses("Escape", &[]),
    }
    board.hears(&["answered 0"]);
}

fn the_dock_and_the_desktop_answer_too() {
    let mac = Mac::start(NOBODY);
    let (board, screen) = (&mac.board, mac.screen);
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let dock = system::program_called("Dock").expect("the Dock");
    let finder = system::program_called("Finder").expect("the Finder");
    technician.clicks(screen, find(dock, "AXDockItem", "Finder"));
    until("the Finder in front", || system::front() == finder);
    board.front();
    // A corner without windows.
    technician.clicks(screen, (screen.width as i32 - 40, screen.height as i32 / 2));
    thread::sleep(Duration::from_secs(1));
    println!("In front {}, and the Finder is {finder}", system::front());
}

fn stopping_lets_go_at_once() {
    let mac = Mac::start(NOBODY);
    let (board, screen) = (&mac.board, mac.screen);
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let place = board.place(100, 100);
    technician.does(down(screen, place, &[Modifier::Shift, Modifier::Alt]));
    board.hears(&["holds Shift", "holds Alt+Shift", "Alt+Shift+down"]);
    assert!(system::button_is_down());
    board.tell("busy 2000");
    thread::sleep(Duration::from_millis(200));
    let began = Instant::now();
    mac.engine.revoke_control(SESSION);
    assert!(
        began.elapsed() < Duration::from_millis(100),
        "{:?}",
        began.elapsed()
    );
    until("everything up", || {
        !system::button_is_down() && system::modifiers() == 0
    });
    assert!(
        began.elapsed() < Duration::from_millis(500),
        "{:?}",
        began.elapsed()
    );
    board.hears(&["Alt+Shift+up", "holds Alt", "holds "]);
    let refused = technician.act(&go(screen, place));
    assert_eq!(refused, Err("Permission ended".into()));

    let technician = mac.control();
    technician.does(down(screen, place, &[]));
    board.hears(&["down"]);
    mac.engine.end_share(SESSION);
    board.hears(&["up"]);
    assert!(technician.act(&go(screen, place)).is_err());
}

fn the_windows_of_lume_are_out_of_reach() {
    let mac = Mac::start(id());
    let (board, screen) = (&mac.board, mac.screen);
    let place = Rect {
        x: 200,
        y: 200,
        width: 700,
        height: 300,
    };
    let own = Own::show(place);
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let covered = board.place(170, 200);
    assert!(place.x < covered.0 && place.y < covered.1);
    // The technician sees what is behind it.
    until("the board through Lume", || mac.shows(screen, covered, RED));

    let free = board.place(60, 60);
    technician.does(go(screen, free));
    until("the pointer there", || system::pointer() == free);
    for inside in [
        covered,
        (place.x + 350, place.y + 10),
        (place.x + 500, place.y + 100),
    ] {
        technician.does(go(screen, inside));
        technician.does(click(screen, inside));
        technician.clicks(screen, inside);
        technician.does(wheel(screen, inside, 0, 1));
        press(screen, inside, Button::Right)
            .into_iter()
            .for_each(|step| technician.does(step));
    }
    technician.presses("Enter", &[]);
    technician.presses("a", &[Modifier::Meta]);
    technician.types("hola");
    own.received_nothing();
    board.hears_nothing();
    assert_eq!(system::pointer(), free);

    board.front();
    technician.does(down(screen, free, &[]));
    technician.does(go(screen, board.place(80, 80)));
    // Dragging something over it is not possible either.
    own.front();
    technician.does(go(screen, covered));
    technician.does(up(screen, covered));
    own.received_nothing();
    board.hears(&["down", "drag", "up"]);
    assert_eq!(system::pointer(), board.place(80, 80));
}

fn what_follows_a_change_of_window_never_reaches_lume() {
    let mac = Mac::start(id());
    let board = &mac.board;
    let own = Own::show(Rect {
        x: 700,
        y: 100,
        width: 300,
        height: 300,
    });
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let mut changes = 0;
    for _ in 0..8 {
        own.front();
        board.front();
        lock(&OWN).clear();
        technician.presses("Tab", &[Modifier::Meta]);
        technician.presses("Enter", &[]);
        technician.types("s\n");
        own.received_nothing();
        changes += u32::from(system::front() == id() as i32);
    }
    println!("{changes} changes");
    assert!(changes > 0);
}

fn what_is_only_for_the_person_is_not_touched() {
    let mac = Mac::start(NOBODY);
    let (board, screen) = (&mac.board, mac.screen);
    mac.share_monitor("Monitor 1");
    let technician = mac.control();
    let free = board.place(60, 60);
    technician.does(go(screen, free));

    // Somebody is writing a password.
    board.tell("password");
    thread::sleep(Duration::from_millis(300));
    technician.types("secreto");
    technician.presses("Enter", &[]);
    technician.does(click(screen, board.place(100, 100)));
    board.tell("secret");
    assert_eq!(board.wait_for("secret "), "\"\"");
    board.hears_nothing();
    board.tell("draw");
    thread::sleep(Duration::from_millis(300));

    // Spotlight takes the keyboard without being in front.
    technician.presses(" ", &[Modifier::Meta]);
    thread::sleep(Duration::from_secs(1));
    technician.types("s");
    println!("With Spotlight open: {:?}", board.heard());
    Command::new("/usr/bin/pkill")
        .args(["-x", "Spotlight"])
        .status()
        .unwrap();
    board.front();
    lock(&board.heard).clear();

    let settings = open_settings();
    let before = (system::focused(settings.0), system::pointer());
    let middle = (screen.width as i32 / 2, screen.height as i32 / 2);
    technician.does(click(screen, middle));
    technician.types("a");
    thread::sleep(Duration::from_millis(500));
    assert_eq!((system::focused(settings.0), system::pointer()), before);
    drop(settings);
    board.front();
    board.hears_nothing();
}

/// The engine does not aim at the window of Lume, but what it sent to another could still arrive there.
fn what_was_on_its_way_does_not_reach_lume() {
    use objc2_core_graphics::{CGEvent, CGEventField};
    const MARK: i64 = 0x4C55_4D45;
    let own = Own::show(PLACE);
    let send = |mark: i64| {
        let event = CGEvent::new_keyboard_event(None, 1, true).unwrap();
        let field = CGEventField::EventSourceUserData;
        CGEvent::set_integer_value_field(Some(&event), field, mark);
        CGEvent::post_to_pid(id() as i32, Some(&event));
        thread::sleep(Duration::from_millis(300));
        std::mem::take(&mut *lock(&OWN))
    };
    lock(&OWN).clear();
    assert_eq!(send(MARK), ["1 s"], "Without the guard it arrives");
    system::on_main(lume_engine::keep_out);
    assert_eq!(send(MARK), [""; 0]);
    assert_eq!(send(0), ["1 s"], "The person can still use it");
    own.received_nothing();
}

/// Seconds of processor this program has used.
fn processor() -> f64 {
    let mut used = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: it fills what it is given.
    let used = unsafe {
        libc::getrusage(libc::RUSAGE_SELF, used.as_mut_ptr());
        used.assume_init()
    };
    let seconds = |time: libc::timeval| time.tv_sec as f64 + f64::from(time.tv_usec) / 1e6;
    seconds(used.ru_utime) + seconds(used.ru_stime)
}
fn measure() {
    let viewer = Viewer::new(NOBODY);
    let main = viewer.engine.share_displays().unwrap().remove(0);
    let board = Arc::new(Board::open(
        "Letras",
        Rect {
            x: 0,
            y: 25,
            width: main.width,
            height: main.height - 25,
        },
    ));
    let (painting, began) = (Arc::new(Mutex::new(true)), Instant::now());
    let (paints, writes) = (painting.clone(), board.clone());
    let painter = thread::spawn(move || {
        while *lock(&paints) {
            writes.tell("scribble");
            thread::sleep(Duration::from_millis(20));
        }
    });
    viewer.share_monitor("Monitor 1");
    crate::common::measure(&viewer, processor, || {
        *lock(&painting) = false;
        painter.join().unwrap();
        // The most there could be.
        let painted = lock(&board.heard).len() as f64 / began.elapsed().as_secs_f64();
        println!("The other program painted {painted:.1} times a second");
    });
}
