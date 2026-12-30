//! Linux with an X11 session.
mod eye;
mod hands;
mod keyboard;
mod link;
mod lock;

use crate::{
    action::{Held, ManualInput},
    desktop::*,
    share::Permit,
};
use hands::Hands;
use link::Link;
use lock::SessionLock;
use std::sync::{Arc, Mutex, PoisonError};

pub(crate) struct System {
    owner: u32,
    lock: Arc<SessionLock>,
    /// One connection for everything except capturing, which would make the pointer wait.
    hands: Mutex<Option<Arc<Hands>>>,
}

impl System {
    pub fn new(owner: u32) -> Self {
        Self {
            owner,
            lock: Arc::new(SessionLock::new(owner)),
            hands: Mutex::default(),
        }
    }
    fn hands(&self) -> Result<Arc<Hands>, String> {
        let mut open = self.hands.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(hands) = &*open {
            return Ok(hands.clone());
        }
        let hands = Arc::new(Hands::new(Link::open(self.owner)?, self.lock.clone())?);
        *open = Some(hands.clone());
        Ok(hands)
    }
}

impl Desktop for System {
    fn monitors(&self) -> Result<Vec<Monitor>, String> {
        self.hands()?.link.monitors()
    }
    fn windows(&self) -> Result<Vec<OpenWindow>, String> {
        Ok(self.hands()?.link.windows())
    }
    /// X11 lets every program see and control the others.
    fn may_show(&self, ask: bool) -> Result<(), String> {
        if ask {
            self.lock.start_over();
        }
        self.hands().map(drop)
    }
    fn may_act(&self, _ask: bool) -> Result<(), String> {
        self.hands().map(drop)
    }
    fn capture(&self, source: Source) -> Result<Box<dyn Capture>, Lost> {
        let link = Link::open(self.owner).map_err(Lost::Ended)?;
        Ok(Box::new(eye::Eye::open(link, self.lock.clone(), source)?))
    }
    fn target(&self, point: Option<(i32, i32)>) -> Option<Target> {
        self.hands().ok()?.target(point)
    }
    fn act(&self, aim: Aim, action: &ManualInput, permit: &Permit) -> Result<(), Refusal> {
        self.hands()?.act(aim, action, permit)
    }
    fn let_go(&self, held: &Held) -> bool {
        if let Ok(hands) = self.hands() {
            hands.let_go(held);
        }
        true
    }
}
