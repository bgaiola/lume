//! A connection to the X server and what the rest needs to ask it.
use crate::desktop::{Monitor, OpenWindow, Rect};
use std::collections::HashMap;
use x11rb::{
    connection::Connection,
    errors::ReplyError,
    protocol::{
        randr::{ConnectionExt as _, Output},
        res::{ClientIdMask, ClientIdSpec, ConnectionExt as _},
        xproto::{AtomEnum, ConnectionExt as _, GetGeometryReply, MapState, Screen, Window},
    },
    rust_connection::RustConnection,
};

x11rb::atom_manager! {
    pub(super) Atoms: AtomsCookie {
        EDID,
        WM_STATE,
        _GTK_FRAME_EXTENTS,
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_CLIENT_LIST_STACKING,
        _NET_WM_NAME,
        _NET_WM_PID,
        _NET_WM_STATE,
        _NET_WM_STATE_HIDDEN,
        _NET_WM_WINDOW_TYPE,
        _NET_WM_WINDOW_TYPE_DESKTOP,
        _NET_WM_WINDOW_TYPE_DOCK,
    }
}

pub(super) const GONE: &str = "Display server unavailable";
/// Window trees are shallow. This only stops a loop in a broken one.
const DEPTH: usize = 32;

pub(super) struct Link {
    pub x: RustConnection,
    pub screen: Screen,
    pub atoms: Atoms,
    owner: u32,
}

const LOCKERS: [&str; 7] = [
    "i3lock",
    "slock",
    "xlock",
    "xscreensaver",
    "xsecurelock",
    "xtrlock",
    "alock",
];
/// Nothing when nobody is known by that number, like the process an i3lock leaves behind.
fn program(pid: u32) -> String {
    let name = std::fs::read_to_string(format!("/proc/{pid}/comm"));
    name.map(|name| name.trim().into()).unwrap_or_default()
}

/// The program that asked is not told about each window that closes while it looks.
fn quiet<T, E>(result: Result<T, E>) -> Option<T> {
    result.ok()
}
/// The same for whoever has to know that the server no longer answers.
fn unless_closed<T>(reply: Result<T, ReplyError>) -> Result<Option<T>, String> {
    match reply {
        Ok(reply) => Ok(Some(reply)),
        Err(ReplyError::X11Error(_)) => Ok(None),
        Err(ReplyError::ConnectionError(_)) => Err(GONE.into()),
    }
}

impl Link {
    pub fn open(owner: u32) -> Result<Self, String> {
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            return Err("This build requires an X11 session".into());
        }
        let (x, number) = x11rb::connect(None).map_err(|_| GONE)?;
        let screen = x.setup().roots[number].clone();
        let atoms = Atoms::new(&x)
            .map_err(|_| GONE)?
            .reply()
            .map_err(|_| GONE)?;
        Ok(Self {
            x,
            screen,
            atoms,
            owner,
        })
    }
    pub fn root(&self) -> Window {
        self.screen.root
    }

    fn numbers(&self, window: Window, property: u32) -> Vec<u32> {
        let kind = AtomEnum::ANY;
        let ask = self.x.get_property(false, window, property, kind, 0, 4_096);
        let reply = quiet(ask).and_then(|cookie| quiet(cookie.reply()));
        reply
            .and_then(|reply| Some(reply.value32()?.collect()))
            .unwrap_or_default()
    }
    fn text(&self, window: Window, property: impl Into<u32>) -> Option<String> {
        let kind = AtomEnum::ANY;
        let cookie = self
            .x
            .get_property(false, window, property.into(), kind, 0, 256);
        let reply = cookie.ok()?.reply().ok()?;
        let text = String::from_utf8_lossy(&reply.value)
            .trim_matches('\0')
            .to_owned();
        (!text.trim().is_empty()).then_some(text)
    }

    /// The process a window belongs to. The server knows it even when the program does not say.
    pub fn pid(&self, window: Window) -> u32 {
        if let [pid, ..] = self.numbers(window, self.atoms._NET_WM_PID)[..] {
            return pid;
        }
        let ask = [ClientIdSpec {
            client: window,
            mask: ClientIdMask::LOCAL_CLIENT_PID,
        }];
        let ask = quiet(self.x.res_query_client_ids(&ask));
        let reply = ask.and_then(|cookie| quiet(cookie.reply()));
        reply
            .and_then(|reply| reply.ids.first()?.value.first().copied())
            .unwrap_or_default()
    }

    fn parent(&self, window: Window) -> Option<Window> {
        let parent = self.x.query_tree(window).ok()?.reply().ok()?.parent;
        (parent != x11rb::NONE).then_some(parent)
    }
    /// The child of the root that contains a window: its frame when the desktop draws one.
    pub fn top(&self, mut window: Window) -> Option<Window> {
        for _ in 0..DEPTH {
            let parent = self.parent(window)?;
            if parent == self.root() {
                return Some(window);
            }
            window = parent;
        }
        None
    }
    /// The window of the program inside a frame. Menus and tooltips have none, and are it themselves.
    fn client(&self, top: Window) -> Window {
        let mut level = vec![top];
        for _ in 0..4 {
            let mut below = Vec::new();
            for window in level {
                if !self.numbers(window, self.atoms.WM_STATE).is_empty() {
                    return window;
                }
                let tree = quiet(self.x.query_tree(window)).and_then(|c| quiet(c.reply()));
                below.extend(tree.map(|tree| tree.children).unwrap_or_default());
            }
            below.truncate(64);
            level = below;
        }
        top
    }

    /// Whether touching this window would be touching Lume: its own ones and those that depend on it,
    /// like the dialog to choose a file, which can belong to another program.
    pub fn is_lume(&self, top: Window) -> bool {
        if self.pid(top) == self.owner {
            return true;
        }
        let mut window = self.client(top);
        for _ in 0..DEPTH {
            if self.pid(window) == self.owner {
                return true;
            }
            match self.numbers(window, AtomEnum::WM_TRANSIENT_FOR.into())[..] {
                [parent, ..] if parent != window && parent != self.root() && parent != 0 => {
                    window = parent;
                }
                _ => return false,
            }
        }
        true
    }

    /// The window under a point, skipping those that let clicks through. The bare desktop is none, and
    /// a point outside of it is nothing at all.
    pub fn window_at(&self, (x, y): (i32, i32)) -> Option<Option<Window>> {
        let root = self.root();
        let size = self.x.get_geometry(root).ok()?;
        let (x, y) = (i16::try_from(x).ok()?, i16::try_from(y).ok()?);
        let found = self.x.translate_coordinates(root, root, x, y).ok()?;
        let size = size.reply().ok()?;
        let inside = (0..i32::from(size.width)).contains(&x.into())
            && (0..i32::from(size.height)).contains(&y.into());
        let child = found.reply().ok()?.child;
        inside.then_some((child != x11rb::NONE).then_some(child))
    }

    /// The window that receives the keyboard, or the one under the pointer when it goes there.
    pub fn focused(&self) -> Option<Window> {
        const FOLLOWS_POINTER: Window = 1;
        let focus = self.x.get_input_focus().ok()?.reply().ok()?.focus;
        if focus == FOLLOWS_POINTER || focus == self.root() {
            let pointer = self.x.query_pointer(self.root()).ok()?.reply().ok()?;
            return (pointer.child != x11rb::NONE).then_some(pointer.child);
        }
        (focus != x11rb::NONE)
            .then_some(focus)
            .and_then(|focus| self.top(focus))
    }

    /// The window the person is using. Desktops say it, and without one it is where the keyboard goes.
    pub fn in_front(&self, window: Window) -> bool {
        match self.numbers(self.root(), self.atoms._NET_ACTIVE_WINDOW)[..] {
            [active, ..] => active == window,
            _ => self.focused().is_some() && self.focused() == self.top(window),
        }
    }

    pub fn is_minimised(&self, window: Window) -> bool {
        let shown = quiet(self.x.get_window_attributes(window))
            .and_then(|cookie| quiet(cookie.reply()))
            .is_some_and(|attributes| attributes.map_state == MapState::VIEWABLE);
        !shown
            || self
                .numbers(window, self.atoms._NET_WM_STATE)
                .contains(&self.atoms._NET_WM_STATE_HIDDEN)
    }
    pub fn exists(&self, window: Window) -> bool {
        quiet(self.x.get_geometry(window)).is_some_and(|cookie| cookie.reply().is_ok())
    }

    /// Where the content of a window is, and how much its own shadow takes on the left and on top.
    pub fn bounds(&self, window: Window) -> Option<(Rect, (i16, i16))> {
        let place = self.x.translate_coordinates(window, self.root(), 0, 0);
        let size = self.x.get_geometry(window).ok()?.reply().ok()?;
        let place = place.ok()?.reply().ok()?;
        let shadow = self.numbers(window, self.atoms._GTK_FRAME_EXTENTS);
        let [left, right, top, bottom] = match shadow[..] {
            [left, right, top, bottom] => [left, right, top, bottom],
            _ => [0; 4],
        };
        let bounds = Rect {
            x: i32::from(place.dst_x) + left as i32,
            y: i32::from(place.dst_y) + top as i32,
            width: u32::from(size.width).checked_sub(left + right)?,
            height: u32::from(size.height).checked_sub(top + bottom)?,
        };
        Some((bounds, (left as i16, top as i16)))
    }

    /// From front to back.
    pub fn windows(&self) -> Vec<OpenWindow> {
        let root = self.root();
        let mut order = self.numbers(root, self.atoms._NET_CLIENT_LIST_STACKING);
        if order.is_empty() {
            order = self.numbers(root, self.atoms._NET_CLIENT_LIST);
        }
        if order.is_empty() {
            let tree = quiet(self.x.query_tree(root)).and_then(|c| quiet(c.reply()));
            order = tree.map(|tree| tree.children).unwrap_or_default();
        }
        let part_of_the_desktop = |window| {
            let kinds = self.numbers(window, self.atoms._NET_WM_WINDOW_TYPE);
            kinds.contains(&self.atoms._NET_WM_WINDOW_TYPE_DESKTOP)
                || kinds.contains(&self.atoms._NET_WM_WINDOW_TYPE_DOCK)
        };
        let mut names = HashMap::new();
        order
            .into_iter()
            .rev()
            .filter(|window| !self.is_minimised(*window) && !part_of_the_desktop(*window))
            .filter_map(|id| {
                let pid = self.pid(id);
                let title = self
                    .text(id, self.atoms._NET_WM_NAME)
                    .or_else(|| self.text(id, AtomEnum::WM_NAME))?;
                let bounds = self.bounds(id)?.0;
                if pid == self.owner || self.is_lume(self.top(id)?) {
                    return None;
                }
                let app = names
                    .entry(pid)
                    .or_insert_with(|| self.app(id, pid))
                    .clone();
                Some(OpenWindow {
                    id,
                    pid,
                    title,
                    app,
                    bounds,
                })
            })
            .collect()
    }
    fn app(&self, window: Window, pid: u32) -> String {
        // Two names end in zero: the instance and the class, which is the one people know.
        let class = self.text(window, AtomEnum::WM_CLASS);
        let class = class.as_deref().and_then(|both| both.rsplit('\0').next());
        match class {
            Some(name) if !name.is_empty() => name.into(),
            _ => program(pid),
        }
    }

    /// Whether one of the programs that lock the session on their own, and tell nobody, covers a screen.
    pub fn has_locker(&self) -> Result<bool, String> {
        let tree = self.x.query_tree(self.root()).map_err(|_| GONE)?;
        let windows = tree.reply().map_err(|_| GONE)?.children;
        // The one where desktops with effects paint is of the server itself.
        let of_programs = !self.x.setup().resource_id_mask;
        let mut asked = Vec::with_capacity(windows.len());
        for window in windows.into_iter().filter(|id| id & of_programs != 0) {
            let attributes = self.x.get_window_attributes(window).map_err(|_| GONE)?;
            let place = self.x.get_geometry(window).map_err(|_| GONE)?;
            asked.push((window, attributes, place));
        }
        let screens = self.screens()?;
        let covers_a_screen = |place: &GetGeometryReply| {
            let (x, y) = (i32::from(place.x), i32::from(place.y));
            let (right, bottom) = (x + i32::from(place.width), y + i32::from(place.height));
            screens.iter().any(|(Monitor { bounds, .. }, _)| {
                x <= bounds.x
                    && y <= bounds.y
                    && right >= bounds.x + bounds.width as i32
                    && bottom >= bounds.y + bounds.height as i32
            })
        };
        for (window, attributes, place) in asked {
            let attributes = unless_closed(attributes.reply())?;
            let place = unless_closed(place.reply())?;
            let on_its_own = attributes
                .is_some_and(|a| a.override_redirect && a.map_state == MapState::VIEWABLE);
            if on_its_own && place.as_ref().is_some_and(covers_a_screen) && self.may_lock(window) {
                return Ok(true);
            }
        }
        Ok(false)
    }
    /// Whether a window that covers a screen calls itself like one of those programs, or nobody knows
    /// whose it is. Being wrong only makes a pause.
    fn may_lock(&self, window: Window) -> bool {
        let program = program(self.pid(window));
        let says = [AtomEnum::WM_CLASS, AtomEnum::WM_NAME].map(|property| {
            let text = self.text(window, property).unwrap_or_default();
            text.to_lowercase()
        });
        let mut names = says.iter().flat_map(|text| text.split('\0'));
        program.is_empty()
            || LOCKERS.iter().any(|locker| program.starts_with(locker))
            || names.any(|name| LOCKERS.iter().any(|locker| name.starts_with(locker)))
    }

    pub fn monitors(&self) -> Result<Vec<Monitor>, String> {
        let screens = self.screens()?.into_iter();
        Ok(screens
            .map(|(mut monitor, output)| {
                monitor.name = output.and_then(|o| self.model(o)).unwrap_or_default();
                monitor
            })
            .collect())
    }
    /// Quicker, for each time something is done on one of them.
    pub fn monitor(&self, id: u32) -> Option<Rect> {
        let screens = self.screens().ok()?;
        let found = screens.iter().find(|(monitor, _)| monitor.id == id);
        found.map(|(monitor, _)| monitor.bounds)
    }
    fn screens(&self) -> Result<Vec<(Monitor, Option<Output>)>, String> {
        let found = quiet(self.x.randr_get_monitors(self.root(), true))
            .and_then(|cookie| quiet(cookie.reply()))
            .map(|reply| reply.monitors)
            .unwrap_or_default();
        let mut screens: Vec<(Monitor, Option<Output>)> = Vec::new();
        for found in &found {
            let bounds = Rect {
                x: found.x.into(),
                y: found.y.into(),
                width: found.width.into(),
                height: found.height.into(),
            };
            if bounds.width == 0 || bounds.height == 0 {
                continue;
            }
            // Two screens showing the same are one for whoever chooses.
            if let Some((twin, _)) = screens.iter_mut().find(|(m, _)| m.bounds == bounds) {
                twin.primary |= found.primary;
                continue;
            }
            let monitor = Monitor {
                id: found.name,
                name: String::new(),
                bounds,
                primary: found.primary,
            };
            screens.push((monitor, found.outputs.first().copied()));
        }
        if screens.is_empty() {
            // Without the extension the server only has one.
            let size = self.x.get_geometry(self.root()).map_err(|_| GONE)?;
            let size = size.reply().map_err(|_| GONE)?;
            let monitor = Monitor {
                id: self.root(),
                name: String::new(),
                bounds: Rect {
                    x: 0,
                    y: 0,
                    width: size.width.into(),
                    height: size.height.into(),
                },
                primary: true,
            };
            screens.push((monitor, None));
        }
        Ok(screens)
    }
    fn model(&self, output: Output) -> Option<String> {
        let kind = AtomEnum::ANY;
        let ask =
            self.x
                .randr_get_output_property(output, self.atoms.EDID, kind, 0, 64, false, false);
        model(&ask.ok()?.reply().ok()?.data)
    }
}

/// The name a monitor gives itself: one of the four descriptors of 18 bytes of its EDID.
fn model(edid: &[u8]) -> Option<String> {
    let (descriptors, _) = edid.get(54..126)?.as_chunks::<18>();
    let name = descriptors
        .iter()
        .filter(|descriptor| descriptor.starts_with(&[0, 0, 0, 0xFC]))
        .map(|descriptor| &descriptor[5..])
        .next()?;
    let end = name.iter().position(|byte| *byte == b'\n');
    let name: String = name[..end.unwrap_or(name.len())]
        .iter()
        .filter(|byte| byte.is_ascii_graphic() || **byte == b' ')
        .map(|byte| char::from(*byte))
        .collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.into())
}

#[cfg(test)]
mod tests {
    use super::model;

    #[test]
    fn reads_the_name_of_a_monitor() {
        let mut edid = [0; 128];
        edid[54..59].copy_from_slice(&[0, 0, 0, 0xFF, 0]);
        edid[72..90].copy_from_slice(b"\0\0\0\xFC\0DELL U2720Q\n ");
        assert_eq!(model(&edid).as_deref(), Some("DELL U2720Q"));
        edid[72..90].copy_from_slice(b"\0\0\0\xFC\0\x01\n           ");
        assert_eq!(model(&edid), None);
        assert_eq!(model(&edid[..100]), None);
        assert_eq!(model(&[]), None);
    }
}
