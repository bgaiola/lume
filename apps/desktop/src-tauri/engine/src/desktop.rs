//! What the engine needs from an operating system. Each one lives in its own folder.
use crate::{
    action::{Held, ManualInput},
    share::Permit,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}
impl Rect {
    pub fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }
    pub(crate) fn contains(&self, (x, y): (i32, i32)) -> bool {
        let (dx, dy) = (
            i64::from(x) - i64::from(self.x),
            i64::from(y) - i64::from(self.y),
        );
        (0..i64::from(self.width)).contains(&dx) && (0..i64::from(self.height)).contains(&dy)
    }
    pub fn touches(&self, other: &Self) -> bool {
        let along = |start: i32, length: u32, other: i32, another: u32| {
            i64::from(start) < i64::from(other) + i64::from(another)
                && i64::from(other) < i64::from(start) + i64::from(length)
        };
        along(self.x, self.width, other.x, other.width)
            && along(self.y, self.height, other.y, other.height)
    }
    /// The point at a fraction of the way across and down.
    pub(crate) fn at(&self, (x, y): (f64, f64)) -> Result<(i32, i32), String> {
        let along = |start: i32, length: u32, fraction: f64| {
            if !(0.0..=1.0).contains(&fraction) || length == 0 {
                return None;
            }
            start.checked_add((fraction * f64::from(length - 1)).round() as i32)
        };
        along(self.x, self.width, x)
            .zip(along(self.y, self.height, y))
            .ok_or_else(|| "Invalid position".into())
    }
    /// Where a point is, as a fraction. Nothing when it is outside.
    pub(crate) fn fraction(&self, point: (i32, i32)) -> Option<(f32, f32)> {
        let along = |start: i32, length: u32, value: i32| {
            (i64::from(value) - i64::from(start)) as f32 / length.saturating_sub(1).max(1) as f32
        };
        self.contains(point).then(|| {
            (
                along(self.x, self.width, point.0),
                along(self.y, self.height, point.1),
            )
        })
    }
}

/// What the customer chose to show.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Source {
    Window { id: u32, pid: u32 },
    Display { id: u32 },
}
impl Source {
    pub fn display(self) -> Option<u32> {
        match self {
            Self::Display { id } => Some(id),
            Self::Window { .. } => None,
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Monitor {
    pub id: u32,
    /// Its make or model. Empty when the system has nothing a person would recognise.
    pub name: String,
    pub bounds: Rect,
    pub primary: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct OpenWindow {
    pub id: u32,
    pub pid: u32,
    pub title: String,
    pub app: String,
    pub bounds: Rect,
}

/// Why something can no longer be seen.
#[derive(Debug, PartialEq)]
pub(crate) enum Lost {
    /// It does not exist any more.
    Ended(String),
    /// It may come back.
    Trouble(String),
}
impl From<&str> for Lost {
    fn from(why: &str) -> Self {
        Self::Trouble(why.into())
    }
}

/// What there is to see right now.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Sight {
    Visible {
        bounds: Rect,
        pointer: Option<(i32, i32)>,
    },
    /// The chosen window is minimised or behind another.
    Covered,
    /// The system is asking the customer something on a screen of its own.
    Secure,
}

/// Rows of blue, green, red and a byte that means nothing.
pub(crate) struct Pixels<'a> {
    pub width: usize,
    pub height: usize,
    /// Bytes from one row to the next.
    pub stride: usize,
    pub data: &'a [u8],
}

/// Looks at one source. Created and used on a single thread.
pub(crate) trait Capture {
    fn look(&mut self) -> Result<Sight, Lost>;
    /// False only when nothing was painted since the last `grab`.
    fn changed(&mut self) -> bool;
    fn grab(&mut self, receive: &mut dyn FnMut(Pixels)) -> Result<(), Lost>;
}

/// Why an action was not carried out.
#[derive(Debug, PartialEq)]
pub(crate) enum Refusal {
    /// It is not allowed there, or was meant for something that is gone. Nobody has to be told.
    Ignored,
    Failed(String),
}
/// The keyboard is in the window of Lume, where nothing is written from afar. Whoever writes cannot know it
/// unless they are told: a click that does nothing is seen, and letters that do not arrive are not.
pub(crate) const LUME_IN_FRONT: &str = "Lume in front";
impl From<&str> for Refusal {
    fn from(why: &str) -> Self {
        Self::Failed(why.into())
    }
}
impl From<String> for Refusal {
    fn from(why: String) -> Self {
        Self::Failed(why)
    }
}

/// What an action was aimed at.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Aim {
    pub source: Source,
    /// The size the source had in the picture. A source with another size is another target.
    pub size: (u32, u32),
}

/// A window, for whoever only needs to know whether it is still the same one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Target(pub u64);

/// The windows that were found to receive an action.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Goal {
    pub keyboard: Option<Target>,
    /// A point, and what is there.
    pub pointer: Option<((i32, i32), Target)>,
}

pub(crate) trait Desktop: Send + Sync {
    fn monitors(&self) -> Result<Vec<Monitor>, String>;
    /// The windows a person would recognise, front to back, without the ones of Lume.
    fn windows(&self) -> Result<Vec<OpenWindow>, String>;
    /// With `ask`, the person has just requested it and the system may ask them for permission.
    fn may_show(&self, ask: bool) -> Result<(), String>;
    fn may_act(&self, ask: bool) -> Result<(), String>;
    fn capture(&self, source: Source) -> Result<Box<dyn Capture>, Lost>;
    /// What receives the clicks at a point, or the keys when there is none, right now. It is asked with
    /// the permission locked, so it never waits for another program.
    fn target(&self, point: Option<(i32, i32)>) -> Option<Target>;
    /// Looks for where the action would land without hurry, and then acts inside `permit`.
    fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal>;
    /// The customer has just allowed something in the window of Lume, which keeps the keyboard from then on.
    /// Puts what they were using before in front again, if it is part of what is shared. Where it cannot be
    /// done, whoever writes is told.
    fn give_way(&self, _source: Source) {}
    /// Never waits for another program. False when it has to be tried again later.
    fn let_go(&self, held: &Held) -> bool;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fractions_and_points_are_inverse_on_every_monitor() {
        let left = Rect {
            x: -1920,
            y: 40,
            width: 1920,
            height: 1080,
        };
        assert_eq!(left.at((0.0, 0.0)), Ok((-1920, 40)));
        assert_eq!(left.at((1.0, 1.0)), Ok((-1, 1119)));
        for value in [-0.01, 1.01, f64::NAN] {
            assert!(left.at((value, 0.5)).is_err());
            assert!(left.at((0.5, value)).is_err());
        }
        for point in [(-1920, 40), (-1, 1119), (-777, 512)] {
            let (x, y) = left.fraction(point).unwrap();
            assert_eq!(left.at((x.into(), y.into())), Ok(point));
        }
        for outside in [(-1921, 40), (0, 40), (-5, 39), (-5, 1120)] {
            assert_eq!(left.fraction(outside), None);
        }
        assert!(Rect::default().at((0.5, 0.5)).is_err());
        assert_eq!(Rect::default().fraction((0, 0)), None);
    }
}
