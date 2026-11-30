// Compiled only in the isolated GitHub Actions fixture checkout.
use image::RgbImage;
use lume_desktop_lib::assistance::{self, Assistance};
use std::{fs, path::Path, thread, time::{Duration, Instant}};

fn show(work: &Path, title: &str) -> Result<(), String> {
    fs::write(work.join(format!("{title}.active")), []).map_err(|e| e.to_string())?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(8) {
        if fs::read_to_string(work.join(format!("{title}.state"))).unwrap_or_default() == "active" {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(150));
    }
    Err("Fixture did not become frontmost".into())
}

fn checked_crop(state: &Assistance, session: &str, red: bool) -> Result<RgbImage, String> {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(10) {
        let bytes = assistance::share_frame(state, session.to_string())?;
        let frame = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
        let (w, h) = (frame.width(), frame.height());
        if w < 320 || h < 180 { return Err("Unexpected display dimensions".into()); }
        // No desktop image is kept. The tested region can leave this VM only if
        // every pixel is the solid background of the frontmost CI fixture.
        let crop = frame.crop_imm(w/2-48, h/2-32, 96, 64).to_rgb8();
        if crop.pixels().all(|pixel| {
            let [r,g,b] = pixel.0;
            if red { r>184 && r<234 && g<65 && b<80 } else { b>185 && b<240 && r<64 && g<116 }
        }) {
            println!("Captured {w}x{h}, fixture centre is {}.", if red {"red"} else {"blue"});
            return Ok(crop);
        }
        thread::sleep(Duration::from_millis(120));
    }
    Err("Display did not contain the expected fixture".into())
}

fn main() -> Result<(), String> {
    let work = Path::new("/tmp/lume-monitor-qa");
    if std::env::var("GITHUB_ACTIONS").as_deref() != Ok("true")
        || std::env::var("GITHUB_REF_NAME").as_deref() != Ok("qa/macos-0.3.3-loopback")
        || fs::read_to_string(work.join("isolated-ci")).ok().as_deref() != Some("ephemeral-mac-loopback") {
        return Err("Requires the disposable loopback CI machine".into());
    }
    let list = serde_json::to_value(assistance::share_displays()?).map_err(|e| e.to_string())?;
    let displays = list.as_array().ok_or("No test display")?;
    if displays.len() != 1 {return Err("Requires exactly one virtual monitor".into());}
    let display = displays[0]["id"].as_u64().ok_or("No display ID")? as u32;
    let session = "f44b4084-5436-49fc-bf94-3ae0be2ec999";
    let state = Assistance::default();
    show(work, "selected")?;
    let focused = fs::read_to_string(work.join("selected.state")).map_err(|e|e.to_string())? == "active";
    assistance::begin_display_share(focused, &state, session.into(), display)?;
    for (fixture, name, red) in [("selected", "red", true), ("alternate", "blue", false), ("selected", "red-returned", true)] {
        show(work, fixture)?;
        let crop = checked_crop(&state, session, red)?;
        let crops = work.join("fixture-crops");
        fs::create_dir_all(&crops).map_err(|e|e.to_string())?;
        image::imageops::resize(&crop, 384, 256, image::imageops::FilterType::Nearest)
            .save(crops.join(format!("{name}.jpg"))).map_err(|e|e.to_string())?;
        if !red {
            thread::sleep(Duration::from_secs(16));
            checked_crop(&state, session, false)?;
        }
    }
    assistance::end_share(&state, session.into());
    if assistance::share_frame(&state, session.into()).is_ok() {return Err("Ended source still emits content".into());}
    println!("PASS. Native monitor tests switched between two actual apps and stopped.");
    Ok(())
}
