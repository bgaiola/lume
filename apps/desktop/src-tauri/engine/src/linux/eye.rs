//! Captures a monitor or a window. The server says when something is painted, so a still screen costs
//! nothing.
use super::{link::Link, lock::SessionLock};
use crate::desktop::{Capture, Lost, Pixels, Rect, Sight, Source};
use std::{
    ptr::NonNull,
    sync::Arc,
    time::{Duration, Instant},
};
use x11rb::{
    connection::Connection,
    protocol::{
        composite::{ConnectionExt as _, Redirect},
        damage::{ConnectionExt as _, ReportLevel},
        randr::{ConnectionExt as _, NotifyMask},
        shm::ConnectionExt as _,
        xproto::{ConnectionExt as _, ImageFormat, ImageOrder},
        Event,
    },
    NONE,
};

/// The place of a monitor can change without an event on old servers.
const REVIEW: Duration = Duration::from_secs(1);

pub(super) struct Eye {
    link: Link,
    lock: Arc<SessionLock>,
    source: Source,
    segment: Option<Segment>,
    /// The extension tells what is painted.
    announces: bool,
    damage: u32,
    painted: bool,
    bounds: Rect,
    shadow: (i16, i16),
    /// When the place of the monitor was looked up. Nothing when it has to be looked up again.
    reviewed: Option<Instant>,
    converted: Vec<u8>,
}

fn lost<E>(_: E) -> Lost {
    Lost::Trouble("Screen capture failed".into())
}

impl Eye {
    pub fn open(link: Link, lock: Arc<SessionLock>, source: Source) -> Result<Self, Lost> {
        let x = &link.x;
        let shown = match source {
            Source::Display { .. } => link.root(),
            Source::Window { id, .. } => {
                // The server keeps the whole window apart, so nothing that covers it is ever captured.
                x.composite_query_version(0, 4)
                    .map_err(lost)?
                    .reply()
                    .map_err(lost)?;
                x.composite_redirect_window(id, Redirect::AUTOMATIC)
                    .map_err(lost)?;
                id
            }
        };
        x.randr_select_input(
            link.root(),
            NotifyMask::SCREEN_CHANGE | NotifyMask::CRTC_CHANGE | NotifyMask::OUTPUT_CHANGE,
        )
        .map_err(lost)?;
        let damage = x.generate_id().map_err(lost)?;
        let version = x
            .damage_query_version(1, 1)
            .ok()
            .and_then(|c| c.reply().ok());
        let announces = version.is_some()
            && x.damage_create(damage, shown, ReportLevel::NON_EMPTY)
                .map_err(lost)?
                .check()
                .is_ok();
        Ok(Self {
            link,
            lock,
            source,
            segment: None,
            announces,
            damage,
            painted: true,
            bounds: Rect::default(),
            shadow: (0, 0),
            reviewed: None,
            converted: Vec::new(),
        })
    }

    fn read_events(&mut self) -> Result<(), Lost> {
        while let Some(event) = self.link.x.poll_for_event().map_err(lost)? {
            match event {
                Event::DamageNotify(_) => self.painted = true,
                Event::RandrNotify(_) | Event::RandrScreenChangeNotify(_) => self.reviewed = None,
                _ => {}
            }
        }
        Ok(())
    }

    fn look_at_monitor(&mut self, id: u32) -> Result<(), Lost> {
        if self.reviewed.is_some_and(|last| last.elapsed() < REVIEW) {
            return Ok(());
        }
        let place = self.link.monitor(id);
        self.bounds = place.ok_or_else(|| Lost::Ended("Monitor disconnected".into()))?;
        self.reviewed = Some(Instant::now());
        Ok(())
    }

    /// False when it is not the window the person is using.
    fn look_at_window(&mut self, id: u32, pid: u32) -> Result<bool, Lost> {
        // Numbers are used again after a window closes.
        if !self.link.exists(id) || self.link.pid(id) != pid {
            return Err(Lost::Ended("Window closed".into()));
        }
        if self.link.is_minimised(id) || !self.link.in_front(id) {
            return Ok(false);
        }
        let Some((bounds, shadow)) = self.link.bounds(id) else {
            return Ok(false);
        };
        (self.bounds, self.shadow) = (bounds, shadow);
        Ok(true)
    }

    fn capture(&mut self, drawable: u32, x: i16, y: i16) -> Result<(usize, u8, Vec<u8>), Lost> {
        let (width, height) = (self.bounds.width as u16, self.bounds.height as u16);
        let connection = &self.link.x;
        let rows = |depth: u8| {
            let formats = &connection.setup().pixmap_formats;
            let format = formats.iter().find(|format| format.depth == depth);
            format.map(|format| {
                let bits = usize::from(width) * usize::from(format.bits_per_pixel);
                let pad = usize::from(format.scanline_pad);
                bits.div_ceil(pad) * pad / 8
            })
        };
        let needed = usize::from(width) * usize::from(height) * 4;
        if self.segment.as_ref().is_none_or(|s| s.size < needed) {
            if let Some(small) = self.segment.take() {
                connection.shm_detach(small.id).map_err(lost)?;
            }
            self.segment = Segment::new(&self.link, needed);
        }
        let everything = !0;
        let format = ImageFormat::Z_PIXMAP;
        if let Some(segment) = &self.segment {
            let ask = connection.shm_get_image(
                drawable,
                x,
                y,
                width,
                height,
                everything,
                format.into(),
                segment.id,
                0,
            );
            let reply = ask.map_err(lost)?.reply().map_err(lost)?;
            return Ok((
                rows(reply.depth).ok_or("Unknown colours")?,
                reply.depth,
                Vec::new(),
            ));
        }
        // The server is in another machine or container.
        let ask = connection.get_image(format, drawable, x, y, width, height, everything);
        let reply = ask.map_err(lost)?.reply().map_err(lost)?;
        Ok((
            rows(reply.depth).ok_or("Unknown colours")?,
            reply.depth,
            reply.data,
        ))
    }
}

impl Capture for Eye {
    fn look(&mut self) -> Result<Sight, Lost> {
        self.read_events()?;
        if self.lock.is_locked() {
            return Ok(Sight::Secure);
        }
        let ready = match self.source {
            Source::Display { id } => self.look_at_monitor(id).map(|()| true),
            Source::Window { id, pid } => self.look_at_window(id, pid),
        };
        if !ready? {
            return Ok(Sight::Covered);
        }
        let pointer = self.link.x.query_pointer(self.link.root()).map_err(lost)?;
        let pointer = pointer.reply().map_err(lost)?;
        Ok(Sight::Visible {
            bounds: self.bounds,
            pointer: Some((pointer.root_x.into(), pointer.root_y.into())),
        })
    }

    fn changed(&mut self) -> bool {
        // An error here is an error in the next look too.
        let _ = self.read_events();
        !self.announces || self.painted
    }

    fn grab(&mut self, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost> {
        self.painted = false;
        if self.announces {
            // Before looking, so whatever is painted from now on is announced again.
            self.link
                .x
                .damage_subtract(self.damage, NONE, NONE)
                .map_err(lost)?;
        }
        let (stride, depth, data) = match self.source {
            Source::Display { .. } => {
                let (x, y) = (self.bounds.x as i16, self.bounds.y as i16);
                self.capture(self.link.root(), x, y)?
            }
            Source::Window { id, .. } => {
                // A window that changes its size has a new one.
                let pixmap = self.link.x.generate_id().map_err(lost)?;
                let named = self.link.x.composite_name_window_pixmap(id, pixmap);
                named.map_err(lost)?.check().map_err(lost)?;
                let (x, y) = self.shadow;
                let captured = self.capture(pixmap, x, y);
                self.link.x.free_pixmap(pixmap).map_err(lost)?;
                captured?
            }
        };
        let shared = self.segment.as_ref().map(Segment::bytes);
        let data = if data.is_empty() {
            shared.unwrap_or_default()
        } else {
            &data
        };
        let (width, height) = (self.bounds.width as usize, self.bounds.height as usize);
        let data = data.get(..stride * height).ok_or("Incomplete picture")?;
        if depth == 24 || depth == 32 {
            receive(Pixels {
                width,
                height,
                stride,
                data,
            });
            return Ok(());
        }
        let little = self.link.x.setup().image_byte_order == ImageOrder::LSB_FIRST;
        convert(&mut self.converted, data, stride, width, depth, little)?;
        receive(Pixels {
            width,
            height,
            stride: width * 4,
            data: &self.converted,
        });
        Ok(())
    }
}

/// Screens with fewer colours, common in virtual machines, or with more.
fn convert(
    into: &mut Vec<u8>,
    from: &[u8],
    stride: usize,
    width: usize,
    depth: u8,
    little: bool,
) -> Result<(), Lost> {
    into.clear();
    if stride == 0 || !little {
        return Err("Unknown colours".into());
    }
    for row in from.chunks_exact(stride) {
        match depth {
            16 => row.as_chunks::<2>().0.iter().take(width).for_each(|pixel| {
                let pixel = u16::from_le_bytes(*pixel);
                let five = |value: u16| (value & 31) as u8 * 8 + (value & 31) as u8 / 4;
                let six = |value: u16| (value & 63) as u8 * 4 + (value & 63) as u8 / 16;
                into.extend([five(pixel), six(pixel >> 5), five(pixel >> 11), 0]);
            }),
            30 => row.as_chunks::<4>().0.iter().take(width).for_each(|pixel| {
                let pixel = u32::from_le_bytes(*pixel);
                into.extend([
                    (pixel >> 2) as u8,
                    (pixel >> 12) as u8,
                    (pixel >> 22) as u8,
                    0,
                ]);
            }),
            _ => return Err("Unknown colours".into()),
        }
    }
    Ok(())
}

/// Memory the server writes to directly. Disappears with the two processes that use it.
struct Segment {
    id: u32,
    size: usize,
    address: NonNull<u8>,
}
impl Segment {
    fn new(link: &Link, size: usize) -> Option<Self> {
        link.x.shm_query_version().ok()?.reply().ok()?;
        let id = link.x.generate_id().ok()?;
        // SAFETY: a new private segment. It is marked for removal once both sides have it.
        unsafe {
            let handle = libc::shmget(libc::IPC_PRIVATE, size, libc::IPC_CREAT | 0o600);
            if handle < 0 {
                return None;
            }
            let address = libc::shmat(handle, std::ptr::null(), 0);
            let attached = address as isize != -1
                && link
                    .x
                    .shm_attach(id, handle as u32, false)
                    .ok()
                    .is_some_and(|cookie| cookie.check().is_ok());
            libc::shmctl(handle, libc::IPC_RMID, std::ptr::null_mut());
            if address as isize == -1 {
                return None;
            }
            let segment = Self {
                id,
                size,
                address: NonNull::new(address.cast())?,
            };
            attached.then_some(segment)
        }
    }
    fn bytes(&self) -> &[u8] {
        // SAFETY: `size` bytes that live as long as this. The server only writes when it is asked.
        unsafe { std::slice::from_raw_parts(self.address.as_ptr(), self.size) }
    }
}
impl Drop for Segment {
    fn drop(&mut self) {
        // SAFETY: attached in `new` and not used after this.
        unsafe { libc::shmdt(self.address.as_ptr().cast()) };
    }
}

#[cfg(test)]
mod tests {
    use super::convert;

    #[test]
    fn screens_with_other_colours_look_the_same() {
        let mut pixels = Vec::new();
        let row = [0xF800u16, 0x07E0, 0x001F, 0xFFFF].map(u16::to_le_bytes);
        let row = [row.concat(), vec![9; 2]].concat();
        assert_eq!(convert(&mut pixels, &row, 10, 4, 16, true), Ok(()));
        let expected = [
            [0, 0, 255, 0],
            [0, 255, 0, 0],
            [255, 0, 0, 0],
            [255, 255, 255, 0],
        ];
        assert_eq!(pixels, expected.concat());

        let row = [0x3FF0_0000u32, 0x000F_FC00, 0x0000_03FF, 0x3FFF_FFFF].map(u32::to_le_bytes);
        assert_eq!(convert(&mut pixels, &row.concat(), 16, 4, 30, true), Ok(()));
        assert_eq!(pixels, expected.concat());
        assert!(convert(&mut pixels, &[0; 4], 4, 4, 8, true).is_err());
    }
}
