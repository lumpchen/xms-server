use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use xms_core::{is_skipped_dir_name, is_temp_file_name, Library, DEFAULT_EXTENSIONS};

use super::scanner::Scanner;

const QUIET: Duration = Duration::from_secs(2);

pub struct Watch {
    pub(crate) tx: Mutex<Sender<()>>,
    pub(crate) watcher: Mutex<Option<RecommendedWatcher>>,
}

pub fn channel() -> (Watch, Receiver<()>) {
    let (tx, rx) = mpsc::channel::<()>();
    (Watch { tx: Mutex::new(tx), watcher: Mutex::new(None) }, rx)
}

pub fn spawn_debounce_thread(scanner: Arc<Scanner>, rx: Receiver<()>) {
    std::thread::spawn(move || {

        while rx.recv().is_ok() {
            while rx.recv_timeout(QUIET).is_ok() {}
            scanner.trigger_scan();
        }
    });
}

fn relevant(path: &std::path::Path, root: &std::path::Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return false };
    if rel.components().any(|c| is_skipped_dir_name(&c.as_os_str().to_string_lossy())) {
        return false;
    }
    if path.file_name().is_some_and(|n| is_temp_file_name(&n.to_string_lossy())) {
        return false;
    }
    match path.extension() {
        Some(e) => {
            let e = e.to_string_lossy().to_lowercase();
            DEFAULT_EXTENSIONS.iter().any(|x| *x == e)
        }
        None => true,
    }
}

pub fn rewatch(scanner: &Arc<Scanner>) {
    let roots: Vec<PathBuf> = match Library::open(&scanner.library_db).and_then(|l| l.list_sources()) {
        Ok(s) => s.into_iter().map(|s| PathBuf::from(s.path)).collect(),
        Err(_) => return,
    };
    let tx = scanner.watch.tx.lock().unwrap().clone();
    let cb_roots = roots.clone();
    let made = notify::recommended_watcher(move |res: notify::Result<notify::Event>| match res {
        Ok(ev) => {
            if matches!(ev.kind, EventKind::Access(_)) {
                return;
            }
            if ev.paths.iter().any(|p| cb_roots.iter().any(|r| relevant(p, r))) {
                let _ = tx.send(());
            }
        }

        Err(_) => {
            let _ = tx.send(());
        }
    });
    let mut watcher = match made {
        Ok(w) => w,
        Err(_) => return,
    };
    for r in &roots {
        let _ = watcher.watch(r, RecursiveMode::Recursive);
    }
    *scanner.watch.watcher.lock().unwrap() = Some(watcher);
}

#[cfg(test)]
mod tests {
    use super::relevant;
    use std::path::Path;

    #[test]
    fn filters_noise() {
        let root = Path::new("/docs");
        assert!(relevant(Path::new("/docs/a/report.PDF"), root));
        assert!(relevant(Path::new("/docs/newfolder"), root));
        assert!(!relevant(Path::new("/docs/a/movie.mp4"), root));
        assert!(!relevant(Path::new("/docs/proj/target/debug/x.pdf"), root));
        assert!(!relevant(Path::new("/docs/.git/HEAD.txt"), root));
        assert!(!relevant(Path::new("/other/a.pdf"), root));
        assert!(!relevant(Path::new("/docs/~$report.docx"), root));
    }
}
