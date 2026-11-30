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
    use lume_desktop_lib::assistance::{self, Assistance, ManualEvent};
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
            fixtures
                .children
                .push(Command::new(&binary).arg(name).arg(&dir).spawn().unwrap());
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
            assistance::grant_control(true, &source, display_session.into(), permission.into())
                .unwrap_err(),
            "Display sharing is view only"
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
        activate(&dir, "picker", "active", "active");
        wait(
            || colour(&frame(display_session), false),
            "Expected the blue application again",
        );
        assistance::end_share(&source, display_session.into());
        assert_eq!(
            assistance::share_frame(&source, display_session.into()).unwrap_err(),
            "Session ended"
        );
        assistance::begin_share(true, owner, &source, window_session.into(), window).unwrap();
        println!(
            "Selected monitor followed blue, red, blue. View-only consent and local stop verified."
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
