//! One share: what the customer shows, who may act on it and what is pressed meanwhile.
//!
//! Everything is behind one lock that is only held for an instant. Whoever wants to stop never waits
//! for a slow capture nor for another program.
use crate::{
    action::{touched, Held, Key, ManualInput, Step, Stroke},
    desktop::{Aim, Desktop, Goal, Rect, Refusal, Sight, Source, Target},
    shortcuts::Platform,
};
use std::{
    collections::HashSet,
    sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

/// More pictures and movements a second than this cannot be seen.
pub(crate) const PACE: Duration = Duration::from_millis(33);
/// How long whoever asks waits for something new.
const WAIT: Duration = Duration::from_millis(250);
/// After this, the last picture no longer tells what is on the screen.
const STALLED: Duration = Duration::from_millis(1_500);
/// A button nobody moves was left behind by a connection that was cut.
const FORGOTTEN: Duration = Duration::from_secs(10);
const TEND: Duration = Duration::from_millis(250);
/// How long another window can take to come to the front. Nobody types or clicks faster than that.
const SETTLE: Duration = Duration::from_millis(30);

const PAUSED: u8 = 0;
const PICTURE: u8 = 1;
const SAME: u8 = 2;
const SECURE: u8 = 3;

pub(crate) struct Share {
    pub session: String,
    pub desktop: Arc<dyn Desktop>,
    state: Mutex<State>,
    news: Condvar,
    /// Actions are carried out one by one. Keeps when the last one ended, if it was one of those that can
    /// put another window in front.
    turn: Mutex<Option<Instant>>,
}

struct State {
    source: Source,
    /// The monitors the customer has shown. Each one took a click in Lume's window.
    shown: HashSet<u32>,
    /// Where it was seen last.
    area: Rect,
    /// Why it finished.
    over: Option<String>,
    /// Grows each time the customer changes the monitor.
    changes: u32,
    /// Grows when what is on screen stops being what earlier actions were aimed at.
    generation: u32,
    /// Grows with each thing worth telling: a picture, a movement of the pointer, a pause.
    version: u32,
    picture: Option<Picture>,
    /// Size of the source in the last picture.
    size: Option<(u32, u32)>,
    pointer: Option<(f32, f32)>,
    /// Kind of answer while there is nothing to show.
    pause: Option<u8>,
    /// Last time the capture was seen working.
    beat: Instant,
    trouble: String,
    control: Option<Control>,
    clipboard: Option<String>,
    /// What the system did not let go of yet, because it was on its own secure screen.
    stuck: Held,
    tended: bool,
}
struct Picture {
    jpeg: Vec<u8>,
    version: u32,
    taken: bool,
}
struct Control {
    id: String,
    held: Held,
    used: Instant,
}

impl Share {
    pub fn new(
        desktop: Arc<dyn Desktop>,
        session: String,
        source: Source,
        area: Rect,
    ) -> Arc<Self> {
        Arc::new(Self {
            session,
            desktop,
            state: Mutex::new(State {
                source,
                shown: source.display().into_iter().collect(),
                area,
                over: None,
                changes: 0,
                generation: 1,
                version: 1,
                picture: None,
                size: None,
                pointer: None,
                pause: None,
                beat: Instant::now(),
                trouble: String::new(),
                control: None,
                clipboard: None,
                stuck: Held::default(),
                tended: false,
            }),
            news: Condvar::new(),
            turn: Mutex::default(),
        })
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        // Stopping has to work even after a failure in another thread.
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn wait<'a>(&self, state: MutexGuard<'a, State>, limit: Duration) -> MutexGuard<'a, State> {
        self.news
            .wait_timeout(state, limit)
            .unwrap_or_else(PoisonError::into_inner)
            .0
    }
    fn running(&self) -> Result<MutexGuard<'_, State>, String> {
        let state = self.lock();
        match &state.over {
            None => Ok(state),
            Some(why) => Err(format!("Session ended: {why}")),
        }
    }

    pub fn is_controlled(&self) -> bool {
        self.lock().control.is_some()
    }
    pub fn source(&self) -> Source {
        self.lock().source
    }
    pub fn area(&self) -> Rect {
        self.lock().area
    }
    pub fn has_shown(&self, display: u32) -> bool {
        self.lock().shown.contains(&display)
    }

    /// Kind, version, pointer, generation and, for a picture, its JPEG. Waits for something newer
    /// than `after`, or a moment if there is nothing.
    pub fn frame(&self, after: u32) -> Result<Vec<u8>, String> {
        let deadline = Instant::now() + WAIT;
        let mut state = self.running()?;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if state.beat.elapsed() > STALLED {
                return Err(format!("Capture interrupted: {}", state.trouble));
            }
            let news = state.version > after;
            if let Some(kind) = state.pause {
                if news || left.is_zero() {
                    return Ok(state.answer(kind));
                }
            } else if state.picture.as_ref().is_some_and(|p| p.version > after) {
                let answer = state.answer(PICTURE);
                state.picture.as_mut().expect("just seen").taken = true;
                self.news.notify_all();
                return Ok(answer);
            } else if left.is_zero() || (news && state.picture.is_some()) {
                return Ok(state.answer(SAME));
            }
            drop(self.wait(state, left));
            state = self.running()?;
        }
    }

    /// The monitor the customer now wants to show. Nobody loses their permission.
    pub fn change(&self, source: Source, area: Rect) -> Result<(), String> {
        let mut state = self.running()?;
        self.let_go(&mut state);
        state.source = source;
        state.shown.extend(source.display());
        state.area = area;
        state.changes += 1;
        state.version += 1;
        state.forget();
        state.beat = Instant::now();
        self.news.notify_all();
        Ok(())
    }

    pub fn end(&self, why: &str) {
        let mut state = self.lock();
        if state.over.is_none() {
            state.over = Some(why.into());
        }
        self.let_go(&mut state);
        state.control = None;
        state.clipboard = None;
        state.forget();
        self.news.notify_all();
    }

    pub fn grant_control(self: &Arc<Self>, id: String) -> Result<(), String> {
        let mut state = self.running()?;
        self.let_go(&mut state);
        state.control = Some(Control {
            id,
            held: Held::default(),
            used: Instant::now(),
        });
        if !state.tended {
            state.tended = true;
            let share = self.clone();
            thread::spawn(move || {
                while share.tend(Instant::now()) {
                    thread::sleep(TEND);
                }
            });
        }
        Ok(())
    }
    pub fn revoke_control(&self) {
        let mut state = self.lock();
        self.let_go(&mut state);
        state.control = None;
    }

    pub fn grant_clipboard(&self, id: String) -> Result<(), String> {
        self.running()?.clipboard = Some(id);
        Ok(())
    }
    pub fn revoke_clipboard(&self) {
        self.lock().clipboard = None;
    }
    pub fn may_use_clipboard(&self, id: &str) -> Result<(), String> {
        if self.running()?.clipboard.as_deref() == Some(id) {
            Ok(())
        } else {
            Err("Permission ended".into())
        }
    }

    /// Lets go of what is pressed. The lock is held, so nothing can be pressed meanwhile.
    fn let_go(&self, state: &mut State) {
        let mut held = std::mem::take(&mut state.stuck);
        if let Some(control) = &mut state.control {
            held.add(&std::mem::take(&mut control.held));
        }
        if !held.is_empty() && !self.desktop.let_go(&held) {
            state.stuck = held;
        }
    }

    /// Looks after what is pressed. False when there is nothing left to look after.
    fn tend(&self, now: Instant) -> bool {
        let mut state = self.lock();
        let forgotten = state.control.as_ref().is_some_and(|control| {
            !control.held.is_empty() && now.saturating_duration_since(control.used) >= FORGOTTEN
        });
        if forgotten || !state.stuck.is_empty() {
            self.let_go(&mut state);
        }
        state.tended = state.control.is_some() || !state.stuck.is_empty();
        state.tended
    }

    pub fn act(&self, id: &str, generation: u32, action: &ManualInput) -> Result<(), String> {
        action.check()?;
        let mut stirred = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let permit = Permit {
            share: self,
            id,
            generation,
            action,
        };
        let outcome = permit.aim().and_then(|(aim, stirs)| {
            if let Some(ended) = stirred.filter(|_| action.presses()) {
                // Otherwise it would be for whatever was in front before.
                thread::sleep(SETTLE.saturating_sub(ended.elapsed()));
            }
            let outcome = self.desktop.act(aim, action, &permit);
            if stirs {
                *stirred = Some(Instant::now());
            }
            outcome
        });
        match outcome {
            Ok(()) | Err(Refusal::Ignored) => Ok(()),
            Err(Refusal::Failed(why)) => Err(why),
        }
    }
}

/// The side of the thread that captures.
impl Share {
    /// What to capture, and the number of the change that chose it.
    pub fn assignment(&self) -> Option<(u32, Source)> {
        let state = self.running().ok()?;
        Some((state.changes, state.source))
    }

    /// Tells what there is to see. Answers whether another picture is wanted, or nothing when this is
    /// no longer what has to be captured.
    pub fn see(&self, change: u32, sight: &Sight) -> Option<bool> {
        let mut state = self.running().ok()?;
        if state.changes != change {
            return None;
        }
        state.beat = Instant::now();
        let (pause, pointer) = match sight {
            Sight::Covered => (Some(PAUSED), None),
            Sight::Secure => (Some(SECURE), None),
            Sight::Visible { bounds, pointer } => {
                state.area = *bounds;
                (None, pointer.and_then(|p| bounds.fraction(p)))
            }
        };
        if state.pause != pause {
            if pause == Some(SECURE) {
                self.let_go(&mut state);
            }
            state.forget();
            state.pause = pause;
            state.version += 1;
            self.news.notify_all();
        }
        if state.pointer != pointer {
            state.pointer = pointer;
            state.version += 1;
            self.news.notify_all();
        }
        Some(state.picture.as_ref().is_none_or(|p| p.taken))
    }

    pub fn show(&self, change: u32, jpeg: Vec<u8>, bounds: &Rect) {
        let Ok(mut state) = self.running() else {
            return;
        };
        if state.changes != change || state.pause.is_some() {
            return;
        }
        if state.size.is_some_and(|size| size != bounds.size()) {
            state.generation += 1;
        }
        state.size = Some(bounds.size());
        state.version += 1;
        state.beat = Instant::now();
        state.picture = Some(Picture {
            jpeg,
            version: state.version,
            taken: false,
        });
        self.news.notify_all();
    }

    pub fn trouble(&self, why: String) {
        self.lock().trouble = why;
    }

    /// Waits until it is time to look again. With `ready_for`, also until the last picture is taken.
    pub fn rest(&self, change: u32, until: Instant, ready_for: bool) {
        let mut state = self.lock();
        while state.over.is_none() && state.changes == change {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() || (ready_for && state.picture.as_ref().is_none_or(|p| p.taken)) {
                return;
            }
            state = self.wait(state, left);
        }
    }
}

impl State {
    /// What was on screen is gone, and with it everything that was aimed at it.
    fn forget(&mut self) {
        self.generation += 1;
        self.picture = None;
        self.size = None;
        self.pause = None;
        self.pointer = None;
    }
    fn answer(&self, kind: u8) -> Vec<u8> {
        let jpeg = match &self.picture {
            Some(picture) if kind == PICTURE => picture.jpeg.as_slice(),
            _ => &[],
        };
        let (x, y) = self.pointer.unwrap_or((-1.0, -1.0));
        let mut bytes = Vec::with_capacity(17 + jpeg.len());
        bytes.push(kind);
        bytes.extend(self.version.to_le_bytes());
        bytes.extend(x.to_le_bytes());
        bytes.extend(y.to_le_bytes());
        bytes.extend(self.generation.to_le_bytes());
        bytes.extend(jpeg);
        bytes
    }
}

/// Lets one action through for as long as the customer allows it.
pub(crate) struct Permit<'a> {
    share: &'a Share,
    id: &'a str,
    generation: u32,
    action: &'a ManualInput,
}
impl Permit<'_> {
    fn state(&self) -> Result<MutexGuard<'_, State>, Refusal> {
        let state = self.share.running()?;
        if state.control.as_ref().is_none_or(|c| c.id != self.id) {
            return Err("Permission ended".into());
        }
        if !self.action.lets_go()
            && (state.pause.is_some()
                || state.size.is_none()
                || state.generation != self.generation)
        {
            return Err(Refusal::Ignored);
        }
        Ok(state)
    }

    /// What the action is aimed at, and whether it can put another window in front.
    fn aim(&self) -> Result<(Aim, bool), Refusal> {
        let state = self.state()?;
        let held = state.control.as_ref().map(|c| c.held.modifiers.as_slice());
        let aim = Aim {
            source: state.source,
            size: state.size.unwrap_or_default(),
        };
        Ok((aim, self.action.stirs(held.unwrap_or_default())))
    }

    pub fn is_pressing(&self) -> Result<bool, Refusal> {
        let state = self.state()?;
        let control = state.control.as_ref();
        Ok(control.is_some_and(|c| !c.held.buttons.is_empty()))
    }
    /// Whether this continues or ends a drag that began before. Nothing else may leave the window that is
    /// shared, even with a button held.
    pub fn continues_drag(&self) -> Result<bool, Refusal> {
        let action = self.action;
        let follows = matches!(action, ManualInput::Move { .. } | ManualInput::Up { .. });
        Ok(follows && self.is_pressing()?)
    }

    /// Whether the windows that would receive the action now are the ones that were found.
    fn stands(&self, goal: Goal) -> bool {
        let still = |found: Option<Target>, point| {
            found.is_some() && self.share.desktop.target(point) == found
        };
        let clicks = self.action.presses() && self.action.point().is_some();
        let (point, under) = goal.pointer.unzip();
        (!self.action.uses_keyboard() || still(goal.keyboard, None))
            && (!clicks || still(under, point))
    }

    /// The last check, with the keys that are about to be pressed. The customer who shares a single window
    /// has not allowed what the system does outside it.
    fn pass(&self, goal: Goal, strokes: &[Stroke]) -> Result<MutexGuard<'_, State>, Refusal> {
        let state = self.state()?;
        // Meanwhile another one may have come to the front, which could be the one of Lume.
        if !self.stands(goal) {
            return Err(Refusal::Ignored);
        }
        let held = state.control.as_ref().map(|c| c.held.modifiers.as_slice());
        let only_a_window = matches!(state.source, Source::Window { .. });
        if only_a_window
            && self
                .action
                .belongs_to_system(Platform::HERE, held.unwrap_or_default(), strokes)
        {
            return Err(Refusal::Ignored);
        }
        Ok(state)
    }

    /// Runs something quick while the permission cannot be taken away, if the action still goes where it
    /// was found to go. Waiting for another program in here would delay whoever wants to stop.
    pub fn send<T>(
        &self,
        goal: Goal,
        strokes: &[Stroke],
        quick: impl FnOnce() -> Result<T, Refusal>,
    ) -> Result<T, Refusal> {
        let mut state = self.pass(goal, strokes)?;
        if let Some(control) = &mut state.control {
            control.used = Instant::now();
        }
        quick()
    }

    /// The pause between two parts of a text, after the last key of the first one.
    pub fn rest(&self, last: Option<&Key>, breath: Duration) {
        thread::sleep(match last {
            Some(Key::Named(_)) => SETTLE,
            _ => breath,
        });
    }

    /// Carries out the steps of the action, with the key this keyboard has for it, and remembers what
    /// stays pressed.
    pub fn post(
        &self,
        goal: Goal,
        stroke: Option<Stroke>,
        quick: impl FnOnce(&[Step]) -> Result<(), Refusal>,
    ) -> Result<(), Refusal> {
        let mut state = self.pass(goal, stroke.as_slice())?;
        let control = state.control.as_mut().expect("checked above");
        control.used = Instant::now();
        let (steps, after) = self.action.steps(&control.held);
        if steps.is_empty() {
            return Ok(());
        }
        let outcome = quick(&steps);
        match outcome {
            Ok(()) => control.held = after,
            Err(Refusal::Ignored) => {}
            Err(Refusal::Failed(_)) => {
                // Perhaps half way, with the modifiers of a combination down.
                control.held.add(&touched(&steps, true));
                self.share.let_go(&mut state);
            }
        }
        outcome
    }
}
