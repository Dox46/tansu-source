//! Live change tracking. The system says what changed in the indexed folders
//! (ReadDirectoryChangesW on Windows, FSEvents on macOS, inotify on Linux);
//! changes are gathered for a moment, then only those paths are indexed
//! again (see [`crate::Indexer::apply`]). A slow full scan stays as a safety
//! net for what the system does not report (network shares on Linux, events
//! lost while asleep).

use crate::index::{fold_path, SKIP_DIRS};
use crossbeam_channel::{Receiver, RecvTimeoutError};
use ignore::gitignore::Gitignore;
use notify::event::{EventKind, ModifyKind, RenameMode};
use notify::{Config, Event, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const QUIET: Duration = Duration::from_millis(150);
const MAX_GATHER: Duration = Duration::from_millis(800);

#[derive(Debug, Default, Clone)]
pub struct Changes {
    /// Paths that changed. True when a folder there must be read whole:
    /// created, moved in, or events under it were lost.
    pub paths: HashMap<PathBuf, bool>,
    pub moves: Vec<(PathBuf, PathBuf)>,
    pub full: bool,
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        self.paths.is_empty() && self.moves.is_empty() && !self.full
    }

    pub fn touch(&mut self, p: PathBuf, deep: bool) {
        *self.paths.entry(p).or_default() |= deep;
    }

    pub fn merge(&mut self, o: Changes) {
        for (p, d) in o.paths {
            self.touch(p, d);
        }
        self.moves.extend(o.moves);
        self.full |= o.full;
    }
}

/// Follows chains of renames in one batch to where each file started and
/// where it ended: Word saving a.docx renames it aside and a temporary file
/// onto it, which is no move of a.docx at all.
pub fn chain_moves(moves: &[(PathBuf, PathBuf)]) -> Vec<(PathBuf, PathBuf)> {
    let mut now_from: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (a, b) in moves {
        let origin = match now_from.iter().position(|(cur, _)| cur == a) {
            Some(i) => now_from.remove(i).1,
            None => a.clone(),
        };
        now_from.retain(|(cur, _)| cur != b);
        now_from.push((b.clone(), origin));
    }
    now_from.into_iter().filter(|(cur, orig)| cur != orig).map(|(cur, orig)| (orig, cur)).collect()
}

pub struct Rules {
    roots: Vec<PathBuf>,
    skip: Vec<PathBuf>,
    data: Option<PathBuf>,
    ignores: HashMap<PathBuf, Option<Gitignore>>,
    in_git: HashMap<PathBuf, bool>,
    builtin: crate::builtin::Excluder,
    hidden: HashMap<PathBuf, bool>,
}

impl Rules {
    pub fn new(roots: &[String], excluded: &[String], data_dir: Option<&Path>) -> Self {
        Self {
            roots: roots.iter().map(PathBuf::from).collect(),
            skip: excluded.iter().map(|p| PathBuf::from(fold_path(p))).collect(),
            data: data_dir.map(Path::to_path_buf),
            ignores: HashMap::new(),
            in_git: HashMap::new(),
            builtin: crate::builtin::Excluder::default(),
            hidden: HashMap::new(),
        }
    }

    pub fn with_builtin(mut self, b: crate::builtin::Excluder) -> Self {
        self.builtin = b;
        self
    }

    /// Hidden folders between the root and the path (AppData, for one): a
    /// scan never enters them, so changes seen inside them are dropped too.
    #[cfg(windows)]
    fn hidden_dir(&mut self, d: &Path) -> bool {
        use std::os::windows::fs::MetadataExt;
        if let Some(v) = self.hidden.get(d) {
            return *v;
        }
        let v = std::fs::symlink_metadata(d).is_ok_and(|m| m.file_attributes() & 2 != 0);
        self.hidden.insert(d.to_path_buf(), v);
        v
    }

    pub fn allows(&mut self, p: &Path) -> bool {
        let Some(root) = self.roots.iter().filter(|r| p.starts_with(r)).max_by_key(|r| r.as_os_str().len()).cloned() else {
            return false;
        };
        if self.data.as_ref().is_some_and(|d| p.starts_with(d)) {
            return false;
        }
        let folded = PathBuf::from(fold_path(&p.to_string_lossy()));
        if self.skip.iter().any(|x| folded.starts_with(x)) {
            return false;
        }
        let Ok(rel) = p.strip_prefix(&root) else { return false };
        let names: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
        if names.iter().any(|n| n.starts_with('.')) || names.last().is_some_and(|n| n.starts_with("~$")) {
            return false;
        }
        if names.iter().rev().skip(1).any(|n| SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(n))) || self.builtin.excludes(p) {
            return false;
        }
        #[cfg(windows)]
        {
            let mut d = p.parent();
            while let Some(x) = d.filter(|x| x.starts_with(&root) && *x != root.as_path()) {
                if self.hidden_dir(x) {
                    return false;
                }
                d = x.parent();
            }
        }
        let meta = std::fs::symlink_metadata(p).ok();
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const HIDDEN: u32 = 2;
            if meta.as_ref().is_some_and(|m| m.file_attributes() & HIDDEN != 0) {
                return false;
            }
        }
        if meta.as_ref().is_some_and(|m| m.is_dir()) && SKIP_DIRS.iter().any(|s| names.last().is_some_and(|n| s.eq_ignore_ascii_case(n))) {
            return false;
        }
        let is_dir = meta.is_some_and(|m| m.is_dir());
        let mut dir = p.parent();
        while let Some(d) = dir.filter(|d| d.starts_with(&root)) {
            for (file, git) in [(".ignore", false), (".gitignore", true)] {
                if git && !self.in_git(d) {
                    continue;
                }
                let Some(g) = self.ignore_file(&d.join(file)) else { continue };
                let m = g.matched_path_or_any_parents(p, is_dir);
                if m.is_ignore() {
                    return false;
                }
                if m.is_whitelist() {
                    return true;
                }
            }
            dir = d.parent();
        }
        true
    }

    fn ignore_file(&mut self, f: &Path) -> Option<&Gitignore> {
        self.ignores
            .entry(f.to_path_buf())
            .or_insert_with(|| f.is_file().then(|| Gitignore::new(f).0).filter(|g| !g.is_empty()))
            .as_ref()
    }

    /// Scans read .gitignore files only inside a git repository.
    fn in_git(&mut self, d: &Path) -> bool {
        if let Some(v) = self.in_git.get(d) {
            return *v;
        }
        let v = d.join(".git").exists() || d.parent().is_some_and(|p| self.in_git(p));
        self.in_git.insert(d.to_path_buf(), v);
        v
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct WatchState {
    pub live: bool,
    pub unwatched: Vec<String>,
    /// Linux: the system's limit on watched folders was reached; this is
    /// the limit (fs.inotify.max_user_watches).
    pub limit: Option<u64>,
}

struct Inner {
    watcher: Option<RecommendedWatcher>,
    watched: Vec<String>,
    unwatched: Vec<String>,
    limit_hit: bool,
}

pub struct Watch {
    inner: Mutex<Inner>,
    /// Each folder as stored, and as the system reports it (macOS reports
    /// /private/var for /var, and links are reported resolved).
    roots: Arc<Mutex<Vec<(String, PathBuf)>>>,
}

impl Watch {
    pub fn start(on_batch: impl Fn(Changes) + Send + 'static) -> Arc<Self> {
        let (tx, rx) = crossbeam_channel::unbounded::<notify::Result<Event>>();
        let config = Config::default()
            .with_follow_symlinks(false)
            .with_event_kinds(EventKindMask::CREATE | EventKindMask::REMOVE | EventKindMask::MODIFY_DATA | EventKindMask::MODIFY_NAME);
        let watcher = RecommendedWatcher::new(
            move |e| {
                let _ = tx.send(e);
            },
            config,
        );
        if let Err(e) = &watcher {
            eprintln!("live tracking unavailable: {e}");
        }
        let w = Arc::new(Self {
            inner: Mutex::new(Inner { watcher: watcher.ok(), watched: Vec::new(), unwatched: Vec::new(), limit_hit: false }),
            roots: Arc::default(),
        });
        let me = w.clone();
        let _ = std::thread::Builder::new().name("watch".into()).spawn(move || me.gather(rx, on_batch));
        w
    }

    pub fn sync(&self, roots: &[String]) {
        if let Ok(mut r) = self.roots.lock() {
            *r = roots.iter().map(|x| (x.clone(), dunce::canonicalize(x).unwrap_or_else(|_| PathBuf::from(x)))).collect();
        }
        let Ok(mut g) = self.inner.lock() else { return };
        let inner = &mut *g;
        let Some(w) = inner.watcher.as_mut() else {
            inner.unwatched = roots.to_vec();
            return;
        };
        for old in inner.watched.clone() {
            if !roots.contains(&old) || std::fs::metadata(&old).is_err() {
                let _ = w.unwatch(Path::new(&old));
                inner.watched.retain(|x| *x != old);
            }
        }
        inner.unwatched.clear();
        for r in roots {
            if inner.watched.contains(r) {
                continue;
            }
            if std::fs::metadata(r).is_err() {
                continue; // offline: not watched, and not "unwatched" either
            }
            match w.watch(Path::new(r), RecursiveMode::Recursive) {
                Ok(()) => inner.watched.push(r.clone()),
                Err(e) => {
                    if matches!(e.kind, notify::ErrorKind::MaxFilesWatch) {
                        inner.limit_hit = true;
                        // Part of the tree is watched; the rest waits for the
                        // periodic scan. Keep the partial watch.
                        inner.watched.push(r.clone());
                    }
                    eprintln!("cannot watch {r}: {e}");
                    inner.unwatched.push(r.clone());
                }
            }
        }
    }

    pub fn state(&self) -> WatchState {
        let Ok(g) = self.inner.lock() else { return WatchState::default() };
        WatchState {
            live: g.watcher.is_some() && g.unwatched.is_empty() && !g.limit_hit,
            unwatched: g.unwatched.clone(),
            limit: g.limit_hit.then(inotify_limit).flatten(),
        }
    }

    fn gather(&self, rx: Receiver<notify::Result<Event>>, on_batch: impl Fn(Changes)) {
        let mut froms: Vec<(Option<usize>, PathBuf)> = Vec::new();
        while let Ok(first) = rx.recv() {
            let roots = self.roots.lock().map(|r| r.clone()).unwrap_or_default();
            let mut ch = Changes::default();
            self.add(&mut ch, &mut froms, first, &roots);
            let start = Instant::now();
            loop {
                let wait = QUIET.min(MAX_GATHER.saturating_sub(start.elapsed()));
                match rx.recv_timeout(wait) {
                    Ok(e) => self.add(&mut ch, &mut froms, e, &roots),
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                if start.elapsed() >= MAX_GATHER {
                    break;
                }
            }
            froms.clear();
            if !ch.is_empty() {
                on_batch(ch);
            }
        }
    }

    fn add(&self, ch: &mut Changes, froms: &mut Vec<(Option<usize>, PathBuf)>, e: notify::Result<Event>, roots: &[(String, PathBuf)]) {
        let ev = match e {
            Ok(ev) => ev,
            Err(e) => {
                if matches!(e.kind, notify::ErrorKind::MaxFilesWatch) {
                    if let Ok(mut g) = self.inner.lock() {
                        g.limit_hit = true;
                    }
                }
                for p in e.paths {
                    ch.touch(stored_form(&p, roots), true);
                }
                return;
            }
        };
        let paths: Vec<PathBuf> = ev.paths.iter().map(|p| stored_form(p, roots)).collect();
        if ev.need_rescan() {
            if paths.is_empty() {
                ch.full = true;
            }
            for p in paths {
                ch.touch(p, true);
            }
            return;
        }
        add_event(ch, froms, ev.kind, ev.attrs.tracker(), paths);
    }
}

fn add_event(ch: &mut Changes, froms: &mut Vec<(Option<usize>, PathBuf)>, kind: EventKind, tracker: Option<usize>, paths: Vec<PathBuf>) {
    match kind {
        EventKind::Create(_) => paths.into_iter().for_each(|p| ch.touch(p, true)),
        EventKind::Remove(_) => paths.into_iter().for_each(|p| ch.touch(p, false)),
        EventKind::Modify(ModifyKind::Name(mode)) => match (mode, &paths[..]) {
            (RenameMode::Both, [a, b]) => {
                if !ch.moves.iter().any(|m| m.0 == *a && m.1 == *b) {
                    ch.moves.push((a.clone(), b.clone()));
                }
                froms.retain(|(t, p)| !(tracker.is_some() && *t == tracker) && p != a);
                ch.touch(a.clone(), false);
                ch.touch(b.clone(), true);
            }
            (RenameMode::From, [a]) => {
                froms.push((tracker, a.clone()));
                ch.touch(a.clone(), false);
            }
            (RenameMode::To, [b]) => {
                // Same tracker (inotify), or the rename just before (Windows
                // reports old then new name with no tracker).
                let i = match tracker {
                    Some(_) => froms.iter().position(|(t, _)| *t == tracker),
                    None => froms.iter().rposition(|(t, _)| t.is_none()),
                };
                if let Some(i) = i {
                    let (_, a) = froms.remove(i);
                    ch.moves.push((a, b.clone()));
                }
                ch.touch(b.clone(), true);
            }
            _ => paths.into_iter().for_each(|p| ch.touch(p, true)),
        },
        EventKind::Modify(_) | EventKind::Any => paths.into_iter().for_each(|p| ch.touch(p, false)),
        EventKind::Access(_) | EventKind::Other => {}
    }
}

/// An event path written as the index writes paths: the folder as stored,
/// then the rest (Windows may report C:/x for a folder stored as C:\x).
fn stored_form(p: &Path, roots: &[(String, PathBuf)]) -> PathBuf {
    for (r, real) in roots {
        for base in [Path::new(r), real.as_path()] {
            if let Ok(rest) = p.strip_prefix(base) {
                return if rest.as_os_str().is_empty() { PathBuf::from(r) } else { Path::new(r).join(rest) };
            }
        }
    }
    p.to_path_buf()
}

fn inotify_limit() -> Option<u64> {
    if cfg!(target_os = "linux") {
        std::fs::read_to_string("/proc/sys/fs/inotify/max_user_watches").ok()?.trim().parse().ok()
    } else {
        None
    }
}

/// Notices the computer waking from sleep: a thread that sleeps finds the
/// clock moved on much further than it slept. `on_wake` is then called.
pub fn watch_sleep(on_wake: impl Fn() + Send + 'static) {
    const TICK: Duration = Duration::from_secs(20);
    let _ = std::thread::Builder::new().name("sleep".into()).spawn(move || {
        let mut last = std::time::SystemTime::now();
        loop {
            std::thread::sleep(TICK);
            let now = std::time::SystemTime::now();
            if now.duration_since(last).is_ok_and(|d| d > TICK * 4) {
                on_wake();
            }
            last = now;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, RemoveKind};

    fn pb(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    #[test]
    fn chains_of_renames() {
        let m = [(pb("a.docx"), pb("~WRL1.tmp")), (pb("~WRD0.tmp"), pb("a.docx"))];
        assert_eq!(chain_moves(&m), m);
        assert_eq!(chain_moves(&[(pb("a"), pb("b")), (pb("b"), pb("c"))]), [(pb("a"), pb("c"))]);
        assert!(chain_moves(&[(pb("a"), pb("b")), (pb("b"), pb("a"))]).is_empty());
    }

    #[test]
    fn renames_pair_up() {
        let (mut ch, mut froms) = (Changes::default(), Vec::new());
        let name = |m| EventKind::Modify(ModifyKind::Name(m));
        add_event(&mut ch, &mut froms, name(RenameMode::From), None, vec![pb("x/a.txt")]);
        add_event(&mut ch, &mut froms, name(RenameMode::To), None, vec![pb("x/b.txt")]);
        add_event(&mut ch, &mut froms, name(RenameMode::From), Some(7), vec![pb("c")]);
        add_event(&mut ch, &mut froms, name(RenameMode::To), Some(7), vec![pb("d")]);
        add_event(&mut ch, &mut froms, name(RenameMode::Both), Some(7), vec![pb("c"), pb("d")]);
        assert_eq!(ch.moves, [(pb("x/a.txt"), pb("x/b.txt")), (pb("c"), pb("d"))]);
        assert!(froms.is_empty());
        add_event(&mut ch, &mut froms, name(RenameMode::Any), None, vec![pb("e")]);
        add_event(&mut ch, &mut froms, EventKind::Create(CreateKind::Folder), None, vec![pb("f")]);
        add_event(&mut ch, &mut froms, EventKind::Remove(RemoveKind::File), None, vec![pb("g")]);
        add_event(&mut ch, &mut froms, EventKind::Modify(ModifyKind::Data(DataChange::Any)), None, vec![pb("h")]);
        assert_eq!((ch.paths[&pb("e")], ch.paths[&pb("f")], ch.paths[&pb("g")], ch.paths[&pb("h")]), (true, true, false, false));
        assert!(ch.paths[&pb("d")] && !ch.paths[&pb("c")]);
    }

    #[test]
    fn paths_take_the_stored_form() {
        let sep = std::path::MAIN_SEPARATOR;
        let root = format!("{sep}data{sep}docs");
        let roots = [(root.clone(), PathBuf::from(format!("{sep}private{sep}data{sep}docs")))];
        let got = stored_form(&Path::new(&root).join("a").join("b.txt"), &roots);
        assert_eq!(got, Path::new(&root).join("a").join("b.txt"));
        assert_eq!(stored_form(&roots[0].1.join("c.txt"), &roots), Path::new(&root).join("c.txt"));
        assert_eq!(stored_form(Path::new(&root), &roots), PathBuf::from(&root));
    }

    #[test]
    fn rules_follow_the_scan() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("r");
        for d in ["keep", "node_modules", ".hidden", "proj/.git", "proj/dist", "skip", "data"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("proj/.gitignore"), "dist/\n*.log\n").unwrap();
        let r = root.to_string_lossy().into_owned();
        let skip = root.join("skip").to_string_lossy().into_owned();
        let mut rules = Rules::new(std::slice::from_ref(&r), &[skip], Some(&root.join("data")));
        assert!(rules.allows(&root.join("keep/a.txt")));
        assert!(rules.allows(&root.join("proj/a.txt")));
        assert!(!rules.allows(&root.join("proj/dist/a.txt")));
        assert!(!rules.allows(&root.join("proj/x.log")));
        assert!(!rules.allows(&root.join("node_modules/a.txt")));
        assert!(!rules.allows(&root.join(".hidden/a.txt")));
        assert!(!rules.allows(&root.join("keep/.a.txt")));
        assert!(!rules.allows(&root.join("keep/~$a.docx")));
        assert!(!rules.allows(&root.join("skip/a.txt")));
        assert!(!rules.allows(&root.join("data/index.db")));
        assert!(!rules.allows(&dir.path().join("elsewhere.txt")));
    }
}
