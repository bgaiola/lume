//! Run on an isolated test Mac with Screen Recording already granted:
//! pnpm -w desktop:web
//! cargo run --locked --release --manifest-path apps/desktop/src-tauri/Cargo.toml --example macos-share-qa -- --isolated-test-mac
#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("This test needs an isolated Mac with a graphical session.");
    std::process::exit(2);
}

#[cfg(target_os = "macos")]
fn main() {
    macos::run();
}

#[cfg(target_os = "macos")]
mod macos {
    use lume_desktop_lib::{
        assistance::{self, Assistance, ManualEvent},
        input::{self, InputPermission, MouseButton},
    };
    use std::{
        fs,
        path::{Path, PathBuf},
        process::{Child, Command},
        thread,
        time::{Duration, Instant},
    };

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }

    struct Fixtures {
        directory: PathBuf,
        children: Vec<Child>,
    }
    impl Drop for Fixtures {
        fn drop(&mut self) {
            for child in &mut self.children {
                let _ = child.kill();
                let _ = child.wait();
            }
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
    fn wait(check: impl Fn() -> bool, message: &str) {
        let start = Instant::now();
        loop {
            if check() {
                return;
            }
            assert!(start.elapsed() < Duration::from_secs(12), "{message}");
            thread::sleep(Duration::from_millis(120));
        }
    }
    fn activate(dir: &Path, target: &str, action: &str, state: &str) {
        fs::write(dir.join(format!("{target}.{action}")), []).unwrap();
        wait(
            || {
                fs::read_to_string(dir.join(format!("{target}.state")))
                    .ok()
                    .as_deref()
                    == Some(state)
            },
            &format!("Fixture {target} did not become {state}"),
        );
    }
    fn colour(frame: &[u8], red: bool) -> bool {
        if frame.is_empty() {
            return false;
        }
        let pixels = image::load_from_memory(frame)
            .expect("A native frame must be a JPEG")
            .to_rgb8();
        let [r, g, b] = pixels.get_pixel(pixels.width() / 2, pixels.height() / 2).0;
        if red {
            r > 165 && g < 90 && b < 102
        } else {
            b > 165 && r < 90 && g < 128
        }
    }

    fn check_chrome(
        dir: &Path,
        fixtures: &mut Vec<Child>,
        display: u32,
        state: &Assistance,
        session: &str,
        grant: &str,
    ) {
        use xcap::{Monitor, Window};
        let binary = Path::new("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
        if !binary.is_file() {
            println!("Chrome was unavailable on this test Mac.");
            return;
        }
        let title = format!("LUME browser fixture {}", std::process::id());
        let html = dir.join("browser.html");
        fs::write(&html, format!(r#"<!doctype html><meta charset="utf-8"><title>{title}</title>
        <style>*{{box-sizing:border-box}} body{{margin:0}} button,input{{display:block;width:100%;height:50vh}}
        button{{background:rgb(235,130,30)}} input{{background:rgb(90,66,210)}}</style>
        <button onclick="document.title='{title} clicked'">Test button</button>
        <input aria-label="Test field" oninput="if(this.value==='q')document.title='{title} typed'">"#)).unwrap();
        let chrome = Command::new(binary)
            .arg(format!(
                "--user-data-dir={}",
                dir.join("chrome-profile").display()
            ))
            .args([
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-sync",
                "--disable-component-update",
                "--disable-search-engine-choice-screen",
                "--start-maximized",
            ])
            .arg(format!("file://{}", html.display()))
            .spawn()
            .unwrap();
        let pid = chrome.id();
        fixtures.push(chrome);
        let window = |name: &str| {
            Window::all().unwrap_or_default().into_iter().find(|w| {
                w.pid().ok() == Some(pid)
                    && w.is_focused().unwrap_or(false)
                    && w.title().is_ok_and(|t| t.contains(name))
            })
        };
        wait(
            || window(&title).is_some(),
            "The isolated Chrome profile must show its own test page",
        );
        let monitor = Monitor::all()
            .unwrap()
            .into_iter()
            .find(|m| m.id().ok() == Some(display))
            .unwrap();
        let stage = window(&title).unwrap();
        println!(
            "Chrome window {}x{} on monitor {}x{}.",
            stage.width().unwrap(), stage.height().unwrap(), monitor.width().unwrap(), monitor.height().unwrap()
        );
        let point = |height: f64| {
            let px = f64::from(stage.x().unwrap() - monitor.x().unwrap())
                + f64::from(stage.width().unwrap()) * 0.42;
            let py = f64::from(stage.y().unwrap() - monitor.y().unwrap())
                + f64::from(stage.height().unwrap()) * height;
            (px / f64::from(monitor.width().unwrap() - 1), py / f64::from(monitor.height().unwrap() - 1))
        };
        let button = point(0.35);
        let field = point(0.75);
        // A tab title is published before its first painted frame. Touch only when
        // both controls can be seen at the intended positions on the shared display.
        wait(|| {
            let frame = assistance::share_frame(state, session.into()).unwrap();
            let image = image::load_from_memory(&frame).unwrap().to_rgb8();
            let belongs_to = |point: (f64, f64), colour: [u8; 3]| {
                let x = (point.0 * f64::from(image.width() - 1)).round() as u32;
                let y = (point.1 * f64::from(image.height() - 1)).round() as u32;
                image.get_pixel(x, y).0.iter().zip(colour).all(|(value, expected)| value.abs_diff(expected) < 20)
            };
            belongs_to(button, [235,130,30]) && belongs_to(field, [90,66,210])
        }, "The shared display must show the Chrome button and field at the touch positions");
        let tap = |(x, y): (f64, f64)| {
            assistance::manual_input(
                false,
                state,
                session.into(),
                grant.into(),
                ManualEvent::Click {
                    x,
                    y,
                    button: MouseButton::Left,
                },
            )
            .unwrap();
        };
        tap(button);
        wait(
            || window(&format!("{title} clicked")).is_some(),
            "The maximised Chrome page must receive the click",
        );
        tap(field);
        thread::sleep(Duration::from_millis(200));
        assistance::manual_input(
            false,
            state,
            session.into(),
            grant.into(),
            ManualEvent::Key { key: "q".into() },
        )
        .unwrap();
        wait(
            || window(&format!("{title} typed")).is_some(),
            "The Chrome test field must receive the typed character",
        );
        let chrome = fixtures.last_mut().unwrap();
        chrome.kill().unwrap();
        chrome.wait().unwrap();
        println!("Maximised Chrome received the click and q on its isolated local page.");
    }

    pub fn run() {
        assert_eq!(
            std::env::args().nth(1).as_deref(),
            Some("--isolated-test-mac")
        );
        assert!(
            unsafe { CGPreflightScreenCaptureAccess() },
            "The test Mac needs Screen Recording already granted"
        );
        let dir = std::env::temp_dir().join(format!("lume-native-share-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let mut fixtures = Fixtures {
            directory: dir.clone(),
            children: Vec::new(),
        };
        let swift = dir.join("fixture.swift");
        fs::write(&swift, include_str!("../tests/fixtures/macos-share.swift")).unwrap();
        let binary = dir.join("fixture");
        assert!(Command::new("swiftc")
            .arg(&swift)
            .arg("-o")
            .arg(&binary)
            .status()
            .unwrap()
            .success());
        for name in ["selected", "picker"] {
            let bundle = dir.join(format!("{name}.app/Contents"));
            fs::create_dir_all(bundle.join("MacOS")).unwrap();
            fs::copy(&binary, bundle.join("MacOS/fixture")).unwrap();
            fs::write(bundle.join("Info.plist"), format!(r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>fixture</string><key>CFBundleIdentifier</key><string>es.lume.test.{name}</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleName</key><string>{name}</string></dict></plist>"#)).unwrap();
            fixtures.children.push(
                Command::new(bundle.join("MacOS/fixture"))
                    .arg(name)
                    .arg(&dir)
                    .spawn()
                    .unwrap(),
            );
            wait(
                || dir.join(format!("{name}.ids")).is_file(),
                "Fixture did not start",
            );
        }
        let ids: Vec<u32> = fs::read_to_string(dir.join("selected.ids"))
            .unwrap()
            .split_whitespace()
            .map(|id| id.parse().unwrap())
            .collect();
        let window = ids[0];
        let display = ids[1];
        let owner = fixtures.children[1].id();
        let source = Assistance::default();
        let window_session = "79fa1882-6cfd-4066-bb96-c56e36717f92";
        let display_session = "ea42f517-1694-4773-850f-fc00a89382a8";
        let permission = "b454e2d1-b18f-4c42-a675-67a07528c7a1";
        let frame = |session: &str| assistance::share_frame(&source, session.into()).unwrap();
        // WindowServer can publish a z-order change shortly after AppKit signals keyWindow.
        // Any image in transit still has to belong to the approved red window.
        let expect_pause = || {
            let start = Instant::now();
            loop {
                let pixels = frame(window_session);
                if pixels.is_empty() {
                    break;
                }
                assert!(
                    colour(&pixels, true),
                    "Another window's pixels reached a window-only share"
                );
                assert!(
                    start.elapsed() < Duration::from_secs(2),
                    "WindowServer never paused the approved window"
                );
                thread::sleep(Duration::from_millis(50));
            }
        };
        activate(&dir, "picker", "active", "active");
        assistance::begin_share(true, owner, &source, window_session.into(), window).unwrap();
        expect_pause();
        activate(&dir, "selected", "active", "active");
        wait(
            || colour(&frame(window_session), true),
            "First selected-window frame must be red",
        );
        activate(&dir, "selected", "sibling", "sibling");
        expect_pause();
        let count = assistance::share_displays().unwrap().len();
        println!("Available monitors: {count}");
        assert!(count > 0);
        assert!(
            assistance::begin_display_share(false, &source, display_session.into(), display)
                .is_err()
        );
        assert!(
            assistance::begin_display_share(true, &source, display_session.into(), u32::MAX)
                .is_err()
        );
        activate(&dir, "picker", "active", "active");
        expect_pause();
        assistance::begin_display_share(true, &source, display_session.into(), display).unwrap();
        assert!(assistance::share_frame(&source, window_session.into()).is_err());
        assert_eq!(
            assistance::grant_control(false, &source, display_session.into(), permission.into())
                .unwrap_err(),
            "Local approval and accessibility permission required"
        );
        assert!(assistance::manual_input(
            false,
            &source,
            display_session.into(),
            permission.into(),
            ManualEvent::Move { x: 0.5, y: 0.5 }
        )
        .is_err());
        wait(
            || colour(&frame(display_session), false),
            "Expected the blue application on the chosen display",
        );
        activate(&dir, "selected", "active", "active");
        wait(
            || colour(&frame(display_session), true),
            "Expected the red application after switching",
        );
        let attempt = |nonce: &str, event| {
            assistance::manual_input(false, &source, display_session.into(), nonce.into(), event)
        };
        let points = || -> Vec<f64> {
            fs::read_to_string(dir.join("selected.points"))
                .unwrap()
                .split_whitespace()
                .map(|p| p.parse().unwrap())
                .collect()
        };
        let click = |index: usize| {
            let at = points();
            ManualEvent::Click {
                x: at[index],
                y: at[index + 1],
                button: MouseButton::Left,
            }
        };
        let grant =
            assistance::grant_control(true, &source, display_session.into(), permission.into());
        if input::check_permission() == InputPermission::Granted {
            grant.expect(
                "A local consent and normal Accessibility permission must allow this display",
            );
            assert!(attempt(window_session, click(0)).is_err());
            assert!(attempt(permission, ManualEvent::Move { x: 1.1, y: 0.5 }).is_err());
            assert!(attempt(
                permission,
                ManualEvent::Key {
                    key: "Meta+Q".into()
                }
            )
            .is_err());
            // Start with a different app in front, exactly as after a local consent in Lume.
            // A first tap in the exposed window may activate it, but must not press the button.
            activate(&dir, "picker", "small", "active");
            wait(
                || {
                    fs::read_to_string(dir.join("selected.state"))
                        .ok()
                        .as_deref()
                        == Some("background")
                },
                "Red must start behind blue",
            );
            assistance::manual_input(
                true,
                &source,
                display_session.into(),
                permission.into(),
                click(0),
            )
            .unwrap();
            wait(
                || {
                    fs::read_to_string(dir.join("selected.state"))
                        .ok()
                        .as_deref()
                        == Some("active")
                },
                "First tap must focus the exposed red window",
            );
            assert!(!dir.join("selected.click").exists());
            attempt(
                permission,
                ManualEvent::Move {
                    x: points()[0],
                    y: points()[1],
                },
            )
            .unwrap();
            fs::write(dir.join("selected.cursor"), []).unwrap();
            wait(
                || {
                    let Some(reading) = fs::read_to_string(dir.join("selected.pointer")).ok()
                    else {
                        return false;
                    };
                    let coords: Vec<f64> = reading
                        .split_whitespace()
                        .filter_map(|n| n.parse().ok())
                        .collect();
                    let target = points();
                    coords.len() == 2
                        && (coords[0] - target[0]).abs() < 0.003
                        && (coords[1] - target[1]).abs() < 0.003
                },
                "The physical cursor must reach the requested point on the approved display",
            );
            attempt(permission, click(0)).unwrap();
            wait(
                || dir.join("selected.click").is_file(),
                "AppKit must receive a real click on the synthetic button",
            );
            attempt(permission, click(2)).unwrap();
            thread::sleep(Duration::from_millis(200));
            attempt(permission, ManualEvent::Key { key: "q".into() }).unwrap();
            wait(
                || dir.join("selected.key").is_file(),
                "AppKit must receive the typed character in the synthetic field",
            );
            assert!(
                !dir.join("selected.wrong-field").exists(),
                "The typed key must reach the field touched, not the previously focused field"
            );
            fs::write(dir.join("selected.expect-drawing"), []).unwrap();
            attempt(permission, click(4)).unwrap();
            wait(|| dir.join("selected.drawing").is_file(), "AppKit must receive a correctly positioned mouse event in the custom drawing view");
            assert!(!dir.join("selected.wrong-window").exists(),
                "A mouse button for the drawing view reached another window");
            fs::remove_file(dir.join("selected.expect-drawing")).unwrap();
            attempt(permission, click(2)).unwrap();
            thread::sleep(Duration::from_millis(200));
            fs::write(dir.join("selected.outside"), []).unwrap();
            wait(
                || {
                    fs::read_to_string(dir.join("selected.placement"))
                        .ok()
                        .as_deref()
                        == Some("outside")
                },
                "Move the fixture partly beyond the approved monitor",
            );
            attempt(permission, ManualEvent::Key { key: "x".into() }).unwrap();
            thread::sleep(Duration::from_millis(250));
            assert!(!dir.join("selected.forbidden-key").exists());
            fs::write(dir.join("selected.restore"), []).unwrap();
            wait(
                || !dir.join("selected.placement").exists(),
                "Restore the fixture entirely to the approved monitor",
            );
            fs::remove_file(dir.join("selected.click")).unwrap();
            fs::write(dir.join("selected.sheet"), []).unwrap();
            wait(
                || dir.join("selected.sheet-open").exists(),
                "Synthetic consent sheet must open",
            );
            attempt(permission, click(0)).unwrap();
            attempt(
                permission,
                ManualEvent::Key {
                    key: "Enter".into(),
                },
            )
            .unwrap();
            thread::sleep(Duration::from_millis(300));
            assert!(!dir.join("selected.click").exists());
            assert!(dir.join("selected.sheet-open").exists());
            fs::write(dir.join("selected.unsheet"), []).unwrap();
            wait(
                || !dir.join("selected.sheet-open").exists(),
                "Only the fixture dismisses its synthetic sheet",
            );
            fs::write(dir.join("selected.zoom"), []).unwrap();
            wait(
                || {
                    fs::read_to_string(dir.join("selected.zoomed"))
                        .ok()
                        .as_deref()
                        == Some("true")
                },
                "AppKit must maximise its window",
            );
            attempt(permission, click(0)).unwrap();
            wait(
                || dir.join("selected.click").is_file(),
                "The maximised window must receive a click",
            );
            fs::remove_file(dir.join("selected.click")).unwrap();
            fs::write(dir.join("selected.fullscreen-switch"), []).unwrap();
            wait(
                || dir.join("selected.fullscreen").is_file(),
                "AppKit must enter a real full-screen Space",
            );
            attempt(permission, click(0)).unwrap();
            wait(
                || dir.join("selected.click").is_file(),
                "The full-screen window must receive a click",
            );
            fs::remove_file(dir.join("selected.click")).unwrap();
            fs::write(dir.join("selected.fullscreen-switch"), []).unwrap();
            wait(
                || !dir.join("selected.fullscreen").exists(),
                "AppKit must leave full screen",
            );
            println!("AppKit maximised and full-screen windows received the test click.");
            check_chrome(
                &dir,
                &mut fixtures.children,
                display,
                &source,
                display_session,
                permission,
            );
            fs::write(dir.join("picker.large"), []).unwrap();
            assistance::revoke_control(&source, display_session.into());
            assert!(attempt(permission, click(0)).is_err());
            thread::sleep(Duration::from_millis(220));
            assert!(!dir.join("selected.click").exists());
            println!("Real AppKit button and text field received click and q; invalid scope, key and revocation verified.");
        } else {
            assert_eq!(
                grant.unwrap_err(),
                "Local approval and accessibility permission required"
            );
            println!("Native control refused by normal macOS Accessibility permission; physical delivery unverified on this runner.");
        }
        activate(&dir, "picker", "active", "active");
        wait(
            || colour(&frame(display_session), false),
            "Expected the blue application again",
        );
        if input::check_permission() == InputPermission::Granted {
            // End an actively controlled session as well as a session whose control was revoked.
            assistance::grant_control(true, &source, display_session.into(), permission.into())
                .unwrap();
        }
        assistance::end_share(&source, display_session.into());
        assert!(assistance::manual_input(
            false,
            &source,
            display_session.into(),
            permission.into(),
            ManualEvent::Move { x: 0.5, y: 0.5 }
        )
        .is_err());
        assert_eq!(
            assistance::share_frame(&source, display_session.into()).unwrap_err(),
            "Session ended"
        );
        assistance::begin_share(true, owner, &source, window_session.into(), window).unwrap();
        println!(
            "Selected monitor followed blue, red, blue. Separate consent and local stop verified."
        );
        activate(&dir, "selected", "minimise", "minimised");
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(14) {
            assert!(
                frame(window_session).is_empty(),
                "Minimised window must send a privacy pause"
            );
            thread::sleep(Duration::from_millis(250));
        }
        activate(&dir, "selected", "active", "active");
        wait(
            || colour(&frame(window_session), true),
            "The same red window must resume after 14 s",
        );
        activate(&dir, "selected", "close", "closed");
        fs::write(dir.join("selected.replacement"), []).unwrap();
        wait(
            || dir.join("selected.replacement-id").exists(),
            "Replacement window did not open",
        );
        let replacement: u32 = fs::read_to_string(dir.join("selected.replacement-id"))
            .unwrap()
            .parse()
            .unwrap();
        assert_ne!(replacement, window);
        // AppKit may keep a closed window's WindowServer identity until its application exits.
        // While that identity is cached it must stay masked, including with a sibling in front.
        for _ in 0..5 {
            match assistance::share_frame(&source, window_session.into()) {
                Ok(pixels) => assert!(
                    pixels.is_empty(),
                    "A replacement must never inherit the closed window's grant"
                ),
                Err(message) => assert!(message.starts_with("Session ended"), "{message}"),
            }
            thread::sleep(Duration::from_millis(200));
        }
        fixtures.children[0].kill().unwrap();
        fixtures.children[0].wait().unwrap();
        wait(
            || {
                assistance::share_frame(&source, window_session.into())
                    .is_err_and(|e| e.starts_with("Session ended"))
            },
            "Removing the window identity must end its grant",
        );
        println!("Window pause for 14 s and resume, selected display blue/red/blue, denial of input, invalid source and stop passed.");
    }
}
