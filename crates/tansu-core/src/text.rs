//! Language-independent text preparation.
//!
//! Scripts written with spaces (Latin, Cyrillic, Greek, Arabic, Hebrew,
//! Devanagari...) are left to SQLite's `unicode61` tokenizer, which splits on
//! spaces and punctuation and folds case and diacritics.
//!
//! Scripts written without spaces between words (Chinese, Japanese, Korean
//! inside words, Thai, Lao, Khmer, Myanmar) have no word boundaries the
//! tokenizer can see. For those we emit overlapping character bigrams, the
//! same approach as Lucene's CJK analyzer: "東京都庁" becomes "東京 京都 都庁".
//! Queries go through the same transformation, so any substring of two or
//! more characters is found, in any of these languages, with no dictionary.

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

pub fn is_unspaced(c: char) -> bool {
    matches!(c as u32,
        0x0E00..=0x0EFF     // Thai, Lao
        | 0x1000..=0x109F   // Myanmar
        | 0x1100..=0x11FF   // Hangul Jamo
        | 0x1780..=0x17FF   // Khmer
        | 0x3040..=0x30FF   // Hiragana, Katakana
        | 0x3130..=0x318F   // Hangul compatibility Jamo
        | 0x31F0..=0x31FF   // Katakana extensions
        | 0x3400..=0x4DBF   // CJK extension A
        | 0x4E00..=0x9FFF   // CJK unified ideographs
        | 0xAC00..=0xD7AF   // Hangul syllables
        | 0xF900..=0xFAFF   // CJK compatibility
        | 0x20000..=0x3134F // CJK extensions B-G
    )
}

/// Marks that writers usually leave out: Arabic harakat and tatweel, Hebrew
/// niqqud and cantillation. Dropped on both sides so either spelling matches.
fn is_optional_mark(c: char) -> bool {
    matches!(c as u32, 0x0591..=0x05C7 | 0x0610..=0x061A | 0x0640 | 0x064B..=0x065F | 0x0670 | 0x06D6..=0x06ED)
}

pub fn fts_prepare(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + s.len() / 2);
    let mut run: Vec<char> = Vec::new();
    for c in s.nfkc() {
        let c = match c {
            'ё' => 'е',
            'Ё' => 'Е',
            _ => c,
        };
        if is_optional_mark(c) {
            continue;
        }
        if is_unspaced(c) {
            run.push(c);
        } else if is_combining_mark(c) && !run.is_empty() {
            // Thai/Khmer vowel signs belong to the run they sit in.
            run.push(c);
        } else {
            flush_run(&mut run, &mut out);
            out.push(c);
        }
    }
    flush_run(&mut run, &mut out);
    out
}

fn flush_run(run: &mut Vec<char>, out: &mut String) {
    if run.is_empty() {
        return;
    }
    out.push(' ');
    if run.len() == 1 {
        out.push(run[0]);
    } else {
        for w in run.windows(2) {
            out.push(w[0]);
            out.push(w[1]);
            out.push(' ');
        }
    }
    out.push(' ');
    run.clear();
}

/// Turns what the person typed into an FTS5 query. Every word must match;
/// the last word also matches as a prefix, so results come while typing.
pub fn fts_query(q: &str) -> Option<String> {
    fts_query_with(q, true)
}

pub fn fts_query_with(q: &str, prefix: bool) -> Option<String> {
    let terms: Vec<&str> = q.split_whitespace().collect();
    let mut parts = Vec::new();
    for (i, t) in terms.iter().enumerate() {
        let Some(phrase) = fts_tokens(t) else { continue };
        let last = i == terms.len() - 1;
        if (last && prefix) || single_unspaced(&phrase) {
            parts.push(format!("\"{phrase}\"*"));
        } else {
            parts.push(format!("\"{phrase}\""));
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

fn fts_tokens(s: &str) -> Option<String> {
    let cleaned: String = fts_prepare(s)
        .chars()
        .map(|c| if c.is_alphanumeric() || is_combining_mark(c) { c } else { ' ' })
        .collect();
    let phrase = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    (!phrase.is_empty()).then_some(phrase)
}

/// A lone CJK character is only stored inside bigrams, so it can only be
/// found as a prefix of one.
fn single_unspaced(phrase: &str) -> bool {
    let mut chars = phrase.chars();
    matches!((chars.next(), chars.next()), (Some(c), None) if is_unspaced(c))
}

/// One FTS5 phrase: every word of `s`, adjacent and in order. With
/// `prefix`, the last word may be the start of a longer one (results while
/// typing); without, words match whole, as an exclusion must ("-draft" must
/// not drop files that only say "drafting").
pub fn fts_phrase(s: &str, prefix: bool) -> Option<String> {
    let phrase = fts_tokens(s)?;
    Some(if prefix || single_unspaced(&phrase) { format!("\"{phrase}\"*") } else { format!("\"{phrase}\"") })
}

pub fn fold_with_map(s: &str) -> (Vec<char>, Vec<usize>) {
    let mut out = Vec::with_capacity(s.len());
    let mut map = Vec::with_capacity(s.len());
    for (i, c) in s.chars().enumerate() {
        let mut buf = [0u8; 4];
        let one: &str = c.encode_utf8(&mut buf);
        for d in one.nfkd() {
            if is_combining_mark(d) && !is_unspaced(c) {
                continue;
            }
            for l in d.to_lowercase() {
                out.push(l);
                map.push(i);
            }
        }
    }
    (out, map)
}

pub fn fold(s: &str) -> String {
    fold_with_map(s).0.into_iter().collect()
}

pub fn snippet(text: &str, query: &str, width: usize) -> (String, Vec<(usize, usize)>) {
    let chars: Vec<char> = text.chars().collect();
    let hits = find_matches(text, query);

    let center = hits.first().map(|h| h.0).unwrap_or(0);
    let from = center.saturating_sub(width / 3);
    let to = (from + width).min(chars.len());
    let from = to.saturating_sub(width).min(from);
    let mut out: String = chars[from..to].iter().collect();
    out = out.replace(['\n', '\r', '\t'], " ");
    let lead = from > 0;
    let trail = to < chars.len();
    let offset = if lead { 1 } else { 0 };
    let ranges = hits
        .into_iter()
        .filter(|(a, b)| *a >= from && *b <= to)
        .map(|(a, b)| (a - from + offset, b - from + offset))
        .collect();
    if lead {
        out.insert(0, '…');
    }
    if trail {
        out.push('…');
    }
    (out, ranges)
}

pub fn find_matches(text: &str, query: &str) -> Vec<(usize, usize)> {
    let (folded, map) = fold_with_map(text);
    let needles: Vec<Vec<char>> = query
        .split_whitespace()
        .map(|t| fold(t).chars().collect::<Vec<char>>())
        .filter(|n| n.len() >= 2 || n.iter().any(|c| is_unspaced(*c)))
        .collect();

    let mut hits: Vec<(usize, usize)> = Vec::new(); // in original char indices
    for n in &needles {
        let mut start = 0;
        while start + n.len() <= folded.len() {
            if folded[start..start + n.len()] == n[..] {
                let a = map[start];
                let b = map[start + n.len() - 1] + 1;
                hits.push((a, b));
                start += n.len();
            } else {
                start += 1;
            }
        }
    }
    hits.sort();
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(hits.len());
    for h in hits {
        match merged.last_mut() {
            Some(last) if h.0 <= last.1 => last.1 = last.1.max(h.1),
            _ => merged.push(h),
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bigrams_for_cjk() {
        assert_eq!(fts_prepare("東京都庁").split_whitespace().collect::<Vec<_>>(), ["東京", "京都", "都庁"]);
    }

    #[test]
    fn mixed_scripts() {
        let p = fts_prepare("Report 会議録 2026");
        let toks: Vec<_> = p.split_whitespace().collect();
        assert_eq!(toks, ["Report", "会議", "議録", "2026"]);
    }

    #[test]
    fn query_building() {
        assert_eq!(fts_query("facture mars").unwrap(), "\"facture\" AND \"mars\"*");
        assert_eq!(fts_query("会議").unwrap(), "\"会議\"*");
        assert_eq!(fts_query("会").unwrap(), "\"会\"*");
        assert!(fts_query("  ,, ").is_none());
    }

    #[test]
    fn phrases() {
        assert_eq!(fts_phrase("net margin", false).unwrap(), "\"net margin\"");
        assert_eq!(fts_phrase("net margin", true).unwrap(), "\"net margin\"*");
        assert_eq!(fts_phrase("draft", false).unwrap(), "\"draft\"");
        assert_eq!(fts_phrase("co-op", false).unwrap(), "\"co op\"");
        assert_eq!(fts_phrase("会", false).unwrap(), "\"会\"*");
        assert!(fts_phrase(" - ", false).is_none());
    }

    #[test]
    fn optional_marks_fold() {
        assert_eq!(fts_prepare("отчёт"), "отчет");
        assert_eq!(fts_prepare("كِتَاب"), "كتاب");
        assert_eq!(fts_prepare("שָׁלוֹם"), "שלום");
    }

    #[test]
    fn fullwidth_is_normalized() {
        assert_eq!(fts_prepare("ＡＢＣ１２３"), "ABC123");
    }

    #[test]
    fn snippet_finds_accented_words() {
        let (s, r) = snippet("La réunion du conseil a eu lieu hier.", "reunion", 100);
        assert_eq!(r.len(), 1);
        let hit: String = s.chars().skip(r[0].0).take(r[0].1 - r[0].0).collect();
        assert_eq!(hit, "réunion");
    }
}
