//! What this Mac lets Lume do. The person can say yes to one thing and no to another, so each one has an
//! answer of its own, and only a click of theirs makes the system ask.
use crate::desktop::Refusal;
use objc2::available;
use objc2_application_services::{
    kAXTrustedCheckOptionPrompt, AXError, AXIsProcessTrusted, AXIsProcessTrustedWithOptions,
    AXUIElement,
};
use objc2_core_foundation::{CFBoolean, CFDictionary, CFRetained, CFString, CFType};
use objc2_core_graphics::{
    CGPreflightPostEventAccess, CGPreflightScreenCaptureAccess, CGRequestPostEventAccess,
    CGRequestScreenCaptureAccess,
};
use std::ptr::NonNull;

/// How long a program can take to say what is in one of its windows.
const PATIENCE: f32 = 0.15;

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
    match ask(&everything(), "AXFocusedApplication") {
        Ok(_) => true,
        Err(AXError::APIDisabled) => false,
        // There may be nothing in front, or something that takes long.
        // SAFETY: only a question.
        Err(_) => unsafe { AXIsProcessTrusted() },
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

/// Every program at once.
fn everything() -> CFRetained<AXUIElement> {
    // SAFETY: only makes something to ask with. The limit is for all the questions of this program.
    unsafe {
        let all = AXUIElement::new_system_wide();
        all.set_messaging_timeout(PATIENCE);
        all
    }
}
fn ask(element: &AXUIElement, what: &'static str) -> Result<CFRetained<CFType>, AXError> {
    let mut answer: *const CFType = std::ptr::null();
    // SAFETY: what is received is ours, and is only read when the answer says that it is there.
    unsafe {
        let name = CFString::from_static_str(what);
        let outcome = element.copy_attribute_value(&name, NonNull::from(&mut answer));
        match NonNull::new(answer.cast_mut()) {
            Some(answer) if outcome == AXError::Success => Ok(CFRetained::from_raw(answer)),
            _ if outcome == AXError::Success => Err(AXError::NoValue),
            _ => Err(outcome),
        }
    }
}
fn process_of(element: &AXUIElement) -> Option<i32> {
    let mut pid = 0;
    // SAFETY: only a question.
    let known = unsafe { element.pid(NonNull::from(&mut pid)) };
    (known == AXError::Success).then_some(pid)
}
fn is_password(element: &AXUIElement) -> bool {
    ["AXRole", "AXSubrole"].into_iter().any(|what| {
        ask(element, what).is_ok_and(|answer| {
            let name = answer.downcast_ref::<CFString>();
            name.is_some_and(|name| name.to_string() == "AXSecureTextField")
        })
    })
}

/// Whether the keys can go to the program in front. The keyboard can belong to a panel that is above it,
/// and what is written in the box of a password belongs to the person.
pub(super) fn may_type(program: i32) -> Result<(), Refusal> {
    if let Ok(front) = ask(&everything(), "AXFocusedApplication") {
        let pid = front.downcast_ref::<AXUIElement>().and_then(process_of);
        if pid.is_some_and(|pid| pid != program) {
            return Err(Refusal::Ignored);
        }
    }
    // SAFETY: only makes something to ask with.
    let program = unsafe { AXUIElement::new_application(program) };
    let focused = ask(&program, "AXFocusedUIElement");
    judge(focused.map(|focused| focused.downcast::<AXUIElement>().ok()))
}

/// Whether a program can be touched at a point.
pub(super) fn may_press(program: i32, (x, y): (i32, i32)) -> Result<(), Refusal> {
    let mut found: *const AXUIElement = std::ptr::null();
    // SAFETY: what is received is ours, and is only read when the answer says that it is there.
    let found = unsafe {
        let program = AXUIElement::new_application(program);
        let found = NonNull::from(&mut found);
        match program.copy_element_at_position(x as f32, y as f32, found) {
            AXError::Success => {
                Ok(NonNull::new(found.read().cast_mut()).map(|f| CFRetained::from_raw(f)))
            }
            why => Err(why),
        }
    };
    judge(found)
}

/// Not knowing is not a no: many programs do not describe their windows, and the system has already said
/// whose window it is.
fn judge(found: Result<Option<CFRetained<AXUIElement>>, AXError>) -> Result<(), Refusal> {
    match found {
        Ok(Some(element)) if is_password(&element) => Err(Refusal::Ignored),
        Err(AXError::APIDisabled) => Err("Application not allowed".into()),
        _ => Ok(()),
    }
}
