//! A browser, which is what most people have open: it draws and hears everything in its own way.
use super::{click, until, Technician, Viewer, SESSION};
use lume_engine::Rect;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{id, Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

/// Says in its title what is written in it, and how long the password is. A browser ignores what it
/// receives before it has painted, so until then it says nothing.
const PAGE: &str = r#"<!doctype html>
<meta charset="utf-8">
<title>Escrito</title>
<style>
  textarea, input { position: fixed; left: 0; width: 100%; height: 50%; box-sizing: border-box; font-size: 20px }
  textarea { top: 0 }
  input { bottom: 0 }
</style>
<textarea autofocus></textarea>
<input type="password">
<script>
  const [text, secret] = document.querySelectorAll('textarea, input');
  oninput = () => {
    document.title = `Escrito [${text.value.replaceAll('\n', '/')}] ${secret.value.length}`;
  };
  requestAnimationFrame(() => setTimeout(oninput, 500));
</script>
"#;
const FIREFOX: &str = r#"
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.preonboarding.enabled", false);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("termsofuse.bypassNotification", true);
"#;

/// The ones there are in this computer.
fn installed() -> Vec<PathBuf> {
    let known: &[&str] = if cfg!(target_os = "macos") {
        &[
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Firefox.app/Contents/MacOS/firefox",
        ]
    } else if cfg!(windows) {
        &[
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
        ]
    } else {
        &["/usr/bin/google-chrome", "/usr/bin/firefox"]
    };
    let known = known.iter().map(PathBuf::from);
    known.filter(|browser| browser.exists()).collect()
}

pub struct Browser {
    child: Child,
    folder: PathBuf,
    /// The number of its window.
    window: u32,
}
impl Browser {
    /// Once in a while Firefox forgets the page that it was asked for.
    fn open(program: &Path, number: usize, viewer: &Viewer) -> Self {
        let open = |time| Self::try_to_open(program, number * 2 + time, viewer);
        (0..2).find_map(open).unwrap_or_else(|| {
            viewer.photograph("browser");
            panic!("The page never opened");
        })
    }
    /// With nothing of the person who uses this computer.
    fn try_to_open(program: &Path, number: usize, viewer: &Viewer) -> Option<Self> {
        let folder = env::temp_dir().join(format!("lume-browser-{}-{number}", id()));
        let profile = folder.join("profile");
        fs::create_dir_all(&profile).unwrap();
        let page = folder.join("page.html");
        fs::write(&page, PAGE).unwrap();
        let mut command = Command::new(program);
        if program.to_string_lossy().to_lowercase().contains("firefox") {
            fs::write(profile.join("user.js"), FIREFOX).unwrap();
            command.arg("-no-remote").arg("-profile").arg(&profile);
            if cfg!(windows) {
                // There it is opened by another process. Like this, both of them end together.
                command.arg("-wait-for-browser");
            }
        } else {
            command.arg(format!("--user-data-dir={}", profile.display()));
            command.args([
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-sync",
                "--password-store=basic",
                "--use-mock-keychain",
                "--window-position=40,60",
                "--window-size=800,600",
            ]);
        }
        let quiet = Stdio::null;
        let child = command.arg(&page).stdout(quiet()).stderr(quiet()).spawn();
        let mut browser = Self {
            child: child.unwrap(),
            folder,
            window: 0,
        };
        // The first time in a computer it can take long.
        let limit = Instant::now() + Duration::from_secs(75);
        while browser.window == 0 {
            if Instant::now() > limit {
                return None;
            }
            thread::sleep(Duration::from_millis(100));
            let windows = viewer.engine.share_windows().unwrap();
            let page = windows.iter().find(|w| w.title.starts_with("Escrito []"));
            browser.window = page.map_or(0, |page| page.id);
        }
        Some(browser)
    }
    /// What the page says that it has received.
    pub fn title(&self, viewer: &Viewer) -> String {
        let windows = viewer.engine.share_windows().unwrap();
        let own = windows.into_iter().find(|window| window.id == self.window);
        own.map(|own| own.title).unwrap_or_default()
    }
    /// Does it again if nothing at all arrives. On a Mac, a browser that is asked for the first time who has
    /// the keyboard can take longer than Lume waits.
    fn receives(&self, viewer: &Viewer, what: impl Fn()) {
        let times = if cfg!(target_os = "macos") { 2 } else { 1 };
        for _ in 0..times {
            what();
            let limit = Instant::now() + Duration::from_secs(5);
            while Instant::now() < limit {
                if !self.title(viewer).starts_with("Escrito []") {
                    return;
                }
                thread::sleep(Duration::from_millis(20));
            }
            println!("Nothing arrived");
        }
    }
    #[track_caller]
    fn has(&self, viewer: &Viewer, expected: &str) {
        let limit = Instant::now() + Duration::from_secs(10);
        loop {
            let title = self.title(viewer);
            if title.starts_with(expected) {
                return;
            }
            if Instant::now() > limit {
                viewer.photograph("browser");
                panic!("{title:?} and not {expected:?}");
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
}
impl Drop for Browser {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.folder);
    }
}

/// Writes in each browser, first with its window shared and then with the whole monitor. `bring`: puts a
/// program in front, where the system does not do it. `then`: what this system does apart, with the places
/// of the text and of the password.
pub fn try_all(
    viewer: &Viewer,
    bring: impl Fn(u32),
    then: impl Fn(&Browser, &Technician, Rect, [(i32, i32); 2]),
) {
    let installed = installed();
    if installed.is_empty() {
        println!("SKIPPED: there is no browser to try");
    }
    for (number, program) in installed.iter().enumerate() {
        println!("{}", program.display());
        let browser = Browser::open(program, number, viewer);
        viewer
            .engine
            .begin_share(true, SESSION, browser.window)
            .unwrap();
        until("the browser in front", || {
            bring(browser.child.id());
            viewer.frame(0).kind == 1
        });
        let technician = viewer.control();
        let area = viewer.engine.shared_area().unwrap();
        let down = |part: u32| {
            let (x, y) = (area.width / 2, area.height * part / 100);
            (area.x + x as i32, area.y + y as i32)
        };
        browser.receives(viewer, || {
            technician.does(click(area, down(40)));
            technician.types("Hola, ñandú\n¿Qué tal?");
        });
        browser.has(viewer, "Escrito [Hola, ñandú/¿Qué tal?] 0");
        then(&browser, &technician, area, [down(40), down(80)]);

        viewer.share_monitor("Monitor 1");
        let technician = viewer.control();
        technician.does(click(viewer.engine.shared_area().unwrap(), down(40)));
        technician.types(" Bien.");
        browser.has(viewer, "Escrito [Hola, ñandú/¿Qué tal? Bien.] 0");
    }
}
