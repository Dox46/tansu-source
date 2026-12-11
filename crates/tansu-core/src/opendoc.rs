//! Zipped XML formats that need more than tag stripping: OpenDocument
//! (.odt, .ods, .odp, .odg and their flat-XML and template variants) and
//! EPUB books, read in their reading order.

use crate::extract::{decode, entity, markup_to_text, NameOnly, Segment, MAX_CHARS, MAX_PART_BYTES};
use anyhow::{bail, Context, Result};
use std::borrow::Cow;
use std::io::{Read, Seek};
use std::path::Path;

#[derive(Debug, PartialEq)]
pub(crate) enum Tok<'a> {
    Open { name: &'a str, attrs: &'a str, empty: bool },
    Close(&'a str),
    Text(&'a str),
}

pub(crate) struct Toks<'a> {
    s: &'a str,
    i: usize,
}

impl<'a> Toks<'a> {
    pub(crate) fn new(s: &'a str) -> Self {
        Self { s, i: 0 }
    }
}

impl<'a> Iterator for Toks<'a> {
    type Item = Tok<'a>;

    fn next(&mut self) -> Option<Tok<'a>> {
        loop {
            let rest = self.s.get(self.i..)?;
            if rest.is_empty() {
                return None;
            }
            if !rest.starts_with('<') {
                let end = rest.find('<').unwrap_or(rest.len());
                self.i += end;
                return Some(Tok::Text(&rest[..end]));
            }
            if rest.starts_with("<!--") {
                self.i += rest.find("-->").map(|e| e + 3).unwrap_or(rest.len());
                continue;
            }
            if let Some(body) = rest.strip_prefix("<![CDATA[") {
                let end = body.find("]]>").unwrap_or(body.len());
                self.i = (self.i + 9 + end + 3).min(self.s.len());
                return Some(Tok::Text(&body[..end]));
            }
            if rest.starts_with("<?") || rest.starts_with("<!") {
                self.i += rest.find('>').map(|e| e + 1).unwrap_or(rest.len());
                continue;
            }
            // The tag ends at the first '>' outside a quoted attribute value.
            let mut quote = 0u8;
            let mut end = None;
            for (k, &c) in rest.as_bytes().iter().enumerate().skip(1) {
                if quote != 0 {
                    if c == quote {
                        quote = 0;
                    }
                } else if c == b'"' || c == b'\'' {
                    quote = c;
                } else if c == b'>' {
                    end = Some(k);
                    break;
                }
            }
            let Some(end) = end else {
                self.i = self.s.len();
                return None;
            };
            let inner = &rest[1..end];
            self.i += end + 1;
            if let Some(name) = inner.strip_prefix('/') {
                return Some(Tok::Close(name.trim()));
            }
            let empty = inner.ends_with('/');
            let inner = inner.trim_end_matches('/');
            let n = inner.find(char::is_whitespace).unwrap_or(inner.len());
            return Some(Tok::Open { name: &inner[..n], attrs: &inner[n..], empty });
        }
    }
}

pub(crate) fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

pub(crate) fn unescape(s: &str) -> Cow<'_, str> {
    if !s.contains('&') {
        return Cow::Borrowed(s);
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        match tail.find(';').filter(|e| *e <= 10).and_then(|e| entity(&tail[1..e]).map(|c| (c, e))) {
            Some((c, e)) => {
                out.push(c);
                rest = &tail[e + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    Cow::Owned(out)
}

/// Value of an attribute, matched on its full name or, failing that, on its
/// local name (so "full-path" finds "full-path" and "opf:full-path").
pub(crate) fn attr<'a>(attrs: &'a str, key: &str) -> Option<Cow<'a, str>> {
    let mut rest = attrs;
    let mut by_local = None;
    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            return by_local;
        }
        let eq = rest.find('=')?;
        let name = rest[..eq].trim();
        let after = rest[eq + 1..].trim_start();
        let q = after.chars().next()?;
        let (val, next) = if q == '"' || q == '\'' {
            let body = &after[1..];
            let e = body.find(q)?;
            (&body[..e], &body[e + 1..])
        } else {
            let e = after.find(char::is_whitespace).unwrap_or(after.len());
            (&after[..e], &after[e..])
        };
        if name == key {
            return Some(unescape(val));
        }
        if by_local.is_none() && local(name) == local(key) {
            by_local = Some(unescape(val));
        }
        rest = next;
    }
}

pub(crate) fn tidy(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for line in s.lines() {
        let cells: Vec<String> = line
            .split('\t')
            .map(|c| c.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|c| !c.is_empty())
            .collect();
        if cells.is_empty() {
            continue;
        }
        out.push_str(&cells.join("\t"));
        out.push('\n');
    }
    out.trim().to_owned()
}

/// One part of a zip, never more than MAX_PART_BYTES of it (a declared size
/// can lie). None when the part is missing or larger than the cap.
pub(crate) fn read_part<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, name: &str) -> Option<Vec<u8>> {
    let part = zip.by_name(name).ok()?;
    if part.size() > MAX_PART_BYTES {
        return None;
    }
    let mut buf = Vec::with_capacity(part.size().min(MAX_PART_BYTES) as usize);
    part.take(MAX_PART_BYTES).read_to_end(&mut buf).ok()?;
    Some(buf)
}

const ODF_SKIP: &[&str] = &[
    "settings", "scripts", "styles", "automatic-styles", "master-styles", "font-face-decls", "tracked-changes",
    "note-citation", "forms", "binary-data", "event-listeners", "sequence-decls", "variable-decls",
    "user-field-decls", "named-expressions", "database-ranges", "calculation-settings", "content-validations",
];

pub fn opendocument(path: &Path, ext: &str) -> Result<Vec<Segment>> {
    if ext.starts_with('f') {
        let xml = decode(&std::fs::read(path)?);
        return Ok(odf_text(&xml));
    }
    let file = std::fs::File::open(path)?;
    let mut zip = zip::ZipArchive::new(file).context("not a valid OpenDocument file")?;
    if let Some(manifest) = read_part(&mut zip, "META-INF/manifest.xml") {
        if decode(&manifest).contains("encryption-data") {
            return Err(NameOnly(crate::db::ENCRYPTED.into()).into());
        }
    }
    let Some(content) = read_part(&mut zip, "content.xml") else { bail!("no readable content.xml") };
    Ok(odf_text(&decode(&content)))
}

pub(crate) fn odf_text(xml: &str) -> Vec<Segment> {
    #[derive(PartialEq)]
    enum Mode {
        Text,
        Sheet,
        Pages,
    }
    let mut mode = Mode::Text;
    let mut segs = Vec::new();
    let mut cur = String::new();
    let mut loc = None;
    let mut pages = 0u32;
    let mut skip = 0usize;
    let mut cells = 0usize;
    let mut tables = 0usize;
    let mut total = 0usize;
    let flush = |cur: &mut String, loc: Option<u32>, segs: &mut Vec<Segment>, total: &mut usize| {
        let text = tidy(cur);
        cur.clear();
        if !text.is_empty() {
            *total += text.len();
            segs.push(Segment { ocr: false, loc, text });
        }
    };
    for t in Toks::new(xml) {
        if skip > 0 {
            match t {
                Tok::Open { empty: false, .. } => skip += 1,
                Tok::Close(_) => skip -= 1,
                _ => {}
            }
            continue;
        }
        // MAX_CHARS characters are at most 4 bytes each.
        if total + cur.len() > MAX_CHARS * 4 {
            break;
        }
        match t {
            Tok::Open { name, attrs, empty } => {
                let l = local(name);
                if ODF_SKIP.contains(&l) {
                    skip = usize::from(!empty);
                    continue;
                }
                match l {
                    "spreadsheet" => mode = Mode::Sheet,
                    "presentation" | "drawing" => mode = Mode::Pages,
                    "page" if mode == Mode::Pages && name.starts_with("draw:") => {
                        flush(&mut cur, loc, &mut segs, &mut total);
                        pages += 1;
                        loc = Some(pages);
                    }
                    "table" if name.starts_with("table:") => {
                        if mode == Mode::Sheet && tables == 0 {
                            flush(&mut cur, loc, &mut segs, &mut total);
                            if let Some(n) = attr(attrs, "table:name") {
                                cur.push_str(&n);
                                cur.push('\n');
                            }
                        }
                        if !empty {
                            tables += 1;
                        }
                    }
                    "table-cell" | "covered-table-cell" => {
                        cur.push('\t');
                        if !empty {
                            cells += 1;
                        }
                    }
                    "p" | "h" => cur.push(if cells > 0 { ' ' } else { '\n' }),
                    "table-row" | "line-break" => cur.push('\n'),
                    "tab" => cur.push(if cells > 0 { ' ' } else { '\t' }),
                    "s" => cur.push(' '),
                    _ => {}
                }
            }
            Tok::Close(name) => match local(name) {
                "p" | "h" => cur.push(if cells > 0 { ' ' } else { '\n' }),
                "table-cell" | "covered-table-cell" => cells = cells.saturating_sub(1),
                "table-row" => cur.push('\n'),
                "table" if name.starts_with("table:") => {
                    tables = tables.saturating_sub(1);
                    cur.push('\n');
                }
                _ => {}
            },
            Tok::Text(t) => cur.push_str(&unescape(t).replace(['\n', '\r', '\t'], " ")),
        }
    }
    flush(&mut cur, loc, &mut segs, &mut total);
    segs
}

const EPUB_MAX_CHAPTERS: usize = 10_000;

pub fn epub(path: &Path) -> Result<Vec<Segment>> {
    let file = std::fs::File::open(path)?;
    let zip = zip::ZipArchive::new(file).context("not a valid EPUB (zip) file")?;
    epub_from(zip).or_else(|e| {
        if e.downcast_ref::<NameOnly>().is_some() {
            return Err(e);
        }
        crate::extract::office(path, |n| n.ends_with(".xhtml") || n.ends_with(".html") || n.ends_with(".htm"), false)
    })
}

pub(crate) fn epub_from<R: Read + Seek>(mut zip: zip::ZipArchive<R>) -> Result<Vec<Segment>> {
    let container = read_part(&mut zip, "META-INF/container.xml").context("no container.xml")?;
    let container = decode(&container);
    let opf_path = Toks::new(&container)
        .find_map(|t| match t {
            Tok::Open { name, attrs, .. } if local(name) == "rootfile" => attr(attrs, "full-path").map(|p| p.into_owned()),
            _ => None,
        })
        .context("no rootfile in container.xml")?;
    let opf = read_part(&mut zip, &opf_path).context("package file missing")?;
    let opf = decode(&opf);
    let base = opf_path.rsplit_once('/').map(|(d, _)| d).unwrap_or("");

    let mut title = Vec::new();
    let mut creators = Vec::new();
    let mut items: std::collections::HashMap<String, (String, String)> = Default::default();
    let mut spine = Vec::new();
    let mut field: Option<bool> = None; // Some(true) in dc:title, Some(false) in dc:creator
    let mut buf = String::new();
    for t in Toks::new(&opf) {
        match t {
            Tok::Open { name, attrs, empty } => match local(name) {
                "title" if name.starts_with("dc:") && !empty => {
                    field = Some(true);
                    buf.clear();
                }
                "creator" if name.starts_with("dc:") && !empty => {
                    field = Some(false);
                    buf.clear();
                }
                "item" => {
                    if let (Some(id), Some(href)) = (attr(attrs, "id"), attr(attrs, "href")) {
                        let media = attr(attrs, "media-type").map(|m| m.into_owned()).unwrap_or_default();
                        items.insert(id.into_owned(), (href.into_owned(), media));
                    }
                }
                "itemref" => {
                    if let Some(id) = attr(attrs, "idref") {
                        spine.push(id.into_owned());
                    }
                }
                _ => {}
            },
            Tok::Text(x) if field.is_some() => buf.push_str(&unescape(x)),
            Tok::Close(name) if field.is_some() && matches!(local(name), "title" | "creator") => {
                let v = buf.split_whitespace().collect::<Vec<_>>().join(" ");
                if !v.is_empty() {
                    if field == Some(true) { &mut title } else { &mut creators }.push(v);
                }
                field = None;
            }
            _ => {}
        }
    }
    if spine.is_empty() {
        bail!("empty spine");
    }

    // Parts encrypted by DRM read as noise: leave them out.
    let mut encrypted = std::collections::HashSet::new();
    if let Some(enc) = read_part(&mut zip, "META-INF/encryption.xml") {
        let enc = decode(&enc);
        for t in Toks::new(&enc) {
            if let Tok::Open { name, attrs, .. } = t {
                if local(name) == "CipherReference" {
                    if let Some(uri) = attr(attrs, "URI") {
                        encrypted.insert(percent_decode(&uri));
                    }
                }
            }
        }
    }

    let names: Vec<String> = zip.file_names().filter_map(|n| n.ok()).map(|n| n.into_owned()).collect();
    let mut segs = Vec::new();
    let head: Vec<String> = title.into_iter().chain(creators).collect();
    if !head.is_empty() {
        segs.push(Segment { ocr: false, loc: None, text: head.join("\n") });
    }
    let mut chars = 0;
    let mut seen = std::collections::HashSet::new();
    let mut locked = 0;
    for id in spine.iter().take(EPUB_MAX_CHAPTERS) {
        if chars >= MAX_CHARS {
            break;
        }
        let Some((href, media)) = items.get(id) else { continue };
        if !(media.is_empty() || media.contains("html") || media.contains("xml")) || media.contains("ncx") {
            continue;
        }
        let full = resolve(base, href);
        if !seen.insert(full.clone()) {
            continue;
        }
        if encrypted.contains(&full) {
            locked += 1;
            continue;
        }
        // Names in the zip are case-sensitive, links in books often are not.
        let name = if names.contains(&full) {
            full
        } else {
            match names.iter().find(|n| n.eq_ignore_ascii_case(&full)) {
                Some(n) => n.clone(),
                None => continue,
            }
        };
        let Some(bytes) = read_part(&mut zip, &name) else { continue };
        let html = decode(&bytes);
        let body = html.find("<body").map(|b| &html[b..]).unwrap_or(&html);
        let text = markup_to_text(body);
        chars += text.chars().count();
        segs.push(Segment { ocr: false, loc: None, text });
    }
    if locked > 0 && chars == 0 {
        return Err(NameOnly(crate::db::ENCRYPTED.into()).into());
    }
    Ok(segs)
}

fn resolve(base: &str, href: &str) -> String {
    let href = href.split('#').next().unwrap_or("");
    let href = percent_decode(href);
    let mut parts: Vec<&str> = if href.starts_with('/') { Vec::new() } else { base.split('/').filter(|p| !p.is_empty()).collect() };
    for p in href.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(p),
        }
    }
    parts.join("/")
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 3 <= b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let o = zip::write::SimpleFileOptions::default();
        for (n, body) in files {
            z.start_file(*n, o).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    #[test]
    fn tokenizer_and_attributes() {
        let toks: Vec<Tok> = Toks::new(r#"<?xml version="1.0"?><!-- c --><a x="1>2" y='q'>t&amp;<b/></a>"#).collect();
        assert_eq!(toks.len(), 4);
        assert!(matches!(toks[0], Tok::Open { name: "a", empty: false, .. }));
        if let Tok::Open { attrs, .. } = toks[0] {
            assert_eq!(attr(attrs, "x").as_deref(), Some("1>2"));
            assert_eq!(attr(attrs, "y").as_deref(), Some("q"));
            assert_eq!(attr(attrs, "z"), None);
        }
        assert_eq!(toks[1], Tok::Text("t&amp;"));
        assert!(matches!(toks[2], Tok::Open { name: "b", empty: true, .. }));
        assert_eq!(toks[3], Tok::Close("a"));
        assert_eq!(unescape("a &lt;b&gt; &#233; & c"), "a <b> é & c");
    }

    #[test]
    fn odt_in_reading_order() {
        let xml = r#"<office:document-content><office:automatic-styles><style:style style:name="P1"/></office:automatic-styles>
<office:body><office:text><text:sequence-decls><text:sequence-decl text:name="Figure"/></text:sequence-decls>
<text:h text:outline-level="1">Rapport annuel</text:h>
<text:p>Premier<text:s text:c="3"/>paragraphe<text:tab/>avec <text:span>style</text:span>.<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>Une note.</text:p></text:note-body></text:note></text:p>
<text:tracked-changes><text:changed-region><text:deletion><text:p>texte supprimé</text:p></text:deletion></text:changed-region></text:tracked-changes>
<table:table table:name="T1"><table:table-row><table:table-cell><text:p>A1</text:p></table:table-cell><table:table-cell><text:p>B1</text:p></table:table-cell></table:table-row></table:table>
<text:p>Fin &amp; suite</text:p></office:text></office:body></office:document-content>"#;
        let segs = odf_text(xml);
        assert_eq!(segs.len(), 1);
        let t = &segs[0].text;
        assert!(t.starts_with("Rapport annuel\nPremier paragraphe\tavec style."), "{t}");
        assert!(t.contains("Une note.") && t.contains("A1\tB1") && t.ends_with("Fin & suite"), "{t}");
        assert!(!t.contains("supprimé") && !t.contains("Figure"), "{t}");
    }

    #[test]
    fn ods_sheets_and_odp_slides() {
        let ods = r#"<office:body><office:spreadsheet>
<table:table table:name="Ventes 2026"><table:table-row><table:table-cell office:value-type="string"><text:p>Client</text:p></table:table-cell><table:table-cell table:number-columns-repeated="3"/><table:table-cell office:value="42"><text:p>42</text:p></table:table-cell></table:table-row>
<table:table-row table:number-rows-repeated="1000"><table:table-cell/></table:table-row></table:table>
<table:table table:name="Notes"><table:table-row><table:table-cell><text:p>Relancer</text:p></table:table-cell></table:table-row></table:table>
</office:spreadsheet></office:body>"#;
        let segs = odf_text(ods);
        assert_eq!(segs.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), ["Ventes 2026\nClient\t42", "Notes\nRelancer"]);

        let odp = r#"<office:body><office:presentation>
<draw:page draw:name="page1"><draw:frame><draw:text-box><text:p>Titre un</text:p></draw:text-box></draw:frame></draw:page>
<draw:page draw:name="page2"><draw:frame><draw:text-box><text:list><text:list-item><text:p>Point A</text:p></text:list-item></text:list></draw:text-box></draw:frame>
<presentation:notes><draw:page-thumbnail/><draw:frame><draw:text-box><text:p>Note orateur</text:p></draw:text-box></draw:frame></presentation:notes></draw:page>
</office:presentation></office:body>"#;
        let segs = odf_text(odp);
        assert_eq!(segs, vec![Segment { ocr: false, loc: Some(1), text: "Titre un".into() }, Segment { ocr: false, loc: Some(2), text: "Point A\nNote orateur".into() }]);
    }

    #[test]
    fn reads_odt_file_and_spots_encryption() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.odt");
        std::fs::write(&p, zip_of(&[("mimetype", "application/vnd.oasis.opendocument.text"), ("content.xml", "<office:text><text:p>Bonjour 你好</text:p></office:text>")])).unwrap();
        assert_eq!(crate::extract::extract(&p).unwrap()[0].text, "Bonjour 你好");

        let p = dir.path().join("b.odt");
        std::fs::write(&p, zip_of(&[("META-INF/manifest.xml", "<manifest:file-entry><manifest:encryption-data/></manifest:file-entry>"), ("content.xml", "\u{1}\u{2}")])).unwrap();
        let e = crate::extract::extract(&p).unwrap_err();
        assert_eq!(e.downcast_ref::<NameOnly>().map(|n| n.0.as_str()), Some(crate::db::ENCRYPTED));

        let p = dir.path().join("c.fodt");
        std::fs::write(&p, "<office:document><office:settings><config:config-item>true</config:config-item></office:settings><office:body><office:text><text:p>Plat</text:p><draw:image><office:binary-data>iVBORw0KGgo=</office:binary-data></draw:image></office:text></office:body></office:document>").unwrap();
        assert_eq!(crate::extract::extract(&p).unwrap()[0].text, "Plat");
    }

    #[test]
    fn epub_follows_the_spine() {
        let opf = r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>Le Petit Livre</dc:title><dc:creator opf:role="aut">Jeanne Martin</dc:creator></metadata>
<manifest><item id="c2" href="Text/chap%202.xhtml" media-type="application/xhtml+xml"/><item id="c1" href="Text/chap1.xhtml" media-type="application/xhtml+xml"/>
<item id="css" href="style.css" media-type="text/css"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
<spine toc="ncx"><itemref idref="c2"/><itemref idref="css"/><itemref idref="c1"/></spine></package>"#;
        let bytes = zip_of(&[
            ("mimetype", "application/epub+zip"),
            ("META-INF/container.xml", r#"<container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#),
            ("OEBPS/content.opf", opf),
            ("OEBPS/Text/chap1.xhtml", "<html><head><title>Le Petit Livre</title></head><body><h1>Chapitre un</h1><p>Il était une fois.</p></body></html>"),
            ("OEBPS/Text/chap 2.xhtml", "<html><body><h1>Avant-propos</h1></body></html>"),
            ("OEBPS/toc.ncx", "<ncx>sommaire</ncx>"),
        ]);
        let segs = epub_from(zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap()).unwrap();
        let texts: Vec<&str> = segs.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(texts, ["Le Petit Livre\nJeanne Martin", "Avant-propos", "Chapitre un\nIl était une fois."]);
        assert_eq!(resolve("OEBPS", "../images/a.png#x"), "images/a.png");
    }

    #[test]
    fn garbled_xml_never_panics() {
        let src = r#"<office:spreadsheet><table:table table:name="é"><table:table-row><table:table-cell><text:p>x &#xD800; &#99999999; &am</text:p>"#;
        for cut in 0..src.len() {
            if src.is_char_boundary(cut) {
                let _ = odf_text(&src[..cut]);
                let _ = Toks::new(&src[cut..]).count();
            }
        }
        let _ = odf_text("<<<>>></a b='>< &;");
        let _ = attr(" a=\"unterminated", "a");
        let _ = percent_decode("%");
        let _ = percent_decode("%4");
        let _ = percent_decode("%zz%41");
        assert_eq!(percent_decode("a%20b"), "a b");
    }
}
