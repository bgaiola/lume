//! What the tests of every system share: somebody who looks at the pictures and acts on them.
pub mod browser;
#[cfg(not(target_os = "linux"))]
pub mod monitor;

use lume_engine::{Button, Engine, ManualInput, Modifier, Rect};
use std::{
    env, fs,
    path::PathBuf,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

pub const SESSION: &str = "11111111-1111-4111-8111-111111111111";
pub const CONTROL: &str = "22222222-2222-4222-8222-222222222222";

pub fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let limit = Instant::now() + Duration::from_secs(10);
    while !ready() {
        assert!(Instant::now() < limit, "Never happened: {what}");
        thread::sleep(Duration::from_millis(10));
    }
}

/// Something could not be tried. Where everything has to be there, that is a failure.
#[cfg(not(target_os = "linux"))]
pub fn skipped(why: &str) {
    println!("SKIPPED: {why}");
    assert!(env::var_os("LUME_REQUIRE_DISPLAY").is_none(), "{why}");
}

pub struct Viewer {
    pub engine: Arc<Engine>,
}
impl Viewer {
    /// `owner`: whose windows are the ones of Lume.
    pub fn new(owner: u32) -> Self {
        Self {
            engine: Arc::new(Engine::new(owner)),
        }
    }

    pub fn share_monitor(&self, title: &str) -> u32 {
        let monitors = self.engine.share_displays().unwrap();
        let monitor = monitors.iter().find(|m| m.title.starts_with(title));
        let id = monitor.expect("the monitor").id;
        self.engine.begin_display_share(true, SESSION, id).unwrap();
        id
    }
    pub fn control(&self) -> Technician {
        self.calm();
        self.control_in_motion()
    }
    /// The same when something never stops moving.
    pub fn control_in_motion(&self) -> Technician {
        self.engine.grant_control(true, SESSION, CONTROL).unwrap();
        self.look()
    }
    /// Once the window manager has finished: what is aimed at a picture that is no longer there is ignored.
    pub fn technician(&self) -> Technician {
        self.calm();
        self.look()
    }
    fn look(&self) -> Technician {
        let frame = self.picture(0);
        Technician {
            engine: self.engine.clone(),
            generation: frame.generation,
        }
    }

    /// With the patience of the page, because a computer can be busy opening something.
    pub fn frame(&self, after: u32) -> Frame {
        let limit = Instant::now() + Duration::from_secs(10);
        loop {
            match self.engine.share_frame(SESSION, after) {
                Ok(bytes) => return Frame::read(&bytes),
                Err(why) => assert!(
                    why.starts_with("Capture interrupted") && Instant::now() < limit,
                    "{why}"
                ),
            }
            thread::sleep(Duration::from_millis(350));
        }
    }
    /// The next picture.
    pub fn picture(&self, mut after: u32) -> Frame {
        let limit = Instant::now() + Duration::from_secs(5);
        loop {
            let frame = self.frame(after);
            if frame.kind == 1 {
                return frame;
            }
            after = frame.version;
            assert!(Instant::now() < limit, "No picture");
        }
    }
    /// Reads until nothing more changes, and gives the number of the last thing.
    pub fn calm(&self) -> u32 {
        let limit = Instant::now() + Duration::from_secs(10);
        let mut after = 0;
        loop {
            let frame = self.frame(after);
            if frame.kind == 2 && frame.version == after {
                return after;
            }
            after = frame.version;
            assert!(Instant::now() < limit, "It never stops moving");
        }
    }
    /// Leaves a picture of the monitor for whoever reads the results of these tests.
    pub fn photograph(&self, name: &str) {
        if let Some(folder) = env::var_os("LUME_TEST_PICTURES").map(PathBuf::from) {
            self.share_monitor("Monitor 1");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(format!("{name}.jpg")), self.picture(0).jpeg).unwrap();
        }
    }
}

pub struct Frame {
    pub kind: u8,
    pub version: u32,
    pub pointer: (f32, f32),
    pub generation: u32,
    pub jpeg: Vec<u8>,
}
impl Frame {
    pub fn read(bytes: &[u8]) -> Self {
        let four = |at: usize| bytes[at..at + 4].try_into().unwrap();
        Self {
            kind: bytes[0],
            version: u32::from_le_bytes(four(1)),
            pointer: (f32::from_le_bytes(four(5)), f32::from_le_bytes(four(9))),
            generation: u32::from_le_bytes(four(13)),
            jpeg: bytes[17..].to_vec(),
        }
    }
    pub fn size(&self) -> (u32, u32) {
        let mut decoder = jpeg_decoder::Decoder::new(self.jpeg.as_slice());
        decoder.read_info().unwrap();
        let info = decoder.info().unwrap();
        (info.width.into(), info.height.into())
    }
    pub fn has(&self, (x, y): (u32, u32), colour: u32) -> bool {
        let mut decoder = jpeg_decoder::Decoder::new(self.jpeg.as_slice());
        let pixels = decoder.decode().unwrap();
        let at = ((y * self.size().0 + x) * 3) as usize;
        let expected = colour.to_be_bytes();
        let near = |(a, b): (&u8, &u8)| a.abs_diff(*b) < 12;
        pixels[at..at + 3].iter().zip(&expected[1..]).all(near)
    }
}

/// Acts looking at the picture there was when it began.
pub struct Technician {
    engine: Arc<Engine>,
    pub generation: u32,
}
impl Technician {
    pub fn act(&self, action: &ManualInput) -> Result<(), String> {
        self.engine
            .manual_input(SESSION, CONTROL, self.generation, action)
    }
    pub fn does(&self, action: ManualInput) {
        self.act(&action).unwrap();
    }
    /// What is written while the window of Lume has the keyboard goes nowhere, and whoever writes it is told.
    pub fn is_told_that_lume_is_in_front(&self) {
        for action in [press_key("Enter"), press_key("F5"), write_text("sí")] {
            let told = self.act(&action);
            assert_eq!(told, Err("Lume in front".into()), "{action:?}");
        }
    }
    /// The same when the window in front may still be changing.
    pub fn tries(&self, action: ManualInput) {
        let told = self.act(&action);
        let lume = Err("Lume in front".into());
        assert!(told == Ok(()) || told == lume, "{told:?}");
    }
    pub fn presses(&self, key: &str, modifiers: &[Modifier]) {
        self.does(ManualInput::Press {
            key: key.into(),
            modifiers: modifiers.into(),
        });
    }
    pub fn types(&self, text: &str) {
        self.does(ManualInput::Text { text: text.into() });
    }
}

pub fn press_key(key: &str) -> ManualInput {
    ManualInput::Press {
        key: key.into(),
        modifiers: Vec::new(),
    }
}
pub fn write_text(text: &str) -> ManualInput {
    ManualInput::Text { text: text.into() }
}

/// A place of the screen as a fraction of a monitor.
pub fn within(area: Rect, (x, y): (i32, i32)) -> (f64, f64) {
    let along =
        |start: i32, length: u32, value: i32| f64::from(value - start) / f64::from(length - 1);
    (along(area.x, area.width, x), along(area.y, area.height, y))
}
pub fn click(area: Rect, place: (i32, i32)) -> ManualInput {
    let (x, y) = within(area, place);
    let button = Button::Left;
    ManualInput::Click { x, y, button }
}
pub fn go(area: Rect, place: (i32, i32)) -> ManualInput {
    let (x, y) = within(area, place);
    ManualInput::Move { x, y }
}
pub fn down(area: Rect, place: (i32, i32), modifiers: &[Modifier]) -> ManualInput {
    let (x, y) = within(area, place);
    ManualInput::Down {
        x,
        y,
        button: Button::Left,
        modifiers: modifiers.into(),
    }
}
pub fn up(area: Rect, place: (i32, i32)) -> ManualInput {
    let (x, y) = within(area, place);
    let button = Button::Left;
    ManualInput::Up { x, y, button }
}
pub fn wheel(area: Rect, place: (i32, i32), dx: i32, dy: i32) -> ManualInput {
    let (x, y) = within(area, place);
    ManualInput::Wheel {
        x,
        y,
        dx,
        dy,
        modifiers: Vec::new(),
    }
}

/// Prints what it costs to follow a screen that changes all the time, and then one that is still.
/// `processor`: the seconds of it that this program has used.
pub fn measure(viewer: &Viewer, processor: fn() -> f64, stop_painting: impl FnOnce()) {
    const TIME: Duration = Duration::from_secs(8);
    let share = |used: f64, seconds: f64| (processor() - used) / seconds * 100.0;
    let mut last = viewer.picture(0);
    println!("Seen as {:?}", last.size());
    let (began, used) = (Instant::now(), processor());
    let (mut pictures, mut bytes) = (0, 0);
    while began.elapsed() < TIME {
        last = viewer.frame(last.version);
        if last.kind == 1 {
            pictures += 1;
            bytes += last.jpeg.len();
        }
    }
    let seconds = began.elapsed().as_secs_f64();
    println!(
        "Moving: {:.1} pictures a second, {:.0} % of one processor, {} KiB each",
        f64::from(pictures) / seconds,
        share(used, seconds),
        bytes / pictures.max(1) as usize / 1024,
    );

    stop_painting();
    let mut after = viewer.calm();
    let (began, used) = (Instant::now(), processor());
    let mut answers = 0;
    while began.elapsed() < TIME {
        after = viewer.frame(after).version;
        answers += 1;
    }
    let seconds = began.elapsed().as_secs_f64();
    println!(
        "Still: {:.1} answers a second, {:.1} % of one processor",
        f64::from(answers) / seconds,
        share(used, seconds),
    );
}
