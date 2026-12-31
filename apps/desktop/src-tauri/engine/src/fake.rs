//! A pretend computer with two monitors and a window, to try what no real one lets us try at will.
use crate::{
    action::{Held, Key, ManualInput, Step},
    desktop::*,
    share::Permit,
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, Sender},
        Mutex,
    },
    time::{Duration, Instant},
};

pub(crate) const LEFT: u32 = 11;
pub(crate) const RIGHT: u32 = 22;
pub(crate) const WINDOW: u32 = 33;
/// Windows that can have the keyboard: one of another program, and the one of Lume.
pub(crate) const NOTES: Target = Target(7);
pub(crate) const LUME: Target = Target(99);

pub(crate) struct World {
    pub monitors: Vec<Monitor>,
    pub windows: Vec<OpenWindow>,
    pub sight: Option<Sight>,
    pub pointer: Option<(i32, i32)>,
    /// Everything is painted with it. Changing it is changing the picture.
    pub colour: u8,
    /// What reached the mouse and the keyboard.
    pub log: Vec<String>,
    pub grabs: usize,
    /// The driver paints without saying so.
    pub silent: bool,
    /// It cannot tell, so it always says that something changed.
    pub unsure: bool,
    pub broken: Option<Lost>,
    /// It takes the whole screen.
    pub front: Target,
    /// What Tab or a button put in front, and how long it takes.
    pub next: Option<(Target, Duration)>,
    coming: Option<(Target, Instant)>,
}
impl World {
    fn front(&mut self) -> Target {
        if let Some((front, when)) = self.coming {
            if Instant::now() >= when {
                (self.front, self.coming) = (front, None);
            }
        }
        self.front
    }
    /// Somebody did what changes the window in front.
    fn stir(&mut self) {
        let after = |(front, time)| (front, Instant::now() + time);
        self.coming = self.next.take().map(after);
    }
}

pub(crate) struct Fake {
    pub world: Mutex<World>,
    /// The system is on its own screen and nothing can be let go.
    pub locked: AtomicBool,
    /// When present, another program takes its time to answer: tells when it was asked and waits.
    pub slow: Mutex<Option<(Sender<()>, Receiver<()>)>>,
}

impl Default for Fake {
    fn default() -> Self {
        let monitor = |id, x, width, height, name: &str| Monitor {
            id,
            name: name.into(),
            bounds: Rect {
                x,
                y: 0,
                width,
                height,
            },
            primary: x == 0,
        };
        Self {
            world: Mutex::new(World {
                monitors: vec![
                    monitor(LEFT, 0, 64, 40, "Dell U2720Q "),
                    monitor(RIGHT, 64, 100, 50, ""),
                ],
                windows: vec![OpenWindow {
                    id: WINDOW,
                    pid: 7,
                    title: "Notas".into(),
                    app: "notas".into(),
                    bounds: Rect {
                        x: 10,
                        y: 10,
                        width: 20,
                        height: 20,
                    },
                }],
                sight: None,
                pointer: None,
                colour: 0,
                log: Vec::new(),
                grabs: 0,
                silent: false,
                unsure: false,
                broken: None,
                front: NOTES,
                next: None,
                coming: None,
            }),
            locked: AtomicBool::new(false),
            slow: Mutex::new(None),
        }
    }
}

impl Fake {
    pub fn log(&self) -> Vec<String> {
        std::mem::take(&mut self.world.lock().unwrap().log)
    }
    fn bounds(&self, source: Source) -> Option<Rect> {
        let world = self.world.lock().unwrap();
        match source {
            Source::Display { id } => world.monitors.iter().find(|m| m.id == id).map(|m| m.bounds),
            Source::Window { id, .. } => {
                world.windows.iter().find(|w| w.id == id).map(|w| w.bounds)
            }
        }
    }
}

struct Eye {
    fake: std::sync::Arc<Fake>,
    source: Source,
    colour: Option<u8>,
}

/// The engine shares the desktop between threads, and so does the capture here.
pub(crate) struct Handle(pub std::sync::Arc<Fake>);

impl Desktop for Handle {
    fn monitors(&self) -> Result<Vec<Monitor>, String> {
        Ok(self.0.world.lock().unwrap().monitors.clone())
    }
    fn windows(&self) -> Result<Vec<OpenWindow>, String> {
        Ok(self.0.world.lock().unwrap().windows.clone())
    }
    fn may_show(&self, _: bool) -> Result<(), String> {
        Ok(())
    }
    fn may_act(&self, _: bool) -> Result<(), String> {
        Ok(())
    }
    fn capture(&self, source: Source) -> Result<Box<dyn Capture>, Lost> {
        Ok(Box::new(Eye {
            fake: self.0.clone(),
            source,
            colour: None,
        }))
    }

    fn target(&self, _point: Option<(i32, i32)>) -> Option<Target> {
        Some(self.0.world.lock().unwrap().front())
    }

    fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal> {
        let front = self.0.world.lock().unwrap().front();
        if front == LUME && !action.lets_go() {
            return Err(if action.uses_keyboard() {
                LUME_IN_FRONT.into()
            } else {
                Refusal::Ignored
            });
        }
        let bounds = self.0.bounds(aim.source).ok_or(Refusal::Ignored)?;
        if bounds.size() != aim.size {
            return Err(Refusal::Ignored);
        }
        let point = match action.point() {
            Some(point) => Some(bounds.at(point)?),
            None => None,
        };
        if let Some((asked, answer)) = self.0.slow.lock().unwrap().take() {
            asked.send(()).unwrap();
            answer.recv().unwrap();
        }
        let goal = Goal {
            keyboard: Some(front),
            pointer: point.map(|point| (point, front)),
        };
        if let Some(text) = action.text() {
            return permit.send(goal, &[], || {
                let mut world = self.0.world.lock().unwrap();
                world.log.push(format!("{text:?}"));
                if text.contains(['\n', '\t']) {
                    world.stir();
                }
                Ok(())
            });
        }
        permit.post(goal, None, |steps| {
            let mut world = self.0.world.lock().unwrap();
            let changes = |step: &Step| {
                matches!(
                    step,
                    Step::Key(Key::Named("Tab"), true) | Step::Button(_, true)
                )
            };
            if steps.iter().any(changes) {
                world.stir();
            }
            for step in steps {
                let line = match step {
                    Step::Point => format!("{:?}", point.unwrap()),
                    Step::Button(button, down) => sign(*down, button),
                    Step::Modifier(modifier, down) => sign(*down, modifier),
                    Step::Wheel(dx, dy) => format!("wheel {dx} {dy}"),
                    Step::Key(Key::Character('!'), true) => {
                        return Err("Keyboard unavailable".into())
                    }
                    Step::Key(key, down) => sign(*down, key),
                };
                world.log.push(line);
            }
            Ok(())
        })
    }

    fn give_way(&self, _: Source) {
        self.0.world.lock().unwrap().front = NOTES;
    }

    fn let_go(&self, held: &Held) -> bool {
        if self.0.locked.load(Ordering::SeqCst) {
            return false;
        }
        let mut world = self.0.world.lock().unwrap();
        for button in &held.buttons {
            world.log.push(sign(false, button));
        }
        for modifier in &held.modifiers {
            world.log.push(sign(false, modifier));
        }
        true
    }
}
fn sign(down: bool, what: &impl std::fmt::Debug) -> String {
    format!("{}{what:?}", if down { '+' } else { '-' })
}

impl Capture for Eye {
    fn look(&mut self) -> Result<Sight, Lost> {
        let bounds = self.fake.bounds(self.source);
        let mut world = self.fake.world.lock().unwrap();
        if let Some(broken) = world.broken.take() {
            return Err(broken);
        }
        if let Some(sight) = world.sight {
            return Ok(sight);
        }
        match bounds {
            Some(bounds) => Ok(Sight::Visible {
                bounds,
                pointer: world.pointer,
            }),
            None => Err(Lost::Ended("Monitor disconnected".into())),
        }
    }
    fn changed(&mut self) -> bool {
        let world = self.fake.world.lock().unwrap();
        world.unsure || (!world.silent && self.colour != Some(world.colour))
    }
    fn grab(&mut self, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
        let bounds = self.fake.bounds(self.source).ok_or("Gone")?;
        let colour = {
            let mut world = self.fake.world.lock().unwrap();
            world.grabs += 1;
            world.colour
        };
        self.colour = Some(colour);
        let (width, height) = (bounds.width as usize, bounds.height as usize);
        receive(Pixels {
            width,
            height,
            stride: width * 4,
            data: &vec![colour; width * height * 4],
        });
        Ok(())
    }
}
