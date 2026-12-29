//! What this Mac lets Lume do. The person can say yes to one thing and no to another, so each one has an
//! answer of its own, and only a click of theirs makes the system ask.
use super::screen::{self, Front};
use crate::desktop::{Rect, Refusal, Source};
use objc2::available;
use objc2_application_services::{
    kAXTrustedCheckOptionPrompt, AXError, AXIsProcessTrusted, AXIsProcessTrustedWithOptions,
    AXUIElement, AXValue, AXValueType,
};
use objc2_core_foundation::{
    CFBoolean, CFDictionary, CFRetained, CFString, CFType, CGPoint, CGRect, CGSize, Type,
};
use objc2_core_graphics::{
    CGPreflightPostEventAccess, CGPreflightScreenCaptureAccess, CGRequestPostEventAccess,
    CGRequestScreenCaptureAccess,
};
use std::{
    ffi::c_void,
    ptr::NonNull,
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

/// How long a program can take to say who has the keyboard, or what is under the pointer, with all its
/// answers together. Some need more than a second the first time. The technician goes on sending
/// meanwhile, and what waits its turn has a limit too.
pub(super) const PATIENCE: Duration = Duration::from_millis(1_500);
/// The same in the middle of a text. It can be busy with what it has just received, as the first time it
/// has to draw some letters, and what is left of the text would be lost.
pub(super) const DIGESTION: Duration = Duration::from_secs(5);
/// Before asking it again.
const PAUSE: Duration = Duration::from_millis(15);
/// One that has said nothing is left alone for a moment, and then it has to answer soon. Otherwise what is
/// done in it would hold up everything else.
const TRUCE: Duration = Duration::from_millis(300);
const DISTRUST: Duration = Duration::from_millis(100);

pub(super) fn may_show(ask: bool) -> Result<(), String> {
    if CGPreflightScreenCaptureAccess() || (ask && CGRequestScreenCaptureAccess()) {
        Ok(())
    } else {
        Err("Screen recording permission required".into())
    }
}

pub(super) fn may_act(ask: bool) -> Result<(), String> {
    if !answers() && !(ask && is_trusted_after_asking()) {
        // It has another name, and another place, in the settings of the newest systems.
        let which = if available!(macos = 27.3) {
            "App control permission required"
        } else {
            "Accessibility permission required"
        };
        return Err(which.into());
    }
    if CGPreflightPostEventAccess() || (ask && CGRequestPostEventAccess()) {
        Ok(())
    } else {
        Err("Input permission required".into())
    }
}

/// Whether the programs answer to Lume. Being in the list is not enough: the permission can be for some
/// of them, or have ended.
fn answers() -> bool {
    match part(&everything(), "AXFocusedApplication", Limit::new(PATIENCE)) {
        Ok(Some(_)) => true,
        Err(Silence::Forbidden) => false,
        // There may be nothing in front, or something that takes long.
        // SAFETY: only a question.
        Ok(None) | Err(Silence::Busy) => unsafe { AXIsProcessTrusted() },
    }
}
fn is_trusted_after_asking() -> bool {
    // SAFETY: the option takes a boolean.
    unsafe {
        let options = CFDictionary::<CFString, CFBoolean>::from_slices(
            &[kAXTrustedCheckOptionPrompt],
            &[CFBoolean::new(true)],
        );
        AXIsProcessTrustedWithOptions(Some(options.as_ref()))
    }
}

/// Asks the programs, and remembers which one did not answer, and when.
#[derive(Default)]
pub(super) struct Questions {
    silent: Mutex<Option<(i32, Instant)>>,
}
impl Questions {
    fn silent(&self) -> MutexGuard<'_, Option<(i32, Instant)>> {
        self.silent.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the keys can go to the program in front. The keyboard can belong to a panel that is above
    /// it, of another program or of the same one, and what is written in the box of a password belongs to
    /// the person.
    pub fn may_type(
        &self,
        front: &Front,
        source: Source,
        screens: &[(u32, Rect)],
        patience: Duration,
    ) -> Result<(), Refusal> {
        let (everything, program) = (everything(), application(front.pid));
        self.insist(front.pid, patience, |limit| {
            let first = part(&everything, "AXFocusedApplication", limit)?;
            if first.is_some_and(|first| process_of(&first).is_some_and(|pid| pid != front.pid)) {
                return Ok(false);
            }
            if let Some(window) = part(&program, "AXFocusedWindow", limit)? {
                let place = place_of(&window, limit)?;
                if place.is_some_and(|place| !front.is_seen_at(&place, source, screens)) {
                    return Ok(false);
                }
            }
            let focused = part(&program, "AXFocusedUIElement", limit)?;
            Ok(!is_password(focused, limit)?)
        })
    }

    /// Whether a program can be touched at a point.
    pub fn may_press(&self, pid: i32, (x, y): (i32, i32)) -> Result<(), Refusal> {
        let program = application(pid);
        self.insist(pid, PATIENCE, |limit| {
            // SAFETY: the place where the answer is left is valid.
            let found = receive(&program, limit, |place| unsafe {
                program.copy_element_at_position(x as f32, y as f32, place)
            })?;
            Ok(!is_password(found, limit)?)
        })
    }

    /// Asks until the program has answered everything. Its silence is never a yes: while it lasts, nobody
    /// knows what the person has in front.
    fn insist(
        &self,
        pid: i32,
        patience: Duration,
        allows: impl Fn(Limit) -> Result<bool, Silence>,
    ) -> Result<(), Refusal> {
        let silent = self.silent().filter(|(silent, _)| *silent == pid);
        let limit = Limit::new(match silent {
            Some((_, since)) if since.elapsed() < TRUCE => return Err(Refusal::Ignored),
            Some(_) => DISTRUST,
            None => patience,
        });
        loop {
            let outcome = match allows(limit) {
                Ok(true) => Ok(()),
                Ok(false) => Err(Refusal::Ignored),
                Err(Silence::Forbidden) => Err("Application not allowed".into()),
                Err(Silence::Busy) if limit.left() > PAUSE => {
                    thread::sleep(PAUSE);
                    continue;
                }
                Err(Silence::Busy) => {
                    *self.silent() = Some((pid, Instant::now()));
                    return Err(Refusal::Ignored);
                }
            };
            if silent.is_some() {
                *self.silent() = None;
            }
            return outcome;
        }
    }
}

/// Why there is no answer.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Silence {
    /// The program is doing something else, or what it was asked about has just gone.
    Busy,
    /// The person has not allowed it.
    Forbidden,
}
/// What it means that a program does not hand over what it was asked for. Many do not describe their
/// windows, and saying so is an answer: the system already knows whose window it is.
fn without(why: AXError) -> Result<(), Silence> {
    match why {
        AXError::NoValue | AXError::AttributeUnsupported | AXError::NotImplemented => Ok(()),
        AXError::APIDisabled => Err(Silence::Forbidden),
        _ => Err(Silence::Busy),
    }
}
/// Until when a program can answer.
#[derive(Clone, Copy)]
struct Limit(Instant);
impl Limit {
    fn new(patience: Duration) -> Self {
        Self(Instant::now() + patience)
    }
    fn left(self) -> Duration {
        self.0.saturating_duration_since(Instant::now())
    }
}

/// Every program at once.
fn everything() -> CFRetained<AXUIElement> {
    // SAFETY: only makes something to ask with.
    unsafe { AXUIElement::new_system_wide() }
}
fn application(pid: i32) -> CFRetained<AXUIElement> {
    // SAFETY: only makes something to ask with.
    unsafe { AXUIElement::new_application(pid) }
}
/// Asks for something, and waits as long as the limit says.
fn receive<T: Type>(
    from: &AXUIElement,
    limit: Limit,
    ask: impl FnOnce(NonNull<*const T>) -> AXError,
) -> Result<Option<CFRetained<T>>, Silence> {
    let left = limit.left();
    if left.is_zero() {
        return Err(Silence::Busy);
    }
    // SAFETY: only says how long to wait. With a zero it would be as long as the system wants.
    unsafe { from.set_messaging_timeout(left.as_secs_f32()) };
    let mut answer: *const T = std::ptr::null();
    match ask(NonNull::from(&mut answer)) {
        // SAFETY: what is received is ours.
        AXError::Success => {
            Ok(NonNull::new(answer.cast_mut()).map(|it| unsafe { CFRetained::from_raw(it) }))
        }
        why => without(why).map(|()| None),
    }
}
fn ask(
    element: &AXUIElement,
    what: &'static str,
    limit: Limit,
) -> Result<Option<CFRetained<CFType>>, Silence> {
    let name = CFString::from_static_str(what);
    // SAFETY: the place where the answer is left is valid.
    receive(element, limit, |place| unsafe {
        element.copy_attribute_value(&name, place)
    })
}
/// The same when the answer is a part of the program.
fn part(
    of: &AXUIElement,
    what: &'static str,
    limit: Limit,
) -> Result<Option<CFRetained<AXUIElement>>, Silence> {
    let answer = ask(of, what, limit)?;
    Ok(answer.and_then(|answer| answer.downcast().ok()))
}

fn process_of(element: &AXUIElement) -> Option<i32> {
    let mut pid = 0;
    // SAFETY: only a question, that no program has to answer.
    let known = unsafe { element.pid(NonNull::from(&mut pid)) };
    (known == AXError::Success).then_some(pid)
}
fn is_password(element: Option<CFRetained<AXUIElement>>, limit: Limit) -> Result<bool, Silence> {
    let Some(element) = element else {
        return Ok(false);
    };
    for what in ["AXRole", "AXSubrole"] {
        let answer = ask(&element, what, limit)?;
        let name = answer
            .as_ref()
            .and_then(|answer| answer.downcast_ref::<CFString>());
        if name.is_some_and(|name| name.to_string() == "AXSecureTextField") {
            return Ok(true);
        }
    }
    Ok(false)
}
fn place_of(window: &AXUIElement, limit: Limit) -> Result<Option<Rect>, Silence> {
    let (mut start, mut size) = (CGPoint::ZERO, CGSize::ZERO);
    for (what, kind, into) in [
        (
            "AXPosition",
            AXValueType::CGPoint,
            NonNull::from(&mut start).cast::<c_void>(),
        ),
        (
            "AXSize",
            AXValueType::CGSize,
            NonNull::from(&mut size).cast(),
        ),
    ] {
        let answer = ask(window, what, limit)?;
        let value = answer
            .as_ref()
            .and_then(|answer| answer.downcast_ref::<AXValue>());
        // SAFETY: each kind goes with the type of its place.
        if !value.is_some_and(|value| unsafe { value.value(kind, into) }) {
            return Ok(None);
        }
    }
    Ok(Some(screen::rect(CGRect::new(start, size))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn only_what_a_program_answers_counts() {
        for why in [
            AXError::NoValue,
            AXError::AttributeUnsupported,
            AXError::NotImplemented,
        ] {
            assert_eq!(without(why), Ok(()), "{why:?}");
        }
        for why in [
            AXError::CannotComplete,
            AXError::InvalidUIElement,
            AXError::Failure,
        ] {
            assert_eq!(without(why), Err(Silence::Busy), "{why:?}");
        }
        assert_eq!(without(AXError::APIDisabled), Err(Silence::Forbidden));
    }

    const PROGRAM: i32 = 40;
    /// What comes out when a program answers this, the last one for ever, and how many times it is asked.
    fn after(answers: &[Result<bool, Silence>]) -> (Result<(), Refusal>, usize) {
        let asked = Cell::new(0);
        let outcome = Questions::default().insist(PROGRAM, PATIENCE, |_| {
            let answer = answers[asked.get().min(answers.len() - 1)];
            asked.set(asked.get() + 1);
            answer
        });
        (outcome, asked.get())
    }

    #[test]
    fn who_is_busy_is_asked_again() {
        let (busy, forbidden) = (Err(Silence::Busy), Err(Silence::Forbidden));
        assert_eq!(after(&[Ok(true)]), (Ok(()), 1));
        assert_eq!(after(&[Ok(false)]), (Err(Refusal::Ignored), 1));
        assert_eq!(after(&[busy, busy, Ok(true)]), (Ok(()), 3));
        assert_eq!(after(&[busy, Ok(false)]), (Err(Refusal::Ignored), 2));
        let not_allowed = Refusal::from("Application not allowed");
        assert_eq!(after(&[busy, forbidden]), (Err(not_allowed), 2));
    }

    #[test]
    fn and_its_silence_is_not_a_yes() {
        let questions = Questions::default();
        let ask = |pid, answer| {
            let began = Instant::now();
            let outcome = questions.insist(pid, PATIENCE, |_| answer);
            (outcome, began.elapsed())
        };
        let (busy, ignored) = (Err(Silence::Busy), Err(Refusal::Ignored));
        let (outcome, took) = ask(PROGRAM, busy);
        assert_eq!(outcome, ignored);
        // Each pause can last longer than what was asked for.
        assert!((PATIENCE - PAUSE..PATIENCE * 2).contains(&took), "{took:?}");
        // The rest of what is done in it goes quickly, and the other programs do not notice.
        assert_eq!(ask(PROGRAM, Ok(true)).0, ignored);
        assert_eq!(ask(PROGRAM + 1, Ok(true)).0, Ok(()));
        thread::sleep(TRUCE);
        let (outcome, took) = ask(PROGRAM, busy);
        assert_eq!(outcome, ignored);
        assert!(took < PATIENCE / 2, "{took:?}");
        // Until it answers again.
        thread::sleep(TRUCE);
        assert_eq!(ask(PROGRAM, Ok(true)).0, Ok(()));
        assert!(ask(PROGRAM, busy).1 >= PATIENCE - PAUSE);
    }
}
