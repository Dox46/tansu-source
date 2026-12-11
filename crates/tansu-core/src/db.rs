use anyhow::Result;
use rusqlite::{params, Connection};
use std::path::Path;

pub const STATUS_PENDING: i64 = 0;
pub const STATUS_OK: i64 = 1;
pub const STATUS_FAILED: i64 = 2;
/// Only the file name is searchable: a type Tansu cannot read inside (error
/// is NULL), or a file it chose not to read (error says why, e.g. CLOUD_ONLY).
pub const STATUS_NAME_ONLY: i64 = 3;

pub const CLOUD_ONLY: &str = "cloud only: not downloaded to this computer";
pub const BINARY: &str = "binary content";
pub const ENCRYPTED: &str = "password protected";

pub const META_OFFLINE: &str = "offline_roots";

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS roots(
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS excluded(path TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS docs(
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  ext TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  ctime INTEGER,
  status INTEGER NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS chunks(
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL,
  ord INTEGER NOT NULL,
  loc INTEGER,
  text TEXT NOT NULL,
  vec BLOB,
  ocr INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(doc_id);
CREATE INDEX IF NOT EXISTS chunks_doc_ord ON chunks(doc_id, ord);
CREATE INDEX IF NOT EXISTS docs_mtime ON docs(mtime);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
  body, content='', contentless_delete=1,
  tokenize="unicode61 remove_diacritics 2", prefix='2 3'
);
CREATE VIRTUAL TABLE IF NOT EXISTS fts_name USING fts5(
  name, content='', contentless_delete=1,
  tokenize="unicode61 remove_diacritics 2", prefix='2 3'
);
CREATE TABLE IF NOT EXISTS photo_vec(doc_id INTEGER PRIMARY KEY, mtime INTEGER NOT NULL, vec BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
"#;

pub fn open(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let conn = Connection::open(path)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=OFF;")?;
    conn.execute_batch(SCHEMA)?;
    migrate(&conn)?;
    crate::library::attach(&conn, path)?;
    Ok(conn)
}

/// Brings an index made by an earlier version up to the current schema.
fn migrate(conn: &Connection) -> Result<()> {
    let has = |table: &str, col: &str| -> Result<bool> {
        let mut st = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let cols = st.query_map([], |r| r.get::<_, String>(1))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(cols.iter().any(|c| c == col))
    };
    // 0.8: whether a passage was read by OCR. Older passages are taken as
    // read from the file; images are known to be OCR by their type.
    if !has("chunks", "ocr")? {
        conn.execute_batch("ALTER TABLE chunks ADD COLUMN ocr INTEGER NOT NULL DEFAULT 0")?;
    }
    // 0.9: creation time, for created:. Filled in by the next scan; NULL
    // where the system keeps none (some Linux file systems).
    if !has("docs", "ctime")? {
        conn.execute_batch("ALTER TABLE docs ADD COLUMN ctime INTEGER")?;
    }
    Ok(())
}

pub fn roots(conn: &Connection) -> Result<Vec<String>> {
    let mut st = conn.prepare("SELECT path FROM roots ORDER BY path")?;
    let rows = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(rows)
}

pub fn add_root(conn: &Connection, path: &str) -> Result<()> {
    conn.execute("INSERT OR IGNORE INTO roots(path) VALUES (?1)", params![path])?;
    Ok(())
}

pub fn remove_root(conn: &Connection, path: &str) -> Result<()> {
    conn.execute("DELETE FROM roots WHERE path = ?1", params![path])?;
    Ok(())
}

pub fn excluded(conn: &Connection) -> Result<Vec<String>> {
    let mut st = conn.prepare("SELECT path FROM excluded ORDER BY path")?;
    let rows = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(rows)
}

pub fn set_excluded(conn: &Connection, path: &str, on: bool) -> Result<()> {
    if on {
        conn.execute("INSERT OR IGNORE INTO excluded(path) VALUES (?1)", params![path])?;
    } else {
        conn.execute("DELETE FROM excluded WHERE path = ?1", params![path])?;
    }
    Ok(())
}

/// Removes a document's text from every index. Keeps the `docs` row.
pub fn clear_chunks(conn: &Connection, doc_id: i64) -> Result<()> {
    // A file read for the first time has nothing to clear, and even a delete
    // that matches nothing makes FTS5 flush the words pending in the
    // transaction: skipped, it took 40% of the time of a first indexing.
    let has: bool = conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM chunks WHERE doc_id = ?1)")?.query_row(params![doc_id], |r| r.get(0))?;
    if !has {
        return Ok(());
    }
    conn.prepare_cached("DELETE FROM fts WHERE rowid IN (SELECT id FROM chunks WHERE doc_id = ?1)")?.execute(params![doc_id])?;
    conn.prepare_cached("DELETE FROM chunks WHERE doc_id = ?1")?.execute(params![doc_id])?;
    Ok(())
}

/// Removes a document and everything kept about it: its passages (with their
/// meaning vectors), its name, and its photo vector. Row ids are reused by
/// SQLite, so anything left behind would be attached to a later file.
pub fn delete_doc(conn: &Connection, doc_id: i64) -> Result<()> {
    if let Ok(path) = conn.query_row("SELECT path FROM docs WHERE id = ?1", params![doc_id], |r| r.get::<_, String>(0)) {
        crate::library::forget(conn, &path)?;
    }
    clear_chunks(conn, doc_id)?;
    conn.execute("DELETE FROM fts_name WHERE rowid = ?1", params![doc_id])?;
    conn.execute("DELETE FROM photo_vec WHERE doc_id = ?1", params![doc_id])?;
    conn.execute("DELETE FROM docs WHERE id = ?1", params![doc_id])?;
    Ok(())
}

pub fn offline_roots(conn: &Connection) -> Result<Vec<String>> {
    let roots = roots(conn)?;
    Ok(get_meta(conn, META_OFFLINE)
        .unwrap_or_default()
        .lines()
        .filter(|l| roots.iter().any(|r| r == l))
        .map(str::to_owned)
        .collect())
}

pub fn get_meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| r.get(0)).ok()
}

pub fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute("INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value])?;
    Ok(())
}

pub const META_REPAIRED: &str = "repaired_at";
const KEPT_META: &[&str] = &["photos"];

pub fn is_corrupt(e: &anyhow::Error) -> bool {
    e.chain().any(|c| {
        c.downcast_ref::<rusqlite::Error>()
            .and_then(rusqlite::Error::sqlite_error_code)
            .is_some_and(|code| matches!(code, rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase))
    })
}

/// Quick integrity check (`PRAGMA quick_check`). Only a damaged file counts
/// as unhealthy: a missing file is a first start, and a busy or locked one
/// is not a reason to throw the index away.
pub fn healthy(path: &Path) -> bool {
    if !path.exists() {
        return true;
    }
    let check = || -> Result<bool> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        let first: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        Ok(first.eq_ignore_ascii_case("ok"))
    };
    match check() {
        Ok(ok) => ok,
        Err(e) => !is_corrupt(&e),
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct Kept {
    pub roots: Vec<String>,
    pub excluded: Vec<String>,
    pub meta: Vec<(String, String)>,
}

pub fn salvage(path: &Path) -> Kept {
    let mut kept = Kept::default();
    let Ok(conn) = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else { return kept };
    let list = |sql: &str| -> Vec<String> {
        conn.prepare(sql)
            .and_then(|mut st| st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>())
            .unwrap_or_default()
    };
    kept.roots = list("SELECT path FROM roots");
    kept.excluded = list("SELECT path FROM excluded");
    for k in KEPT_META {
        if let Some(v) = get_meta(&conn, k) {
            kept.meta.push(((*k).to_owned(), v));
        }
    }
    kept
}

fn sidecars(path: &Path) -> [std::path::PathBuf; 2] {
    let s = path.as_os_str().to_owned();
    let with = |suffix: &str| {
        let mut x = s.clone();
        x.push(suffix);
        std::path::PathBuf::from(x)
    };
    [with("-wal"), with("-shm")]
}

/// Starts the index again from empty, keeping the folders and settings.
/// With `keep_copy` (a damaged index) the old file is moved aside as
/// `<name>.broken-<time>`, replacing any earlier copy; otherwise it is
/// deleted. Every connection to the file must be closed first.
pub fn rebuild(path: &Path, keep_copy: bool) -> Result<Kept> {
    let kept = salvage(path);
    let dir = path.parent().unwrap_or(Path::new("."));
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "index.db".into());
    let broken = format!("{name}.broken-");
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with(&broken) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let [wal, shm] = sidecars(path);
    if keep_copy && path.exists() {
        let aside = dir.join(format!("{broken}{}", crate::index::now()));
        std::fs::rename(path, &aside)?;
        if wal.exists() {
            let mut w = aside.into_os_string();
            w.push("-wal");
            let _ = std::fs::rename(&wal, w);
        }
    } else if path.exists() {
        std::fs::remove_file(path)?;
    }
    // A log left behind would be replayed into the new, empty file.
    for f in [&wal, &shm] {
        if f.exists() {
            std::fs::remove_file(f)?;
        }
    }
    let conn = open(path)?;
    for r in &kept.roots {
        add_root(&conn, r)?;
    }
    for x in &kept.excluded {
        set_excluded(&conn, x, true)?;
    }
    for (k, v) in &kept.meta {
        set_meta(&conn, k, v)?;
    }
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_folders(path: &Path) {
        let conn = open(path).unwrap();
        add_root(&conn, "/home/ana/Documents").unwrap();
        set_excluded(&conn, "/home/ana/Documents/old", true).unwrap();
        set_meta(&conn, "photos", "on").unwrap();
        conn.execute("INSERT INTO docs(path, name, ext, size, mtime, status) VALUES ('/a.txt', 'a.txt', 'txt', 1, 1, 1)", []).unwrap();
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
    }

    #[test]
    fn healthy_index_passes_the_check() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("index.db");
        assert!(healthy(&p), "a missing index is a first start");
        with_folders(&p);
        assert!(healthy(&p));
    }

    #[test]
    fn rebuild_keeps_folders_and_settings() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("index.db");
        with_folders(&p);
        let kept = rebuild(&p, false).unwrap();
        assert_eq!(kept.roots, ["/home/ana/Documents"]);
        let conn = open(&p).unwrap();
        assert_eq!(roots(&conn).unwrap(), ["/home/ana/Documents"]);
        assert_eq!(excluded(&conn).unwrap(), ["/home/ana/Documents/old"]);
        assert_eq!(get_meta(&conn, "photos").as_deref(), Some("on"));
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM docs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn damaged_index_is_found_and_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("index.db");
        with_folders(&p);
        let mut bytes = std::fs::read(&p).unwrap();
        for b in bytes.iter_mut().take(100) {
            *b = 0x5a;
        }
        std::fs::write(&p, &bytes).unwrap();
        assert!(!healthy(&p));
        std::fs::write(dir.path().join("index.db.broken-1"), b"old").unwrap();
        let kept = rebuild(&p, true).unwrap();
        assert!(kept.roots.is_empty(), "nothing can be read from that header");
        assert!(healthy(&p));
        let copies: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("index.db.broken-") && !n.ends_with("-wal"))
            .collect();
        assert_eq!(copies.len(), 1);
        assert_ne!(copies[0], "index.db.broken-1");
    }

    #[test]
    fn older_index_gains_the_ocr_column() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("old.db");
        {
            let conn = Connection::open(&p).unwrap();
            conn.execute_batch("CREATE TABLE chunks(id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL, ord INTEGER NOT NULL, loc INTEGER, text TEXT NOT NULL, vec BLOB);").unwrap();
            conn.execute("INSERT INTO chunks(doc_id, ord, text) VALUES (1, 0, 'kept')", []).unwrap();
        }
        // Twice: the second start finds the column already there.
        drop(open(&p).unwrap());
        let conn = open(&p).unwrap();
        let (text, ocr): (String, i64) = conn.query_row("SELECT text, ocr FROM chunks", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((text.as_str(), ocr), ("kept", 0));
    }

    #[test]
    fn corrupt_errors_are_told_apart() {
        let e: anyhow::Error = rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(11), None).into();
        assert!(is_corrupt(&e));
        let e: anyhow::Error = rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(5), None).into();
        assert!(!is_corrupt(&e), "busy is not damage");
        assert!(!is_corrupt(&anyhow::anyhow!("other")));
    }

    #[test]
    fn delete_doc_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("t.db")).unwrap();
        conn.execute("INSERT INTO docs(id, path, name, ext, size, mtime, status) VALUES (7, '/a.jpg', 'a.jpg', 'jpg', 1, 1, 1)", []).unwrap();
        conn.execute("INSERT INTO fts_name(rowid, name) VALUES (7, 'a jpg')", []).unwrap();
        conn.execute("INSERT INTO chunks(id, doc_id, ord, text) VALUES (3, 7, 0, 'hello')", []).unwrap();
        conn.execute("INSERT INTO fts(rowid, body) VALUES (3, 'hello')", []).unwrap();
        conn.execute("INSERT INTO photo_vec(doc_id, mtime, vec) VALUES (7, 1, x'00')", []).unwrap();
        delete_doc(&conn, 7).unwrap();
        for t in ["docs", "chunks", "photo_vec"] {
            let n: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0, "{t}");
        }
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM fts WHERE fts MATCH 'hello'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }
}
