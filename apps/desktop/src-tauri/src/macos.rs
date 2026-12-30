//! What the window needs from macOS.
use crate::app;
use lume_engine::Rect;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
use objc2_foundation::NSLocale;
use std::{
    error::Error,
    process::{exit, Command},
    thread,
    time::Duration,
};
use tauri::{
    menu::{AboutMetadata, Menu, PredefinedMenuItem as Item, Submenu},
    AppHandle, Builder, LogicalPosition, LogicalSize, Manager, WebviewWindow, Wry,
};

/// The system keeps only one open, and hands the links over to it.
pub fn is_first(_: Option<&str>) -> bool {
    true
}
pub fn is_elevated() -> bool {
    false
}

pub fn prepare(_: &AppHandle) -> Result<(), Box<dyn Error>> {
    if let Some(main) = MainThreadMarker::new() {
        lume_engine::keep_out(main);
    }
    Ok(())
}

/// If the process of the page stops, whatever was shared stops with it.
pub fn equip(builder: Builder<Wry>) -> Builder<Wry> {
    let builder = builder.menu(menu);
    builder.on_web_content_process_terminate(|page| {
        app::lost(page.app_handle());
        let _ = page.reload();
    })
}

/// Here nobody tells the page that it is going to close, and the technician would be left waiting
/// for somebody who is gone.
pub fn say_goodbye(window: &WebviewWindow) {
    let _ = window.hide();
    let _ = window.eval("window.dispatchEvent(new PageTransitionEvent('pagehide'))");
    // The page is another process. It only needs the time to send it.
    thread::sleep(Duration::from_millis(300));
}

type Words = [&'static str; 15];
const SPANISH: Words = [
    "Acerca de Lume",
    "Ocultar Lume",
    "Ocultar otros",
    "Mostrar todo",
    "Salir de Lume",
    "Edición",
    "Deshacer",
    "Rehacer",
    "Cortar",
    "Copiar",
    "Pegar",
    "Seleccionar todo",
    "Ventana",
    "Minimizar",
    "Cerrar",
];
const PORTUGUESE: Words = [
    "Sobre o Lume",
    "Ocultar Lume",
    "Ocultar Outros",
    "Mostrar Tudo",
    "Encerrar Lume",
    "Editar",
    "Desfazer",
    "Refazer",
    "Cortar",
    "Copiar",
    "Colar",
    "Selecionar Tudo",
    "Janela",
    "Minimizar",
    "Fechar",
];
const ENGLISH: Words = [
    "About Lume",
    "Hide Lume",
    "Hide Others",
    "Show All",
    "Quit Lume",
    "Edit",
    "Undo",
    "Redo",
    "Cut",
    "Copy",
    "Paste",
    "Select All",
    "Window",
    "Minimize",
    "Close",
];
/// The same rule as the page: the first language of the person that Lume speaks.
fn words(languages: impl Iterator<Item = String>) -> Words {
    let known = |language: String| match language.get(..2)? {
        "es" => Some(SPANISH),
        "pt" => Some(PORTUGUESE),
        "en" => Some(ENGLISH),
        _ => None,
    };
    languages.filter_map(known).next().unwrap_or(SPANISH)
}

/// Without it, not even copy and paste work with the keyboard.
fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let languages = NSLocale::preferredLanguages();
    let words = words(languages.iter().map(|language| language.to_string()));
    let [about, hide, others, all, quit, edit, undo, redo, cut, copy, paste, everything, window, small, close] =
        words.map(Some);
    let information = AboutMetadata {
        name: Some("Lume".into()),
        version: Some(app.package_info().version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        ..Default::default()
    };
    let line = Item::separator(app)?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "Lume",
                true,
                &[
                    &Item::about(app, about, Some(information))?,
                    &line,
                    &Item::hide(app, hide)?,
                    &Item::hide_others(app, others)?,
                    &Item::show_all(app, all)?,
                    &Item::separator(app)?,
                    &Item::quit(app, quit)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                edit.unwrap_or_default(),
                true,
                &[
                    &Item::undo(app, undo)?,
                    &Item::redo(app, redo)?,
                    &Item::separator(app)?,
                    &Item::cut(app, cut)?,
                    &Item::copy(app, copy)?,
                    &Item::paste(app, paste)?,
                    &Item::select_all(app, everything)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                window.unwrap_or_default(),
                true,
                &[
                    &Item::minimize(app, small)?,
                    &Item::close_window(app, close)?,
                ],
            )?,
        ],
    )
}

/// In a screen of its own it could not stay beside what is being shown.
pub fn settle(window: &WebviewWindow) -> tauri::Result<()> {
    behave(window, NSWindowCollectionBehavior::FullScreenNone)
}
/// Also over the programs that take the whole screen, and when a click on the desktop sends the rest away.
pub fn float(window: &WebviewWindow, floats: bool) -> tauri::Result<()> {
    if !floats {
        return settle(window);
    }
    behave(
        window,
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary,
    )
}
fn behave(window: &WebviewWindow, how: NSWindowCollectionBehavior) -> tauri::Result<()> {
    let window: *mut NSWindow = window.ns_window()?.cast();
    // SAFETY: it is the window of this program, and this runs in the main thread.
    if let Some(window) = unsafe { window.as_ref() } {
        window.setCollectionBehavior(how);
    }
    Ok(())
}

pub fn is_in_front(window: &WebviewWindow) -> bool {
    window.is_focused().unwrap_or(false)
}
pub fn bring(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// With its title, in points.
pub fn place(window: &WebviewWindow) -> tauri::Result<Rect> {
    let scale = window.scale_factor()?;
    let corner: LogicalPosition<i32> = window.outer_position()?.to_logical(scale);
    let size: LogicalSize<u32> = window.outer_size()?.to_logical(scale);
    Ok(Rect {
        x: corner.x,
        y: corner.y,
        width: size.width,
        height: size.height,
    })
}
pub fn put(window: &WebviewWindow, place: Rect) -> tauri::Result<()> {
    let scale = window.scale_factor()?;
    let title = window.outer_size()?.height - window.inner_size()?.height;
    let inside = f64::from(place.height) - f64::from(title) / scale;
    window.set_size(LogicalSize::new(f64::from(place.width), inside))?;
    window.set_position(LogicalPosition::new(place.x, place.y))
}

pub fn restart_elevated(
    _: &WebviewWindow,
    _: String,
    done: impl FnOnce(Result<(), String>) + Send + 'static,
) {
    done(Err("Not available on this system".into()));
}

pub fn browse(url: &str) -> Result<(), String> {
    let opened = Command::new("/usr/bin/open").arg(url).status();
    match opened {
        Ok(status) if status.success() => Ok(()),
        _ => Err("Browser unavailable".into()),
    }
}

pub fn give_up(error: &tauri::Error) -> ! {
    eprintln!("{error}");
    exit(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_menu_speaks_like_the_page() {
        let quit = |languages: &[&str]| words(languages.iter().map(|l| l.to_string()))[4];
        assert_eq!(quit(&["es-ES", "en-ES"]), "Salir de Lume");
        assert_eq!(quit(&["ca-ES", "pt-BR"]), "Encerrar Lume");
        assert_eq!(quit(&["en-GB"]), "Quit Lume");
        assert_eq!(quit(&["eu-ES", "x"]), "Salir de Lume");
    }
}
