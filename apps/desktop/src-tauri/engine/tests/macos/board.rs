//! A window that tells everything it receives. In a program of its own it belongs to somebody else, and in
//! the one of the tests it is the window of Lume.
use dispatch2::DispatchQueue;
use lume_engine::Rect;
use objc2::{
    define_class, msg_send, rc::Retained, runtime::Sel, sel, DefinedClass, MainThreadMarker,
    MainThreadOnly,
};
use objc2_app_kit::{
    NSAlert, NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSColor, NSEvent,
    NSEventModifierFlags, NSMenu, NSMenuItem, NSModalResponse, NSOpenPanel, NSRectFill, NSScreen,
    NSSecureTextField, NSStringDrawing, NSTextView, NSView, NSWindow, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use std::{
    cell::{Cell, OnceCell},
    io::{stdin, stdout, Write},
    process::exit,
    sync::OnceLock,
    thread,
    time::Duration,
};

pub const RED: u32 = 0xC8_1E_1E;
/// Whoever finds it in the environment is the other program: a title and where to open the window.
pub const NAME: &str = "LUME_BOARD";

/// Where what is received goes.
static TELL: OnceLock<fn(&str)> = OnceLock::new();
fn tell(what: &str) {
    if let Some(tell) = TELL.get() {
        tell(what);
    }
}
fn held(event: &NSEvent) -> String {
    let flags = event.modifierFlags();
    let names = [
        (NSEventModifierFlags::Control, "Control+"),
        (NSEventModifierFlags::Option, "Alt+"),
        (NSEventModifierFlags::Shift, "Shift+"),
        (NSEventModifierFlags::Command, "Meta+"),
    ];
    let held = names.into_iter().filter(|(flag, _)| flags.contains(*flag));
    held.map(|(_, name)| name).collect()
}
fn note(what: &str, event: &NSEvent) {
    tell(&format!("{}{what}", held(event)));
}

define_class!(
    // SAFETY: NSView asks nothing else of whoever inherits from it, and there is no `Drop`.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Look]
    struct Canvas;

    impl Canvas {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }
        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool {
            true
        }
        #[unsafe(method(drawRect:))]
        fn draw(&self, _: NSRect) {
            let Look { colour, page } = self.ivars();
            let colour = colour.get().to_be_bytes().map(|part| f64::from(part) / 255.0);
            let [_, red, green, blue] = colour;
            NSColor::colorWithSRGBRed_green_blue_alpha(red, green, blue, 1.0).setFill();
            NSRectFill(self.bounds());
            if page.get() > 0 {
                for line in 0..self.bounds().size.height as u64 / 16 {
                    let page = page.get();
                    let text = format!("{page} línea {line} de un documento con bastante texto ");
                    let text = NSString::from_str(&(text + &format!("{:0220}", page * line)));
                    let place = NSPoint::new(0.0, line as f64 * 16.0);
                    // SAFETY: without attributes there is nothing that can be wrong in them.
                    unsafe { text.drawAtPoint_withAttributes(place, None) };
                }
            }
        }
        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            if let Some(window) = self.window() {
                window.makeFirstResponder(Some(self));
            }
            match event.clickCount() {
                1 => note("down", event),
                times => note(&format!("down {times}"), event),
            }
        }
        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            note("up", event);
        }
        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            note("drag", event);
        }
        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, event: &NSEvent) {
            note("menu", event);
            let menu = menu(self.mtm(), "Más", &[("Abrir otra vez", sel!(choose:), ""), ("Borrar", sel!(choose:), "")]);
            NSMenu::popUpContextMenu_withEvent_forView(&menu, event, self);
        }
        #[unsafe(method(scrollWheel:))]
        fn scroll_wheel(&self, event: &NSEvent) {
            note(&format!("wheel {} {}", event.deltaX(), event.deltaY()), event);
        }
        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            let letters = event.charactersIgnoringModifiers().map(|letters| letters.to_string());
            let letters = letters.unwrap_or_default();
            // The arrows and the like have letters of their own, which cannot be read.
            let letters: String = letters.chars().filter(|c| !c.is_control() && *c < '\u{F700}').collect();
            note(format!("{} {letters}", event.keyCode()).trim(), event);
        }
        #[unsafe(method(flagsChanged:))]
        fn flags_changed(&self, event: &NSEvent) {
            tell(&format!("holds {}", held(event).trim_end_matches('+')));
        }
        #[unsafe(method(choose:))]
        fn choose(&self, item: &NSMenuItem) {
            tell(&format!("chosen {}", item.title()));
        }
    }
);

define_class!(
    // SAFETY: NSWindow lets others decide these two things, and there is no `Drop`.
    #[unsafe(super(NSWindow))]
    #[thread_kind = MainThreadOnly]
    /// Without a title it could not have the keyboard, and the system would keep it in sight.
    struct Aside;

    impl Aside {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_have_the_keyboard(&self) -> bool {
            true
        }
        #[unsafe(method(constrainFrameRect:toScreen:))]
        fn stay(&self, place: NSRect, _: Option<&NSScreen>) -> NSRect {
            place
        }
    }
);

/// What the canvas shows: a colour, and letters on it when it is not the page 0.
struct Look {
    colour: Cell<u32>,
    page: Cell<u64>,
}
struct Parts {
    window: Retained<NSWindow>,
    canvas: Retained<Canvas>,
    text: Retained<NSTextView>,
    secret: Retained<NSSecureTextField>,
    /// Another window of the same program.
    aside: OnceCell<Retained<Aside>>,
}
thread_local! {
    static PARTS: OnceCell<Parts> = const { OnceCell::new() };
}

fn area(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}
/// AppKit counts from the bottom of the main monitor.
fn turn(main: MainThreadMarker, from: NSRect) -> NSRect {
    let high = NSScreen::screens(main)
        .iter()
        .next()
        .unwrap()
        .frame()
        .size
        .height;
    let y = high - from.origin.y - from.size.height;
    area(from.origin.x, y, from.size.width, from.size.height)
}

fn canvas(main: MainThreadMarker) -> Retained<Canvas> {
    let canvas = Canvas::alloc(main).set_ivars(Look {
        colour: Cell::new(RED),
        page: Cell::new(0),
    });
    // SAFETY: how every view begins.
    unsafe { msg_send![super(canvas), initWithFrame: NSRect::ZERO] }
}
fn aside(main: MainThreadMarker) -> Retained<Aside> {
    let (style, kind) = (NSWindowStyleMask::Borderless, NSBackingStoreType::Buffered);
    let window = Aside::alloc(main).set_ivars(());
    // SAFETY: how every window begins. It is not freed when it is closed, because its owner keeps it.
    let window: Retained<Aside> = unsafe {
        msg_send![super(window), initWithContentRect: NSRect::ZERO, styleMask: style, backing: kind, defer: false]
    };
    // SAFETY: see above.
    unsafe { window.setReleasedWhenClosed(false) };
    let canvas = canvas(main);
    window.setContentView(Some(&canvas));
    window.makeFirstResponder(Some(&canvas));
    window
}

/// Opens the window, once in each program, and says where its inside is.
pub fn open(main: MainThreadMarker, title: &str, place: Rect, hear: fn(&str)) -> Rect {
    TELL.get_or_init(|| hear);
    let place = area(
        place.x.into(),
        place.y.into(),
        place.width.into(),
        place.height.into(),
    );
    let style = NSWindowStyleMask::Titled
        | NSWindowStyleMask::Closable
        | NSWindowStyleMask::Miniaturizable
        | NSWindowStyleMask::Resizable;
    // SAFETY: the window is not freed when it is closed, because this keeps it.
    let window = unsafe {
        let window = NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(main),
            place,
            style,
            NSBackingStoreType::Buffered,
            false,
        );
        window.setReleasedWhenClosed(false);
        window
    };
    window.setTitle(&NSString::from_str(title));
    window.setFrame_display(turn(main, place), true);
    let canvas = canvas(main);
    window.setContentView(Some(&canvas));
    let NSSize { width, .. } = canvas.bounds().size;
    let half = width / 2.0;
    let text = NSTextView::initWithFrame(
        NSTextView::alloc(main),
        area(half, 10.0, half - 10.0, 160.0),
    );
    text.setRichText(false);
    text.setAutomaticQuoteSubstitutionEnabled(false);
    text.setAutomaticDashSubstitutionEnabled(false);
    text.setAutomaticTextReplacementEnabled(false);
    text.setAutomaticSpellingCorrectionEnabled(false);
    text.setAutomaticTextCompletionEnabled(false);
    canvas.addSubview(&text);
    let secret = NSSecureTextField::initWithFrame(
        NSSecureTextField::alloc(main),
        area(half, 180.0, half - 10.0, 24.0),
    );
    canvas.addSubview(&secret);
    window.makeKeyAndOrderFront(None);
    window.makeFirstResponder(Some(&canvas));
    let inside = turn(
        main,
        window.convertRectToScreen(canvas.convertRect_toView(canvas.bounds(), None)),
    );
    PARTS.with(|parts| {
        let _ = parts.set(Parts {
            window,
            canvas,
            text,
            secret,
            aside: OnceCell::new(),
        });
    });
    Rect {
        x: inside.origin.x as i32,
        y: inside.origin.y as i32,
        width: inside.size.width as u32,
        height: inside.size.height as u32,
    }
}

/// What has been written in the box.
pub fn written() -> String {
    PARTS.with(|parts| parts.get().unwrap().text.string().to_string())
}
/// Also of a program that is not in front, if the system lets it.
pub fn come_to_the_front(main: MainThreadMarker) {
    #[allow(deprecated)]
    NSApplication::sharedApplication(main).activateIgnoringOtherApps(true);
    PARTS.with(|parts| parts.get().unwrap().window.makeKeyAndOrderFront(None));
}

fn menu(main: MainThreadMarker, title: &str, items: &[(&str, Sel, &str)]) -> Retained<NSMenu> {
    let menu = NSMenu::initWithTitle(NSMenu::alloc(main), &NSString::from_str(title));
    for (title, action, key) in items {
        let (title, key) = (NSString::from_str(title), NSString::from_str(key));
        // SAFETY: whoever has the keyboard answers to them.
        unsafe { menu.addItemWithTitle_action_keyEquivalent(&title, Some(*action), &key) };
    }
    menu
}
fn menus(main: MainThreadMarker) -> Retained<NSMenu> {
    let bar = NSMenu::new(main);
    for menu in [
        menu(main, "Tablero", &[("Salir", sel!(terminate:), "")]),
        menu(
            main,
            "Pedido",
            &[
                ("Abrir", sel!(choose:), "j"),
                ("Guardar", sel!(choose:), ""),
            ],
        ),
        menu(
            main,
            "Edición",
            &[
                ("Copiar", sel!(copy:), "c"),
                ("Pegar", sel!(paste:), "v"),
                ("Seleccionar todo", sel!(selectAll:), "a"),
            ],
        ),
    ] {
        let item = NSMenuItem::new(main);
        item.setTitle(&menu.title());
        item.setSubmenu(Some(&menu));
        bar.addItem(&item);
    }
    bar
}

/// The other program. It lasts for as long as somebody can give it orders.
pub fn run(main: MainThreadMarker, about: &str) -> ! {
    let mut about = about.split(';');
    let title = about.next().unwrap();
    let place: Vec<i32> = about.map(|part| part.parse().unwrap()).collect();
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    app.setMainMenu(Some(&menus(main)));
    let place = Rect {
        x: place[0],
        y: place[1],
        width: place[2] as u32,
        height: place[3] as u32,
    };
    let print = |what: &str| {
        let mut out = stdout().lock();
        let _ = writeln!(out, "{what}").and_then(|()| out.flush());
    };
    let Rect {
        x,
        y,
        width,
        height,
    } = open(main, title, place, print);
    tell(&format!("ready {x} {y} {width} {height}"));
    thread::spawn(|| {
        for order in stdin().lines().map_while(Result::ok) {
            DispatchQueue::main()
                .exec_async(move || self::order(MainThreadMarker::new().unwrap(), &order));
        }
        exit(0);
    });
    come_to_the_front(main);
    app.run();
    exit(0);
}

/// Gives an order to the window of this program.
pub fn order(main: MainThreadMarker, order: &str) {
    PARTS.with(|parts| obey(main, parts.get().unwrap(), order));
}

fn obey(main: MainThreadMarker, parts: &Parts, order: &str) {
    let window = &parts.window;
    let (order, detail) = order.split_once(' ').unwrap_or((order, ""));
    match order {
        "front" => come_to_the_front(main),
        "read" => tell(&format!("written {:?}", written())),
        "secret" => tell(&format!(
            "secret {:?}",
            parts.secret.stringValue().to_string()
        )),
        "clear" => parts.text.setString(&NSString::new()),
        "write" => drop(window.makeFirstResponder(Some(&parts.text))),
        "password" => drop(window.makeFirstResponder(Some(&parts.secret))),
        "draw" => drop(window.makeFirstResponder(Some(&parts.canvas))),
        "paint" => {
            let look = parts.canvas.ivars();
            look.colour.set(u32::from_str_radix(detail, 16).unwrap());
            look.page.set(0);
            parts.canvas.setNeedsDisplay(true);
        }
        "scribble" => {
            let page = &parts.canvas.ivars().page;
            page.set(page.get() + 1);
            parts.canvas.setNeedsDisplay(true);
        }
        "busy" => thread::sleep(Duration::from_millis(detail.parse().unwrap())),
        "minimise" => window.miniaturize(None),
        "restore" => window.deminiaturize(None),
        "close" => window.close(),
        "hide" => window.orderOut(None),
        "whole" => window.toggleFullScreen(None),
        "move" => {
            let place: Vec<f64> = detail
                .split(' ')
                .map(|part| part.parse().unwrap())
                .collect();
            window.setFrame_display(
                turn(main, area(place[0], place[1], place[2], place[3])),
                true,
            );
        }
        // Another window at some height, that takes the keyboard.
        "aside" => {
            let place: Vec<i32> = detail
                .split(' ')
                .map(|part| part.parse().unwrap())
                .collect();
            let aside = parts.aside.get_or_init(|| aside(main));
            aside.setLevel(place[0] as isize);
            let place = area(place[1].into(), place[2].into(), 200.0, 100.0);
            aside.setFrame_display(turn(main, place), true);
            aside.makeKeyAndOrderFront(None);
        }
        "alone" => parts.aside.get().unwrap().orderOut(None),
        "conceal" => NSApplication::sharedApplication(main).hide(None),
        "ask" => {
            let alert = NSAlert::new(main);
            alert.setMessageText(&NSString::from_str("¿Guardar los cambios?"));
            alert.addButtonWithTitle(&NSString::from_str("Guardar"));
            alert.addButtonWithTitle(&NSString::from_str("Cancelar"));
            let answered =
                block2::RcBlock::new(|answer: NSModalResponse| tell(&format!("answered {answer}")));
            alert.beginSheetModalForWindow_completionHandler(window, Some(&answered));
        }
        "choose" => {
            let panel = NSOpenPanel::openPanel(main);
            let answered =
                block2::RcBlock::new(|answer: NSModalResponse| tell(&format!("answered {answer}")));
            panel.beginWithCompletionHandler(&answered);
        }
        _ => panic!("Unknown order: {order}"),
    }
}
