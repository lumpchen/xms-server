//! Incremental scanning and source purging, decoupled from HTTP handlers and storage details.
//! Emits scan lifecycle events on the shared `EventBus` (forwarded to browsers over SSE).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use xms_core::{Library, ScanReport};

use crate::events::EventBus;
use crate::jobs::watch::{self, Watch};

/// Clears the "scanning" flag even if the scan thread panics.
struct ScanGuard(Arc<Scanner>);
impl Drop for ScanGuard {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.scanning.store(false, Ordering::SeqCst);
        }
    }
}

pub struct Scanner {
    pub(crate) library_db: PathBuf,
    events: EventBus,
    scanning: AtomicBool,
    dirty: AtomicBool,
    purging: AtomicBool,
    cancel: Arc<AtomicBool>,
    pub(crate) watch: Watch,
}

impl Scanner {
    /// Create the scanner and start its watcher/debounce thread.
    pub fn start(library_db: PathBuf, events: EventBus, watch_fs: bool) -> Arc<Self> {
        let (watch, rx) = watch::channel();
        let scanner = Arc::new(Self {
            library_db,
            events,
            scanning: AtomicBool::new(false),
            dirty: AtomicBool::new(false),
            purging: AtomicBool::new(false),
            cancel: Arc::new(AtomicBool::new(false)),
            watch,
        });
        watch::spawn_debounce_thread(scanner.clone(), rx);
        if watch_fs {
            scanner.rewatch();
        }
        scanner
    }

    pub fn rewatch(self: &Arc<Self>) {
        watch::rewatch(self);
    }

    /// Start a scan on a background thread; queue another one if a scan is already running.
    pub fn trigger_scan(self: &Arc<Self>) {
        if !self.begin_scan() {
            self.dirty.store(true, Ordering::SeqCst);
        }
    }

    pub fn is_scanning(&self) -> bool {
        self.scanning.load(Ordering::SeqCst)
    }

    fn begin_scan(self: &Arc<Self>) -> bool {
        if self.scanning.swap(true, Ordering::SeqCst) {
            return false;
        }
        let scanner = self.clone();
        std::thread::spawn(move || {
            let _guard = ScanGuard(scanner.clone());
            loop {
                scanner.run_scan();
                scanner.scanning.store(false, Ordering::SeqCst);
                if scanner.dirty.swap(false, Ordering::SeqCst) && !scanner.scanning.swap(true, Ordering::SeqCst) {
                    continue;
                }
                break;
            }
        });
        true
    }

    fn run_scan(&self) {
        let db = self.library_db.clone();
        self.events.emit("scan-started", ());
        let run = || -> anyhow::Result<ScanReport> {
            let mut lib = Library::open(&db)?;
            lib.set_cancel_flag(self.cancel.clone());
            // phase 1: list files (documents become searchable by name), phase 2: extract in parallel
            let mut report = lib
                .list_all_with(&mut |r| self.events.emit("scan-progress", r))
                .map_err(|e| e.context("while listing files"))?;
            self.events.emit("scan-listed", report.clone());
            report.failed += lib
                .process_pending(&mut |done, total| {
                    if done == total || done % 5 == 0 {
                        self.events.emit("index-progress", serde_json::json!({ "done": done, "total": total }));
                    }
                })
                .map_err(|e| e.context("while indexing the pending documents"))?;
            // documents indexed before chunks were kept get them now, a few hundred at a time
            let mut after = 0i64;
            while !self.cancel.load(Ordering::Relaxed) {
                let (n, last) = lib
                    .backfill_chunks_after(after, 200)
                    .map_err(|e| anyhow::Error::from(e).context("while building chunks"))?;
                if n == 0 {
                    break;
                }
                after = last;
            }
            Ok(report)
        };
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)) {
            Ok(Ok(report)) => {
                self.events.emit("scan-finished", report);
            }
            Ok(Err(e)) => {
                self.events.emit("scan-error", format!("{e:#}"));
            }
            Err(_) => {
                self.events.emit("scan-error", "scan crashed".to_string());
            }
        }
    }

    /// Delete the rows of removed folders on a background thread (one at a time).
    pub fn start_purge(self: &Arc<Self>) {
        if self.purging.swap(true, Ordering::SeqCst) {
            return;
        }
        let was_scanning = self.scanning.load(Ordering::SeqCst);
        self.cancel.store(true, Ordering::SeqCst);
        let scanner = self.clone();
        std::thread::spawn(move || {
            let run = || -> anyhow::Result<()> {
                let lib = Library::open(&scanner.library_db)?;
                loop {
                    lib.purge_removed_sources(&mut |_| {})?;
                    if !lib.has_removed_sources()? {
                        return Ok(());
                    }
                }
            };
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
            scanner.cancel.store(false, Ordering::SeqCst);
            scanner.purging.store(false, Ordering::SeqCst);
            scanner.events.emit("sources-purged", ());
            if was_scanning {
                scanner.trigger_scan();
            }
        });
    }
}
