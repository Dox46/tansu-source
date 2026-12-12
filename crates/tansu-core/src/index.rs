//! Scans the chosen folders, works out what changed since last time, and
//! feeds new or changed files through the extraction workers.

use crate::db::{self, CLOUD_ONLY, STATUS_FAILED, STATUS_NAME_ONLY, STATUS_OK, STATUS_PENDING};

/// Raised when extraction learns to read files it could not read before.
const READER: &str = "5";
/// Extensions whose reader is new or better at each READER version: their
/// files are read again once, whatever their state.
const REREAD: &[&str] = &[
    "odt", "ods", "odp", "odg", "ott", "ots", "otp", "otg", "fodt", "fods", "fodp", "fodg", "epub", "msg",
    "doc", "dot", "xls", "xlt", "xlsb", "ppt", "pps", "pot",
];
use crate::extract::{is_cloud_only, kind_for_file, Segment};
use crate::text::fts_prepare;
use crate::worker::{Outcome, Worker};
use anyhow::Result;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

const CHUNK_CHARS: usize = 1200;
const BATCH: usize = 64;
const BATCH_MAX: usize = 4096;
const BATCH_BYTES: usize = 64 << 20;
const COMMIT_EVERY: Duration = Duration::from_secs(1);

pub(crate) const SKIP_DIRS: &[&str] = &[
    "node_modules", ".git", ".svn", ".hg", "target", "__pycache__", ".venv", "venv", ".gradle",
    ".idea", ".vs", "System Volume Information", ".cache", ".npm", ".pnpm-store",
];

#[derive(Debug, Clone, Default, Serialize)]
pub struct Progress {
    pub phase: String,
    pub files_seen: u64,
    pub to_index: u64,
    pub indexed: u64,
    pub failed: u64,
    pub removed: u64,
    /// Files skipped on the last scan because their name is not valid
    /// Unicode (possible on Linux): no path Tansu stores could open them.
    pub bad_names: u64,
    pub current: String,
}

#[derive(Clone)]
pub struct Indexer {
    pub db_path: PathBuf,
    pub worker_exe: PathBuf,
    pub progress: Arc<Mutex<Progress>>,
    pub cancel: Arc<AtomicBool>,
    /// Set while indexing should wait (on battery, a game in front, or
    /// asked by the person). Checked between files: nothing is cut short.
    pub paused: Arc<AtomicBool>,
    pub workers: usize,
    pub timeout: Duration,
}

struct Seen {
    size: i64,
    mtime: i64,
    ctime: Option<i64>,
    name: String,
    cloud: bool,
    ext: String,
}

#[derive(Default)]
struct Scan {
    seen: HashMap<String, Seen>,
    offline: Vec<String>,
    /// Folders and files the walk failed to read: what the index holds
    /// under them is kept, since their absence proves nothing.
    unread: Vec<PathBuf>,
    bad_names: u64,
}

impl Scan {
    fn gone(&self, path: &str) -> bool {
        let p = Path::new(path);
        !self.seen.contains_key(path)
            && !self.offline.iter().any(|r| p.starts_with(r))
            && !self.unread.iter().any(|d| p.starts_with(d))
    }
}

pub(crate) fn fold_path(s: &str) -> String {
    if cfg!(any(windows, target_os = "macos")) {
        s.to_lowercase()
    } else {
        s.to_owned()
    }
}

/// The path a walk error is about, when the error means something could not
/// be read (a folder listing, a file's details). None for errors that hide
/// nothing, such as a malformed .gitignore.
fn unread_path(e: &ignore::Error) -> Option<Option<PathBuf>> {
    match e {
        ignore::Error::Io(_) => Some(None),
        ignore::Error::WithPath { path, err } => unread_path(err).map(|p| p.or_else(|| Some(path.clone()))),
        ignore::Error::WithDepth { err, .. } | ignore::Error::WithLineNumber { err, .. } => unread_path(err),
        ignore::Error::Partial(errs) => errs.iter().find_map(unread_path),
        _ => None,
    }
}

fn retry_name_only(error: Option<&str>) -> bool {
    error.is_none() || error == Some(CLOUD_ONLY)
}

impl Indexer {
    pub fn new(db_path: PathBuf, worker_exe: PathBuf) -> Self {
        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
        Self {
            db_path,
            worker_exe,
            progress: Arc::default(),
            cancel: Arc::default(),
            paused: Arc::default(),
            workers: (cores / 2).clamp(1, 6),
            timeout: Duration::from_secs(90),
        }
    }

    fn set(&self, f: impl FnOnce(&mut Progress)) {
        if let Ok(mut p) = self.progress.lock() {
            f(&mut p);
        }
    }

    fn wait_while_paused(&self) -> bool {
        wait_unpaused(&self.paused, &self.cancel)
    }

    pub fn progress(&self) -> Progress {
        self.progress.lock().map(|p| p.clone()).unwrap_or_default()
    }

    pub fn run(&self) -> Result<()> {
        self.cancel.store(false, Ordering::SeqCst);
        self.set(|p| *p = Progress { phase: "scanning".into(), ..Default::default() });
        let mut conn = db::open(&self.db_path)?;
        let roots = db::roots(&conn)?;
        let skip = db::excluded(&conn)?;
        crate::builtin::migrate(&conn)?;
        let builtin = crate::builtin::Excluder::load(&conn);

        let scan = self.scan(&roots, &skip, &builtin);
        if self.cancel.load(Ordering::SeqCst) {
            self.set(|p| p.phase = "idle".into());
            return Ok(());
        }
        db::set_meta(&conn, db::META_OFFLINE, &scan.offline.join("\n"))?;

        // Once per reader upgrade: PDFs read with no text, or not read at
        // all, may be scans that can now be read page by page.
        if db::get_meta(&conn, "reader").as_deref() != Some(READER) {
            conn.execute(
                "UPDATE docs SET status = ?1 WHERE ext = 'pdf' AND (status = ?2 OR (status = ?3 AND \
                 ((SELECT COALESCE(SUM(length(text)), 0) FROM chunks WHERE doc_id = docs.id) < 200 \
                 OR EXISTS (SELECT 1 FROM chunks WHERE doc_id = docs.id AND instr(text, char(65533)) > 0))))",
                params![STATUS_PENDING, STATUS_FAILED, STATUS_OK],
            )?;
            let list = REREAD.iter().map(|e| format!("'{e}'")).collect::<Vec<_>>().join(", ");
            conn.execute(&format!("UPDATE docs SET status = ?1 WHERE ext IN ({list})"), params![STATUS_PENDING])?;
            db::set_meta(&conn, "reader", READER)?;
        }

        let known = known_docs(&conn, None)?;
        let (jobs, removed) = reconcile(&mut conn, known, &scan)?;
        self.set(|p| p.removed = removed);
        self.extract_jobs(&mut conn, &roots, jobs)?;
        db::set_meta(&conn, "last_run", &now().to_string())?;
        Ok(())
    }

    fn extract_jobs(&self, conn: &mut Connection, roots: &[String], mut jobs: Jobs) -> Result<()> {
        jobs.sort_by_key(|(.., size)| *size);
        let total = jobs.len() as u64;
        let remote: Vec<&String> = roots.iter().filter(|r| is_network(r)).collect();
        let (far, near): (Vec<_>, Vec<_>) = jobs.into_iter().partition(|(_, p, _)| remote.iter().any(|r| p.starts_with(r.as_str())));
        self.set(|p| {
            p.phase = "indexing".into();
            p.to_index = total;
        });
        let strip = |v: Vec<(i64, PathBuf, i64)>| v.into_iter().map(|(id, p, _)| (id, p)).collect::<Vec<_>>();
        let gentle = self.workers.min(NETWORK_WORKERS);
        self.extract_all(conn, vec![(strip(near), self.workers), (strip(far), gentle)])?;
        self.set(|p| {
            p.phase = "idle".into();
            p.current.clear();
        });
        Ok(())
    }

    /// Brings the index up to date with changes seen by the live watch:
    /// only the paths named are looked at (folders whole when marked so),
    /// and renames carry a file's text, tags, rating and note to its new path.
    pub fn apply(&self, ch: &crate::watch::Changes) -> Result<usize> {
        self.cancel.store(false, Ordering::SeqCst);
        let mut conn = db::open(&self.db_path)?;
        let roots = db::roots(&conn)?;
        let builtin = crate::builtin::Excluder::load(&conn);
        let mut rules = crate::watch::Rules::new(&roots, &db::excluded(&conn)?, self.db_path.parent()).with_builtin(builtin.clone());
        let mut touched: HashMap<PathBuf, bool> = HashMap::new();
        for (p, deep) in &ch.paths {
            if rules.allows(p) {
                let e = touched.entry(p.clone()).or_default();
                *e |= *deep;
            }
        }
        let tx = conn.transaction()?;
        let mut moved = 0;
        for (from, to) in crate::watch::chain_moves(&ch.moves) {
            if exists(&from) || !exists(&to) || !rules.allows(&to) {
                touched.entry(from).or_default();
                touched.entry(to).or_insert(true);
                continue;
            }
            let (Some(f), Some(t)) = (from.to_str(), to.to_str()) else { continue };
            if move_doc(&tx, f, t)? || move_folder(&tx, f, t)? > 0 {
                moved += 1;
            }
            touched.entry(from).or_default();
            touched.insert(to, true);
        }
        moved += match_moves(&tx, &touched)?;
        tx.commit()?;

        let inside: Vec<PathBuf> = roots.iter().filter_map(|r| dunce::canonicalize(r).ok()).collect();
        let skip = db::excluded(&conn)?;
        let mut scan = Scan::default();
        let (mut files, mut dirs) = (Vec::new(), Vec::new());
        for (p, deep) in &touched {
            let Some(ps) = p.to_str() else { continue };
            match std::fs::symlink_metadata(p) {
                Ok(m) if m.is_dir() => {
                    if *deep {
                        self.walk(p, &skip, &builtin, &inside, &mut scan);
                        dirs.push(ps.to_owned());
                    }
                }
                Ok(m) => {
                    files.push(ps.to_owned());
                    match seen_entry(p, m, &inside) {
                        Ok(Some(s)) => {
                            scan.seen.insert(ps.to_owned(), s);
                        }
                        Ok(None) => {}
                        Err(()) => scan.unread.push(p.clone()),
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    files.push(ps.to_owned());
                    dirs.push(ps.to_owned());
                }
                Err(_) => scan.unread.push(p.clone()),
            }
        }
        if files.is_empty() && dirs.is_empty() {
            return Ok(moved);
        }
        let known = known_docs(&conn, Some((&files, &dirs)))?;
        let (jobs, removed) = reconcile(&mut conn, known, &scan)?;
        let n = jobs.len() + removed as usize + moved;
        if !jobs.is_empty() {
            self.set(|p| {
                p.indexed = 0;
                p.failed = 0;
            });
            self.extract_jobs(&mut conn, &roots, jobs)?;
        }
        Ok(n)
    }

    fn scan(&self, roots: &[String], skip: &[String], builtin: &crate::builtin::Excluder) -> Scan {
        let mut out = Scan::default();
        // A linked file is indexed when what it points to is inside one of
        // the folders, never when it leads elsewhere on the disk.
        let inside: Vec<PathBuf> = roots.iter().filter_map(|r| dunce::canonicalize(r).ok()).collect();
        for root in roots {
            // Unplugged drive, network share or VPN down: its files are
            // unknown now, not deleted. Keep them and say so.
            if std::fs::metadata(root).is_err() {
                out.offline.push(root.clone());
                continue;
            }
            if !self.walk(Path::new(root), skip, builtin, &inside, &mut out) {
                return out;
            }
        }
        let (n, bad) = (out.seen.len() as u64, out.bad_names);
        self.set(|p| {
            p.files_seen = n;
            p.bad_names = bad;
        });
        out
    }

    fn walk(&self, start: &Path, skip: &[String], builtin: &crate::builtin::Excluder, inside: &[PathBuf], out: &mut Scan) -> bool {
        let skip: Vec<PathBuf> = skip.iter().map(|p| PathBuf::from(fold_path(p))).collect();
        let builtin = builtin.clone();
        let trace = crate::env_os("TRACE").is_some();
        let walker = ignore::WalkBuilder::new(start)
            .hidden(true)
            // In code projects, what .gitignore lists is built or
            // downloaded (release/, dist/, caches), not written by people.
            .git_ignore(true)
            .git_global(false)
            .git_exclude(false)
            .ignore(true)
            .follow_links(false)
            .filter_entry(move |e| {
                if !e.file_type().is_some_and(|t| t.is_dir()) {
                    return true;
                }
                let n = e.file_name().to_string_lossy();
                if SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(&n)) || builtin.excludes(e.path()) {
                    return false;
                }
                skip.is_empty() || !skip.iter().any(|x| PathBuf::from(fold_path(&e.path().to_string_lossy())) == *x)
            })
            .build();
        for entry in walker {
            if self.cancel.load(Ordering::Relaxed) || !self.wait_while_paused() {
                return false;
            }
            let entry = match entry {
                Ok(e) => e,
                Err(e) => {
                    if let Some(p) = unread_path(&e) {
                        // No path: no telling what was missed, keep the whole folder.
                        out.unread.push(p.unwrap_or_else(|| start.to_path_buf()));
                    }
                    continue;
                }
            };
            if entry.file_type().is_some_and(|t| t.is_dir()) {
                continue;
            }
            // A name that is not valid Unicode cannot be stored as is, and
            // a lossy copy would name a file that does not exist.
            let Some(path) = entry.path().to_str() else {
                out.bad_names += 1;
                if trace {
                    eprintln!("skipped, name not Unicode: {}", entry.path().to_string_lossy());
                }
                continue;
            };
            let meta = match entry.path_is_symlink() {
                true => std::fs::symlink_metadata(entry.path()),
                false => entry.metadata().map_err(|e| std::io::Error::other(e.to_string())),
            };
            let seen = match meta {
                Ok(m) => seen_entry(entry.path(), m, inside),
                Err(_) => Err(()),
            };
            let s = match seen {
                Ok(Some(s)) => s,
                Ok(None) => continue,
                Err(()) => {
                    out.unread.push(entry.path().to_path_buf());
                    continue;
                }
            };
            out.seen.insert(path.to_owned(), s);
            if out.seen.len().is_multiple_of(500) {
                let n = out.seen.len() as u64;
                self.set(|p| p.files_seen = n);
            }
        }
        true
    }

    fn extract_all(&self, conn: &mut Connection, queues: Vec<(Vec<(i64, PathBuf)>, usize)>) -> Result<()> {
        let (res_tx, res_rx) = crossbeam_channel::bounded::<(i64, Result<Ready, String>)>(BATCH * 2);
        let mut handles = Vec::new();
        for (jobs, workers) in queues {
            if jobs.is_empty() {
                continue;
            }
            let (job_tx, job_rx) = crossbeam_channel::unbounded::<(i64, PathBuf)>();
            let n = workers.clamp(1, jobs.len());
            for j in jobs {
                job_tx.send(j)?;
            }
            drop(job_tx);
            for _ in 0..n {
                handles.push(self.spawn_reader(job_rx.clone(), res_tx.clone()));
            }
        }
        drop(res_tx);
        self.collect(conn, res_rx)?;
        for h in handles {
            let _ = h.join();
        }
        Ok(())
    }

    fn spawn_reader(
        &self,
        rx: crossbeam_channel::Receiver<(i64, PathBuf)>,
        tx: crossbeam_channel::Sender<(i64, Result<Ready, String>)>,
    ) -> std::thread::JoinHandle<()> {
        let exe = self.worker_exe.clone();
        let cancel = self.cancel.clone();
        let paused = self.paused.clone();
        let progress = self.progress.clone();
        let timeout = self.timeout;
        std::thread::spawn(move || {
            let mut w = Worker::new(exe);
            for (id, path) in rx {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                if paused.load(Ordering::Relaxed) {
                    w.stop();
                    if !wait_unpaused(&paused, &cancel) {
                        break;
                    }
                }
                if let Ok(mut p) = progress.lock() {
                    p.current = path.to_string_lossy().into_owned();
                }
                let t = std::time::Instant::now();
                // Cancelled: the worker was killed mid-file. The file stays
                // pending and is read on the next pass.
                let r = match w.extract(&path, timeout, &cancel) {
                    Err(None) => break,
                    Err(Some(e)) => Err(e),
                    Ok(o) => Ok(o),
                };
                if crate::env_os("TRACE").is_some() {
                    let ext = path.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
                    let chars = match &r {
                        Ok(Outcome::Text(s)) => s.iter().map(|x| x.text.len()).sum::<usize>(),
                        _ => 0,
                    };
                    eprintln!("TRACE {} {:.3} {}", ext, t.elapsed().as_secs_f64(), chars);
                }
                let r = r.map(|o| match o {
                    Outcome::Text(segs) => Ready::Text(
                        chunk(&segs).into_iter().map(|(loc, text, ocr)| Piece { fts: fts_prepare(&text), loc, text, ocr }).collect(),
                    ),
                    Outcome::NameOnly(why) => Ready::NameOnly(why),
                });
                if tx.send((id, r)).is_err() {
                    break;
                }
            }
        })
    }

    fn collect(&self, conn: &mut Connection, res_rx: crossbeam_channel::Receiver<(i64, Result<Ready, String>)>) -> Result<()> {
        // Each commit makes FTS5 write out and merge a new segment, which
        // costs more than the inserts: commit about once a second, or sooner
        // when the text held in memory grows large.
        let mut batch = Vec::with_capacity(BATCH);
        let (mut bytes, mut since) = (0usize, std::time::Instant::now());
        loop {
            match res_rx.recv_timeout(Duration::from_millis(500)) {
                Ok(r) => {
                    if let (_, Ok(Ready::Text(pieces))) = &r {
                        bytes += pieces.iter().map(|p| p.text.len() + p.fts.len()).sum::<usize>();
                    }
                    batch.push(r);
                    if batch.len() >= BATCH_MAX || bytes >= BATCH_BYTES || (batch.len() >= BATCH && since.elapsed() >= COMMIT_EVERY) {
                        self.write(conn, std::mem::take(&mut batch))?;
                        (bytes, since) = (0, std::time::Instant::now());
                    }
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                    if !batch.is_empty() {
                        self.write(conn, std::mem::take(&mut batch))?;
                    }
                }
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
            }
        }
        if !batch.is_empty() {
            self.write(conn, batch)?;
        }
        Ok(())
    }

    fn write(&self, conn: &mut Connection, batch: Vec<(i64, Result<Ready, String>)>) -> Result<()> {
        let tx = conn.transaction()?;
        let (mut ok, mut bad) = (0, 0);
        for (id, r) in batch {
            db::clear_chunks(&tx, id)?;
            match r {
                Ok(Ready::Text(pieces)) => {
                    let mut add_chunk = tx.prepare_cached("INSERT INTO chunks(doc_id, ord, loc, text, ocr) VALUES (?1, ?2, ?3, ?4, ?5)")?;
                    let mut add_fts = tx.prepare_cached("INSERT INTO fts(rowid, body) VALUES (?1, ?2)")?;
                    for (ord, p) in pieces.iter().enumerate() {
                        let cid = add_chunk.insert(params![id, ord as i64, p.loc, p.text, p.ocr])?;
                        add_fts.execute(params![cid, p.fts])?;
                    }
                    tx.execute("UPDATE docs SET status=?2, error=NULL WHERE id=?1", params![id, STATUS_OK])?;
                    ok += 1;
                }
                Ok(Ready::NameOnly(why)) => {
                    tx.execute("UPDATE docs SET status=?2, error=?3 WHERE id=?1", params![id, STATUS_NAME_ONLY, why])?;
                    ok += 1;
                }
                Err(e) => {
                    tx.execute("UPDATE docs SET status=?2, error=?3 WHERE id=?1", params![id, STATUS_FAILED, e])?;
                    bad += 1;
                }
            }
        }
        tx.commit()?;
        self.set(|p| {
            p.indexed += ok;
            p.failed += bad;
        });
        Ok(())
    }
}

struct Known {
    id: i64,
    size: i64,
    mtime: i64,
    ctime: Option<i64>,
    status: i64,
    error: Option<String>,
}

fn known_docs(conn: &Connection, only: Option<(&[String], &[String])>) -> Result<HashMap<String, Known>> {
    const COLS: &str = "SELECT path, id, size, mtime, ctime, status, error FROM docs";
    let row = |r: &rusqlite::Row| -> rusqlite::Result<(String, Known)> {
        Ok((r.get(0)?, Known { id: r.get(1)?, size: r.get(2)?, mtime: r.get(3)?, ctime: r.get(4)?, status: r.get(5)?, error: r.get(6)? }))
    };
    let mut known = HashMap::new();
    match only {
        None => {
            let mut st = conn.prepare(COLS)?;
            for r in st.query_map([], row)? {
                let (p, k) = r?;
                known.insert(p, k);
            }
        }
        Some((files, dirs)) => {
            let mut one = conn.prepare_cached(&format!("{COLS} WHERE path = ?1"))?;
            for f in files {
                if let Ok((p, k)) = one.query_row(params![f], row) {
                    known.insert(p, k);
                }
            }
            let mut under = conn.prepare_cached(&format!("{COLS} WHERE path > ?1 AND path < ?2"))?;
            for d in dirs {
                let (lo, hi) = prefix_range(d);
                for r in under.query_map(params![lo, hi], row)? {
                    let (p, k) = r?;
                    known.insert(p, k);
                }
            }
        }
    }
    Ok(known)
}

fn prefix_range(dir: &str) -> (String, String) {
    let sep = std::path::MAIN_SEPARATOR;
    let next = char::from_u32(sep as u32 + 1).unwrap_or(sep);
    (format!("{dir}{sep}"), format!("{dir}{next}"))
}

/// Compares what a scan found with what the index holds: drops what
/// disappeared, adds what is new, and returns the files to read and how
/// many were dropped.
/// Files to read: (doc id, path, size).
type Jobs = Vec<(i64, PathBuf, i64)>;

fn reconcile(conn: &mut Connection, known: HashMap<String, Known>, scan: &Scan) -> Result<(Jobs, u64)> {
    let tx = conn.transaction()?;
    let mut removed = 0;
    for (path, k) in &known {
        if scan.gone(path) {
            db::delete_doc(&tx, k.id)?;
            removed += 1;
        }
    }
    let mut jobs: Jobs = Vec::new();
    for (path, s) in &scan.seen {
        let typed = kind_for_file(&s.name).is_some();
        let readable = typed && !s.cloud;
        let reason = (typed && s.cloud).then_some(CLOUD_ONLY);
        match known.get(path) {
            Some(k)
                if k.size == s.size
                    && k.mtime == s.mtime
                    && k.status != STATUS_PENDING
                    && !(readable && k.status == STATUS_NAME_ONLY && retry_name_only(k.error.as_deref())) =>
            {
                if k.ctime.is_none() && s.ctime.is_some() {
                    tx.execute("UPDATE docs SET ctime=?2 WHERE id=?1", params![k.id, s.ctime])?;
                }
            }
            Some(k) if readable => {
                tx.execute(
                    "UPDATE docs SET size=?2, mtime=?3, ctime=?4, status=?5, error=NULL WHERE id=?1",
                    params![k.id, s.size, s.mtime, s.ctime, STATUS_PENDING],
                )?;
                jobs.push((k.id, PathBuf::from(path), s.size));
            }
            Some(k) => {
                // Changed but not readable now: the old text is stale.
                db::clear_chunks(&tx, k.id)?;
                tx.execute(
                    "UPDATE docs SET size=?2, mtime=?3, ctime=?4, status=?5, error=?6 WHERE id=?1",
                    params![k.id, s.size, s.mtime, s.ctime, STATUS_NAME_ONLY, reason],
                )?;
            }
            None => {
                tx.execute(
                    "INSERT INTO docs(path, name, ext, size, mtime, ctime, status, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![path, s.name, s.ext, s.size, s.mtime, s.ctime, if readable { STATUS_PENDING } else { STATUS_NAME_ONLY }, reason],
                )?;
                let id = tx.last_insert_rowid();
                tx.execute("INSERT INTO fts_name(rowid, name) VALUES (?1, ?2)", params![id, name_text(&s.name)])?;
                if readable {
                    jobs.push((id, PathBuf::from(path), s.size));
                }
            }
        }
    }
    tx.commit()?;
    Ok((jobs, removed))
}

fn name_text(name: &str) -> String {
    let stem = Path::new(name).file_stem().and_then(|x| x.to_str()).unwrap_or(name);
    format!("{} {}", fts_prepare(name), fts_prepare(&split_name(stem)))
}

fn seen_entry(path: &Path, meta: std::fs::Metadata, inside: &[PathBuf]) -> std::result::Result<Option<Seen>, ()> {
    let meta = if meta.file_type().is_symlink() {
        let target = dunce::canonicalize(path).ok();
        if !target.is_some_and(|t| inside.iter().any(|r| t.starts_with(r))) {
            return Ok(None);
        }
        match std::fs::metadata(path) {
            Ok(m) if m.is_file() => m,
            _ => return Ok(None),
        }
    } else if meta.is_file() {
        meta
    } else {
        return Ok(None);
    };
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return Ok(None) };
    if name.starts_with("~$") {
        return Ok(None); // Office lock files
    }
    let secs = |t: std::io::Result<std::time::SystemTime>| t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
    let ext = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    Ok(Some(Seen {
        size: meta.len() as i64,
        mtime: secs(meta.modified()).unwrap_or(0),
        ctime: secs(meta.created()).filter(|c| *c > 0),
        name: name.to_owned(),
        cloud: is_cloud_only(&meta),
        ext,
    }))
}

fn exists(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok()
}

fn move_doc(conn: &Connection, from: &str, to: &str) -> Result<bool> {
    let Ok((id, old_ext)) = conn.query_row("SELECT id, ext FROM docs WHERE path = ?1", params![from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
    else {
        return Ok(false);
    };
    if let Ok(other) = conn.query_row("SELECT id FROM docs WHERE path = ?1", params![to], |r| r.get::<_, i64>(0)) {
        db::delete_doc(conn, other)?;
    }
    let p = Path::new(to);
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or(to);
    let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    conn.execute("UPDATE docs SET path = ?2, name = ?3, ext = ?4 WHERE id = ?1", params![id, to, name, ext])?;
    conn.execute("DELETE FROM fts_name WHERE rowid = ?1", params![id])?;
    conn.execute("INSERT INTO fts_name(rowid, name) VALUES (?1, ?2)", params![id, name_text(name)])?;
    if ext != old_ext {
        conn.execute("UPDATE docs SET status = ?2 WHERE id = ?1", params![id, STATUS_PENDING])?;
    }
    crate::library::move_path(conn, from, to, false)?;
    Ok(true)
}

fn move_folder(conn: &Connection, from: &str, to: &str) -> Result<usize> {
    let (lo, hi) = prefix_range(from);
    let rows: Vec<(i64, String)> = conn
        .prepare("SELECT id, path FROM docs WHERE path > ?1 AND path < ?2")?
        .query_map(params![lo, hi], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, path) in &rows {
        let new = format!("{to}{}", &path[from.len()..]);
        if let Ok(other) = conn.query_row("SELECT id FROM docs WHERE path = ?1", params![new], |r| r.get::<_, i64>(0)) {
            db::delete_doc(conn, other)?;
        }
        conn.execute("UPDATE docs SET path = ?2 WHERE id = ?1", params![id, new])?;
    }
    if !rows.is_empty() {
        crate::library::move_path(conn, from, to, true)?;
    }
    Ok(rows.len())
}

/// Renames the watch reported without saying where from (FSEvents reports
/// both ends of a rename alone): a vanished file and a new one with the same
/// size, time and type are one file moved; a vanished folder and a new one
/// holding the same files are one folder moved. Returns how many moved.
fn match_moves(conn: &Connection, touched: &HashMap<PathBuf, bool>) -> Result<usize> {
    let (mut gone_files, mut gone_dirs, mut new_files, mut new_dirs) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut one = conn.prepare_cached("SELECT size, mtime, ext FROM docs WHERE path = ?1")?;
    let mut first_under = conn.prepare_cached("SELECT path, size FROM docs WHERE path > ?1 AND path < ?2 LIMIT 1")?;
    for p in touched.keys() {
        let Some(ps) = p.to_str() else { continue };
        let doc: Option<(i64, i64, String)> = one.query_row(params![ps], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).ok();
        match std::fs::symlink_metadata(p) {
            Err(_) => match doc {
                Some(d) => gone_files.push((ps.to_owned(), d)),
                None => {
                    let (lo, hi) = prefix_range(ps);
                    if let Ok(first) = first_under.query_row(params![lo, hi], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))) {
                        gone_dirs.push((ps.to_owned(), first));
                    }
                }
            },
            Ok(m) if m.is_dir() => {
                let (lo, hi) = prefix_range(ps);
                if first_under.query_row(params![lo, hi], |_| Ok(())).is_err() {
                    new_dirs.push(ps.to_owned());
                }
            }
            Ok(m) if doc.is_none() => {
                let secs = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs() as i64);
                let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
                new_files.push((ps.to_owned(), (m.len() as i64, secs, ext)));
            }
            Ok(_) => {}
        }
    }
    drop((one, first_under));
    let mut moved = 0;
    for (from, d) in &gone_files {
        let same: Vec<String> = new_files.iter().filter(|(_, n)| n == d).map(|(p, _)| p.clone()).collect();
        if let [to] = &same[..] {
            if move_doc(conn, from, to)? {
                moved += 1;
                new_files.retain(|(p, _)| p != to);
            }
        }
    }
    for (from, (first, size)) in &gone_dirs {
        let rest = &first[from.len()..];
        let same: Vec<&String> = new_dirs
            .iter()
            .filter(|to| std::fs::metadata(format!("{to}{rest}")).is_ok_and(|m| m.len() as i64 == *size))
            .collect();
        if let [to] = same[..] {
            let to = to.clone();
            moved += usize::from(move_folder(conn, from, &to)? > 0);
            new_dirs.retain(|p| *p != to);
        }
    }
    Ok(moved)
}

enum Ready {
    Text(Vec<Piece>),
    NameOnly(String),
}

struct Piece {
    loc: Option<u32>,
    text: String,
    ocr: bool,
    fts: String,
}

/// Splits segments into chunks of about CHUNK_CHARS, cutting at line or word
/// ends where possible, never inside a character. Each chunk keeps its
/// page and whether its text came from OCR.
pub fn chunk(segs: &[Segment]) -> Vec<(Option<u32>, String, bool)> {
    let mut out = Vec::new();
    for s in segs {
        let chars: Vec<char> = s.text.chars().collect();
        let mut start = 0;
        while start < chars.len() {
            let mut end = (start + CHUNK_CHARS).min(chars.len());
            if end < chars.len() {
                let window = &chars[start + CHUNK_CHARS / 2..end];
                if let Some(p) = window.iter().rposition(|c| *c == '\n').or_else(|| window.iter().rposition(|c| c.is_whitespace() || matches!(c, '。' | '．' | '！' | '？' | '、' | '，'))) {
                    end = start + CHUNK_CHARS / 2 + p + 1;
                }
            }
            let piece: String = chars[start..end].iter().collect();
            if !piece.trim().is_empty() {
                out.push((s.loc, piece.trim().to_owned(), s.ocr));
            }
            start = end;
        }
    }
    out
}

/// "projectPlan_v2-final" -> "project Plan v2 final", so parts of file names
/// written in camelCase or with separators are searchable on their own.
pub fn split_name(stem: &str) -> String {
    let mut out = String::with_capacity(stem.len() + 8);
    let mut prev: Option<char> = None;
    for c in stem.chars() {
        if matches!(c, '_' | '-' | '.' | '+' | '(' | ')' | '[' | ']') {
            out.push(' ');
        } else {
            if let Some(p) = prev {
                if p.is_lowercase() && c.is_uppercase() {
                    out.push(' ');
                }
            }
            out.push(c);
        }
        prev = Some(c);
    }
    out
}

/// Most files read at once from a network share or an external drive.
const NETWORK_WORKERS: usize = 2;

fn wait_unpaused(paused: &AtomicBool, cancel: &AtomicBool) -> bool {
    while paused.load(Ordering::Relaxed) {
        if cancel.load(Ordering::Relaxed) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    !cancel.load(Ordering::Relaxed)
}

/// A folder on a network share or an external drive: read gently.
/// Windows: UNC paths (\\server\share) and mapped network drives. macOS:
/// anything under /Volumes. Linux: the usual mount points for shares and
/// removable drives.
pub fn is_network(root: &str) -> bool {
    #[cfg(windows)]
    {
        if root.starts_with(r"\\") || root.starts_with("//") {
            return true;
        }
        let b = root.as_bytes();
        if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
            use windows::core::PCWSTR;
            const DRIVE_REMOTE: u32 = 4;
            let drive: Vec<u16> = format!("{}:\\", b[0] as char).encode_utf16().chain(Some(0)).collect();
            // SAFETY: a NUL-terminated string that outlives the call.
            return unsafe { windows::Win32::Storage::FileSystem::GetDriveTypeW(PCWSTR(drive.as_ptr())) } == DRIVE_REMOTE;
        }
        false
    }
    #[cfg(target_os = "macos")]
    {
        root.starts_with("/Volumes/")
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        ["/mnt/", "/media/", "/run/media/", "/net/", "/smb/"].iter().any(|p| root.starts_with(p)) || root.contains("/gvfs/")
    }
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_respect_size() {
        let text = "mot ".repeat(1000);
        let c = chunk(&[Segment { ocr: true, loc: Some(3), text }]);
        assert!(c.len() >= 3);
        assert!(c.iter().all(|(l, t, ocr)| *l == Some(3) && t.chars().count() <= CHUNK_CHARS && *ocr));
    }

    fn indexer(dir: &Path) -> (Indexer, PathBuf) {
        let db_path = dir.join("index.db");
        (Indexer::new(db_path.clone(), PathBuf::from("no-worker-needed")), db_path)
    }

    fn paths(db: &Path) -> Vec<String> {
        let conn = db::open(db).unwrap();
        let mut st = conn.prepare("SELECT path FROM docs ORDER BY path").unwrap();
        st.query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap()
    }

    fn doc_id(db: &Path, path: &Path) -> Option<i64> {
        let conn = db::open(db).unwrap();
        conn.query_row("SELECT id FROM docs WHERE path = ?1", [path.to_str().unwrap()], |r| r.get(0)).ok()
    }

    fn tags_of(db: &Path, path: &Path) -> usize {
        crate::library::info(&db::open(db).unwrap(), path.to_str().unwrap()).unwrap().tags.len()
    }

    fn changed(paths: &[(&Path, bool)], moves: &[(&Path, &Path)]) -> crate::watch::Changes {
        crate::watch::Changes {
            paths: paths.iter().map(|(p, d)| (p.to_path_buf(), *d)).collect(),
            moves: moves.iter().map(|(a, b)| (a.to_path_buf(), b.to_path_buf())).collect(),
            full: false,
        }
    }

    fn watched_root() -> (tempfile::TempDir, Indexer, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("root");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("a.bin"), b"aaaa").unwrap();
        std::fs::write(root.join("sub").join("x.bin"), b"xx").unwrap();
        let (ix, db_path) = indexer(&tmp.path().join("data"));
        let conn = db::open(&db_path).unwrap();
        db::add_root(&conn, root.to_str().unwrap()).unwrap();
        ix.run().unwrap();
        for f in [root.join("a.bin"), root.join("sub").join("x.bin")] {
            crate::library::add_tag(&conn, f.to_str().unwrap(), "topic", "kept", 1).unwrap();
        }
        (tmp, ix, db_path, root)
    }

    #[test]
    fn changes_add_update_and_drop_files() {
        let (_tmp, ix, db, root) = watched_root();
        let b = root.join("b.bin");
        std::fs::write(&b, b"b").unwrap();
        ix.apply(&changed(&[(&b, false)], &[])).unwrap();
        assert!(doc_id(&db, &b).is_some());
        std::fs::remove_file(root.join("a.bin")).unwrap();
        ix.apply(&changed(&[(&root.join("a.bin"), false)], &[])).unwrap();
        assert!(doc_id(&db, &root.join("a.bin")).is_none());
        assert_eq!(tags_of(&db, &root.join("a.bin")), 0);
        std::fs::remove_dir_all(root.join("sub")).unwrap();
        ix.apply(&changed(&[(&root.join("sub"), false)], &[])).unwrap();
        assert_eq!(paths(&db), [b.to_str().unwrap()]);
        std::fs::create_dir_all(root.join("new").join("deep")).unwrap();
        std::fs::write(root.join("new").join("deep").join("n.bin"), b"n").unwrap();
        std::fs::create_dir_all(root.join("node_modules")).unwrap();
        std::fs::write(root.join("node_modules").join("m.bin"), b"m").unwrap();
        ix.apply(&changed(&[(&root.join("new"), true), (&root.join("node_modules").join("m.bin"), false)], &[])).unwrap();
        assert!(doc_id(&db, &root.join("new").join("deep").join("n.bin")).is_some());
        assert!(doc_id(&db, &root.join("node_modules").join("m.bin")).is_none());
    }

    #[test]
    fn renames_keep_the_file_and_its_tags() {
        let (_tmp, ix, db, root) = watched_root();
        let (a, c) = (root.join("a.bin"), root.join("c.bin"));
        let id = doc_id(&db, &a).unwrap();
        std::fs::rename(&a, &c).unwrap();
        ix.apply(&changed(&[(&a, false), (&c, true)], &[(&a, &c)])).unwrap();
        assert_eq!((doc_id(&db, &a), doc_id(&db, &c)), (None, Some(id)));
        assert_eq!(tags_of(&db, &c), 1);
        let d = root.join("d.bin");
        std::fs::rename(&c, &d).unwrap();
        ix.apply(&changed(&[(&c, true), (&d, true)], &[])).unwrap();
        assert_eq!(doc_id(&db, &d), Some(id));
        assert_eq!(tags_of(&db, &d), 1);
        let (sub, moved, again) = (root.join("sub"), root.join("moved"), root.join("again"));
        let x = doc_id(&db, &sub.join("x.bin")).unwrap();
        std::fs::rename(&sub, &moved).unwrap();
        ix.apply(&changed(&[(&sub, false), (&moved, true)], &[(&sub, &moved)])).unwrap();
        assert_eq!(doc_id(&db, &moved.join("x.bin")), Some(x));
        std::fs::rename(&moved, &again).unwrap();
        ix.apply(&changed(&[(&moved, true), (&again, true)], &[])).unwrap();
        assert_eq!(doc_id(&db, &again.join("x.bin")), Some(x));
        assert_eq!(tags_of(&db, &again.join("x.bin")), 1);
        assert_eq!(paths(&db).len(), 2);
    }

    #[test]
    fn a_save_through_a_temporary_file_is_no_move() {
        let (_tmp, ix, db, root) = watched_root();
        let (a, aside, tmp) = (root.join("a.bin"), root.join("~WRL1.tmp"), root.join("~WRD0.tmp"));
        let id = doc_id(&db, &a).unwrap();
        std::fs::write(&tmp, b"new text").unwrap();
        std::fs::rename(&a, &aside).unwrap();
        std::fs::rename(&tmp, &a).unwrap();
        std::fs::remove_file(&aside).unwrap();
        ix.apply(&changed(&[(&a, true), (&aside, false), (&tmp, false)], &[(&a, &aside), (&tmp, &a)])).unwrap();
        assert_eq!(doc_id(&db, &a), Some(id));
        assert_eq!(tags_of(&db, &a), 1);
        assert_eq!(paths(&db).len(), 2);
    }

    #[test]
    fn live_watch_end_to_end() {
        let (_tmp, ix, db, root) = watched_root();
        let (tx, rx) = crossbeam_channel::unbounded();
        let w = crate::watch::Watch::start(move |c| {
            let _ = tx.send(c);
        });
        w.sync(&[root.to_str().unwrap().to_owned()]);
        assert!(w.state().live, "{:?}", w.state());
        let until = |want: &dyn Fn() -> bool| {
            let end = std::time::Instant::now() + Duration::from_secs(15);
            while std::time::Instant::now() < end {
                if let Ok(c) = rx.recv_timeout(Duration::from_millis(200)) {
                    ix.apply(&c).unwrap();
                }
                if want() {
                    return true;
                }
            }
            false
        };
        let n = root.join("live.bin");
        std::fs::write(&n, b"live").unwrap();
        assert!(until(&|| doc_id(&db, &n).is_some()), "created file not seen");
        crate::library::add_tag(&db::open(&db).unwrap(), n.to_str().unwrap(), "topic", "t", 1).unwrap();
        let m = root.join("sub").join("renamed.bin");
        std::fs::rename(&n, &m).unwrap();
        assert!(until(&|| doc_id(&db, &m).is_some() && doc_id(&db, &n).is_none()), "rename not seen");
        assert_eq!(tags_of(&db, &m), 1);
        std::fs::remove_file(&m).unwrap();
        assert!(until(&|| doc_id(&db, &m).is_none()), "delete not seen");
    }

    #[test]
    fn unreachable_root_keeps_its_files() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (tmp.path().join("a"), tmp.path().join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("one.bin"), b"x").unwrap();
        std::fs::write(b.join("two.bin"), b"y").unwrap();
        let (ix, db_path) = indexer(tmp.path());
        {
            let conn = db::open(&db_path).unwrap();
            db::add_root(&conn, a.to_str().unwrap()).unwrap();
            db::add_root(&conn, b.to_str().unwrap()).unwrap();
        }
        ix.run().unwrap();
        assert_eq!(paths(&db_path).len(), 2);

        let parked = tmp.path().join("parked");
        std::fs::rename(&b, &parked).unwrap();
        std::fs::remove_file(a.join("one.bin")).unwrap();
        ix.run().unwrap();
        let left = paths(&db_path);
        assert_eq!(left, [b.join("two.bin").to_str().unwrap()]);
        let conn = db::open(&db_path).unwrap();
        assert_eq!(crate::stats(&conn).unwrap().offline_roots, [b.to_str().unwrap()]);

        std::fs::rename(&parked, &b).unwrap();
        ix.run().unwrap();
        assert!(crate::stats(&conn).unwrap().offline_roots.is_empty());
        assert_eq!(paths(&db_path).len(), 1);
    }

    #[test]
    fn unread_folders_keep_their_files() {
        let scan = Scan { unread: vec![PathBuf::from("/data/locked")], offline: vec!["/net".into()], ..Default::default() };
        assert!(!scan.gone("/data/locked/a.txt"));
        assert!(!scan.gone("/net/share/b.txt"));
        assert!(scan.gone("/data/open/c.txt"));
        assert!(scan.gone("/data/locked2/d.txt"));
    }

    #[test]
    fn walk_errors_name_what_was_missed() {
        let io = || ignore::Error::Io(std::io::Error::other("denied"));
        let e = ignore::Error::WithPath { path: PathBuf::from("/x/y"), err: Box::new(io()) };
        assert_eq!(unread_path(&e), Some(Some(PathBuf::from("/x/y"))));
        let e = ignore::Error::WithDepth { depth: 2, err: Box::new(e) };
        assert_eq!(unread_path(&e), Some(Some(PathBuf::from("/x/y"))));
        assert_eq!(unread_path(&io()), Some(None));
        assert_eq!(unread_path(&ignore::Error::InvalidDefinition), None);
    }

    #[test]
    fn excluded_paths_fold_case_only_where_the_disk_does() {
        if cfg!(any(windows, target_os = "macos")) {
            assert_eq!(fold_path("C:/Users/Ana"), "c:/users/ana");
        } else {
            assert_eq!(fold_path("/home/Ana"), "/home/Ana");
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_followed_only_inside_the_folders() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, outside) = (tmp.path().join("root"), tmp.path().join("outside"));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("sub/real.bin"), b"x").unwrap();
        std::fs::write(outside.join("secret.bin"), b"y").unwrap();
        std::os::unix::fs::symlink(root.join("sub/real.bin"), root.join("in.bin")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.bin"), root.join("out.bin")).unwrap();
        let (ix, db_path) = indexer(tmp.path());
        db::add_root(&db::open(&db_path).unwrap(), root.to_str().unwrap()).unwrap();
        ix.run().unwrap();
        let names: Vec<String> = paths(&db_path).iter().map(|p| Path::new(p).file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["in.bin", "real.bin"]);
    }

    #[test]
    fn splits_names() {
        assert_eq!(split_name("projectPlan_v2-final"), "project Plan v2 final");
    }
}

#[cfg(test)]
mod pause_tests {
    use super::*;

    #[test]
    fn pause_waits_until_cancelled_or_resumed() {
        let (paused, cancel) = (Arc::new(AtomicBool::new(true)), Arc::new(AtomicBool::new(false)));
        let (p, c) = (paused.clone(), cancel.clone());
        let t = std::thread::spawn(move || wait_unpaused(&p, &c));
        std::thread::sleep(Duration::from_millis(300));
        assert!(!t.is_finished(), "waits while paused");
        paused.store(false, Ordering::SeqCst);
        assert!(t.join().unwrap(), "goes on when resumed");
        paused.store(true, Ordering::SeqCst);
        cancel.store(true, Ordering::SeqCst);
        assert!(!wait_unpaused(&paused, &cancel), "a cancel ends the wait");
    }

    #[test]
    fn network_folders_are_recognised() {
        if cfg!(windows) {
            assert!(is_network(r"\\server\share\Docs"));
            assert!(!is_network(r"C:\Users\Ana"));
        } else if cfg!(target_os = "macos") {
            assert!(is_network("/Volumes/NAS/Docs"));
            assert!(!is_network("/Users/ana"));
        } else {
            assert!(is_network("/mnt/nas/docs"));
            assert!(is_network("/media/ana/USB"));
            assert!(!is_network("/home/ana"));
        }
    }
}
