//! Command-line front end, used for testing and scripting.
//!   tansu [--db FILE] add <folder>     add a folder to the index
//!   tansu [--db FILE] index            scan and index every folder
//!   tansu [--db FILE] search <words>   print the best matches
//!   tansu [--db FILE] stats
//!   tansu extract <file>               print the text read from one file

use anyhow::{bail, Result};
use std::path::PathBuf;

fn main() -> Result<()> {
    tansu_core::maybe_run_worker();
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut db = default_db();
    if args.first().map(|a| a == "--db").unwrap_or(false) && args.len() > 1 {
        db = PathBuf::from(args.remove(1));
        args.remove(0);
    }
    let cmd = args.first().cloned().unwrap_or_default();
    if cmd == "fullscreen" {
        println!("{}", serde_json::to_string_pretty(&tansu_core::fullscreen::probe())?);
        return Ok(());
    }
    if cmd == "serve" {
        let dir = args.get(1).map(PathBuf::from).unwrap_or_else(|| default_db().parent().unwrap().to_path_buf());
        return tansu_core::service::serve(dir);
    }
    #[cfg(feature = "voice")]
    if cmd == "voice-download" || cmd == "transcribe" {
        let dir = PathBuf::from(args.get(1).cloned().unwrap_or_default());
        if cmd == "voice-download" {
            let meter = std::sync::Arc::new(tansu_core::voice::Download::default());
            let m = meter.clone();
            let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let d2 = done.clone();
            let t = std::thread::spawn(move || {
                while !d2.load(std::sync::atomic::Ordering::Relaxed) {
                    let (a, b) = (m.done.load(std::sync::atomic::Ordering::Relaxed), m.total.load(std::sync::atomic::Ordering::Relaxed));
                    eprint!("\r{} / {} MB   ", a >> 20, b >> 20);
                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
            });
            let p = tansu_core::voice::download(&dir, meter);
            done.store(true, std::sync::atomic::Ordering::Relaxed);
            let _ = t.join();
            println!("
{}", p?.display());
            return Ok(());
        }
        let wav = std::fs::read(args.get(2).cloned().unwrap_or_default())?;
        let data = wav.windows(4).position(|w| w == b"data").map(|i| i + 8).unwrap_or(44);
        let pcm: Vec<f32> = wav[data..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
        let model = tansu_core::voice::local_model(&dir).ok_or_else(|| anyhow::anyhow!("no model in {}", dir.display()))?;
        eprintln!("{}", whisper_rs::print_system_info());
        let t = std::time::Instant::now();
        let v = tansu_core::voice::Voice::load(&model)?;
        let load = t.elapsed();
        let t = std::time::Instant::now();
        let text = v.transcribe(&pcm, args.get(3).map(String::as_str))?;
        println!("{text}
(load {:.1}s, transcribe {:.1}s for {:.1}s of audio)", load.as_secs_f64(), t.elapsed().as_secs_f64(), pcm.len() as f64 / 16000.0);
        return Ok(());
    }
    let rest = args.get(1..).unwrap_or(&[]).join(" ");
    let conn = tansu_core::db::open(&db)?;
    match cmd.as_str() {
        "extract" => {
            for seg in tansu_core::extract::extract(std::path::Path::new(&rest))? {
                println!("[{}] {}", seg.loc.map(|l| l.to_string()).unwrap_or_default(), seg.text);
            }
        }
        "like" => {
            let doc: i64 = conn.query_row("SELECT id FROM docs WHERE path = ?1 OR name = ?1", [&rest], |r| r.get(0))?;
            let sem = tansu_core::Semantic::load(&model_dir())?;
            for h in tansu_core::search::similar(&conn, doc, &sem.similar(&conn, doc, 20)?, &Vec::new(), 20)? {
                println!("{}", h.path);
            }
        }
        "add" => {
            // dunce keeps "C:\..." and "\\server\share\..." usable: stripping
            // \\?\ by hand would turn \\?\UNC\server\share into a bogus path.
            let p = dunce::canonicalize(&rest)?;
            let s = p.to_string_lossy().into_owned();
            tansu_core::db::add_root(&conn, &s)?;
            println!("added {s}");
        }
        "index" => {
            let ix = tansu_core::Indexer::new(db.clone(), std::env::current_exe()?);
            let t = std::time::Instant::now();
            let p = ix.progress.clone();
            let h = std::thread::spawn(move || ix.run());
            while !h.is_finished() {
                std::thread::sleep(std::time::Duration::from_millis(500));
                let g = p.lock().unwrap().clone();
                eprint!("\r{} seen={} todo={} done={} failed={}        ", g.phase, g.files_seen, g.to_index, g.indexed, g.failed);
            }
            h.join().unwrap()?;
            let g = p.lock().unwrap().clone();
            eprintln!("\nindexed {} files ({} failed, {} removed) in {:.1}s", g.indexed, g.failed, g.removed, t.elapsed().as_secs_f64());
        }
        "embed" => {
            let sem = tansu_core::Semantic::load(&model_dir())?;
            let t = std::time::Instant::now();
            let mut n = 0;
            sem.embed_pending(&conn, || false, |k| {
                n += k;
                eprint!("\rembedded {n} passages ({:.1}/s)   ", n as f64 / t.elapsed().as_secs_f64());
            })?;
            eprintln!("\ndone in {:.1}s", t.elapsed().as_secs_f64());
        }
        "search" | "ask" => {
            let sem = if cmd == "ask" { Some(tansu_core::Semantic::load(&model_dir())?) } else { None };
            let t = std::time::Instant::now();
            let q = tansu_core::parse_query(&rest, tansu_core::index::now());
            let ranked = match &sem { Some(s) if !q.text.trim().is_empty() => Some(s.search(&conn, &q.text, 300)?), _ => None };
            let hits = tansu_core::search(&conn, &q, 10, ranked.as_ref(), None)?;
            let ms = t.elapsed().as_millis();
            for h in &hits {
                let loc = h.loc.map(|l| format!(" (p.{l})")).unwrap_or_default();
                println!("{:.4}  {}{}\n        {}", h.score, h.path, loc, h.snippet);
            }
            println!("{} results in {ms} ms", hits.len());
        }
        "photos" => {
            let p = tansu_core::photos::Photos::load(&model_dir())?;
            let t = std::time::Instant::now();
            let n = p.embed_pending(&conn, || false, |_| {})?;
            eprintln!("{n} photos read in {:.1}s", t.elapsed().as_secs_f64());
            if !rest.trim().is_empty() {
                std::env::set_var("TANSU_TRACE", "1");
                let t = std::time::Instant::now();
                let r = p.search(&conn, &rest, 20)?;
                eprintln!("{} photos in {} ms", r.len(), t.elapsed().as_millis());
                for (d, lift) in r {
                    let path: String = conn.query_row("SELECT path FROM docs WHERE id=?1", [d], |r| r.get(0))?;
                    println!("{lift:+.3} {path}");
                }
            }
        }
        "stats" => println!("{}", serde_json::to_string_pretty(&tansu_core::stats(&conn)?)?),
        _ => bail!("usage: tansu [--db FILE] add <folder> | index | embed | search <words> | ask <words> | stats"),
    }
    Ok(())
}

fn model_dir() -> PathBuf {
    default_db().with_file_name("models")
}

/// Where each system keeps an application's own data. The app was called
/// Sift before: an index left in the old folder is used as long as the new
/// one has none.
fn default_db() -> PathBuf {
    let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let home = || env("HOME").unwrap_or_else(|| PathBuf::from("."));
    let dir = |name: &str| if cfg!(windows) {
        env("LOCALAPPDATA").unwrap_or_else(|| PathBuf::from(".")).join(name)
    } else if cfg!(target_os = "macos") {
        home().join("Library").join("Application Support").join(name)
    } else {
        env("XDG_DATA_HOME").unwrap_or_else(|| home().join(".local").join("share")).join(name.to_lowercase())
    };
    let db = dir("Tansu").join("index.db");
    let old = dir("Sift").join("index.db");
    if !db.exists() && old.exists() { old } else { db }
}
