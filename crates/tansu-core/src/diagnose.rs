//! "Why can't I find this file?": how Tansu sees one file, and the files it
//! could not read, with the reason in a few plain categories.

use crate::db::{self, BINARY, CLOUD_ONLY, ENCRYPTED, STATUS_FAILED, STATUS_NAME_ONLY, STATUS_OK, STATUS_PENDING};
use crate::index::{fold_path, SKIP_DIRS};
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Explain {
    /// indexed, outside, offline_root, missing, folder, excluded, system,
    /// hidden, gitignored or not_yet_seen.
    pub kind: &'static str,
    pub path: String,
    pub root: Option<String>,
    /// The folder that explains it: the excluded or skipped folder, the
    /// hidden or ignored item, or (outside) the file's own folder.
    pub folder: Option<String>,
    pub how: Option<&'static str>,
    pub category: Option<&'static str>,
    pub error: Option<String>,
    pub doc_id: Option<i64>,
}

/// Plain category of a read failure or of a name-only reason:
/// password, cloud, binary, too_large, timeout, access, unsupported, damaged.
pub fn category(status: i64, error: Option<&str>) -> &'static str {
    let raw = error.unwrap_or("");
    let e = raw.to_lowercase();
    if raw == ENCRYPTED || e.contains("password") || e.contains("encrypt") {
        "password"
    } else if raw == CLOUD_ONLY || e.contains("cloud") {
        "cloud"
    } else if raw == BINARY {
        "binary"
    } else if e.contains("too large") {
        "too_large"
    } else if e.contains("timed out") {
        "timeout"
    } else if e.contains("denied")
        || e.contains("permission")
        || e.contains("os error 5)")
        || e.contains("os error 13)")
        || e.contains("os error 32)")
        || e.contains("another process")
        || e.contains("locked")
    {
        "access"
    } else if e.contains("unsupported") || e.contains("not supported") || e.contains("no ocr language") || status == STATUS_NAME_ONLY {
        "unsupported"
    } else {
        "damaged"
    }
}

fn inside(dir: &str, path: &str) -> bool {
    Path::new(&fold_path(path)).starts_with(fold_path(dir))
}

/// True when a hidden file or folder: a name starting with a dot, or (on
/// Windows) the hidden attribute. The scan skips both.
fn is_hidden(path: &Path) -> bool {
    if path.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.')) {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 2;
        if let Ok(m) = std::fs::symlink_metadata(path) {
            return m.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0;
        }
    }
    false
}

fn walk_lists(dir: &Path, child: &Path) -> bool {
    let want = fold_path(&child.to_string_lossy());
    ignore::WalkBuilder::new(dir)
        .max_depth(Some(1))
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(false)
        .ignore(true)
        .follow_links(false)
        .build()
        .flatten()
        .any(|e| e.depth() == 1 && fold_path(&e.path().to_string_lossy()) == want)
}

pub fn explain(conn: &Connection, path: &str) -> Result<Explain> {
    let p = Path::new(path);
    if path.is_empty() || !p.is_absolute() {
        bail!("not a full path: {path}");
    }
    let mut out = Explain { path: path.to_owned(), ..Default::default() };
    let roots = db::roots(conn)?;
    let Some(root) = roots.iter().filter(|r| inside(r, path)).max_by_key(|r| r.len()).cloned() else {
        out.kind = "outside";
        out.folder = p.parent().map(|d| d.to_string_lossy().into_owned());
        return Ok(out);
    };
    out.root = Some(root.clone());

    let row = |sql: &str| {
        conn.query_row(sql, params![path], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?)))
            .optional()
    };
    let mut found = row("SELECT id, status, error FROM docs WHERE path = ?1")?;
    if found.is_none() && cfg!(any(windows, target_os = "macos")) {
        found = row("SELECT id, status, error FROM docs WHERE lower(path) = lower(?1) LIMIT 1")?;
    }
    if let Some((id, status, error)) = found {
        out.kind = "indexed";
        out.doc_id = Some(id);
        out.how = Some(match status {
            STATUS_OK => "content",
            STATUS_FAILED => "failed",
            STATUS_PENDING => "pending",
            _ => "name_only",
        });
        if status == STATUS_FAILED || status == STATUS_NAME_ONLY {
            out.category = Some(category(status, error.as_deref()));
        }
        out.error = error;
        return Ok(out);
    }

    let offline = db::offline_roots(conn)?.contains(&root) || std::fs::metadata(&root).is_err();
    let Ok(meta) = std::fs::symlink_metadata(p) else {
        out.kind = if offline { "offline_root" } else { "missing" };
        if offline {
            out.folder = Some(root);
        }
        return Ok(out);
    };
    if meta.is_dir() {
        out.kind = "folder";
        return Ok(out);
    }
    if let Some(x) = db::excluded(conn)?.into_iter().filter(|x| inside(x, path)).max_by_key(|x| x.len()) {
        out.kind = "excluded";
        out.folder = Some(x);
        return Ok(out);
    }
    if crate::builtin::Excluder::load(conn).excludes(p) {
        out.kind = "system";
        return Ok(out);
    }

    let comps: Vec<_> = p.components().collect();
    let depth = Path::new(&root).components().count().min(comps.len());
    let mut cur: PathBuf = comps[..depth].iter().collect();
    for (i, c) in comps[depth..].iter().enumerate() {
        let next = cur.join(c);
        let last = depth + i + 1 == comps.len();
        let name = c.as_os_str().to_string_lossy();
        let why = if (!last && SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(&name))) || (last && name.starts_with("~$")) {
            Some("system")
        } else if is_hidden(&next) {
            Some("hidden")
        } else if !walk_lists(&cur, &next) {
            Some("gitignored")
        } else {
            None
        };
        if let Some(kind) = why {
            out.kind = kind;
            out.folder = Some(next.to_string_lossy().into_owned());
            return Ok(out);
        }
        cur = next;
    }
    out.kind = if offline { "offline_root" } else { "not_yet_seen" };
    if offline {
        out.folder = Some(root);
    }
    Ok(out)
}

#[derive(Debug, Serialize)]
pub struct Problem {
    pub doc_id: i64,
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: i64,
    pub mtime: i64,
    pub status: i64,
    pub error: Option<String>,
    pub category: &'static str,
}

#[derive(Debug, Serialize)]
pub struct Problems {
    pub total: i64,
    pub counts: BTreeMap<&'static str, i64>,
    pub items: Vec<Problem>,
}

const PROBLEM: &str = "(status = 2 OR (status = 3 AND error IS NOT NULL))";

pub fn problems(conn: &Connection, limit: usize, offset: usize) -> Result<Problems> {
    let mut counts = BTreeMap::new();
    let mut total = 0;
    {
        let mut st = conn.prepare(&format!("SELECT status, error, COUNT(*) FROM docs WHERE {PROBLEM} GROUP BY status, error"))?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?)))?;
        for row in rows {
            let (status, error, n) = row?;
            *counts.entry(category(status, error.as_deref())).or_insert(0) += n;
            total += n;
        }
    }
    let mut st = conn.prepare(&format!(
        "SELECT id, path, name, ext, size, mtime, status, error FROM docs WHERE {PROBLEM} \
         ORDER BY status, name COLLATE NOCASE LIMIT ?1 OFFSET ?2"
    ))?;
    let items = st
        .query_map(params![limit as i64, offset as i64], |r| {
            let status: i64 = r.get(6)?;
            let error: Option<String> = r.get(7)?;
            Ok(Problem {
                doc_id: r.get(0)?,
                path: r.get(1)?,
                name: r.get(2)?,
                ext: r.get(3)?,
                size: r.get(4)?,
                mtime: r.get(5)?,
                status,
                category: category(status, error.as_deref()),
                error,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Problems { total, counts, items })
}

/// Marks one file (or every file that could not be read) to be read again
/// on the next pass. Returns how many.
pub fn retry(conn: &Connection, path: Option<&str>) -> Result<usize> {
    let n = match path {
        Some(p) => conn.execute("UPDATE docs SET status = ?1, error = NULL WHERE path = ?2 AND status IN (2, 3)", params![STATUS_PENDING, p])?,
        None => conn.execute(&format!("UPDATE docs SET status = ?1, error = NULL WHERE {PROBLEM}"), params![STATUS_PENDING])?,
    };
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, Connection, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let conn = db::open(&tmp.path().join("index.db")).unwrap();
        let root = tmp.path().join("docs");
        std::fs::create_dir_all(&root).unwrap();
        db::add_root(&conn, root.to_str().unwrap()).unwrap();
        (tmp, conn, root)
    }

    fn add_doc(conn: &Connection, path: &Path, status: i64, error: Option<&str>) {
        conn.execute(
            "INSERT INTO docs(path, name, ext, size, mtime, status, error) VALUES (?1, 'x', 'pdf', 1, 1, ?2, ?3)",
            params![path.to_str().unwrap(), status, error],
        )
        .unwrap();
    }

    fn kind(conn: &Connection, p: &Path) -> Explain {
        explain(conn, p.to_str().unwrap()).unwrap()
    }

    #[test]
    fn explains_each_case() {
        let (tmp, conn, root) = setup();
        let write = |rel: &str| {
            let p = root.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"x").unwrap();
            p
        };

        let read = write("read.pdf");
        add_doc(&conn, &read, STATUS_OK, None);
        let e = kind(&conn, &read);
        assert_eq!((e.kind, e.how), ("indexed", Some("content")));

        let locked = write("locked.pdf");
        add_doc(&conn, &locked, STATUS_NAME_ONLY, Some(ENCRYPTED));
        let e = kind(&conn, &locked);
        assert_eq!((e.kind, e.how, e.category), ("indexed", Some("name_only"), Some("password")));

        let outside = tmp.path().join("elsewhere.txt");
        std::fs::write(&outside, b"x").unwrap();
        let e = kind(&conn, &outside);
        assert_eq!(e.kind, "outside");
        assert_eq!(e.folder.as_deref(), tmp.path().to_str());

        assert_eq!(kind(&conn, &root.join("gone.txt")).kind, "missing");

        let old = write("old/a.txt");
        db::set_excluded(&conn, root.join("old").to_str().unwrap(), true).unwrap();
        let e = kind(&conn, &old);
        assert_eq!(e.kind, "excluded");
        assert_eq!(e.folder.as_deref(), root.join("old").to_str());

        assert_eq!(kind(&conn, &write("node_modules/pkg/readme.md")).kind, "system");
        assert_eq!(kind(&conn, &write("~$draft.docx")).kind, "system");
        assert_eq!(kind(&conn, &write("App/GPUCache/data_1")).kind, "system");
        let e = kind(&conn, &write(".notes/plan.txt"));
        assert_eq!(e.kind, "hidden");
        assert_eq!(e.folder.as_deref(), root.join(".notes").to_str());

        std::fs::create_dir_all(root.join("proj/.git")).unwrap();
        std::fs::write(root.join("proj/.gitignore"), "dist/\n").unwrap();
        let e = kind(&conn, &write("proj/dist/out/app.txt"));
        assert_eq!(e.kind, "gitignored");
        assert_eq!(e.folder.as_deref(), root.join("proj").join("dist").to_str());

        assert_eq!(kind(&conn, &write("proj/src/new.txt")).kind, "not_yet_seen");
        assert_eq!(kind(&conn, &root.join("proj")).kind, "folder");
    }

    #[test]
    fn offline_root_is_named() {
        let (tmp, conn, _) = setup();
        let gone = tmp.path().join("usb");
        db::add_root(&conn, gone.to_str().unwrap()).unwrap();
        let e = kind(&conn, &gone.join("photo.jpg"));
        assert_eq!(e.kind, "offline_root");
        assert_eq!(e.folder.as_deref(), gone.to_str());
    }

    #[test]
    fn categories_are_plain() {
        assert_eq!(category(3, Some(CLOUD_ONLY)), "cloud");
        assert_eq!(category(3, Some(ENCRYPTED)), "password");
        assert_eq!(category(3, Some(BINARY)), "binary");
        assert_eq!(category(2, Some("file too large (999 bytes)")), "too_large");
        assert_eq!(category(2, Some("timed out after 90s")), "timeout");
        assert_eq!(category(2, Some("Access is denied. (os error 5)")), "access");
        assert_eq!(category(2, Some("parser crashed")), "damaged");
        assert_eq!(category(2, Some("invalid zip archive")), "damaged");
    }

    #[test]
    fn problems_are_listed_counted_and_retried() {
        let (_tmp, conn, root) = setup();
        add_doc(&conn, &root.join("a.pdf"), STATUS_FAILED, Some("timed out after 90s"));
        add_doc(&conn, &root.join("b.pdf"), STATUS_NAME_ONLY, Some(CLOUD_ONLY));
        add_doc(&conn, &root.join("c.pdf"), STATUS_NAME_ONLY, None);
        add_doc(&conn, &root.join("d.pdf"), STATUS_OK, None);
        let p = problems(&conn, 10, 0).unwrap();
        assert_eq!(p.total, 2);
        assert_eq!(p.items[0].status, STATUS_FAILED, "failures first");
        assert_eq!(p.counts.get("timeout"), Some(&1));
        assert_eq!(p.counts.get("cloud"), Some(&1));
        assert_eq!(retry(&conn, Some(root.join("a.pdf").to_str().unwrap())).unwrap(), 1);
        assert_eq!(retry(&conn, None).unwrap(), 1);
        assert_eq!(problems(&conn, 10, 0).unwrap().total, 0);
    }
}
