//! How far a file copy has come, for a caller that shows it and may stop it. The copiers
//! ([`crate::services::tree_copy`], [`crate::services::remote_import`]) report
//! bytes and finished files to a [`CopyMeter`]; it hands the running totals to
//! its sink, at most one every [`EVERY`]. Once its stop flag is set every call
//! answers with an error, and the copier removes what it made as for any other.

use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

/// The shortest gap between two reports: a folder of small files finishes
/// thousands a second.
const EVERY: Duration = Duration::from_millis(100);

/// Totals so far. `*_total` is 0 when the source could not be counted.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyProgress {
    pub files_done: u64,
    pub files_total: u64,
    pub bytes_done: u64,
    pub bytes_total: u64,
}

/// Where the reports go.
pub type Sink = Box<dyn FnMut(CopyProgress) + Send>;

/// The caller's end of one copy: where its reports go, and the flag that stops it.
pub struct Watcher {
    pub sink: Sink,
    pub stop: Arc<AtomicBool>,
}

pub struct CopyMeter {
    at: CopyProgress,
    watcher: Option<Watcher>,
    last: Instant,
}

impl CopyMeter {
    /// A meter nobody reads.
    pub fn silent() -> Self {
        Self::new(None, 0, 0)
    }

    /// Reports once right away, so the totals show before the first byte.
    pub fn new(watcher: Option<Watcher>, files_total: u64, bytes_total: u64) -> Self {
        let at = CopyProgress { files_total, bytes_total, ..CopyProgress::default() };
        let mut meter = Self { at, watcher, last: Instant::now() };
        meter.report();
        meter
    }

    pub fn bytes(&mut self, n: u64) -> io::Result<()> {
        self.at.bytes_done += n;
        self.tick();
        self.go_on()
    }

    /// `Err` once the caller asked for the copy to stop.
    pub fn go_on(&self) -> io::Result<()> {
        match &self.watcher {
            Some(w) if w.stop.load(Ordering::Relaxed) => Err(io::Error::other("the copy was stopped")),
            _ => Ok(()),
        }
    }

    pub fn file_done(&mut self) {
        self.at.files_done += 1;
        self.tick();
    }

    fn tick(&mut self) {
        if self.watcher.is_some() && self.last.elapsed() >= EVERY {
            self.report();
        }
    }

    fn report(&mut self) {
        if let Some(watcher) = self.watcher.as_mut() {
            (watcher.sink)(self.at);
            self.last = Instant::now();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn totals_come_first_and_a_burst_is_one_report() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let into = seen.clone();
        let watcher = Watcher { sink: Box::new(move |p| into.lock().unwrap().push(p)), stop: Arc::default() };
        let mut meter = CopyMeter::new(Some(watcher), 500, 1000);
        assert_eq!(
            *seen.lock().unwrap(),
            [CopyProgress { files_done: 0, files_total: 500, bytes_done: 0, bytes_total: 1000 }]
        );
        meter.last = Instant::now() + Duration::from_secs(60);
        for _ in 0..500 {
            meter.bytes(2).unwrap();
            meter.file_done();
        }
        assert_eq!(seen.lock().unwrap().len(), 1, "inside the gap nothing is sent");
        meter.last = Instant::now() - EVERY;
        meter.bytes(0).unwrap();
        let last = *seen.lock().unwrap().last().unwrap();
        assert_eq!((last.files_done, last.bytes_done), (500, 1000));
    }
}
