//! Captures a monitor or a window. When the system tells what is painted, a still screen costs nothing.
use super::screen::{self, Measure, Screens};
use crate::desktop::{Capture, Lost, Pixels, Rect, Sight, Source};
use std::{
    slice,
    sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender},
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::{Interface, Result as Answer},
    Win32::{
        Foundation::{E_FAIL, HMODULE, HWND, POINT},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_UNKNOWN,
            Direct3D11::{
                D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
                D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_FLAG, D3D11_MAPPED_SUBRESOURCE,
                D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
            },
            Dxgi::{
                Common::{
                    DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020, DXGI_FORMAT_B8G8R8A8_UNORM,
                    DXGI_MODE_ROTATION_IDENTITY, DXGI_MODE_ROTATION_UNSPECIFIED,
                },
                CreateDXGIFactory1, IDXGIFactory1, IDXGIOutput1, IDXGIOutput6,
                IDXGIOutputDuplication, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
            },
            Gdi::{
                BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush,
                GetDC, MonitorFromWindow, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER,
                BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, HMONITOR, MONITOR_DEFAULTTONEAREST,
                SRCCOPY,
            },
        },
        Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS},
        System::Power::{
            SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
        },
        UI::WindowsAndMessaging::{GetCursorPos, PW_RENDERFULLCONTENT},
    },
};

/// Before asking again for what this computer did not have.
const RETRY: Duration = Duration::from_secs(5);
/// How long a window is waited for. Meanwhile not even the pointer moves.
const PATIENCE: Duration = Duration::from_millis(250);

pub(super) struct Eye {
    source: Source,
    screens: Screens,
    bounds: Rect,
    duplicate: Option<Duplicate>,
    /// When it can be asked for again.
    retry: Instant,
    canvas: Option<Canvas>,
    printer: Option<Printer>,
    _pixels: Measure,
    _awake: Awake,
}

fn trouble<E>(_: E) -> Lost {
    Lost::Trouble("Screen capture failed".into())
}

impl Eye {
    pub fn open(source: Source) -> Self {
        Self {
            source,
            screens: Screens::default(),
            bounds: Rect::default(),
            duplicate: None,
            retry: Instant::now(),
            canvas: None,
            printer: None,
            _pixels: Measure::in_pixels(),
            _awake: Awake::here(),
        }
    }

    /// Stays with the monitor where the source is.
    fn follow(&mut self, monitor: HMONITOR) {
        if self
            .duplicate
            .as_ref()
            .is_some_and(|d| d.monitor == monitor)
        {
            return;
        }
        // The system does not give a second one while the first is alive.
        self.duplicate = None;
        if Instant::now() >= self.retry {
            let whole = matches!(self.source, Source::Display { .. });
            self.duplicate = Duplicate::of(monitor, whole).ok();
            self.retry = Instant::now() + RETRY;
        }
    }

    fn copy_monitor(&mut self, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
        let Rect { x, y, .. } = self.bounds;
        let canvas = Canvas::with(&mut self.canvas, self.bounds.size())?;
        let (width, height) = (canvas.size.0 as i32, canvas.size.1 as i32);
        // SAFETY: both contexts are alive, and the one of the screen is given back.
        unsafe {
            let screen = GetDC(None);
            let copied = BitBlt(
                canvas.context,
                0,
                0,
                width,
                height,
                Some(screen),
                x,
                y,
                SRCCOPY,
            );
            ReleaseDC(None, screen);
            copied.map_err(trouble)?;
        }
        canvas.show((0, 0), canvas.size, receive);
        Ok(())
    }

    fn print(&mut self, window: u32, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
        let printer = self.printer.get_or_insert_with(Printer::start);
        let Some(print) = printer.print(window) else {
            // What was seen of it is still what there is.
            return Ok(());
        };
        let Print { seen, size, data } = print?;
        if seen != self.bounds {
            return Err("The window is moving".into());
        }
        let (width, height) = size;
        receive(Pixels {
            width,
            height,
            stride: width * 4,
            data: &data,
        });
        Ok(())
    }

    /// Whether a window has been asked for its picture and has not answered yet.
    fn is_waiting(&self) -> bool {
        self.printer.as_ref().is_some_and(|printer| printer.waiting)
    }
}

impl Capture for Eye {
    fn look(&mut self) -> Result<Sight, Lost> {
        if screen::is_secure() {
            return Ok(Sight::Secure);
        }
        let monitor = match self.source {
            Source::Display { id } => {
                let Some((monitor, bounds)) = self.screens.find(id)? else {
                    return Err(Lost::Ended("Monitor disconnected".into()));
                };
                self.bounds = bounds;
                monitor
            }
            Source::Window { id, pid } => {
                let window = screen::window(id);
                if screen::process_of(window) != pid {
                    return Err(Lost::Ended("Window closed".into()));
                }
                if !screen::is_in_front(window) {
                    return Ok(Sight::Covered);
                }
                self.bounds = screen::frame(window).ok_or("Window closed")?.1;
                // SAFETY: only a question.
                unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) }
            }
        };
        self.follow(monitor);
        let mut pointer = POINT::default();
        // SAFETY: only a question.
        let known = unsafe { GetCursorPos(&mut pointer) };
        Ok(Sight::Visible {
            bounds: self.bounds,
            pointer: known.is_ok().then_some((pointer.x, pointer.y)),
        })
    }

    fn changed(&mut self) -> bool {
        match self.duplicate.as_mut().map(Duplicate::listen) {
            Some(Ok(painted)) => painted || self.is_waiting(),
            Some(Err(_)) => {
                // Normal after a change of resolution or the secure screen. Another one can be had at once.
                self.duplicate = None;
                self.retry = Instant::now();
                true
            }
            None => true,
        }
    }

    fn grab(&mut self, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
        // What a window was asked for earlier can be from before the last thing it painted.
        let late = self.is_waiting();
        if let Some(duplicate) = &mut self.duplicate {
            duplicate.painted &= late;
            if duplicate.show(self.bounds.size(), receive).is_ok() {
                return Ok(());
            }
        }
        match self.source {
            Source::Display { .. } => self.copy_monitor(receive),
            Source::Window { id, .. } => self.print(id, receive),
        }
    }
}

/// While it lives, the screen stays on although nobody touches this computer. Whoever looks at it is somewhere
/// else, and when it comes back it can ask for a password.
struct Awake;
impl Awake {
    fn here() -> Self {
        // SAFETY: only asks for it, for as long as this thread lives.
        unsafe {
            SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED)
        };
        Self
    }
}
impl Drop for Awake {
    fn drop(&mut self) {
        // SAFETY: takes back what was asked for.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
    }
}

/// What the system offers to whoever shows a monitor: it tells when something is painted and has the
/// picture at hand. Some computers do not have it, nor any of them while the secure screen is there.
struct Duplicate {
    monitor: HMONITOR,
    source: IDXGIOutputDuplication,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    /// Of the last thing that was painted, where the processor can read it.
    copy: Option<ID3D11Texture2D>,
    /// The whole monitor is what is shown, neither turned nor with colours that a JPEG does not have.
    /// Otherwise it only tells.
    usable: bool,
    /// Something changed since it was read.
    painted: bool,
}
impl Duplicate {
    fn of(monitor: HMONITOR, whole: bool) -> Answer<Self> {
        // SAFETY: each object is used while it is alive, and counts its own references.
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
            for card in (0..).map_while(|number| factory.EnumAdapters1(number).ok()) {
                for output in (0..).map_while(|number| card.EnumOutputs(number).ok()) {
                    if output.GetDesc()?.Monitor != monitor {
                        continue;
                    }
                    let (mut device, mut context) = (None, None);
                    D3D11CreateDevice(
                        &card,
                        D3D_DRIVER_TYPE_UNKNOWN,
                        HMODULE::default(),
                        D3D11_CREATE_DEVICE_FLAG(0),
                        None,
                        D3D11_SDK_VERSION,
                        Some(&mut device),
                        None,
                        Some(&mut context),
                    )?;
                    let device = device.ok_or(E_FAIL)?;
                    let source = output.cast::<IDXGIOutput1>()?.DuplicateOutput(&device)?;
                    let wide = output
                        .cast::<IDXGIOutput6>()
                        .and_then(|output| output.GetDesc1())
                        .is_ok_and(|about| {
                            about.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020
                        });
                    let turned = !matches!(
                        source.GetDesc().Rotation,
                        DXGI_MODE_ROTATION_IDENTITY | DXGI_MODE_ROTATION_UNSPECIFIED
                    );
                    return Ok(Self {
                        monitor,
                        source,
                        device,
                        context: context.ok_or(E_FAIL)?,
                        copy: None,
                        usable: whole && !wide && !turned,
                        painted: true,
                    });
                }
            }
        }
        Err(E_FAIL.into())
    }

    /// Takes note of what was painted meanwhile. Never waits.
    fn listen(&mut self) -> Answer<bool> {
        let mut about = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut frame = None;
        // SAFETY: what is received is let go of before asking for more.
        unsafe {
            match self.source.AcquireNextFrame(0, &mut about, &mut frame) {
                Err(error) if error.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(self.painted),
                other => other?,
            }
            // Zero when only the pointer moved.
            let kept = match frame {
                Some(frame) if about.LastPresentTime != 0 => {
                    self.painted = true;
                    self.keep(&frame.cast()?)
                }
                _ => Ok(()),
            };
            self.source.ReleaseFrame()?;
            kept?;
        }
        Ok(self.painted)
    }
    fn keep(&mut self, frame: &ID3D11Texture2D) -> Answer<()> {
        if !self.usable {
            return Ok(());
        }
        // SAFETY: the copy is made with the same size and format as what it is a copy of.
        unsafe {
            if self.copy.is_none() {
                let mut about = D3D11_TEXTURE2D_DESC::default();
                frame.GetDesc(&mut about);
                about.Usage = D3D11_USAGE_STAGING;
                about.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
                (about.BindFlags, about.MiscFlags) = (0, 0);
                self.device
                    .CreateTexture2D(&about, None, Some(&mut self.copy))?;
            }
            let copy = self.copy.as_ref().ok_or(E_FAIL)?;
            self.context.CopyResource(copy, frame);
        }
        Ok(())
    }

    /// Fails when there is nothing yet: a screen where nobody has painted since this began.
    fn show(&self, (width, height): (u32, u32), receive: &mut dyn FnMut(Pixels)) -> Answer<()> {
        let copy = self.copy.as_ref().ok_or(E_FAIL)?;
        // SAFETY: the memory is there until `Unmap`, with as many rows as the texture.
        unsafe {
            let mut about = D3D11_TEXTURE2D_DESC::default();
            copy.GetDesc(&mut about);
            if (about.Width, about.Height) != (width, height)
                || about.Format != DXGI_FORMAT_B8G8R8A8_UNORM
            {
                return Err(E_FAIL.into());
            }
            let mut place = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(copy, 0, D3D11_MAP_READ, 0, Some(&mut place))?;
            let (stride, height) = (place.RowPitch as usize, height as usize);
            receive(Pixels {
                width: width as usize,
                height,
                stride,
                data: slice::from_raw_parts(place.pData.cast(), stride * height),
            });
            self.context.Unmap(copy, 0);
        }
        Ok(())
    }
}

/// Asks a window to draw itself. A program that is busy does not answer until it finishes, and the question
/// cannot be taken back, so what waits is a thread apart.
struct Printer {
    orders: Sender<u32>,
    prints: Receiver<Result<Print, Lost>>,
    /// It was asked for one that has not come yet.
    waiting: bool,
}
/// What was seen of a window, and where.
struct Print {
    seen: Rect,
    /// As the window painted it, which is smaller where the system enlarges it.
    size: (usize, usize),
    data: Vec<u8>,
}
impl Printer {
    fn start() -> Self {
        let (orders, ordered) = channel();
        let (finished, prints) = channel();
        thread::spawn(move || {
            let _pixels = Measure::in_pixels();
            let mut canvas = None;
            // Until nobody can ask for more.
            for window in ordered {
                let print = Print::of(screen::window(window), &mut canvas);
                let _ = finished.send(print);
            }
        });
        Self {
            orders,
            prints,
            waiting: false,
        }
    }
    /// Nothing while the window does not answer. It is only asked again when it does.
    fn print(&mut self, window: u32) -> Option<Result<Print, Lost>> {
        let mut patience = Duration::ZERO;
        if !self.waiting {
            patience = PATIENCE;
            // If nobody is there to do it, neither will anything come.
            let _ = self.orders.send(window);
        }
        let print = match self.prints.recv_timeout(patience) {
            Err(RecvTimeoutError::Timeout) => None,
            finished => Some(finished.unwrap_or_else(|gone| Err(trouble(gone)))),
        };
        self.waiting = print.is_none();
        print
    }
}
impl Print {
    /// The window draws itself apart, so nothing that covers it is ever captured.
    fn of(window: HWND, canvas: &mut Option<Canvas>) -> Result<Self, Lost> {
        let (all, seen) = screen::frame(window).ok_or("Window closed")?;
        let own = screen::own_size(window).ok_or("Window closed")?;
        let canvas = Canvas::with(canvas, own)?;
        // The first one also gets what the graphics card draws.
        let ways = [PW_RENDERFULLCONTENT, 0].map(PRINT_WINDOW_FLAGS);
        // SAFETY: draws in the memory of the context, which is alive.
        let print = |way| unsafe { PrintWindow(window, canvas.context, way) }.as_bool();
        if !ways.into_iter().any(print) {
            return Err(trouble(()));
        }
        let along = |length: i32, own: u32, all: u32| {
            let part = f64::from(length) * f64::from(own) / f64::from(all.max(1));
            (part.round() as usize).min(own as usize)
        };
        let across = |length| along(length, own.0, all.width);
        let down = |length| along(length, own.1, all.height);
        let (left, top) = (seen.x - all.x, seen.y - all.y);
        let corner = (across(left), down(top));
        let end = (
            across(left + seen.width as i32),
            down(top + seen.height as i32),
        );
        let size = (end.0 - corner.0, end.1 - corner.1);
        let mut data = Vec::with_capacity(size.0 * size.1 * 4);
        canvas.show(corner, size, &mut |pixels| {
            let rows = pixels.data.chunks(pixels.stride).take(pixels.height);
            rows.for_each(|row| data.extend_from_slice(&row[..pixels.width * 4]));
        });
        Ok(Self { seen, size, data })
    }
}

/// Memory where the system draws, four bytes for each point. It belongs to the thread that made it.
struct Canvas {
    context: HDC,
    bitmap: HBITMAP,
    before: HGDIOBJ,
    data: *const u8,
    size: (usize, usize),
}
impl Canvas {
    /// The one there was, if it has that size.
    fn with(canvas: &mut Option<Self>, (width, height): (u32, u32)) -> Result<&Self, Lost> {
        let size = (width as usize, height as usize);
        if canvas.as_ref().is_none_or(|canvas| canvas.size != size) {
            *canvas = None;
            *canvas = Self::new(width as i32, height as i32);
        }
        canvas.as_ref().ok_or_else(|| trouble(()))
    }
    fn new(width: i32, height: i32) -> Option<Self> {
        let about = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // From top to bottom.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: what is made here is undone in `drop`, or below when it is only half made.
        unsafe {
            let context = CreateCompatibleDC(None);
            let mut data = std::ptr::null_mut();
            let bitmap = CreateDIBSection(None, &about, DIB_RGB_COLORS, &mut data, None, 0);
            let Some(bitmap) = bitmap.ok().filter(|_| !context.is_invalid()) else {
                let _ = DeleteDC(context);
                return None;
            };
            Some(Self {
                before: SelectObject(context, bitmap.into()),
                context,
                bitmap,
                data: data.cast(),
                size: (width as usize, height as usize),
            })
        }
    }
    /// The part that begins at a corner.
    fn show(
        &self,
        (left, top): (usize, usize),
        (width, height): (usize, usize),
        receive: &mut dyn FnMut(Pixels),
    ) {
        let stride = self.size.0 * 4;
        // SAFETY: the memory of the bitmap has exactly that size, and nobody draws in it meanwhile.
        let data = unsafe {
            let _ = GdiFlush();
            slice::from_raw_parts(self.data, stride * self.size.1)
        };
        receive(Pixels {
            width,
            height,
            stride,
            data: &data[top * stride + left * 4..],
        });
    }
}
impl Drop for Canvas {
    fn drop(&mut self) {
        // SAFETY: nothing else uses them.
        unsafe {
            SelectObject(self.context, self.before);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.context);
        }
    }
}
