//! What the window needs from Windows.
use crate::{app, page};
use lume_engine::{session_code, Rect};
use std::{
    env,
    error::Error,
    ffi::{c_void, OsString},
    io,
    os::windows::ffi::{OsStrExt, OsStringExt},
    process::{exit, id, Command},
    slice,
    sync::OnceLock,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Builder, Manager, WebviewWindow, Wry};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    },
    ProcessFailedEventHandler,
};
use windows::{
    core::{w, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, E_ACCESSDENIED, HWND, LPARAM, LRESULT,
            RECT, WPARAM,
        },
        Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME},
        System::{
            Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
            DataExchange::COPYDATASTRUCT,
            LibraryLoader::GetModuleHandleW,
            SystemInformation::GetWindowsDirectoryW,
            Threading::{CreateMutexW, OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        },
        UI::{
            Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW},
            WindowsAndMessaging::{
                AllowSetForegroundWindow, ChangeWindowMessageFilterEx, CreateWindowExW,
                DefWindowProcW, FindWindowExW, GetForegroundWindow, GetWindowRect,
                GetWindowThreadProcessId, IsIconic, MessageBoxW, RegisterClassW, ReplyMessage,
                SendMessageTimeoutW, SetForegroundWindow, SetWindowPos, ShowWindow, HWND_MESSAGE,
                IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_YESNO, MESSAGEBOX_STYLE, MSGFLT_ALLOW,
                SMTO_ABORTIFHUNG, SWP_NOACTIVATE, SWP_NOZORDER, SW_RESTORE, SW_SHOWNORMAL,
                WINDOW_EX_STYLE, WINDOW_STYLE, WM_COPYDATA, WNDCLASSW,
            },
        },
    },
};

pub use lume_engine::is_elevated;

/// One for each person with a session open in this computer.
const RUNNING: PCWSTR = w!("Local\\app.lume.desktop");
const LISTENER: PCWSTR = w!("app.lume.desktop.links");
/// What another Lume writes in its messages.
const LINK: usize = 0x656D_754C;
const PATIENCE: Duration = Duration::from_secs(10);

/// Whether this is the only Lume. If not, the other one comes to the front with the session of the link.
pub fn is_first(code: Option<&str>) -> bool {
    previous(env::args()).into_iter().for_each(wait_for);
    // The other one can be opening, and not hear yet, or closing.
    let limit = Instant::now() + PATIENCE;
    loop {
        if claim() {
            return true;
        }
        if tell(code.unwrap_or_default()) || Instant::now() > limit {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
}
fn claim() -> bool {
    // SAFETY: the name is a constant, and only the handle received is closed.
    unsafe {
        match CreateMutexW(None, false, RUNNING) {
            Ok(other) if GetLastError() == ERROR_ALREADY_EXISTS => {
                let _ = CloseHandle(other);
                false
            }
            // Held for as long as the program runs.
            Ok(_) => true,
            // The one of an administrator cannot even be opened.
            Err(why) => why.code() != E_ACCESSDENIED,
        }
    }
}
fn tell(code: &str) -> bool {
    let data = COPYDATASTRUCT {
        dwData: LINK,
        cbData: code.len() as u32,
        lpData: code.as_ptr() as *mut c_void,
    };
    // SAFETY: Windows copies the message, and `data` outlives the call.
    unsafe {
        let Ok(listener) = FindWindowExW(Some(HWND_MESSAGE), None, LISTENER, None) else {
            return false;
        };
        let mut pid = 0;
        GetWindowThreadProcessId(listener, Some(&mut pid));
        // The person has just used this one, so it can let the other come to the front.
        let _ = AllowSetForegroundWindow(pid);
        let content = LPARAM(&raw const data as isize);
        let wait = PATIENCE.as_millis() as u32;
        let answer = SendMessageTimeoutW(
            listener,
            WM_COPYDATA,
            WPARAM(0),
            content,
            SMTO_ABORTIFHUNG,
            wait,
            None,
        );
        answer.0 != 0
    }
}

static APP: OnceLock<AppHandle> = OnceLock::new();

/// From now on this one hears about the links that others receive.
pub fn prepare(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let _ = APP.set(app.clone());
    // SAFETY: the class and its name are constants, and `listen` lives as long as the program.
    unsafe {
        let module = GetModuleHandleW(None)?.into();
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(listen),
            hInstance: module,
            lpszClassName: LISTENER,
            ..Default::default()
        });
        let (style, more) = (WINDOW_STYLE(0), WINDOW_EX_STYLE(0));
        let parent = Some(HWND_MESSAGE);
        let listener = CreateWindowExW(
            more,
            LISTENER,
            None,
            style,
            0,
            0,
            0,
            0,
            parent,
            None,
            Some(module),
            None,
        )?;
        if is_elevated() {
            // Links are opened by programs with fewer rights, which Windows would not let through.
            ChangeWindowMessageFilterEx(listener, WM_COPYDATA, MSGFLT_ALLOW, None)?;
        }
    }
    Ok(())
}
unsafe extern "system" fn listen(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if message != WM_COPYDATA {
        // SAFETY: what arrives goes on as it came.
        return unsafe { DefWindowProcW(window, message, w, l) };
    }
    // SAFETY: Windows gives a copy of what was sent, which lives until this returns.
    let (kind, content) = unsafe {
        let data = &*(l.0 as *const COPYDATASTRUCT);
        let content = match data.lpData.is_null() {
            true => &[][..],
            false => slice::from_raw_parts(data.lpData as *const u8, data.cbData as usize),
        };
        (data.dwData, content.to_vec())
    };
    let Some(app) = APP.get().filter(|_| kind == LINK) else {
        return LRESULT(0);
    };
    let code = String::from_utf8(content).ok();
    // SAFETY: the other one can go. While it waits, nothing can be asked of the browser from here.
    let _ = unsafe { ReplyMessage(LRESULT(1)) };
    app::show(app, code.and_then(|code| session_code(&code)));
    LRESULT(1)
}

pub fn equip(builder: Builder<Wry>) -> Builder<Wry> {
    builder
}

/// The page hears by itself that it is going to close.
pub fn say_goodbye(_: &WebviewWindow) {}

/// If the browser below stops, whatever was shared stops with it.
pub fn settle(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    window.with_webview(move |webview| {
        let watch = ProcessFailedEventHandler::create(Box::new(move |page, failure| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            // SAFETY: `kind` outlives the call.
            unsafe { failure.map(|failure| failure.ProcessFailedKind(&mut kind)) }.transpose()?;
            match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
                    app::lost(&app);
                    // SAFETY: the page is the one that has just failed.
                    unsafe { page.map(|page| page.Reload()) }.transpose()?;
                }
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => app.exit(1),
                // The others start again by themselves.
                _ => {}
            }
            Ok(())
        }));
        // SAFETY: the page keeps `watch` for as long as it needs it.
        let _ = unsafe {
            let page = webview.controller().CoreWebView2();
            page.and_then(|page| page.add_ProcessFailed(&watch, &mut 0))
        };
    })
}

pub fn is_in_front(window: &WebviewWindow) -> bool {
    // SAFETY: only a question.
    let front = unsafe { GetForegroundWindow() };
    window.hwnd().is_ok_and(|window| window == front)
}
pub fn bring(window: &WebviewWindow) {
    let Ok(window) = window.hwnd() else { return };
    // SAFETY: it is a window of this program.
    unsafe {
        if IsIconic(window).as_bool() {
            let _ = ShowWindow(window, SW_RESTORE);
        }
        let _ = SetForegroundWindow(window);
    }
}

/// With its border.
pub fn place(window: &WebviewWindow) -> tauri::Result<Rect> {
    let mut place = RECT::default();
    // SAFETY: `place` outlives the call.
    unsafe { GetWindowRect(window.hwnd()?, &mut place) }.map_err(io::Error::from)?;
    Ok(Rect {
        x: place.left,
        y: place.top,
        width: (place.right - place.left) as u32,
        height: (place.bottom - place.top) as u32,
    })
}
pub fn put(window: &WebviewWindow, place: Rect) -> tauri::Result<()> {
    let window = window.hwnd()?;
    let (width, height) = (place.width as i32, place.height as i32);
    let how = SWP_NOZORDER | SWP_NOACTIVATE;
    // Going to a monitor with another scale changes its size.
    for _ in 0..2 {
        // SAFETY: it is a window of this program.
        unsafe { SetWindowPos(window, None, place.x, place.y, width, height, how) }
            .map_err(io::Error::from)?;
    }
    Ok(())
}
pub fn float(_: &WebviewWindow, _: bool) -> tauri::Result<()> {
    Ok(())
}

/// Lume and its browser, which have to finish before the one with more rights takes their place.
fn previous(arguments: impl Iterator<Item = String>) -> Vec<u32> {
    let number = |argument: String| argument.strip_prefix("--after=")?.parse().ok();
    arguments.filter_map(number).collect()
}
fn wait_for(pid: u32) {
    // SAFETY: only waits, and closes the handle it received.
    unsafe {
        if let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(process, PATIENCE.as_millis() as u32);
            let _ = CloseHandle(process);
        }
    }
}

/// Opens the same session as administrator. `done` hears what the person answered to Windows.
pub fn restart_elevated(
    window: &WebviewWindow,
    code: String,
    done: impl FnOnce(Result<(), String>) + Send + 'static,
) {
    let owner = window.hwnd().map_or(0, |window| window.0 as usize);
    let _ = window.with_webview(move |webview| {
        let mut browser = 0;
        // SAFETY: `browser` outlives the call.
        let _ = unsafe {
            let page = webview.controller().CoreWebView2();
            page.and_then(|page| page.BrowserProcessId(&mut browser))
        };
        let arguments = format!("--code={code} --after={} --after={browser}", id());
        // The question of Windows can take as long as the person needs.
        thread::spawn(move || done(open_as_administrator(owner, &arguments)));
    });
}
fn open_as_administrator(owner: usize, arguments: &str) -> Result<(), String> {
    let program = env::current_exe().map_err(|_| "Program not found")?;
    let program: Vec<u16> = program.as_os_str().encode_wide().chain([0]).collect();
    let arguments = HSTRING::from(arguments);
    let mut order = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC,
        hwnd: HWND(owner as *mut c_void),
        lpVerb: w!("runas"),
        lpFile: PCWSTR(program.as_ptr()),
        lpParameters: PCWSTR(arguments.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: every text ends in zero and outlives the call.
    let opened = unsafe {
        let ready = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let opened = ShellExecuteExW(&mut order);
        if ready {
            CoUninitialize();
        }
        opened
    };
    opened.map_err(|_| "Administrator rights refused".into())
}

/// Through the desktop, so that the browser is the one of the person and never an administrator's.
pub fn browse(url: &str) -> Result<(), String> {
    let mut folder = [0; 260];
    // SAFETY: only writes where it is told.
    let length = unsafe { GetWindowsDirectoryW(Some(&mut folder)) } as usize;
    let folder = OsString::from_wide(folder.get(..length).unwrap_or_default());
    let explorer = std::path::Path::new(&folder).join("explorer.exe");
    let opened = Command::new(explorer).arg(url).spawn();
    opened.map(drop).map_err(|_| "Browser unavailable".into())
}

/// What this says by itself, when there is no page to say it.
struct Words {
    missing: &'static str,
    not_added: &'static str,
    broken: &'static str,
}
const SPANISH: Words = Words {
    missing: "A este ordenador le falta un componente de Windows, WebView2, y Lume no se puede \
        abrir sin él.\n\n¿Lo instalo ahora? Es de Microsoft, es gratis y tarda un par de minutos.",
    not_added: "No se ha podido instalar. Comprueba que hay internet y abre Lume otra vez.\n\n\
        También puedes entrar en la sesión desde el navegador, en lumeapp.es.",
    broken: "Lume no se ha podido abrir.\n\n\
        Reinicia el ordenador. Si vuelve a pasar, quita Lume y vuelve a instalarlo.",
};
const PORTUGUESE: Words = Words {
    missing: "Falta neste computador um componente do Windows, o WebView2, e o Lume não abre sem \
        ele.\n\nInstalar agora? É da Microsoft, é gratuito e leva uns dois minutos.",
    not_added: "Não foi possível instalar. Verifique se há internet e abra o Lume outra vez.\n\n\
        Você também pode entrar na sessão pelo navegador, em lumeapp.es.",
    broken: "Não foi possível abrir o Lume.\n\n\
        Reinicie o computador. Se acontecer de novo, remova o Lume e instale outra vez.",
};
const ENGLISH: Words = Words {
    missing: "This computer is missing a component of Windows, WebView2, and Lume cannot open \
        without it.\n\nInstall it now? It is by Microsoft, it is free and it takes a couple of \
        minutes.",
    not_added: "It could not be installed. Check the internet connection and open Lume \
        again.\n\nYou can also join the session in your browser, at lumeapp.es.",
    broken: "Lume could not open.\n\n\
        Restart the computer. If it happens again, uninstall Lume and install it again.",
};
fn words() -> Words {
    let mut names = [0; 512];
    let (mut count, mut size) = (0, names.len() as u32);
    let room = PWSTR(names.as_mut_ptr());
    // SAFETY: only writes in that room, whose size it knows. If it fails, there is nothing in it.
    let _ = unsafe {
        GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, Some(room), &mut size)
    };
    let names = String::from_utf16_lossy(&names);
    page::spoken(
        names.split('\0').map(String::from),
        [SPANISH, PORTUGUESE, ENGLISH],
    )
}
/// Whether the person said yes, if it was a question.
fn say(what: &str, how: MESSAGEBOX_STYLE) -> bool {
    // SAFETY: the text outlives the call.
    unsafe { MessageBoxW(None, &HSTRING::from(what), w!("Lume"), how) == IDYES }
}

/// What shows the pages is a component of Windows that old computers do not have, and that whoever installed
/// Lume may have added only for themselves. What adds it is by Microsoft, and comes next to Lume.
pub fn can_show_pages() -> bool {
    let can = || tauri::webview_version().is_ok();
    if can() {
        return true;
    }
    let words = words();
    if !say(words.missing, MB_YESNO | MB_ICONINFORMATION) {
        return false;
    }
    let _ = env::current_exe().and_then(|lume| {
        let its_installer = lume.with_file_name("MicrosoftEdgeWebview2Setup.exe");
        Command::new(its_installer).arg("/install").status()
    });
    let added = can();
    if !added {
        say(words.not_added, MB_ICONERROR);
    }
    added
}

pub fn give_up(_: &tauri::Error) -> ! {
    say(words().broken, MB_ICONERROR);
    exit(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_waits_for_processes() {
        let arguments = [
            "lume.exe",
            "--code=K7M2P",
            "--after=7",
            "--after=x",
            "--after=-1",
            "--after=12",
        ];
        let arguments = arguments.into_iter().map(String::from);
        assert_eq!(previous(arguments), [7, 12]);
    }
}
