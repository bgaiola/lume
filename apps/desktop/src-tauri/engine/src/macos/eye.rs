//! Captures a monitor or a window with ScreenCaptureKit, the only way the system still allows. It paints
//! apart, gives a picture only when something changes and says nothing meanwhile.
use super::screen;
use crate::{
    desktop::{Capture, Lost, Pixels, Rect, Sight, Source},
    picture::fit,
};
use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::{
    available, define_class, msg_send,
    rc::{autoreleasepool, Retained},
    runtime::ProtocolObject,
    AnyThread, DefinedClass,
};
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_graphics::kCGColorSpaceSRGB;
use objc2_core_media::{CMSampleBuffer, CMTime};
use objc2_core_video::{
    kCVPixelFormatType_32BGRA, kCVReturnSuccess, CVImageBuffer, CVPixelBufferGetBaseAddress,
    CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth,
    CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
};
use objc2_foundation::{NSArray, NSError, NSObject, NSObjectProtocol};
use objc2_screen_capture_kit::{
    SCContentFilter, SCFrameStatus, SCShareableContent, SCStream, SCStreamConfiguration,
    SCStreamDelegate, SCStreamErrorCode, SCStreamFrameInfoStatus, SCStreamOutput,
    SCStreamOutputType,
};
use std::{
    slice,
    sync::{mpsc::channel, Arc, Condvar, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

/// How long the system can take to say what there is to capture.
const PATIENCE: Duration = Duration::from_secs(3);
/// How long whoever wants the first picture waits for it each time, and when it is not going to come.
const FIRST: Duration = Duration::from_millis(300);
const NEVER: Duration = Duration::from_secs(4);
/// A pause can be over in an instant. After this, nobody looks at what is captured until it ends.
const LINGER: Duration = Duration::from_secs(2);
/// Pictures the system can have ready. One of them is always the last one.
const QUEUE: isize = 5;
const PICTURES_A_SECOND: i32 = 30;

const FAILED: &str = "Screen capture failed";

pub(super) struct Eye {
    source: Source,
    owner: i32,
    bounds: Rect,
    stream: Option<Stream>,
    paused: Option<Instant>,
}

impl Eye {
    pub fn open(source: Source, owner: i32) -> Self {
        Self {
            source,
            owner,
            bounds: Rect::default(),
            stream: None,
            paused: None,
        }
    }

    fn pause(&mut self, why: Sight) -> Result<Sight, Lost> {
        let since = *self.paused.get_or_insert_with(Instant::now);
        if since.elapsed() > LINGER {
            match (self.source, &mut self.stream) {
                // It is how it is known that the window has been closed.
                (Source::Window { .. }, Some(stream)) => stream.doze(),
                _ => self.stream = None,
            }
        }
        Ok(why)
    }

    /// What it means that the system has stopped capturing.
    fn stopped(&self, why: isize) -> Lost {
        // With the button that it shows meanwhile.
        if why == SCStreamErrorCode::UserStopped.0 {
            return Lost::Ended("Stopped".into());
        }
        // A program can keep the windows that it closes, and in every list they are like the minimised
        // ones. Only the capture tells them apart.
        let is_out_of_sight = match self.source {
            Source::Window { id, .. } => screen::window(id).is_none_or(|window| !window.shown),
            Source::Display { .. } => false,
        };
        if why == SCStreamErrorCode::NoCaptureSource.0 && is_out_of_sight && !screen::is_secure() {
            return Lost::Ended("Window closed".into());
        }
        FAILED.into()
    }

    fn see(&mut self) -> Result<Sight, Lost> {
        if let Some(why) = self.stream.as_ref().and_then(Stream::stopped) {
            self.stream = None;
            return Err(self.stopped(why));
        }
        if screen::is_secure() {
            return self.pause(Sight::Secure);
        }
        let bounds = match self.source {
            Source::Display { id } => {
                screen::display(id).ok_or(Lost::Ended("Monitor disconnected".into()))?
            }
            Source::Window { id, pid } => {
                let window = screen::window(id).filter(|window| window.pid == pid as i32);
                let window = window.ok_or(Lost::Ended("Window closed".into()))?;
                if !window.shown || !screen::is_in_front(&window) {
                    return self.pause(Sight::Covered);
                }
                window.bounds
            }
        };
        self.paused = None;
        // While somebody drags a corner the size does not stop changing.
        let still = self.bounds.size() == bounds.size();
        self.bounds = bounds;
        if still
            && !self
                .stream
                .as_ref()
                .is_some_and(|s| s.size == bounds.size() && !s.dozes)
        {
            self.stream = None;
            self.stream = Some(Stream::begin(self.source, &bounds, self.owner)?);
        }
        Ok(Sight::Visible {
            bounds,
            pointer: screen::pointer(),
        })
    }
}

impl Capture for Eye {
    fn look(&mut self) -> Result<Sight, Lost> {
        autoreleasepool(|_| self.see())
    }
    fn changed(&mut self) -> bool {
        self.stream.as_ref().is_some_and(|s| s.inbox.lock().fresh)
    }
    fn grab(&mut self, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
        let size = self.bounds.size();
        match self.stream.as_ref().filter(|stream| stream.size == size) {
            Some(stream) => autoreleasepool(|_| stream.last(receive)),
            None => Ok(()),
        }
    }
}

/// What the system sends from threads of its own.
#[derive(Default)]
struct Inbox {
    received: Mutex<Received>,
    news: Condvar,
}
#[derive(Default)]
struct Received {
    picture: Option<Picture>,
    /// Whether nobody has looked at it yet.
    fresh: bool,
    /// Why there will be no more.
    stopped: Option<isize>,
}
struct Picture(CFRetained<CVImageBuffer>);
// SAFETY: the system fills it before giving it, and from then on it is only read.
unsafe impl Send for Picture {}

impl Inbox {
    fn lock(&self) -> MutexGuard<'_, Received> {
        self.received.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn receive(&self, sample: &CMSampleBuffer) {
        // SAFETY: only questions about what the system has just given.
        let picture = unsafe {
            if !sample.is_valid() || status_of(sample) != Some(SCFrameStatus::Complete) {
                return;
            }
            sample.image_buffer()
        };
        if let Some(picture) = picture {
            let mut received = self.lock();
            received.picture = Some(Picture(picture));
            received.fresh = true;
            self.news.notify_all();
        }
    }
    fn stop(&self, why: isize) {
        self.lock().stopped.get_or_insert(why);
        self.news.notify_all();
    }
}

/// Whether there is a new picture, or the system only says that nothing has changed.
fn status_of(sample: &CMSampleBuffer) -> Option<SCFrameStatus> {
    // SAFETY: it is a list with one dictionary, and every key is a text.
    unsafe {
        let about = sample.sample_attachments_array(false)?;
        let about = CFRetained::cast_unchecked::<CFArray<CFDictionary<CFString, CFType>>>(about);
        let status = about.get(0)?.get(SCStreamFrameInfoStatus.as_ref())?;
        let status = status.downcast_ref::<CFNumber>()?.as_isize()?;
        Some(SCFrameStatus(status))
    }
}

define_class!(
    // SAFETY: NSObject asks nothing of whoever inherits from it, and there is no `Drop`.
    #[unsafe(super(NSObject))]
    #[ivars = Arc<Inbox>]
    struct Receiver;

    unsafe impl NSObjectProtocol for Receiver {}

    unsafe impl SCStreamOutput for Receiver {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn receive(&self, _: &SCStream, sample: &CMSampleBuffer, _: SCStreamOutputType) {
            self.ivars().receive(sample);
        }
    }

    unsafe impl SCStreamDelegate for Receiver {
        #[unsafe(method(stream:didStopWithError:))]
        fn stopped(&self, _: &SCStream, error: &NSError) {
            self.ivars().stop(error.code());
        }
    }
);

struct Stream {
    stream: Retained<SCStream>,
    how: Retained<SCStreamConfiguration>,
    receiver: Retained<Receiver>,
    inbox: Arc<Inbox>,
    size: (u32, u32),
    began: Instant,
    /// Nobody looks at it any more.
    dozes: bool,
}

/// What travels between the threads of the system and the one that captures.
struct Across<T>(T);
// SAFETY: what goes inside does not change, and only one side has it at a time.
unsafe impl<T> Send for Across<T> {}

impl Stream {
    fn begin(source: Source, bounds: &Rect, owner: i32) -> Result<Self, Lost> {
        let filter = filter(source, owner)?;
        let (width, height) = fit(screen::pixels(source, bounds));
        let inbox = Arc::<Inbox>::default();
        let receiver = Receiver::alloc().set_ivars(inbox.clone());
        // SAFETY: that is how an NSObject begins. The rest are the values each one admits, and the ones
        // of newer systems are only used there.
        unsafe {
            let receiver: Retained<Receiver> = msg_send![super(receiver), init];
            let how = SCStreamConfiguration::new();
            how.setWidth(width);
            how.setHeight(height);
            how.setScalesToFit(true);
            how.setPixelFormat(kCVPixelFormatType_32BGRA);
            how.setColorSpaceName(kCGColorSpaceSRGB);
            how.setMinimumFrameInterval(CMTime::new(1, PICTURES_A_SECOND));
            how.setQueueDepth(QUEUE);
            // The page draws it, and so it moves even when there is no picture.
            how.setShowsCursor(false);
            if available!(macos = 14.0) {
                how.setIgnoreShadowsSingleWindow(true);
            }
            if available!(macos = 14.2) {
                how.setIncludeChildWindows(false);
            }
            let delegate = ProtocolObject::from_ref(&*receiver);
            let stream = SCStream::initWithFilter_configuration_delegate(
                SCStream::alloc(),
                &filter,
                &how,
                Some(delegate),
            );
            let queue = DispatchQueue::new("app.lume.desktop.capture", None);
            let output = ProtocolObject::from_ref(&*receiver);
            stream
                .addStreamOutput_type_sampleHandlerQueue_error(
                    output,
                    SCStreamOutputType::Screen,
                    Some(&queue),
                )
                .map_err(|_| FAILED)?;
            let told = inbox.clone();
            let started = RcBlock::new(move |error: *mut NSError| {
                if let Some(error) = error.as_ref() {
                    told.stop(error.code());
                }
            });
            stream.startCaptureWithCompletionHandler(Some(&started));
            Ok(Self {
                stream,
                how,
                receiver,
                inbox,
                size: bounds.size(),
                began: Instant::now(),
                dozes: false,
            })
        }
    }

    fn stopped(&self) -> Option<isize> {
        self.inbox.lock().stopped
    }

    /// From now on it only has to be there: a tiny picture now and then, so as not to spend.
    fn doze(&mut self) {
        if std::mem::replace(&mut self.dozes, true) {
            return;
        }
        // SAFETY: these values are among the ones it admits.
        unsafe {
            self.how.setWidth(16);
            self.how.setHeight(16);
            self.how.setMinimumFrameInterval(CMTime::new(5, 1));
            self.stream
                .updateConfiguration_completionHandler(&self.how, None);
        }
        self.inbox.lock().picture = None;
    }

    fn last(&self, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
        let mut received = self.inbox.lock();
        if received.picture.is_none() {
            if self.began.elapsed() > NEVER {
                return Err(FAILED.into());
            }
            let waiting =
                |received: &mut Received| received.picture.is_none() && received.stopped.is_none();
            received = self
                .inbox
                .news
                .wait_timeout_while(received, FIRST, waiting)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        received.fresh = false;
        let picture = received.picture.as_ref().map(|picture| picture.0.clone());
        // The next one has to be able to arrive meanwhile.
        drop(received);
        picture.map_or(Ok(()), |picture| read(&picture, receive))
    }
}
impl Drop for Stream {
    fn drop(&mut self) {
        // The system does not keep whom it tells, so this one lasts until it has really stopped.
        let receiver = Across(self.receiver.clone());
        let stopped = RcBlock::new(move |_: *mut NSError| {
            let _ = &receiver;
        });
        // SAFETY: stopping what had already stopped is only an error.
        unsafe { self.stream.stopCaptureWithCompletionHandler(Some(&stopped)) };
    }
}

fn read(picture: &CVImageBuffer, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
    let only_read = CVPixelBufferLockFlags::ReadOnly;
    // SAFETY: the memory is only read while it is locked, and it has as many rows as it says.
    unsafe {
        if CVPixelBufferLockBaseAddress(picture, only_read) != kCVReturnSuccess {
            return Err(FAILED.into());
        }
        let (width, height) = (
            CVPixelBufferGetWidth(picture),
            CVPixelBufferGetHeight(picture),
        );
        let stride = CVPixelBufferGetBytesPerRow(picture);
        let start = CVPixelBufferGetBaseAddress(picture).cast::<u8>();
        if !start.is_null() {
            receive(Pixels {
                width,
                height,
                stride,
                data: slice::from_raw_parts(start, stride * height),
            });
        }
        CVPixelBufferUnlockBaseAddress(picture, only_read);
        if start.is_null() {
            return Err(FAILED.into());
        }
    }
    Ok(())
}

/// What has to be captured: the whole monitor without the windows of Lume, or a window alone, that never
/// shows what covers it.
fn filter(source: Source, owner: i32) -> Result<Retained<SCContentFilter>, Lost> {
    let (tell, told) = channel();
    let answer = RcBlock::new(move |content: *mut SCShareableContent, _: *mut NSError| {
        // SAFETY: the system gives one or nothing.
        let content = unsafe { Retained::retain(content) };
        let _ = tell.send(Across(content));
    });
    // SAFETY: the answer comes once.
    unsafe {
        SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(
            false, false, &answer,
        );
    }
    let content = told
        .recv_timeout(PATIENCE)
        .ok()
        .and_then(|content| content.0);
    let content = content.ok_or(FAILED)?;
    // SAFETY: only questions, and a filter made of what they answer.
    unsafe {
        match source {
            Source::Display { id } => {
                let displays = content.displays();
                let display = displays.iter().find(|display| display.displayID() == id);
                let display = display.ok_or(FAILED)?;
                let own = content.applications();
                let own: Vec<_> = own.iter().filter(|app| app.processID() == owner).collect();
                Ok(
                    SCContentFilter::initWithDisplay_excludingApplications_exceptingWindows(
                        SCContentFilter::alloc(),
                        &display,
                        &NSArray::from_retained_slice(&own),
                        &NSArray::new(),
                    ),
                )
            }
            Source::Window { id, .. } => {
                let windows = content.windows();
                let window = windows.iter().find(|window| window.windowID() == id);
                Ok(SCContentFilter::initWithDesktopIndependentWindow(
                    SCContentFilter::alloc(),
                    &*window.ok_or(FAILED)?,
                ))
            }
        }
    }
}
