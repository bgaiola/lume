//! Another monitor, which does not exist, for the systems where a program can plug one. See monitor.m and
//! monitor.cpp in apps/desktop/test.
use lume_engine::Rect;
use std::{
    env,
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
};

/// It is there until this is dropped.
pub struct Second {
    cable: Child,
    pub place: Rect,
}
impl Second {
    /// Nothing when these tests were not told who plugs it.
    pub fn plug(about: &[&str]) -> Option<Self> {
        let mut cable = Command::new(env::var_os("LUME_TEST_MONITOR")?)
            .args(about)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut said = String::new();
        let mut lines = BufReader::new(cable.stdout.take().unwrap());
        lines.read_line(&mut said).unwrap();
        let place = said.trim().strip_prefix("ready ").expect(&said).split(' ');
        let place: Vec<i32> = place.map(|part| part.parse().unwrap()).collect();
        let place = Rect {
            x: place[0],
            y: place[1],
            width: place[2] as u32,
            height: place[3] as u32,
        };
        Some(Self { cable, place })
    }
}
impl Drop for Second {
    fn drop(&mut self) {
        drop(self.cable.stdin.take());
        let _ = self.cable.wait();
    }
}
