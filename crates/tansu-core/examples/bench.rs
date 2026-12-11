//! Indexing and search speed on a folder.
//!   cargo run --release --example bench -- <db> <folder> [models]
//! A new db indexes the folder from scratch; an existing one measures a
//! rescan with nothing changed. Then times searches the way the app runs
//! them (keywords, plus meaning and photos when models are given).
use anyhow::Result;
use std::path::PathBuf;
use std::time::Instant;

const QUERIES: &[&str] = &[
    "budget", "invoice", "rental contract", "meeting minutes", "quarterly revenue", "garden", "tax return",
    "kitchen renovation", "office chairs delivery", "holiday", "beach", "mountain", "salary review", "supplier payment deadline",
    "museum library", "inv", "proj", "report 2026", "quantum physics", "travel hotel flight",
];

fn main() -> Result<()> {
    tansu_core::maybe_run_worker();
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (db, folder) = (PathBuf::from(&a[0]), &a[1]);
    let fresh = !db.exists();
    let conn = tansu_core::db::open(&db)?;
    if fresh {
        tansu_core::db::add_root(&conn, &dunce::canonicalize(folder)?.to_string_lossy())?;
    }
    let t = Instant::now();
    let mut ix = tansu_core::Indexer::new(db.clone(), std::env::current_exe()?);
    if let Some(n) = std::env::var("WORKERS").ok().and_then(|v| v.parse().ok()) {
        ix.workers = n;
    }
    println!("workers: {}", ix.workers);
    ix.run()?;
    let secs = t.elapsed().as_secs_f64();
    let p = ix.progress();
    let bytes: i64 = conn.query_row("SELECT COALESCE(SUM(size),0) FROM docs WHERE status = 1", [], |r| r.get(0))?;
    println!(
        "index: {} read, {} failed in {secs:.2}s = {:.0} files/s, {:.1} MB/s",
        p.indexed, p.failed, p.indexed as f64 / secs, bytes as f64 / 1e6 / secs
    );
    let models = a.get(2).map(PathBuf::from);
    let sem = models.as_ref().map(|m| tansu_core::Semantic::load(m)).transpose()?;
    let pics = models.as_ref().map(|m| tansu_core::photos::Photos::load(m)).transpose()?;
    if let Some(s) = &sem {
        if let Some(secs) = std::env::var("EMBED_SECS").ok().and_then(|v| v.parse::<f64>().ok()) {
            // Embeds for that long (from a fresh index: the smallest files first).
            let t = Instant::now();
            let n = s.embed_pending(&conn, || t.elapsed().as_secs_f64() > secs, |_| {})?;
            println!("embed: {n} passages in {:.1}s = {:.1}/s", t.elapsed().as_secs_f64(), n as f64 / t.elapsed().as_secs_f64());
        }
        s.refresh(&conn)?;
    }
    if let Some(p) = &pics {
        p.refresh(&conn)?;
    }
    let mut times = Vec::new();
    for round in 0..3 {
        for q in QUERIES {
            let t = Instant::now();
            let pq = tansu_core::parse_query(q, tansu_core::index::now());
            let r = sem.as_ref().map(|s| s.rank(&pq.text, 200)).transpose()?;
            let l = pics.as_ref().map(|p| p.rank(&pq.text, 60)).transpose()?;
            let hits = tansu_core::search(&conn, &pq, 50, r.as_ref(), l.as_ref())?;
            if round > 0 {
                times.push(t.elapsed().as_secs_f64() * 1000.0);
            }
            std::hint::black_box(hits);
        }
    }
    times.sort_by(|a, b| a.total_cmp(b));
    let at = |f: f64| times[((times.len() - 1) as f64 * f).round() as usize];
    println!("search: p50 {:.1} ms, p95 {:.1} ms, max {:.1} ms over {} searches", at(0.5), at(0.95), at(1.0), times.len());
    Ok(())
}
