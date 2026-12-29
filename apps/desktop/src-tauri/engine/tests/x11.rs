//! The real thing on Linux: a computer with two monitors that only exists for each test, with a window
//! manager and a terminal, seen and controlled the way a technician would.
#![cfg(target_os = "linux")]
mod common;

use common::*;
use lume_engine::{Button, ManualInput, Modifier, Rect};
use std::{
    fs,
    io::Read,
    ops::Deref,
    os::unix::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};
use x11rb::{
    connection::Connection,
    protocol::{
        composite::ConnectionExt as _,
        randr::{ConnectionExt as _, MonitorInfo},
        res::{ClientIdMask, ClientIdSpec, ConnectionExt as _},
        xproto::*,
        xtest::ConnectionExt as _,
    },
    rust_connection::RustConnection,
    wrapper::ConnectionExt as _,
    CURRENT_TIME,
};

const LEFT: Rect = Rect {
    x: 0,
    y: 0,
    width: 1280,
    height: 1024,
};
/// Smaller and lower, so mixing up the monitors cannot go unnoticed.
const RIGHT: Rect = Rect {
    x: 1280,
    y: 100,
    width: 1024,
    height: 768,
};
const EVERYTHING: Rect = Rect {
    x: 0,
    y: 0,
    width: 2304,
    height: 1024,
};
const RED: u32 = 0xC8_1E_1E;
const BLUE: u32 = 0x1E_1E_C8;

struct Computer {
    viewer: Viewer,
    x: RustConnection,
    root: Window,
    folder: PathBuf,
    running: Vec<Child>,
    _alone: MutexGuard<'static, ()>,
}

fn run(command: &mut Command) -> Option<Child> {
    // SAFETY: only asks for the program to finish if the test is killed.
    unsafe {
        command.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
            Ok(())
        })
    };
    command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}
impl Computer {
    /// Nothing, after saying so, when this machine cannot run the tests.
    fn start(screen: &str) -> Option<Self> {
        static ALONE: Mutex<()> = Mutex::new(());
        // The display is chosen by an environment variable, so there is one at a time.
        let alone = ALONE.lock().unwrap_or_else(PoisonError::into_inner);
        let mut server = Command::new("Xvfb");
        server.args(["-displayfd", "1", "-screen", "0", screen, "-noreset"]);
        server.stdout(Stdio::piped());
        let Some(mut server) = run(&mut server) else {
            assert!(
                std::env::var_os("LUME_REQUIRE_DISPLAY").is_none(),
                "Xvfb is not installed"
            );
            eprintln!("SKIPPED: Xvfb is not installed");
            return None;
        };
        let mut number = String::new();
        let mut output = server.stdout.take().unwrap();
        while !number.ends_with('\n') {
            let mut byte = [0];
            output.read_exact(&mut byte).expect("Xvfb did not start");
            number.push(byte[0].into());
        }
        std::env::set_var("DISPLAY", format!(":{}", number.trim()));
        std::env::remove_var("WAYLAND_DISPLAY");
        let folder = std::env::temp_dir().join(format!("lume-x11-{}", number.trim()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let (x, _) = x11rb::connect(None).unwrap();
        let root = x.setup().roots[0].root;
        let mut computer = Self {
            viewer: Viewer::new(std::process::id()),
            x,
            root,
            folder,
            running: vec![server],
            _alone: alone,
        };
        let manager = run(&mut Command::new("openbox")).expect("openbox is not installed");
        computer.running.push(manager);
        // It says that it is there before it listens: this is a question that it has to answer.
        let (ask, answer) = (
            computer.atom("_NET_REQUEST_FRAME_EXTENTS"),
            computer.atom("_NET_FRAME_EXTENTS"),
        );
        let window = computer.x.generate_id().unwrap();
        let (kind, nothing) = (WindowClass::INPUT_OUTPUT, CreateWindowAux::new());
        computer
            .x
            .create_window(24, window, root, 0, 0, 1, 1, 0, kind, 0, &nothing)
            .unwrap();
        until("a window manager", || {
            let ask = ClientMessageEvent::new(32, window, ask, [0; 5]);
            let to = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
            computer.x.send_event(false, root, to, ask).unwrap();
            !computer.property(window, answer).is_empty()
        });
        computer.x.destroy_window(window).unwrap();
        Some(computer)
    }
    fn with_two_monitors() -> Option<Self> {
        let computer = Self::start("2304x1024x24")?;
        let output = computer
            .x
            .randr_get_screen_resources_current(computer.root)
            .unwrap()
            .reply()
            .unwrap()
            .outputs[0];
        for (name, bounds, outputs) in [("DER", RIGHT, vec![output]), ("IZQ", LEFT, vec![])] {
            let monitor = MonitorInfo {
                name: computer.atom(name),
                primary: bounds == LEFT,
                automatic: false,
                x: bounds.x as i16,
                y: bounds.y as i16,
                width: bounds.width as u16,
                height: bounds.height as u16,
                width_in_millimeters: 300,
                height_in_millimeters: 200,
                outputs,
            };
            computer
                .x
                .randr_set_monitor(computer.root, monitor)
                .unwrap()
                .check()
                .unwrap();
        }
        // Each monitor has its own colour.
        let wallpaper = computer.x.generate_id().unwrap();
        let paint = computer.x.generate_id().unwrap();
        let (x, root) = (&computer.x, computer.root);
        x.create_pixmap(24, wallpaper, root, 2304, 1024).unwrap();
        x.create_gc(paint, wallpaper, &CreateGCAux::new().foreground(RED))
            .unwrap();
        let whole = |x, width| Rectangle {
            x,
            y: 0,
            width,
            height: 1024,
        };
        x.poly_fill_rectangle(wallpaper, paint, &[whole(0, 1280)])
            .unwrap();
        x.change_gc(paint, &ChangeGCAux::new().foreground(BLUE))
            .unwrap();
        x.poly_fill_rectangle(wallpaper, paint, &[whole(1280, 1024)])
            .unwrap();
        let background = ChangeWindowAttributesAux::new().background_pixmap(wallpaper);
        x.change_window_attributes(root, &background).unwrap();
        x.clear_area(false, root, 0, 0, 0, 0).unwrap();
        x.sync().unwrap();
        Some(computer)
    }

    fn atom(&self, name: &str) -> Atom {
        let ask = self.x.intern_atom(false, name.as_bytes()).unwrap();
        ask.reply().unwrap().atom
    }
    fn property(&self, window: Window, property: Atom) -> Vec<u32> {
        let ask = self
            .x
            .get_property(false, window, property, AtomEnum::ANY, 0, 256);
        let reply = ask.unwrap().reply().unwrap();
        reply.value32().map(Iterator::collect).unwrap_or_default()
    }
    /// Where the pointer is, and the buttons and modifiers that are down.
    fn pointer(&self) -> ((i32, i32), KeyButMask) {
        let pointer = self.x.query_pointer(self.root).unwrap().reply().unwrap();
        ((pointer.root_x.into(), pointer.root_y.into()), pointer.mask)
    }
    /// With a button down, the window manager can hold the mouse for a moment.
    fn pointer_ends(&self, place: (i32, i32), held: KeyButMask) {
        until("the pointer there", || self.pointer() == (place, held));
    }
    fn move_pointer(&self, (x, y): (i32, i32)) {
        self.x
            .xtest_fake_input(6, 0, CURRENT_TIME, self.root, x as i16, y as i16, 0)
            .unwrap();
        self.x.sync().unwrap();
    }

    /// A program that has copied something, which it gives to whoever asks for it.
    fn another_copies(&self, text: &str) -> Program {
        let copy = self.folder.join("copy");
        fs::write(&copy, text).unwrap();
        let mut command = Command::new("xclip");
        command.args(["-quiet", "-i", "-selection", "clipboard"]);
        let program = run(command.arg(&copy)).expect("xclip is not installed");
        until("a copied text", || selection("clipboard") == text);
        Program(program)
    }

    /// A window of this process, which is Lume for the engine.
    fn window(&self, title: &str, place: Rect, prepare: impl FnOnce(Window)) -> Window {
        let window = self.x.generate_id().unwrap();
        let look = CreateWindowAux::new()
            .background_pixel(0xFFFFFF)
            .event_mask(EventMask::BUTTON_PRESS | EventMask::KEY_PRESS | EventMask::POINTER_MOTION);
        self.x
            .create_window(
                24,
                window,
                self.root,
                place.x as i16,
                place.y as i16,
                place.width as u16,
                place.height as u16,
                0,
                WindowClass::INPUT_OUTPUT,
                0,
                &look,
            )
            .unwrap();
        self.x
            .change_property8(
                PropMode::REPLACE,
                window,
                AtomEnum::WM_NAME,
                AtomEnum::STRING,
                title.as_bytes(),
            )
            .unwrap();
        prepare(window);
        // USPosition: the window manager has to leave it here.
        let mut hints = [0u32; 18];
        (hints[0], hints[1], hints[2]) = (1, place.x as u32, place.y as u32);
        self.x
            .change_property32(
                PropMode::REPLACE,
                window,
                AtomEnum::WM_NORMAL_HINTS,
                AtomEnum::WM_SIZE_HINTS,
                &hints,
            )
            .unwrap();
        self.x.map_window(window).unwrap();
        self.x.sync().unwrap();
        until("a window on screen", || {
            let attributes = self.x.get_window_attributes(window).unwrap();
            attributes.reply().unwrap().map_state == MapState::VIEWABLE
        });
        self.focus(window);
        window
    }
    /// A window of another program that the window manager does not look after.
    fn notice(&self, place: Rect) -> Window {
        self.notice_in(self.root, place, 1)
    }
    fn notice_in(&self, parent: Window, place: Rect, pid: u32) -> Window {
        let window = self.x.generate_id().unwrap();
        let look = CreateWindowAux::new()
            .background_pixel(0x20A020)
            .override_redirect(1)
            .event_mask(EventMask::BUTTON_PRESS | EventMask::KEY_PRESS);
        self.x
            .create_window(
                24,
                window,
                parent,
                place.x as i16,
                place.y as i16,
                place.width as u16,
                place.height as u16,
                0,
                WindowClass::INPUT_OUTPUT,
                0,
                &look,
            )
            .unwrap();
        self.belongs_to(window, pid);
        self.x.map_window(window).unwrap();
        self.x.sync().unwrap();
        window
    }
    /// Pretends that a window is of another program.
    fn belongs_to_another(&self, window: Window) {
        self.belongs_to(window, 1);
    }
    fn belongs_to(&self, window: Window, pid: u32) {
        let owner = self.atom("_NET_WM_PID");
        let (change, kind) = (PropMode::REPLACE, AtomEnum::CARDINAL);
        self.x
            .change_property32(change, window, owner, kind, &[pid])
            .unwrap();
    }
    fn focus(&self, window: Window) {
        let active = self.atom("_NET_ACTIVE_WINDOW");
        let ask = ClientMessageEvent::new(32, window, active, [2, 0, 0, 0, 0]);
        self.x
            .send_event(
                false,
                self.root,
                EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
                ask,
            )
            .unwrap();
        self.x.sync().unwrap();
        until("a window in front", || {
            self.property(self.root, active).first() == Some(&window)
        });
    }
    /// What the window has received since the last time.
    fn received(&self) -> Vec<&'static str> {
        self.x.sync().unwrap();
        thread::sleep(Duration::from_millis(60));
        let mut events = Vec::new();
        while let Some(event) = self.x.poll_for_event().unwrap() {
            match event {
                x11rb::protocol::Event::ButtonPress(_) => events.push("button"),
                x11rb::protocol::Event::KeyPress(_) => events.push("key"),
                x11rb::protocol::Event::MotionNotify(_) => events.push("move"),
                _ => {}
            }
        }
        events
    }

    /// A real terminal that runs `script`. It can write to `$OUT`, whose content is given back.
    fn terminal(&mut self, geometry: &str, script: &str) -> Terminal {
        let output = self.folder.join(format!("{}", self.running.len()));
        fs::write(&output, "").unwrap();
        let title = format!("Terminal {}", self.running.len());
        let mut command = Command::new("xterm");
        command
            .args(["-u8", "-T", &title, "-fn", "fixed", "-geometry", geometry])
            .args(["-xrm", "*allowTitleOps: false"])
            .args(["-xrm", "*metaSendsEscape: true"])
            .args(["-e", "sh", "-c", script])
            .env("OUT", &output)
            .env("LC_ALL", "C.UTF-8");
        self.running
            .push(run(&mut command).expect("xterm is not installed"));
        let mut id = 0;
        until("a terminal", || {
            let windows = self.engine.share_windows().unwrap();
            id = windows
                .iter()
                .find(|w| w.title == title)
                .map_or(0, |w| w.id);
            id != 0
        });
        self.focus(id);
        until("a terminal that listens", || {
            fs::read(&output).is_ok_and(|text| !text.is_empty())
        });
        fs::write(&output, "").unwrap();
        Terminal { id, output }
    }
    /// The place of a letter inside a terminal, on the screen.
    fn letter(&self, terminal: &Terminal, column: i32, row: i32) -> (i32, i32) {
        // The size of a letter, that xterm tells window managers.
        let hints = self.property(terminal.id, AtomEnum::WM_NORMAL_HINTS.into());
        let (width, height) = (hints[9] as i32, hints[10] as i32);
        let place = self.x.translate_coordinates(terminal.id, self.root, 0, 0);
        let place = place.unwrap().reply().unwrap();
        (
            i32::from(place.dst_x) + 2 + column * width + width / 2,
            i32::from(place.dst_y) + 2 + row * height + height / 2,
        )
    }
}
impl Deref for Computer {
    type Target = Viewer;
    fn deref(&self) -> &Viewer {
        &self.viewer
    }
}
impl Drop for Computer {
    fn drop(&mut self) {
        self.engine.stop();
        // The clipboard is left in order only while there is a server.
        self.viewer = Viewer::new(0);
        for child in self.running.iter_mut().rev() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = fs::remove_dir_all(&self.folder);
    }
}

struct Terminal {
    id: u32,
    output: PathBuf,
}
impl Terminal {
    fn written(&self, expected: &str) {
        let read = || fs::read_to_string(&self.output).unwrap_or_default();
        let limit = Instant::now() + Duration::from_secs(5);
        while read() != expected && Instant::now() < limit {
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(read(), expected);
        fs::write(&self.output, "").unwrap();
    }
}

/// What is selected in a program, or copied from it.
/// Another program, until it is no longer needed.
struct Program(Child);
impl Program {
    fn signal(&self, signal: i32) {
        // SAFETY: a signal to a program of this test.
        assert_eq!(unsafe { libc::kill(self.0.id() as i32, signal) }, 0);
    }
}
impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn selection(which: &str) -> String {
    let output = Command::new("xclip")
        .args(["-o", "-selection", which])
        .output()
        .expect("xclip is not installed");
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn each_monitor_is_seen_with_its_pointer() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    let monitors = computer.engine.share_displays().unwrap();
    let sizes: Vec<_> = monitors
        .iter()
        .map(|m| (m.title.as_str(), m.width, m.height, m.primary))
        .collect();
    assert_eq!(
        sizes,
        [
            ("Pantalla 1", 1280, 1024, true),
            ("Pantalla 2", 1024, 768, false)
        ]
    );

    computer.move_pointer((1280 + 512, 100 + 384));
    computer.share_monitor("Pantalla 2");
    let picture = computer.picture(0);
    assert_eq!(picture.size(), (1024, 768));
    assert!(picture.has((500, 100), BLUE));
    let (x, y) = picture.pointer;
    assert!(
        (x - 0.5).abs() < 0.001 && (y - 0.5).abs() < 0.001,
        "{x} {y}"
    );

    // Nothing moves: the answer takes its time and has no picture.
    let last = computer.calm();
    let asked = Instant::now();
    assert_eq!(computer.frame(last).kind, 2);
    assert!(asked.elapsed() > Duration::from_millis(200));

    // Only the pointer.
    computer.move_pointer((1280, 100));
    let moved = computer.frame(last);
    assert_eq!((moved.kind, moved.pointer), (2, (0.0, 0.0)));
    computer.move_pointer((1279, 500));
    let away = computer.frame(moved.version);
    assert_eq!((away.kind, away.pointer), (2, (-1.0, -1.0)));

    // Something is painted in this monitor, and then in the other.
    let last = computer.calm();
    let place = Rect {
        x: 1400,
        y: 300,
        width: 200,
        height: 150,
    };
    computer.window("Aviso", place, |_| {});
    let asked = Instant::now();
    let mut picture = computer.picture(last);
    while !picture.has((1450 - 1280, 350 - 100), 0xFFFFFF) {
        picture = computer.picture(picture.version);
    }
    assert!(asked.elapsed() < Duration::from_millis(500));
}

#[test]
fn a_real_program_is_controlled_like_by_hand() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    computer.share_monitor("Pantalla 1");
    let technician = computer.control();

    // Everything the keyboard sends, as it comes.
    let raw = "stty raw -echo; echo ready > $OUT; exec cat >> $OUT";
    let terminal = computer.terminal("60x10+40+60", raw);
    let text = "Hola, ¿qué tal? ÑANDÚ ñandú: 1.234,50 € {[@#|\\]} «漢字» ß 😀!";
    technician.types(text);
    terminal.written(text);
    technician.types("uno\ndos\ttres\r\ncuatro");
    terminal.written("uno\rdos\ttres\rcuatro");
    technician.types(&"Un texto bastante largo. ".repeat(60));
    terminal.written(&"Un texto bastante largo. ".repeat(60));

    use Modifier::*;
    technician.presses("c", &[Control]);
    terminal.written("\u{3}");
    technician.presses("x", &[Alt]);
    terminal.written("\u{1b}x");
    technician.presses("A", &[]);
    terminal.written("A");
    technician.presses("+", &[]);
    terminal.written("+");
    technician.presses("F5", &[Control, Shift]);
    terminal.written("\u{1b}[15;6~");
    technician.presses("ArrowLeft", &[Shift]);
    terminal.written("\u{1b}[1;2D");
    technician.does(ManualInput::Key {
        key: "Backspace".into(),
    });
    terminal.written("\u{7f}");
    assert_eq!(computer.pointer().1, KeyButMask::from(0u16));

    // The terminal tells about the mouse: button, column and row, and M or m for down and up.
    let mouse =
        "stty raw -echo; printf '\\033[?1002h\\033[?1006h'; echo ready > $OUT; exec cat >> $OUT";
    let terminal = computer.terminal("60x10+40+400", mouse);
    let place = |column, row| computer.letter(&terminal, column, row);
    technician.does(click(LEFT, place(4, 2)));
    terminal.written("\u{1b}[<0;5;3M\u{1b}[<0;5;3m");
    technician.does(ManualInput::Click {
        x: within(LEFT, place(4, 2)).0,
        y: within(LEFT, place(4, 2)).1,
        button: Button::Right,
    });
    terminal.written("\u{1b}[<2;5;3M\u{1b}[<2;5;3m");
    technician.does(wheel(LEFT, place(4, 2), 0, 2));
    terminal.written("\u{1b}[<65;5;3M\u{1b}[<65;5;3M");
    technician.does(wheel(LEFT, place(4, 2), 0, -1));
    terminal.written("\u{1b}[<64;5;3M");
    technician.does(wheel(LEFT, place(4, 2), 1, 0));
    terminal.written("\u{1b}[<67;5;3M\u{1b}[<67;5;3m");
    technician.does(down(LEFT, place(4, 2), &[]));
    technician.does(go(LEFT, place(9, 3)));
    technician.does(up(LEFT, place(20, 5)));
    terminal.written("\u{1b}[<0;5;3M\u{1b}[<32;10;4M\u{1b}[<32;21;6M\u{1b}[<0;21;6m");
    assert_eq!(computer.pointer().1, KeyButMask::from(0u16));

    // Two quick clicks are a double one, which selects a word, and dragging selects what is under it.
    let words = "printf 'primera segunda tercera'; echo ready > $OUT; exec sleep 100";
    let terminal = computer.terminal("60x10+640+60", words);
    let place = |column, row| computer.letter(&terminal, column, row);
    technician.does(click(LEFT, place(10, 0)));
    technician.does(click(LEFT, place(10, 0)));
    until("a selected word", || selection("primary") == "segunda");
    thread::sleep(Duration::from_millis(500));
    technician.does(down(LEFT, place(8, 0), &[]));
    technician.does(go(LEFT, place(12, 0)));
    technician.does(up(LEFT, place(18, 0)));
    until("selected words", || selection("primary") == "segunda te");

    // Dragging the title moves the window, which is what window managers stop everything else for.
    let before = computer.letter(&terminal, 0, 0);
    let title = (before.0 + 100, before.1 - 16);
    technician.does(down(LEFT, title, &[]));
    technician.does(go(LEFT, (title.0 + 20, title.1 + 20)));
    technician.does(go(LEFT, (title.0 + 60, title.1 + 90)));
    technician.does(up(LEFT, (title.0 + 60, title.1 + 90)));
    until("a window that moved", || {
        computer.letter(&terminal, 0, 0) == (before.0 + 60, before.1 + 90)
    });
}

#[test]
fn text_arrives_whatever_the_layout_of_the_keyboard() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    computer.share_monitor("Pantalla 1");
    let technician = computer.control();
    let raw = "stty raw -echo; echo ready > $OUT; exec cat >> $OUT";
    let terminal = computer.terminal("60x10+40+60", raw);
    let text = "Año: ¿50 €? @ñÑ {z} Z/y- ж";
    for layout in ["es", "us", "fr", "ru,us", "de", "es"] {
        let set = Command::new("setxkbmap").arg(layout).status();
        assert!(set.expect("setxkbmap is not installed").success());
        technician.types(text);
        terminal.written(text);
        technician.presses("z", &[Modifier::Control]);
        terminal.written("\u{1a}");
        technician.presses("/", &[]);
        terminal.written("/");
    }
    // With Caps Lock on.
    let caps = computer.x.get_modifier_mapping().unwrap().reply().unwrap();
    let caps = caps.keycodes[usize::from(caps.keycodes_per_modifier())];
    for kind in [KEY_PRESS_EVENT, KEY_RELEASE_EVENT] {
        computer
            .x
            .xtest_fake_input(kind, caps, CURRENT_TIME, computer.root, 0, 0, 0)
            .unwrap();
    }
    computer.x.sync().unwrap();
    assert!(computer.pointer().1.contains(KeyButMask::LOCK));
    technician.types(text);
    terminal.written(text);
    assert!(computer.pointer().1.contains(KeyButMask::LOCK));
}

#[test]
fn the_windows_of_lume_are_out_of_reach() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    let raw = "stty raw -echo; echo ready > $OUT; exec cat >> $OUT";
    let terminal = computer.terminal("60x10+40+600", raw);
    let place = Rect {
        x: 300,
        y: 200,
        width: 300,
        height: 200,
    };
    let lume = computer.window("Lume", place, |_| {});
    let titles: Vec<_> = computer
        .engine
        .share_windows()
        .unwrap()
        .into_iter()
        .map(|w| w.app)
        .collect();
    assert_eq!(titles, ["XTerm"]);

    computer.share_monitor("Pantalla 1");
    let technician = computer.control();
    let (inside, outside) = ((400, 300), (100, 450));
    technician.does(go(LEFT, outside));
    computer.received();
    technician.does(go(LEFT, inside));
    technician.does(click(LEFT, inside));
    technician.does(wheel(LEFT, inside, 0, 1));
    technician.types("sí");
    technician.presses("Enter", &[]);
    // The title bar belongs to the window manager, but moving Lume or closing it is touching it.
    let title = computer.x.translate_coordinates(lume, computer.root, 0, 0);
    let title = i32::from(title.unwrap().reply().unwrap().dst_y) - 5;
    technician.does(click(LEFT, (400, title)));
    assert_eq!(computer.received(), Vec::<&str>::new());
    assert_eq!(computer.pointer().0, outside);

    // The mouse is somewhere else, but the key would go to the window that has the keyboard.
    technician.does(down(LEFT, outside, &[Modifier::Shift]));
    assert_eq!(computer.pointer(), (outside, KeyButMask::from(0u16)));

    // Dragging does not enter either, and ends where it was the last time.
    technician.does(down(LEFT, outside, &[]));
    technician.does(go(LEFT, (120, 460)));
    technician.does(go(LEFT, inside));
    computer.pointer_ends((120, 460), KeyButMask::BUTTON1);
    technician.does(up(LEFT, inside));
    computer.pointer_ends((120, 460), KeyButMask::default());
    assert_eq!(computer.received(), Vec::<&str>::new());

    // A dialog of another program that depends on Lume, like the one to choose a file.
    let dialog = Rect {
        x: 800,
        y: 200,
        width: 200,
        height: 150,
    };
    computer.window("Abrir", dialog, |window| {
        computer.belongs_to_another(window);
        computer
            .x
            .change_property32(
                PropMode::REPLACE,
                window,
                AtomEnum::WM_TRANSIENT_FOR,
                AtomEnum::WINDOW,
                &[lume],
            )
            .unwrap();
    });
    computer.received();
    technician.does(click(LEFT, (850, 250)));
    technician.types("sí");
    assert_eq!(computer.received(), Vec::<&str>::new());

    // The rest of the monitor is still available.
    let menu = computer.window("Otro", dialog, |window| computer.belongs_to_another(window));
    technician.does(click(LEFT, (850, 250)));
    technician.types("a");
    assert_eq!(computer.received(), ["move", "button", "key"]);
    computer.x.destroy_window(menu).unwrap();
    technician.does(click(LEFT, computer.letter(&terminal, 1, 1)));
    computer.focus(terminal.id);
    technician.types("hola");
    terminal.written("hola");
}

/// Puts a window in front a moment after each `Meta+Tab`, like a desktop with a lot to do.
fn answer_late(times: usize, root: Window, active: Atom, window: Window) {
    const TAB: Keycode = 23;
    let (x, _) = x11rb::connect(None).unwrap();
    let (meta, mode) = (ModMask::M4, GrabMode::ASYNC);
    let grab = x.grab_key(false, root, meta, TAB, mode, mode).unwrap();
    grab.check().unwrap();
    for _ in 0..times {
        let pressed = |event| matches!(event, x11rb::protocol::Event::KeyPress(_));
        while !pressed(x.wait_for_event().unwrap()) {}
        // The keys are still down until then.
        thread::sleep(Duration::from_millis(38));
        let ask = ClientMessageEvent::new(32, window, active, [2, 0, 0, 0, 0]);
        let everybody = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
        x.send_event(false, root, everybody, ask).unwrap();
        x.sync().unwrap();
    }
}

#[test]
fn what_follows_a_change_of_window_never_reaches_lume() {
    const TIMES: usize = 10;
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    let raw = "stty raw -echo; echo ready > $OUT; exec cat >> $OUT";
    let terminal = computer.terminal("60x10+40+40", raw);
    let place = Rect {
        x: 700,
        y: 100,
        width: 300,
        height: 200,
    };
    let lume = computer.window("Lume", place, |_| {});
    computer.share_monitor("Pantalla 1");
    let technician = computer.control();
    let (root, active) = (computer.root, computer.atom("_NET_ACTIVE_WINDOW"));
    let desktop = thread::spawn(move || answer_late(TIMES, root, active, lume));
    for _ in 0..TIMES {
        computer.focus(terminal.id);
        computer.received();
        technician.presses("Tab", &[Modifier::Meta]);
        technician.presses("Enter", &[]);
        technician.types("s\n");
        assert_eq!(computer.received(), [""; 0]);
        assert_eq!(computer.property(root, active), [lume]);
    }
    desktop.join().unwrap();
    // Nor was it for the window that was in front before, unless this computer is very busy.
    let astray = fs::read_to_string(&terminal.output).unwrap();
    assert!(astray.matches('s').count() < TIMES / 2, "{astray:?}");
}

#[test]
fn changing_the_monitor_keeps_the_permission_and_lets_go() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    let engine = computer.engine.clone();
    computer.share_monitor("Pantalla 1");
    let before = computer.control();
    before.does(down(LEFT, (200, 200), &[Modifier::Control]));
    let pressed = computer.pointer();
    assert_eq!(pressed.0, (200, 200));
    assert!(pressed
        .1
        .contains(KeyButMask::BUTTON1 | KeyButMask::CONTROL));

    let monitors = engine.share_displays().unwrap();
    engine
        .switch_display(true, SESSION, monitors[1].id)
        .unwrap();
    assert_eq!(computer.pointer().1, KeyButMask::from(0u16));
    // What was aimed at the first monitor does not land on the second.
    before.does(click(LEFT, (400, 400)));
    let picture = computer.picture(0);
    assert_eq!(picture.size(), (1024, 768));
    assert!(picture.has((500, 100), BLUE));
    before.does(click(LEFT, (400, 400)));
    assert_eq!(computer.pointer().0, (200, 200));

    computer.technician().does(go(RIGHT, (1300, 120)));
    assert_eq!(computer.pointer().0, (1300, 120));

    // Unplugging it is the end.
    let name = computer.atom("DER");
    computer
        .x
        .randr_delete_monitor(computer.root, name)
        .unwrap();
    computer.x.sync().unwrap();
    until("the end", || {
        let answer = engine.share_frame(SESSION, 0);
        answer.is_err_and(|why| why == "Session ended: Monitor disconnected")
    });
    assert!(engine
        .manual_input(SESSION, CONTROL, 9, &go(RIGHT, (1400, 200)))
        .is_err());
}

#[test]
fn stopping_lets_go_at_once_even_over_a_frozen_program() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    let terminal = computer.terminal("60x10+40+60", "echo ready > $OUT; exec sleep 100");
    computer.share_monitor("Pantalla 1");
    let technician = computer.control();
    let frozen = computer.running.last().unwrap().id() as libc::pid_t;
    // SAFETY: a program started by this test.
    unsafe { libc::kill(frozen, libc::SIGSTOP) };
    let place = computer.letter(&terminal, 3, 3);
    let stops: [(&str, &dyn Fn()); 2] = [
        ("revoke", &|| computer.engine.revoke_control(SESSION)),
        ("end", &|| computer.engine.end_share(SESSION)),
    ];
    for (name, stop) in stops {
        let all = [Modifier::Control, Modifier::Shift, Modifier::Alt];
        technician.does(down(LEFT, place, &all));
        assert_ne!(computer.pointer().1, KeyButMask::from(0u16));
        let asked = Instant::now();
        stop();
        assert_eq!(computer.pointer().1, KeyButMask::from(0u16), "{name}");
        assert!(asked.elapsed() < Duration::from_millis(50), "{name}");
        assert!(technician.act(&go(LEFT, (5, 5))).is_err());
        assert_eq!(computer.pointer().0, place);
        if name == "revoke" {
            computer
                .engine
                .grant_control(true, SESSION, CONTROL)
                .unwrap();
        }
    }
}

#[test]
fn a_shared_window_is_only_seen_and_touched_in_front() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    let raw = "stty raw -echo; echo ready > $OUT; exec cat >> $OUT";
    let terminal = computer.terminal("60x10+40+60", raw);
    let engine = computer.engine.clone();
    engine.begin_share(true, SESSION, terminal.id).unwrap();
    let technician = computer.control();
    let size = computer.picture(0).size();
    let area = engine.shared_area().unwrap();
    assert_eq!(size, (area.width, area.height));
    technician.does(click(area, computer.letter(&terminal, 3, 3)));
    technician.types("dentro");
    terminal.written("dentro");
    assert!(engine.switch_display(true, SESSION, 1).is_err());

    // Another window on top, half over it.
    let place = Rect {
        x: 200,
        y: 60,
        width: 500,
        height: 300,
    };
    let other = computer.window("Otro", place, |window| computer.belongs_to_another(window));
    until("a pause", || computer.frame(0).kind == 0);
    technician.types("nada");
    technician.does(click(area, computer.letter(&terminal, 3, 3)));
    assert_eq!(computer.received(), Vec::<&str>::new());

    computer.x.destroy_window(other).unwrap();
    computer.focus(terminal.id);
    let technician = computer.technician();
    technician.types("vuelve");
    terminal.written("vuelve");

    let last = computer.running.len() - 1;
    computer.running[last].kill().unwrap();
    until("the end", || {
        let answer = computer.engine.share_frame(SESSION, 0);
        answer.is_err_and(|why| why == "Session ended: Window closed")
    });
}

/// A window that has the keyboard can be out of sight, and then neither the technician nor the person in
/// front would know where the letters go.
#[test]
fn what_nobody_sees_receives_no_keys() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    computer.share_monitor("Pantalla 1");
    let technician = computer.control();
    let (x, root) = (&computer.x, computer.root);
    let now = || computer.property(root, computer.atom("_NET_CURRENT_DESKTOP"))[0];

    // While there is nothing open, the keys of the desktop itself answer.
    let changes = [Modifier::Control, Modifier::Alt];
    technician.presses("ArrowRight", &changes);
    until("another desktop", || now() == 1);
    technician.presses("ArrowLeft", &changes);
    until("the first desktop", || now() == 0);

    let place = |x, y| Rect {
        x,
        y,
        width: 300,
        height: 80,
    };
    let window = computer.notice(place(100, 300));
    let set = |property: &str, value: &[u32]| {
        let (change, property) = (PropMode::REPLACE, computer.atom(property));
        x.change_property32(change, window, property, AtomEnum::CARDINAL, value)
            .unwrap();
        x.sync().unwrap();
    };
    let writes = |at: (i32, i32), expected: usize| {
        let place = ConfigureWindowAux::new().x(at.0).y(at.1);
        x.configure_window(window, &place).unwrap();
        x.set_input_focus(InputFocus::PARENT, window, CURRENT_TIME)
            .unwrap();
        computer.received();
        technician.types("a");
        technician.presses("Enter", &[]);
        assert_eq!(computer.received(), vec!["key"; expected], "{at:?}");
    };
    writes((100, 300), 2);
    // Half in each monitor, in the other one, and in none.
    writes((1200, 300), 2);
    writes((1400, 300), 0);
    writes((1400, 10), 0);
    writes((100, -200), 0);

    set("_NET_WM_STATE", &[computer.atom("_NET_WM_STATE_HIDDEN")]);
    writes((100, 300), 0);
    set("_NET_WM_STATE", &[]);
    set("_NET_WM_DESKTOP", &[1]);
    writes((100, 300), 0);
    set("_NET_WM_DESKTOP", &[u32::MAX]);
    writes((100, 300), 2);
}

#[test]
fn browsers_are_controlled_too() {
    let Some(computer) = Computer::start("1280x1024x24") else {
        return;
    };
    browser::try_all(&computer, |_| {}, |_, _, _, _| {});
}

#[test]
fn what_no_monitor_shows_of_a_window_is_not_touched() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    // The first rows are above the monitor, where the pointer of a real computer cannot go.
    let place = Rect {
        x: 1400,
        y: 40,
        width: 400,
        height: 300,
    };
    let window = computer.window("Otro", place, |window| computer.belongs_to_another(window));
    let engine = computer.engine.clone();
    engine.begin_share(true, SESSION, window).unwrap();
    let technician = computer.control();
    let area = engine.shared_area().unwrap();
    assert!(area.y < RIGHT.y - 20, "{area:?}");
    computer.move_pointer((30, 30));
    computer.received();
    let hidden = (1500, RIGHT.y - 10);
    technician.does(click(area, hidden));
    technician.does(go(area, hidden));
    technician.does(wheel(area, hidden, 0, 1));
    assert_eq!(computer.pointer().0, (30, 30));
    assert_eq!(computer.received(), Vec::<&str>::new());
    technician.does(click(area, (1500, RIGHT.y + 10)));
    technician.types("a");
    assert_eq!(computer.received(), ["move", "button", "key"]);

    // The window manager would bring it back.
    computer.running[1].kill().unwrap();
    until("nobody who arranges the windows", || {
        let tree = computer.x.query_tree(window).unwrap().reply();
        tree.unwrap().parent == computer.root
    });
    let away = ConfigureWindowAux::new().x(1400).y(900);
    computer.x.configure_window(window, &away).unwrap();
    computer
        .x
        .set_input_focus(InputFocus::PARENT, window, CURRENT_TIME)
        .unwrap();
    computer.x.sync().unwrap();
    until("a pause", || computer.frame(0).kind == 0);
    computer.received();
    technician.types("a");
    assert_eq!(computer.received(), Vec::<&str>::new());
}

#[test]
fn a_drag_is_not_a_way_out_of_the_shared_window() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    let terminal = computer.terminal("60x20+40+60", "echo ready > $OUT; exec sleep 100");
    let engine = computer.engine.clone();
    engine.begin_share(true, SESSION, terminal.id).unwrap();
    let technician = computer.control();
    let area = engine.shared_area().unwrap();
    // On top without being the window in use, like a notification of another program.
    let place = Rect {
        x: area.x + 200,
        y: area.y + 100,
        width: 120,
        height: 90,
    };
    let notice = computer.notice(place);
    let inside = (area.x + 30, area.y + 30);
    let over = (place.x + 40, place.y + 40);
    technician.does(click(area, inside));
    technician.does(click(area, over));
    assert_eq!(computer.pointer().0, inside);

    let (x, y) = within(area, over);
    let right = ManualInput::Click {
        x,
        y,
        button: Button::Right,
    };
    for action in [
        click(area, over),
        right,
        down(area, over, &[]),
        wheel(area, over, 0, 1),
    ] {
        technician.does(down(area, inside, &[]));
        technician.does(action);
        assert_eq!(computer.pointer().0, inside);
        technician.does(up(area, inside));
    }
    assert_eq!(computer.received(), Vec::<&str>::new());

    // What began inside can pass over it and end there.
    technician.does(down(area, inside, &[]));
    technician.does(go(area, over));
    computer.pointer_ends(over, KeyButMask::BUTTON1);
    technician.does(up(area, over));
    computer.pointer_ends(over, KeyButMask::default());
    computer.x.destroy_window(notice).unwrap();
}

#[test]
fn the_keyboard_is_not_a_way_out_of_the_shared_window() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    let quiet = "echo ready > $OUT; exec sleep 100";
    let other = computer.terminal("60x10+40+600", quiet);
    let terminal = computer.terminal("60x10+40+60", quiet);
    let active = computer.atom("_NET_ACTIVE_WINDOW");
    let front = || computer.property(computer.root, active)[0];
    let engine = computer.engine.clone();
    engine.begin_share(true, SESSION, terminal.id).unwrap();
    let technician = computer.control();
    let area = engine.shared_area().unwrap();
    let place = (area.x + 30, area.y + 30);
    use Modifier::*;
    technician.presses("Tab", &[Alt]);
    technician.presses("Escape", &[Alt]);
    // The modifier can come from a button that is held.
    technician.does(down(area, place, &[Alt]));
    technician.presses("Tab", &[]);
    technician.types("\t");
    technician.does(up(area, place));
    thread::sleep(Duration::from_millis(300));
    assert_eq!(front(), terminal.id);

    // They do work with the whole monitor, so it was not the desktop who ignored them.
    engine.end_share(SESSION);
    computer.share_monitor("Pantalla 1");
    computer.control().presses("Tab", &[Alt]);
    until("another window", || front() == other.id);
}

#[test]
fn the_key_above_tab_is_of_the_desktop_whatever_is_written_on_it() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    let terminal = computer.terminal("60x10+40+60", "echo ready > $OUT; exec sleep 100");
    // Desktops ask for their combinations like this. The second key is the space bar, which this window
    // manager already asked for with Alt alone. The last two write ` and ~ in France: some desktops look for
    // the sign and not for the place.
    let (shift, both, any) = (ModMask::SHIFT, ModMask::SHIFT | ModMask::M1, ModMask::ANY);
    for (key, modifiers) in [(49, any), (65, shift), (65, both), (16, any), (11, any)] {
        let (root, mode) = (computer.root, GrabMode::ASYNC);
        let grab = computer.x.grab_key(false, root, modifiers, key, mode, mode);
        grab.unwrap().check().unwrap();
    }
    let engine = computer.engine.clone();
    engine.begin_share(true, SESSION, terminal.id).unwrap();
    let technician = computer.control();
    let area = engine.shared_area().unwrap();
    let place = (area.x + 30, area.y + 30);
    for (layout, signs) in [("us", "`~\u{A0}"), ("es", "ºª\u{A0}"), ("fr", "`~")] {
        let mut change = Command::new("setxkbmap");
        change.args([layout, "-option", "nbsp:level2"]);
        assert!(change.status().unwrap().success());
        for sign in signs.chars().map(String::from) {
            // Writing it is allowed, and shows that the desktop would find out.
            technician.types(&sign);
            assert_eq!(computer.received(), ["key"], "{layout} {sign}");
            technician.presses(&sign, &[Modifier::Alt]);
            technician.presses(&sign, &[Modifier::Alt, Modifier::Shift]);
            technician.does(down(area, place, &[Modifier::Alt]));
            technician.types(&sign);
            technician.does(up(area, place));
            assert_eq!(
                computer.received(),
                Vec::<&str>::new(),
                "{layout} Alt+{sign}"
            );
        }
    }
}

#[test]
fn a_locker_that_tells_nobody_is_noticed() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    computer.share_monitor("Pantalla 1");
    let technician = computer.control();
    // A program with that name, whose window covers everything.
    let program = computer.folder.join("i3lock");
    fs::copy("/bin/sleep", &program).unwrap();
    let locker = run(Command::new(program).arg("100")).unwrap();
    let pid = locker.id();
    computer.running.push(locker);
    let cover = computer.notice(EVERYTHING);
    let owner = computer.atom("_NET_WM_PID");
    computer
        .x
        .change_property32(PropMode::REPLACE, cover, owner, AtomEnum::CARDINAL, &[pid])
        .unwrap();
    computer.x.sync().unwrap();
    until("a pause", || computer.frame(0).kind == 3);
    computer.received();
    technician.does(click(LEFT, (400, 400)));
    technician.types("contraseña");
    assert_eq!(computer.received(), Vec::<&str>::new());
    computer.x.destroy_window(cover).unwrap();
    computer.x.sync().unwrap();
    computer.picture(0);
}

#[test]
fn a_locker_is_noticed_by_its_name_or_for_having_none() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    computer.share_monitor("Pantalla 1");
    computer.picture(0);
    let (x, root) = (&computer.x, computer.root);
    x.composite_query_version(0, 4).unwrap().reply().unwrap();
    // Desktops with effects paint in it. It is over all the others and in no list.
    let overlay = x.composite_get_overlay_window(root).unwrap();
    let overlay = overlay.reply().unwrap().overlay_win;
    let whole = EVERYTHING;
    let inside = |edge: u32| Rect {
        x: edge as i32,
        y: edge as i32,
        width: whole.width - 2 * edge,
        height: whole.height - 2 * edge,
    };
    // The second is higher than any that can exist: the program that opened it has finished.
    let (known, gone) = (1, 0x7FFF_FFF0);
    for (parent, place, pid, name, locks) in [
        (root, whole, known, "", false),
        (root, whole, known, "i3lock", true),
        (root, whole, gone, "", true),
        // Some leave an edge, so that desktops with effects go on painting.
        (root, inside(2), known, "XSecureLock", true),
        (root, inside(2), gone, "", false),
        (root, inside(60), known, "i3lock", false),
        (overlay, whole, known, "", false),
        (overlay, whole, known, "xsecurelock", true),
        (overlay, inside(2), known, "xsecurelock", true),
        (overlay, whole, gone, "", true),
    ] {
        for property in [AtomEnum::WM_CLASS, AtomEnum::WM_NAME] {
            let cover = computer.notice_in(parent, place, pid);
            let kind = AtomEnum::STRING;
            x.change_property8(PropMode::REPLACE, cover, property, kind, name.as_bytes())
                .unwrap();
            x.sync().unwrap();
            if locks {
                until(name, || computer.frame(0).kind == 3);
            } else {
                thread::sleep(Duration::from_millis(700));
                assert_ne!(computer.frame(0).kind, 3, "{name} {place:?}");
            }
            x.destroy_window(cover).unwrap();
            x.sync().unwrap();
            computer.picture(0);
        }
    }
    // The one of the desktop with effects is always there, and nobody could work if it counted.
    let cover = computer.notice_in(overlay, whole, gone);
    until("a pause", || computer.frame(0).kind == 3);
    x.set_selection_owner(cover, computer.atom("_NET_WM_CM_S0"), x11rb::CURRENT_TIME)
        .unwrap();
    x.sync().unwrap();
    computer.picture(0);
}

#[test]
fn real_lockers_are_noticed_and_a_compositor_is_not_one() {
    let Some(mut computer) = Computer::with_two_monitors() else {
        return;
    };
    computer.share_monitor("Pantalla 1");
    let mut effects = Command::new("picom");
    effects.args(["--backend", "xrender", "--config", "/dev/null"]);
    let effects = run(&mut effects).expect("picom is not installed");
    computer.running.push(effects);
    let effects = computer.atom("_NET_WM_CM_S0");
    until("a desktop with effects", || {
        let owner = computer.x.get_selection_owner(effects).unwrap();
        owner.reply().unwrap().owner != 0
    });
    thread::sleep(Duration::from_secs(1));
    assert_ne!(computer.frame(0).kind, 3);
    for program in ["i3lock", "xsecurelock"] {
        let mut locker = Command::new(program);
        // Without the window it leaves below the desktop, only the one above.
        locker.env("XSECURELOCK_COMPOSITE_OBSCURER", "0");
        locker.stdout(Stdio::null()).process_group(0);
        let mut locker = run(&mut locker).expect(program);
        until(program, || computer.frame(0).kind == 3);
        // i3lock is already another process. The one the server knows has finished.
        // SAFETY: only finishes what was started above.
        unsafe { libc::kill(-(locker.id() as i32), libc::SIGTERM) };
        let _ = locker.wait();
        computer.picture(0);
    }
}

#[test]
fn losing_sight_of_the_screen_is_not_an_open_session() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    computer.share_monitor("Pantalla 1");
    computer.picture(0);
    // The connection that looks for lockers is the last one that this process opened.
    let everybody = [ClientIdSpec {
        client: 0,
        mask: ClientIdMask::LOCAL_CLIENT_PID,
    }];
    let clients = computer.x.res_query_client_ids(&everybody).unwrap();
    let clients = clients.reply().unwrap().ids;
    let ours = clients.iter().filter(|c| c.value == [std::process::id()]);
    let last = ours.map(|c| c.spec.client).max().unwrap();
    let cover = computer.notice(EVERYTHING);
    let class = AtomEnum::WM_CLASS;
    let name = b"i3lock\0i3lock\0";
    let set = |window| {
        let kind = AtomEnum::STRING;
        let change = PropMode::REPLACE;
        computer
            .x
            .change_property8(change, window, class, kind, name)
            .unwrap();
        computer.x.sync().unwrap();
    };
    computer.x.kill_client(last).unwrap();
    set(cover);
    until("a pause", || computer.frame(0).kind == 3);
    thread::sleep(Duration::from_secs(1));
    assert_eq!(computer.frame(0).kind, 3);
    // It is looking again, so it also notices the end.
    computer.x.destroy_window(cover).unwrap();
    computer.x.sync().unwrap();
    computer.picture(0);
}

#[test]
fn copied_text_goes_both_ways_and_stays() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    let engine = computer.engine.clone();
    computer.share_monitor("Pantalla 1");
    let denied = Err("Permission ended".into());
    assert_eq!(engine.clipboard_read(SESSION, CONTROL), denied);
    engine.grant_clipboard(true, SESSION, CONTROL).unwrap();
    let empty = Err("No text in clipboard".into());
    assert_eq!(engine.clipboard_read(SESSION, CONTROL), empty);

    engine
        .clipboard_write(SESSION, CONTROL, "¡Ñandú! 😀\nsegunda línea".into())
        .unwrap();
    assert_eq!(selection("clipboard"), "¡Ñandú! 😀\nsegunda línea");
    engine.revoke_clipboard(SESSION);
    engine.end_share(SESSION);
    assert_eq!(selection("clipboard"), "¡Ñandú! 😀\nsegunda línea");

    computer.share_monitor("Pantalla 1");
    engine.grant_clipboard(true, SESSION, CONTROL).unwrap();
    let _program = computer.another_copies("de otro programa");
    let read = engine.clipboard_read(SESSION, CONTROL);
    assert_eq!(read.as_deref(), Ok("de otro programa"));
}

#[test]
fn a_long_text_is_copied_whole_or_not_at_all() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    let engine = &computer.engine;
    computer.share_monitor("Pantalla 1");
    engine.grant_clipboard(true, SESSION, CONTROL).unwrap();
    let long = "Línea de un registro: 5 €, «ñandú»\n".repeat(2_000);
    let longest: String = long.chars().take(64_000).collect();
    let longer: String = long.chars().take(64_001).collect();
    let refused = Err("Text too long".to_owned());

    let write = |text: &str| engine.clipboard_write(SESSION, CONTROL, text.into());
    write(&longest).unwrap();
    assert!(selection("clipboard") == longest);
    assert_eq!(write(&longer), refused.clone().map(|_: String| ()));
    assert!(selection("clipboard") == longest);

    let program = computer.another_copies(&longer);
    assert_eq!(engine.clipboard_read(SESSION, CONTROL), refused);
    drop(program);
    // So long that it arrives in pieces.
    let program = computer.another_copies(&long.repeat(40));
    assert_eq!(engine.clipboard_read(SESSION, CONTROL), refused);
    drop(program);
    let _program = computer.another_copies(&longest);
    // As often as the page asks after a copy.
    for _ in 0..15 {
        assert!(engine.clipboard_read(SESSION, CONTROL).unwrap() == longest);
    }
}

#[test]
fn a_program_that_keeps_its_text_to_itself_stops_nobody() {
    let Some(computer) = Computer::with_two_monitors() else {
        return;
    };
    let engine = computer.engine.clone();
    computer.share_monitor("Pantalla 1");
    engine.grant_clipboard(true, SESSION, CONTROL).unwrap();
    let technician = computer.control();
    let program = computer.another_copies("cuando pueda");
    program.signal(libc::SIGSTOP);
    let reading = thread::spawn(move || {
        let began = Instant::now();
        (engine.clipboard_read(SESSION, CONTROL), began.elapsed())
    });
    thread::sleep(Duration::from_millis(100));
    let began = Instant::now();
    for step in 0..20 {
        technician.does(go(LEFT, (100 + step, 100)));
    }
    computer.picture(0);
    assert!(began.elapsed() < Duration::from_millis(700));
    assert!(!reading.is_finished());
    let (read, waited) = reading.join().unwrap();
    assert_eq!(read, Err("Clipboard unavailable".into()));
    assert!(waited < Duration::from_millis(1500), "{waited:?}");
    program.signal(libc::SIGCONT);
    until("the text", || {
        computer.engine.clipboard_read(SESSION, CONTROL).as_deref() == Ok("cuando pueda")
    });
}

/// Seconds of processor this program has used.
fn processor() -> f64 {
    let mut used = std::mem::MaybeUninit::uninit();
    // SAFETY: the system fills it in.
    let used = unsafe {
        libc::getrusage(libc::RUSAGE_SELF, used.as_mut_ptr());
        used.assume_init()
    };
    let seconds = |time: libc::timeval| time.tv_sec as f64 + time.tv_usec as f64 / 1e6;
    seconds(used.ru_utime) + seconds(used.ru_stime)
}

/// `cargo test --release --test x11 -- --ignored --nocapture measure`, with another size in
/// `LUME_SCREEN` if wanted.
#[test]
#[ignore = "only to measure"]
fn measure() {
    let screen = std::env::var("LUME_SCREEN").unwrap_or("1920x1080x24".into());
    let Some(mut computer) = Computer::start(&screen) else {
        return;
    };
    // Pages of letters that change completely, like a person scrolling a document.
    let pages = "echo ready > $OUT; while sleep 0.02; do n=$((n+1)); \
        for i in $(seq 82); do printf '\\033[4%dm%d línea %d de un documento con bastante texto ' \
        $(((n+i)%8)) $n $i; printf '%0220d\\n' $((n*i)); done; done";
    let size = computer.x.get_geometry(computer.root).unwrap();
    let size = size.reply().unwrap();
    // Letters of 6 by 13.
    let geometry = format!("{}x{}+0+0", size.width / 6 - 4, size.height / 13 - 1);
    computer.terminal(&geometry, pages);
    computer.share_monitor("Pantalla 1");
    let mut terminal = computer.running.pop().unwrap();
    common::measure(&computer, processor, || {
        terminal.kill().unwrap();
        terminal.wait().unwrap();
    });
}
