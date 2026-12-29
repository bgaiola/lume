//! How the programs that people use answer to what the engine asks them, and how long they take.
use objc2_application_services::{AXError, AXUIElement};
use objc2_core_foundation::{CFRetained, CFString, CFType};
use std::{ptr::NonNull, time::Instant};

fn ask(element: &AXUIElement, what: &'static str) -> (AXError, Option<CFRetained<CFType>>) {
    let mut answer: *const CFType = std::ptr::null();
    // SAFETY: what is received is ours.
    unsafe {
        let name = CFString::from_static_str(what);
        let outcome = element.copy_attribute_value(&name, NonNull::from(&mut answer));
        let answer = NonNull::new(answer.cast_mut()).map(|answer| CFRetained::from_raw(answer));
        (outcome, answer)
    }
}
fn told(answer: &Option<CFRetained<CFType>>) -> String {
    let text = answer
        .as_ref()
        .and_then(|answer| answer.downcast_ref::<CFString>());
    text.map_or_else(|| answer.is_some().to_string(), CFString::to_string)
}

pub fn questions(program: i32, (x, y): (i32, i32)) {
    // SAFETY: only questions. What is received is ours.
    unsafe {
        let everything = AXUIElement::new_system_wide();
        everything.set_messaging_timeout(3.0);
        let application = AXUIElement::new_application(program);
        for round in 0..3 {
            let mut line = Vec::new();
            let mut note = |name: &str, element: &AXUIElement, what| {
                let began = Instant::now();
                let (outcome, answer) = ask(element, what);
                let took = began.elapsed().as_secs_f64() * 1e3;
                line.push(format!(
                    "{name} {} {} {took:.1} ms",
                    outcome.0,
                    told(&answer)
                ));
                answer.and_then(|answer| answer.downcast::<AXUIElement>().ok())
            };
            let front = note("front", &everything, "AXFocusedApplication");
            let window = note("window", &application, "AXFocusedWindow");
            if let Some(window) = window {
                note("position", &window, "AXPosition");
                note("size", &window, "AXSize");
            }
            let focused = note("focused", &application, "AXFocusedUIElement");
            if let Some(focused) = focused {
                note("role", &focused, "AXRole");
                note("subrole", &focused, "AXSubrole");
            }
            let mut found: *const AXUIElement = std::ptr::null();
            let began = Instant::now();
            let place = NonNull::from(&mut found);
            let outcome = application.copy_element_at_position(x as f32, y as f32, place);
            let took = began.elapsed().as_secs_f64() * 1e3;
            let found = NonNull::new(found.cast_mut()).map(|found| CFRetained::from_raw(found));
            let mut pid = 0;
            if let Some(front) = front {
                front.pid(NonNull::from(&mut pid));
            }
            let is = pid == program;
            println!("  {round}: {}", line.join(", "));
            print!(
                "     in front {is}, under the pointer {} {took:.1} ms",
                outcome.0
            );
            if let Some(found) = found {
                for what in ["AXRole", "AXSubrole"] {
                    let began = Instant::now();
                    let (outcome, answer) = ask(&found, what);
                    let took = began.elapsed().as_secs_f64() * 1e3;
                    print!(", {what} {} {} {took:.1} ms", outcome.0, told(&answer));
                }
            }
            println!();
        }
    }
}
