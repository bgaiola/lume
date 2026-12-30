//! Where the window goes while sharing: small, in a corner and, when there is another monitor, away from
//! the one that is being shown.
use lume_engine::Rect;

pub const WIDTH: f64 = 380.0;
pub const HEIGHT: f64 = 560.0;
const MARGIN: f64 = 16.0;

/// In the units of the system: pixels on Windows and points on a Mac.
#[derive(Debug)]
pub struct Screen {
    pub area: Rect,
    /// Without the bars of the system.
    pub free: Rect,
    /// How many units a centimetre of the design takes.
    pub scale: f64,
}
impl Screen {
    /// The size of the small window, with its border.
    pub fn size(&self) -> (u32, u32) {
        let long = |length: f64, room: u32| ((length * self.scale).round() as u32).min(room);
        (long(WIDTH, self.free.width), long(HEIGHT, self.free.height))
    }
    /// The corner of the window that leaves it at the bottom, on the right.
    pub fn corner(&self, (width, height): (u32, u32)) -> (i32, i32) {
        let margin = (MARGIN * self.scale).round() as i32;
        let along = |start: i32, room: u32, length: u32| {
            (start + room as i32 - length as i32 - margin).max(start)
        };
        (
            along(self.free.x, self.free.width, width),
            along(self.free.y, self.free.height, height),
        )
    }
}

/// The monitor where the window is, unless it is being shown and there is another one.
pub fn choose(screens: &[Screen], here: usize, shared: Option<Rect>) -> usize {
    let hidden = |at: &usize| !shared.is_some_and(|shared| screens[*at].area.touches(&shared));
    let others = (0..screens.len()).filter(|at| *at != here);
    [here]
        .into_iter()
        .chain(others)
        .find(hidden)
        .unwrap_or(here)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }
    fn screen(area: Rect, scale: f64) -> Screen {
        let free = Rect {
            height: area.height - 40,
            ..area
        };
        Screen { area, free, scale }
    }

    #[test]
    fn stays_away_from_what_is_being_shown() {
        let screens = [
            screen(rect(0, 0, 1920, 1080), 1.0),
            screen(rect(1920, 0, 2560, 1440), 1.5),
        ];
        assert_eq!(choose(&screens, 0, None), 0);
        assert_eq!(choose(&screens, 0, Some(screens[0].area)), 1);
        assert_eq!(choose(&screens, 0, Some(screens[1].area)), 0);
        assert_eq!(choose(&screens, 1, Some(screens[1].area)), 0);
        // A window that crosses from one to the other.
        assert_eq!(choose(&screens, 1, Some(rect(1800, 0, 300, 300))), 1);
        assert_eq!(choose(&screens[..1], 0, Some(screens[0].area)), 0);
    }

    #[test]
    fn sits_in_the_corner_over_the_bar_of_the_system() {
        let plain = screen(rect(0, 0, 1920, 1080), 1.0);
        assert_eq!(plain.size(), (380, 560));
        assert_eq!(plain.corner(plain.size()), (1920 - 396, 1040 - 576));
        let dense = screen(rect(-2560, 0, 2560, 1440), 1.5);
        assert_eq!(dense.size(), (570, 840));
        assert_eq!(dense.corner(dense.size()), (-594, 1400 - 864));
        // There is always a title to drag it from.
        let small = screen(rect(0, 0, 800, 480), 1.0);
        assert_eq!(small.size(), (380, 440));
        assert_eq!(small.corner(small.size()), (404, 0));
    }
}
