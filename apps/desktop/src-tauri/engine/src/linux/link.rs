//! A connection to the X server and what the rest needs to ask it.
use crate::desktop::{Monitor, OpenWindow, Rect};
use std::{collections::HashMap, sync::OnceLock};
use x11rb::{
    connection::Connection,
    errors::{ConnectionError, ReplyError},
    protocol::{
        composite::ConnectionExt as _,
        randr::{ConnectionExt as _, Output},
        res::{ClientIdMask, ClientIdSpec, ConnectionExt as _},
        xproto::{Atom, AtomEnum, ConnectionExt as _, GetGeometryReply, MapState, Screen, Window},
    },
    rust_connection::RustConnection,
};

x11rb::atom_manager! {
    pub(super) Atoms: AtomsCookie {
        CompositeClientOverlay,
        EDID,
        WM_STATE,
        _GTK_FRAME_EXTENTS,
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_CLIENT_LIST_STACKING,
        _NET_CURRENT_DESKTOP,
        _NET_SUPPORTING_WM_CHECK,
        _NET_WM_DESKTOP,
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
    /// The selection that belongs to whoever paints the effects of the desktop.
    effects: Atom,
    /// It is always the same one while the server lives.
    overlay: OnceLock<Window>,
    owner: u32,
}

/// What a locker may leave free around it, so that desktops with effects go on painting.
const EDGE: i32 = 8;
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
        Self::new(x, number, owner)
    }
    fn new(x: RustConnection, number: usize, owner: u32) -> Result<Self, String> {
        let screen = x.setup().roots[number].clone();
        let atoms = Atoms::new(&x)
            .map_err(|_| GONE)?
            .reply()
            .map_err(|_| GONE)?;
        let effects = format!("_NET_WM_CM_S{number}");
        let effects = x
            .intern_atom(false, effects.as_bytes())
            .map_err(|_| GONE)?
            .reply()
            .map_err(|_| GONE)?
            .atom;
        Ok(Self {
            x,
            screen,
            atoms,
            effects,
            overlay: OnceLock::new(),
            owner,
        })
    }
    pub fn root(&self) -> Window {
        self.screen.root
    }

    fn numbers(&self, window: Window, property: u32) -> Vec<u32> {
        self.ask(window, property).unwrap_or_default()
    }
    /// The same for whoever has to know that the window is gone, or that the server no longer answers.
    fn ask(&self, window: Window, property: u32) -> Option<Vec<u32>> {
        let kind = AtomEnum::ANY;
        let ask = self.x.get_property(false, window, property, kind, 0, 4_096);
        let reply = ask.ok()?.reply().ok()?;
        Some(reply.value32().map(Iterator::collect).unwrap_or_default())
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

    /// The process a window belongs to. The server knows it even when the program does not say, and it is
    /// zero when nobody does. Nothing when there is no answer.
    pub fn pid(&self, window: Window) -> Option<u32> {
        if let [pid, ..] = self.ask(window, self.atoms._NET_WM_PID)?[..] {
            return Some(pid);
        }
        let ask = [ClientIdSpec {
            client: window,
            mask: ClientIdMask::LOCAL_CLIENT_PID,
        }];
        let reply = match self.x.res_query_client_ids(&ask) {
            Err(ConnectionError::UnsupportedExtension) => return Some(0),
            ask => ask.ok()?.reply().ok()?,
        };
        let id = reply.ids.first().and_then(|id| id.value.first());
        Some(id.copied().unwrap_or_default())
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
                below.extend(self.inside(window).unwrap_or_default());
            }
            below.truncate(64);
            level = below;
        }
        top
    }

    /// The ones that are directly inside a window, from back to front. Nothing when it is gone.
    fn inside(&self, window: Window) -> Option<Vec<Window>> {
        let tree = self.x.query_tree(window).ok()?.reply().ok()?;
        Some(tree.children)
    }

    /// Whether touching this window would be touching Lume: its own ones and those that depend on it,
    /// like the dialog to choose a file, which can belong to another program. A window that is gone could
    /// have been one.
    pub fn is_lume(&self, top: Window) -> bool {
        self.depends_on_lume(top).unwrap_or(true)
    }
    fn depends_on_lume(&self, top: Window) -> Option<bool> {
        if self.pid(top)? == self.owner {
            return Some(true);
        }
        let mut window = self.client(top);
        for _ in 0..DEPTH {
            if self.pid(window)? == self.owner {
                return Some(true);
            }
            match self.ask(window, AtomEnum::WM_TRANSIENT_FOR.into())?[..] {
                [parent, ..] if parent != window && parent != self.root() && parent != 0 => {
                    window = parent;
                }
                _ => return Some(false),
            }
        }
        None
    }

    /// The window under a point, skipping those that let clicks through. The bare desktop is none. A point
    /// outside of the monitors is nothing at all: the pointer never leaves them, so what is aimed there
    /// would land somewhere else.
    pub fn window_at(&self, point: (i32, i32)) -> Option<Option<Window>> {
        let root = self.root();
        let (x, y) = (i16::try_from(point.0).ok()?, i16::try_from(point.1).ok()?);
        let mut screens = self.screens().ok()?.into_iter();
        if !screens.any(|(screen, _)| screen.bounds.contains(point)) {
            return None;
        }
        let found = self.x.translate_coordinates(root, root, x, y).ok()?;
        let child = found.reply().ok()?.child;
        Some((child != x11rb::NONE).then_some(child))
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

    /// Whether it is the window the person is using, and they can see it. Desktops say which one it is, and
    /// without one it is where the keyboard goes.
    pub fn in_front(&self, window: Window) -> bool {
        let first = match self.numbers(self.root(), self.atoms._NET_ACTIVE_WINDOW)[..] {
            [active, ..] => active == window,
            _ => self.focused().is_some() && self.focused() == self.top(window),
        };
        first && self.is_seen(window, None)
    }
    /// Whether some of a window is seen in a monitor. Without one, in any of them. A window can have the
    /// keyboard and be minimised, in another desktop or out of all of them.
    fn is_seen(&self, window: Window, monitor: Option<u32>) -> bool {
        if self.is_minimised(window) || self.is_in_another_desktop(window) {
            return false;
        }
        let Some((place, _)) = self.bounds(window) else {
            return false;
        };
        let mut screens = self.screens().unwrap_or_default().into_iter();
        screens.any(|(screen, _)| {
            monitor.is_none_or(|monitor| monitor == screen.id) && place.touches(&screen.bounds)
        })
    }
    fn is_in_another_desktop(&self, window: Window) -> bool {
        const EVERY_ONE: u32 = u32::MAX;
        let number = |window, property| self.numbers(window, property).first().copied();
        let current = number(self.root(), self.atoms._NET_CURRENT_DESKTOP);
        let own = number(window, self.atoms._NET_WM_DESKTOP);
        own.zip(current)
            .is_some_and(|(own, current)| own != EVERY_ONE && own != current)
    }

    /// Whether who looks at a monitor sees where the keys go, which is the child of the root that
    /// `focused` gives.
    pub fn is_written_in(&self, top: Window, monitor: u32) -> bool {
        self.is_seen(self.client(top), Some(monitor)) || self.is_nobody(top)
    }
    /// While no program has the keyboard, a window of the window manager that nobody sees keeps it. Only
    /// the keys of the desktop itself answer then.
    fn is_nobody(&self, top: Window) -> bool {
        let of_programs = !self.x.setup().resource_id_mask;
        let manager = self.numbers(self.root(), self.atoms._NET_SUPPORTING_WM_CHECK);
        let of_the_manager = |own: &Window| own & of_programs == top & of_programs;
        manager.first().is_some_and(of_the_manager)
            && !self.is_seen(top, None)
            && self.inside(top).is_some_and(|inside| inside.is_empty())
    }

    fn is_minimised(&self, window: Window) -> bool {
        let shown = quiet(self.x.get_window_attributes(window))
            .and_then(|cookie| quiet(cookie.reply()))
            .is_some_and(|attributes| attributes.map_state == MapState::VIEWABLE);
        !shown
            || self
                .numbers(window, self.atoms._NET_WM_STATE)
                .contains(&self.atoms._NET_WM_STATE_HIDDEN)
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
            order = self.inside(root).unwrap_or_default();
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
                let pid = self.pid(id)?;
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
        let own = self.children(self.root())?.into_iter();
        let mut windows: Vec<_> = own.map(|window| (window, true)).collect();
        if let Some(overlay) = self.overlay()? {
            let inside = self.children(overlay)?.into_iter();
            windows.extend(inside.map(|window| (window, false)));
        }
        let mut asked = Vec::with_capacity(windows.len());
        for (window, managed) in windows {
            let attributes = self.x.get_window_attributes(window).map_err(|_| GONE)?;
            let place = self.x.get_geometry(window).map_err(|_| GONE)?;
            asked.push((window, managed, attributes, place));
        }
        let screens = self.screens()?;
        let covers_a_screen = |place: &GetGeometryReply, edge: i32| {
            let (x, y) = (i32::from(place.x) - edge, i32::from(place.y) - edge);
            let right = x + i32::from(place.width) + 2 * edge;
            let bottom = y + i32::from(place.height) + 2 * edge;
            screens.iter().any(|(Monitor { bounds, .. }, _)| {
                x <= bounds.x
                    && y <= bounds.y
                    && right >= bounds.x + bounds.width as i32
                    && bottom >= bounds.y + bounds.height as i32
            })
        };
        for (window, managed, attributes, place) in asked {
            let attributes = unless_closed(attributes.reply())?;
            let place = unless_closed(place.reply())?;
            let (Some(attributes), Some(place)) = (attributes, place) else {
                continue;
            };
            // Lockers do not let the window manager look after them.
            let on_its_own = attributes.override_redirect || !managed;
            if attributes.map_state == MapState::VIEWABLE
                && on_its_own
                && covers_a_screen(&place, EDGE)
                && (self.is_called_like_a_locker(window)
                    || (covers_a_screen(&place, 0) && self.is_of_nobody(window)?))
            {
                return Ok(true);
            }
        }
        Ok(false)
    }
    /// The window of the server where desktops with effects paint, over all the others. Some lockers open
    /// theirs inside. It is in no list of windows, and asking for it covers the screen with it, so first
    /// it has to be known that somebody uses it.
    fn overlay(&self) -> Result<Option<Window>, String> {
        if let Some(known) = self.overlay.get() {
            return Ok(Some(*known));
        }
        let Some(programs) = quiet(self.x.res_query_clients()).map(|ask| ask.reply()) else {
            return Err(GONE.into());
        };
        let programs = unless_closed(programs)?.map(|reply| reply.clients);
        let mut asked = Vec::new();
        for program in programs.unwrap_or_default() {
            let ask = self.x.res_query_client_resources(program.resource_base);
            asked.push(ask.map_err(|_| GONE)?);
        }
        let mut used = false;
        for ask in asked {
            let has = unless_closed(ask.reply())?.map(|reply| reply.types);
            let mut has = has.into_iter().flatten();
            used |= has.any(|kind| kind.resource_type == self.atoms.CompositeClientOverlay);
        }
        if !used {
            return Ok(None);
        }
        let root = self.root();
        let _ = self.x.composite_query_version(0, 4);
        let ask = self.x.composite_get_overlay_window(root);
        let found = unless_closed(ask.map_err(|_| GONE)?.reply())?.map(|reply| reply.overlay_win);
        let _ = self.x.composite_release_overlay_window(root);
        Ok(found.map(|window| *self.overlay.get_or_init(|| window)))
    }
    fn children(&self, window: Window) -> Result<Vec<Window>, String> {
        let tree = self.x.query_tree(window).map_err(|_| GONE)?;
        let tree = unless_closed(tree.reply())?;
        Ok(tree.map(|tree| tree.children).unwrap_or_default())
    }
    fn is_called_like_a_locker(&self, window: Window) -> bool {
        let program = program(self.pid(window).unwrap_or_default());
        let says = [AtomEnum::WM_CLASS, AtomEnum::WM_NAME].map(|property| {
            let text = self.text(window, property).unwrap_or_default();
            text.to_lowercase()
        });
        let mut names = says.iter().flat_map(|text| text.split('\0'));
        LOCKERS.iter().any(|locker| program.starts_with(locker))
            || names.any(|name| LOCKERS.iter().any(|locker| name.starts_with(locker)))
    }
    /// Whether the program that opened it cannot be known. It is taken for a locker, since being wrong
    /// only makes a pause, unless it is the one that paints the effects of the desktop: that one is always
    /// there, and says who it is by owning a selection.
    fn is_of_nobody(&self, window: Window) -> Result<bool, String> {
        if !program(self.pid(window).unwrap_or_default()).is_empty() {
            return Ok(false);
        }
        let effects = self.x.get_selection_owner(self.effects).map_err(|_| GONE)?;
        let effects = unless_closed(effects.reply())?.map_or(x11rb::NONE, |reply| reply.owner);
        let of_programs = !self.x.setup().resource_id_mask;
        Ok(effects == x11rb::NONE || effects & of_programs != window & of_programs)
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
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        process::{id, Command, Stdio},
    };
    use x11rb::protocol::xproto::{CreateWindowAux, WindowClass};

    #[test]
    fn a_window_that_is_gone_could_have_been_one_of_lume() {
        let mut server = Command::new("Xvfb");
        server.args(["-displayfd", "1", "-screen", "0", "640x480x24"]);
        server.stdout(Stdio::piped()).stderr(Stdio::null());
        let Ok(mut server) = server.spawn() else {
            assert!(std::env::var_os("LUME_REQUIRE_DISPLAY").is_none());
            eprintln!("SKIPPED: Xvfb is not installed");
            return;
        };
        let mut display = String::new();
        let mut says = BufReader::new(server.stdout.take().unwrap());
        says.read_line(&mut display).unwrap();
        let connect = || x11rb::connect(Some(&format!(":{}", display.trim()))).unwrap();

        let (x, number) = connect();
        let link = Link::new(x, number, id() + 1).unwrap();
        let window = link.x.generate_id().unwrap();
        let (kind, nothing) = (WindowClass::INPUT_OUTPUT, CreateWindowAux::new());
        let _ = link
            .x
            .create_window(24, window, link.root(), 0, 0, 9, 9, 0, kind, 0, &nothing);
        assert_eq!(link.pid(window), Some(id()));
        assert!(!link.is_lume(window));
        let (x, number) = connect();
        assert!(Link::new(x, number, id()).unwrap().is_lume(window));
        let _ = link.x.destroy_window(window);
        assert_eq!(link.pid(window), None);
        assert!(link.is_lume(window));

        let _ = server.kill();
        let _ = server.wait();
        assert!(link.is_lume(window));
    }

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
