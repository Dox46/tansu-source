//! Built-in exclusions: caches, temporary files and app state that change all
//! the time and that nobody searches (browser and Electron caches, temp
//! folders, the recycle bin). Each one can be turned off in Settings; the
//! ones turned off are kept in the `meta` table.

use crate::db;
use crate::index::fold_path;
use anyhow::Result;
use rusqlite::Connection;
use serde::Serialize;
use std::path::{Path, PathBuf};

const META_OFF: &str = "builtin_off";
const META_PURGED: &str = "builtin_purged";
/// Raise when the list grows, so files the new rules cover are removed once.
const PURGE_VERSION: &str = "2";

/// Folder names left out wherever they are; two names mean one inside the other.
const APP_DIRS: &[&[&str]] = &[
    &["Cache"],
    &["Code Cache"],
    &["GPUCache"],
    &["Cache_Data"],
    &["Service Worker"],
    &["IndexedDB"],
    &["Local Storage", "leveldb"],
    &["blob_storage"],
    &["DawnCache"],
    &["ShaderCache"],
    &["Crashpad"],
    &["logs"],
    &["$Recycle.Bin"],
];

#[derive(Clone, Debug)]
enum Match {
    Names(&'static [&'static str]),
    Under(PathBuf),
    /// `<base>\<any package>\<leaf>`: Windows Store apps' caches.
    PackageChild(PathBuf, &'static str),
}

#[derive(Clone, Debug)]
pub struct Rule {
    pub id: String,
    m: Match,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct RuleView {
    pub id: String,
    pub on: bool,
}

/// The folders the rules are built from.
#[derive(Clone, Default)]
pub struct Places {
    pub home: Option<PathBuf>,
    pub local_app_data: Option<PathBuf>,
    pub temp: Option<PathBuf>,
    pub windows: bool,
    pub mac: bool,
}

impl Places {
    pub fn here() -> Self {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        Self {
            home,
            local_app_data: std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
            temp: Some(std::env::temp_dir()),
            windows: cfg!(windows),
            mac: cfg!(target_os = "macos"),
        }
    }
}

fn folded(p: &Path) -> PathBuf {
    PathBuf::from(fold_path(&p.to_string_lossy()))
}

pub fn rules(pl: &Places) -> Vec<Rule> {
    let mut out: Vec<Rule> = APP_DIRS.iter().map(|n| Rule { id: n.join("/"), m: Match::Names(n) }).collect();
    let mut under = |id: &str, p: PathBuf| {
        let p = folded(&p);
        if !out.iter().any(|r| matches!(&r.m, Match::Under(x) if *x == p)) {
            out.push(Rule { id: id.into(), m: Match::Under(p) });
        }
    };
    if pl.windows {
        if let Some(l) = &pl.local_app_data {
            under("%LOCALAPPDATA%\\Temp", l.join("Temp"));
        }
        if let Some(t) = &pl.temp {
            under("%TEMP%", t.clone());
        }
        // Program data, caches and package stores. Windows normally hides AppData,
        // but on some PCs it is not, and a home-folder scan would then take it all in.
        if let Some(h) = &pl.home {
            under("%USERPROFILE%\\AppData", h.join("AppData"));
        }
        if let Some(l) = &pl.local_app_data {
            let base = folded(&l.join("Packages"));
            out.push(Rule { id: "%LOCALAPPDATA%\\Packages\\*\\AC".into(), m: Match::PackageChild(base.clone(), "AC") });
            out.push(Rule { id: "%LOCALAPPDATA%\\Packages\\*\\LocalCache".into(), m: Match::PackageChild(base, "LocalCache") });
        }
    } else {
        if let Some(h) = &pl.home {
            if pl.mac {
                under("~/Library/Caches", h.join("Library").join("Caches"));
            } else {
                under("~/.cache", h.join(".cache"));
            }
        }
        if let Some(t) = &pl.temp {
            under(if pl.mac { "$TMPDIR" } else { "/tmp" }, t.clone());
        }
    }
    out
}

impl Rule {
    fn matches(&self, p: &Path) -> bool {
        match &self.m {
            Match::Names(names) => {
                let comps: Vec<_> = p.components().map(|c| c.as_os_str().to_string_lossy()).collect();
                comps.windows(names.len()).any(|w| w.iter().zip(names.iter()).all(|(a, b)| a.eq_ignore_ascii_case(b)))
            }
            Match::Under(base) => folded(p).starts_with(base),
            Match::PackageChild(base, leaf) => {
                let f = folded(p);
                let Ok(rel) = f.strip_prefix(base) else { return false };
                rel.components().nth(1).is_some_and(|c| c.as_os_str().to_string_lossy().eq_ignore_ascii_case(leaf))
            }
        }
    }
}

/// The rules in force.
#[derive(Clone, Default)]
pub struct Excluder {
    rules: Vec<Rule>,
    roots: Vec<PathBuf>,
}

fn off_list(conn: &Connection) -> Vec<String> {
    db::get_meta(conn, META_OFF).unwrap_or_default().lines().filter(|l| !l.is_empty()).map(str::to_owned).collect()
}

impl Excluder {
    pub fn new(pl: &Places, off: &[String]) -> Self {
        Self { rules: rules(pl).into_iter().filter(|r| !off.contains(&r.id)).collect(), roots: Vec::new() }
    }

    /// A folder the person added is indexed even when it lies in a place
    /// the rules leave out (a project kept in Temp): only what is below
    /// it is checked.
    pub fn with_roots(mut self, roots: &[String]) -> Self {
        self.roots = roots.iter().map(|r| folded(Path::new(r))).collect();
        self
    }

    pub fn load(conn: &Connection) -> Self {
        Self::new(&Places::here(), &off_list(conn)).with_roots(&db::roots(conn).unwrap_or_default())
    }

    /// Whether the path, or a folder it is in, is left out.
    pub fn excludes(&self, p: &Path) -> bool {
        let f = folded(p);
        let root = self.roots.iter().filter(|r| f.starts_with(r)).max_by_key(|r| r.as_os_str().len());
        self.rules.iter().any(|r| r.matches(p) && !root.is_some_and(|x| r.matches(x)))
    }
}

pub fn list(conn: &Connection) -> Vec<RuleView> {
    let off = off_list(conn);
    rules(&Places::here()).into_iter().map(|r| RuleView { on: !off.contains(&r.id), id: r.id }).collect()
}

/// Turns one rule on or off. Turning one on removes what it covers at once.
pub fn set(conn: &Connection, id: &str, on: bool) -> Result<usize> {
    let mut off = off_list(conn);
    off.retain(|x| x != id);
    if !on {
        off.push(id.to_owned());
    }
    db::set_meta(conn, META_OFF, &off.join("\n"))?;
    if on {
        purge(conn, &Excluder::load(conn))
    } else {
        Ok(0)
    }
}

/// Removes indexed files the rules now leave out.
pub fn purge(conn: &Connection, ex: &Excluder) -> Result<usize> {
    let ids: Vec<i64> = {
        let mut st = conn.prepare("SELECT id, path FROM docs")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        rows.filter_map(|r| r.ok()).filter(|(_, p)| ex.excludes(Path::new(p))).map(|(id, _)| id).collect()
    };
    if ids.is_empty() {
        return Ok(0);
    }
    conn.execute_batch("BEGIN")?;
    for id in &ids {
        if let Err(e) = db::delete_doc(conn, *id) {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(e);
        }
    }
    conn.execute_batch("COMMIT")?;
    Ok(ids.len())
}

/// Once per version of the list: files indexed before a rule existed go.
pub fn migrate(conn: &Connection) -> Result<usize> {
    if db::get_meta(conn, META_PURGED).as_deref() == Some(PURGE_VERSION) {
        return Ok(0);
    }
    let n = purge(conn, &Excluder::load(conn))?;
    db::set_meta(conn, META_PURGED, PURGE_VERSION)?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    fn win() -> Places {
        Places {
            home: Some(PathBuf::from(r"C:\Users\ana")),
            local_app_data: Some(PathBuf::from(r"C:\Users\ana\AppData\Local")),
            temp: Some(PathBuf::from(r"C:\Users\ana\AppData\Local\Temp")),
            windows: true,
            mac: false,
        }
    }

    #[test]
    fn app_caches_are_left_out_anywhere() {
        let ex = Excluder::new(&win(), &[]);
        for p in [
            r"C:\Users\ana\AppData\Roaming\Claude\Cache\Cache_Data\f_000123",
            r"C:\Users\ana\AppData\Roaming\Code\Code Cache\js\index",
            r"C:\Users\ana\AppData\Roaming\Claude\Local Storage\leveldb\000864.log",
            r"C:\Users\ana\AppData\Roaming\Slack\IndexedDB\https_app.slack.com_0.indexeddb.leveldb\000005.ldb",
            r"C:\Users\ana\AppData\Roaming\Discord\logs\renderer.log",
            r"D:\$RECYCLE.BIN\S-1-5-21\$R0AB12.docx",
        ] {
            assert!(ex.excludes(Path::new(p)), "{p}");
        }
        for p in [r"C:\Users\ana\Documents\Cachet\notes.md", r"C:\Users\ana\Documents\Local Storage.docx", r"C:\Users\ana\Documents\leveldb\a.md"] {
            assert!(!ex.excludes(Path::new(p)), "{p}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn temp_and_store_app_caches_on_windows() {
        // With the whole-AppData rule off, the finer rules still apply on their own.
        let ex = Excluder::new(&win(), &[r"%USERPROFILE%\AppData".to_string()]);
        assert!(ex.excludes(Path::new(r"C:\Users\ana\AppData\Local\Temp\x\report.pdf")));
        assert!(ex.excludes(Path::new(r"C:\Users\ana\AppData\Local\Packages\Microsoft.Windows.Photos_8w\AC\INetCache\a.jpg")));
        assert!(ex.excludes(Path::new(r"C:\Users\ana\AppData\Local\Packages\App_1\LocalCache\Roaming\x.json")));
        assert!(!ex.excludes(Path::new(r"C:\Users\ana\AppData\Local\Packages\App_1\LocalState\x.json")));
        assert!(!ex.excludes(Path::new(r"C:\Users\ana\AppData\Local\Templates\x.docx")));
        // %TEMP% is the same folder here: listed once.
        assert_eq!(rules(&win()).iter().filter(|r| r.id.contains("Temp")).count(), 1);
        let all = Excluder::new(&win(), &[]);
        assert!(all.excludes(Path::new(r"C:\Users\ana\AppData\Roaming\Microsoft\Windows\Recent\CustomDestinations\5dae3c0c.customDestinations-ms")));
        assert!(all.excludes(Path::new(r"C:\Users\ana\AppData\Local\pnpm\store\v3\files\00\abc")));
        assert!(!all.excludes(Path::new(r"C:\Users\ana\Documents\notes.md")));
    }

    #[test]
    fn mac_and_linux_caches() {
        let mac = Places { home: Some("/Users/ana".into()), temp: Some("/var/folders/x/T".into()), mac: true, ..Default::default() };
        let ex = Excluder::new(&mac, &[]);
        assert!(ex.excludes(Path::new("/Users/ana/Library/Caches/com.apple.Safari/x.db")));
        assert!(!ex.excludes(Path::new("/Users/ana/Library/Mobile Documents/notes.md")));
        let linux = Places { home: Some("/home/ana".into()), temp: Some("/tmp".into()), ..Default::default() };
        let ex = Excluder::new(&linux, &[]);
        assert!(ex.excludes(Path::new("/home/ana/.cache/mozilla/x")));
        assert!(ex.excludes(Path::new("/tmp/build/x.txt")));
        assert!(!ex.excludes(Path::new("/home/ana/Documents/cache.md")));
    }

    #[test]
    fn a_rule_turned_off_no_longer_applies() {
        let ex = Excluder::new(&win(), &["logs".to_string()]);
        assert!(!ex.excludes(Path::new(r"C:\Users\ana\Documents\server\logs\today.txt")));
        assert!(ex.excludes(Path::new(r"C:\Users\ana\AppData\Roaming\X\GPUCache\data_1")));
    }

    #[test]
    fn migration_purges_once_and_turning_on_purges_again() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.db")).unwrap();
        // The test folder is in Temp: being a root keeps it indexed.
        db::add_root(&conn, dir.path().to_str().unwrap()).unwrap();
        let cache = dir.path().join("App").join("Cache").join("Cache_Data").join("f_0001");
        let doc = dir.path().join("Documents").join("course.md");
        let logs = dir.path().join("server").join("logs").join("a.txt");
        for p in [&cache, &doc, &logs] {
            conn.execute("INSERT INTO docs(path, name, ext, size, mtime, status) VALUES (?1, 'n', 'x', 1, 1, 0)", params![p.to_str().unwrap()])
                .unwrap();
        }
        let count = |c: &Connection| c.query_row("SELECT COUNT(*) FROM docs", [], |r| r.get::<_, i64>(0)).unwrap();
        set(&conn, "logs", false).unwrap();
        assert_eq!(migrate(&conn).unwrap(), 1);
        assert_eq!(count(&conn), 2);
        assert_eq!(migrate(&conn).unwrap(), 0, "runs once");
        assert!(list(&conn).iter().any(|r| r.id == "logs" && !r.on));
        assert_eq!(set(&conn, "logs", true).unwrap(), 1);
        assert_eq!(count(&conn), 1);
    }
}
