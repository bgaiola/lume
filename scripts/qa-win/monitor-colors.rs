#[cfg(all(test, windows))]
mod qa_monitor_changes {
    use super::*;
    use std::{process::{Child,Command}, time::{Duration,Instant}, thread};

    struct Fixture(Child);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _=self.0.kill();
            let _=self.0.wait();
        }
    }
    fn launch(variant:&str)->Fixture {
        Fixture(Command::new(std::env::var("QA_COLOR_FIXTURE").unwrap()).arg(variant).spawn().unwrap())
    }
    fn wait_for(state:&Assistance,session:&str,expected:char) {
        let start=Instant::now();
        let mut sample=[0u8;3];
        while start.elapsed()<Duration::from_secs(12) {
            let frame=share_frame(state,session.to_string()).unwrap();
            let rgb=image::load_from_memory(&frame).expect("JPEG should decode").to_rgb8();
            sample=rgb.get_pixel(rgb.width()/2,rgb.height()/2).0;
            let [r,g,b]=sample.map(i32::from);
            if match expected {'R'=>r-g>80 && r-b>80,'G'=>g-r>80 && g-b>80,'B'=>b-r>80 && b-g>80,_=>false} {
                println!("Desktop captured {expected}: decoded {}x{} at centre {sample:?}",rgb.width(),rgb.height());
                return;
            }
            thread::sleep(Duration::from_millis(90));
        }
        panic!("Windows composition never showed synthetic {expected} fixture; last center was {sample:?}");
    }
    #[test]
    fn captured_monitor_tracks_two_changing_application_windows() {
        let session="12345678-1234-1234-1234-123456789012".to_owned();
        let state=Assistance::default();
        let _first=launch("animated");
        let monitor=share_displays().unwrap().first().unwrap().id;
        begin_display_share(true,&state,session.clone(),monitor).unwrap();
        wait_for(&state,&session,'R');
        wait_for(&state,&session,'G');
        let second=launch("blue");
        wait_for(&state,&session,'B');
        drop(second);
        wait_for(&state,&session,'R');
        end_share(&state,session.clone());
        assert!(share_frame(&state,session).is_err());
    }
}
