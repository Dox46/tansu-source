//! Text in images (screenshots, scans, photos of receipts or whiteboards),
//! read offline by the system's own engine:
//!
//! - Windows: Windows.Media.Ocr, in the languages installed on the computer;
//!   with several, each is tried and the one that recognizes the most text
//!   wins. Also reads scanned PDFs, page by page.
//! - macOS: the Vision framework (the engine behind Live Text). Images only:
//!   scanned PDFs are not read.
//! - Linux: Tesseract, when installed (the `tesseract` command), in the
//!   languages installed for it. Scanned PDFs too when `pdftoppm`
//!   (poppler-utils) is there to render their pages.
//!
//! Runs inside the worker process, like every other extractor.

use crate::extract::Segment;
use anyhow::Result;
use std::path::Path;
use std::time::Instant;

#[cfg(windows)]
const MIN_SIDE: u32 = 48;
const MAX_LANGS: usize = 4;

#[cfg(windows)]
mod win {
    use super::*;
    use anyhow::anyhow;
    use windows::core::HSTRING;
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapInterpolationMode, BitmapPixelFormat, BitmapTransform, ColorManagementMode,
        ExifOrientationMode, SoftwareBitmap,
    };
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::IRandomAccessStream;
    use windows::Storage::{FileAccessMode, StorageFile};
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

    pub fn open(path: &Path) -> Result<StorageFile> {
        // Ignore "already initialized": the worker may read several files.
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        // The path as the folder was added (mapped drive "Z:\...", share
        // "\\server\..."), made absolute but not canonicalized: canonical
        // paths start with \\?\ (or \\?\UNC\), which StorageFile rejects, and
        // stripping that prefix by hand turns a share into a bogus path.
        let full = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
        let full = dunce::simplified(&full);
        Ok(StorageFile::GetFileFromPathAsync(&HSTRING::from(full.as_os_str()))?.join()?)
    }

    pub fn bitmap(stream: &IRandomAccessStream) -> Result<Option<SoftwareBitmap>> {
        let decoder = BitmapDecoder::CreateAsync(stream)?.join()?;
        let (w, h) = (decoder.OrientedPixelWidth()?, decoder.OrientedPixelHeight()?);
        if w < MIN_SIDE || h < MIN_SIDE {
            return Ok(None);
        }
        let max = OcrEngine::MaxImageDimension()?;
        let transform = BitmapTransform::new()?;
        if w.max(h) > max {
            let k = max as f64 / w.max(h) as f64;
            transform.SetScaledWidth(((w as f64 * k) as u32).max(1))?;
            transform.SetScaledHeight(((h as f64 * k) as u32).max(1))?;
            transform.SetInterpolationMode(BitmapInterpolationMode::Fant)?;
        }
        Ok(Some(
            decoder
                .GetSoftwareBitmapTransformedAsync(
                    BitmapPixelFormat::Bgra8,
                    BitmapAlphaMode::Premultiplied,
                    &transform,
                    ExifOrientationMode::RespectExifOrientation,
                    ColorManagementMode::DoNotColorManage,
                )?
                .join()?,
        ))
    }

    pub fn engines() -> Result<Vec<OcrEngine>> {
        let mut engines = Vec::new();
        if let Ok(e) = OcrEngine::TryCreateFromUserProfileLanguages() {
            engines.push(e);
        }
        for lang in OcrEngine::AvailableRecognizerLanguages()? {
            if engines.len() >= MAX_LANGS {
                break;
            }
            let tag = lang.LanguageTag()?;
            let dup = engines.iter().any(|e| e.RecognizerLanguage().and_then(|l| l.LanguageTag()).is_ok_and(|t| t == tag));
            if !dup {
                if let Ok(e) = OcrEngine::TryCreateFromLanguage(&lang) {
                    engines.push(e);
                }
            }
        }
        if engines.is_empty() {
            return Err(anyhow!("no OCR language is installed"));
        }
        Ok(engines)
    }

    pub fn recognize(engine: &OcrEngine, bitmap: &SoftwareBitmap) -> Result<String> {
        let result = engine.RecognizeAsync(bitmap)?.join()?;
        let mut lines = Vec::new();
        for line in result.Lines()? {
            let t = line.Text()?.to_string_lossy();
            if !t.trim().is_empty() {
                lines.push(t);
            }
        }
        Ok(lines.join("\n"))
    }

    pub fn best(engines: &[OcrEngine], bitmap: &SoftwareBitmap) -> Result<(usize, String)> {
        let mut best = (0, String::new());
        for (i, engine) in engines.iter().enumerate() {
            let text = recognize(engine, bitmap)?;
            if letters(&text) > letters(&best.1) {
                best = (i, text);
            }
        }
        Ok(best)
    }

    pub fn read(path: &Path) -> Result<Vec<Segment>> {
        let file = open(path)?;
        let stream: IRandomAccessStream = file.OpenAsync(FileAccessMode::Read)?.join()?;
        let Some(bitmap) = bitmap(&stream)? else { return Ok(Vec::new()) };
        let (_, text) = best(&engines()?, &bitmap)?;
        // A few stray letters on a photo are noise, not text.
        if letters(&text) < 4 {
            return Ok(Vec::new());
        }
        Ok(vec![Segment { ocr: true, loc: None, text }])
    }

    pub fn read_pdf(path: &Path, deadline: Instant) -> Result<Vec<Segment>> {
        use windows::Data::Pdf::PdfDocument;

        let deadline = deadline.min(Instant::now() + PDF_BUDGET);
        let file = open(path)?;
        let doc = PdfDocument::LoadFromFileAsync(&file)?.join()?;
        let pages = doc.PageCount()?.min(MAX_PDF_PAGES);
        let engines = engines()?;
        let mut chosen: Option<usize> = None;
        let mut out = Vec::new();
        for i in 0..pages {
            if Instant::now() >= deadline {
                break;
            }
            match read_page(&doc, i, &engines, &mut chosen) {
                Ok(Some(seg)) => out.push(seg),
                Ok(None) => {}
                // The first page failing means the document cannot be read;
                // a later one must not cost the pages already read.
                Err(e) if i == 0 => return Err(e),
                Err(_) => {}
            }
        }
        Ok(out)
    }

    fn read_page(doc: &windows::Data::Pdf::PdfDocument, i: u32, engines: &[OcrEngine], chosen: &mut Option<usize>) -> Result<Option<Segment>> {
        use windows::Data::Pdf::PdfPageRenderOptions;
        use windows::Storage::Streams::InMemoryRandomAccessStream;
        let page = doc.GetPage(i)?;
        let size = page.Size()?;
        let opts = PdfPageRenderOptions::new()?;
        // About 200 dpi for a letter or A4 page: small print stays legible.
        if size.Width > 0.0 {
            let w = (size.Width as f64 * PDF_SCALE).min(OcrEngine::MaxImageDimension()? as f64);
            opts.SetDestinationWidth(w as u32)?;
        }
        let mem = InMemoryRandomAccessStream::new()?;
        page.RenderWithOptionsToStreamAsync(&mem, &opts)?.join()?;
        let stream: IRandomAccessStream = mem.cast()?;
        stream.Seek(0)?;
        let Some(bitmap) = bitmap(&stream)? else { return Ok(None) };
        let text = match *chosen {
            Some(e) => recognize(&engines[e], &bitmap)?,
            None => {
                let (e, t) = best(engines, &bitmap)?;
                if letters(&t) >= 40 {
                    *chosen = Some(e);
                }
                t
            }
        };
        Ok((letters(&text) >= 4).then(|| Segment { ocr: true, loc: Some(i + 1), text }))
    }

    use windows::core::Interface;
}

/// Pages of a scanned PDF read at most; past this a scan is an archive, and
/// its first pages say what it is.
const MAX_PDF_PAGES: u32 = 60;
/// Stops reading a scan after this long, keeping the pages read so far. The
/// caller's deadline (the worker's time limit) can stop it sooner.
#[cfg(not(target_os = "macos"))]
const PDF_BUDGET: std::time::Duration = std::time::Duration::from_secs(60);
/// PDF points are 1/72 inch; 2.8 times that is about 200 dpi.
const PDF_SCALE: f64 = 2.8;

pub fn available() -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        return true;
    }
    static HAS: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *HAS.get_or_init(|| tesseract::languages().is_some_and(|l| !l.is_empty()))
}

#[cfg(windows)]
pub fn read(path: &Path) -> Result<Vec<Segment>> {
    win::read(path)
}

#[cfg(target_os = "macos")]
pub fn read(path: &Path) -> Result<Vec<Segment>> {
    let text = mac::recognize(path).map_err(|e| anyhow::anyhow!("ocr: {e}"))?;
    Ok(found(text, None).into_iter().collect())
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn read(path: &Path) -> Result<Vec<Segment>> {
    if !available() {
        return Ok(Vec::new());
    }
    Ok(found(tesseract::recognize(path)?, None).into_iter().collect())
}

#[cfg(windows)]
pub fn read_pdf(path: &Path, deadline: Instant) -> Result<Vec<Segment>> {
    win::read_pdf(path, deadline)
}

#[cfg(target_os = "macos")]
pub fn read_pdf(_path: &Path, _deadline: Instant) -> Result<Vec<Segment>> {
    Ok(Vec::new())
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn read_pdf(path: &Path, deadline: Instant) -> Result<Vec<Segment>> {
    if !available() {
        return Ok(Vec::new());
    }
    tesseract::read_pdf(path, deadline.min(Instant::now() + PDF_BUDGET))
}

fn found(text: String, loc: Option<u32>) -> Option<Segment> {
    (letters(&text) >= 4).then_some(Segment { ocr: true, loc, text })
}

#[cfg(windows)]
pub fn languages() -> Vec<String> {
    use windows::Media::Ocr::OcrEngine;
    let Ok(list) = OcrEngine::AvailableRecognizerLanguages() else { return Vec::new() };
    let mut out: Vec<String> = Vec::new();
    for l in list {
        // "English (United States)" and "English (United Kingdom)" read the same: keep "English".
        let name = l.NativeName().or_else(|_| l.DisplayName()).map(|n| n.to_string_lossy()).unwrap_or_default();
        let base = name.split(" (").next().unwrap_or(&name).trim().to_string();
        if !base.is_empty() && !out.contains(&base) {
            out.push(base);
        }
    }
    out
}

#[cfg(target_os = "macos")]
pub fn languages() -> Vec<String> {
    names(&mac::languages())
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn languages() -> Vec<String> {
    names(&tesseract::languages().unwrap_or_default())
}

#[cfg_attr(windows, allow(dead_code))]
fn names(codes: &[String]) -> Vec<String> {
    const NAMES: &[(&[&str], &str)] = &[
        (&["en", "eng"], "English"),
        (&["fr", "fra"], "Français"),
        (&["es", "spa"], "Español"),
        (&["pt", "por"], "Português"),
        (&["de", "deu"], "Deutsch"),
        (&["it", "ita"], "Italiano"),
        (&["nl", "nld"], "Nederlands"),
        (&["pl", "pol"], "Polski"),
        (&["tr", "tur"], "Türkçe"),
        (&["sv", "swe"], "Svenska"),
        (&["ru", "rus"], "Русский"),
        (&["uk", "ukr"], "Українська"),
        (&["ar", "ars", "ara"], "العربية"),
        (&["hi", "hin"], "हिन्दी"),
        (&["th", "tha"], "ไทย"),
        (&["vi", "vie"], "Tiếng Việt"),
        (&["id", "ind"], "Bahasa Indonesia"),
        (&["ms", "msa"], "Bahasa Melayu"),
        (&["zh-hans", "chi_sim"], "简体中文"),
        (&["zh-hant", "chi_tra"], "繁體中文"),
        (&["yue-hans", "yue-hant"], "粵語"),
        (&["ja", "jpn"], "日本語"),
        (&["ko", "kor"], "한국어"),
    ];
    let mut out: Vec<String> = Vec::new();
    for c in codes {
        let low = c.to_ascii_lowercase();
        let key = match low.split(['-', '_']).collect::<Vec<_>>()[..] {
            [a, b, ..] if b.len() == 4 => format!("{a}-{b}"),
            [a, ..] if !low.contains('_') => a.to_owned(),
            _ => low.clone(),
        };
        let name = NAMES.iter().find(|(k, _)| k.contains(&key.as_str())).map_or(c.as_str(), |(_, n)| n).to_owned();
        if !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2::runtime::NSObjectProtocol;
    use objc2::AnyThread;
    use objc2_foundation::{NSArray, NSDictionary, NSString, NSURL};
    use objc2_vision::{VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel};
    use std::path::Path;

    pub fn recognize(path: &Path) -> Result<String, String> {
        objc2::rc::autoreleasepool(|_| recognize_in_pool(path))
    }

    fn recognize_in_pool(path: &Path) -> Result<String, String> {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        // SAFETY: an empty options dictionary is of the expected type.
        let handler = unsafe { VNImageRequestHandler::initWithURL_options(VNImageRequestHandler::alloc(), &url, &NSDictionary::new()) };
        let req = VNRecognizeTextRequest::new();
        req.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        req.setUsesLanguageCorrection(true);
        // macOS 13 and later; older systems read the first supported languages.
        if req.respondsToSelector(objc2::sel!(setAutomaticallyDetectsLanguage:)) {
            req.setAutomaticallyDetectsLanguage(true);
        }
        let as_req: Retained<VNRequest> = Retained::into_super(Retained::into_super(req.clone()));
        handler.performRequests_error(&NSArray::from_retained_slice(&[as_req])).map_err(|e| e.localizedDescription().to_string())?;
        let mut lines = Vec::new();
        for obs in req.results().unwrap_or_default().iter() {
            if let Some(best) = obs.topCandidates(1).firstObject() {
                lines.push(best.string().to_string());
            }
        }
        Ok(lines.join("\n"))
    }

    pub fn languages() -> Vec<String> {
        objc2::rc::autoreleasepool(|_| {
            let req = VNRecognizeTextRequest::new();
            req.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
            // SAFETY: no arguments beyond the receiver.
            match unsafe { req.supportedRecognitionLanguagesAndReturnError() } {
                Ok(list) => list.iter().map(|s| s.to_string()).collect(),
                Err(_) => Vec::new(),
            }
        })
    }
}

/// The `tesseract` command (Linux). Built everywhere so that its tests run
/// on every system; they skip when it is not installed.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
pub mod tesseract {
    use super::*;
    use std::process::{Command, Stdio};

    fn exe() -> String {
        crate::env_var("TESSERACT").unwrap_or_else(|| "tesseract".into())
    }

    /// Codes of the languages installed for Tesseract ("eng", "fra"...);
    /// None when it is not installed.
    pub fn languages() -> Option<Vec<String>> {
        let out = Command::new(exe()).arg("--list-langs").stdin(Stdio::null()).output().ok()?;
        if !out.status.success() {
            return None;
        }
        // The list goes to stdout in recent versions, to stderr in old ones.
        let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        Some(
            text.lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.contains(' ') && !l.contains(':') && !matches!(*l, "osd" | "equ"))
                .map(str::to_owned)
                .collect(),
        )
    }

    pub fn pick(installed: &[String], locale: &str) -> String {
        const BY_LOCALE: &[(&str, &str)] = &[
            ("en", "eng"), ("fr", "fra"), ("es", "spa"), ("pt", "por"), ("de", "deu"), ("ru", "rus"), ("ar", "ara"),
            ("hi", "hin"), ("zh", "chi_sim"), ("ja", "jpn"), ("ko", "kor"), ("id", "ind"), ("it", "ita"), ("nl", "nld"),
        ];
        let mine = BY_LOCALE.iter().find(|(l, _)| locale.starts_with(l)).map(|(_, c)| *c);
        let mut order: Vec<&str> = Vec::new();
        for c in mine.into_iter().chain(Some("eng")).chain(installed.iter().map(String::as_str)) {
            if installed.iter().any(|i| i == c) && !order.contains(&c) {
                order.push(c);
            }
        }
        order.truncate(MAX_LANGS);
        order.join("+")
    }

    fn langs() -> &'static str {
        static PICKED: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        PICKED.get_or_init(|| {
            let locale = std::env::var("LC_ALL").or_else(|_| std::env::var("LANG")).unwrap_or_default();
            pick(&languages().unwrap_or_default(), &locale)
        })
    }

    pub fn recognize(path: &Path) -> Result<String> {
        let mut cmd = Command::new(exe());
        cmd.arg(path).arg("stdout");
        if !langs().is_empty() {
            cmd.args(["-l", langs()]);
        }
        let out = cmd.stdin(Stdio::null()).stderr(Stdio::piped()).output()?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            anyhow::bail!("tesseract: {}", err.lines().last().unwrap_or("failed"));
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }

    pub fn read_pdf(path: &Path, deadline: Instant) -> Result<Vec<Segment>> {
        let dir = std::env::temp_dir().join(format!("tansu-ocr-{}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        let mut out = Vec::new();
        for page in 1..=MAX_PDF_PAGES {
            if Instant::now() >= deadline {
                break;
            }
            let base = dir.join("page");
            let png = dir.join("page.png");
            let _ = std::fs::remove_file(&png);
            let dpi = format!("{}", (72.0 * PDF_SCALE) as u32);
            let p = page.to_string();
            let ok = Command::new("pdftoppm")
                .args(["-r", &dpi, "-gray", "-png", "-singlefile", "-f", &p, "-l", &p])
                .arg(path)
                .arg(&base)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            if !ok || !png.exists() {
                break;
            }
            if let Some(s) = found(recognize(&png)?, Some(page)) {
                out.push(s);
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
        Ok(out)
    }
}

fn letters(s: &str) -> usize {
    s.chars().filter(|c| c.is_alphanumeric()).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_names() {
        let codes = ["en-US", "fr-FR", "zh-Hans", "zh-Hant", "eng", "chi_sim", "jpn", "xyz"].map(String::from);
        assert_eq!(names(&codes), ["English", "Français", "简体中文", "繁體中文", "日本語", "xyz"]);
    }

    #[test]
    fn tesseract_languages_are_picked() {
        let installed = ["deu", "eng", "fra", "jpn", "kor", "spa"].map(String::from);
        assert_eq!(tesseract::pick(&installed, "fr_FR.UTF-8"), "fra+eng+deu+jpn");
        assert_eq!(tesseract::pick(&installed, ""), "eng+deu+fra+jpn");
        assert_eq!(tesseract::pick(&[], "en_US"), "");
    }

    fn hello_pgm(path: &Path) {
        const GLYPHS: [[&str; 7]; 5] = [
            ["X...X", "X...X", "X...X", "XXXXX", "X...X", "X...X", "X...X"],
            ["XXXXX", "X....", "X....", "XXXX.", "X....", "X....", "XXXXX"],
            ["X....", "X....", "X....", "X....", "X....", "X....", "XXXXX"],
            ["X....", "X....", "X....", "X....", "X....", "X....", "XXXXX"],
            [".XXX.", "X...X", "X...X", "X...X", "X...X", "X...X", ".XXX."],
        ];
        let (scale, margin) = (8usize, 40usize);
        let (w, h) = (margin * 2 + GLYPHS.len() * 7 * scale, margin * 2 + 7 * scale);
        let mut px = vec![255u8; w * h];
        for (g, rows) in GLYPHS.iter().enumerate() {
            for (y, row) in rows.iter().enumerate() {
                for (x, c) in row.chars().enumerate() {
                    if c != 'X' {
                        continue;
                    }
                    for dy in 0..scale {
                        for dx in 0..scale {
                            px[(margin + y * scale + dy) * w + margin + (g * 7 + x) * scale + dx] = 0;
                        }
                    }
                }
            }
        }
        let mut data = format!("P5\n{w} {h}\n255\n").into_bytes();
        data.extend(px);
        std::fs::write(path, data).unwrap();
    }

    #[test]
    fn tesseract_reads_an_image_or_skips() {
        let Some(langs) = tesseract::languages() else {
            eprintln!("tesseract not installed: skipped");
            return;
        };
        if !langs.iter().any(|l| l == "eng") {
            eprintln!("no English data for tesseract: skipped");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let img = dir.path().join("hello.pgm");
        hello_pgm(&img);
        let text = tesseract::recognize(&img).unwrap();
        assert!(text.to_uppercase().contains("HELLO"), "read {text:?}");
        let bad = dir.path().join("bad.png");
        std::fs::write(&bad, b"not a picture").unwrap();
        assert!(tesseract::recognize(&bad).is_err() || tesseract::recognize(&bad).unwrap().is_empty());
    }
}
