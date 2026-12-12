use crate::query::{group_for, Group, Query};
use crate::text::{find_matches, fts_phrase, fts_query, fts_query_with, snippet};
use anyhow::Result;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize)]
pub struct Hit {
    pub doc_id: i64,
    pub path: String,
    pub name: String,
    pub ext: String,
    pub group: Group,
    pub size: i64,
    pub mtime: i64,
    pub score: f64,
    pub chunk: Option<i64>,
    pub loc: Option<u32>,
    pub snippet: String,
    pub ranges: Vec<(usize, usize)>,
    pub matched_name: bool,
    pub matched_text: bool,
    pub matched_meaning: bool,
    pub matched_image: bool,
}

pub type Ranked = Vec<(i64, Option<i64>)>;

/// Pictures that match the words by content, best first, each with its lift:
/// how far its similarity with the words rises above its similarity with
/// words about nothing in particular (see [`crate::photos`]).
pub type Looks = Vec<(i64, f32)>;

/// A picture found by content alone, for words that also find documents or
/// names, must stand out this much: the words were most likely about the
/// writing, and a photo that only resembles them is noise.
pub const STRONG_LOOK: f32 = 0.06;

const RRF_K: f64 = 60.0;

pub fn keyword_text(conn: &Connection, fts: &str, depth: i64) -> Result<Ranked> {
    let mut st = conn.prepare_cached(
        // Ranked inside FTS first, joined after: joined before the sort,
        // SQLite looks up every matching passage (3.5 times slower for a
        // word found in 40,000 passages).
        "SELECT c.doc_id, c.id FROM (SELECT rowid AS r, bm25(fts) AS s FROM fts WHERE fts MATCH ?1 ORDER BY s LIMIT ?2) f \
         JOIN chunks c ON c.id = f.r ORDER BY f.s",
    )?;
    let rows = st.query_map(params![fts, depth], |r| Ok((r.get::<_, i64>(0)?, Some(r.get::<_, i64>(1)?))))?;
    let mut out: Ranked = Vec::new();
    let mut seen = HashSet::new();
    for r in rows {
        let (d, c) = r?;
        if seen.insert(d) {
            out.push((d, c));
        }
    }
    Ok(out)
}

pub fn keyword_name(conn: &Connection, fts: &str, depth: i64) -> Result<Ranked> {
    let mut st = conn.prepare_cached("SELECT rowid FROM fts_name WHERE fts_name MATCH ?1 ORDER BY bm25(fts_name) LIMIT ?2")?;
    let rows = st.query_map(params![fts, depth], |r| Ok((r.get::<_, i64>(0)?, None)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn doc_set(list: &Ranked) -> HashSet<i64> {
    list.iter().map(|(d, _)| *d).collect()
}

/// Reciprocal rank fusion: robust way to merge lists whose scores are not
/// comparable (bm25 on names, bm25 on text, cosine on meaning).
pub fn fuse(lists: &[(f64, &Ranked)]) -> Vec<(i64, f64, Option<i64>, u8)> {
    let mut acc: HashMap<i64, (f64, Option<i64>, u8)> = HashMap::new();
    for (li, (weight, list)) in lists.iter().enumerate() {
        for (rank, (doc, chunk)) in list.iter().enumerate() {
            let e = acc.entry(*doc).or_insert((0.0, None, 0));
            e.0 += weight / (RRF_K + rank as f64 + 1.0);
            if e.1.is_none() {
                e.1 = *chunk;
            }
            e.2 |= 1 << li;
        }
    }
    let mut v: Vec<_> = acc.into_iter().map(|(d, (s, c, m))| (d, s, c, m)).collect();
    v.sort_by(|a, b| b.1.total_cmp(&a.1));
    v
}

struct DocRow {
    path: String,
    name: String,
    ext: String,
    size: i64,
    mtime: i64,
    ctime: i64,
}

fn doc_row(conn: &Connection, doc: i64) -> Option<DocRow> {
    let mut st = conn.prepare_cached("SELECT path, name, ext, size, mtime, coalesce(ctime, 0) FROM docs WHERE id = ?1").ok()?;
    st.query_row(params![doc], |r| {
        Ok(DocRow { path: r.get(0)?, name: r.get(1)?, ext: r.get(2)?, size: r.get(3)?, mtime: r.get(4)?, ctime: r.get(5)? })
    })
    .ok()
}

fn resolve(conn: &Connection, q: &Query) -> Result<Query> {
    let mut r = q.clone();
    if r.uses_library() && r.allowed.is_none() && r.denied.is_none() {
        (r.allowed, r.denied) = crate::library::resolve(conn, q)?;
    }
    r.not = r.not.iter().map(|n| resolve(conn, n)).collect::<Result<_>>()?;
    r.any = r.any.iter().map(|b| resolve(conn, b)).collect::<Result<_>>()?;
    Ok(r)
}

pub fn search(conn: &Connection, q: &Query, limit: usize, semantic: Option<&Ranked>, photos: Option<&Looks>) -> Result<Vec<Hit>> {
    let q = resolve(conn, q)?;
    if q.any.is_empty() {
        return search_one(conn, &q, limit, semantic, photos);
    }
    let mut best: HashMap<i64, Hit> = HashMap::new();
    for b in &q.any {
        for h in search_one(conn, b, limit, semantic, photos)? {
            match best.get(&h.doc_id) {
                Some(k) if k.score >= h.score => {}
                _ => {
                    best.insert(h.doc_id, h);
                }
            }
        }
    }
    let mut hits: Vec<Hit> = best.into_values().collect();
    hits.sort_by(|a, b| b.score.total_cmp(&a.score).then(b.mtime.cmp(&a.mtime)));
    hits.truncate(limit);
    Ok(hits)
}

fn search_one(conn: &Connection, q: &Query, limit: usize, semantic: Option<&Ranked>, photos: Option<&Looks>) -> Result<Vec<Hit>> {
    if q.is_empty() {
        return recent(conn, q, limit);
    }
    let depth: i64 = if q.has_filters() || !q.exclude.is_empty() || !q.phrases.is_empty() { 4000 } else { 300 };
    let words = q.highlight_words();
    let all = |s: &str| -> Option<String> { fts_query(s) };

    let text_words = {
        let mut t = q.text.clone();
        for c in q.content.iter().chain(&q.phrases) {
            t.push(' ');
            t.push_str(c);
        }
        t
    };
    let name_words = {
        let mut t = q.text.clone();
        for c in q.name.iter().chain(&q.phrases) {
            t.push(' ');
            t.push_str(c);
        }
        t
    };
    // Whole words first. The last word is read as a prefix only when it
    // finds nothing whole: someone typing "invo" gets the invoice, someone
    // who typed "cat" does not get every "category".
    let whole = |s: &str| -> Option<String> { fts_query_with(s, false) };
    let lexical = |q: Option<String>, name: bool| -> Result<Ranked> {
        Ok(match q {
            Some(f) if name => keyword_name(conn, &f, depth)?,
            Some(f) => keyword_text(conn, &f, depth)?,
            None => Vec::new(),
        })
    };
    let (mut names, mut texts) = (lexical(whole(&name_words), true)?, lexical(whole(&text_words), false)?);
    if names.is_empty() && texts.is_empty() {
        names = lexical(all(&name_words), true)?;
        texts = lexical(all(&text_words), false)?;
    }

    let need_name: Option<HashSet<i64>> = match q.name.is_empty() {
        true => None,
        false => Some(all(&q.name.join(" ")).map(|f| keyword_name(conn, &f, 100_000)).transpose()?.map(|l| doc_set(&l)).unwrap_or_default()),
    };
    let need_text: Option<HashSet<i64>> = match q.content.is_empty() {
        true => None,
        false => {
            let phrases: Vec<String> = q.content.iter().filter_map(|c| fts_phrase(c, true)).collect();
            match phrases.is_empty() {
                true => Some(HashSet::new()),
                false => Some(doc_set(&keyword_text(conn, &phrases.join(" AND "), 100_000)?)),
            }
        }
    };
    let mut need_phrase: Option<HashSet<i64>> = None;
    for p in &q.phrases {
        let mut found = HashSet::new();
        if let Some(f) = fts_phrase(p, false) {
            found.extend(doc_set(&keyword_name(conn, &f, 100_000)?));
            found.extend(doc_set(&keyword_text(conn, &f, 100_000)?));
        }
        need_phrase = Some(match need_phrase {
            Some(s) => s.intersection(&found).copied().collect(),
            None => found,
        });
    }
    let mut excluded: HashSet<i64> = HashSet::new();
    for w in &q.exclude {
        // Whole words only: "-draft" must not hide files that say "drafting".
        if let Some(f) = fts_phrase(w, false) {
            excluded.extend(doc_set(&keyword_name(conn, &f, 100_000)?));
            excluded.extend(doc_set(&keyword_text(conn, &f, 100_000)?));
        }
    }
    excluded.extend(negated_docs(conn, q)?);

    let empty = Vec::new();
    let sem = if q.text.trim().is_empty() { &empty } else { semantic.unwrap_or(&empty) };
    // Pictures by content: when the words already find writing, only the
    // pictures that clearly show them.
    // A word merely used inside some document is not enough: "mountain" in a
    // travel plan must not hide the photos of mountains.
    let found_writing = !names.is_empty() || !sem.is_empty();
    let pics: Ranked = match (q.text.trim().is_empty(), photos) {
        (false, Some(p)) => p.iter().filter(|(_, lift)| !found_writing || *lift >= STRONG_LOOK).map(|(d, _)| (*d, None)).collect(),
        _ => Vec::new(),
    };
    let fused = fuse(&[(1.5, &names), (1.2, &texts), (0.8, sem), (0.8, &pics)]);

    let prose = reads_as_prose(q);
    // With the nudges below a file can overtake those a little above it, so
    // a few more are looked at than are kept.
    let pool = if prose { limit * 3 + 10 } else { limit };
    let mut kept = Vec::new();
    for (doc, score, chunk, mask) in fused {
        if kept.len() >= pool {
            break;
        }
        if excluded.contains(&doc)
            || need_name.as_ref().is_some_and(|s| !s.contains(&doc))
            || need_text.as_ref().is_some_and(|s| !s.contains(&doc))
            || need_phrase.as_ref().is_some_and(|s| !s.contains(&doc))
        {
            continue;
        }
        let Some(row) = doc_row(conn, doc) else { continue };
        if !q.accepts(&row.path, &row.ext, row.size, row.mtime, row.ctime) {
            continue;
        }
        let score = if prose { score * kind_weight(&row.ext) * place_weight(&row.path) } else { score };
        kept.push((doc, row, score, chunk, mask));
    }
    kept.sort_by(|a, b| b.2.total_cmp(&a.2));
    kept.truncate(limit);
    kept.into_iter().map(|(doc, row, score, chunk, mask)| make_hit(conn, doc, row, score, chunk, mask, &words)).collect()
}

const PROSE_EXT: &[&str] = &["pdf", "docx", "doc", "odt", "rtf", "md", "txt", "pptx", "ppt", "odp", "epub"];
const CODE_EXT: &[&str] = &["js", "mjs", "cjs", "ts", "json", "py", "xml", "csv", "log", "ldb", "yml", "yaml", "toml", "ini", "rs", "java", "c", "cpp", "h", "cs", "go", "rb", "php", "sql"];

/// Words someone would say, not code: no filter on the kind of file, and no
/// identifiers (dots, underscores, camelCase).
fn reads_as_prose(q: &Query) -> bool {
    if !q.exts.is_empty() || !q.groups.is_empty() || q.text.trim().is_empty() {
        return false;
    }
    q.text.split_whitespace().all(|w| {
        let camel = w.chars().zip(w.chars().skip(1)).any(|(a, b)| a.is_lowercase() && b.is_uppercase());
        !camel && !w.contains(['.', '_', '(', ')', '/', '\\', ':', '=', '{', '}'])
    })
}

/// Documents people write over code and data that merely contain the words.
fn kind_weight(ext: &str) -> f64 {
    let e = ext.to_ascii_lowercase();
    if PROSE_EXT.contains(&e.as_str()) {
        1.15
    } else if CODE_EXT.contains(&e.as_str()) {
        0.9
    } else {
        1.0
    }
}

/// The person's own folders over the folders of apps and tools.
fn place_weight(path: &str) -> f64 {
    let mut own = false;
    for c in std::path::Path::new(path).components() {
        let c = c.as_os_str().to_string_lossy().to_lowercase();
        match c.as_str() {
            "appdata" | "application data" | "application support" | "program files" | "program files (x86)" | "programdata"
            | "node_modules" | "site-packages" => return 0.95,
            "documents" | "desktop" | "downloads" | "my documents" => own = true,
            _ => {}
        }
    }
    if own {
        1.08
    } else {
        1.0
    }
}

fn negated_docs(conn: &Connection, q: &Query) -> Result<HashSet<i64>> {
    let mut out = HashSet::new();
    for n in &q.not {
        if let Some(f) = (!n.name.is_empty()).then(|| fts_query_with(&n.name.join(" "), false)).flatten() {
            out.extend(doc_set(&keyword_name(conn, &f, 100_000)?));
        }
        let phrases: Vec<String> = n.content.iter().filter_map(|c| fts_phrase(c, false)).collect();
        if !phrases.is_empty() {
            out.extend(doc_set(&keyword_text(conn, &phrases.join(" AND "), 100_000)?));
        }
    }
    Ok(out)
}

fn make_hit(conn: &Connection, doc: i64, row: DocRow, score: f64, chunk: Option<i64>, mask: u8, words: &str) -> Result<Hit> {
    let mut chunk_st = conn.prepare_cached("SELECT text, loc FROM chunks WHERE id = ?1")?;
    let mut first_st = conn.prepare_cached("SELECT text, loc FROM chunks WHERE doc_id = ?1 ORDER BY ord LIMIT 1")?;
    let passage: Option<(String, Option<u32>)> = match chunk {
        Some(c) => chunk_st.query_row(params![c], |r| Ok((r.get(0)?, r.get(1)?))).ok(),
        None => first_st.query_row(params![doc], |r| Ok((r.get(0)?, r.get(1)?))).ok(),
    };
    let (snip, ranges, loc) = match passage {
        Some((t, loc)) => {
            let (s, r) = snippet(&t, words, 220);
            (s, r, loc)
        }
        None => (String::new(), Vec::new(), None),
    };
    Ok(Hit {
        doc_id: doc,
        group: group_for(&row.ext),
        path: row.path,
        name: row.name,
        ext: row.ext,
        size: row.size,
        mtime: row.mtime,
        score,
        chunk,
        loc,
        snippet: snip,
        ranges,
        matched_name: mask & 1 != 0,
        matched_text: mask & 2 != 0,
        matched_meaning: mask & 4 != 0,
        matched_image: mask & 8 != 0,
    })
}

pub fn by_paths(conn: &Connection, paths: &[String]) -> Result<Vec<Hit>> {
    let mut st = conn.prepare_cached("SELECT id FROM docs WHERE path = ?1")?;
    let mut hits = Vec::new();
    for p in paths {
        let Ok(doc) = st.query_row(params![p], |r| r.get::<_, i64>(0)) else { continue };
        let Some(row) = doc_row(conn, doc) else { continue };
        hits.push(make_hit(conn, doc, row, 0.0, None, 0, "")?);
    }
    Ok(hits)
}

/// Files close to the file `doc`: by meaning for writing, by look for
/// pictures. The lists come from the meaning and photo models; either may be
/// empty. The file itself and copies of it (the same words, give or take a
/// few) are left out: they are duplicates, not related files.
pub fn similar(conn: &Connection, doc: i64, meaning: &Ranked, looks: &Ranked, limit: usize) -> Result<Vec<Hit>> {
    let none = Vec::new();
    let fused = fuse(&[(1.0, &none), (1.0, &none), (1.0, meaning), (1.0, looks)]);
    let mut kept = vec![words_of(conn, doc)?];
    let mut hits = Vec::new();
    for (d, score, chunk, mask) in fused {
        if hits.len() >= limit {
            break;
        }
        if d == doc {
            continue;
        }
        let words = words_of(conn, d)?;
        if kept.iter().any(|k| jaccard(k, &words) >= COPY_WORDS) {
            continue;
        }
        kept.push(words);
        let Some(row) = doc_row(conn, d) else { continue };
        hits.push(make_hit(conn, d, row, score, chunk, mask, "")?);
    }
    Ok(hits)
}

const COPY_WORDS: f64 = 0.9;

fn words_of(conn: &Connection, doc: i64) -> Result<HashSet<String>> {
    let mut st = conn.prepare_cached("SELECT text FROM chunks WHERE doc_id = ?1")?;
    let mut out = HashSet::new();
    for t in st.query_map(params![doc], |r| r.get::<_, String>(0))? {
        out.extend(t?.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase));
    }
    Ok(out)
}

fn jaccard(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let inter = a.intersection(b).count();
    inter as f64 / (a.len() + b.len() - inter) as f64
}

fn recent(conn: &Connection, q: &Query, limit: usize) -> Result<Vec<Hit>> {
    let excluded = negated_docs(conn, q)?;
    let mut st = conn.prepare_cached("SELECT id, path, name, ext, size, mtime, coalesce(ctime, 0) FROM docs ORDER BY mtime DESC")?;
    let mut rows = st.query([])?;
    let mut hits = Vec::new();
    while let Some(r) = rows.next()? {
        let (id, path, name, ext, size, mtime, ctime): (i64, String, String, String, i64, i64, i64) =
            (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?);
        if !q.accepts(&path, &ext, size, mtime, ctime) || excluded.contains(&id) {
            continue;
        }
        hits.push(Hit {
            doc_id: id,
            group: group_for(&ext),
            path,
            name,
            ext,
            size,
            mtime,
            score: 0.0,
            chunk: None,
            loc: None,
            snippet: String::new(),
            ranges: Vec::new(),
            matched_name: false,
            matched_text: false,
            matched_meaning: false,
            matched_image: false,
        });
        if hits.len() >= limit {
            break;
        }
    }
    Ok(hits)
}

#[derive(Debug, Clone, Serialize)]
pub struct Passage {
    pub chunk: i64,
    pub loc: Option<u32>,
    pub text: String,
    pub ranges: Vec<(usize, usize)>,
    pub ocr: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Preview {
    pub doc_id: i64,
    pub path: String,
    pub name: String,
    pub ext: String,
    pub group: Group,
    pub size: i64,
    pub mtime: i64,
    /// 1 = text read, 2 = could not be read, 3 = name only, 0 = not yet read.
    /// For 3, `error` says why when Tansu chose not to read the file
    /// (db::CLOUD_ONLY, db::BINARY); it is empty for types it cannot read.
    pub status: i64,
    pub error: Option<String>,
    pub passages: Vec<Passage>,
    pub focus: Option<usize>,
    pub total: i64,
    pub pages: Option<u32>,
    pub skipped: i64,
    pub ocr: bool,
    pub ocr_pages: Vec<u32>,
}

const PREVIEW_CHUNKS: i64 = 40;

pub fn tidy(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    let mut out = String::with_capacity(text.len());
    for (i, line) in lines.iter().enumerate() {
        let line = line.trim_start();
        if i > 0 {
            let prev = lines[i - 1].trim_end();
            let ends_sentence = prev.ends_with(['.', '!', '?', ':', ';', '。', '！', '？', '：', '»', '"', '”', ')']);
            let starts_lower = line.chars().next().is_some_and(|c| c.is_lowercase());
            let hyphen = prev.ends_with('-') && starts_lower;
            if hyphen {
            } else if !ends_sentence && starts_lower {
                out.push(' ');
            } else {
                out.push('\n');
            }
        }
        out.push_str(line);
    }
    out
}

pub fn preview(conn: &Connection, doc: i64, q: &Query, chunk: Option<i64>) -> Result<Preview> {
    let (path, name, ext, size, mtime, status, error): (String, String, String, i64, i64, i64, Option<String>) = conn
        .query_row("SELECT path, name, ext, size, mtime, status, error FROM docs WHERE id = ?1", params![doc], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?))
        })?;
    let (total, pages, ocr_chunks): (i64, Option<u32>, i64) = conn.query_row(
        "SELECT COUNT(*), MAX(loc), COALESCE(SUM(ocr), 0) FROM chunks WHERE doc_id = ?1",
        params![doc],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let ocr_pages: Vec<u32> = if ocr_chunks > 0 {
        let mut st = conn.prepare_cached("SELECT DISTINCT loc FROM chunks WHERE doc_id = ?1 AND ocr = 1 AND loc IS NOT NULL ORDER BY loc")?;
        let rows = st.query_map(params![doc], |r| r.get::<_, u32>(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    } else {
        Vec::new()
    };
    // Text in a picture is always OCR, also in indexes made before chunks
    // recorded it.
    let ocr = ocr_chunks > 0 || (total > 0 && matches!(crate::extract::kind_for(&ext), Some(crate::extract::Kind::Image)));

    let words = q.highlight_words();
    let mut target: Option<i64> = None;
    if let Some(c) = chunk {
        target = conn.query_row("SELECT ord FROM chunks WHERE id = ?1 AND doc_id = ?2", params![c, doc], |r| r.get(0)).ok();
    }
    if target.is_none() {
        if let Some(f) = fts_query(&words) {
            target = conn
                .query_row(
                    "SELECT MIN(c.ord) FROM fts JOIN chunks c ON c.id = fts.rowid WHERE fts MATCH ?1 AND c.doc_id = ?2",
                    params![f, doc],
                    |r| r.get::<_, Option<i64>>(0),
                )
                .ok()
                .flatten();
        }
    }
    let start = match target {
        Some(t) if total > PREVIEW_CHUNKS => (t - 4).clamp(0, total - PREVIEW_CHUNKS),
        _ => 0,
    };
    let mut st = conn.prepare_cached("SELECT id, ord, loc, text, ocr FROM chunks WHERE doc_id = ?1 ORDER BY ord LIMIT ?2 OFFSET ?3")?;
    let rows = st.query_map(params![doc, PREVIEW_CHUNKS, start], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<u32>>(2)?, r.get::<_, String>(3)?, r.get::<_, bool>(4)?))
    })?;
    let mut passages = Vec::new();
    let mut focus = None;
    let prose = !matches!(group_for(&ext), Group::Code);
    for r in rows {
        let (id, ord, loc, text, chunk_ocr) = r?;
        let text = if prose { tidy(&text) } else { text };
        let ranges = find_matches(&text, &words);
        if focus.is_none() && (Some(ord) == target || (target.is_none() && !ranges.is_empty())) {
            focus = Some(passages.len());
        }
        passages.push(Passage { chunk: id, loc, text, ranges, ocr: chunk_ocr || (ocr && ocr_chunks == 0) });
    }
    Ok(Preview {
        doc_id: doc,
        group: group_for(&ext),
        path,
        name,
        ext,
        size,
        mtime,
        status,
        error,
        passages,
        focus,
        total,
        pages,
        skipped: start,
        ocr,
        ocr_pages,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct Stats {
    pub roots: Vec<String>,
    pub excluded: Vec<String>,
    pub docs: i64,
    pub with_text: i64,
    pub name_only: i64,
    pub failed: i64,
    pub chunks: i64,
    pub embedded: i64,
    pub offline_roots: Vec<String>,
}

pub fn stats(conn: &Connection) -> Result<Stats> {
    let count = |sql: &str| -> rusqlite::Result<i64> { conn.query_row(sql, [], |r| r.get(0)) };
    Ok(Stats {
        roots: crate::db::roots(conn)?,
        excluded: crate::db::excluded(conn)?,
        docs: count("SELECT COUNT(*) FROM docs")?,
        with_text: count("SELECT COUNT(*) FROM docs WHERE status = 1")?,
        name_only: count("SELECT COUNT(*) FROM docs WHERE status = 3")?,
        failed: count("SELECT COUNT(*) FROM docs WHERE status = 2")?,
        chunks: count("SELECT COUNT(*) FROM chunks")?,
        embedded: count("SELECT COUNT(*) FROM chunks WHERE vec IS NOT NULL")?,
        offline_roots: crate::db::offline_roots(conn)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prose_nudges_only_for_natural_queries() {
        let q = |s: &str| crate::query::parse(s, 0);
        assert!(reads_as_prose(&q("quantum physics")));
        for code in ["evolve_state", "QuantumRegister", "arxiv.org", "ext:js quantum", "type:code quantum"] {
            assert!(!reads_as_prose(&q(code)), "{code}");
        }
        assert!(kind_weight("pdf") > kind_weight("txt") - 0.01 && kind_weight("docx") > kind_weight("js"));
        assert!(place_weight(r"C:\Users\ana\Documents\PHY1007\notes.pdf") > place_weight(r"C:\Users\ana\Zotero\translators\arXiv.js"));
        assert!(place_weight(r"C:\Users\ana\Zotero\x.js") > place_weight(r"C:\Users\ana\AppData\Roaming\x\y.json"));
    }
    use crate::text::fts_prepare;

    fn db_with(docs: &[(&str, &str)]) -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.db")).unwrap();
        for (i, (name, text)) in docs.iter().enumerate() {
            let id = i as i64 + 1;
            conn.execute(
                "INSERT INTO docs(id, path, name, ext, size, mtime, status) VALUES (?1, ?2, ?3, 'txt', 1, 1, 1)",
                params![id, format!("/d/{name}"), name],
            )
            .unwrap();
            conn.execute("INSERT INTO fts_name(rowid, name) VALUES (?1, ?2)", params![id, fts_prepare(name)]).unwrap();
            conn.execute("INSERT INTO chunks(id, doc_id, ord, text) VALUES (?1, ?1, 0, ?2)", params![id, text]).unwrap();
            conn.execute("INSERT INTO fts(rowid, body) VALUES (?1, ?2)", params![id, fts_prepare(text)]).unwrap();
        }
        (dir, conn)
    }

    fn names(conn: &Connection, query: &str) -> Vec<String> {
        let mut v: Vec<String> = search(conn, &crate::parse_query(query, 0), 50, None, None).unwrap().into_iter().map(|h| h.name).collect();
        v.sort();
        v
    }

    #[test]
    fn query_language() {
        let (_d, conn) = db_with(&[
            ("annual report.txt", "net margin rose this year"),
            ("report draft.txt", "the margin was net of tax"),
            ("invoice 12.txt", "amount due"),
            ("receipt.txt", "amount paid"),
        ]);
        conn.execute("UPDATE docs SET path = '/archive/receipt.txt', ctime = 86400 * 400 WHERE id = 4", []).unwrap();
        assert_eq!(names(&conn, "invoice | receipt"), ["invoice 12.txt", "receipt.txt"]);
        assert_eq!(names(&conn, "invoice OR receipt -in:archive"), ["invoice 12.txt"]);
        assert_eq!(names(&conn, "(due | paid) amount"), ["invoice 12.txt", "receipt.txt"]);
        assert_eq!(names(&conn, "(due | paid) amount -in:archive"), ["invoice 12.txt"]);
        assert_eq!(names(&conn, "\"net margin\""), ["annual report.txt"]);
        assert_eq!(names(&conn, "\"report draft\""), ["report draft.txt"]);
        assert_eq!(names(&conn, "margin -\"net margin\""), ["report draft.txt"]);
        assert_eq!(names(&conn, "report -name:draft"), ["annual report.txt"]);
        assert_eq!(names(&conn, "margin -content:\"net of\""), ["annual report.txt"]);
        assert_eq!(names(&conn, "amount -ext:txt"), Vec::<String>::new());
        assert_eq!(names(&conn, "created:1971"), ["receipt.txt"]);
        assert_eq!(names(&conn, "-created:1971 -name:report"), ["invoice 12.txt"]);
        assert_eq!(names(&conn, "in:archive | name:invoice"), ["invoice 12.txt", "receipt.txt"]);
    }

    #[test]
    fn preview_says_which_pages_were_ocr() {
        let (_d, conn) = db_with(&[("plain.txt", "typed text"), ("scan.pdf", "page one")]);
        let q = crate::parse_query("text", 0);
        let p = preview(&conn, 1, &q, None).unwrap();
        assert!(!p.ocr && p.ocr_pages.is_empty() && !p.passages[0].ocr);
        conn.execute("UPDATE chunks SET loc = 1 WHERE doc_id = 2", []).unwrap();
        conn.execute("INSERT INTO chunks(id, doc_id, ord, loc, text, ocr) VALUES (9, 2, 1, 2, 'page two', 1)", []).unwrap();
        let p = preview(&conn, 2, &q, None).unwrap();
        assert!(p.ocr);
        assert_eq!(p.ocr_pages, [2]);
        assert_eq!(p.passages.iter().map(|x| x.ocr).collect::<Vec<_>>(), [false, true]);
    }

    #[test]
    fn exclusions_are_whole_words() {
        let (_d, conn) = db_with(&[("a.txt", "report draft"), ("b.txt", "report drafting notes"), ("c.txt", "report final")]);
        assert_eq!(names(&conn, "report -draft"), ["b.txt", "c.txt"]);
    }

    #[test]
    fn content_is_a_phrase() {
        let (_d, conn) = db_with(&[("a.txt", "the net margin rose"), ("b.txt", "margin of the net"), ("c.txt", "gross margin")]);
        assert_eq!(names(&conn, r#"content:"net margin""#), ["a.txt"]);
    }

    #[test]
    fn pictures_that_only_resemble_the_words_stay_out() {
        let (_d, conn) = db_with(&[("Invoice 0412.txt", "invoice for services"), ("Timeline 1.png", ""), ("beach.jpg", "")]);
        let q = crate::parse_query("invoice", 0);
        let looks: Looks = vec![(2, 0.03), (3, STRONG_LOOK + 0.01)];
        let got: Vec<String> = search(&conn, &q, 10, None, Some(&looks)).unwrap().into_iter().map(|h| h.name).collect();
        assert_eq!(got, ["Invoice 0412.txt", "beach.jpg"]);
        let q = crate::parse_query("sunset", 0);
        let got: Vec<String> = search(&conn, &q, 10, None, Some(&looks)).unwrap().into_iter().map(|h| h.name).collect();
        assert_eq!(got, ["Timeline 1.png", "beach.jpg"]);
    }

    #[test]
    fn a_word_inside_a_document_does_not_hide_photos() {
        let (_d, conn) = db_with(&[("Holiday plans.txt", "a few days in the mountains"), ("IMG_1.jpg", "")]);
        let q = crate::parse_query("mountains", 0);
        let looks: Looks = vec![(2, 0.03)];
        let got: Vec<String> = search(&conn, &q, 10, None, Some(&looks)).unwrap().into_iter().map(|h| h.name).collect();
        assert_eq!(got, ["Holiday plans.txt", "IMG_1.jpg"]);
    }

    #[test]
    fn the_last_word_is_a_prefix_only_when_nothing_matches_whole() {
        let (_d, conn) = db_with(&[("a.txt", "the cat sat"), ("b.txt", "category totals")]);
        assert_eq!(names(&conn, "cat"), ["a.txt"]);
        assert_eq!(names(&conn, "categ"), ["b.txt"]);
        assert_eq!(names(&conn, "ca"), ["a.txt", "b.txt"]);
    }

    #[test]
    fn similar_leaves_out_the_file_and_copies() {
        let (_d, conn) = db_with(&[
            ("lease.txt", "the tenant pays the rent on the first day of each month"),
            ("lease copy.txt", "the tenant pays the rent on the first day of each month"),
            ("renewal.txt", "the lease is renewed for one year and the rent rises"),
            ("renewal draft.txt", "the lease is renewed for one year and the rent rises"),
        ]);
        let meaning: Ranked = vec![(1, None), (2, None), (3, None), (4, None)];
        let got: Vec<String> = similar(&conn, 1, &meaning, &Vec::new(), 10).unwrap().into_iter().map(|h| h.name).collect();
        assert_eq!(got, ["renewal.txt"]);
    }
}
