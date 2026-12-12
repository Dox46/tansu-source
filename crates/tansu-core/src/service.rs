//! Long-running engine process. The desktop app starts `tansu serve` and talks
//! to it with one JSON object per line on stdin/stdout:
//!   -> {"id": 1, "method": "search", "params": {"query": "...", "limit": 80, "tz_offset_minutes": 60}}
//!   <- {"id": 1, "result": [...]}   or   {"id": 1, "error": "..."}
//! Events the app did not ask for are sent without an id.

use crate::{db, photos::Photos, search::Ranked, Indexer, Progress, Semantic, Stats};
use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

/// Full scans, as a safety net under live tracking: for what the system
/// does not report (network shares on Linux, changes made while asleep).
const RESCAN_EVERY: Duration = Duration::from_secs(30 * 60);
const RESCAN_UNWATCHED: Duration = Duration::from_secs(300);
/// Longest stretch of vector work (meaning, photos) before the background
/// loop looks again for changed files. A large backlog takes hours; new,
/// changed and deleted files must not wait for it.
const SLICE: Duration = Duration::from_secs(60);
const RETRY_LOAD: Duration = Duration::from_secs(600);
const OFFLINE_POLL: Duration = Duration::from_secs(30);
#[cfg(windows)]
const FULLSCREEN_POLL: Duration = Duration::from_secs(10);
const REBUILD: u8 = 1;
const REPAIR: u8 = 2;

#[derive(Clone, Copy)]
struct Pause {
    user: bool,
    battery: bool,
    fullscreen: bool,
    watch_fullscreen: bool,
}

impl Pause {
    fn any(&self) -> bool {
        self.user || self.battery || self.fullscreen
    }

    fn reason(&self) -> &'static str {
        if self.user {
            "user"
        } else if self.fullscreen {
            "fullscreen"
        } else if self.battery {
            "battery"
        } else {
            ""
        }
    }
}

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SemState {
    Waiting,
    Loading,
    Ready,
    Failed,
    Off,
}

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PhotoState {
    Off,
    Loading,
    Ready,
    Failed,
}

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum VoiceState {
    Absent,
    Downloading,
    Available,
    Loading,
    Ready,
    Failed,
}

pub struct Service {
    db_path: PathBuf,
    model_dir: PathBuf,
    indexer: Indexer,
    reader: Mutex<rusqlite::Connection>,
    ranker: Mutex<rusqlite::Connection>,
    semantic: RwLock<Option<Arc<Semantic>>>,
    sem_state: Mutex<(SemState, String)>,
    embedding: AtomicU64,
    photos: RwLock<Option<Arc<Photos>>>,
    photo_state: Mutex<(PhotoState, String)>,
    photo_load: Mutex<()>,
    wake: (Mutex<bool>, Condvar),
    changes: Mutex<crate::watch::Changes>,
    watch: OnceLock<Arc<crate::watch::Watch>>,
    #[cfg(feature = "voice")]
    voice_dir: PathBuf,
    #[cfg(feature = "voice")]
    voice: Mutex<Option<Arc<crate::voice::Voice>>>,
    voice_state: Mutex<(VoiceState, String)>,
    #[cfg(feature = "voice")]
    voice_dl: Arc<crate::voice::Download>,
    pause: Mutex<Pause>,
    repair: AtomicU8,
    repairing: AtomicBool,
    repaired_at: AtomicI64,
}

#[derive(Serialize)]
struct State {
    stats: Stats,
    progress: Progress,
    semantic: SemState,
    semantic_error: String,
    embedding: u64,
    photos: PhotoState,
    photos_error: String,
    photos_done: i64,
    photos_total: i64,
    voice: VoiceState,
    voice_error: String,
    voice_done: u64,
    voice_total: u64,
    paused: bool,
    pause_reason: &'static str,
    repairing: bool,
    repaired_at: i64,
    watch: crate::watch::WatchState,
}

impl Service {
    pub fn new(data_dir: PathBuf, worker_exe: PathBuf) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&data_dir)?;
        let db_path = data_dir.join("index.db");
        let (reader, repaired) = open_or_repair(&db_path)?;
        let ranker = db::open(&db_path)?;
        if repaired {
            db::set_meta(&reader, db::META_REPAIRED, &crate::index::now().to_string())?;
        }
        let repaired_at = db::get_meta(&reader, db::META_REPAIRED).and_then(|v| v.parse().ok()).unwrap_or(0);
        // Not only when an index run starts: a paused index (on battery, a game in
        // full screen) would otherwise keep showing files a new rule covers.
        // Off the start path: a first purge can remove a hundred thousand files.
        let purge_path = db_path.clone();
        std::thread::spawn(move || {
            if let Err(e) = db::open(&purge_path).and_then(|c| crate::builtin::migrate(&c)) {
                eprintln!("built-in exclusions purge: {e}");
            }
        });
        Ok(Arc::new(Self {
            indexer: Indexer::new(db_path.clone(), worker_exe),
            db_path,
            model_dir: data_dir.join("models"),
            reader: Mutex::new(reader),
            ranker: Mutex::new(ranker),
            semantic: RwLock::new(None),
            sem_state: Mutex::new((SemState::Waiting, String::new())),
            embedding: AtomicU64::new(0),
            photos: RwLock::new(None),
            photo_state: Mutex::new((PhotoState::Off, String::new())),
            photo_load: Mutex::new(()),
            wake: (Mutex::new(false), Condvar::new()),
            changes: Mutex::default(),
            watch: OnceLock::new(),
            voice_state: Mutex::new((voice_initial(&data_dir.join("voice")), String::new())),
            #[cfg(feature = "voice")]
            voice_dir: data_dir.join("voice"),
            #[cfg(feature = "voice")]
            voice: Mutex::new(None),
            #[cfg(feature = "voice")]
            voice_dl: Arc::new(crate::voice::Download::default()),
            pause: Mutex::new(Pause { user: false, battery: false, fullscreen: false, watch_fullscreen: true }),
            repair: AtomicU8::new(0),
            repairing: AtomicBool::new(false),
            repaired_at: AtomicI64::new(repaired_at),
        }))
    }

    fn pause_state(&self) -> Pause {
        self.pause.lock().map(|g| *g).unwrap_or(Pause { user: false, battery: false, fullscreen: false, watch_fullscreen: false })
    }

    fn set_pause(&self, f: impl FnOnce(&mut Pause)) {
        let Ok(mut g) = self.pause.lock() else { return };
        let was = g.any();
        f(&mut g);
        let now = g.any();
        drop(g);
        self.indexer.paused.store(now, Ordering::SeqCst);
        if was && !now {
            self.kick();
        }
    }

    fn request_repair(&self, how: u8) {
        self.repair.fetch_max(how, Ordering::SeqCst);
        self.indexer.cancel.store(true, Ordering::SeqCst);
        self.kick();
    }

    fn repair_now(&self, damaged: bool) {
        self.repairing.store(true, Ordering::SeqCst);
        if let Ok(mut p) = self.indexer.progress.lock() {
            *p = Progress { phase: "repairing".into(), ..Default::default() };
        }
        if let (Ok(mut r), Ok(mut k)) = (self.reader.lock(), self.ranker.lock()) {
            for c in [&mut *r, &mut *k] {
                if let Ok(m) = rusqlite::Connection::open_in_memory() {
                    *c = m;
                }
            }
            match db::rebuild(&self.db_path, damaged) {
                Ok(kept) => eprintln!("index rebuilt ({} folders kept)", kept.roots.len()),
                Err(e) => eprintln!("rebuild failed: {e:#}"),
            }
            for c in [&mut *r, &mut *k] {
                match db::open(&self.db_path) {
                    Ok(fresh) => *c = fresh,
                    Err(e) => eprintln!("cannot open the index: {e:#}"),
                }
            }
            let at = if damaged { crate::index::now() } else { self.repaired_at.load(Ordering::SeqCst) };
            if at > 0 {
                let _ = db::set_meta(&r, db::META_REPAIRED, &at.to_string());
                self.repaired_at.store(at, Ordering::SeqCst);
            }
        }
        if let Ok(mut p) = self.indexer.progress.lock() {
            p.phase = "idle".into();
        }
        self.repairing.store(false, Ordering::SeqCst);
    }

    fn watch_drives(self: Arc<Self>) {
        loop {
            std::thread::sleep(OFFLINE_POLL);
            let offline = match self.lock_reader() {
                Ok(c) => db::offline_roots(&c).unwrap_or_default(),
                Err(_) => continue,
            };
            // Asked with no lock held: a lost share can take a while to answer.
            if offline.iter().any(|r| std::fs::metadata(r).is_ok()) {
                self.kick();
            }
            self.sync_watch();
        }
    }

    fn start_watch(self: &Arc<Self>) {
        let me = Arc::downgrade(self);
        let w = crate::watch::Watch::start(move |c| {
            if let Some(s) = me.upgrade() {
                s.add_changes(c);
            }
        });
        let _ = self.watch.set(w);
        self.sync_watch();
        let me = Arc::downgrade(self);
        crate::watch::watch_sleep(move || {
            if let Some(s) = me.upgrade() {
                s.kick();
            }
        });
    }

    fn sync_watch(&self) {
        let Some(w) = self.watch.get() else { return };
        let roots = match self.lock_reader() {
            Ok(c) => db::roots(&c).unwrap_or_default(),
            Err(_) => return,
        };
        w.sync(&roots);
    }

    fn add_changes(&self, c: crate::watch::Changes) {
        if c.full {
            self.kick();
            return;
        }
        if let Ok(mut g) = self.changes.lock() {
            g.merge(c);
        }
        // Taken while notifying, so the background loop cannot miss it
        // between looking and waiting.
        if let Ok(_g) = self.wake.0.lock() {
            self.wake.1.notify_all();
        }
    }

    fn has_changes(&self) -> bool {
        self.changes.lock().is_ok_and(|g| !g.is_empty())
    }

    fn rescan_every(&self) -> Duration {
        match self.watch.get().map(|w| w.state()) {
            Some(s) if s.live => RESCAN_EVERY,
            _ => RESCAN_UNWATCHED,
        }
    }

    /// Pauses indexing while a full-screen app, game or presentation is in
    /// front. Windows only: other systems offer no simple way to ask.
    #[cfg(windows)]
    fn watch_fullscreen(self: Arc<Self>) {
        loop {
            let p = self.pause_state();
            let now = p.watch_fullscreen && fullscreen_app();
            if now != p.fullscreen {
                self.set_pause(|g| g.fullscreen = now);
            }
            std::thread::sleep(FULLSCREEN_POLL);
        }
    }

    fn kick(&self) {
        if let Ok(mut f) = self.wake.0.lock() {
            *f = true;
            self.wake.1.notify_all();
        }
    }

    fn kicked(&self) -> bool {
        self.wake.0.lock().map(|f| *f).unwrap_or(false)
    }

    fn lock_reader(&self) -> Result<std::sync::MutexGuard<'_, rusqlite::Connection>> {
        self.reader.lock().map_err(|_| anyhow!("reader lock poisoned"))
    }

    fn lock_ranker(&self) -> Result<std::sync::MutexGuard<'_, rusqlite::Connection>> {
        self.ranker.lock().map_err(|_| anyhow!("ranker lock poisoned"))
    }

    /// Rankings by meaning and by look for a query. Holds no lock on the
    /// shared reader: loading vectors uses the ranker connection, and the
    /// models and the cosine pass run with no connection held at all.
    fn rank(&self, text: &str) -> (Option<Ranked>, Option<crate::search::Looks>) {
        if text.trim().chars().count() < 2 {
            return (None, None);
        }
        let sem = self.semantic.read().ok().and_then(|g| g.clone());
        let pics = self.photos.read().ok().and_then(|g| g.clone());
        let ranked = sem.and_then(|m| {
            m.refresh(&*self.lock_ranker().ok()?).ok()?;
            m.rank(text, 200).ok()
        });
        let pics = pics.and_then(|m| {
            m.refresh(&*self.lock_ranker().ok()?).ok()?;
            m.rank(text, 60).ok()
        });
        (ranked, pics)
    }

    pub fn handle(&self, method: &str, p: &Value) -> Result<Value> {
        let r = self.answer(method, p);
        if let Err(e) = &r {
            if db::is_corrupt(e) {
                eprintln!("index damaged ({method}): {e:#}");
                self.request_repair(REPAIR);
            }
        }
        r
    }

    fn answer(&self, method: &str, p: &Value) -> Result<Value> {
        let s = |k: &str| p.get(k).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| anyhow!("missing {k}"));
        Ok(match method {
            "state" => {
                let conn = self.lock_reader()?;
                let (sem, err) = self.sem_state.lock().map_err(|_| anyhow!("lock"))?.clone();
                let (voice, voice_error) = self.voice_state.lock().map_err(|_| anyhow!("lock"))?.clone();
                let (photos, photos_error) = self.photo_state.lock().map_err(|_| anyhow!("lock"))?.clone();
                let (photos_done, photos_total) = photo_counts(&conn).unwrap_or((0, 0));
                serde_json::to_value(State {
                    stats: crate::stats(&conn)?,
                    progress: self.indexer.progress(),
                    semantic: sem,
                    semantic_error: err,
                    embedding: self.embedding.load(Ordering::Relaxed),
                    photos,
                    photos_error,
                    photos_done,
                    photos_total,
                    voice,
                    voice_error,
                    voice_done: self.voice_progress().0,
                    voice_total: self.voice_progress().1,
                    paused: self.pause_state().any(),
                    pause_reason: self.pause_state().reason(),
                    repairing: self.repairing.load(Ordering::SeqCst),
                    repaired_at: self.repaired_at.load(Ordering::SeqCst),
                    watch: self.watch.get().map(|w| w.state()).unwrap_or_default(),
                })?
            }
            "search" => {
                let query = s("query")?;
                let limit = p.get("limit").and_then(Value::as_u64).unwrap_or(60).min(500) as usize;
                // Minutes the person's clock is ahead of UTC (the app sends
                // -new Date().getTimezoneOffset()), so "today" is their day.
                let tz = p.get("tz_offset_minutes").and_then(Value::as_i64).unwrap_or(0);
                let q = crate::parse_query_at(&query, crate::index::now(), tz);
                let (ranked, pics) = self.rank(&q.text);
                let conn = self.lock_reader()?;
                serde_json::to_value(crate::search(&conn, &q, limit, ranked.as_ref(), pics.as_ref())?)?
            }
            "preview" => {
                let doc = p.get("doc_id").and_then(Value::as_i64).ok_or_else(|| anyhow!("missing doc_id"))?;
                let chunk = p.get("chunk").and_then(Value::as_i64);
                let q = crate::parse_query(p.get("query").and_then(Value::as_str).unwrap_or(""), crate::index::now());
                let conn = self.lock_reader()?;
                serde_json::to_value(crate::preview(&conn, doc, &q, chunk)?)?
            }
            "by_paths" => {
                let paths: Vec<String> = p
                    .get("paths")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).take(200).map(str::to_owned).collect())
                    .unwrap_or_default();
                let conn = self.lock_reader()?;
                serde_json::to_value(crate::search::by_paths(&conn, &paths)?)?
            }
            "similar" => {
                let doc = p.get("doc_id").and_then(Value::as_i64).ok_or_else(|| anyhow!("missing doc_id"))?;
                let limit = p.get("limit").and_then(Value::as_u64).unwrap_or(40).min(200) as usize;
                let sem = self.semantic.read().map_err(|_| anyhow!("lock"))?.clone();
                let meaning = match sem {
                    Some(m) => {
                        m.refresh(&*self.lock_ranker()?)?;
                        m.like(doc, limit)?
                    }
                    None => Vec::new(),
                };
                let looks = match self.photos.read().ok().and_then(|g| g.clone()) {
                    Some(m) => {
                        m.refresh(&*self.lock_ranker()?)?;
                        m.like(doc, limit)?
                    }
                    None => Vec::new(),
                };
                let conn = self.lock_reader()?;
                serde_json::to_value(crate::search::similar(&conn, doc, &meaning, &looks, limit)?)?
            }
            "exclude_folder" | "include_folder" => {
                let path = s("path")?;
                db::set_excluded(&*self.lock_reader()?, &path, method == "exclude_folder")?;
                self.indexer.cancel.store(true, Ordering::SeqCst);
                self.kick();
                Value::Null
            }
            "builtin_list" => json!(crate::builtin::list(&*self.lock_reader()?)),
            "builtin_set" => {
                let on = p.get("on").and_then(Value::as_bool).ok_or_else(|| anyhow!("missing on"))?;
                let n = crate::builtin::set(&*self.lock_reader()?, &s("id")?, on)?;
                if !on {
                    // What it covered is found by the next scan.
                    self.indexer.cancel.store(true, Ordering::SeqCst);
                    self.kick();
                }
                json!({ "removed": n })
            }
            "add_folder" | "remove_folder" => {
                let path = s("path")?;
                let conn = self.lock_reader()?;
                if method == "add_folder" {
                    db::add_root(&conn, &path)?;
                } else {
                    db::remove_root(&conn, &path)?;
                }
                drop(conn);
                self.indexer.cancel.store(true, Ordering::SeqCst);
                self.kick();
                // Watching a large tree takes a while on Linux: not on this thread.
                if let Some(w) = self.watch.get().cloned() {
                    let roots = db::roots(&*self.lock_reader()?)?;
                    std::thread::spawn(move || w.sync(&roots));
                }
                Value::Null
            }
            "photos_enable" => {
                let on = p.get("on").and_then(Value::as_bool).unwrap_or(true);
                db::set_meta(&*self.lock_reader()?, "photos", if on { "on" } else { "off" })?;
                if on {
                    // Each request has its own thread: downloading can block here.
                    self.load_photos();
                    self.kick();
                } else {
                    if let Ok(mut w) = self.photos.write() {
                        *w = None;
                    }
                    self.set_photos(PhotoState::Off, String::new());
                }
                Value::Null
            }
            "ocr_languages" => json!(crate::ocr::languages()),
            "voice_download" => {
                self.start_voice_download();
                Value::Null
            }
            #[cfg(feature = "voice")]
            "transcribe" => {
                let pcm = crate::voice::decode_pcm(&s("audio")?)?;
                let lang = p.get("lang").and_then(Value::as_str).filter(|l| !l.is_empty() && *l != "auto");
                let t = std::time::Instant::now();
                let voice = self.voice_ready()?;
                let text = voice.transcribe(&pcm, lang)?;
                json!({ "text": text, "ms": t.elapsed().as_millis() as u64 })
            }
            "rescan" => {
                self.kick();
                Value::Null
            }
            "explain" => serde_json::to_value(crate::diagnose::explain(&*self.lock_reader()?, &s("path")?)?)?,
            "problems" => {
                let limit = p.get("limit").and_then(Value::as_u64).unwrap_or(200).min(1000) as usize;
                let offset = p.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
                serde_json::to_value(crate::diagnose::problems(&*self.lock_reader()?, limit, offset)?)?
            }
            "retry" => {
                let all = p.get("all_failed").and_then(Value::as_bool).unwrap_or(false);
                let path = if all { None } else { Some(s("path")?) };
                let n = crate::diagnose::retry(&*self.lock_reader()?, path.as_deref())?;
                self.kick();
                json!({ "count": n })
            }
            "pause" => {
                let on = p.get("paused").and_then(Value::as_bool).ok_or_else(|| anyhow!("missing paused"))?;
                match p.get("reason").and_then(Value::as_str).unwrap_or("user") {
                    "battery" => self.set_pause(|g| g.battery = on),
                    "fullscreen" => self.set_pause(|g| g.fullscreen = on),
                    _ => self.set_pause(|g| g.user = on),
                }
                Value::Null
            }
            "pause_watch" => {
                if let Some(on) = p.get("fullscreen").and_then(Value::as_bool) {
                    self.set_pause(|g| {
                        g.watch_fullscreen = on;
                        g.fullscreen &= on;
                    });
                }
                Value::Null
            }
            "rebuild" => {
                self.request_repair(REBUILD);
                Value::Null
            }
            "file_info" => serde_json::to_value(crate::library::info(&*self.lock_reader()?, &s("path")?)?)?,
            "tag_add" => {
                let conn = self.lock_reader()?;
                serde_json::to_value(crate::library::add_tag(&conn, &s("path")?, &s("kind")?, &s("label")?, crate::index::now())?)?
            }
            "tag_remove" => {
                crate::library::remove_tag(&*self.lock_reader()?, &s("path")?, &s("kind")?, &s("label")?)?;
                Value::Null
            }
            "tag_rename" => serde_json::to_value(crate::library::rename_tag(&*self.lock_reader()?, &s("from")?, &s("to")?)?)?,
            "tag_delete" => {
                crate::library::delete_tag(&*self.lock_reader()?, &s("label")?)?;
                Value::Null
            }
            "lib_export" => crate::library::export(&*self.lock_reader()?, crate::index::now())?,
            "lib_import" => {
                let data = p.get("data").ok_or_else(|| anyhow!("missing data"))?;
                serde_json::to_value(crate::library::import(&*self.lock_reader()?, data, crate::index::now())?)?
            }
            "semantic_enable" => {
                let on = p.get("on").and_then(Value::as_bool).unwrap_or(true);
                db::set_meta(&*self.lock_reader()?, "semantic", if on { "on" } else { "off" })?;
                if on {
                    self.set_sem(SemState::Waiting, String::new());
                    self.kick();
                } else {
                    if let Ok(mut w) = self.semantic.write() {
                        *w = None;
                    }
                    self.set_sem(SemState::Off, String::new());
                }
                Value::Null
            }
            "tag_set_color" => {
                crate::library::set_tag_color(&*self.lock_reader()?, &s("label")?, &s("color")?)?;
                Value::Null
            }
            "set_note" => {
                crate::library::set_note(&*self.lock_reader()?, &s("path")?, &s("note")?)?;
                Value::Null
            }
            "lib_briefs" => {
                let paths: Vec<String> = p
                    .get("paths")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).take(1000).collect())
                    .unwrap_or_default();
                serde_json::to_value(crate::library::briefs(&*self.lock_reader()?, &paths)?)?
            }
            "rated_count" => serde_json::to_value(crate::library::rated_count(&*self.lock_reader()?, 4)?)?,
            "tags_list" => serde_json::to_value(crate::library::list_tags(&*self.lock_reader()?)?)?,
            "set_rating" => {
                let r = p.get("rating").and_then(Value::as_i64).ok_or_else(|| anyhow!("missing rating"))?;
                crate::library::set_rating(&*self.lock_reader()?, &s("path")?, r)?;
                Value::Null
            }
            "mark_opened" => {
                crate::library::mark_opened(&*self.lock_reader()?, &s("path")?, crate::index::now())?;
                Value::Null
            }
            "suggest_tags" => {
                let doc = p.get("doc_id").and_then(Value::as_i64).ok_or_else(|| anyhow!("missing doc_id"))?;
                let n = p.get("limit").and_then(Value::as_u64).unwrap_or(6).clamp(1, 12) as usize;
                serde_json::to_value(crate::library::suggest(&*self.lock_reader()?, doc, n)?)?
            }
            "forget" => {
                let path = s("path")?;
                let conn = self.lock_reader()?;
                let id: Option<i64> = conn.query_row("SELECT id FROM docs WHERE path = ?1", [&path], |r| r.get(0)).ok();
                if let Some(id) = id {
                    db::delete_doc(&conn, id)?;
                }
                crate::library::forget(&conn, &path)?;
                Value::Null
            }
            _ => return Err(anyhow!("unknown method {method}")),
        })
    }

    /// Index, then compute meaning and photo vectors, then wait for a change
    /// request or the next periodic check. Runs for the life of the process.
    pub fn background(self: Arc<Self>) {
        let mut last_scan: Option<Instant> = None;
        let mut sem_retry: Option<Instant> = None;
        let mut photo_retry: Option<Instant> = None;
        loop {
            let how = self.repair.swap(0, Ordering::SeqCst);
            if how != 0 {
                self.repair_now(how == REPAIR);
                last_scan = None;
                continue;
            }
            // Paused: wait to be woken (going on again kicks) without taking
            // the pending change request, which runs once it goes on.
            if self.indexer.paused.load(Ordering::SeqCst) {
                if let Ok(g) = self.wake.0.lock() {
                    let _ = self.wake.1.wait_timeout(g, Duration::from_secs(5));
                }
                continue;
            }
            let kicked = self.wake.0.lock().map(|mut f| std::mem::replace(&mut *f, false)).unwrap_or(false);
            let every = self.rescan_every();
            if !kicked && last_scan.is_some() {
                let changes = self.changes.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default();
                if !changes.is_empty() {
                    if let Err(e) = self.indexer.apply(&changes) {
                        eprintln!("update error: {e:#}");
                        if db::is_corrupt(&e) {
                            self.request_repair(REPAIR);
                            continue;
                        }
                    }
                }
            }
            if kicked || last_scan.is_none_or(|t| t.elapsed() >= every) {
                if let Err(e) = self.indexer.run() {
                    eprintln!("index error: {e:#}");
                    if db::is_corrupt(&e) {
                        self.request_repair(REPAIR);
                        continue;
                    }
                }
                // Counted from the end: a first index may take an hour.
                last_scan = Some(Instant::now());
            }
            let sem_off = db::open(&self.db_path).ok().and_then(|c| db::get_meta(&c, "semantic")).as_deref() == Some("off");
            if sem_off {
                if let Ok(mut w) = self.semantic.write() {
                    *w = None;
                }
                self.set_sem(SemState::Off, String::new());
            }
            let sem_missing = self.semantic.read().ok().is_some_and(|g| g.is_none());
            if !sem_off && sem_missing && sem_retry.is_none_or(|t| Instant::now() >= t) {
                self.set_sem(SemState::Loading, String::new());
                match Semantic::load(&self.model_dir) {
                    Ok(m) => {
                        if let Ok(mut w) = self.semantic.write() {
                            *w = Some(Arc::new(m));
                        }
                        self.set_sem(SemState::Ready, String::new());
                    }
                    Err(e) => {
                        sem_retry = Some(Instant::now() + RETRY_LOAD);
                        self.set_sem(SemState::Failed, format!("{e:#}"));
                    }
                }
            }
            let photos_on = db::open(&self.db_path).ok().and_then(|c| db::get_meta(&c, "photos")).as_deref() == Some("on");
            if photos_on && self.photos.read().ok().is_some_and(|g| g.is_none()) {
                let failed = self.photo_state.lock().is_ok_and(|g| g.0 == PhotoState::Failed);
                if !failed || photo_retry.is_none_or(|t| Instant::now() >= t) {
                    self.load_photos();
                    if self.photo_state.lock().is_ok_and(|g| g.0 == PhotoState::Failed) {
                        photo_retry = Some(Instant::now() + RETRY_LOAD);
                    }
                }
            }
            let slice_end = Instant::now() + SLICE;
            let busy = || self.indexer.cancel.load(Ordering::Relaxed) || self.indexer.paused.load(Ordering::Relaxed) || self.kicked() || self.has_changes();
            let stop = || busy() || Instant::now() >= slice_end;
            let sem = self.semantic.read().ok().and_then(|g| g.clone());
            if let (Some(sem), Ok(conn)) = (sem, db::open(&self.db_path)) {
                self.embedding.store(0, Ordering::Relaxed);
                if let Err(e) = sem.embed_pending(&conn, stop, |n| {
                    self.embedding.fetch_add(n, Ordering::Relaxed);
                }) {
                    eprintln!("embed error: {e:#}");
                    if db::is_corrupt(&e) {
                        self.request_repair(REPAIR);
                    }
                }
                self.embedding.store(0, Ordering::Relaxed);
            }
            let photos = self.photos.read().ok().and_then(|g| g.clone());
            if let (Some(photos), Ok(conn)) = (photos, db::open(&self.db_path)) {
                // Its own slice: a meaning backlog must not starve photos.
                let slice_end = Instant::now() + SLICE;
                let stop = || busy() || Instant::now() >= slice_end;
                if let Err(e) = photos.embed_pending(&conn, stop, |_| {}) {
                    eprintln!("photo error: {e:#}");
                    if db::is_corrupt(&e) {
                        self.request_repair(REPAIR);
                    }
                }
            }
            if Instant::now() >= slice_end {
                continue;
            }
            let Ok(flag) = self.wake.0.lock() else { return };
            if !*flag && !self.has_changes() {
                let due = last_scan.map_or(Duration::ZERO, |t| every.saturating_sub(t.elapsed()));
                if self.wake.1.wait_timeout(flag, due).is_err() {
                    return;
                }
            }
        }
    }

    fn set_voice(&self, s: VoiceState, e: String) {
        if let Ok(mut g) = self.voice_state.lock() {
            *g = (s, e);
        }
    }

    #[cfg(not(feature = "voice"))]
    fn start_voice_download(&self) {
        self.set_voice(VoiceState::Failed, "voice search is not part of this build".into());
    }

    #[cfg(not(feature = "voice"))]
    fn voice_progress(&self) -> (u64, u64) {
        (0, 0)
    }

    #[cfg(feature = "voice")]
    fn voice_progress(&self) -> (u64, u64) {
        (self.voice_dl.done.load(Ordering::Relaxed), self.voice_dl.total.load(Ordering::Relaxed).max(crate::voice::MODEL_BYTES))
    }

    #[cfg(feature = "voice")]
    fn start_voice_download(&self) {
        {
            let Ok(st) = self.voice_state.lock() else { return };
            if matches!(st.0, VoiceState::Downloading | VoiceState::Loading | VoiceState::Ready | VoiceState::Available) {
                return;
            }
        }
        self.set_voice(VoiceState::Downloading, String::new());
        match crate::voice::download(&self.voice_dir, self.voice_dl.clone()) {
            Ok(_) => self.set_voice(VoiceState::Available, String::new()),
            Err(e) => self.set_voice(VoiceState::Failed, format!("{e:#}")),
        }
    }

    #[cfg(feature = "voice")]
    fn voice_ready(&self) -> Result<Arc<crate::voice::Voice>> {
        let mut slot = self.voice.lock().map_err(|_| anyhow!("lock"))?;
        if let Some(v) = slot.as_ref() {
            return Ok(v.clone());
        }
        let path = crate::voice::local_model(&self.voice_dir).ok_or_else(|| anyhow!("voice model not downloaded"))?;
        self.set_voice(VoiceState::Loading, String::new());
        match crate::voice::Voice::load(&path) {
            Ok(v) => {
                let v = Arc::new(v);
                *slot = Some(v.clone());
                self.set_voice(VoiceState::Ready, String::new());
                Ok(v)
            }
            Err(e) => {
                self.set_voice(VoiceState::Failed, format!("{e:#}"));
                Err(e)
            }
        }
    }

    fn set_photos(&self, s: PhotoState, e: String) {
        if let Ok(mut g) = self.photo_state.lock() {
            *g = (s, e);
        }
    }

    fn load_photos(&self) {
        let Ok(_once) = self.photo_load.lock() else { return };
        if self.photos.read().ok().is_some_and(|g| g.is_some()) {
            return;
        }
        self.set_photos(PhotoState::Loading, String::new());
        match Photos::load(&self.model_dir) {
            Ok(m) => {
                if let Ok(mut w) = self.photos.write() {
                    *w = Some(Arc::new(m));
                }
                self.set_photos(PhotoState::Ready, String::new());
            }
            Err(e) => self.set_photos(PhotoState::Failed, format!("{e:#}")),
        }
    }

    fn set_sem(&self, s: SemState, e: String) {
        if let Ok(mut g) = self.sem_state.lock() {
            *g = (s, e);
        }
    }
}

/// Opens the index, starting it again first if it is damaged (the folders
/// are kept when they can be read). True when it had to be rebuilt.
fn open_or_repair(path: &std::path::Path) -> Result<(rusqlite::Connection, bool)> {
    let damaged = !db::healthy(path);
    if !damaged {
        match db::open(path) {
            Ok(c) => return Ok((c, false)),
            Err(e) if db::is_corrupt(&e) => {}
            Err(e) => return Err(e),
        }
    }
    eprintln!("index damaged: moved aside and started again");
    db::rebuild(path, true)?;
    Ok((db::open(path)?, true))
}

#[cfg(windows)]
pub(crate) fn fullscreen_now() -> bool {
    fullscreen_app()
}

#[cfg(windows)]
fn fullscreen_app() -> bool {
    crate::fullscreen::probe().on
}

#[cfg(feature = "voice")]
fn voice_initial(dir: &std::path::Path) -> VoiceState {
    if crate::voice::local_model(dir).is_some() { VoiceState::Available } else { VoiceState::Absent }
}

#[cfg(not(feature = "voice"))]
fn voice_initial(_dir: &std::path::Path) -> VoiceState {
    VoiceState::Absent
}

fn photo_counts(conn: &rusqlite::Connection) -> Result<(i64, i64)> {
    let exts = crate::photos::PHOTO_EXT.iter().map(|e| format!("'{e}'")).collect::<Vec<_>>().join(",");
    let total: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM docs WHERE ext IN ({exts})"), [], |r| r.get(0))?;
    let done: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM docs d JOIN photo_vec p ON p.doc_id = d.id AND p.mtime = d.mtime WHERE d.ext IN ({exts})"),
        [],
        |r| r.get(0),
    )?;
    Ok((done, total))
}

pub fn serve(data_dir: PathBuf) -> Result<()> {
    let svc = Service::new(data_dir, std::env::current_exe()?)?;
    // Before the first scan, so nothing changed during it is missed.
    if crate::env_os("NO_WATCH").is_none() {
        svc.start_watch();
    }
    let bg = svc.clone();
    std::thread::Builder::new().name("background".into()).spawn(move || bg.background())?;
    let drives = svc.clone();
    std::thread::Builder::new().name("drives".into()).spawn(move || drives.watch_drives())?;
    #[cfg(windows)]
    {
        let fs = svc.clone();
        std::thread::Builder::new().name("fullscreen".into()).spawn(move || fs.watch_fullscreen())?;
    }
    let out = Arc::new(Mutex::new(std::io::stdout()));
    {
        let mut o = out.lock().map_err(|_| anyhow!("stdout"))?;
        writeln!(o, "{}", json!({"event": "ready"}))?;
        o.flush()?;
    }
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        // Each request on its own thread. A search waiting on a model holds
        // no lock on the shared reader (see Service::rank), so state polling,
        // previews and the rest are answered meanwhile.
        let svc = svc.clone();
        let out = out.clone();
        std::thread::spawn(move || {
            let reply = match serde_json::from_str::<Value>(&line) {
                Ok(req) => {
                    let id = req.get("id").cloned().unwrap_or(Value::Null);
                    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                    match svc.handle(method, req.get("params").unwrap_or(&Value::Null)) {
                        Ok(r) => json!({"id": id, "result": r}),
                        Err(e) => json!({"id": id, "error": format!("{e:#}")}),
                    }
                }
                Err(e) => json!({"error": format!("bad request: {e}")}),
            };
            if let Ok(mut o) = out.lock() {
                let _ = writeln!(o, "{reply}");
                let _ = o.flush();
            }
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn service() -> (tempfile::TempDir, Arc<Service>) {
        let tmp = tempfile::tempdir().unwrap();
        let svc = Service::new(tmp.path().to_path_buf(), PathBuf::from("no-worker")).unwrap();
        (tmp, svc)
    }

    fn state(svc: &Service) -> Value {
        svc.handle("state", &Value::Null).unwrap()
    }

    #[test]
    fn pause_reasons_add_up() {
        let (_tmp, svc) = service();
        assert_eq!(state(&svc)["paused"], false);
        svc.handle("pause", &json!({"paused": true, "reason": "battery"})).unwrap();
        assert_eq!((state(&svc)["paused"].clone(), state(&svc)["pause_reason"].clone()), (json!(true), json!("battery")));
        svc.handle("pause", &json!({"paused": true})).unwrap();
        assert_eq!(state(&svc)["pause_reason"], "user", "the person's own pause is shown first");
        assert!(svc.indexer.paused.load(Ordering::SeqCst));
        svc.handle("pause", &json!({"paused": false, "reason": "battery"})).unwrap();
        svc.handle("pause", &json!({"paused": false, "reason": "user"})).unwrap();
        assert_eq!(state(&svc)["paused"], false);
        assert!(!svc.indexer.paused.load(Ordering::SeqCst));
        svc.handle("pause", &json!({"paused": true, "reason": "fullscreen"})).unwrap();
        svc.handle("pause_watch", &json!({"fullscreen": false})).unwrap();
        assert_eq!(state(&svc)["paused"], false);
    }

    #[test]
    fn rebuild_keeps_folders() {
        let (tmp, svc) = service();
        let root = tmp.path().join("docs");
        svc.handle("add_folder", &json!({"path": root.to_str().unwrap()})).unwrap();
        svc.repair_now(true);
        let s = state(&svc);
        assert_eq!(s["stats"]["roots"], json!([root.to_str().unwrap()]));
        assert!(s["repaired_at"].as_i64().unwrap() > 0);
        assert_eq!(s["repairing"], false);
    }

    #[test]
    fn damaged_index_is_rebuilt_at_start() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("index.db");
        std::fs::write(&path, vec![0x42u8; 8192]).unwrap();
        let (conn, repaired) = open_or_repair(&path).unwrap();
        assert!(repaired);
        assert!(db::roots(&conn).unwrap().is_empty());
        let (_, again) = open_or_repair(&path).unwrap();
        assert!(!again, "a healthy index is left alone");
    }
}
