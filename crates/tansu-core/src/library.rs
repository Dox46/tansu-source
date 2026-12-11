//! What the person adds to their files: tags, a rating, when a file was last
//! opened from Tansu. Kept in `library.db` beside the index, attached to every
//! connection as `lib`, so rebuilding the index never loses it. Rows are keyed
//! by path: they follow a file through re-indexing, renames and moves seen
//! by the live watch ([`move_path`]), and are removed with it when it is
//! deleted or its folder excluded.

use anyhow::{anyhow, Result};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS lib.tags(
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  added INTEGER NOT NULL,
  PRIMARY KEY(path, kind, label)
);
CREATE INDEX IF NOT EXISTS lib.tags_label ON tags(label);
CREATE TABLE IF NOT EXISTS lib.tag_colors(
  label TEXT PRIMARY KEY COLLATE NOCASE,
  color TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lib.files(
  path TEXT PRIMARY KEY,
  rating INTEGER NOT NULL DEFAULT 0,
  opened_at INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);
"#;

pub const KINDS: &[&str] = &["topic", "project", "method", "application", "person", "other"];
pub const MAX_LABEL: usize = 60;
pub const MAX_NOTE: usize = 4000;
pub const COLORS: &[&str] = &["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown"];
const WITH_COLOR: &str = "LEFT JOIN lib.tag_colors c ON c.label = t.label";

pub fn attach(conn: &Connection, index: &Path) -> Result<()> {
    let file = index.with_file_name("library.db");
    conn.execute("ATTACH DATABASE ?1 AS lib", params![file.to_string_lossy()])?;
    conn.execute_batch("PRAGMA lib.journal_mode=WAL; PRAGMA lib.synchronous=NORMAL;")?;
    conn.execute_batch(SCHEMA)?;
    let has_note: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('files', 'lib') WHERE name = 'note'")?
        .exists([])?;
    if !has_note {
        conn.execute_batch("ALTER TABLE lib.files ADD COLUMN note TEXT NOT NULL DEFAULT ''")?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Tag {
    pub kind: String,
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagCount {
    pub kind: String,
    pub label: String,
    pub count: i64,
    pub color: String,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct FileInfo {
    pub tags: Vec<Tag>,
    pub rating: i64,
    pub opened_at: i64,
    pub note: String,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct Brief {
    pub rating: i64,
    pub tags: Vec<Tag>,
}

fn kind_of(kind: &str) -> &'static str {
    let k = kind.trim().to_ascii_lowercase();
    KINDS.iter().find(|x| **x == k).copied().unwrap_or("other")
}

fn clean_label(label: &str) -> Result<String> {
    let l = label.split_whitespace().collect::<Vec<_>>().join(" ");
    let l: String = l.chars().filter(|c| !c.is_control() && *c != '"').take(MAX_LABEL).collect();
    if l.is_empty() {
        return Err(anyhow!("empty tag"));
    }
    Ok(l)
}

pub fn info(conn: &Connection, path: &str) -> Result<FileInfo> {
    let mut st = conn.prepare_cached(&format!(
        "SELECT t.kind, t.label, coalesce(c.color, '') FROM lib.tags t {WITH_COLOR} WHERE t.path = ?1 ORDER BY t.added, t.label"
    ))?;
    let tags = st
        .query_map(params![path], |r| Ok(Tag { kind: r.get(0)?, label: r.get(1)?, color: r.get(2)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let (rating, opened_at, note) = conn
        .query_row("SELECT rating, opened_at, note FROM lib.files WHERE path = ?1", params![path], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap_or((0, 0, String::new()));
    Ok(FileInfo { tags, rating, opened_at, note })
}

pub fn briefs(conn: &Connection, paths: &[String]) -> Result<HashMap<String, Brief>> {
    let mut out: HashMap<String, Brief> = HashMap::new();
    let mut tags = conn.prepare_cached(&format!(
        "SELECT t.kind, t.label, coalesce(c.color, '') FROM lib.tags t {WITH_COLOR} WHERE t.path = ?1 ORDER BY t.added, t.label"
    ))?;
    let mut rate = conn.prepare_cached("SELECT rating FROM lib.files WHERE path = ?1")?;
    for p in paths {
        let t = tags
            .query_map(params![p], |r| Ok(Tag { kind: r.get(0)?, label: r.get(1)?, color: r.get(2)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let rating: i64 = rate.query_row(params![p], |r| r.get(0)).unwrap_or(0);
        if rating > 0 || !t.is_empty() {
            out.insert(p.clone(), Brief { rating, tags: t });
        }
    }
    Ok(out)
}

pub fn rated_count(conn: &Connection, min: i64) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT count(*) FROM lib.files f JOIN docs d ON d.path = f.path WHERE f.rating >= ?1",
        params![min],
        |r| r.get(0),
    )?)
}

pub fn set_note(conn: &Connection, path: &str, note: &str) -> Result<()> {
    let n: String = note.trim().chars().take(MAX_NOTE).collect();
    conn.execute(
        "INSERT INTO lib.files(path, note) VALUES (?1, ?2) ON CONFLICT(path) DO UPDATE SET note = excluded.note",
        params![path, n],
    )?;
    Ok(())
}

pub fn add_tag(conn: &Connection, path: &str, kind: &str, label: &str, now: i64) -> Result<Tag> {
    let kind = kind_of(kind);
    let label = clean_label(label)?;
    let known: Option<String> = all_labels(conn)?.into_iter().find(|l| l.to_lowercase() == label.to_lowercase());
    let label = known.unwrap_or(label);
    conn.execute(
        "INSERT OR IGNORE INTO lib.tags(path, kind, label, added) VALUES (?1, ?2, ?3, ?4)",
        params![path, kind, label, now],
    )?;
    let color = color_of(conn, &label)?;
    Ok(Tag { kind: kind.to_owned(), label, color })
}

pub fn remove_tag(conn: &Connection, path: &str, kind: &str, label: &str) -> Result<()> {
    conn.execute("DELETE FROM lib.tags WHERE path = ?1 AND kind = ?2 AND label = ?3", params![path, kind, label])?;
    Ok(())
}

fn all_labels(conn: &Connection) -> Result<Vec<String>> {
    let mut st = conn.prepare_cached("SELECT DISTINCT label FROM lib.tags")?;
    let v = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(v)
}

pub fn list_tags(conn: &Connection) -> Result<Vec<TagCount>> {
    let mut st = conn.prepare_cached(
        "SELECT t.kind, t.label, count(*) AS n, coalesce(max(c.color), '') FROM lib.tags t JOIN docs d ON d.path = t.path \
         LEFT JOIN lib.tag_colors c ON c.label = t.label GROUP BY t.kind, t.label ORDER BY n DESC, t.label",
    )?;
    let v = st
        .query_map([], |r| Ok(TagCount { kind: r.get(0)?, label: r.get(1)?, count: r.get(2)?, color: r.get(3)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

fn color_of(conn: &Connection, label: &str) -> Result<String> {
    Ok(conn
        .query_row("SELECT color FROM lib.tag_colors WHERE label = ?1", params![label], |r| r.get(0))
        .unwrap_or_default())
}

/// Gives a tag (by label, any letter case, every kind) a colour; "" or "none" takes it away.
pub fn set_tag_color(conn: &Connection, label: &str, color: &str) -> Result<()> {
    let label = clean_label(label)?;
    let c = color.trim().to_ascii_lowercase();
    if c.is_empty() || c == "none" {
        conn.execute("DELETE FROM lib.tag_colors WHERE label = ?1", params![label])?;
        return Ok(());
    }
    if !COLORS.contains(&c.as_str()) {
        return Err(anyhow!("unknown colour {c}"));
    }
    conn.execute(
        "INSERT INTO lib.tag_colors(label, color) VALUES (?1, ?2) ON CONFLICT(label) DO UPDATE SET color = excluded.color",
        params![label, c],
    )?;
    Ok(())
}

pub fn set_rating(conn: &Connection, path: &str, rating: i64) -> Result<()> {
    let r = rating.clamp(0, 5);
    conn.execute(
        "INSERT INTO lib.files(path, rating) VALUES (?1, ?2) ON CONFLICT(path) DO UPDATE SET rating = excluded.rating",
        params![path, r],
    )?;
    Ok(())
}

pub fn mark_opened(conn: &Connection, path: &str, now: i64) -> Result<()> {
    conn.execute(
        "INSERT INTO lib.files(path, opened_at) VALUES (?1, ?2) ON CONFLICT(path) DO UPDATE SET opened_at = excluded.opened_at",
        params![path, now],
    )?;
    Ok(())
}

pub fn forget(conn: &Connection, path: &str) -> Result<()> {
    conn.execute("DELETE FROM lib.tags WHERE path = ?1", params![path])?;
    conn.execute("DELETE FROM lib.files WHERE path = ?1", params![path])?;
    Ok(())
}

/// Carries what is kept about a file, or about every file under a folder,
/// to its new path. What was kept at the new path is replaced.
pub fn move_path(conn: &Connection, from: &str, to: &str, folder: bool) -> Result<()> {
    if !folder {
        forget(conn, to)?;
        conn.execute("UPDATE lib.tags SET path = ?2 WHERE path = ?1", params![from, to])?;
        conn.execute("UPDATE lib.files SET path = ?2 WHERE path = ?1", params![from, to])?;
        return Ok(());
    }
    let sep = std::path::MAIN_SEPARATOR;
    let (from, to) = (format!("{from}{sep}"), format!("{to}{sep}"));
    for table in ["lib.tags", "lib.files"] {
        let mut st = conn.prepare(&format!("SELECT DISTINCT path FROM {table} WHERE substr(path, 1, length(?1)) = ?1"))?;
        let paths: Vec<String> = st.query_map(params![from], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        for p in paths {
            let new = format!("{to}{}", &p[from.len()..]);
            conn.execute(&format!("DELETE FROM {table} WHERE path = ?1"), params![new])?;
            conn.execute(&format!("UPDATE {table} SET path = ?2 WHERE path = ?1"), params![p, new])?;
        }
    }
    Ok(())
}

fn spellings(conn: &Connection, label: &str) -> Result<Vec<String>> {
    let low = label.to_lowercase();
    Ok(all_labels(conn)?.into_iter().filter(|l| l.to_lowercase() == low).collect())
}

/// Renames a tag on every file and every kind. When another tag already has
/// the new name, the two become one (merged); its colour is kept, or this
/// one's is taken if it had none. Returns the label now in use.
pub fn rename_tag(conn: &Connection, from: &str, to: &str) -> Result<String> {
    let to = clean_label(to)?;
    let old = spellings(conn, from)?;
    if old.is_empty() {
        return Err(anyhow!("no such tag"));
    }
    let same = to.to_lowercase() == from.trim().to_lowercase();
    let target = if same { to.clone() } else { spellings(conn, &to)?.into_iter().next().unwrap_or(to.clone()) };
    let color = color_of(conn, &old[0])?;
    for l in &old {
        if *l == target {
            continue;
        }
        conn.execute(
            "INSERT OR IGNORE INTO lib.tags(path, kind, label, added) SELECT path, kind, ?2, added FROM lib.tags WHERE label = ?1",
            params![l, target],
        )?;
        conn.execute("DELETE FROM lib.tags WHERE label = ?1", params![l])?;
    }
    if !same {
        conn.execute("DELETE FROM lib.tag_colors WHERE label = ?1", params![from.trim()])?;
        if !color.is_empty() && color_of(conn, &target)?.is_empty() {
            set_tag_color(conn, &target, &color)?;
        }
    }
    Ok(target)
}

/// Takes a tag off every file and forgets its colour.
pub fn delete_tag(conn: &Connection, label: &str) -> Result<()> {
    for l in spellings(conn, label)? {
        conn.execute("DELETE FROM lib.tags WHERE label = ?1", params![l])?;
    }
    conn.execute("DELETE FROM lib.tag_colors WHERE label = ?1", params![label.trim()])?;
    Ok(())
}

/// Everything the person added (tags, colours, ratings, notes), as JSON that
/// `import` reads back, on this computer or another.
pub fn export(conn: &Connection, now: i64) -> Result<serde_json::Value> {
    let mut st = conn.prepare("SELECT path, kind, label, added FROM lib.tags ORDER BY path, added, label")?;
    let tags = st
        .query_map([], |r| {
            Ok(serde_json::json!({ "path": r.get::<_, String>(0)?, "kind": r.get::<_, String>(1)?, "label": r.get::<_, String>(2)?, "added": r.get::<_, i64>(3)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut st = conn.prepare("SELECT label, color FROM lib.tag_colors ORDER BY label")?;
    let colors = st
        .query_map([], |r| Ok(serde_json::json!({ "label": r.get::<_, String>(0)?, "color": r.get::<_, String>(1)? })))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut st = conn.prepare("SELECT path, rating, note, opened_at FROM lib.files WHERE rating > 0 OR note <> '' OR opened_at > 0 ORDER BY path")?;
    let files = st
        .query_map([], |r| {
            Ok(serde_json::json!({ "path": r.get::<_, String>(0)?, "rating": r.get::<_, i64>(1)?, "note": r.get::<_, String>(2)?, "opened_at": r.get::<_, i64>(3)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(serde_json::json!({ "app": "tansu", "kind": "library", "version": 1, "exported_at": now, "tags": tags, "colors": colors, "files": files }))
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct Imported {
    pub tags: usize,
    pub files: usize,
}

/// Adds what an export holds to this library. Nothing here is erased: tags
/// are added, a colour, rating or note is taken only where there is none.
pub fn import(conn: &Connection, data: &serde_json::Value, now: i64) -> Result<Imported> {
    use serde_json::Value;
    if data.get("app").and_then(Value::as_str) != Some("tansu") || data.get("kind").and_then(Value::as_str) != Some("library") {
        return Err(anyhow!("not a Tansu library file"));
    }
    let list = |k: &str| data.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
    let mut out = Imported::default();
    for t in list("tags") {
        let (path, label) = (text(&t, "path"), text(&t, "label"));
        if path.is_empty() || clean_label(&label).is_err() {
            continue;
        }
        let before = info(conn, &path)?.tags.len();
        add_tag(conn, &path, &text(&t, "kind"), &label, t.get("added").and_then(Value::as_i64).unwrap_or(now))?;
        if info(conn, &path)?.tags.len() > before {
            out.tags += 1;
        }
    }
    for c in list("colors") {
        let label = text(&c, "label");
        if clean_label(&label).is_ok() && color_of(conn, &label)?.is_empty() {
            let _ = set_tag_color(conn, &label, &text(&c, "color"));
        }
    }
    for f in list("files") {
        let path = text(&f, "path");
        if path.is_empty() {
            continue;
        }
        let have = info(conn, &path)?;
        let mut changed = false;
        let rating = f.get("rating").and_then(Value::as_i64).unwrap_or(0);
        if have.rating == 0 && rating > 0 {
            set_rating(conn, &path, rating)?;
            changed = true;
        }
        let note = text(&f, "note");
        if have.note.is_empty() && !note.trim().is_empty() {
            set_note(conn, &path, &note)?;
            changed = true;
        }
        let opened = f.get("opened_at").and_then(Value::as_i64).unwrap_or(0);
        if opened > have.opened_at {
            mark_opened(conn, &path, opened)?;
        }
        if changed {
            out.files += 1;
        }
    }
    Ok(out)
}

pub type PathSet = HashSet<String>;

pub fn resolve(conn: &Connection, q: &crate::Query) -> Result<(Option<PathSet>, Option<PathSet>)> {
    use crate::query::Has;
    let mut allowed = (!q.tags.is_empty() || q.min_rating.is_some()).then(|| matching_paths(conn, &q.tags, q.min_rating)).transpose()?;
    for h in &q.has {
        let sql = match h {
            Has::Note => "SELECT path FROM lib.files WHERE note <> ''",
            Has::Rating => "SELECT path FROM lib.files WHERE rating > 0",
            Has::Tag => "SELECT DISTINCT path FROM lib.tags",
        };
        let mut st = conn.prepare_cached(sql)?;
        let s = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<HashSet<String>>>()?;
        allowed = Some(match allowed {
            Some(a) => a.intersection(&s).cloned().collect(),
            None => s,
        });
    }
    let denied = match q.max_rating {
        Some(m) => {
            let mut st = conn.prepare_cached("SELECT path FROM lib.files WHERE rating > ?1")?;
            let s = st.query_map(params![m], |r| r.get(0))?.collect::<rusqlite::Result<HashSet<String>>>()?;
            Some(s)
        }
        None => None,
    };
    Ok((allowed, denied))
}

pub fn matching_paths(conn: &Connection, tags: &[String], min_rating: Option<i64>) -> Result<HashSet<String>> {
    let mut sets: Vec<HashSet<String>> = Vec::new();
    if !tags.is_empty() {
        let mut by_label: HashMap<String, HashSet<String>> = HashMap::new();
        let mut st = conn.prepare_cached("SELECT path, label FROM lib.tags")?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let (p, l): (String, String) = (r.get(0)?, r.get(1)?);
            by_label.entry(l.to_lowercase()).or_default().insert(p);
        }
        for t in tags {
            sets.push(by_label.remove(&t.to_lowercase()).unwrap_or_default());
        }
    }
    if let Some(m) = min_rating {
        let mut st = conn.prepare_cached("SELECT path FROM lib.files WHERE rating >= ?1")?;
        let s = st.query_map(params![m.max(1)], |r| r.get(0))?.collect::<rusqlite::Result<HashSet<String>>>()?;
        sets.push(s);
    }
    let mut it = sets.into_iter();
    let first = it.next().unwrap_or_default();
    Ok(it.fold(first, |acc, s| acc.intersection(&s).cloned().collect()))
}

// Words that stand out in a file compared with the whole index (TF-IDF), all
// computed here from the indexed text. Languages written without spaces
// (Chinese, Japanese) are not split into words, so get no suggestions.

const STOP: &str = "
a first second third last next new one two three may shall must within per via upon etc about above after again against all also an and any are as at be because been before being below between both but by can could
did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its
itself just me more most my no nor not now of off on once only or other our ours out over own same she should so some such than
that the their theirs them then there these they this those through to too under until up very was we were what when where which
while who whom why will with would you your yours one two may might must shall use used using get got like also per via within without
le la les un une des du de d l et ou mais donc or ni car que qui quoi dont où ce cet cette ces son sa ses leur leurs mon ma mes ton ta tes
notre nos votre vos il elle ils elles on nous vous je tu me te se lui y en au aux par pour sur dans avec sans sous entre vers chez est sont
été être avoir avait ont a été fait faire plus moins très tout tous toute toutes comme aussi ne pas si bien après avant pendant
el la los las un una unos unas y o pero que quien como del al de en con sin por para sobre entre es son ser fue han ha muy más menos
este esta estos estas ese esa eso su sus mi mis tu tus nuestro se lo le les ya también cuando donde
o a os as um uma uns umas e ou mas que quem como do da dos das no na nos nas em com sem por para sobre entre é são ser foi tem têm muito
mais menos este esta isto esse essa isso seu sua seus suas meu minha se lhe também quando onde ao à às pelo pela
der die das ein eine einer eines einem einen und oder aber dass wer wie den dem des im in ins am an auf aus bei mit nach von vor zu zum
zur für über unter durch ist sind war waren sein hat haben wird werden nicht auch noch nur sehr mehr dies diese dieser dieses es sie er
wir ihr ich du sich als wenn wo so bis um
и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь
когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо
ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом
один почти мой тем чтобы нее были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего
них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между
yang dan di ke dari untuk dengan pada ini itu adalah dalam tidak akan atau juga oleh sebagai bisa ada karena saya kami kita mereka anda
sudah telah belum harus dapat lebih sangat para seperti jika maka bahwa hanya saat
في من على إلى عن مع هذا هذه ذلك التي الذي التى الذى كان كانت هو هي هم أن إن أو ثم قد لا ما لم لن كل بين عند بعد قبل حتى أي كما وقد وهو
وهي ولا وفي ومن به بها له لها فيه فيها منه منها
का के की है और में से को पर यह वह एक भी कि जो था थे थी हैं नहीं तो ही या इस उस कर किया लिए साथ होता होती होते गया गई अपने
이 그 저 것 수 등 및 의 를 을 에 에서 와 과 는 은 가 도 로 으로 하다 있다 없다 그리고 하지만 또는
";

fn stop_words() -> &'static HashSet<&'static str> {
    static S: std::sync::OnceLock<HashSet<&'static str>> = std::sync::OnceLock::new();
    S.get_or_init(|| STOP.split_whitespace().collect())
}

fn unspaced(c: char) -> bool {
    matches!(c as u32, 0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF)
}

fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !(c.is_alphanumeric() || c == '-' || c == '\''))
        .map(|w| {
            w.trim_matches(|c: char| c == '-' || c == '\'')
                .replace('\u{FB00}', "ff")
                .replace('\u{FB01}', "fi")
                .replace('\u{FB02}', "fl")
                .replace('\u{FB03}', "ffi")
                .replace('\u{FB04}', "ffl")
                .to_lowercase()
        })
        .filter(|w| {
            w.chars().count() >= 3
                && w.chars().any(char::is_alphabetic)
                && !w.chars().any(|c| c.is_ascii_digit() || unspaced(c))
                && !stop_words().contains(w.as_str())
        })
}

pub fn suggest(conn: &Connection, doc_id: i64, n: usize) -> Result<Vec<String>> {
    let (path, name): (String, String) =
        conn.query_row("SELECT path, name FROM docs WHERE id = ?1", params![doc_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let mut tf: HashMap<String, f64> = HashMap::new();
    let mut st = conn.prepare_cached("SELECT text FROM chunks WHERE doc_id = ?1 ORDER BY ord LIMIT 400")?;
    let mut rows = st.query(params![doc_id])?;
    while let Some(r) = rows.next()? {
        let t: String = r.get(0)?;
        for w in words(&t) {
            *tf.entry(w).or_default() += 1.0;
        }
    }
    // A word of the file name that its text uses too says what it is about.
    for w in words(&name.replace(['_', '.'], " ")) {
        if let Some(f) = tf.get_mut(&w) {
            *f += 2.0;
        }
    }
    let total: f64 = conn.query_row("SELECT count(*) FROM chunks", [], |r| r.get::<_, i64>(0))? as f64;
    let mut cands: Vec<(String, f64)> = tf.into_iter().collect();
    cands.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    cands.truncate(60);
    let mut df_st = conn.prepare_cached("SELECT count(*) FROM fts WHERE fts MATCH ?1")?;
    let mut scored: Vec<(String, f64)> = Vec::new();
    for (w, f) in cands {
        let q = format!("\"{}\"", w.replace('"', ""));
        let df: f64 = df_st.query_row(params![q], |r| r.get::<_, i64>(0)).unwrap_or(0) as f64;
        let idf = ((total + 1.0) / (df + 1.0)).ln();
        if idf <= 0.2 {
            continue;
        }
        scored.push((w, (1.0 + f.ln()) * idf));
    }
    scored.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let have: HashSet<String> = info(conn, &path)?.tags.into_iter().map(|t| t.label.to_lowercase()).collect();
    let mut out: Vec<String> = Vec::new();
    for (w, _) in scored {
        if out.len() >= n {
            break;
        }
        // One of "contract" and "contracts" is enough.
        let near = out.iter().any(|o| o.starts_with(&w) || w.starts_with(o.as_str()));
        if !near && !have.contains(&w) {
            out.push(w);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn setup() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("index.db")).unwrap();
        (dir, conn)
    }

    fn add_doc(conn: &Connection, path: &str, name: &str, texts: &[&str]) -> i64 {
        conn.execute("INSERT INTO docs(path, name, ext, size, mtime, status) VALUES (?1, ?2, 'txt', 1, 1, 1)", params![path, name]).unwrap();
        let id = conn.last_insert_rowid();
        for (i, t) in texts.iter().enumerate() {
            conn.execute("INSERT INTO chunks(doc_id, ord, text) VALUES (?1, ?2, ?3)", params![id, i as i64, t]).unwrap();
            let c = conn.last_insert_rowid();
            conn.execute("INSERT INTO fts(rowid, body) VALUES (?1, ?2)", params![c, t]).unwrap();
        }
        id
    }

    #[test]
    fn tags_are_kept_listed_and_matched() {
        let (_d, conn) = setup();
        add_doc(&conn, "/a.txt", "a.txt", &["x"]);
        add_doc(&conn, "/b.txt", "b.txt", &["y"]);
        add_tag(&conn, "/a.txt", "topic", "Hydrology", 1).unwrap();
        let t = add_tag(&conn, "/b.txt", "TOPIC", "  hydrology ", 2).unwrap();
        assert_eq!(t, Tag { kind: "topic".into(), label: "Hydrology".into(), color: String::new() });
        add_tag(&conn, "/b.txt", "weird", "Alex Morgan", 3).unwrap();
        assert_eq!(info(&conn, "/b.txt").unwrap().tags.len(), 2);
        assert_eq!(info(&conn, "/b.txt").unwrap().tags[1].kind, "other");
        let list = list_tags(&conn).unwrap();
        assert_eq!((list[0].label.as_str(), list[0].count), ("Hydrology", 2));
        let both = matching_paths(&conn, &["HYDROLOGY".into()], None).unwrap();
        assert_eq!(both.len(), 2);
        let one = matching_paths(&conn, &["hydrology".into(), "alex morgan".into()], None).unwrap();
        assert_eq!(one.into_iter().collect::<Vec<_>>(), vec!["/b.txt".to_string()]);
        remove_tag(&conn, "/a.txt", "topic", "Hydrology").unwrap();
        assert!(info(&conn, "/a.txt").unwrap().tags.is_empty());
        assert!(add_tag(&conn, "/a.txt", "topic", "   ", 4).is_err());
    }

    #[test]
    fn tag_colours_belong_to_the_tag() {
        let (_d, conn) = setup();
        add_doc(&conn, "/a.txt", "a.txt", &["x"]);
        add_doc(&conn, "/b.txt", "b.txt", &["y"]);
        add_tag(&conn, "/a.txt", "topic", "University", 1).unwrap();
        add_tag(&conn, "/b.txt", "project", "university", 2).unwrap();
        set_tag_color(&conn, "UNIVERSITY", "Yellow").unwrap();
        assert!(set_tag_color(&conn, "University", "chartreuse").is_err());
        assert_eq!(info(&conn, "/a.txt").unwrap().tags[0].color, "yellow");
        assert_eq!(briefs(&conn, &["/b.txt".into()]).unwrap()["/b.txt"].tags[0].color, "yellow");
        assert!(list_tags(&conn).unwrap().iter().all(|t| t.color == "yellow"));
        assert_eq!(add_tag(&conn, "/b.txt", "topic", "University", 3).unwrap().color, "yellow");
        set_tag_color(&conn, "University", "none").unwrap();
        assert_eq!(info(&conn, "/a.txt").unwrap().tags[0].color, "");
    }

    #[test]
    fn tags_are_renamed_merged_and_deleted() {
        let (_d, conn) = setup();
        add_doc(&conn, "/a.txt", "a.txt", &["x"]);
        add_doc(&conn, "/b.txt", "b.txt", &["y"]);
        add_tag(&conn, "/a.txt", "topic", "Hydro", 1).unwrap();
        add_tag(&conn, "/b.txt", "project", "hydro", 2).unwrap();
        add_tag(&conn, "/b.txt", "topic", "Water", 3).unwrap();
        set_tag_color(&conn, "Hydro", "blue").unwrap();
        assert_eq!(rename_tag(&conn, "hydro", "Hydrology").unwrap(), "Hydrology");
        assert_eq!(info(&conn, "/a.txt").unwrap().tags[0], Tag { kind: "topic".into(), label: "Hydrology".into(), color: "blue".into() });
        assert_eq!(info(&conn, "/b.txt").unwrap().tags[0].label, "Hydrology");
        add_tag(&conn, "/a.txt", "topic", "Water", 4).unwrap();
        assert_eq!(rename_tag(&conn, "Hydrology", "WATER").unwrap(), "Water");
        let a = info(&conn, "/a.txt").unwrap().tags;
        assert_eq!(a.len(), 1);
        assert_eq!((a[0].label.as_str(), a[0].color.as_str()), ("Water", "blue"));
        assert!(list_tags(&conn).unwrap().iter().all(|t| t.label == "Water"));
        assert_eq!(rename_tag(&conn, "water", "water").unwrap(), "water");
        assert_eq!(info(&conn, "/b.txt").unwrap().tags[0].label, "water");
        assert!(rename_tag(&conn, "nothing", "x").is_err());
        delete_tag(&conn, "WATER").unwrap();
        assert!(info(&conn, "/a.txt").unwrap().tags.is_empty() && info(&conn, "/b.txt").unwrap().tags.is_empty());
        add_tag(&conn, "/a.txt", "topic", "Water", 5).unwrap();
        assert_eq!(info(&conn, "/a.txt").unwrap().tags[0].color, "");
    }

    #[test]
    fn library_exports_and_imports_without_erasing() {
        let (_d, conn) = setup();
        add_tag(&conn, "/a.txt", "topic", "Garden", 1).unwrap();
        set_tag_color(&conn, "Garden", "green").unwrap();
        set_rating(&conn, "/a.txt", 5).unwrap();
        set_note(&conn, "/b.txt", "keep").unwrap();
        let data = export(&conn, 10).unwrap();
        assert_eq!(data["tags"].as_array().unwrap().len(), 1);
        let (_d2, other) = setup();
        set_rating(&other, "/a.txt", 2).unwrap();
        add_tag(&other, "/a.txt", "topic", "garden", 1).unwrap();
        let r = import(&other, &data, 20).unwrap();
        assert_eq!(r, Imported { tags: 0, files: 1 });
        let a = info(&other, "/a.txt").unwrap();
        assert_eq!((a.rating, a.tags[0].color.as_str()), (2, "green"));
        assert_eq!(info(&other, "/b.txt").unwrap().note, "keep");
        assert!(import(&other, &serde_json::json!({ "tags": [] }), 0).is_err());
    }

    #[test]
    fn rating_and_opened() {
        let (_d, conn) = setup();
        set_rating(&conn, "/a.txt", 9).unwrap();
        mark_opened(&conn, "/a.txt", 77).unwrap();
        set_rating(&conn, "/b.txt", 3).unwrap();
        let i = info(&conn, "/a.txt").unwrap();
        assert_eq!((i.rating, i.opened_at), (5, 77));
        assert_eq!(matching_paths(&conn, &[], Some(4)).unwrap().len(), 1);
        assert_eq!(matching_paths(&conn, &[], Some(3)).unwrap().len(), 2);
        set_rating(&conn, "/a.txt", 0).unwrap();
        assert_eq!(info(&conn, "/a.txt").unwrap().opened_at, 77);
    }

    #[test]
    fn notes_and_briefs() {
        let (_d, conn) = setup();
        add_doc(&conn, "/a.txt", "a.txt", &["alpha"]);
        set_note(&conn, "/a.txt", "  call the landlord  ").unwrap();
        set_rating(&conn, "/a.txt", 4).unwrap();
        add_tag(&conn, "/b.txt", "topic", "Garden", 1).unwrap();
        let i = info(&conn, "/a.txt").unwrap();
        assert_eq!((i.note.as_str(), i.rating), ("call the landlord", 4));
        let b = briefs(&conn, &["/a.txt".into(), "/b.txt".into(), "/c.txt".into()]).unwrap();
        assert_eq!(b.len(), 2);
        assert_eq!(b["/b.txt"].tags[0].label, "Garden");
        assert_eq!(rated_count(&conn, 4).unwrap(), 1);
        set_note(&conn, "/a.txt", "").unwrap();
        assert_eq!(info(&conn, "/a.txt").unwrap().rating, 4);
    }

    #[test]
    fn deleted_files_lose_their_tags_but_a_rebuild_keeps_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        {
            let conn = db::open(&path).unwrap();
            let id = add_doc(&conn, "/a.txt", "a.txt", &["x"]);
            add_doc(&conn, "/b.txt", "b.txt", &["y"]);
            add_tag(&conn, "/a.txt", "topic", "gone", 1).unwrap();
            add_tag(&conn, "/b.txt", "topic", "kept", 1).unwrap();
            set_rating(&conn, "/a.txt", 4).unwrap();
            db::delete_doc(&conn, id).unwrap();
            assert!(info(&conn, "/a.txt").unwrap().tags.is_empty());
            assert_eq!(info(&conn, "/a.txt").unwrap().rating, 0);
        }
        db::rebuild(&path, false).unwrap();
        let conn = db::open(&path).unwrap();
        assert_eq!(info(&conn, "/b.txt").unwrap().tags[0].label, "kept");
    }

    #[test]
    fn query_filters_by_tag_and_rating() {
        let (_d, conn) = setup();
        add_doc(&conn, "/a.txt", "a.txt", &["water levels"]);
        add_doc(&conn, "/b.txt", "b.txt", &["water levels"]);
        add_tag(&conn, "/a.txt", "topic", "river basin", 1).unwrap();
        set_rating(&conn, "/b.txt", 5).unwrap();
        let q = crate::parse_query("water tag:\"river basin\"", 10);
        let hits = crate::search(&conn, &q, 10, None, None).unwrap();
        assert_eq!(hits.iter().map(|h| h.path.as_str()).collect::<Vec<_>>(), vec!["/a.txt"]);
        let q = crate::parse_query("rating:4", 10);
        let hits = crate::search(&conn, &q, 10, None, None).unwrap();
        assert_eq!(hits.iter().map(|h| h.path.as_str()).collect::<Vec<_>>(), vec!["/b.txt"]);
    }

    #[test]
    fn library_operators_combine_with_words() {
        let (_d, conn) = setup();
        for p in ["/a.txt", "/b.txt", "/c.txt"] {
            add_doc(&conn, p, &p[1..], &["water report"]);
        }
        add_tag(&conn, "/a.txt", "topic", "Clients", 1).unwrap();
        set_note(&conn, "/b.txt", "call back").unwrap();
        set_rating(&conn, "/b.txt", 2).unwrap();
        set_rating(&conn, "/c.txt", 5).unwrap();
        let found = |q: &str| {
            let mut v: Vec<String> = crate::search(&conn, &crate::parse_query(q, 10), 10, None, None).unwrap().into_iter().map(|h| h.path).collect();
            v.sort();
            v
        };
        assert_eq!(found("water has:note"), ["/b.txt"]);
        assert_eq!(found("water -has:note"), ["/a.txt", "/c.txt"]);
        assert_eq!(found("water has:tag"), ["/a.txt"]);
        assert_eq!(found("water -tag:clients"), ["/b.txt", "/c.txt"]);
        assert_eq!(found("water rating:<=2"), ["/a.txt", "/b.txt"]);
        assert_eq!(found("water rating:0"), ["/a.txt"]);
        assert_eq!(found("water has:rating"), ["/b.txt", "/c.txt"]);
        assert_eq!(found("tag:clients | rating:5"), ["/a.txt", "/c.txt"]);
        assert_eq!(found("has:note | -rating:>=2"), ["/a.txt", "/b.txt"]);
    }

    #[test]
    fn moves_carry_tags_notes_and_ratings() {
        let (_d, conn) = setup();
        let sep = std::path::MAIN_SEPARATOR;
        let (a, b) = (format!("{sep}d{sep}a.txt"), format!("{sep}d{sep}b.txt"));
        add_tag(&conn, &a, "topic", "x", 1).unwrap();
        set_note(&conn, &a, "keep").unwrap();
        set_rating(&conn, &b, 1).unwrap();
        move_path(&conn, &a, &b, false).unwrap();
        let i = info(&conn, &b).unwrap();
        assert_eq!((i.tags.len(), i.note.as_str(), i.rating), (1, "keep", 0));
        assert!(info(&conn, &a).unwrap().tags.is_empty());
        move_path(&conn, &format!("{sep}d"), &format!("{sep}e{sep}f"), true).unwrap();
        let moved = format!("{sep}e{sep}f{sep}b.txt");
        assert_eq!(info(&conn, &moved).unwrap().note, "keep");
        assert!(info(&conn, &b).unwrap().tags.is_empty());
    }

    #[test]
    fn suggestions_are_the_words_that_stand_out() {
        let (_d, conn) = setup();
        let id = add_doc(
            &conn,
            "/h.txt",
            "baseflow notes.txt",
            &[
                "The baseflow separation uses a recursive filter on the streamflow record.",
                "Baseflow and streamflow were compared with the conductivity mass balance.",
                "The recursive filter was calibrated on the watershed.",
            ],
        );
        for i in 0..6 {
            add_doc(&conn, &format!("/o{i}.txt"), "o.txt", &["The report was sent to the team on Monday with the budget."]);
        }
        let s = suggest(&conn, id, 5).unwrap();
        assert_eq!(s[0], "baseflow");
        assert!(s.contains(&"streamflow".to_string()) && s.contains(&"recursive".to_string()));
        assert!(!s.iter().any(|w| w == "the" || w == "was"));
        add_tag(&conn, "/h.txt", "topic", "Baseflow", 1).unwrap();
        assert!(!suggest(&conn, id, 5).unwrap().contains(&"baseflow".to_string()));
    }
}
