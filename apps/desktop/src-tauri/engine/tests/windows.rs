//! The real thing on Windows: a window with a box to write in, seen and controlled the way a technician
//! would. It takes the mouse and the keyboard of this computer while it lasts.
#![cfg(windows)]
mod common;

use common::{monitor::Second, *};
use lume_engine::{Button, ManualInput, Modifier, Rect};
use std::{
    ffi::c_void,
    ops::Deref,
    process::{Child, Command},
    sync::{
        atomic::{AtomicU16, Ordering::Relaxed},
        mpsc::channel,
        Mutex, MutexGuard, PoisonError,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows::{
    core::{s, w, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{COLORREF, FILETIME, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{
            BeginPaint, ClientToScreen, CreateSolidBrush, DeleteObject, EndPaint, FillRect, GetDC,
            MonitorFromPoint, ReleaseDC, SetBkColor, TextOutW, HDC, MONITOR_DEFAULTTONULL,
            PAINTSTRUCT,
        },
        Security::{
            Authorization::ConvertStringSidToSidW, DuplicateTokenEx, GetLengthSid,
            SecurityAnonymous, SetTokenInformation, TokenIntegrityLevel, TokenPrimary,
            SID_AND_ATTRIBUTES, TOKEN_ALL_ACCESS, TOKEN_DUPLICATE, TOKEN_MANDATORY_LABEL,
            TOKEN_QUERY,
        },
        System::{
            LibraryLoader::{GetModuleHandleW, GetProcAddress},
            StationsAndDesktops::{
                CloseDesktop, CreateDesktopExW, OpenDesktopW, SwitchDesktop, DESKTOP_CONTROL_FLAGS,
                DESKTOP_CREATEWINDOW, DESKTOP_SWITCHDESKTOP, HDESK,
            },
            SystemServices::SE_GROUP_INTEGRITY,
            Threading::{
                AttachThreadInput, CreateProcessAsUserW, GetCurrentProcess, GetCurrentThreadId,
                GetExitCodeProcess, GetProcessTimes, OpenProcessToken, WaitForSingleObject,
                PROCESS_CREATION_FLAGS, PROCESS_INFORMATION, STARTUPINFOW,
            },
        },
        UI::{
            HiDpi::{
                GetDpiForMonitor, SetProcessDpiAwarenessContext, SetThreadDpiAwarenessContext,
                DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, DPI_AWARENESS_CONTEXT_UNAWARE,
                MDT_EFFECTIVE_DPI,
            },
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, ReleaseCapture, SendInput, SetCapture, SetFocus, SwapMouseButton,
                INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEINPUT,
                VIRTUAL_KEY, VK_CONTROL, VK_LBUTTON, VK_LWIN, VK_MENU, VK_SHIFT,
            },
            WindowsAndMessaging::*,
        },
    },
};

const RED: u32 = 0xC8_1E_1E;
const TITLE: &str = "Pedido 1024";
const OPEN_MENU: u32 = WM_APP;
const BE_BUSY: u32 = WM_APP + 1;
const BUSY: Duration = Duration::from_millis(400);
/// Belongs to no program: the window of the test is then of somebody else.
const NOBODY: u32 = 1;
/// The program does something else as soon as it knows that this key is down, before what comes after.
static STOPS_AT: AtomicU16 = AtomicU16::new(0);

/// What the board has received, and the modifiers that were down in that moment.
#[derive(Default)]
struct Notes {
    held: Vec<&'static str>,
    written: Vec<String>,
}
static NOTES: Mutex<Notes> = Mutex::new(Notes {
    held: Vec::new(),
    written: Vec::new(),
});
fn notes() -> MutexGuard<'static, Notes> {
    NOTES.lock().unwrap_or_else(PoisonError::into_inner)
}
fn note(what: &str) {
    let mut notes = notes();
    let held: String = notes.held.iter().map(|name| format!("{name}+")).collect();
    notes.written.push(held + what);
}

unsafe extern "system" fn board(window: HWND, what: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let turns = (w.0 >> 16) as i16 / WHEEL_DELTA as i16;
    let grabbed = w.0 & 1 != 0;
    let modifier = match VIRTUAL_KEY(w.0 as u16) {
        VK_CONTROL => Some("Control"),
        VK_SHIFT => Some("Shift"),
        VK_MENU => Some("Alt"),
        VK_LWIN => Some("Meta"),
        _ => None,
    };
    let paint = |context: HDC| {
        let mut area = RECT::default();
        // SAFETY: the context is the one Windows gave to paint this window.
        unsafe {
            GetClientRect(window, &mut area).unwrap();
            let red = CreateSolidBrush(COLORREF(u32::from_be_bytes([0, 0x1E, 0x1E, 0xC8])));
            FillRect(context, &area, red);
            let _ = DeleteObject(red.into());
        }
    };
    match (what, modifier) {
        (WM_LBUTTONDOWN, _) => {
            // SAFETY: like any program that draws with the mouse.
            unsafe {
                let _ = SetFocus(Some(window));
                SetCapture(window);
            }
            note("down");
        }
        (WM_LBUTTONUP, _) => {
            // SAFETY: the other half.
            let _ = unsafe { ReleaseCapture() };
            note("up");
        }
        (WM_LBUTTONDBLCLK, _) => note("double"),
        (WM_RBUTTONUP, _) => note("menu"),
        (WM_MOUSEWHEEL, _) => note(&format!("wheel {turns}")),
        (WM_MOUSEHWHEEL, _) => note(&format!("sideways {turns}")),
        (WM_MOUSEMOVE, _) if grabbed => note("drag"),
        (WM_KEYDOWN | WM_SYSKEYDOWN, Some(name)) => {
            let mut notes = notes();
            if !notes.held.contains(&name) {
                notes.held.push(name);
            }
        }
        (WM_KEYUP | WM_SYSKEYUP, Some(name)) => notes().held.retain(|held| *held != name),
        (WM_KEYDOWN | WM_SYSKEYDOWN, None) => note(&format!("{:X}", w.0)),
        (WM_PAINT, _) => {
            let mut about = PAINTSTRUCT::default();
            // SAFETY: the usual way of painting a window.
            unsafe {
                paint(BeginPaint(window, &mut about));
                let _ = EndPaint(window, &about);
            }
        }
        (OPEN_MENU, _) => {
            // SAFETY: a menu of this window, which waits here until something is chosen.
            unsafe {
                let menu = CreatePopupMenu().unwrap();
                AppendMenuW(menu, MF_STRING, 1, w!("Abrir")).unwrap();
                AppendMenuW(menu, MF_STRING, 2, w!("Borrar")).unwrap();
                let chosen = TrackPopupMenu(menu, TPM_RETURNCMD, 300, 300, None, window, None);
                note(&format!("chosen {}", chosen.0));
                let _ = DestroyMenu(menu);
            }
        }
        (BE_BUSY, _) => thread::sleep(Duration::from_millis(w.0 as u64)),
        // How Wine asks for a picture of a window.
        (WM_PRINTCLIENT, _) => paint(HDC(w.0 as *mut c_void)),
        // SAFETY: ends the loop of this thread.
        (WM_DESTROY, _) => unsafe { PostQuitMessage(0) },
        // SAFETY: what is not interesting.
        _ => return unsafe { DefWindowProcW(window, what, w, l) },
    }
    LRESULT(0)
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Ordinary,
    /// Its box is like the one of Notepad in Windows 11.
    LikeNotepad,
    /// Made before there were screens with larger letters: the system enlarges what it paints.
    Old,
}

struct Board {
    window: isize,
    text: isize,
    thread: Option<JoinHandle<()>>,
}
impl Board {
    fn open(title: &str, place: Rect) -> Self {
        Self::start(title, place, Kind::Ordinary)
    }
    fn start(title: &str, place: Rect, what: Kind) -> Self {
        let (tell, told) = channel();
        let title = HSTRING::from(title);
        let thread = thread::spawn(move || {
            // SAFETY: an ordinary window with an ordinary child, both of this thread.
            unsafe {
                if what == Kind::Old {
                    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_UNAWARE);
                }
                let program = GetModuleHandleW(None).unwrap().into();
                let class = WNDCLASSW {
                    style: CS_DBLCLKS,
                    lpfnWndProc: Some(board),
                    hInstance: program,
                    hCursor: LoadCursorW(None, IDC_ARROW).unwrap(),
                    lpszClassName: w!("LumeBoard"),
                    ..Default::default()
                };
                RegisterClassW(&class);
                let open = |kind: PCWSTR, title: &HSTRING, style, place: Rect, parent| {
                    CreateWindowExW(
                        WINDOW_EX_STYLE(0),
                        kind,
                        title,
                        style,
                        place.x,
                        place.y,
                        place.width as i32,
                        place.height as i32,
                        parent,
                        None,
                        Some(program),
                        None,
                    )
                    .unwrap()
                };
                let style = WS_OVERLAPPEDWINDOW | WS_VISIBLE;
                let window = open(w!("LumeBoard"), &title, style, place, None);
                let several_lines = WINDOW_STYLE(ES_MULTILINE as u32 | ES_AUTOVSCROLL as u32);
                let style = WS_CHILD | WS_VISIBLE | several_lines;
                let inside = Rect {
                    x: 0,
                    y: 0,
                    width: place.width,
                    height: 80,
                };
                let mut kind = w!("EDIT");
                if what == Kind::LikeNotepad {
                    let mut class = WNDCLASSW::default();
                    GetClassInfoW(None, kind, &mut class).unwrap();
                    kind = w!("RichEditD2DPT");
                    class.lpszClassName = kind;
                    class.hInstance = program;
                    RegisterClassW(&class);
                }
                let text = open(kind, &HSTRING::new(), style, inside, Some(window));
                tell.send((window.0 as isize, text.0 as isize)).unwrap();
                let mut message = MSG::default();
                while GetMessageW(&mut message, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&message);
                    DispatchMessageW(&message);
                    if what == Kind::LikeNotepad && message.message == WM_CHAR {
                        look_at_the_word(message.wParam);
                    }
                    let key = message.wParam.0 as u16;
                    if message.message == WM_KEYDOWN
                        && STOPS_AT.compare_exchange(key, 0, Relaxed, Relaxed).is_ok()
                    {
                        thread::sleep(BUSY);
                    }
                }
            }
        });
        let (window, text) = told.recv().unwrap();
        let thread = Some(thread);
        Self {
            window,
            text,
            thread,
        }
    }
    fn window(&self) -> HWND {
        HWND(self.window as *mut c_void)
    }
    fn place(&self, x: i32, y: i32) -> (i32, i32) {
        place(self.window(), x, y)
    }
    fn written(&self) -> String {
        let mut text = [0u16; 4096];
        let (length, place) = (WPARAM(text.len()), LPARAM(text.as_mut_ptr() as isize));
        // SAFETY: the length is the one of `text`.
        let length = unsafe {
            let edit = HWND(self.text as *mut c_void);
            SendMessageW(edit, WM_GETTEXT, Some(length), Some(place)).0
        };
        // Some letters arrive in two halves.
        String::from_utf16_lossy(&text[..length as usize])
    }
    fn writes(&self, expected: &str) {
        let limit = Instant::now() + Duration::from_secs(5);
        while self.written() != expected && Instant::now() < limit {
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(self.written(), expected);
    }
    /// What it has received since the last time.
    fn received(&self) -> Vec<String> {
        thread::sleep(Duration::from_millis(200));
        let mut written = std::mem::take(&mut notes().written);
        // As many movements as the system wants.
        written.dedup();
        written
    }
}
impl Drop for Board {
    fn drop(&mut self) {
        // SAFETY: asks it to close, like the cross in its corner.
        let _ = unsafe { PostMessageW(Some(self.window()), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        let _ = self.thread.take().map(JoinHandle::join);
    }
}

/// What Notepad does in Windows 11 when a word ends. It takes a while, and what arrives meanwhile is taken
/// together: then Windows says of each letter what the last one was.
fn look_at_the_word(letter: WPARAM) {
    let letter = char::from_u32(letter.0 as u32);
    if letter.is_some_and(char::is_alphanumeric) {
        return;
    }
    thread::sleep(Duration::from_millis(5));
    let mut waiting = vec![MSG::default()];
    // SAFETY: the messages of the windows of this thread.
    unsafe {
        let next = |message| PeekMessageW(message, None, WM_KEYFIRST, WM_KEYLAST, PM_REMOVE);
        while next(waiting.last_mut().unwrap()).as_bool() {
            waiting.push(MSG::default());
        }
        waiting.pop();
        for message in &waiting {
            let _ = TranslateMessage(message);
            DispatchMessageW(message);
        }
    }
}

/// A point of the board, below the box, on the screen.
fn place(board: HWND, x: i32, y: i32) -> (i32, i32) {
    let mut point = POINT { x, y: 100 + y };
    // SAFETY: only a question.
    assert!(unsafe { ClientToScreen(board, &mut point) }.as_bool());
    (point.x, point.y)
}
/// Two points of the screen, near opposite corners of what the board paints. Below its box, which is not red.
fn far_apart(board: HWND) -> [(i32, i32); 2] {
    let mut inside = RECT::default();
    // SAFETY: only a question.
    unsafe { GetClientRect(board, &mut inside) }.unwrap();
    [
        (12, inside.bottom / 2),
        (inside.right - 12, inside.bottom - 12),
    ]
    .map(|(x, y)| {
        let mut point = POINT { x, y };
        // SAFETY: only a question.
        assert!(unsafe { ClientToScreen(board, &mut point) }.as_bool());
        (point.x, point.y)
    })
}
/// The main monitor. From then on the test measures like the engine, in real pixels.
fn screen() -> Rect {
    // SAFETY: only questions. The second time it already measures like that.
    let (width, height) = unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN))
    };
    Rect {
        x: 0,
        y: 0,
        width: width as u32,
        height: height as u32,
    }
}

/// Windows only lets the program of the last click bring a window to the front. The first time there has been
/// none, and it is done like a person would: with a click on its title.
fn bring(window: HWND) {
    // SAFETY: only moves windows of this program.
    unsafe {
        let flags = SWP_NOMOVE | SWP_NOSIZE;
        let _ = SetWindowPos(window, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
        let _ = SetWindowPos(window, Some(HWND_NOTOPMOST), 0, 0, 0, 0, flags);
        let front = GetForegroundWindow();
        let other = GetWindowThreadProcessId(front, None);
        let own = GetCurrentThreadId();
        let together = AttachThreadInput(own, other, true);
        let _ = BringWindowToTop(window);
        let _ = SetForegroundWindow(window);
        if together.as_bool() {
            let _ = AttachThreadInput(own, other, false);
        }
    }
    // SAFETY: only a question.
    let in_front = || unsafe { GetForegroundWindow() } == window;
    let limit = Instant::now() + Duration::from_millis(500);
    while !in_front() && Instant::now() < limit {
        thread::sleep(Duration::from_millis(10));
    }
    if !in_front() {
        let mut area = RECT::default();
        // SAFETY: to the title of a window of this program, which is above the others.
        unsafe {
            GetWindowRect(window, &mut area).unwrap();
            SetCursorPos(area.left + 60, area.top + 12).unwrap();
        }
        send_click();
    }
    until("a window in front", in_front);
}

struct Computer {
    viewer: Viewer,
    board: Board,
    screen: Rect,
    _alone: MutexGuard<'static, ()>,
}
impl Deref for Computer {
    type Target = Viewer;
    fn deref(&self) -> &Viewer {
        &self.viewer
    }
}
impl Computer {
    /// Whether the picture of an area has the colour of the board at a point of the screen.
    fn shows_the_board(&self, area: Rect, place: (i32, i32)) -> bool {
        let picture = self.picture(0);
        let (width, height) = picture.size();
        let (x, y) = within(area, place);
        let along = |part: f64, length: u32| (part * f64::from(length - 1)).round() as u32;
        picture.has((along(x, width), along(y, height)), RED)
    }
    /// `owner`: whose windows are the ones of Lume.
    fn start(owner: u32) -> Self {
        static ALONE: Mutex<()> = Mutex::new(());
        let alone = ALONE.lock().unwrap_or_else(PoisonError::into_inner);
        let screen = screen();
        let place = Rect {
            x: 60,
            y: 40,
            width: 600,
            height: 400,
        };
        let computer = Self {
            viewer: Viewer::new(owner),
            board: Board::open(TITLE, place),
            screen,
            _alone: alone,
        };
        bring(computer.board.window());
        computer.board.received();
        computer
    }
    fn click(&self, x: i32, y: i32) -> ManualInput {
        click(self.screen, self.board.place(x, y))
    }
    fn go(&self, x: i32, y: i32) -> ManualInput {
        go(self.screen, self.board.place(x, y))
    }
    fn down(&self, x: i32, y: i32, modifiers: &[Modifier]) -> ManualInput {
        down(self.screen, self.board.place(x, y), modifiers)
    }
    fn up(&self, x: i32, y: i32) -> ManualInput {
        up(self.screen, self.board.place(x, y))
    }
    fn wheel(&self, dx: i32, dy: i32, held: &[Modifier]) -> ManualInput {
        let mut action = wheel(self.screen, self.board.place(200, 100), dx, dy);
        if let ManualInput::Wheel { modifiers, .. } = &mut action {
            *modifiers = held.into();
        }
        action
    }
}
/// The imitation of Windows used to try this on Linux says that it is one.
fn is_wine() -> bool {
    // SAFETY: this library is in every program and stays there.
    unsafe {
        let library = GetModuleHandleW(w!("ntdll.dll")).unwrap();
        GetProcAddress(library, s!("wine_get_version")).is_some()
    }
}
fn pointer() -> (i32, i32) {
    let mut point = POINT::default();
    // SAFETY: only a question.
    unsafe { GetCursorPos(&mut point) }.unwrap();
    (point.x, point.y)
}
fn is_down(key: VIRTUAL_KEY) -> bool {
    // SAFETY: only a question.
    unsafe { GetAsyncKeyState(key.0.into()) < 0 }
}

#[test]
fn a_real_window_is_seen_and_controlled() {
    let computer = Computer::start(NOBODY);
    let board = &computer.board;
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    let place = board.place(200, 100);

    technician.does(computer.go(200, 100));
    assert_eq!(pointer(), place);
    until("the pointer", || {
        let (x, y) = computer.frame(0).pointer;
        let expected = within(computer.screen, place);
        (f64::from(x) - expected.0).abs() < 0.002 && (f64::from(y) - expected.1).abs() < 0.002
    });
    let picture = computer.picture(0);
    assert_eq!(picture.size(), computer.screen.size());
    assert!(picture.has((place.0 as u32, place.1 as u32), RED));

    board.received();
    technician.does(computer.click(200, 100));
    technician.does(computer.click(200, 100));
    assert_eq!(board.received(), ["down", "up", "double", "up"]);
    let (x, y) = within(computer.screen, place);
    let button = Button::Right;
    technician.does(ManualInput::Click { x, y, button });
    assert_eq!(board.received(), ["menu"]);

    technician.does(computer.down(40, 40, &[Modifier::Shift]));
    for step in 1..5 {
        technician.does(computer.go(40 + step * 30, 40 + step * 20));
    }
    technician.does(computer.up(200, 140));
    let mut dragged = board.received();
    if is_wine() {
        // The X server that is below knows nothing of that Shift, and corrects it at some point.
        for what in dragged
            .iter_mut()
            .filter(|what| !what.starts_with("Shift+"))
        {
            what.insert_str(0, "Shift+");
        }
        dragged.dedup();
    }
    assert_eq!(dragged, ["Shift+down", "Shift+drag", "Shift+up"]);
    assert_eq!(pointer(), board.place(200, 140));

    technician.does(computer.wheel(0, 3, &[]));
    technician.does(computer.wheel(0, -1, &[Modifier::Control]));
    technician.does(computer.wheel(2, 0, &[]));
    let turns = board.received();
    // Three notches, one by one or together, as the system wants. It can lose one while it joins them.
    assert!(turns[0].starts_with("wheel -"), "{turns:?}");
    assert!(turns.contains(&"Control+wheel 1".into()), "{turns:?}");
    assert!(
        turns
            .last()
            .is_some_and(|last| last.starts_with("sideways ")),
        "{turns:?}"
    );

    // The numbers Windows gives to the keys: F5, S, Delete and the comma.
    technician.presses("F5", &[]);
    technician.presses("s", &[Modifier::Control]);
    technician.presses("Delete", &[Modifier::Control, Modifier::Shift]);
    // This keyboard does not have it, and nobody loses the control for that. In Wine it is a "?".
    if !is_wine() {
        technician.presses("щ", &[Modifier::Control]);
    }
    technician.presses(",", &[Modifier::Control]);
    assert_eq!(
        board.received(),
        ["74", "Control+53", "Control+Shift+2E", "Control+BC"]
    );
    for key in [VK_LBUTTON, VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN] {
        assert!(!is_down(key), "{key:?}");
    }
}

#[test]
fn the_wheel_arrives_with_what_is_held() {
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    let arrived = || {
        let notes = notes();
        let turn = notes.written.iter().find(|what| what.ends_with("wheel 1"));
        turn.cloned()
    };
    for _ in 0..100 {
        notes().written.clear();
        technician.does(computer.wheel(0, 3, &[]));
        technician.does(computer.wheel(0, -1, &[Modifier::Control]));
        until("the wheel", || arrived().is_some());
        assert_eq!(arrived().unwrap(), "Control+wheel 1");
    }
}

struct LeftHanded;
impl LeftHanded {
    fn new() -> Self {
        // SAFETY: changes a preference, which `drop` puts back.
        let _ = unsafe { SwapMouseButton(true) };
        Self
    }
}
impl Drop for LeftHanded {
    fn drop(&mut self) {
        // SAFETY: the other half.
        let _ = unsafe { SwapMouseButton(false) };
    }
}

/// Otherwise the last moment of what is drawn with a key down would be as if it was not.
#[test]
fn the_button_goes_up_before_what_is_held_with_it() {
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    computer.board.received();
    for turn in 0..60 {
        technician.does(computer.down(40, 40, &[Modifier::Shift]));
        technician.does(computer.go(140 + turn, 120));
        technician.does(computer.up(140 + turn, 120));
        let limit = Instant::now() + Duration::from_secs(2);
        while notes().written.len() < 3 && Instant::now() < limit {
            thread::sleep(Duration::from_millis(2));
        }
        let received = std::mem::take(&mut notes().written);
        assert!(
            received.len() >= 3 && received.iter().all(|what| what.starts_with("Shift+")),
            "{turn}: {received:?}"
        );
    }
}

#[test]
fn a_click_is_the_same_for_people_who_change_the_buttons() {
    if is_wine() {
        eprintln!("SKIPPED: Wine only exchanges the buttons of a real mouse");
        return;
    }
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    let _changed = LeftHanded::new();
    technician.does(computer.click(200, 100));
    let (x, y) = within(computer.screen, computer.board.place(200, 100));
    let button = Button::Right;
    technician.does(ManualInput::Click { x, y, button });
    assert_eq!(computer.board.received(), ["down", "up", "menu"]);
}

/// Waits until there is a window of that class, and gives the place of a part of it.
fn wait_for(class: PCWSTR, part: impl Fn(HWND) -> HWND, (x, y): (f64, f64)) -> (i32, i32) {
    let mut area = RECT::default();
    until("a window of that class", || {
        // SAFETY: only questions.
        unsafe {
            let window = FindWindowW(class, None).unwrap_or_default();
            IsWindowVisible(window).as_bool() && GetWindowRect(part(window), &mut area).is_ok()
        }
    });
    let along = |from: i32, to: i32, part: f64| from + (f64::from(to - from) * part) as i32;
    (
        along(area.left, area.right, x),
        along(area.top, area.bottom, y),
    )
}

#[test]
fn dialogs_and_menus_answer_too() {
    let computer = Computer::start(NOBODY);
    let board = &computer.board;
    computer.share_monitor("Monitor 1");
    computer.control();

    // SAFETY: a question that waits in its own thread.
    let asked = thread::spawn(|| unsafe {
        let style = MB_YESNO | MB_TOPMOST | MB_SETFOREGROUND;
        MessageBoxW(None, w!("¿Cerrar el pedido?"), w!("Aviso"), style)
    });
    // SAFETY: only a question.
    let no = |dialog| unsafe { GetDlgItem(Some(dialog), IDNO.0) }.unwrap_or_default();
    let place = wait_for(w!("#32770"), no, (0.5, 0.5));
    // Nobody presses on it before seeing it, and it takes a moment to be ready.
    let technician = computer.technician();
    technician.does(click(computer.screen, place));
    until("an answer", || asked.is_finished());
    assert_eq!(asked.join().unwrap(), IDNO);

    bring(board.window());
    // SAFETY: to a window of this program.
    unsafe { PostMessageW(Some(board.window()), OPEN_MENU, WPARAM(0), LPARAM(0)) }.unwrap();
    // The second of two.
    let place = wait_for(w!("#32768"), |menu| menu, (0.5, 0.7));
    let technician = computer.technician();
    technician.does(click(computer.screen, place));
    until("the choice", || {
        board.received().contains(&"chosen 2".into())
    });
}

#[test]
fn text_arrives_as_it_is() {
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    // Inside the box.
    technician.does(computer.click(40, -80));
    let text = "Año 2027: «ñandú», 5 € ¿ya? Ω漢😀\nsegunda\tlínea";
    technician.types(text);
    let expected = text.replace('\n', "\r\n");
    computer.board.writes(&expected);
    let select_all = || {
        technician.presses("Home", &[Modifier::Control]);
        technician.presses("End", &[Modifier::Control, Modifier::Shift]);
    };
    select_all();
    technician.presses("x", &[Modifier::Control]);
    computer.board.writes("");
    let copied = || computer.engine.clipboard_read(SESSION, CONTROL);
    assert_eq!(copied(), Err("Permission ended".into()));
    computer
        .engine
        .grant_clipboard(true, SESSION, CONTROL)
        .unwrap();
    // The page separates the lines as browsers do, and the programs of Windows in their own way.
    assert_eq!(copied().as_deref(), Ok(text));
    let other = "del técnico 😀\ndos líneas";
    computer
        .engine
        .clipboard_write(SESSION, CONTROL, other.into())
        .unwrap();
    technician.presses("v", &[Modifier::Control]);
    computer.board.writes(&other.replace('\n', "\r\n"));
    // More than what is sent at once.
    select_all();
    let long = "Una línea bastante larga. ".repeat(40);
    technician.types(&long);
    computer.board.writes(&long);
}

#[test]
fn a_program_that_looks_at_each_word_gets_every_letter() {
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    let place = Rect {
        x: 100,
        y: 80,
        width: 600,
        height: 400,
    };
    let notepad = Board::start("Notas", place, Kind::LikeNotepad);
    bring(notepad.window());
    technician.does(click(computer.screen, notepad.place(40, -80)));
    let text = "3.450 € más IVA,\t2 días 😀.\nVale ";
    technician.types(text);
    // One by one, like somebody who types.
    for letter in text.chars() {
        technician.types(&letter.to_string());
    }
    let expected = text.repeat(2).replace('\n', "\r\n");
    notepad.writes(&expected);
    // Nothing is lost while it does something else, and nothing goes before what was sent first.
    let is_busy = || {
        let time = WPARAM(BUSY.as_millis() as usize);
        // SAFETY: to a window of this program.
        unsafe { PostMessageW(Some(notepad.window()), BE_BUSY, time, LPARAM(0)) }.unwrap();
    };
    is_busy();
    technician.types("y puntoo");
    is_busy();
    technician.presses("Backspace", &[]);
    technician.types(".");
    is_busy();
    technician.does(click(computer.screen, notepad.place(1, -94)));
    technician.types("Son ");
    notepad.writes(&format!("Son {expected}y punto."));
    // Not even when it has only seen the first half of a combination.
    STOPS_AT.store(VK_SHIFT.0, Relaxed);
    technician.presses("Home", &[Modifier::Shift]);
    technician.types("Eran ");
    notepad.writes(&format!("Eran {expected}y punto."));
}

#[test]
fn a_long_text_is_copied_whole_or_not_at_all() {
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let engine = &computer.engine;
    engine.grant_clipboard(true, SESSION, CONTROL).unwrap();
    let read = || engine.clipboard_read(SESSION, CONTROL);
    let write = |text: &str| engine.clipboard_write(SESSION, CONTROL, text.into());
    let line = "Línea de un registro: 5 €, «ñandú»\n";
    let longest: String = line.repeat(2_000).chars().take(64_000).collect();
    let refused = Err("Text too long".to_owned());
    write(&longest).unwrap();
    assert!(read().as_ref() == Ok(&longest));
    assert_eq!(write(&(longest.clone() + "a")), refused);
    // As often as the page asks after a copy.
    for _ in 0..15 {
        assert!(read().as_ref() == Ok(&longest));
    }
    if is_wine() {
        return;
    }
    let file = std::env::temp_dir().join("lume-copy.txt");
    for (length, expected) in [
        (64_000, Ok("a".repeat(64_000))),
        (64_001, refused.map(|()| String::new())),
    ] {
        std::fs::write(&file, "a".repeat(length)).unwrap();
        let text = std::fs::File::open(&file).unwrap();
        assert!(Command::new("clip").stdin(text).status().unwrap().success());
        assert!(read() == expected, "{length}");
    }
    std::fs::remove_file(file).unwrap();
}

#[test]
fn stopping_lets_go_at_once() {
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let ways: [fn(&Computer); 3] = [
        |computer| computer.engine.revoke_control(SESSION),
        |computer| computer.engine.end_share(SESSION),
        |computer| computer.engine.stop(),
    ];
    for way in ways {
        computer.share_monitor("Monitor 1");
        let technician = computer.control();
        computer.board.received();
        technician.does(computer.down(40, 40, &[Modifier::Control]));
        until("what is held", || {
            is_down(VK_LBUTTON) && is_down(VK_CONTROL)
        });
        way(&computer);
        assert!(!is_down(VK_LBUTTON) && !is_down(VK_CONTROL));
        assert_eq!(computer.board.received()[0], "Control+down");
        assert!(technician.act(&computer.click(40, 40)).is_err());
        assert!(computer.board.received().is_empty());
    }
}

#[test]
fn the_windows_of_lume_are_out_of_reach() {
    let computer = Computer::start(std::process::id());
    let board = &computer.board;
    let titles = computer.engine.share_windows().unwrap();
    assert!(titles.iter().all(|w| w.title != TITLE));
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    // Allowing it put in front whatever else is open.
    bring(board.window());
    let before = pointer();
    for action in [
        computer.go(200, 100),
        computer.click(200, 100),
        computer.down(200, 100, &[]),
        computer.wheel(0, 1, &[]),
    ] {
        technician.does(action);
    }
    technician.is_told_that_lume_is_in_front();
    assert_eq!(pointer(), before);
    assert_eq!(board.received(), [""; 0]);
    assert_eq!(board.written(), "");
}

#[test]
fn what_follows_a_change_of_window_never_reaches_lume() {
    let computer = Computer::start(std::process::id());
    let board = &computer.board;
    let other = Painter::start();
    computer.share_monitor("Monitor 1");
    let technician = computer.control_in_motion();
    let mut changes = 0;
    for _ in 0..10 {
        // The last two that were used, which is what Alt and Tab go through.
        bring(board.window());
        bring(other.window());
        board.received();
        technician.presses("Tab", &[Modifier::Alt]);
        technician.tries(press_key("Enter"));
        technician.tries(write_text("s\n"));
        assert_eq!(board.received(), [""; 0]);
        assert_eq!(board.written(), "");
        // SAFETY: only a question.
        changes += u32::from(unsafe { GetForegroundWindow() } == board.window());
    }
    println!("{changes} changes");
    assert!(changes > 0 || is_wine());
}

/// The customer allows it with a click in the window of Lume, which is then the one that has the keyboard.
#[test]
fn allowing_gives_the_keyboard_back_to_what_was_being_used() {
    let computer = Computer::start(std::process::id());
    let lume = computer.board.window();
    let other = Painter::start();
    // SAFETY: only a question.
    let in_front = || unsafe { GetForegroundWindow() };
    computer.share_monitor("Monitor 1");
    let engine = &computer.engine;
    let allow: [&dyn Fn(); 2] = [
        &|| engine.grant_control(true, SESSION, CONTROL).unwrap(),
        &|| engine.grant_clipboard(true, SESSION, CONTROL).unwrap(),
    ];
    for allow in allow {
        bring(other.window());
        bring(lume);
        allow();
        until("what was being used in front", || {
            in_front() == other.window()
        });
    }
    let technician = computer.control_in_motion();
    technician.types("texto");
    assert_eq!(computer.board.written(), "");

    // They look at Lume again, to read the chat.
    bring(lume);
    technician.is_told_that_lume_is_in_front();
    assert!(in_front() == lume);
    assert_eq!(computer.board.written(), "");
}

/// Reading what was copied is not a reason to take the customer out of the window of Lume.
#[test]
fn without_control_the_keyboard_stays_where_it_is() {
    let computer = Computer::start(std::process::id());
    let lume = computer.board.window();
    let other = Painter::start();
    computer.share_monitor("Monitor 1");
    bring(other.window());
    bring(lume);
    let engine = &computer.engine;
    engine.grant_clipboard(true, SESSION, CONTROL).unwrap();
    thread::sleep(Duration::from_millis(300));
    // SAFETY: only a question.
    assert!(unsafe { GetForegroundWindow() } == lume);
}

#[test]
fn a_shared_window_is_only_seen_and_touched_in_front() {
    let computer = Computer::start(NOBODY);
    let board = &computer.board;
    let windows = computer.engine.share_windows().unwrap();
    let shared = windows.iter().find(|w| w.title == TITLE).unwrap();
    assert!(!shared.app.is_empty());
    computer
        .engine
        .begin_share(true, SESSION, shared.id)
        .unwrap();
    let technician = computer.control();
    let area = computer.engine.shared_area().unwrap();
    let picture = computer.picture(0);
    assert_eq!(picture.size(), area.size());
    let place = board.place(200, 100);
    let inside = ((place.0 - area.x) as u32, (place.1 - area.y) as u32);
    assert!(picture.has(inside, RED));

    technician.does(click(area, place));
    technician.presses("s", &[Modifier::Control]);
    // They belong to the system.
    technician.presses("Escape", &[Modifier::Alt]);
    technician.presses("Tab", &[Modifier::Alt]);
    technician.presses("Meta", &[]);
    assert_eq!(board.received(), ["down", "up", "Control+53"]);
    // SAFETY: only a question.
    assert!(unsafe { GetForegroundWindow() } == board.window());

    technician.does(down(area, board.place(260, 160), &[]));
    for step in 1..5 {
        technician.does(go(area, board.place(260 + step * 40, 160)));
    }
    let edge = (area.x + area.width as i32 - 1, area.y + 200);
    technician.does(up(area, edge));
    assert_eq!(board.received(), ["down", "drag", "up"]);

    // It covers the right half.
    let other = Board::open(
        "Otra",
        Rect {
            x: area.x + area.width as i32 / 2 + 20,
            y: area.y + 20,
            width: 500,
            height: 300,
        },
    );
    bring(other.window());
    until("a pause", || computer.frame(0).kind == 0);
    board.received();
    technician.does(click(area, place));
    technician.presses("s", &[Modifier::Control]);
    assert_eq!(board.received(), [""; 0]);
    bring(board.window());
    assert!(computer.picture(0).has(inside, RED));
    drop(other);

    // SAFETY: asks it to close.
    unsafe { PostMessageW(Some(board.window()), WM_CLOSE, WPARAM(0), LPARAM(0)) }.unwrap();
    until("the end", || {
        let answer = computer.engine.share_frame(SESSION, 0);
        answer.is_err_and(|why| why.starts_with("Session ended"))
    });
}

/// Workshops are full of them. Where everything is shown larger, the system enlarges what they paint.
#[test]
fn an_old_program_is_seen_whole_and_touched_in_its_place() {
    let computer = Computer::start(NOBODY);
    let place = Rect {
        x: 80,
        y: 60,
        width: 480,
        height: 320,
    };
    let old = Board::start("Programa antiguo", place, Kind::Old);
    bring(old.window());
    let shared = old.window().0 as usize as u32;
    computer.engine.begin_share(true, SESSION, shared).unwrap();
    let technician = computer.control();
    let area = computer.engine.shared_area().unwrap();
    old.received();
    for place in far_apart(old.window()) {
        assert!(computer.shows_the_board(area, place), "{place:?}, {area:?}");
        technician.does(click(area, place));
        assert_eq!(old.received(), ["down", "up"]);
        assert_eq!(pointer(), place);
    }
}

/// How large Windows shows things in the main monitor and in another one.
fn letters(other: Rect) -> (u32, u32) {
    let of = |x, y| {
        let (mut across, mut down) = (0, 0);
        // SAFETY: only questions.
        unsafe {
            let monitor = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL);
            GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut across, &mut down).unwrap();
        }
        across
    };
    (of(1, 1), of(other.x + 1, other.y + 1))
}

/// Where there are two. Each one is somewhere, and shows things as large as its owner likes.
#[test]
fn a_second_monitor_is_seen_and_touched_in_its_place() {
    let computer = Computer::start(NOBODY);
    let (engine, board) = (&computer.engine, &computer.board);
    let plugged = Second::plug(&[]);
    let monitors = engine.share_displays().unwrap();
    let Some(second) = monitors.iter().find(|monitor| !monitor.primary) else {
        return skipped("this computer has only one monitor");
    };
    computer.share_monitor("Monitor 2");
    let area = engine.shared_area().unwrap();
    println!("{monitors:?}, the second one in {area:?}");
    assert_eq!(area.size(), (second.width, second.height));
    let (main, other) = letters(area);
    println!("letters of {main} and {other} points");
    if let Some(plugged) = &plugged {
        assert_eq!(area, plugged.place);
        assert!(main < other);
    }
    let technician = computer.control();
    let last = |start: i32, length: u32| start + length as i32 - 1;
    let corners = [
        (area.x, area.y),
        (last(area.x, area.width), last(area.y, area.height)),
    ];
    for corner in corners {
        technician.does(go(area, corner));
        assert_eq!(pointer(), corner);
    }

    // An ordinary program and an old one, each of them in both monitors.
    let place = Rect {
        x: 80,
        y: 60,
        width: 480,
        height: 320,
    };
    let old = Board::start("Programa antiguo", place, Kind::Old);
    for board in [board, &old] {
        engine
            .switch_display(true, SESSION, second.id)
            .expect("the second one");
        move_to(board.window(), area.x + 90, area.y + 70);
        let places = far_apart(board.window());
        until("the program in the second one", || {
            places
                .iter()
                .all(|place| computer.shows_the_board(area, *place))
        });
        let technician = computer.technician();
        board.received();
        for place in places {
            technician.does(click(area, place));
            assert_eq!(board.received(), ["down", "up"]);
            assert_eq!(pointer(), place);
        }

        move_to(board.window(), 90, 70);
        engine
            .switch_display(true, SESSION, monitors[0].id)
            .expect("the first one");
        let places = far_apart(board.window());
        until("the program in the first one", || {
            places
                .iter()
                .all(|place| computer.shows_the_board(computer.screen, *place))
        });
        let technician = computer.technician();
        board.received();
        for place in places {
            technician.does(click(computer.screen, place));
            assert_eq!(board.received(), ["down", "up"]);
            assert_eq!(pointer(), place);
        }
    }

    // Alone, and taken from one monitor to the other.
    for board in [board, &old] {
        let shared = board.window().0 as usize as u32;
        for corner in [(area.x + 90, area.y + 70), (90, 70)] {
            move_to(board.window(), corner.0, corner.1);
            engine.begin_share(true, SESSION, shared).unwrap();
            let technician = computer.control();
            let area = engine.shared_area().unwrap();
            board.received();
            for place in far_apart(board.window()) {
                assert!(computer.shows_the_board(area, place), "{place:?}, {area:?}");
                technician.does(click(area, place));
                assert_eq!(board.received(), ["down", "up"]);
                assert_eq!(pointer(), place);
            }
        }
    }

    // The cable comes out while it is being seen.
    if plugged.is_some() {
        computer.share_monitor("Monitor 2");
        computer.control();
        drop(plugged);
        until("the end", || {
            let answer = engine.share_frame(SESSION, 0);
            answer.is_err_and(|why| why == "Session ended: Monitor disconnected")
        });
        assert_eq!(engine.share_displays().unwrap().len(), 1);
    }
}

/// A program that opens something heavy neither paints nor listens for a while. It is seen as it was, like
/// the person in front sees it, and what is around goes on.
#[test]
fn a_busy_window_is_only_still() {
    let computer = Computer::start(NOBODY);
    let board = &computer.board;
    let shared = board.window().0 as usize as u32;
    computer.engine.begin_share(true, SESSION, shared).unwrap();
    let technician = computer.control();
    let area = computer.engine.shared_area().unwrap();
    let in_the_box = board.place(200, -60);
    technician.does(click(area, in_the_box));
    technician.types("a");
    board.writes("a");
    let seen = computer.calm();

    let began = Instant::now();
    // SAFETY: to a window of this program.
    unsafe { PostMessageW(Some(board.window()), BE_BUSY, WPARAM(4_500), LPARAM(0)) }.unwrap();
    technician.types("b");
    let aside = (300, 200);
    technician.does(go(area, (area.x + aside.0, area.y + aside.1)));
    let mut last = computer.frame(seen);
    while began.elapsed() < Duration::from_secs(4) {
        let answer = computer.engine.share_frame(SESSION, last.version);
        last = Frame::read(&answer.expect("it goes on"));
    }
    let pointer = (
        area.width as f32 * last.pointer.0,
        area.height as f32 * last.pointer.1,
    );
    let near = |a: f32, b: i32| (a - b as f32).abs() < 2.0;
    assert!(
        near(pointer.0, aside.0) && near(pointer.1, aside.1),
        "{pointer:?}"
    );

    // What was written meanwhile arrives when it listens again, and is seen.
    board.writes("ab");
    computer.picture(last.version);
}

/// Leaves a window in front wherever it is told, also where nobody sees it.
fn move_to(window: HWND, x: i32, y: i32) {
    let how = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
    // SAFETY: a window of this program.
    unsafe { SetWindowPos(window, None, x, y, 0, 0, how) }.unwrap();
    bring(window);
}

/// A window that has the keyboard can be out of sight, and then neither the technician nor the person in
/// front would know where the letters go.
#[test]
fn what_nobody_sees_receives_no_keys() {
    let computer = Computer::start(NOBODY);
    let board = &computer.board;
    let window = board.window();
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    let writes = |expected: &[&str]| {
        board.received();
        technician.types("a");
        technician.presses("s", &[Modifier::Control]);
        assert_eq!(board.received(), expected);
    };
    let letter = "E7";
    writes(&[letter, "Control+53"]);
    move_to(window, -5_000, 40);
    writes(&[]);
    move_to(window, 60, computer.screen.height as i32 + 200);
    writes(&[]);
    move_to(window, 60, 40);
    writes(&[letter, "Control+53"]);
    // SAFETY: a window of this program.
    unsafe {
        let _ = ShowWindow(window, SW_SHOWMINIMIZED);
        let in_front = GetForegroundWindow() == window;
        println!("A window that is minimised like this is in front: {in_front}");
        assert!(IsIconic(window).as_bool());
        writes(&[]);
        let _ = ShowWindow(window, SW_RESTORE);
    }
    bring(window);

    let shared = window.0 as usize as u32;
    computer.engine.begin_share(true, SESSION, shared).unwrap();
    let technician = computer.control();
    let writes = |expected: &[&str]| {
        board.received();
        technician.presses("s", &[Modifier::Control]);
        assert_eq!(board.received(), expected);
    };
    writes(&["Control+53"]);
    move_to(window, -5_000, 40);
    until("a pause", || computer.frame(0).kind == 0);
    writes(&[]);
}

#[test]
fn browsers_are_controlled_too() {
    let computer = Computer::start(NOBODY);
    browser::try_all(&computer, |_| {}, |_, _, _, _| {});
}

/// The system leaves the pointer at the edge when it is sent out of the monitors, and there it could be
/// over any other window.
#[test]
fn what_no_monitor_shows_of_a_window_is_not_touched() {
    let computer = Computer::start(NOBODY);
    let board = &computer.board;
    let edge = computer.screen.width as i32;
    let at_the_edge = Rect {
        x: edge - 80,
        y: 40,
        width: 80,
        height: 400,
    };
    let other = Board::open("Otra", at_the_edge);
    // SAFETY: a window of this program.
    unsafe {
        let how = SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE;
        SetWindowPos(other.window(), Some(HWND_TOPMOST), 0, 0, 0, 0, how).unwrap();
    }
    // It comes to the front by itself, and takes a moment.
    board.received();
    move_to(board.window(), edge - 200, 40);
    let shared = board.window().0 as usize as u32;
    computer.engine.begin_share(true, SESSION, shared).unwrap();
    let technician = computer.control();
    let area = computer.engine.shared_area().unwrap();
    let (seen, hidden) = (board.place(60, 60), board.place(300, 60));
    assert!(hidden.0 > edge);
    technician.does(click(area, seen));
    assert_eq!(board.received(), ["down", "up"]);
    let before = pointer();
    technician.does(click(area, hidden));
    technician.does(go(area, hidden));
    assert_eq!(board.received(), [""; 0]);
    assert_eq!(pointer(), before);
}

struct OtherDesktop {
    own: HDESK,
    other: HDESK,
}
impl OtherDesktop {
    /// Another desktop where there is nothing. Not every computer has room for one.
    fn prepare() -> windows::core::Result<Self> {
        let access = DESKTOP_SWITCHDESKTOP.0 | DESKTOP_CREATEWINDOW.0;
        let nothing = DESKTOP_CONTROL_FLAGS(0);
        let (name, size) = (w!("LumeSecure"), 512);
        // SAFETY: `drop` closes both.
        unsafe {
            let other = CreateDesktopExW(name, None, None, nothing, access, None, size, None)?;
            let own = OpenDesktopW(w!("Default"), nothing, false, access)?;
            Ok(Self { own, other })
        }
    }
    /// What the question of an administrator does.
    fn show(&self) {
        // SAFETY: `drop` goes back.
        unsafe { SwitchDesktop(self.other) }.unwrap();
    }
}
impl Drop for OtherDesktop {
    fn drop(&mut self) {
        // SAFETY: goes back to the one where everything is.
        unsafe {
            SwitchDesktop(self.own).unwrap();
            let _ = CloseDesktop(self.other);
            let _ = CloseDesktop(self.own);
        }
    }
}

#[test]
fn the_secure_screen_only_makes_a_pause() {
    if is_wine() {
        eprintln!("SKIPPED: Wine only pretends to change to another desktop");
        return;
    }
    let other = match OtherDesktop::prepare() {
        Ok(other) => other,
        Err(why) => {
            println!("SKIPPED: this computer has no room for another desktop. {why}");
            return;
        }
    };
    let computer = Computer::start(NOBODY);
    computer.share_monitor("Monitor 1");
    let technician = computer.control();
    technician.does(computer.down(40, 40, &[]));
    computer.board.received();
    other.show();
    until("the secure screen", || computer.frame(0).kind == 3);
    technician.does(computer.click(80, 80));
    technician.does(computer.wheel(0, 1, &[]));
    drop(other);
    let technician = computer.technician();
    until("the button up", || !is_down(VK_LBUTTON));
    let received = computer.board.received();
    assert!(
        received.iter().all(|what| what == "up" || what == "drag"),
        "{received:?}"
    );
    // Nobody had to give permission again.
    technician.does(computer.click(120, 80));
    assert_eq!(computer.board.received(), ["down", "up"]);
}

#[test]
fn each_monitor_has_a_number_of_its_own() {
    let computer = Computer::start(NOBODY);
    let monitors = computer.engine.share_displays().unwrap();
    let main = &monitors[0];
    assert!(
        main.primary && main.title.starts_with("Monitor 1"),
        "{main:?}"
    );
    assert_eq!((main.width, main.height), computer.screen.size());
    assert_eq!(computer.engine.share_displays().unwrap(), monitors);
    let missing = computer.engine.begin_display_share(true, SESSION, 1);
    assert_eq!(missing, Err("Monitor disconnected".into()));
    println!("{monitors:?}");
}

/// Runs one of these tests in another process with the rights of an ordinary program, and tells how it
/// ended.
fn without_rights(test: &str) -> u32 {
    let program = std::env::current_exe().unwrap();
    let line = format!(
        "\"{}\" --ignored --nocapture --exact {test}",
        program.display()
    );
    let mut line: Vec<u16> = line.encode_utf16().chain([0]).collect();
    // SAFETY: every size is the one of what goes next to it, and the process is waited for.
    unsafe {
        let (mut own, mut token, mut level) = Default::default();
        let access = TOKEN_DUPLICATE | TOKEN_QUERY;
        OpenProcessToken(GetCurrentProcess(), access, &mut own).unwrap();
        let access = TOKEN_ALL_ACCESS;
        DuplicateTokenEx(
            own,
            access,
            None,
            SecurityAnonymous,
            TokenPrimary,
            &mut token,
        )
        .unwrap();
        ConvertStringSidToSidW(w!("S-1-16-8192"), &mut level).unwrap();
        let label = TOKEN_MANDATORY_LABEL {
            Label: SID_AND_ATTRIBUTES {
                Sid: level,
                Attributes: SE_GROUP_INTEGRITY as u32,
            },
        };
        let size = size_of_val(&label) as u32 + GetLengthSid(level);
        SetTokenInformation(token, TokenIntegrityLevel, (&raw const label).cast(), size).unwrap();
        let start = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            ..Default::default()
        };
        let mut started = PROCESS_INFORMATION::default();
        CreateProcessAsUserW(
            Some(token),
            None,
            Some(PWSTR(line.as_mut_ptr())),
            None,
            None,
            true,
            PROCESS_CREATION_FLAGS(0),
            None,
            None,
            &start,
            &mut started,
        )
        .unwrap();
        WaitForSingleObject(started.hProcess, 60_000);
        let mut code = 1;
        GetExitCodeProcess(started.hProcess, &mut code).unwrap();
        code
    }
}

#[test]
fn what_an_administrator_opened_is_not_touched() {
    if !lume_engine::is_elevated() || is_wine() {
        eprintln!("SKIPPED: only an administrator can try this");
        return;
    }
    let computer = Computer::start(NOBODY);
    assert_eq!(without_rights("from_an_ordinary_program"), 0);
    assert_eq!(computer.board.received(), [""; 0]);
}
#[test]
#[ignore = "run by the one above with fewer rights"]
fn from_an_ordinary_program() {
    assert!(!lume_engine::is_elevated());
    let screen = screen();
    let viewer = Viewer::new(NOBODY);
    viewer.share_monitor("Monitor 1");
    let technician = viewer.control();
    // SAFETY: only a question.
    let board = unsafe { FindWindowW(w!("LumeBoard"), &HSTRING::from(TITLE)) }.unwrap();
    let inside = place(board, 200, 100);
    let refused = Err("Elevated window".to_string());
    assert_eq!(technician.act(&click(screen, inside)), refused);
    assert_eq!(technician.act(&wheel(screen, inside, 0, 1)), refused);
    let key = "F5".into();
    let modifiers = Vec::new();
    assert_eq!(
        technician.act(&ManualInput::Press { key, modifiers }),
        refused
    );
    let text = "texto".into();
    assert_eq!(technician.act(&ManualInput::Text { text }), refused);
    // The system does not even let the pointer move, wherever it goes.
    let before = pointer();
    assert_eq!(technician.act(&go(screen, (900, 600))), refused);
    // SAFETY: only tries to move the pointer.
    assert!(unsafe { SetCursorPos(900, 600) }.is_err());
    assert_eq!(pointer(), before);

    let beside = Rect {
        x: 680,
        y: 40,
        width: 320,
        height: 400,
    };
    let own = Board::open("Otra", beside);
    bring(own.window());
    let technician = viewer.technician();
    let free = own.place(100, 100);
    own.received();
    technician.does(click(screen, free));
    assert_eq!(own.received(), ["down", "up"]);
    technician.does(go(screen, inside));
    assert_eq!(pointer(), inside);
    assert_eq!(technician.act(&click(screen, inside)), refused);

    // The button stays down for everybody, because the system drops that too while the other is in front.
    technician.does(down(screen, free, &[]));
    bring(board);
    assert_eq!(technician.act(&up(screen, free)), refused);
    assert_eq!(technician.act(&click(screen, free)), refused);
    own.received();
    send_click();
    assert_eq!(own.received(), [""; 0]);
    bring(own.window());
    until("the button up", || own.received().contains(&"up".into()));
    assert!(!is_down(VK_LBUTTON));
}
/// Without asking whether it would arrive.
fn send_click() {
    let press = |what| INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dwFlags: what,
                ..Default::default()
            },
        },
    };
    let click = [press(MOUSEEVENTF_LEFTDOWN), press(MOUSEEVENTF_LEFTUP)];
    // SAFETY: the size is the one of each element.
    unsafe { SendInput(&click, size_of::<INPUT>() as i32) };
}

/// Seconds of processor this program has used.
fn processor() -> f64 {
    let mut times = [FILETIME::default(); 4];
    let [born, dead, system, own] = &mut times;
    // SAFETY: only a question.
    unsafe { GetProcessTimes(GetCurrentProcess(), born, dead, system, own) }.unwrap();
    let seconds = |time: &FILETIME| {
        let ticks = u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime);
        ticks as f64 / 1e7
    };
    seconds(system) + seconds(own)
}

/// Another program, whose window takes the whole screen and does not stop changing.
struct Painter(Child);
impl Painter {
    fn start() -> Self {
        let program = std::env::current_exe().unwrap();
        let started = Command::new(program)
            .args(["--ignored", "--exact", "paint_without_rest"])
            .spawn();
        let painter = Self(started.unwrap());
        until("a window that changes", || !painter.window().is_invalid());
        painter
    }
    fn window(&self) -> HWND {
        // SAFETY: only a question.
        unsafe { FindWindowW(w!("LumeBoard"), w!("Letras")) }.unwrap_or_default()
    }
}
impl Drop for Painter {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// `cargo test --release --test windows -- --ignored --exact --nocapture measure`
#[test]
#[ignore = "only to measure"]
fn measure() {
    let painter = Painter::start();
    let viewer = Viewer::new(NOBODY);
    viewer.share_monitor("Monitor 1");
    common::measure(&viewer, processor, || drop(painter));
}
#[test]
#[ignore = "the other program of the ones above"]
fn paint_without_rest() {
    let screen = screen();
    let board = Board::open("Letras", screen);
    // A minute, in case nobody ends it before.
    for number in 0..3_000u64 {
        // SAFETY: draws in a window of this program.
        unsafe {
            let context = GetDC(Some(board.window()));
            SetBkColor(
                context,
                COLORREF(0x00FF_FFFF - (number as u32 % 8) * 0x0010_1010),
            );
            for line in 0..u64::from(screen.height) / 16 {
                let text = format!("{number} línea {line} de un documento con bastante texto ");
                let text = text + &format!("{:0220}", number * line);
                let text: Vec<u16> = text.encode_utf16().collect();
                let _ = TextOutW(context, 0, line as i32 * 16, &text);
            }
            ReleaseDC(Some(board.window()), context);
        }
        thread::sleep(Duration::from_millis(20));
    }
}
