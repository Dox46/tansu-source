//! Binary formats of Office 97-2003 and Outlook, read without Office or its
//! filters: Outlook messages (.msg), Word (.doc), PowerPoint (.ppt) from OLE
//! compound files with the `cfb` crate, and Excel (.xls, .xlsb) with
//! `calamine`. All pure Rust.

use crate::extract::{decode, markup_to_text, NameOnly, Segment, MAX_CHARS, MAX_PART_BYTES};
use crate::formats::rtf_to_text;
use crate::opendoc::tidy;
use anyhow::{bail, Context, Result};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const MAX_STREAM: u64 = 64 * 1024 * 1024;

fn head(path: &Path, n: u64) -> Result<Vec<u8>> {
    let mut v = Vec::new();
    std::fs::File::open(path)?.take(n).read_to_end(&mut v)?;
    Ok(v)
}

pub(crate) fn is_cfb(head: &[u8]) -> bool {
    head.starts_with(&CFB_MAGIC)
}

fn encrypted() -> anyhow::Error {
    NameOnly(crate::db::ENCRYPTED.into()).into()
}

/// Third-party parsers meet every kind of broken file; a panic in one is
/// turned into an error so the worker carries on.
fn guarded<T>(f: impl FnOnce() -> Result<T>) -> Result<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(r) => r,
        Err(_) => bail!("malformed file"),
    }
}

fn read_stream<F: Read + Seek>(cf: &mut cfb::CompoundFile<F>, path: &str) -> Option<Vec<u8>> {
    let s = cf.open_stream(path).ok()?;
    let mut v = Vec::new();
    s.take(MAX_STREAM).read_to_end(&mut v).ok()?;
    Some(v)
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(i..i.checked_add(2)?)?.try_into().ok()?))
}

fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(i..i.checked_add(4)?)?.try_into().ok()?))
}

fn utf16(b: &[u8]) -> String {
    let units: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&units)
}

/// A file under an Office 97 or Outlook extension that is not an OLE file.
/// Word and Excel files saved as RTF, HTML or XML under the old extension
/// are common, and so are other programs' files named the same way (Tcl
/// message catalogs and installer data as .msg, search indexes as .doc):
/// text is read as text, anything else is found by name only.
fn not_ole(path: &Path, head: &[u8]) -> Result<Vec<Segment>> {
    let size = std::fs::metadata(path)?.len();
    if head.starts_with(b"{\\rtf") && size <= crate::extract::MAX_BINARY_BYTES {
        return Ok(vec![Segment { ocr: false, loc: None, text: rtf_to_text(&std::fs::read(path)?) }]);
    }
    let utf16 = matches!(head, [0xFF, 0xFE, ..] | [0xFE, 0xFF, ..]);
    if head.is_empty() || (head.contains(&0) && !utf16) || size > crate::extract::MAX_TEXT_BYTES {
        return Err(NameOnly(crate::db::BINARY.into()).into());
    }
    let src = decode(&std::fs::read(path)?);
    let text = if src.trim_start().starts_with('<') { markup_to_text(&src) } else { src };
    Ok(vec![Segment { ocr: false, loc: None, text }])
}

pub fn msg(path: &Path) -> Result<Vec<Segment>> {
    let h = head(path, 512)?;
    if !is_cfb(&h) {
        return not_ole(path, &h);
    }
    let file = std::fs::File::open(path)?;
    guarded(|| msg_from(cfb::CompoundFile::open(file).context("not an Outlook message")?))
}

const PT_UNICODE: u16 = 0x001F;
const PT_STRING8: u16 = 0x001E;
const PT_BINARY: u16 = 0x0102;

struct Msg<F> {
    cf: cfb::CompoundFile<F>,
    enc: &'static encoding_rs::Encoding,
}

impl<F: Read + Seek> Msg<F> {
    fn raw(&mut self, dir: &str, id: u16, ty: u16) -> Option<Vec<u8>> {
        read_stream(&mut self.cf, &format!("{dir}/__substg1.0_{id:04X}{ty:04X}"))
    }

    fn string(&mut self, dir: &str, id: u16) -> Option<String> {
        let s = if let Some(b) = self.raw(dir, id, PT_UNICODE) {
            utf16(&b)
        } else {
            let b = self.raw(dir, id, PT_STRING8)?;
            self.enc.decode_without_bom_handling(&b).0.into_owned()
        };
        let s = s.trim_end_matches('\0').trim().to_string();
        (!s.is_empty()).then_some(s)
    }

    fn props(&mut self, dir: &str, header: usize) -> HashMap<u32, u64> {
        let mut out = HashMap::new();
        let Some(b) = read_stream(&mut self.cf, &format!("{dir}/__properties_version1.0")) else { return out };
        let mut i = header;
        while i + 16 <= b.len() {
            if let (Some(tag), Some(lo), Some(hi)) = (u32_at(&b, i), u32_at(&b, i + 8), u32_at(&b, i + 12)) {
                out.insert(tag, u64::from(lo) | (u64::from(hi) << 32));
            }
            i += 16;
        }
        out
    }

    fn storages(&self, prefix: &str) -> Vec<String> {
        let mut v: Vec<String> = self.cf.read_root_storage().filter(|e| e.is_storage() && e.name().starts_with(prefix)).map(|e| format!("/{}", e.name())).collect();
        v.sort();
        v.truncate(2000);
        v
    }
}

/// "Name <address>", as the .eml reader writes people. Exchange-internal
/// addresses ("/O=ORG/OU=...") are not e-mail addresses: left out.
fn person(name: Option<String>, addr: Option<String>) -> String {
    let addr = addr.filter(|a| a.contains('@') && !a.starts_with('/'));
    match (name, addr) {
        (Some(n), Some(a)) if n != a => format!("{n} <{a}>"),
        (_, Some(a)) => a,
        (Some(n), None) => n,
        (None, None) => String::new(),
    }
}

fn filetime(ft: u64) -> Option<String> {
    if ft == 0 || ft == u64::MAX {
        return None;
    }
    let unix = (ft / 10_000_000) as i64 - 11_644_473_600;
    let d = mail_parser::DateTime::from_timestamp(unix);
    d.is_valid().then(|| d.to_rfc3339())
}

pub(crate) fn msg_from<F: Read + Seek>(cf: cfb::CompoundFile<F>) -> Result<Vec<Segment>> {
    let mut m = Msg { cf, enc: encoding_rs::WINDOWS_1252 };
    let props = m.props("", 32);
    // PR_INTERNET_CPID, then PR_MESSAGE_CODEPAGE: the code page of 8-bit strings.
    if let Some(enc) = [0x3FDE_0003u32, 0x3FFD_0003].iter().find_map(|t| props.get(t)).and_then(|cp| codepage::to_encoding(*cp as u16)) {
        m.enc = enc;
    }
    let mut head = Vec::new();
    if let Some(s) = m.string("", 0x0037) {
        head.push(s);
    }
    let from_name = m.string("", 0x0C1A).or_else(|| m.string("", 0x0042));
    let from_addr = [0x5D01, 0x0C1F, 0x5D02, 0x0065].iter().find_map(|id| m.string("", *id).filter(|a| a.contains('@') && !a.starts_with('/')));
    let from = person(from_name, from_addr);

    let (mut to, mut cc) = (Vec::new(), Vec::new());
    for dir in m.storages("__recip_version1.0_#") {
        let p = m.props(&dir, 8);
        let name = m.string(&dir, 0x3001);
        let addr = m.string(&dir, 0x39FE).or_else(|| m.string(&dir, 0x3003));
        let who = person(name, addr);
        if who.is_empty() {
            continue;
        }
        match p.get(&0x0C15_0003).map(|v| *v as u32) {
            Some(2) => cc.push(who),
            Some(3) => {} // Bcc: not in the .eml headers either
            _ => to.push(who),
        }
    }
    let names = |s: Option<String>| s.map(|s| s.split(';').map(str::trim).filter(|x| !x.is_empty()).map(String::from).collect::<Vec<_>>()).unwrap_or_default();
    if to.is_empty() && cc.is_empty() {
        to = names(m.string("", 0x0E04));
        cc = names(m.string("", 0x0E03));
    }
    for (label, who) in [("From", from), ("To", to.join(", ")), ("Cc", cc.join(", "))] {
        if !who.is_empty() {
            head.push(format!("{label}: {who}"));
        }
    }
    if let Some(d) = [0x0039_0040u32, 0x0E06_0040].iter().find_map(|t| props.get(t)).and_then(|ft| filetime(*ft)) {
        head.push(format!("Date: {d}"));
    }
    let mut segs = vec![Segment { ocr: false, loc: None, text: head.join("\n") }];

    let body = m
        .string("", 0x1000)
        .or_else(|| {
            let html = m.raw("", 0x1013, PT_BINARY).map(|b| decode(&b)).or_else(|| m.string("", 0x1013))?;
            Some(markup_to_text(&html))
        })
        .or_else(|| m.raw("", 0x1009, PT_BINARY).and_then(|b| lzfu(&b)).map(|rtf| rtf_to_text(&rtf)))
        .unwrap_or_default();
    segs.push(Segment { ocr: false, loc: None, text: body });

    let mut files = Vec::new();
    for dir in m.storages("__attach_version1.0_#") {
        if let Some(n) = m.string(&dir, 0x3707).or_else(|| m.string(&dir, 0x3704)).or_else(|| m.string(&dir, 0x3001)) {
            files.push(n);
        }
    }
    if !files.is_empty() {
        segs.push(Segment { ocr: false, loc: None, text: format!("Attachments: {}", files.join(", ")) });
    }
    Ok(segs)
}

const LZFU_PREBUF: &[u8] = b"{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx";

pub(crate) fn lzfu(src: &[u8]) -> Option<Vec<u8>> {
    let comp = u32_at(src, 0)? as usize;
    let raw = u32_at(src, 4)? as usize;
    let magic = u32_at(src, 8)?;
    let data = src.get(16..src.len().min(comp.saturating_add(4)).max(16))?;
    let cap = raw.min(MAX_PART_BYTES as usize);
    match magic {
        0x414C_454D => return Some(data[..data.len().min(cap)].to_vec()), // "MELA": stored as is
        0x7546_5A4C => {}                                                  // "LZFu"
        _ => return None,
    }
    let mut dict = [0u8; 4096];
    dict[..LZFU_PREBUF.len()].copy_from_slice(LZFU_PREBUF);
    let mut w = LZFU_PREBUF.len();
    let mut out = Vec::with_capacity(cap.min(1 << 20));
    let mut i = 0;
    'run: while i < data.len() {
        let ctrl = data[i];
        i += 1;
        for bit in 0..8 {
            if out.len() >= cap || i >= data.len() {
                break 'run;
            }
            if ctrl & (1 << bit) == 0 {
                let b = data[i];
                i += 1;
                out.push(b);
                dict[w] = b;
                w = (w + 1) % 4096;
            } else {
                let Some(pair) = data.get(i..i + 2) else { break 'run };
                i += 2;
                let v = u16::from_be_bytes([pair[0], pair[1]]) as usize;
                let (off, len) = (v >> 4, (v & 0xF) + 2);
                if off == w {
                    break 'run; // end marker
                }
                for k in 0..len {
                    let b = dict[(off + k) % 4096];
                    out.push(b);
                    dict[w] = b;
                    w = (w + 1) % 4096;
                }
            }
        }
    }
    out.truncate(cap);
    Some(out)
}

pub fn doc(path: &Path) -> Result<Vec<Segment>> {
    let h = head(path, 512)?;
    if !is_cfb(&h) {
        if h.starts_with(b"PK") {
            return crate::extract::office(path, |n| n == "word/document.xml", false);
        }
        return not_ole(path, &h);
    }
    let file = std::fs::File::open(path)?;
    let text = guarded(|| doc_text(&mut cfb::CompoundFile::open(file).context("not a Word document")?))?;
    Ok(vec![Segment { ocr: false, loc: None, text }])
}

struct Piece {
    cp: u32,
    end: u32,
    fc: u32,
    compressed: bool,
}

pub(crate) fn doc_text<F: Read + Seek>(cf: &mut cfb::CompoundFile<F>) -> Result<String> {
    let mut wd = cf.open_stream("/WordDocument").context("no WordDocument stream")?;
    let mut fib = Vec::new();
    (&mut wd).take(4096).read_to_end(&mut fib)?;
    if u16_at(&fib, 0) != Some(0xA5EC) {
        bail!("not a Word 97-2003 document");
    }
    let nfib = u16_at(&fib, 2).unwrap_or(0);
    let flags = u16_at(&fib, 0x0A).unwrap_or(0);
    if flags & 0x0100 != 0 {
        return Err(encrypted());
    }
    let fc_min = u32_at(&fib, 0x18).unwrap_or(0);
    let fc_mac = u32_at(&fib, 0x1C).unwrap_or(0);
    let mut raw = String::new();
    if nfib < 0x00C1 {
        // Word 6 and 95: one run of 8-bit text between fcMin and fcMac.
        let n = fc_mac.saturating_sub(fc_min).min(MAX_PART_BYTES as u32);
        let mut b = vec![0; n as usize];
        wd.seek(SeekFrom::Start(fc_min.into()))?;
        let got = read_full(&mut wd, &mut b)?;
        b.truncate(got);
        return Ok(clean_word(&decode(&b)));
    }
    // FibBase (32 bytes), then FibRgW, FibRgLw and FibRgFcLcb, each led by its count.
    let csw = u16_at(&fib, 32).context("short FIB")? as usize;
    let lw = 34 + csw * 2;
    let cslw = u16_at(&fib, lw).context("short FIB")? as usize;
    let rglw = lw + 2;
    let fclcb = rglw + cslw * 4;
    let cb = u16_at(&fib, fclcb).unwrap_or(0) as usize;
    let blob = fclcb + 2;
    let ccp = |k: usize| if k < cslw { u32_at(&fib, rglw + k * 4).unwrap_or(0) } else { 0 };
    // Stories in CP order: text, footnotes, headers, comments, endnotes, text boxes.
    let sizes = [ccp(3), ccp(4), ccp(5), ccp(7), ccp(8), ccp(9)];
    let keep = [true, true, false, true, true, true];
    let mut ranges = Vec::new();
    let mut at = 0u32;
    for (n, k) in sizes.iter().zip(keep) {
        if k && *n > 0 {
            ranges.push((at, at.saturating_add(*n)));
        }
        at = at.saturating_add(*n);
    }

    let table = if flags & 0x0200 != 0 { "/1Table" } else { "/0Table" };
    let pieces = (cb > 33)
        .then(|| Some((u32_at(&fib, blob + 33 * 8)?, u32_at(&fib, blob + 33 * 8 + 4)?)))
        .flatten()
        .filter(|(_, lcb)| *lcb > 0 && u64::from(*lcb) <= MAX_STREAM)
        .and_then(|(fc, lcb)| {
            let mut t = cf.open_stream(table).ok()?;
            t.seek(SeekFrom::Start(fc.into())).ok()?;
            let mut clx = Vec::new();
            t.take(lcb.into()).read_to_end(&mut clx).ok()?;
            pieces(&clx)
        });
    drop(wd);
    let mut wd = cf.open_stream("/WordDocument")?;
    match pieces {
        Some(pieces) => {
            for (a, b) in ranges {
                for p in pieces.iter().filter(|p| p.end > a && p.cp < b) {
                    if raw.len() > MAX_CHARS * 4 {
                        break;
                    }
                    let (s, e) = (p.cp.max(a), p.end.min(b));
                    let n = (e - s) as usize;
                    let (off, len) = if p.compressed { (u64::from(p.fc) / 2 + u64::from(s - p.cp), n) } else { (u64::from(p.fc) + 2 * u64::from(s - p.cp), 2 * n) };
                    let mut buf = vec![0; len.min(MAX_PART_BYTES as usize)];
                    if wd.seek(SeekFrom::Start(off)).is_err() {
                        continue;
                    }
                    let got = read_full(&mut wd, &mut buf)?;
                    buf.truncate(got);
                    if p.compressed {
                        raw.push_str(&encoding_rs::WINDOWS_1252.decode_without_bom_handling(&buf).0);
                    } else {
                        raw.push_str(&utf16(&buf));
                    }
                }
                raw.push('\r');
            }
        }
        None => {
            // No piece table: the main text as one run from fcMin.
            let wide = flags & 0x1000 != 0;
            let n = (sizes[0] as usize * if wide { 2 } else { 1 }).min(MAX_PART_BYTES as usize);
            let mut b = vec![0; n];
            wd.seek(SeekFrom::Start(fc_min.into()))?;
            let got = read_full(&mut wd, &mut b)?;
            b.truncate(got);
            raw = if wide { utf16(&b) } else { encoding_rs::WINDOWS_1252.decode_without_bom_handling(&b).0.into_owned() };
        }
    }
    Ok(clean_word(&raw))
}

fn read_full(r: &mut impl Read, buf: &mut [u8]) -> Result<usize> {
    let mut got = 0;
    while got < buf.len() {
        match r.read(&mut buf[got..])? {
            0 => break,
            n => got += n,
        }
    }
    Ok(got)
}

fn pieces(clx: &[u8]) -> Option<Vec<Piece>> {
    let mut i = 0;
    while i < clx.len() {
        match clx[i] {
            1 => i += 3 + u16_at(clx, i + 1)? as usize, // Prc: formatting, skipped
            2 => {
                let lcb = u32_at(clx, i + 1)? as usize;
                let plc = clx.get(i + 5..(i + 5).checked_add(lcb)?)?;
                if lcb < 16 {
                    return None;
                }
                let n = (lcb - 4) / 12;
                let mut out = Vec::with_capacity(n);
                for k in 0..n {
                    let (cp, end) = (u32_at(plc, k * 4)?, u32_at(plc, k * 4 + 4)?);
                    let fc = u32_at(plc, 4 * (n + 1) + k * 8 + 2)?;
                    if end > cp {
                        out.push(Piece { cp, end, fc: fc & !0x4000_0000, compressed: fc & 0x4000_0000 != 0 });
                    }
                }
                return Some(out);
            }
            _ => return None,
        }
    }
    None
}

pub(crate) fn clean_word(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut fields: Vec<bool> = Vec::new();
    for c in raw.chars() {
        match c {
            '\u{13}' => fields.push(false),
            '\u{14}' => {
                if let Some(f) = fields.last_mut() {
                    *f = true;
                }
            }
            '\u{15}' => {
                fields.pop();
            }
            _ if fields.iter().any(|f| !f) => {}
            '\u{07}' => {
                if out.ends_with('\t') {
                    out.pop();
                    out.push('\n');
                } else {
                    out.push('\t');
                }
            }
            '\r' | '\u{0B}' | '\u{0C}' | '\u{0E}' => out.push('\n'),
            '\t' => out.push('\t'),
            '\u{1E}' => out.push('-'),
            '\u{A0}' => out.push(' '),
            c if (c as u32) < 0x20 || c == '\u{FFFD}' => {}
            c => out.push(c),
        }
    }
    tidy(&out)
}

pub fn ppt(path: &Path) -> Result<Vec<Segment>> {
    let h = head(path, 512)?;
    if !is_cfb(&h) {
        return not_ole(path, &h);
    }
    let file = std::fs::File::open(path)?;
    guarded(|| {
        let mut cf = cfb::CompoundFile::open(file).context("not a PowerPoint presentation")?;
        if cf.exists("/EncryptedSummary") {
            return Err(encrypted());
        }
        let s = read_stream(&mut cf, "/PowerPoint Document").context("no PowerPoint Document stream")?;
        ppt_text(&s)
    })
}

#[derive(Default)]
struct PptState {
    dir: HashMap<u32, u32>,
    slides: Vec<(u32, Vec<String>)>,
    loose: Vec<String>,
    encrypted: bool,
    chars: usize,
}

fn walk(s: &[u8], mut pos: usize, end: usize, depth: u32, st: &mut PptState, slwt: bool, boiler: bool) {
    while pos + 8 <= end && st.chars < MAX_CHARS {
        let (Some(vi), Some(typ), Some(len)) = (u16_at(s, pos), u16_at(s, pos + 2), u32_at(s, pos + 4)) else { return };
        let body = pos + 8;
        let stop = body.saturating_add(len as usize).min(end);
        let container = vi & 0xF == 0xF;
        match typ {
            0x2F14 => st.encrypted = true, // CryptSession10Container
            0x0FF0 if container => {
                // SlideListWithText: instance 0 lists slides, 1 masters, 2 notes.
                let slides = vi >> 4 == 0;
                if slides {
                    st.slides.clear();
                }
                if depth < 32 {
                    walk(s, body, stop, depth + 1, st, slides, boiler || !slides);
                }
            }
            0x03F3 if slwt => st.slides.push((u32_at(s, body).unwrap_or(u32::MAX), Vec::new())),
            0x0FA0 | 0x0FA8 => {
                let b = &s[body.min(stop)..stop];
                let t = if typ == 0x0FA0 { utf16(b) } else { b.iter().map(|&c| c as char).collect() };
                let t = t.replace(['\r', '\u{0B}'], "\n");
                st.chars += t.len();
                if slwt {
                    if let Some(last) = st.slides.last_mut() {
                        last.1.push(t);
                    }
                } else if !boiler {
                    st.loose.push(t);
                }
            }
            0x1772 => {
                // PersistDirectoryAtom: persist ids to stream offsets; later
                // (incremental) saves come later in the stream and win.
                let mut i = body;
                while i + 4 <= stop {
                    let v = u32_at(s, i).unwrap_or(0);
                    let (id, n) = (v & 0xF_FFFF, (v >> 20) as usize);
                    i += 4;
                    for k in 0..n {
                        let Some(off) = u32_at(s, i).filter(|_| i + 4 <= stop) else { break };
                        st.dir.insert(id + k as u32, off);
                        i += 4;
                    }
                }
            }
            // Masters, notes and handouts hold template text, not slides.
            _ if container && depth < 32 => walk(s, body, stop, depth + 1, st, slwt, boiler || matches!(typ, 0x03F8 | 0x03F0 | 0x0FC9)),
            _ => {}
        }
        if stop <= pos {
            return;
        }
        pos = stop;
    }
}

pub(crate) fn ppt_text(s: &[u8]) -> Result<Vec<Segment>> {
    let mut st = PptState::default();
    walk(s, 0, s.len(), 0, &mut st, false, false);
    if st.encrypted {
        return Err(encrypted());
    }
    let mut segs = Vec::new();
    for (k, (pid, texts)) in st.slides.iter().enumerate() {
        let mut texts = texts.clone();
        // Text boxes that are not placeholders live in the slide's drawing.
        if let Some(&off) = st.dir.get(pid) {
            let off = off as usize;
            if u16_at(s, off + 2) == Some(0x03EE) {
                let len = u32_at(s, off + 4).unwrap_or(0) as usize;
                let mut sub = PptState::default();
                walk(s, off + 8, (off + 8).saturating_add(len).min(s.len()), 1, &mut sub, false, false);
                for t in sub.loose {
                    if !texts.contains(&t) {
                        texts.push(t);
                    }
                }
            }
        }
        segs.push(Segment { ocr: false, loc: Some(k as u32 + 1), text: tidy(&texts.join("\n")) });
    }
    if segs.iter().all(|s| s.text.is_empty()) {
        let mut texts: Vec<String> = Vec::new();
        for t in st.loose {
            if texts.last() != Some(&t) {
                texts.push(t);
            }
        }
        return Ok(vec![Segment { ocr: false, loc: None, text: tidy(&texts.join("\n")) }]);
    }
    Ok(segs)
}

pub fn workbook(path: &Path, ext: &str) -> Result<Vec<Segment>> {
    use calamine::Reader;
    let h = head(path, 512)?;
    if ext == "xlsb" {
        if !h.starts_with(b"PK") {
            bail!("not an Excel binary workbook");
        }
        // calamine inflates whole parts: refuse a zip bomb before it does.
        let file = std::fs::File::open(path)?;
        let mut zip = zip::ZipArchive::new(file).context("not a valid zip container")?;
        if (0..zip.len()).any(|i| zip.by_index_raw(i).map(|f| f.size() > 4 * MAX_PART_BYTES).unwrap_or(false)) {
            bail!("part too large");
        }
        let file = std::io::BufReader::new(std::fs::File::open(path)?);
        return guarded(|| {
            let mut wb: calamine::Xlsb<_> = calamine::Xlsb::new(file).map_err(|e| anyhow::anyhow!("xlsb: {e}"))?;
            let mut segs = Vec::new();
            let mut chars = 0;
            for name in wb.sheet_names() {
                if chars >= MAX_CHARS {
                    break;
                }
                let mut text = format!("{name}\n");
                if let Ok(mut cells) = wb.worksheet_cells_reader(&name) {
                    let mut row = None;
                    while let Ok(Some(cell)) = cells.next_cell() {
                        let v = match cell.get_value() {
                            calamine::DataRef::String(s) => s.clone(),
                            calamine::DataRef::SharedString(s) => s.to_string(),
                            calamine::DataRef::Int(i) => i.to_string(),
                            calamine::DataRef::Float(f) => f.to_string(),
                            calamine::DataRef::Bool(b) => b.to_string(),
                            calamine::DataRef::DateTime(d) => d.to_string(),
                            calamine::DataRef::DateTimeIso(s) | calamine::DataRef::DurationIso(s) => s.clone(),
                            _ => continue,
                        };
                        let r = cell.get_position().0;
                        if row.is_some() {
                            text.push(if row == Some(r) { '\t' } else { '\n' });
                        }
                        row = Some(r);
                        text.push_str(&v);
                        if chars + text.len() > MAX_CHARS * 4 {
                            break;
                        }
                    }
                }
                let text = tidy(&text);
                chars += text.chars().count();
                segs.push(Segment { ocr: false, loc: None, text });
            }
            Ok(segs)
        });
    }
    if !is_cfb(&h) {
        if h.starts_with(b"PK") {
            return crate::extract::office(path, |n| n == "xl/sharedStrings.xml" || (n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml")), false);
        }
        // Web exports: HTML tables or SpreadsheetML saved as .xls.
        return not_ole(path, &h);
    }
    let file = std::io::BufReader::new(std::fs::File::open(path)?);
    guarded(|| {
        let mut wb: calamine::Xls<_> = match calamine::Xls::new(file) {
            Ok(w) => w,
            Err(calamine::XlsError::Password) => return Err(encrypted()),
            Err(e) => bail!("xls: {e}"),
        };
        let mut segs = Vec::new();
        let mut chars = 0;
        for name in wb.sheet_names() {
            if chars >= MAX_CHARS {
                break;
            }
            let mut text = format!("{name}\n");
            if let Ok(range) = wb.worksheet_range(&name) {
                for row in range.rows() {
                    let cells: Vec<String> = row.iter().filter(|c| !matches!(c, calamine::Data::Empty | calamine::Data::Error(_))).map(|c| c.to_string()).collect();
                    if !cells.is_empty() {
                        text.push_str(&cells.join("\t"));
                        text.push('\n');
                    }
                    if chars + text.len() > MAX_CHARS * 4 {
                        break;
                    }
                }
            }
            let text = tidy(&text);
            chars += text.chars().count();
            segs.push(Segment { ocr: false, loc: None, text });
        }
        Ok(segs)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn put(cf: &mut cfb::CompoundFile<Cursor<Vec<u8>>>, path: &str, data: &[u8]) {
        cf.create_stream(path).unwrap().write_all(data).unwrap();
    }

    fn u16le(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(|c| c.to_le_bytes()).collect()
    }

    fn prop(tag: u32, v: u64) -> Vec<u8> {
        let mut b = tag.to_le_bytes().to_vec();
        b.extend(6u32.to_le_bytes());
        b.extend(v.to_le_bytes());
        b
    }

    fn lzfu_literal(raw: &[u8]) -> Vec<u8> {
        let mut data = Vec::new();
        let mut w = LZFU_PREBUF.len();
        let mut chunks = raw.chunks(8).peekable();
        loop {
            let chunk = chunks.next().unwrap_or(&[]);
            if chunk.len() == 8 {
                data.push(0);
                data.extend(chunk);
                w = (w + 8) % 4096;
                if chunks.peek().is_some() {
                    continue;
                }
                data.push(1);
            } else {
                data.push(1 << chunk.len());
                data.extend(chunk);
                w = (w + chunk.len()) % 4096;
            }
            data.extend(((w as u16) << 4).to_be_bytes());
            break;
        }
        let mut out = ((data.len() + 12) as u32).to_le_bytes().to_vec();
        out.extend((raw.len() as u32).to_le_bytes());
        out.extend(0x7546_5A4Cu32.to_le_bytes());
        out.extend(0u32.to_le_bytes());
        out.extend(data);
        out
    }

    fn sample_msg(with_plain_body: bool) -> Vec<u8> {
        let mut cf = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        put(&mut cf, "/__substg1.0_0037001F", &u16le("Devis rénovation 2026"));
        put(&mut cf, "/__substg1.0_0C1A001F", &u16le("Marie Dupont"));
        put(&mut cf, "/__substg1.0_0C1F001F", &u16le("/O=EXCHANGE/OU=FIRST/CN=MDUPONT"));
        put(&mut cf, "/__substg1.0_5D01001F", &u16le("marie@example.fr"));
        if with_plain_body {
            put(&mut cf, "/__substg1.0_1000001F", &u16le("Bonjour,\r\nvoici le devis.\0"));
        } else {
            put(&mut cf, "/__substg1.0_10090102", &lzfu_literal(br"{\rtf1\ansi Bonjour depuis \b RTF\b0 .\par}"));
        }
        let ft = (1_768_469_400u64 + 11_644_473_600) * 10_000_000;
        let mut props = vec![0u8; 32];
        props.extend(prop(0x0039_0040, ft));
        props.extend(prop(0x3FFD_0003, 1252));
        put(&mut cf, "/__properties_version1.0", &props);
        for (i, (name, addr, ty)) in [("Paul Martin", "paul@example.fr", 1u64), ("Léa", "lea@example.fr", 2), ("Caché", "bcc@example.fr", 3)].iter().enumerate() {
            let dir = format!("/__recip_version1.0_#{i:08X}");
            cf.create_storage(&dir).unwrap();
            put(&mut cf, &format!("{dir}/__substg1.0_3001001F"), &u16le(name));
            put(&mut cf, &format!("{dir}/__substg1.0_39FE001F"), &u16le(addr));
            let mut p = vec![0u8; 8];
            p.extend(prop(0x0C15_0003, *ty));
            put(&mut cf, &format!("{dir}/__properties_version1.0"), &p);
        }
        cf.create_storage("/__attach_version1.0_#00000000").unwrap();
        put(&mut cf, "/__attach_version1.0_#00000000/__substg1.0_3707001F", &u16le("devis-final.pdf"));
        cf.create_storage("/__attach_version1.0_#00000001").unwrap();
        put(&mut cf, "/__attach_version1.0_#00000001/__substg1.0_3704001E", b"PLAN~1.DWG");
        cf.flush().unwrap();
        cf.into_inner().into_inner()
    }

    #[test]
    fn reads_msg_like_eml() {
        let segs = msg_from(cfb::CompoundFile::open(Cursor::new(sample_msg(true))).unwrap()).unwrap();
        assert_eq!(
            segs[0].text,
            "Devis rénovation 2026\nFrom: Marie Dupont <marie@example.fr>\nTo: Paul Martin <paul@example.fr>\nCc: Léa <lea@example.fr>\nDate: 2026-01-15T09:30:00Z"
        );
        assert_eq!(segs[1].text, "Bonjour,\r\nvoici le devis.");
        assert_eq!(segs[2].text, "Attachments: devis-final.pdf, PLAN~1.DWG");

        let segs = msg_from(cfb::CompoundFile::open(Cursor::new(sample_msg(false))).unwrap()).unwrap();
        assert_eq!(segs[1].text, "Bonjour depuis RTF.");

        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("m.msg");
        std::fs::write(&p, sample_msg(true)).unwrap();
        let all: String = crate::extract::extract(&p).unwrap().into_iter().map(|s| s.text).collect();
        assert!(all.contains("voici le devis"));
    }

    #[test]
    fn lzfu_matches_the_spec_example() {
        assert_eq!(LZFU_PREBUF.len(), 207);
        let comp = [
            0x2d, 0x00, 0x00, 0x00, 0x2b, 0x00, 0x00, 0x00, 0x4c, 0x5a, 0x46, 0x75, 0xf1, 0xc5, 0xc7, 0xa7, 0x03, 0x00, 0x0a, 0x00, 0x72, 0x63, 0x70, 0x67, 0x31, 0x32, 0x35, 0x42, 0x32,
            0x0a, 0xf3, 0x20, 0x68, 0x65, 0x6c, 0x09, 0x00, 0x20, 0x62, 0x77, 0x05, 0xb0, 0x6c, 0x64, 0x7d, 0x0a, 0x80, 0x0f, 0xa0,
        ];
        assert_eq!(lzfu(&comp).unwrap(), b"{\\rtf1\\ansi\\ansicpg1252\\pard hello world}\r\n");
        let raw = b"{\\rtf1 abcdefghijklmnop}";
        assert_eq!(lzfu(&lzfu_literal(raw)).unwrap(), raw);
    }

    fn sample_doc() -> Vec<u8> {
        let part1 = "Bonjour \u{13} HYPERLINK \"http://x\" \u{14}le lien\u{15} café\r";
        let part2 = "会议记录\u{7}B\u{7}\u{7}fin\r";
        let n1 = part1.chars().count() as u32;
        let n2 = part2.chars().count() as u32;
        let mut wd = vec![0u8; 2048];
        wd[0..2].copy_from_slice(&0xA5ECu16.to_le_bytes());
        wd[2..4].copy_from_slice(&0x00C1u16.to_le_bytes());
        wd[0x0A..0x0C].copy_from_slice(&0x0200u16.to_le_bytes());
        wd[32..34].copy_from_slice(&14u16.to_le_bytes());
        let lw = 34 + 28;
        wd[lw..lw + 2].copy_from_slice(&22u16.to_le_bytes());
        wd[lw + 2 + 12..lw + 2 + 16].copy_from_slice(&(n1 + n2).to_le_bytes());
        let fclcb = lw + 2 + 88;
        wd[fclcb..fclcb + 2].copy_from_slice(&93u16.to_le_bytes());
        let clx_at = fclcb + 2 + 33 * 8;
        let (b1, _, _) = encoding_rs::WINDOWS_1252.encode(part1);
        wd[1024..1024 + b1.len()].copy_from_slice(&b1);
        let b2 = u16le(part2);
        wd[1200..1200 + b2.len()].copy_from_slice(&b2);
        let mut plc = Vec::new();
        for cp in [0, n1, n1 + n2] {
            plc.extend(cp.to_le_bytes());
        }
        for fc in [(1024u32 * 2) | 0x4000_0000, 1200] {
            plc.extend(0u16.to_le_bytes());
            plc.extend(fc.to_le_bytes());
            plc.extend(0u16.to_le_bytes());
        }
        let mut clx = vec![1u8, 2, 0, 0xAA, 0xBB, 2];
        clx.extend((plc.len() as u32).to_le_bytes());
        clx.extend(&plc);
        let mut table = vec![0u8; 100];
        table.extend(&clx);
        wd[clx_at..clx_at + 4].copy_from_slice(&100u32.to_le_bytes());
        wd[clx_at + 4..clx_at + 8].copy_from_slice(&(clx.len() as u32).to_le_bytes());
        let mut cf = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        put(&mut cf, "/WordDocument", &wd);
        put(&mut cf, "/1Table", &table);
        cf.flush().unwrap();
        cf.into_inner().into_inner()
    }

    #[test]
    fn reads_doc_piece_table() {
        let text = doc_text(&mut cfb::CompoundFile::open(Cursor::new(sample_doc())).unwrap()).unwrap();
        assert_eq!(text, "Bonjour le lien café\n会议记录\tB\nfin");
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("w.doc");
        std::fs::write(&p, sample_doc()).unwrap();
        assert_eq!(crate::extract::extract(&p).unwrap()[0].text, text);
        std::fs::write(&p, br"{\rtf1\ansi Ancien format\par}").unwrap();
        assert_eq!(crate::extract::extract(&p).unwrap()[0].text, "Ancien format");
    }

    #[test]
    fn same_extension_other_programs() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("fr.msg");
        std::fs::write(&p, "::msgcat::mcset fr \"Cancel\" \"Annuler\"
").unwrap();
        assert!(crate::extract::extract(&p).unwrap()[0].text.contains("Annuler"));
        let p = dir.path().join("unins000.msg");
        std::fs::write(&p, b"Inno Setup Messages (6.0.0)  ").unwrap();
        let e = crate::extract::extract(&p).unwrap_err();
        assert_eq!(e.downcast_ref::<NameOnly>().map(|n| n.0.as_str()), Some(crate::db::BINARY));
        let p = dir.path().join("_0.doc");
        std::fs::write(&p, [0x3f, 0xd7, 0x6c, 0x17, 0, 0, 0, 0]).unwrap();
        assert!(crate::extract::extract(&p).unwrap_err().downcast_ref::<NameOnly>().is_some());
    }

    #[test]
    fn word_fields_and_marks() {
        assert_eq!(clean_word("a\u{13}PAGE\u{15}b"), "ab");
        assert_eq!(clean_word("x\u{13}IF \u{13}REF y\u{14}in\u{15}\u{14}out\u{15}z"), "xoutz");
        assert_eq!(clean_word("\u{15}\u{14}stray\u{1}\u{8}"), "stray");
    }

    fn rec(ver_inst: u16, typ: u16, body: &[u8]) -> Vec<u8> {
        let mut r = ver_inst.to_le_bytes().to_vec();
        r.extend(typ.to_le_bytes());
        r.extend((body.len() as u32).to_le_bytes());
        r.extend(body);
        r
    }

    fn sample_ppt() -> Vec<u8> {
        let textbox = rec(0x000F, 0xF00D, &rec(0, 0x0FA0, &u16le("Encadré libre")));
        let slide2 = rec(0x000F, 0x03EE, &rec(0x000F, 0xF002, &textbox));
        let master = rec(0x000F, 0x03F8, &rec(0, 0x0FA8, b"Click to edit Master title style"));
        let mut list = Vec::new();
        list.extend(rec(0, 0x03F3, &8u32.to_le_bytes()));
        list.extend(rec(0, 0x0F9F, &0u32.to_le_bytes()));
        list.extend(rec(0, 0x0FA0, &u16le("Présentation annuelle\rSous-titre")));
        list.extend(rec(0, 0x03F3, &9u32.to_le_bytes()));
        list.extend(rec(0, 0x0FA8, b"R\xe9sultats"));
        let doc = rec(0x000F, 0x03E8, &rec(0x000F, 0x0FF0, &list));
        let mut s = Vec::new();
        s.extend(doc);
        s.extend(master);
        let slide2_at = s.len() as u32;
        s.extend(slide2);
        let mut dir = ((1u32 << 20) | 9).to_le_bytes().to_vec();
        dir.extend(slide2_at.to_le_bytes());
        s.extend(rec(0, 0x1772, &dir));
        s
    }

    #[test]
    fn reads_ppt_per_slide() {
        let segs = ppt_text(&sample_ppt()).unwrap();
        assert_eq!(segs, vec![Segment { ocr: false, loc: Some(1), text: "Présentation annuelle\nSous-titre".into() }, Segment { ocr: false, loc: Some(2), text: "Résultats\nEncadré libre".into() }]);
        let mut cf = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        put(&mut cf, "/PowerPoint Document", &sample_ppt());
        cf.flush().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("p.ppt");
        std::fs::write(&p, cf.into_inner().into_inner()).unwrap();
        assert_eq!(crate::extract::extract(&p).unwrap().len(), 2);
        let loose = [rec(0x000F, 0x03F8, &rec(0, 0x0FA8, b"Master")), rec(0x000F, 0x03EE, &rec(0, 0x0FA8, b"Seul texte"))].concat();
        assert_eq!(ppt_text(&loose).unwrap(), vec![Segment { ocr: false, loc: None, text: "Seul texte".into() }]);
    }

    #[test]
    fn xls_errors_are_clean() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("t.xls");
        std::fs::write(&p, "<table><tr><td>Nom</td><td>Total</td></tr></table>").unwrap();
        assert_eq!(crate::extract::extract(&p).unwrap()[0].text, "Nom Total");
        let mut cf = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        put(&mut cf, "/Workbook", &[9, 8, 7, 6, 5, 4, 3, 2, 1]);
        cf.flush().unwrap();
        std::fs::write(&p, cf.into_inner().into_inner()).unwrap();
        assert!(crate::extract::extract(&p).is_err());
        let p = dir.path().join("t.xlsb");
        std::fs::write(&p, b"PK\x03\x04garbage").unwrap();
        assert!(crate::extract::extract(&p).is_err());
    }

    #[test]
    fn malformed_input_never_panics() {
        let mut rng = 0x2545_F491_4F6C_DD1Du64;
        let mut next = || {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng
        };
        let samples = [sample_msg(true), sample_msg(false), sample_doc()];
        for (k, good) in samples.iter().enumerate() {
            for round in 0..60 {
                let mut b = good.clone();
                if round % 2 == 0 {
                    b.truncate(next() as usize % b.len());
                } else {
                    for _ in 0..1 + next() % 40 {
                        let i = next() as usize % b.len();
                        b[i] = next() as u8;
                    }
                }
                let _ = guarded(|| {
                    let cf = cfb::CompoundFile::open(Cursor::new(b))?;
                    if k == 2 {
                        let mut cf = cf;
                        doc_text(&mut cf).map(|_| ())
                    } else {
                        msg_from(cf).map(|_| ())
                    }
                });
            }
        }
        let ppt = sample_ppt();
        for round in 0..300 {
            let mut b = ppt.clone();
            if round % 2 == 0 {
                b.truncate(next() as usize % b.len());
            } else {
                for _ in 0..1 + next() % 20 {
                    let i = next() as usize % b.len();
                    b[i] = next() as u8;
                }
            }
            let _ = ppt_text(&b);
        }
        for n in 0..64 {
            let junk: Vec<u8> = (0..n * 7).map(|_| next() as u8).collect();
            let _ = lzfu(&junk);
            let _ = pieces(&junk);
            let mut l = lzfu_literal(b"{\\rtf1 x}");
            l.truncate(n.min(l.len()));
            let _ = lzfu(&l);
        }
        let _ = clean_word("\u{13}\u{13}\u{14}\u{7}\u{7}\u{7}");
    }
}
