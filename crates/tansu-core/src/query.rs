//! Query language. Free words are searched in names, text and meaning; a few
//! operators narrow the results. Operator names are the same in every UI
//! language so that examples and habits carry over:
//!
//!   invoice ext:pdf modified:30d
//!   type:sheet size:>2mb in:"Clients/2026"
//!   (invoice | receipt) -draft "net margin"
//!   tag:clients rating:>=4 -has:note created:this-month
//!
//! Space means AND, `OR` or `|` means OR, ( ) groups, "…" is an exact phrase
//! in the name or the text, and a leading `-` (or NOT) leaves out a word, a
//! phrase, a group or any operator.
//!
//! Operators: ext:  type: (or kind:)  modified: (or date:)  created:  size:
//! in: (or path:)  name:  content:  tag:  rating:  has:note|tag|rating

use serde::Serialize;
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Group {
    Pdf,
    Document,
    Sheet,
    Slides,
    Code,
    Text,
    Image,
    Audio,
    Video,
    Archive,
    Email,
    Other,
}

const CODE: &[&str] = &[
    "rs", "py", "js", "mjs", "cjs", "ts", "tsx", "jsx", "go", "java", "kt", "kts", "c", "h", "cc", "cpp",
    "hpp", "cs", "rb", "php", "swift", "m", "scala", "lua", "pl", "r", "dart", "sh", "bash", "zsh", "ps1",
    "bat", "cmd", "vue", "svelte", "css", "scss", "less", "gradle", "sql", "html", "htm", "xhtml", "json",
    "jsonl", "xml", "yaml", "yml", "toml", "ini", "cfg", "conf", "properties", "env", "dockerfile",
    "makefile", "ipynb",
];

pub fn group_for(ext: &str) -> Group {
    let e = ext.to_ascii_lowercase();
    match e.as_str() {
        "pdf" => Group::Pdf,
        "doc" | "dot" | "docx" | "docm" | "dotx" | "odt" | "ott" | "fodt" | "odg" | "otg" | "fodg" | "rtf" | "epub" | "pages"
        | "tex" => Group::Document,
        "xls" | "xlt" | "xlsb" | "xlsx" | "xlsm" | "ods" | "ots" | "fods" | "csv" | "tsv" | "numbers" => Group::Sheet,
        "ppt" | "pps" | "pot" | "pptx" | "pptm" | "odp" | "otp" | "fodp" | "key" => Group::Slides,
        "txt" | "md" | "markdown" | "rst" | "org" | "log" | "srt" | "vtt" | "bib" => Group::Text,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "heic" | "heif" | "svg" | "ico"
        | "avif" | "raw" | "cr2" | "nef" | "dng" | "psd" => Group::Image,
        "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "opus" | "wma" | "aiff" => Group::Audio,
        "mp4" | "mkv" | "mov" | "avi" | "wmv" | "webm" | "m4v" | "flv" | "3gp" => Group::Video,
        "eml" | "msg" | "mbox" => Group::Email,
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "zst" | "iso" | "cab" => Group::Archive,
        _ if CODE.contains(&e.as_str()) => Group::Code,
        _ => Group::Other,
    }
}

fn group_named(word: &str) -> Option<Vec<Group>> {
    Some(match word {
        "pdf" => vec![Group::Pdf],
        "doc" | "docs" | "document" | "documents" | "word" => vec![Group::Document, Group::Pdf],
        "sheet" | "sheets" | "spreadsheet" | "excel" | "table" => vec![Group::Sheet],
        "slide" | "slides" | "presentation" | "powerpoint" | "deck" => vec![Group::Slides],
        "code" | "source" => vec![Group::Code],
        "text" | "txt" | "note" | "notes" => vec![Group::Text],
        "image" | "images" | "img" | "photo" | "photos" | "picture" | "pictures" => vec![Group::Image],
        "audio" | "music" | "sound" => vec![Group::Audio],
        "video" | "videos" | "movie" => vec![Group::Video],
        "archive" | "archives" | "zip" => vec![Group::Archive],
        "email" | "emails" | "mail" | "mails" | "message" | "messages" => vec![Group::Email],
        _ => return None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Has {
    Note,
    Tag,
    Rating,
}

const MAX_BRANCHES: usize = 32;

#[derive(Debug, Default, Clone)]
pub struct Query {
    pub text: String,
    pub phrases: Vec<String>,
    pub name: Vec<String>,
    pub content: Vec<String>,
    pub exclude: Vec<String>,
    pub exts: Vec<String>,
    pub groups: Vec<Group>,
    pub after: Option<i64>,
    pub before: Option<i64>,
    /// The same on the creation time (the modification time where the
    /// system does not keep one).
    pub created_after: Option<i64>,
    pub created_before: Option<i64>,
    pub min_size: Option<i64>,
    pub max_size: Option<i64>,
    pub within: Vec<String>,
    pub tags: Vec<String>,
    pub min_rating: Option<i64>,
    pub max_rating: Option<i64>,
    pub has: Vec<Has>,
    pub not: Vec<Query>,
    /// When not empty, the query is any one of these (OR); the fields
    /// above only carry the words used to rank by meaning.
    pub any: Vec<Query>,
    pub allowed: Option<HashSet<String>>,
    /// Paths the library filters turn away (rating:<=2 leaves out the
    /// better rated; unrated files have no row to allow).
    pub denied: Option<HashSet<String>>,
}

impl Query {
    pub fn has_filters(&self) -> bool {
        !self.exts.is_empty()
            || !self.groups.is_empty()
            || self.after.is_some()
            || self.before.is_some()
            || self.created_after.is_some()
            || self.created_before.is_some()
            || self.min_size.is_some()
            || self.max_size.is_some()
            || !self.within.is_empty()
            || self.uses_library()
            || !self.not.is_empty()
            || self.any.iter().any(Query::has_filters)
    }

    pub fn uses_library(&self) -> bool {
        !self.tags.is_empty() || self.min_rating.is_some() || self.max_rating.is_some() || !self.has.is_empty()
    }

    pub fn highlight_words(&self) -> String {
        let mut s = self.text.clone();
        for c in self.phrases.iter().chain(&self.content).chain(&self.name) {
            s.push(' ');
            s.push_str(c);
        }
        for b in &self.any {
            s.push(' ');
            s.push_str(&b.highlight_words());
        }
        s.trim().to_owned()
    }

    pub fn is_empty(&self) -> bool {
        self.text.trim().is_empty()
            && self.name.is_empty()
            && self.content.is_empty()
            && self.phrases.is_empty()
            && self.any.iter().all(Query::is_empty)
    }

    pub fn accepts(&self, path: &str, ext: &str, size: i64, mtime: i64, ctime: i64) -> bool {
        let ext_l = ext.to_ascii_lowercase();
        if !self.exts.is_empty() && !self.exts.iter().any(|e| *e == ext_l) {
            return false;
        }
        if !self.groups.is_empty() && !self.groups.contains(&group_for(&ext_l)) {
            return false;
        }
        if self.after.is_some_and(|a| mtime < a) || self.before.is_some_and(|b| mtime > b) {
            return false;
        }
        let born = if ctime > 0 { ctime } else { mtime };
        if self.created_after.is_some_and(|a| born < a) || self.created_before.is_some_and(|b| born > b) {
            return false;
        }
        if self.min_size.is_some_and(|m| size < m) || self.max_size.is_some_and(|m| size > m) {
            return false;
        }
        if self.allowed.as_ref().is_some_and(|a| !a.contains(path)) || self.denied.as_ref().is_some_and(|d| d.contains(path)) {
            return false;
        }
        if !self.within.is_empty() {
            let p = path.to_lowercase().replace('\\', "/");
            if !self.within.iter().any(|w| p.contains(w.as_str())) {
                return false;
            }
        }
        let checkable = |n: &Query| n.name.is_empty() && n.content.is_empty() && (!n.uses_library() || n.allowed.is_some() || n.denied.is_some());
        !self.not.iter().any(|n| checkable(n) && n.accepts(path, ext, size, mtime, ctime))
    }

    fn merge(&mut self, o: Query) {
        let tighter = |a: Option<i64>, b: Option<i64>, max: bool| match (a, b) {
            (Some(x), Some(y)) => Some(if max { x.max(y) } else { x.min(y) }),
            (x, y) => x.or(y),
        };
        self.phrases.extend(o.phrases);
        self.name.extend(o.name);
        self.content.extend(o.content);
        self.exclude.extend(o.exclude);
        self.exts.extend(o.exts);
        self.groups.extend(o.groups);
        self.within.extend(o.within);
        self.tags.extend(o.tags);
        self.has.extend(o.has);
        self.not.extend(o.not);
        self.after = tighter(self.after, o.after, true);
        self.before = tighter(self.before, o.before, false);
        self.created_after = tighter(self.created_after, o.created_after, true);
        self.created_before = tighter(self.created_before, o.created_before, false);
        self.min_size = tighter(self.min_size, o.min_size, true);
        self.max_size = tighter(self.max_size, o.max_size, false);
        self.min_rating = tighter(self.min_rating, o.min_rating, true);
        self.max_rating = tighter(self.max_rating, o.max_rating, false);
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Open,
    Close,
    Or,
    Not,
    Term { text: String, quoted: bool, neg: bool },
}

fn is_quote(c: char) -> bool {
    matches!(c, '"' | '“' | '”' | '„' | '«' | '»' | '「' | '」')
}

/// Splits on spaces, keeping "quoted phrases" (also after an operator) whole.
/// `(` opens a group only at the start of a word and `)` closes one only
/// when a group is open, so names like "report(final)" stay words.
fn tokens(input: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let (mut quoted, mut phrase, mut depth) = (false, false, 0usize);
    let flush = |cur: &mut String, phrase: &mut bool, out: &mut Vec<Tok>| {
        let t = std::mem::take(cur);
        let p = std::mem::take(phrase);
        if t.is_empty() {
            return;
        }
        if !p {
            match t.as_str() {
                "OR" => return out.push(Tok::Or),
                "NOT" => return out.push(Tok::Not),
                "AND" | "-" => return,
                _ => {}
            }
        }
        match t.strip_prefix('-') {
            Some(rest) if !rest.is_empty() => out.push(Tok::Term { text: rest.to_owned(), quoted: p, neg: true }),
            _ => out.push(Tok::Term { text: t, quoted: p, neg: false }),
        }
    };
    for c in input.chars() {
        match c {
            c if is_quote(c) => {
                if !quoted && (cur.is_empty() || cur == "-") {
                    phrase = true;
                }
                quoted = !quoted;
            }
            _ if quoted => cur.push(c),
            c if c.is_whitespace() => flush(&mut cur, &mut phrase, &mut out),
            '|' => {
                flush(&mut cur, &mut phrase, &mut out);
                out.push(Tok::Or);
            }
            '(' if cur.is_empty() || cur == "-" => {
                if cur == "-" {
                    cur.clear();
                    out.push(Tok::Not);
                }
                depth += 1;
                out.push(Tok::Open);
            }
            ')' if depth > 0 => {
                flush(&mut cur, &mut phrase, &mut out);
                depth -= 1;
                out.push(Tok::Close);
            }
            c => cur.push(c),
        }
    }
    flush(&mut cur, &mut phrase, &mut out);
    out
}

#[derive(Debug, Clone)]
enum Atom {
    Word(String),
    Phrase(String),
    Filter(Box<Query>),
}

#[derive(Debug, Clone)]
enum Node {
    Lit(bool, Atom),
    And(Vec<Node>),
    Or(Vec<Node>),
}

impl Node {
    fn negate(self) -> Node {
        match self {
            Node::Lit(n, a) => Node::Lit(!n, a),
            Node::And(v) => Node::Or(v.into_iter().map(Node::negate).collect()),
            Node::Or(v) => Node::And(v.into_iter().map(Node::negate).collect()),
        }
    }

    fn dnf(&self) -> Vec<Vec<(bool, Atom)>> {
        match self {
            Node::Lit(n, a) => vec![vec![(*n, a.clone())]],
            Node::Or(v) => {
                let mut out: Vec<_> = v.iter().flat_map(Node::dnf).collect();
                out.truncate(MAX_BRANCHES);
                out
            }
            Node::And(v) => {
                let mut acc: Vec<Vec<(bool, Atom)>> = vec![Vec::new()];
                for n in v {
                    let d = n.dnf();
                    let mut next = Vec::new();
                    'outer: for a in &acc {
                        for b in &d {
                            if next.len() >= MAX_BRANCHES {
                                break 'outer;
                            }
                            let mut c = a.clone();
                            c.extend(b.iter().cloned());
                            next.push(c);
                        }
                    }
                    acc = next;
                }
                acc
            }
        }
    }
}

struct Parser {
    toks: Vec<Tok>,
    pos: usize,
    now: i64,
    tz: i64,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.pos)
    }

    fn expr(&mut self) -> Option<Node> {
        let mut alts = Vec::new();
        loop {
            if let Some(n) = self.and() {
                alts.push(n);
            }
            match self.peek() {
                Some(Tok::Or) => self.pos += 1,
                _ => break,
            }
        }
        match alts.len() {
            0 => None,
            1 => alts.pop(),
            _ => Some(Node::Or(alts)),
        }
    }

    fn and(&mut self) -> Option<Node> {
        let mut all = Vec::new();
        while let Some(t) = self.peek() {
            if matches!(t, Tok::Or | Tok::Close) {
                break;
            }
            if let Some(n) = self.unary() {
                all.push(n);
            }
        }
        match all.len() {
            0 => None,
            1 => all.pop(),
            _ => Some(Node::And(all)),
        }
    }

    fn unary(&mut self) -> Option<Node> {
        let t = self.toks.get(self.pos)?.clone();
        self.pos += 1;
        match t {
            Tok::Not => self.unary().map(Node::negate),
            Tok::Open => {
                let n = self.expr();
                if self.peek() == Some(&Tok::Close) {
                    self.pos += 1;
                }
                n
            }
            Tok::Term { text, quoted, neg } => Some(self.atom(&text, quoted, neg)),
            Tok::Or | Tok::Close => None,
        }
    }

    fn atom(&self, text: &str, quoted: bool, neg: bool) -> Node {
        if quoted {
            return Node::Lit(neg, Atom::Phrase(text.to_owned()));
        }
        // Full-width colon is what CJK keyboards type.
        let norm = text.replacen('：', ":", 1);
        let filter = norm.split_once(':').filter(|(_, v)| !v.is_empty()).and_then(|(k, v)| filter(k, v, self.now, self.tz));
        match filter {
            Some(f) => Node::Lit(neg, Atom::Filter(Box::new(f))),
            None if text.contains(':') && neg => Node::Lit(false, Atom::Word(format!("-{text}"))),
            None => Node::Lit(neg, Atom::Word(text.to_owned())),
        }
    }
}

fn filter(key: &str, val: &str, now: i64, tz: i64) -> Option<Query> {
    let mut q = Query::default();
    match key.to_ascii_lowercase().as_str() {
        "ext" => {
            for e in val.split(',') {
                let e = e.trim().trim_start_matches('.').to_ascii_lowercase();
                if !e.is_empty() {
                    q.exts.push(e);
                }
            }
        }
        "type" | "kind" => {
            let gs = val.split(',').map(|w| group_named(&w.to_ascii_lowercase())).collect::<Option<Vec<_>>>()?;
            q.groups.extend(gs.into_iter().flatten());
        }
        "modified" | "date" | "mod" => (q.after, q.before) = date_filter(val, now, tz)?,
        "created" | "born" => (q.created_after, q.created_before) = date_filter(val, now, tz)?,
        "size" => (q.min_size, q.max_size) = size_filter(val)?,
        "in" | "path" | "folder" => q.within.push(val.to_lowercase().replace('\\', "/")),
        "name" | "file" => q.name.push(val.to_owned()),
        "content" | "text" => q.content.push(val.to_owned()),
        "tag" | "tags" => q.tags.push(val.trim().to_owned()),
        "rating" | "stars" => (q.min_rating, q.max_rating) = rating_filter(val)?,
        "has" => q.has.push(match val.to_ascii_lowercase().as_str() {
            "note" | "notes" => Has::Note,
            "tag" | "tags" => Has::Tag,
            "rating" | "stars" => Has::Rating,
            _ => return None,
        }),
        _ => return None,
    }
    Some(q)
}

pub fn parse(input: &str, now: i64) -> Query {
    parse_at(input, now, 0)
}

/// Parses a query typed at `now` (Unix seconds) by someone whose clock is
/// `tz_offset_minutes` ahead of UTC (east positive: Paris in winter is 60,
/// New York -300). "today", "yesterday" and dates like 2026-03-14 are that
/// person's calendar days, not UTC ones.
pub fn parse_at(input: &str, now: i64, tz_offset_minutes: i64) -> Query {
    // Real offsets are within -12h..+14h; anything else is a bad value.
    let tz = tz_offset_minutes.clamp(-18 * 60, 18 * 60) * 60;
    let mut p = Parser { toks: tokens(input), pos: 0, now, tz };
    let mut nodes = Vec::new();
    while p.pos < p.toks.len() {
        if let Some(n) = p.expr() {
            nodes.push(n);
        }
        if p.pos < p.toks.len() {
            p.pos += 1;
        }
    }
    let Some(root) = (match nodes.len() {
        0 => None,
        1 => nodes.pop(),
        _ => Some(Node::And(nodes)),
    }) else {
        return Query::default();
    };
    let mut branches: Vec<Query> = root.dnf().into_iter().map(conjunction).collect();
    if branches.len() == 1 {
        return branches.pop().unwrap_or_default();
    }
    let text = branches.iter().map(|b| b.text.as_str()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" ");
    Query { text, any: branches, ..Default::default() }
}

fn conjunction(lits: Vec<(bool, Atom)>) -> Query {
    let mut q = Query::default();
    let mut free = Vec::new();
    for (neg, a) in lits {
        match (neg, a) {
            (false, Atom::Word(w)) => free.push(w),
            (false, Atom::Phrase(p)) => q.phrases.push(p),
            (true, Atom::Word(w) | Atom::Phrase(w)) => q.exclude.push(w),
            (false, Atom::Filter(f)) => q.merge(*f),
            (true, Atom::Filter(f)) => q.not.push(*f),
        }
    }
    q.text = free.join(" ");
    q
}

fn parse_size(s: &str) -> Option<i64> {
    let s = s.trim().to_ascii_lowercase();
    let split = s.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(s.len());
    let n: f64 = s[..split].parse().ok()?;
    let mult = match s[split..].trim() {
        "" | "b" => 1.0,
        "k" | "kb" | "ko" => 1024.0,
        "m" | "mb" | "mo" => 1024.0 * 1024.0,
        "g" | "gb" | "go" => 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    Some((n * mult) as i64)
}

type Bounds = (Option<i64>, Option<i64>);

fn size_filter(v: &str) -> Option<Bounds> {
    if let Some(r) = v.strip_prefix(">=").or_else(|| v.strip_prefix('>')) {
        Some((Some(parse_size(r)?), None))
    } else if let Some(r) = v.strip_prefix("<=").or_else(|| v.strip_prefix('<')) {
        Some((None, Some(parse_size(r)?)))
    } else if let Some((a, b)) = v.split_once("..") {
        Some((Some(parse_size(a)?), Some(parse_size(b)?)))
    } else {
        Some((Some(parse_size(v)?), None))
    }
}

fn rating_filter(v: &str) -> Option<Bounds> {
    let n = |s: &str| s.trim().parse::<i64>().ok().filter(|n| (0..=5).contains(n));
    let b = if let Some(r) = v.strip_prefix(">=") {
        (Some(n(r)?), None)
    } else if let Some(r) = v.strip_prefix('>') {
        (Some(n(r)? + 1), None)
    } else if let Some(r) = v.strip_prefix("<=") {
        (None, Some(n(r)?))
    } else if let Some(r) = v.strip_prefix('<') {
        (None, Some(n(r)? - 1))
    } else if let Some((a, b)) = v.split_once("..") {
        (Some(n(a)?), Some(n(b)?))
    } else {
        match n(v.trim_start_matches('='))? {
            0 => (None, Some(0)),
            x => (Some(x), None),
        }
    };
    // "At least 0 stars" holds for every file: no condition at all.
    let b = (b.0.filter(|m| *m > 0), b.1);
    match b {
        (Some(a), _) if a > 5 => None,
        (_, Some(m)) if m < 0 => None,
        (None, None) => None,
        b => Some(b),
    }
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { yoe + era * 400 + 1 } else { yoe + era * 400 }, m, d)
}

fn parse_day(s: &str, tz: i64) -> Option<(i64, i64)> {
    let parts: Vec<&str> = s.split(['-', '/', '.']).collect();
    let num = |i: usize| parts.get(i).and_then(|p| p.parse::<i64>().ok());
    let y = num(0).filter(|y| (1970..=2200).contains(y))?;
    let (start, end) = match parts.len() {
        1 => (days_from_civil(y, 1, 1), days_from_civil(y + 1, 1, 1)),
        2 => {
            let m = num(1).filter(|m| (1..=12).contains(m))?;
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            (days_from_civil(y, m, 1), days_from_civil(ny, nm, 1))
        }
        3 => {
            let m = num(1).filter(|m| (1..=12).contains(m))?;
            let d = num(2).filter(|d| (1..=31).contains(d))?;
            let s = days_from_civil(y, m, d);
            (s, s + 1)
        }
        _ => return None,
    };
    Some((start * 86400 - tz, end * 86400 - 1 - tz))
}

fn parse_span(s: &str) -> Option<i64> {
    let s = s.trim().to_ascii_lowercase();
    let split = s.find(|c: char| !c.is_ascii_digit())?;
    let n: i64 = s[..split].parse().ok()?;
    let unit = match &s[split..] {
        "h" => 3600,
        "d" | "j" => 86400,
        "w" => 7 * 86400,
        "m" | "mo" => 30 * 86400,
        "y" | "a" => 365 * 86400,
        _ => return None,
    };
    // "99999999999y" is not a date filter; never let it wrap around.
    n.checked_mul(unit)
}

fn named_period(word: &str, now: i64, tz: i64) -> Option<Bounds> {
    let local = now + tz;
    let day = local.div_euclid(86400);
    let at = |d: i64| d * 86400 - tz;
    let (y, m, _) = civil_from_days(day);
    // 1970-01-01 was a Thursday: 3 days after a Monday.
    let monday = day - (day + 3).rem_euclid(7);
    let month = days_from_civil(y, m, 1);
    let prev_month = if m == 1 { days_from_civil(y - 1, 12, 1) } else { days_from_civil(y, m - 1, 1) };
    let year = days_from_civil(y, 1, 1);
    let w: String = word.chars().filter(|c| !matches!(c, '-' | '_')).collect();
    Some(match w.as_str() {
        "today" => (Some(at(day)), None),
        "yesterday" => (Some(at(day - 1)), Some(at(day) - 1)),
        "thisweek" => (Some(at(monday)), None),
        "lastweek" => (Some(at(monday - 7)), Some(at(monday) - 1)),
        "thismonth" => (Some(at(month)), None),
        "lastmonth" => (Some(at(prev_month)), Some(at(month) - 1)),
        "thisyear" | "ytd" => (Some(at(year)), None),
        "lastyear" => (Some(at(days_from_civil(y - 1, 1, 1))), Some(at(year) - 1)),
        _ => return None,
    })
}

fn date_filter(v: &str, now: i64, tz: i64) -> Option<Bounds> {
    let v = v.trim().to_ascii_lowercase();
    if let Some(b) = named_period(&v, now, tz) {
        return Some(b);
    }
    if let Some(span) = parse_span(&v) {
        return Some((Some(now.saturating_sub(span)), None));
    }
    if let Some(r) = v.strip_prefix(">=") {
        return parse_day(r, tz).map(|(a, _)| (Some(a), None));
    }
    if let Some(r) = v.strip_prefix('>') {
        return parse_day(r, tz).map(|(_, b)| (Some(b + 1), None));
    }
    if let Some(r) = v.strip_prefix("<=") {
        return parse_day(r, tz).map(|(_, b)| (None, Some(b)));
    }
    if let Some(r) = v.strip_prefix('<') {
        return parse_day(r, tz).map(|(a, _)| (None, Some(a - 1)));
    }
    if let Some((a, b)) = v.split_once("..") {
        let from = if a.is_empty() { None } else { Some(parse_day(a, tz)?.0) };
        let to = if b.is_empty() { None } else { Some(parse_day(b, tz)?.1) };
        return (from.is_some() || to.is_some()).then_some((from, to));
    }
    parse_day(&v, tz).map(|(a, b)| (Some(a), Some(b)))
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 1_790_000_000;

    #[test]
    fn free_words_and_operators() {
        let q = parse("facture ext:pdf,docx modified:30d -brouillon", NOW);
        assert_eq!(q.text, "facture");
        assert_eq!(q.exts, ["pdf", "docx"]);
        assert_eq!(q.after, Some(NOW - 30 * 86400));
        assert_eq!(q.exclude, ["brouillon"]);
        assert!(q.any.is_empty());
    }

    #[test]
    fn quoted_values() {
        let q = parse(r#"in:"Mes Documents/Clients" content:"net margin" size:>2mb"#, NOW);
        assert_eq!(q.within, ["mes documents/clients"]);
        assert_eq!(q.content, ["net margin"]);
        assert_eq!(q.min_size, Some(2 * 1024 * 1024));
        assert!(q.text.is_empty() && q.phrases.is_empty());
    }

    #[test]
    fn unknown_operators_stay_words() {
        let q = parse("meeting 12:30 http://x", NOW);
        assert_eq!(q.text, "meeting 12:30 http://x");
        assert!(!q.has_filters());
        assert_eq!(parse("-12:30", NOW).text, "-12:30");
        assert_eq!(parse("bague or", NOW).text, "bague or");
    }

    #[test]
    fn dates() {
        let q = parse("modified:2026-03", NOW);
        assert_eq!(q.after, Some(days_from_civil(2026, 3, 1) * 86400));
        assert_eq!(q.before, Some(days_from_civil(2026, 4, 1) * 86400 - 1));
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2000, 3, 1), 11017);
        for d in [-1000, 0, 11017, 20000, 20718, 50000] {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
    }

    #[test]
    fn date_ranges_and_comparisons() {
        let day = |y, m, d| days_from_civil(y, m, d) * 86400;
        let q = parse("modified:2026-01..2026-03", NOW);
        assert_eq!((q.after, q.before), (Some(day(2026, 1, 1)), Some(day(2026, 4, 1) - 1)));
        let q = parse("created:>2026-06-01", NOW);
        assert_eq!((q.created_after, q.created_before), (Some(day(2026, 6, 2)), None));
        assert_eq!(parse("created:>=2026-06-01", NOW).created_after, Some(day(2026, 6, 1)));
        assert_eq!(parse("modified:<2026-06-01", NOW).before, Some(day(2026, 6, 1) - 1));
        assert_eq!(parse("modified:<=2026-06-01", NOW).before, Some(day(2026, 6, 2) - 1));
        let q = parse("modified:2026-05..", NOW);
        assert_eq!((q.after, q.before), (Some(day(2026, 5, 1)), None));
        assert!(parse("modified:..", NOW).after.is_none());
        assert_eq!(parse("modified:..", NOW).text, "modified:..");
    }

    #[test]
    fn named_periods() {
        let day = |y, m, d| days_from_civil(y, m, d) * 86400;
        let q = parse("modified:last-week", NOW);
        assert_eq!((q.after, q.before), (Some(day(2026, 9, 14)), Some(day(2026, 9, 21) - 1)));
        assert_eq!(parse("modified:this-week", NOW).after, Some(day(2026, 9, 21)));
        let q = parse("created:this-month", NOW);
        assert_eq!((q.created_after, q.created_before), (Some(day(2026, 9, 1)), None));
        let q = parse("modified:last_month", NOW);
        assert_eq!((q.after, q.before), (Some(day(2026, 8, 1)), Some(day(2026, 9, 1) - 1)));
        assert_eq!(parse("modified:thisyear", NOW).after, Some(day(2026, 1, 1)));
        let q = parse("modified:last-year", NOW);
        assert_eq!((q.after, q.before), (Some(day(2025, 1, 1)), Some(day(2026, 1, 1) - 1)));
        let jan = day(2027, 1, 15);
        let q = parse("modified:last-month", jan);
        assert_eq!((q.after, q.before), (Some(day(2026, 12, 1)), Some(day(2027, 1, 1) - 1)));
        // Sunday 2026-09-27 belongs to the week that began on Monday the 21st.
        assert_eq!(parse("modified:this-week", day(2026, 9, 27) + 3600).after, Some(day(2026, 9, 21)));
    }

    #[test]
    fn local_days() {
        let utc_day = days_from_civil(2026, 9, 21) * 86400;
        assert_eq!(parse("modified:today", NOW).after, Some(utc_day));
        // In Tokyo (UTC+9) it is already 23:13 on the 21st: the day began at 15:00 UTC on the 20th.
        assert_eq!(parse_at("modified:today", NOW, 540).after, Some(utc_day - 9 * 3600));
        assert_eq!(parse_at("modified:today", NOW, -600).after, Some(utc_day + 10 * 3600));
        let late = utc_day + 86400 + 3 * 3600 + 1800;
        assert_eq!(parse_at("modified:today", late, -240).after, Some(utc_day + 4 * 3600));
        let q = parse_at("modified:yesterday", NOW, 120);
        assert_eq!(q.after, Some(utc_day - 86400 - 7200));
        assert_eq!(q.before, Some(utc_day - 7200 - 1));
        let q = parse_at("modified:2026-03-14", NOW, 60);
        assert_eq!(q.after, Some(days_from_civil(2026, 3, 14) * 86400 - 3600));
        assert_eq!(q.before, Some(days_from_civil(2026, 3, 15) * 86400 - 3600 - 1));
    }

    #[test]
    fn huge_spans_do_not_overflow() {
        let q = parse("modified:9999999999999999y", NOW);
        assert_eq!(q.after, None);
        assert_eq!(q.text, "modified:9999999999999999y");
        let q = parse("modified:25000000000000h", NOW);
        assert!(q.after.is_some_and(|a| a <= NOW));
        assert_eq!(parse_span("99999999999999999999d"), None);
    }

    #[test]
    fn types_and_cjk_colon() {
        let q = parse("報告 type：sheet", NOW);
        assert_eq!(q.text, "報告");
        assert_eq!(q.groups, [Group::Sheet]);
        assert!(q.accepts("C:/a/b.xlsx", "xlsx", 10, 10, 0));
        assert!(!q.accepts("C:/a/b.pdf", "pdf", 10, 10, 0));
    }

    #[test]
    fn or_and_pipe() {
        for input in ["invoice OR receipt", "invoice | receipt", "invoice|receipt"] {
            let q = parse(input, NOW);
            let texts: Vec<&str> = q.any.iter().map(|b| b.text.as_str()).collect();
            assert_eq!(texts, ["invoice", "receipt"], "{input}");
            assert_eq!(q.text, "invoice receipt");
            assert_eq!(q.highlight_words(), "invoice receipt invoice receipt");
        }
    }

    #[test]
    fn grouping_distributes() {
        let q = parse("(invoice | receipt) ext:pdf 2026", NOW);
        assert_eq!(q.any.len(), 2);
        for (b, w) in q.any.iter().zip(["invoice 2026", "receipt 2026"]) {
            assert_eq!(b.text, w);
            assert_eq!(b.exts, ["pdf"]);
        }
        let q = parse("a b | c", NOW);
        let texts: Vec<&str> = q.any.iter().map(|b| b.text.as_str()).collect();
        assert_eq!(texts, ["a b", "c"]);
        let q = parse("((a | b) c", NOW);
        let texts: Vec<&str> = q.any.iter().map(|b| b.text.as_str()).collect();
        assert_eq!(texts, ["a c", "b c"]);
        assert_eq!(parse("a) b", NOW).text, "a) b");
        assert_eq!(parse("report(final) x", NOW).text, "report(final) x");
    }

    #[test]
    fn expansion_is_bounded() {
        let q = parse("(a|b) (c|d) (e|f) (g|h) (i|j) (k|l) (m|n)", NOW);
        assert_eq!(q.any.len(), MAX_BRANCHES);
    }

    #[test]
    fn phrases() {
        let q = parse(r#""net margin" report"#, NOW);
        assert_eq!(q.phrases, ["net margin"]);
        assert_eq!(q.text, "report");
        assert!(!q.is_empty());
        let q = parse(r#"-"first draft" «rapport annuel»"#, NOW);
        assert_eq!(q.exclude, ["first draft"]);
        assert_eq!(q.phrases, ["rapport annuel"]);
        assert_eq!(parse(r#"a "OR" b"#, NOW).phrases, ["OR"]);
    }

    #[test]
    fn exclusion_of_any_operator() {
        let q = parse("report -ext:pdf -tag:old -in:archive -has:note -name:draft", NOW);
        assert_eq!(q.text, "report");
        assert_eq!(q.not.len(), 5);
        assert!(q.accepts("C:/docs/a.docx", "docx", 1, 1, 0));
        assert!(!q.accepts("C:/docs/a.pdf", "pdf", 1, 1, 0));
        assert!(!q.accepts("C:/Archive/a.docx", "docx", 1, 1, 0));
        let q = parse("-(a | b) c", NOW);
        assert_eq!(q.exclude, ["a", "b"]);
        let q = parse("NOT ext:pdf x", NOW);
        assert_eq!(q.not.len(), 1);
        let q = parse("-(ext:pdf type:image) x", NOW);
        assert_eq!(q.any.len(), 2);
    }

    #[test]
    fn library_filters() {
        let q = parse("tag:clients rating:>=4 has:note", NOW);
        assert_eq!(q.tags, ["clients"]);
        assert_eq!(q.min_rating, Some(4));
        assert_eq!(q.has, [Has::Note]);
        assert!(q.uses_library());
        assert_eq!(parse("rating:4", NOW).min_rating, Some(4));
        assert_eq!(parse("rating:>3", NOW).min_rating, Some(4));
        assert_eq!(parse("rating:<3", NOW).max_rating, Some(2));
        assert_eq!(parse("rating:<=2", NOW).max_rating, Some(2));
        let q = parse("rating:2..4", NOW);
        assert_eq!((q.min_rating, q.max_rating), (Some(2), Some(4)));
        assert_eq!(parse("rating:0", NOW).max_rating, Some(0));
        assert_eq!(parse("rating:9", NOW).text, "rating:9");
        assert_eq!(parse("rating:>5", NOW).text, "rating:>5");
        assert_eq!(parse("has:tags", NOW).has, [Has::Tag]);
        assert_eq!(parse("has:cheese", NOW).text, "has:cheese");
    }

    #[test]
    fn created_falls_back_to_modified() {
        let q = parse("created:2026", NOW);
        let in_2026 = days_from_civil(2026, 5, 1) * 86400;
        let in_2025 = days_from_civil(2025, 5, 1) * 86400;
        assert!(q.accepts("a", "txt", 1, in_2025, in_2026));
        assert!(!q.accepts("a", "txt", 1, in_2026, in_2025));
        assert!(q.accepts("a", "txt", 1, in_2026, 0));
    }

    #[test]
    fn conditions_tighten() {
        let q = parse("modified:2026 modified:2026-03 size:>1kb size:>2kb", NOW);
        assert_eq!(q.after, Some(days_from_civil(2026, 3, 1) * 86400));
        assert_eq!(q.before, Some(days_from_civil(2026, 4, 1) * 86400 - 1));
        assert_eq!(q.min_size, Some(2048));
    }
}
