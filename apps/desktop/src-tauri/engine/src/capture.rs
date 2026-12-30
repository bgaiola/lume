//! The thread that captures. It keeps one picture ahead of whoever reads them, never more.
use crate::{
    desktop::{Capture, Lost, Sight},
    picture::Easel,
    share::{Share, PACE},
};
use std::time::{Duration, Instant};

const RETRY: Duration = Duration::from_millis(350);
/// How often a still screen is looked at anyway. Some drivers paint without saying so.
const REVIEW: Duration = Duration::from_millis(if cfg!(test) { 200 } else { 2_000 });
/// Not every system can say whether something changed. After this many pictures that were the same, it is
/// only looked at from time to time.
const SAME: u32 = 15;
const CALM: Duration = Duration::from_millis(120);

pub(crate) fn run(share: &Share) {
    let mut easel = Easel::default();
    while let Some((change, source)) = share.assignment() {
        let outcome = share
            .desktop
            .capture(source)
            .and_then(|mut capture| watch(share, change, capture.as_mut(), &mut easel));
        match outcome {
            Ok(()) => {}
            Err(Lost::Ended(why)) => {
                // The customer may have changed to another monitor meanwhile.
                if share.assignment().is_some_and(|(last, _)| last == change) {
                    share.end(&why);
                }
            }
            Err(Lost::Trouble(why)) => {
                share.trouble(why);
                share.rest(change, Instant::now() + RETRY, false);
            }
        }
    }
}

/// Returns when there is something else to capture, or nothing.
fn watch(
    share: &Share,
    change: u32,
    capture: &mut dyn Capture,
    easel: &mut Easel,
) -> Result<(), Lost> {
    easel.clear();
    let mut told = true;
    let mut same = 0;
    let mut looked = Instant::now();
    loop {
        let began = Instant::now();
        let sight = capture.look()?;
        let Some(wanted) = share.see(change, &sight) else {
            return Ok(());
        };
        if let Sight::Visible { bounds, .. } = &sight {
            let expected = easel.is_blank() || capture.changed();
            let wait = match (expected || !told, same) {
                (true, 0..SAME) => Duration::ZERO,
                (true, _) => CALM,
                (false, _) => REVIEW,
            };
            if wanted && looked.elapsed() >= wait {
                looked = began;
                let mut painted = Ok(None);
                capture.grab(&mut |pixels| painted = easel.paint(pixels))?;
                same += 1;
                if let Some(jpeg) = painted? {
                    same = 0;
                    // From now on every picture is compared, which costs more and misses nothing.
                    told &= expected || capture.changed();
                    share.show(change, jpeg, bounds);
                }
            }
        } else {
            // What comes after a pause is always shown, even if it looks the same.
            easel.clear();
            same = 0;
        }
        share.rest(change, began + PACE, !wanted);
    }
}
