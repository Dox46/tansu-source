//! Text extraction. Runs inside the isolated worker process (see worker.rs),
//! so a malformed file can panic or hang here without hurting the index.

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Segment {
    pub loc: Option<u32>,
    pub text: String,
    /// The text was recognised in a picture of the page (a scan, a photo),
    /// not read from the file: it may differ from what the page shows.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ocr: bool,
}

pub const MAX_TEXT_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_BINARY_BYTES: u64 = 256 * 1024 * 1024;
pub const MAX_CHARS: usize = 4_000_000;
/// Largest part of a zipped document (docx, xlsx, epub...) decompressed. A
/// real document.xml or sheet is far below this; a zip bomb is not.
pub const MAX_PART_BYTES: u64 = 32 * 1024 * 1024;
pub const DEFAULT_BUDGET: Duration = Duration::from_secs(75);

#[derive(Debug, Clone, PartialEq)]
pub struct NameOnly(pub String);

impl std::fmt::Display for NameOnly {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for NameOnly {}

/// The file's content is in the cloud only (OneDrive Files On-Demand,
/// iCloud Drive "optimise storage"). Opening it would download it, perhaps
/// gigabytes over a metered link, so it is indexed by name until it is
/// on this computer. Reading the metadata does not download anything.
#[allow(unused_variables)]
pub fn is_cloud_only(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_OFFLINE: u32 = 0x1000;
        const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x4_0000;
        const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
        meta.file_attributes() & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS) != 0
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        meta.st_flags() & SF_DATALESS != 0
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        false
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Text,
    Html,
    Pdf,
    Docx,
    Pptx,
    Xlsx,
    OpenDocument,
    Epub,
    Image,
    Rtf,
    Email,
    Msg,
    Doc,
    Xls,
    Ppt,
    Zip,
}

const TEXT_EXT: &[&str] = &[
    "txt", "md", "markdown", "rst", "org", "csv", "tsv", "log", "json", "jsonl", "xml", "yaml", "yml",
    "toml", "ini", "cfg", "conf", "srt", "vtt", "tex", "bib", "sql", "rs", "py", "js", "mjs",
    "cjs", "ts", "tsx", "jsx", "go", "java", "kt", "kts", "c", "h", "cc", "cpp", "hpp", "cs", "rb",
    "php", "swift", "m", "scala", "lua", "pl", "r", "dart", "sh", "bash", "zsh", "ps1", "bat", "cmd",
    "vue", "svelte", "css", "scss", "less", "gradle", "properties", "env", "dockerfile", "makefile",
];

const TEXT_NAMES: &[&str] = &["dockerfile", "containerfile", "makefile", "gnumakefile", "jenkinsfile", "vagrantfile"];

pub fn kind_for_file(name: &str) -> Option<Kind> {
    let path = Path::new(name);
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => kind_for(ext),
        None => {
            let n = name.to_ascii_lowercase();
            TEXT_NAMES.contains(&n.as_str()).then_some(Kind::Text)
        }
    }
}

pub fn kind_for(ext: &str) -> Option<Kind> {
    let e = ext.to_ascii_lowercase();
    Some(match e.as_str() {
        "pdf" => Kind::Pdf,
        "docx" | "docm" | "dotx" => Kind::Docx,
        "pptx" | "pptm" => Kind::Pptx,
        "xlsx" | "xlsm" => Kind::Xlsx,
        "odt" | "ods" | "odp" | "odg" | "ott" | "ots" | "otp" | "otg" | "fodt" | "fods" | "fodp" | "fodg" => Kind::OpenDocument,
        "epub" => Kind::Epub,
        "rtf" => Kind::Rtf,
        "eml" => Kind::Email,
        "msg" => Kind::Msg,
        "doc" | "dot" => Kind::Doc,
        "xls" | "xlt" | "xlsb" => Kind::Xls,
        "ppt" | "pps" | "pot" => Kind::Ppt,
        "zip" => Kind::Zip,
        "html" | "htm" | "xhtml" => Kind::Html,
        _ if TEXT_EXT.contains(&e.as_str()) => Kind::Text,
        _ if crate::photos::PHOTO_EXT.contains(&e.as_str()) && crate::ocr::available() => Kind::Image,
        _ => return None,
    })
}

pub fn extract(path: &Path) -> Result<Vec<Segment>> {
    extract_until(path, Instant::now() + DEFAULT_BUDGET)
}

/// Reads the text of a file. Slow readers (OCR of scanned PDFs) stop at
/// `deadline` and keep what they have read; the caller kills the reader a
/// little after it. An error holding a [`NameOnly`] means the file is to be
/// found by name only.
pub fn extract_until(path: &Path, deadline: Instant) -> Result<Vec<Segment>> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let kind = kind_for_file(name).context("unsupported type")?;
    let meta = std::fs::metadata(path)?;
    if is_cloud_only(&meta) {
        return Err(NameOnly(crate::db::CLOUD_ONLY.into()).into());
    }
    let size = meta.len();
    // Look before judging by size: a 2 GB video named .ts is not too large
    // a TypeScript file, it is not one at all.
    if matches!(kind, Kind::Text | Kind::Html) {
        let mut head = Vec::with_capacity(SNIFF_BYTES);
        std::fs::File::open(path)?.take(SNIFF_BYTES as u64).read_to_end(&mut head)?;
        if looks_binary(&head, &ext) {
            return Err(NameOnly(crate::db::BINARY.into()).into());
        }
    }
    let limit = if matches!(kind, Kind::Text | Kind::Html) { MAX_TEXT_BYTES } else { MAX_BINARY_BYTES };
    if size > limit {
        bail!("file too large ({size} bytes)");
    }
    // Office Open XML saved with a password is an OLE file holding an
    // encrypted package, not a zip.
    if matches!(kind, Kind::Docx | Kind::Pptx | Kind::Xlsx) {
        let mut head = [0u8; 8];
        let n = std::fs::File::open(path)?.read(&mut head)?;
        if crate::legacy::is_cfb(&head[..n]) {
            return Err(NameOnly(crate::db::ENCRYPTED.into()).into());
        }
    }
    let mut segs = match kind {
        Kind::Text => vec![Segment { ocr: false, loc: None, text: decode(&std::fs::read(path)?) }],
        Kind::Html => vec![Segment { ocr: false, loc: None, text: markup_to_text(&decode(&std::fs::read(path)?)) }],
        Kind::Pdf => pdf(path, deadline)?,
        Kind::Docx => office(path, |n| n == "word/document.xml" || n.starts_with("word/footnotes") || n.starts_with("word/endnotes"), false)?,
        Kind::Pptx => office(path, |n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"), true)?,
        Kind::Xlsx => office(path, |n| n == "xl/sharedStrings.xml" || (n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml")), false)?,
        Kind::OpenDocument => crate::opendoc::opendocument(path, &ext)?,
        Kind::Epub => crate::opendoc::epub(path)?,
        Kind::Image => crate::ocr::read(path)?,
        Kind::Rtf => vec![Segment { ocr: false, loc: None, text: crate::formats::rtf_to_text(&std::fs::read(path)?) }],
        Kind::Email => crate::formats::eml(path)?,
        Kind::Msg => crate::legacy::msg(path)?,
        Kind::Doc => crate::legacy::doc(path)?,
        Kind::Xls => crate::legacy::workbook(path, &ext)?,
        Kind::Ppt => crate::legacy::ppt(path)?,
        Kind::Zip => crate::formats::zip(path)?,
    };
    let mut budget = MAX_CHARS;
    segs.retain_mut(|s| {
        if budget == 0 {
            return false;
        }
        let n = s.text.chars().count();
        if n > budget {
            s.text = s.text.chars().take(budget).collect();
        }
        budget = budget.saturating_sub(n);
        !s.text.trim().is_empty()
    });
    Ok(segs)
}

const SNIFF_BYTES: usize = 8192;

/// Binary content under a text extension: a NUL byte near the start (text in
/// UTF-16 or UTF-32 has NULs too, but starts with a byte order mark), or for
/// ".ts" the 0x47 sync byte every 188 bytes of an MPEG transport stream.
fn looks_binary(head: &[u8], ext: &str) -> bool {
    if let Some((enc, _)) = encoding_rs::Encoding::for_bom(head) {
        if enc != encoding_rs::UTF_8 {
            return false;
        }
    }
    if ext == "ts" && head.len() > 188 && head[0] == 0x47 && head[188] == 0x47 {
        return true;
    }
    head.iter().take(SNIFF_BYTES).any(|b| *b == 0)
}

/// Decodes bytes in any encoding: BOMs first, then strict UTF-8, then a
/// statistical guess (GBK, Big5, Shift_JIS, EUC-KR, Windows-125x, KOI8...).
pub fn decode(bytes: &[u8]) -> String {
    if let Some((enc, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        return enc.decode_without_bom_handling(&bytes[bom..]).0.into_owned();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_owned();
    }
    let mut det = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Allow);
    det.feed(bytes, true);
    let enc = det.guess(None, chardetng::Utf8Detection::Allow);
    enc.decode_without_bom_handling(bytes).0.into_owned()
}

fn pdf(path: &Path, deadline: Instant) -> Result<Vec<Segment>> {
    let bytes = std::fs::read(path)?;
    if is_encrypted_pdf(&bytes) {
        return encrypted_pdf(path, &bytes, deadline);
    }
    let pages = match pdf_extract::extract_text_from_mem_by_pages(&bytes) {
        Ok(p) => p,
        // Some scans are not readable as text at all; the page images may be.
        Err(e) => {
            let ocr = scan(path, deadline);
            return if ocr.is_empty() { Err(anyhow::anyhow!("pdf: {e}")) } else { Ok(ocr) };
        }
    };
    if is_scan(&pages) {
        // The deadline counts from the start of the file, not of the OCR:
        // reading the text layer may already have used much of the time.
        let ocr = scan(path, deadline);
        if letters(&ocr.iter().map(|s| s.text.as_str()).collect::<String>()) > letters(&pages.concat()) {
            return Ok(ocr);
        }
    }
    Ok(pages
        .into_iter()
        .enumerate()
        // Glyphs the PDF gives no character for come out as U+FFFD: noise.
        .map(|(i, text)| Segment { ocr: false, loc: Some(i as u32 + 1), text: text.replace('\u{FFFD}', "") })
        .collect())
}

/// The trailer names an /Encrypt dictionary. pdf-extract reads such files as
/// having no pages at all, without an error, so they must be caught first.
fn is_encrypted_pdf(bytes: &[u8]) -> bool {
    match lopdf::Document::load_mem(bytes) {
        Ok(doc) => doc.trailer.get(b"Encrypt").is_ok(),
        Err(_) => false,
    }
}

/// An encrypted PDF opens without a password when only its permissions are
/// locked (no printing, no copying), which is common for statements and
/// e-books. Read it if any reader can; otherwise it needs a password.
fn encrypted_pdf(path: &Path, bytes: &[u8], deadline: Instant) -> Result<Vec<Segment>> {
    if let Ok(doc) = lopdf::Document::load_mem_with_options(bytes, lopdf::LoadOptions::with_password("")) {
        let pages: Vec<String> = doc
            .get_pages()
            .keys()
            .map(|&n| {
                let mut s = String::new();
                let mut out = pdf_extract::PlainTextOutput::new(&mut s);
                let _ = pdf_extract::output_doc_page(&doc, &mut out, n);
                s
            })
            .collect();
        if letters(&pages.concat()) > 0 {
            return Ok(pages
                .into_iter()
                .enumerate()
                .map(|(i, text)| Segment { ocr: false, loc: Some(i as u32 + 1), text: text.replace('\u{FFFD}', "") })
                .collect());
        }
    }
    // The system's PDF renderer (Windows) opens more of them than lopdf does.
    let ocr = scan(path, deadline);
    if !ocr.is_empty() {
        return Ok(ocr);
    }
    Err(NameOnly(crate::db::ENCRYPTED.into()).into())
}

fn scan(path: &Path, deadline: Instant) -> Vec<Segment> {
    crate::ocr::read_pdf(path, deadline).unwrap_or_else(|e| {
        if crate::env_os("TRACE").is_some() {
            eprintln!("scan {}: {e:#}", path.display());
        }
        Vec::new()
    })
}

fn is_scan(pages: &[String]) -> bool {
    !pages.is_empty() && letters(&pages.concat()) < 25 * pages.len()
}

fn letters(s: &str) -> usize {
    s.chars().filter(|c| c.is_alphanumeric()).count()
}

pub(crate) fn office(path: &Path, want: impl Fn(&str) -> bool, numbered: bool) -> Result<Vec<Segment>> {
    let file = std::fs::File::open(path)?;
    let mut zip = zip::ZipArchive::new(file).context("not a valid zip container")?;
    let mut names: Vec<String> = zip.file_names().filter_map(|n| n.ok()).filter(|n| want(n)).map(|n| n.into_owned()).collect();
    names.sort_by_key(|n| {
        let digits: String = n.chars().filter(|c| c.is_ascii_digit()).collect();
        (digits.parse::<u64>().unwrap_or(0), n.clone())
    });
    let mut out = Vec::new();
    // Only MAX_CHARS are kept in the end: stop unpacking once there are that
    // many, rather than inflating every part of a huge workbook.
    let mut chars = 0;
    for (i, name) in names.iter().enumerate() {
        if chars >= MAX_CHARS {
            break;
        }
        let part = zip.by_name(name)?;
        if part.size() > MAX_PART_BYTES {
            continue;
        }
        // The declared size may lie; never read past the cap.
        let mut buf = Vec::with_capacity(part.size() as usize);
        part.take(MAX_PART_BYTES).read_to_end(&mut buf)?;
        let xml = decode(&buf);
        drop(buf);
        let text = if name.starts_with("xl/worksheets/") { markup_to_text(&drop_shared_refs(&xml)) } else { markup_to_text(&xml) };
        chars += text.chars().count();
        out.push(Segment { ocr: false, loc: if numbered { Some(i as u32 + 1) } else { None }, text });
    }
    Ok(out)
}

/// In a worksheet, a cell with t="s" holds the number of a string in
/// sharedStrings.xml, not text: "<c r="A1" t="s"><v>17</v></c>". The strings
/// themselves are indexed from sharedStrings.xml; drop these cells so the
/// numbers 0, 1, 2... are not indexed as if they were in the sheet.
fn drop_shared_refs(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(at) = rest.find("<c") {
        let after = &rest[at + 2..];
        if !after.starts_with([' ', '>', '\t', '\r', '\n', '/']) {
            out.push_str(&rest[..at + 2]);
            rest = after;
            continue;
        }
        let Some(end) = after.find('>') else { break };
        let tag = &after[..end];
        let shared = tag.trim_end_matches('/').split_whitespace().any(|a| a == "t=\"s\"" || a == "t='s'");
        out.push_str(&rest[..at]);
        if !shared {
            out.push_str(&rest[at..at + 2 + end + 1]);
            rest = &after[end + 1..];
        } else if tag.ends_with('/') {
            rest = &after[end + 1..];
        } else {
            rest = match after.find("</c>") {
                Some(close) => &after[close + 4..],
                None => "",
            };
        }
    }
    out.push_str(rest);
    out
}

pub fn markup_to_text(src: &str) -> String {
    let mut out = String::with_capacity(src.len() / 2);
    let b = src.as_bytes();
    let mut i = 0;
    let mut skip_until: Option<&'static str> = None;
    while i < b.len() {
        if b[i] == b'<' {
            let end = match src[i..].find('>') {
                Some(e) => i + e,
                None => break,
            };
            let tag = &src[i + 1..end];
            let lower = tag.trim_start_matches('/').split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("").to_ascii_lowercase();
            if let Some(stop) = skip_until {
                if tag.starts_with('/') && lower == stop {
                    skip_until = None;
                }
                i = end + 1;
                continue;
            }
            if !tag.starts_with('/') && (lower == "script" || lower == "style") && !tag.ends_with('/') {
                skip_until = Some(if lower == "script" { "script" } else { "style" });
            }
            let local = lower.rsplit(':').next().unwrap_or("");
            let block = matches!(local, "p" | "br" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "title" | "si" | "row" | "table-row" | "h" | "section" | "article" | "blockquote" | "pre" | "line-break" | "cr");
            let cell = matches!(local, "tab" | "td" | "th" | "c" | "table-cell" | "s");
            if block {
                if !out.ends_with('\n') {
                    out.push('\n');
                }
            } else if cell && !out.ends_with([' ', '\n']) {
                out.push(' ');
            }
            i = end + 1;
        } else if skip_until.is_some() {
            i += 1;
        } else if b[i] == b'&' {
            let rest = &src[i..];
            let end = rest.find(';').filter(|e| *e <= 10);
            match end.and_then(|e| entity(&rest[1..e]).map(|c| (c, e))) {
                Some((c, e)) => {
                    out.push(c);
                    i += e + 1;
                }
                None => {
                    out.push('&');
                    i += 1;
                }
            }
        } else {
            let ch = src[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    let mut clean = String::with_capacity(out.len());
    let mut blank = 0;
    for line in out.lines() {
        let l = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if l.is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        clean.push_str(&l);
        clean.push('\n');
    }
    clean.trim().to_owned()
}

pub(crate) fn entity(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        _ => {
            let n = name.strip_prefix('#')?;
            let v = match n.strip_prefix(['x', 'X']) {
                Some(h) => u32::from_str_radix(h, 16).ok()?,
                None => n.parse().ok()?,
            };
            char::from_u32(v)?
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_markup() {
        let t = markup_to_text("<html><head><style>p{}</style></head><body><p>Bonjour &amp; 你好</p><p>x&#233;</p><script>var a=1;</script></body></html>");
        assert_eq!(t, "Bonjour & 你好\nxé");
    }

    #[test]
    fn sheet_cells_with_shared_strings_are_dropped() {
        let xml = r#"<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42.5</v></c><c r="C1" t="inlineStr"><is><t>inline</t></is></c><c r="D1" t="s"/></row></sheetData><cols><col min="1"/></cols>"#;
        let t = markup_to_text(&drop_shared_refs(xml));
        assert_eq!(t, "42.5 inline");
    }

    #[test]
    fn xlsx_indexes_strings_not_their_numbers() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("book.xlsx");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&p).unwrap());
        let o = zip::write::SimpleFileOptions::default();
        z.start_file("xl/sharedStrings.xml", o).unwrap();
        z.write_all(br#"<sst><si><t>Chiffre d'affaires</t></si><si><t>Marge nette</t></si></sst>"#).unwrap();
        z.start_file("xl/worksheets/sheet1.xml", o).unwrap();
        z.write_all(br#"<worksheet><sheetData><row><c r="A1" t="s"><v>1</v></c><c r="B1"><v>1234</v></c></row></sheetData></worksheet>"#).unwrap();
        z.finish().unwrap();
        let text: String = extract(&p).unwrap().into_iter().map(|s| s.text + "\n").collect();
        assert!(text.contains("Marge nette") && text.contains("1234"));
        assert!(!text.lines().any(|l| l.trim() == "1"), "{text}");
    }

    #[test]
    fn binary_under_text_names() {
        assert!(looks_binary(b"abc\0def", "txt"));
        assert!(!looks_binary(b"const a: number = 1;\n", "ts"));
        let mut ts = vec![0x47u8; 400];
        ts[1] = 0x40;
        ts[188] = 0x47;
        ts.iter_mut().skip(2).take(180).for_each(|b| *b = 0xFF);
        assert!(looks_binary(&ts, "ts"));
        // UTF-16 text is full of NULs but starts with a byte order mark.
        let mut u = vec![0xFF, 0xFE];
        u.extend("hello".encode_utf16().flat_map(|c| c.to_le_bytes()));
        assert!(!looks_binary(&u, "txt"));

        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("video.ts");
        std::fs::write(&p, &ts).unwrap();
        let e = extract(&p).unwrap_err();
        assert_eq!(e.downcast_ref::<NameOnly>().map(|n| n.0.as_str()), Some(crate::db::BINARY));
    }

    #[test]
    fn whole_names() {
        assert_eq!(kind_for_file("Dockerfile"), Some(Kind::Text));
        assert_eq!(kind_for_file("Makefile"), Some(Kind::Text));
        assert_eq!(kind_for_file("notes.MD"), Some(Kind::Text));
        assert_eq!(kind_for_file("LICENSE"), None);
        assert_eq!(kind_for_file("movie.mkv"), None);
    }

    #[test]
    fn spots_scans() {
        assert!(is_scan(&["".into(), " 2 ".into()]));
        assert!(!is_scan(&["Quarterly report for the board, with figures and notes.".into()]));
        assert!(!is_scan(&[]));
    }

    #[test]
    fn decodes_legacy_encodings() {
        let (sjis, _, _) = encoding_rs::SHIFT_JIS.encode("会議の議事録をまとめました。来週の予定も確認してください。");
        assert!(decode(&sjis).contains("議事録"));
        let (gbk, _, _) = encoding_rs::GBK.encode("这是一份关于项目进度的会议记录，请大家仔细阅读。");
        assert!(decode(&gbk).contains("会议记录"));
    }
}
