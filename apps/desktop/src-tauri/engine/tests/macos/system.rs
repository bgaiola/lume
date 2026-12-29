//! What the tests ask this Mac, apart from the engine.
use dispatch2::DispatchQueue;
use lume_engine::Rect;
use objc2::{
    class, msg_send,
    rc::Retained,
    runtime::{NSObject, NSObjectProtocol},
    sel, MainThreadMarker,
};
use objc2_app_kit::NSWorkspace;
use objc2_application_services::{AXError, AXUIElement, AXValue, AXValueType};
use objc2_core_foundation::{
    kCFBooleanTrue, CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType,
    CGPoint, CGRect, CGSize,
};
use objc2_core_graphics::{
    CGEvent, CGEventSource, CGEventSourceStateID, CGMouseButton,
    CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
};
use std::{
    ffi::c_void,
    io::Write,
    process::{Command, Stdio},
    ptr::NonNull,
    sync::mpsc::channel,
};

/// Runs something in the main thread, where the application is, and waits for it.
pub fn on_main<T: Send + 'static>(what: impl FnOnce(MainThreadMarker) -> T + Send + 'static) -> T {
    let (tell, told) = channel();
    DispatchQueue::main().exec_async(move || {
        let _ = tell.send(what(MainThreadMarker::new().unwrap()));
    });
    told.recv().unwrap()
}

/// The program in front.
pub fn front() -> i32 {
    on_main(|_| {
        let front = NSWorkspace::sharedWorkspace().frontmostApplication();
        front.map_or(0, |front| front.processIdentifier())
    })
}
pub fn pointer() -> (i32, i32) {
    let place = CGEvent::location(CGEvent::new(None).as_deref());
    (place.x as i32, place.y as i32)
}
pub fn button_is_down() -> bool {
    let everywhere = CGEventSourceStateID::CombinedSessionState;
    CGEventSource::button_state(everywhere, CGMouseButton::Left)
}
pub fn modifiers() -> u64 {
    let everywhere = CGEventSourceStateID::CombinedSessionState;
    CGEventSource::flags_state(everywhere).bits() & 0x00FF_0000 & !0x0001_0000
}

/// Everything that is on the screen, to tell what was there when something went wrong.
pub fn describe() {
    let list = CGWindowListCopyWindowInfo(CGWindowListOption::OptionOnScreenOnly, 0);
    let Some(list) = list else {
        println!("No windows");
        return;
    };
    // SAFETY: it is a list of dictionaries, and every key is a text.
    let list =
        unsafe { CFRetained::cast_unchecked::<CFArray<CFDictionary<CFString, CFType>>>(list) };
    println!(
        "In front {}, pointer at {:?}, from front to back:",
        front(),
        pointer()
    );
    for window in list.iter() {
        let get = |key: &'static str| {
            let value = window.get(&CFString::from_static_str(key));
            value.map_or("-".into(), |value| plain(&value))
        };
        println!(
            "  {} | {} | {} | pid {} | layer {} | alpha {} | sharing {} | {}",
            get("kCGWindowNumber"),
            get("kCGWindowOwnerName"),
            get("kCGWindowName"),
            get("kCGWindowOwnerPID"),
            get("kCGWindowLayer"),
            get("kCGWindowAlpha"),
            get("kCGWindowSharingState"),
            get("kCGWindowBounds"),
        );
    }
}
pub fn plain(value: &CFType) -> String {
    let mut area = CGRect::ZERO;
    if let Some(yes) = value.downcast_ref::<CFBoolean>() {
        return yes.as_bool().to_string();
    }
    if let Some(number) = value.downcast_ref::<CFNumber>() {
        return number.as_f64().unwrap_or_default().to_string();
    }
    if let Some(text) = value.downcast_ref::<CFString>() {
        return format!("{:?}", text.to_string());
    }
    // SAFETY: it is written where it is said.
    unsafe {
        CGRectMakeWithDictionaryRepresentation(value.downcast_ref::<CFDictionary>(), &mut area)
    };
    let CGRect { origin, size } = area;
    format!(
        "{}x{} at {}, {}",
        size.width, size.height, origin.x, origin.y
    )
}
/// Leaves a picture of the screen for whoever reads the results of these tests.
pub fn photograph(name: &str) {
    if let Some(folder) = std::env::var_os("LUME_TEST_PICTURES") {
        let folder = std::path::PathBuf::from(folder);
        let _ = std::fs::create_dir_all(&folder);
        let picture = folder.join(format!("{name}.png"));
        let _ = Command::new("/usr/sbin/screencapture")
            .arg("-x")
            .arg(picture)
            .status();
    }
}

fn ask(element: &AXUIElement, what: &'static str) -> Option<CFRetained<CFType>> {
    let mut answer: *const CFType = std::ptr::null();
    // SAFETY: what is received is ours.
    unsafe {
        let name = CFString::from_static_str(what);
        let known = element.copy_attribute_value(&name, NonNull::from(&mut answer));
        (known == AXError::Success)
            .then(|| NonNull::new(answer.cast_mut()).map(|answer| CFRetained::from_raw(answer)))?
    }
}
fn text(element: &AXUIElement, what: &'static str) -> String {
    let text = ask(element, what);
    let text = text
        .as_ref()
        .and_then(|text| text.downcast_ref::<CFString>());
    text.map(CFString::to_string).unwrap_or_default()
}
fn place(element: &AXUIElement) -> Option<Rect> {
    let (mut start, mut size) = (CGPoint::ZERO, CGSize::ZERO);
    let read = |what, kind, into: *mut c_void| {
        let value = ask(element, what)?;
        let value = value.downcast_ref::<AXValue>()?;
        // SAFETY: each kind goes with the type of its place.
        unsafe { value.value(kind, NonNull::new(into)?) }.then_some(())
    };
    read("AXPosition", AXValueType::CGPoint, (&raw mut start).cast())?;
    read("AXSize", AXValueType::CGSize, (&raw mut size).cast())?;
    Some(Rect {
        x: start.x as i32,
        y: start.y as i32,
        width: size.width as u32,
        height: size.height as u32,
    })
}
fn application(program: i32) -> CFRetained<AXUIElement> {
    // SAFETY: only makes something to ask with.
    unsafe { AXUIElement::new_application(program) }
}
/// Where a button or a menu of a program is, the way somebody who cannot see would look for it.
pub fn find(program: i32, role: &str, title: &str) -> Option<(i32, i32)> {
    fn within(element: &AXUIElement, role: &str, title: &str, depth: u32) -> Option<Rect> {
        let named = |what| text(element, what) == title;
        if text(element, "AXRole") == role && (named("AXTitle") || named("AXDescription")) {
            return place(element);
        }
        if depth == 0 {
            return None;
        }
        let inside = ask(element, "AXChildren")?;
        let inside = inside.downcast_ref::<CFArray>()?;
        // SAFETY: that is what this attribute has.
        let inside = unsafe { &*std::ptr::from_ref(inside).cast::<CFArray<AXUIElement>>() };
        inside
            .iter()
            .find_map(|element| within(&element, role, title, depth - 1))
    }
    let found = within(&application(program), role, title, 12)?;
    Some((
        found.x + found.width as i32 / 2,
        found.y + found.height as i32 / 2,
    ))
}
/// What has the keyboard in a program, and what is written in it.
pub fn focused(program: i32) -> Option<(String, String)> {
    let focused = ask(&application(program), "AXFocusedUIElement")?;
    let focused = focused.downcast_ref::<AXUIElement>()?;
    Some((text(focused, "AXRole"), text(focused, "AXValue")))
}
/// The windows a program says it has, and which ones are minimised.
pub fn windows_of(program: i32) -> Vec<(String, Option<bool>)> {
    let Some(windows) = ask(&application(program), "AXWindows") else {
        return Vec::new();
    };
    let Some(windows) = windows.downcast_ref::<CFArray>() else {
        return Vec::new();
    };
    // SAFETY: that is what this attribute has.
    let windows = unsafe { &*std::ptr::from_ref(windows).cast::<CFArray<AXUIElement>>() };
    let about = |window: CFRetained<AXUIElement>| {
        let small = ask(&window, "AXMinimized");
        let small = small.and_then(|small| Some(small.downcast_ref::<CFBoolean>()?.as_bool()));
        (text(&window, "AXTitle"), small)
    };
    windows.iter().map(about).collect()
}
/// Asks the system to put a program in front, as a click in the Dock would.
pub fn bring(program: i32) {
    // SAFETY: the attribute takes a boolean.
    unsafe {
        let name = CFString::from_static_str("AXFrontmost");
        if let Some(yes) = kCFBooleanTrue {
            application(program).set_attribute_value(&name, yes);
        }
    }
}
/// What a program of the system copies.
pub fn copy(text: &str) {
    let mut copy = Command::new("/usr/bin/pbcopy")
        .env("LANG", "es_ES.UTF-8")
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut into = copy.stdin.take().unwrap();
    into.write_all(text.as_bytes()).unwrap();
    drop(into);
    assert!(copy.wait().unwrap().success());
}
/// Whether the person has to say something when a program reads what was copied, in the systems that
/// have a rule for that. 0 is the rule of the system, 1 that they are asked, and 2 that they are not.
pub fn rule_of_the_clipboard() -> Option<isize> {
    // SAFETY: only questions to objects of the system, when they know them.
    unsafe {
        let clipboard: Retained<NSObject> = msg_send![class!(NSPasteboard), generalPasteboard];
        let known = clipboard.respondsToSelector(sel!(accessBehavior));
        known.then(|| msg_send![&clipboard, accessBehavior])
    }
}

pub fn program_called(name: &str) -> Option<i32> {
    let found = Command::new("/usr/bin/pgrep")
        .args(["-x", name])
        .output()
        .ok()?;
    let found = String::from_utf8(found.stdout).ok()?;
    found.lines().next()?.parse().ok()
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn TISCreateInputSourceList(which: *const c_void, all: u8) -> Option<NonNull<CFArray>>;
    fn TISCopyCurrentKeyboardInputSource() -> Option<NonNull<CFType>>;
    fn TISGetInputSourceProperty(source: *const c_void, what: *const CFString) -> *const CFString;
    fn TISEnableInputSource(source: *const c_void) -> i32;
    fn TISSelectInputSource(source: *const c_void) -> i32;
    static kTISPropertyInputSourceID: *const CFString;
}
/// Changes the language of the keyboard, and gives the one there was.
pub fn use_layout(name: &str) -> String {
    let name = name.to_string();
    on_main(move |_| {
        // SAFETY: this is the main thread. What is copied is given back.
        unsafe {
            let current = CFRetained::from_raw(TISCopyCurrentKeyboardInputSource().unwrap());
            let before = TISGetInputSourceProperty(
                CFRetained::as_ptr(&current).as_ptr().cast(),
                kTISPropertyInputSourceID,
            );
            let before = before.as_ref().unwrap().to_string();
            let key = &*kTISPropertyInputSourceID;
            let wanted = CFString::from_str(&name);
            let which = CFDictionary::<CFString, CFString>::from_slices(&[key], &[&*wanted]);
            let which = CFRetained::as_ptr(&which).as_ptr().cast_const().cast();
            let found = TISCreateInputSourceList(which, 1).map(|found| CFRetained::from_raw(found));
            let found = found.expect("that layout");
            let source = found.value_at_index(0);
            assert_eq!(TISEnableInputSource(source), 0);
            assert_eq!(TISSelectInputSource(source), 0);
            before
        }
    })
}
