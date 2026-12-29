//! What the system says of a window that is minimised, hidden, in another space or closed. A program can
//! keep the ones it closes, and then they look a lot like the first.
use crate::system::{self, plain};
use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::{
    available, define_class, msg_send, rc::Retained, runtime::ProtocolObject, AllocAnyThread,
    DefinedClass, MainThreadMarker,
};
use objc2_app_kit::{NSWindow, NSWindowNumberListOptions};
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_graphics::{
    CGWindowListCopyWindowInfo, CGWindowListCreateDescriptionFromArray, CGWindowListOption,
};
use objc2_core_media::CMSampleBuffer;
use objc2_foundation::{NSError, NSObject, NSObjectProtocol};
use objc2_screen_capture_kit::{
    SCContentFilter, SCShareableContent, SCStream, SCStreamConfiguration, SCStreamDelegate,
    SCStreamFrameInfoStatus, SCStreamOutput, SCStreamOutputType, SCWindow,
};
use std::{
    ffi::c_void,
    ptr::null,
    sync::{mpsc::channel, Mutex},
    time::Instant,
};

type Entry = CFDictionary<CFString, CFType>;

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
fn is_in(option: CGWindowListOption, relative: u32, number: u32) -> bool {
    let Some(list) = CGWindowListCopyWindowInfo(option, relative) else {
        return false;
    };
    // SAFETY: it is a list of dictionaries, and every key is a text.
    let list = unsafe { CFRetained::cast_unchecked::<CFArray<Entry>>(list) };
    let key = CFString::from_static_str("kCGWindowNumber");
    list.iter().any(|entry| {
        let found = entry.get(&key);
        let found = found.and_then(|found| found.downcast_ref::<CFNumber>()?.as_i64());
        found == Some(number.into())
    })
}

pub fn describe(what: &str, number: u32, program: i32) {
    println!("= {what}");
    let mut numbers = [number as usize as *const c_void];
    // SAFETY: there is one number, that nobody follows, and the answer is a list of dictionaries.
    let described = unsafe {
        let numbers = CFArray::new(None, numbers.as_mut_ptr(), 1, null());
        CGWindowListCreateDescriptionFromArray(numbers.as_deref())
            .map(|list| CFRetained::cast_unchecked::<CFArray<Entry>>(list))
    };
    for entry in described.iter().flat_map(|list| list.iter()) {
        let line = [
            "StoreType",
            "Layer",
            "Bounds",
            "SharingState",
            "Alpha",
            "MemoryUsage",
            "Name",
            "IsOnscreen",
            "BackingLocationVideoMemory",
            "Workspace",
        ]
        .map(|key| {
            let value = entry.get(&CFString::from_str(&format!("kCGWindow{key}")));
            format!("{key} {}", value.map_or("-".into(), |value| plain(&value)))
        });
        println!("  described: {}", line.join(", "));
    }
    let lists = [
        ("everything", CGWindowListOption::OptionAll, 0),
        ("on screen", CGWindowListOption::OptionOnScreenOnly, 0),
        ("alone", CGWindowListOption::OptionIncludingWindow, number),
    ]
    .map(|(name, option, relative)| format!("{name} {}", is_in(option, relative, number)));
    let of_every_space = system::on_main(move |main: MainThreadMarker| {
        let which =
            NSWindowNumberListOptions::AllApplications | NSWindowNumberListOptions::AllSpaces;
        let numbers = NSWindow::windowNumbersWithOptions(which, main);
        numbers.is_some_and(|numbers| {
            numbers
                .iter()
                .any(|other| other.unsignedIntValue() == number)
        })
    });
    println!(
        "  in the lists: {}, spaces {of_every_space}",
        lists.join(", ")
    );
    match window(number) {
        // SAFETY: only questions.
        Some(window) => unsafe {
            let active = available!(macos = 13.1).then(|| window.isActive());
            println!(
                "  shareable: on screen {}, active {active:?}",
                window.isOnScreen()
            );
        },
        None => println!("  not shareable"),
    }
    println!("  for its program: {:?}", system::windows_of(program));
}

struct Seen {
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
                "  stream at {:.1} s: {what}",
                self.ivars().began.elapsed().as_secs_f64()
            );
            *last = what;
        }
    }
}

/// Tells what happens to the capture of a window, for as long as the program lasts.
pub fn watch(number: u32) {
    let watcher = Watcher::alloc().set_ivars(Seen {
        began: Instant::now(),
        last: Mutex::default(),
    });
    // SAFETY: how an NSObject begins. The rest are values that each one admits.
    unsafe {
        let watcher: Retained<Watcher> = msg_send![super(watcher), init];
        let window = window(number).expect("the window");
        let filter =
            SCContentFilter::initWithDesktopIndependentWindow(SCContentFilter::alloc(), &window);
        let how = SCStreamConfiguration::new();
        how.setWidth(300);
        how.setHeight(200);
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
