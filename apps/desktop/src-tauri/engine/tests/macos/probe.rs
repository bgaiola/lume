//! How the programs that people use answer to what the engine asks them, how long they take, and what the
//! capture of a window says when it is closed.
use crate::system;
use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::{
    define_class, msg_send, rc::Retained, runtime::ProtocolObject, AllocAnyThread, DefinedClass,
};
use objc2_application_services::{AXError, AXUIElement};
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_media::{CMSampleBuffer, CMTime};
use objc2_foundation::{NSError, NSObject, NSObjectProtocol};
use objc2_screen_capture_kit::{
    SCContentFilter, SCShareableContent, SCStream, SCStreamConfiguration, SCStreamDelegate,
    SCStreamFrameInfoStatus, SCStreamOutput, SCStreamOutputType, SCWindow,
};
use std::{
    env, fs,
    path::Path,
    process::{id, Command},
    ptr::NonNull,
    sync::{mpsc::channel, Mutex},
    thread,
    time::{Duration, Instant},
};

type Entry = CFDictionary<CFString, CFType>;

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

struct Across<T>(T);
// SAFETY: only one thread has it at a time.
unsafe impl<T> Send for Across<T> {}

fn shareable() -> Option<Retained<SCShareableContent>> {
    let (tell, told) = channel();
    let answer = RcBlock::new(move |content: *mut SCShareableContent, _: *mut NSError| {
        // SAFETY: the system gives one or nothing.
        let _ = tell.send(Across(unsafe { Retained::retain(content) }));
    });
    // SAFETY: the answer comes once.
    unsafe {
        SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(
            false, false, &answer,
        );
    }
    told.recv().unwrap().0
}
fn window(number: u32) -> Option<Retained<SCWindow>> {
    // SAFETY: only questions.
    unsafe {
        let windows = shareable()?.windows();
        windows.iter().find(|window| window.windowID() == number)
    }
}
struct Seen {
    name: &'static str,
    began: Instant,
    last: Mutex<String>,
}
define_class!(
    // SAFETY: NSObject asks nothing of whoever inherits from it, and there is no `Drop`.
    #[unsafe(super(NSObject))]
    #[ivars = Seen]
    struct Watcher;

    impl Watcher {
        #[unsafe(method(streamDidBecomeActive:))]
        fn active(&self, _: &SCStream) {
            self.say("active".into());
        }
        #[unsafe(method(streamDidBecomeInactive:))]
        fn inactive(&self, _: &SCStream) {
            self.say("inactive".into());
        }
    }

    unsafe impl NSObjectProtocol for Watcher {}

    unsafe impl SCStreamOutput for Watcher {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn receive(&self, _: &SCStream, sample: &CMSampleBuffer, _: SCStreamOutputType) {
            // SAFETY: it is a list with one dictionary, and every key is a text.
            let status = unsafe {
                sample.sample_attachments_array(false).and_then(|about| {
                    let about = CFRetained::cast_unchecked::<CFArray<Entry>>(about);
                    let status = about.get(0)?.get(SCStreamFrameInfoStatus.as_ref())?;
                    status.downcast_ref::<CFNumber>()?.as_i64()
                })
            };
            self.say(format!("status {status:?}"));
        }
    }

    unsafe impl SCStreamDelegate for Watcher {
        #[unsafe(method(stream:didStopWithError:))]
        fn stopped(&self, _: &SCStream, error: &NSError) {
            self.say(format!("stopped {} {}", error.code(), error.localizedDescription()));
        }
    }
);
impl Watcher {
    /// Only what is different from the last time.
    fn say(&self, what: String) {
        let mut last = self.ivars().last.lock().unwrap();
        if *last != what {
            println!(
                "  {} at {:.2} s: {what}",
                self.ivars().name,
                self.ivars().began.elapsed().as_secs_f64()
            );
            *last = what;
        }
    }
}

/// Tells what happens to the capture of a window, for as long as the program lasts, with each of the
/// ways of asking for it.
pub fn watch(number: u32) {
    type Change = fn(&SCStreamConfiguration);
    // SAFETY: values that each one admits.
    let ways: [(&'static str, Change); 5] = unsafe {
        [
            ("plain", |_| ()),
            ("without children", |how| how.setIncludeChildWindows(false)),
            ("without shadows", |how| {
                how.setIgnoreShadowsSingleWindow(true)
            }),
            ("without cursor", |how| how.setShowsCursor(false)),
            ("tiny and slow", |how| {
                how.setWidth(16);
                how.setHeight(16);
                how.setMinimumFrameInterval(CMTime::new(5, 1));
            }),
        ]
    };
    let window = window(number).expect("the window");
    for (name, change) in ways {
        let watcher = Watcher::alloc().set_ivars(Seen {
            name,
            began: Instant::now(),
            last: Mutex::default(),
        });
        // SAFETY: how an NSObject begins. The rest are values that each one admits.
        unsafe {
            let watcher: Retained<Watcher> = msg_send![super(watcher), init];
            let filter = SCContentFilter::initWithDesktopIndependentWindow(
                SCContentFilter::alloc(),
                &window,
            );
            let how = SCStreamConfiguration::new();
            how.setWidth(300);
            how.setHeight(200);
            change(&how);
            let stream = SCStream::initWithFilter_configuration_delegate(
                SCStream::alloc(),
                &filter,
                &how,
                Some(ProtocolObject::from_ref(&*watcher)),
            );
            let queue = DispatchQueue::new("app.lume.desktop.probe", None);
            stream
                .addStreamOutput_type_sampleHandlerQueue_error(
                    ProtocolObject::from_ref(&*watcher),
                    SCStreamOutputType::Screen,
                    Some(&queue),
                )
                .unwrap();
            stream.startCaptureWithCompletionHandler(None);
            std::mem::forget((stream, watcher));
        }
    }
}

/// Opens some of the programs there are in every Mac, and others that draw in their own way.
pub fn programs() {
    let folder = env::temp_dir().join(format!("lume-probe-{}", id()));
    fs::create_dir_all(&folder).unwrap();
    let page = folder.join("nota.html");
    fs::write(
        &page,
        "<title>Nota</title><textarea autofocus>Hola</textarea>",
    )
    .unwrap();
    let note = folder.join("nota.txt");
    fs::write(&note, "Hola").unwrap();
    let java = folder.join("Ventana.java");
    fs::write(&java, JAVA).unwrap();
    let python = folder.join("ventana.py");
    fs::write(&python, PYTHON).unwrap();
    let opened = |app: &str, with: &Path| {
        let mut command = Command::new("open");
        command.arg("-a").arg(app).arg(with);
        command
    };
    let direct = |program: &str, with: &Path| {
        let mut command = Command::new(program);
        command.arg(with);
        command
    };
    for (name, mut command) in [
        ("Safari", opened("Safari", &page)),
        ("Microsoft Edge", opened("Microsoft Edge", &page)),
        ("TextEdit", opened("TextEdit", &note)),
        ("Terminal", opened("Terminal", &folder)),
        ("Xcode", opened("Xcode", &java)),
        ("Java", direct("java", &java)),
        ("Python", direct("/usr/bin/python3", &python)),
    ] {
        let before = system::front();
        println!("{name}, with {before} in front");
        let Ok(mut child) = command.spawn() else {
            println!("  not here");
            continue;
        };
        let limit = Instant::now() + Duration::from_secs(20);
        while system::front() == before && Instant::now() < limit {
            thread::sleep(Duration::from_millis(100));
        }
        thread::sleep(Duration::from_secs(3));
        let front = system::front();
        if front == before {
            println!("  it did not come");
        } else {
            println!("  the keyboard is in {}", system::keyboard_of(front));
            questions(front, (300, 300));
            // SAFETY: it was opened just above.
            unsafe { libc::kill(front, libc::SIGKILL) };
        }
        let _ = child.kill();
        let _ = child.wait();
        thread::sleep(Duration::from_secs(1));
    }
    let _ = fs::remove_dir_all(&folder);
}
const JAVA: &str = r#"
import javax.swing.*;
public class Ventana {
  public static void main(String[] args) {
    SwingUtilities.invokeLater(() -> {
      var window = new JFrame("Ventana");
      var text = new JTextArea("Hola");
      window.add(text);
      window.setBounds(100, 100, 500, 400);
      window.setVisible(true);
      window.toFront();
      Desktop();
      text.requestFocusInWindow();
    });
  }
  static void Desktop() {
    java.awt.Desktop.getDesktop().requestForeground(true);
  }
}
"#;
const PYTHON: &str = r#"
import tkinter
window = tkinter.Tk()
window.title("Ventana")
window.geometry("500x400+100+100")
text = tkinter.Text(window)
text.pack()
text.focus_force()
window.lift()
window.mainloop()
"#;
