//! Readers for formats that are neither plain text nor zipped XML: RTF,
//! saved e-mails (.eml) and the contents of zip archives.

use crate::extract::{decode, markup_to_text, Segment, MAX_BINARY_BYTES};
use anyhow::{Context, Result};
use std::io::Read;
use std::path::Path;

const RTF_SKIP: &[&str] = &[
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "objdata", "themedata", "colorschememapping",
    "latentstyles", "datastore", "xmlnstbl", "listtable", "listoverridetable", "rsidtbl", "generator", "mmathPr",
    "filetbl", "revtbl", "bkmkstart", "bkmkend", "fldinst", "listtext", "pntext", "pntxta", "pntxtb", "header",
    "footer", "headerl", "headerr", "footerl", "footerr", "xe", "tc", "nonshppict", "shppict", "blipuid",
];

/// Text of an RTF document. Handles the code page (\ansicpg), escaped bytes
/// (\'hh, also double-byte for Chinese, Japanese and Korean) and Unicode
/// characters (\uN with their fallback skipped).
pub fn rtf_to_text(src: &[u8]) -> String {
    #[derive(Clone)]
    struct Group {
        skip: bool,
        uc: usize,
    }
    let mut out = String::with_capacity(src.len() / 3);
    let mut stack: Vec<Group> = Vec::new();
    let mut cur = Group { skip: false, uc: 1 };
    let mut enc: &'static encoding_rs::Encoding = encoding_rs::WINDOWS_1252;
    let mut bytes: Vec<u8> = Vec::new();
    let mut drop = 0usize;
    let mut group_start = false;

    let flush = |bytes: &mut Vec<u8>, out: &mut String, enc: &'static encoding_rs::Encoding| {
        if !bytes.is_empty() {
            out.push_str(&enc.decode_without_bom_handling(bytes).0);
            bytes.clear();
        }
    };

    let mut i = 0;
    while i < src.len() {
        let c = src[i];
        match c {
            b'{' => {
                flush(&mut bytes, &mut out, enc);
                stack.push(cur.clone());
                group_start = true;
                i += 1;
                continue;
            }
            b'}' => {
                flush(&mut bytes, &mut out, enc);
                cur = stack.pop().unwrap_or(Group { skip: false, uc: 1 });
                drop = 0;
                i += 1;
            }
            b'\\' => {
                i += 1;
                let Some(&n) = src.get(i) else { break };
                if n.is_ascii_alphabetic() {
                    let start = i;
                    while i < src.len() && src[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let word = std::str::from_utf8(&src[start..i]).unwrap_or("");
                    let num_start = i;
                    if i < src.len() && (src[i] == b'-' || src[i].is_ascii_digit()) {
                        i += 1;
                        while i < src.len() && src[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                    let num: Option<i32> = std::str::from_utf8(&src[num_start..i]).ok().and_then(|s| s.parse().ok());
                    if i < src.len() && src[i] == b' ' {
                        i += 1;
                    }
                    if group_start && RTF_SKIP.contains(&word) {
                        cur.skip = true;
                    }
                    group_start = false;
                    // Bytes gathered from \'hh escapes end at any control word.
                    flush(&mut bytes, &mut out, enc);
                    match word {
                        "ansicpg" => {
                            if let Some(cp) = num.and_then(|n| codepage(n as u16)) {
                                enc = cp;
                            }
                        }
                        "uc" => cur.uc = num.unwrap_or(1).max(0) as usize,
                        "u" if !cur.skip => {
                            let v = num.unwrap_or(0);
                            let v = if v < 0 { v + 65536 } else { v } as u32;
                            if let Some(ch) = char::from_u32(v) {
                                out.push(ch);
                            }
                            drop = cur.uc;
                        }
                        "par" | "line" | "sect" | "page" | "row" if !cur.skip => out.push('\n'),
                        "tab" | "cell" if !cur.skip => out.push('\t'),
                        "emdash" if !cur.skip => out.push('—'),
                        "endash" if !cur.skip => out.push('–'),
                        "bullet" if !cur.skip => out.push('•'),
                        "lquote" if !cur.skip => out.push('‘'),
                        "rquote" if !cur.skip => out.push('’'),
                        "ldblquote" if !cur.skip => out.push('“'),
                        "rdblquote" if !cur.skip => out.push('”'),
                        "bin" => i += num.unwrap_or(0).max(0) as usize,
                        _ => {}
                    }
                    continue;
                }
                group_start = false;
                i += 1;
                match n {
                    b'*' => cur.skip = true,
                    b'\'' => {
                        let hex = src.get(i..i + 2).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
                        i += 2;
                        if let Some(b) = hex {
                            if drop > 0 {
                                drop -= 1;
                            } else if !cur.skip {
                                bytes.push(b);
                            }
                        }
                    }
                    b'~' if !cur.skip => out.push('\u{a0}'),
                    b'_' if !cur.skip => out.push('-'),
                    b'\\' | b'{' | b'}' if !cur.skip => {
                        flush(&mut bytes, &mut out, enc);
                        out.push(n as char);
                    }
                    b'\n' | b'\r' if !cur.skip => out.push('\n'),
                    _ => {}
                }
            }
            b'\r' | b'\n' => i += 1,
            _ => {
                group_start = false;
                if drop > 0 {
                    drop -= 1;
                } else if !cur.skip {
                    bytes.push(c);
                }
                i += 1;
            }
        }
    }
    flush(&mut bytes, &mut out, enc);
    let mut tidy = String::with_capacity(out.len());
    let mut blank = 0;
    for line in out.lines() {
        let l = line.trim_end();
        if l.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        tidy.push_str(l);
        tidy.push('\n');
    }
    tidy.trim().to_string()
}

fn codepage(cp: u16) -> Option<&'static encoding_rs::Encoding> {
    use encoding_rs::*;
    Some(match cp {
        874 => WINDOWS_874,
        932 => SHIFT_JIS,
        936 => GBK,
        949 => EUC_KR,
        950 => BIG5,
        1250 => WINDOWS_1250,
        1251 => WINDOWS_1251,
        1252 => WINDOWS_1252,
        1253 => WINDOWS_1253,
        1254 => WINDOWS_1254,
        1255 => WINDOWS_1255,
        1256 => WINDOWS_1256,
        1257 => WINDOWS_1257,
        1258 => WINDOWS_1258,
        65001 => UTF_8,
        _ => return None,
    })
}

pub fn eml(path: &Path) -> Result<Vec<Segment>> {
    let raw = std::fs::read(path)?;
    let msg = mail_parser::MessageParser::default().parse(&raw[..]).context("not an e-mail message")?;
    let people = |a: Option<mail_parser::AddressList>| -> String {
        a.map(|a| {
            a.mailboxes()
                .map(|x| match (x.name(), x.address()) {
                    (Some(n), Some(e)) => format!("{n} <{e}>"),
                    (Some(n), None) => n.to_string(),
                    (None, Some(e)) => e.to_string(),
                    _ => String::new(),
                })
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
    };
    let mut head = Vec::new();
    if let Some(s) = msg.subject() {
        head.push(s.to_string());
    }
    for (label, who) in [("From", people(msg.from())), ("To", people(msg.to())), ("Cc", people(msg.cc()))] {
        if !who.is_empty() {
            head.push(format!("{label}: {who}"));
        }
    }
    if let Some(d) = msg.date() {
        head.push(format!("Date: {}", d.to_rfc3339()));
    }
    let mut segs = vec![Segment { ocr: false, loc: None, text: head.join("\n") }];

    let mut body = String::new();
    for t in msg.text_bodies() {
        body.push_str(&t);
        body.push('\n');
    }
    if body.trim().is_empty() {
        for h in msg.html_bodies() {
            body.push_str(&markup_to_text(&h));
            body.push('\n');
        }
    }
    segs.push(Segment { ocr: false, loc: None, text: body });

    let names: Vec<String> = msg.attachments().filter_map(|a| a.attachment_name().map(str::to_string)).collect();
    if !names.is_empty() {
        segs.push(Segment { ocr: false, loc: None, text: format!("Attachments: {}", names.join(", ")) });
    }
    Ok(segs)
}

const ZIP_MAX_NAMES: usize = 5000;
const ZIP_MAX_TEXTS: usize = 200;
const ZIP_MAX_ENTRY: u64 = 4 * 1024 * 1024;

pub fn zip(path: &Path) -> Result<Vec<Segment>> {
    let file = std::fs::File::open(path)?;
    let mut zip = zip::ZipArchive::new(file).context("not a valid zip archive")?;
    let names: Vec<String> = zip.file_names().filter_map(|n| n.ok()).take(ZIP_MAX_NAMES).map(|n| n.into_owned()).collect();
    let listed: Vec<&str> = names.iter().map(String::as_str).filter(|n| !n.ends_with('/')).collect();
    let mut segs = vec![Segment { ocr: false, loc: None, text: listed.join("\n") }];
    let mut texts = 0;
    for name in &names {
        if texts >= ZIP_MAX_TEXTS {
            break;
        }
        let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
        let kind = match ext.as_str() {
            "txt" | "md" | "markdown" | "csv" | "tsv" | "log" | "json" | "xml" | "yaml" | "yml" | "ini" | "srt" => 0,
            "html" | "htm" | "xhtml" => 1,
            "rtf" => 2,
            _ => continue,
        };
        let Ok(mut entry) = zip.by_name(name) else { continue };
        if entry.size() > ZIP_MAX_ENTRY || entry.size() > MAX_BINARY_BYTES {
            continue;
        }
        let mut buf = Vec::with_capacity(entry.size() as usize);
        if entry.read_to_end(&mut buf).is_err() {
            continue;
        }
        let body = match kind {
            0 => decode(&buf),
            1 => markup_to_text(&decode(&buf)),
            _ => rtf_to_text(&buf),
        };
        segs.push(Segment { ocr: false, loc: None, text: format!("{name}\n{body}") });
        texts += 1;
    }
    Ok(segs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_rtf() {
        // "\u" and the number are split so no editor turns them into a character.
        let src = concat!(
            r"{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue0;}",
            "\n",
            r"\f0 Facture n\'b0 12\par",
            "\n",
            r"Caf\'e9 cr\u232?me \u",
            "8364? 5",
            r"\par{\*\generator Riched20;}Fin}"
        );
        let t = rtf_to_text(src.as_bytes());
        assert_eq!(t, "Facture n° 12\nCafé crème € 5\nFin");
    }

    #[test]
    fn reads_rtf_double_byte() {
        // Two kanji meaning "meeting", in Shift_JIS.
        let src = br"{\rtf1\ansi\ansicpg932 \'89\'ef\'8b\'63\par}";
        assert_eq!(rtf_to_text(src), "会議");
    }
}
