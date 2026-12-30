//! The window and what it answers to its page.
use crate::{
    asked::{self, Asked, Own},
    page,
    place::{self, Screen},
    system,
};
use lume_engine::{code_in_arguments, Answer, Engine, Rect, Request};
use serde_json::{json, Value};
use std::{
    env,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{channel, Sender},
        Arc, Mutex, MutexGuard, PoisonError,
    },
    thread,
    time::Duration,
};
use tauri::{
    async_runtime::spawn_blocking,
    ipc::{Invoke, InvokeBody, InvokeError, InvokeMessage, InvokeResolver, InvokeResponseBody},
    utils::{config::BackgroundThrottlingPolicy, config::Color},
    webview::{NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse},
    AppHandle, LogicalSize, Manager, Monitor, RunEvent, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

const WINDOW: &str = "main";
const WIDTH: f64 = 900.0;
const HEIGHT: f64 = 720.0;
const NARROWEST: f64 = 480.0;
const SHORTEST: f64 = 440.0;
const MARGIN: f64 = 16.0;

type Task = Box<dyn FnOnce() + Send>;

struct Lume {
    engine: Arc<Engine>,
    /// Carries out what the person decides, one by one and in order.
    decisions: Sender<Task>,
    /// Whether there is a page that can hear about a link.
    ready: AtomicBool,
    /// The session of a link that arrived before the window.
    waiting: Mutex<Option<String>>,
    /// How the window was before it became small.
    before: Mutex<Option<Before>>,
}
struct Before {
    place: Rect,
    maximised: bool,
}

impl Lume {
    fn new() -> Self {
        let (decisions, tasks) = channel::<Task>();
        thread::spawn(move || tasks.into_iter().for_each(|task| task()));
        Self {
            engine: Arc::new(Engine::new(std::process::id())),
            decisions,
            ready: AtomicBool::default(),
            waiting: Mutex::default(),
            before: Mutex::default(),
        }
    }
    fn stop(&self) {
        self.engine.stop();
        self.engine.downloads.abandon();
    }
}
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn run() {
    let code = code_in_arguments(env::args().skip(1));
    if !system::is_first(code.as_deref()) || !system::can_show_pages() {
        return;
    }
    let builder = tauri::Builder::default()
        .manage(Lume::new())
        .invoke_handler(|invoke| {
            ask(invoke);
            true
        })
        .setup(move |app| {
            let app = app.handle();
            system::prepare(app)?;
            // A Mac hands over the link apart.
            let code = code.or_else(|| lock(&app.state::<Lume>().waiting).take());
            open(app, code.as_deref()).unwrap_or_else(|error| system::give_up(&error));
            Ok(())
        });
    let app = system::equip(builder)
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| system::give_up(&error));
    app.run(|app, event| match event {
        RunEvent::WindowEvent {
            event: WindowEvent::CloseRequested { .. },
            ..
        }
        | RunEvent::Exit => {
            app.state::<Lume>().stop();
            if let Some(window) = app.get_webview_window(WINDOW) {
                say_goodbye(&window);
            }
        }
        RunEvent::WindowEvent {
            event: WindowEvent::Destroyed,
            ..
        } => app.state::<Lume>().stop(),
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let links = urls.iter().map(|url| url.as_str());
            show(app, links.filter_map(lume_engine::code_in_link).next());
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show(app, None),
        _ => {}
    });
}

/// A Mac does not tell the page that it is going to close, and Windows does not always leave it the time to
/// say so. The technician would be left waiting for somebody who is gone.
fn say_goodbye(window: &WebviewWindow) {
    let _ = window.hide();
    let _ = window.eval("window.dispatchEvent(new PageTransitionEvent('pagehide'))");
    // The page is another process. It only needs the time to send it.
    thread::sleep(Duration::from_millis(300));
}

fn open(app: &AppHandle, code: Option<&str>) -> tauri::Result<()> {
    let page = WebviewUrl::App(page::path(code).into());
    let window = WebviewWindowBuilder::new(app, WINDOW, page)
        .title("Lume")
        .inner_size(WIDTH, HEIGHT)
        .min_inner_size(NARROWEST, SHORTEST)
        // In a small screen, all of it over the bar of the system.
        .prevent_overflow_with_margin(LogicalSize::new(MARGIN, MARGIN))
        .center()
        // On a Mac, the first click on a window that is not in front would only bring it there. This one is small and
        // at hand while the person works in another: "Allow" is a single click.
        .accept_first_mouse(true)
        .background_color(Color(0xf6, 0xf5, 0xf3, 0xff))
        // It keeps showing the screen while the person works in another window.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        // The page receives the files that are dropped on it.
        .disable_drag_drop_handler()
        .general_autofill_enabled(false)
        .on_navigation(|url| page::is_ours(url.as_str()))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        // The microphone, for the voice call, and nothing else.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        })
        .on_page_load(|window, load| {
            let ready = matches!(load.event(), PageLoadEvent::Finished);
            if !ready {
                lost(window.app_handle());
            } else if system::is_in_front(&window) {
                // On Windows, the page that takes the place of another would not receive the keyboard.
                let _ = window.as_ref().set_focus();
            }
            window.state::<Lume>().ready.store(ready, Ordering::SeqCst);
        })
        .build()?;
    system::settle(&window)
}

/// Lume was opened again, perhaps with the link of a session.
pub fn show(app: &AppHandle, code: Option<String>) {
    let lume = app.state::<Lume>();
    let Some(window) = app.get_webview_window(WINDOW) else {
        *lock(&lume.waiting) = code;
        return;
    };
    system::bring(&window);
    let Some(code) = code else { return };
    // The code only has letters and numbers.
    let _ = if lume.ready.load(Ordering::SeqCst) {
        let detail = json!({ "detail": code });
        window.eval(format!(
            "window.dispatchEvent(new CustomEvent('lume:open-code', {detail}))"
        ))
    } else {
        page::address(&code)
            .parse()
            .map_err(|_| tauri::Error::WebviewNotFound)
            .and_then(|address| window.navigate(address))
    };
}

/// The page has gone away, and whatever was shared belonged to it. The next one starts with the window as
/// it always is.
pub fn lost(app: &AppHandle) {
    app.state::<Lume>().stop();
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.set_content_protected(false);
        let _ = restore(&window);
    }
}

/// Runs in the main thread, so it only hands over what takes time.
fn ask(invoke: Invoke) {
    let Invoke {
        message, resolver, ..
    } = invoke;
    let page = message.webview_ref();
    let ours = page.label() == WINDOW && page.url().is_ok_and(|url| page::is_ours(url.as_str()));
    let app = page.app_handle().clone();
    let Some(window) = app.get_webview_window(WINDOW).filter(|_| ours) else {
        return resolver.reject("Open the customer application");
    };
    let (arguments, bytes) = content(&message);
    match asked::read(message.command(), arguments) {
        Ok(Asked::Window(own)) => answer(own, &window, resolver),
        Ok(Asked::Engine(request)) => hand_over(request, bytes, &window, resolver),
        Err(why) => resolver.reject(why),
    }
}

/// The pieces of a file come as they are, and what goes with them in the headers.
fn content(message: &InvokeMessage) -> (Value, Vec<u8>) {
    let token = || {
        let token = message.headers().get("token")?.to_str().ok()?;
        token.parse::<u32>().ok()
    };
    match message.payload() {
        InvokeBody::Raw(bytes) => (json!({ "token": token() }), bytes.clone()),
        // The same when the page had to send it by the other way, which only knows of JSON.
        InvokeBody::Json(Value::Array(numbers)) => {
            let numbers = numbers.iter().filter_map(Value::as_u64);
            let bytes = numbers.map(|number| number as u8).collect();
            (json!({ "token": token() }), bytes)
        }
        InvokeBody::Json(arguments) => (arguments.clone(), Vec::new()),
    }
}

fn hand_over(request: Request, bytes: Vec<u8>, window: &WebviewWindow, resolver: InvokeResolver) {
    let focused = system::is_in_front(window);
    let begins = matches!(
        request,
        Request::BeginShare { .. } | Request::BeginDisplayShare { .. }
    );
    let decision = request.is_decision();
    let switches = matches!(request, Request::SwitchDisplay { .. });
    if begins && focused {
        // Before the first picture.
        let _ = window.set_content_protected(true);
    }
    let app = window.app_handle();
    let (engine, window) = (app.state::<Lume>().engine.clone(), window.clone());
    let task = move || {
        let answer = catch_unwind(AssertUnwindSafe(|| engine.answer(request, focused, &bytes)));
        if decision {
            let _ = window.set_content_protected(engine.shared_area().is_some());
        }
        if switches {
            step_aside(&window);
        }
        resolver.respond(match answer {
            Ok(Ok(Answer::Json(value))) => Ok(InvokeResponseBody::Json(value.to_string())),
            Ok(Ok(Answer::Bytes(bytes))) => Ok(InvokeResponseBody::Raw(bytes)),
            Ok(Err(why)) => Err(InvokeError::from(why)),
            Err(_) => Err(InvokeError::from("Unexpected failure")),
        });
    };
    if decision {
        let _ = app.state::<Lume>().decisions.send(Box::new(task));
    } else {
        spawn_blocking(task);
    }
}

fn answer(own: Own, window: &WebviewWindow, resolver: InvokeResolver) {
    let app = window.app_handle().clone();
    match own {
        Own::DeviceInfo => resolver.resolve(json!({
            "platform": env::consts::OS,
            "version": app.package_info().version.to_string(),
            "elevated": system::is_elevated(),
        })),
        Own::SharingWindow { compact } => {
            let done = if compact {
                shrink(window)
            } else {
                restore(window)
            };
            resolver.respond(done.map_err(InvokeError::from));
        }
        Own::RestartElevated { code } => {
            if !system::is_in_front(window) {
                return resolver.reject("Local approval required");
            }
            system::restart_elevated(window, code, move |done| {
                if done.is_ok() {
                    app.exit(0);
                }
                resolver.respond(done.map_err(InvokeError::from));
            });
        }
        Own::OpenExternal { url } => {
            spawn_blocking(move || {
                resolver.respond(system::browse(&url).map_err(InvokeError::from));
            });
        }
        Own::FileReveal { token } => {
            let engine = app.state::<Lume>().engine.clone();
            spawn_blocking(move || {
                resolver.respond(engine.downloads.reveal(token).map_err(InvokeError::from));
            });
        }
    }
}

/// A Mac counts in points, which are as large in every monitor, and Windows in pixels.
fn screen(monitor: &Monitor) -> Screen {
    let density = monitor.scale_factor();
    let (unit, scale) = if cfg!(target_os = "macos") {
        (density, 1.0)
    } else {
        (1.0, density)
    };
    let rect = |place: &tauri::PhysicalPosition<i32>, size: &tauri::PhysicalSize<u32>| {
        let (place, size) = (place.to_logical(unit), size.to_logical(unit));
        Rect {
            x: place.x,
            y: place.y,
            width: size.width,
            height: size.height,
        }
    };
    let free = monitor.work_area();
    Screen {
        area: rect(monitor.position(), monitor.size()),
        free: rect(&free.position, &free.size),
        scale,
    }
}

/// Small, always in sight and, when there is another monitor, away from the one that is being shown.
fn shrink(window: &WebviewWindow) -> tauri::Result<()> {
    let lume = window.state::<Lume>();
    let monitors = window.available_monitors()?;
    let here = window.current_monitor()?;
    let here = monitors.iter().position(|monitor| {
        here.as_ref()
            .is_some_and(|h| h.position() == monitor.position())
    });
    let screens: Vec<Screen> = monitors.iter().map(screen).collect();
    if screens.is_empty() {
        return Ok(());
    }
    let here = here.unwrap_or(0);
    let chosen = place::choose(&screens, here, lume.engine.shared_area());
    let screen = &screens[chosen];

    let mut before = lock(&lume.before);
    if before.is_some() && chosen == here {
        // Once it is small, it stays where the person left it.
        return Ok(());
    }
    if before.is_none() {
        let maximised = window.is_maximized()?;
        window.unmaximize()?;
        let place = system::place(window)?;
        *before = Some(Before { place, maximised });
    }
    window.set_min_size(Some(LogicalSize::new(
        place::WIDTH - 40.0,
        place::HEIGHT - 160.0,
    )))?;
    window.set_always_on_top(true)?;
    system::float(window, true)?;
    let size = screen.size();
    let (x, y) = screen.corner(size);
    system::put(
        window,
        Rect {
            x,
            y,
            width: size.0,
            height: size.1,
        },
    )
}
/// The small window can be in the monitor that is shown from now on.
fn step_aside(window: &WebviewWindow) {
    let small = window.clone();
    let _ = window.run_on_main_thread(move || {
        if lock(&small.state::<Lume>().before).is_some() {
            let _ = shrink(&small);
        }
    });
}
fn restore(window: &WebviewWindow) -> tauri::Result<()> {
    let lume = window.state::<Lume>();
    let Some(before) = lock(&lume.before).take() else {
        return Ok(());
    };
    system::float(window, false)?;
    window.set_always_on_top(false)?;
    window.set_min_size(Some(LogicalSize::new(NARROWEST, SHORTEST)))?;
    system::put(window, before.place)?;
    if before.maximised {
        window.maximize()?;
    }
    Ok(())
}
