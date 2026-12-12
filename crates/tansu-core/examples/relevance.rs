//! Relevance check on a fixture corpus, the way the app searches.
//!   cargo run --release --example relevance -- <db> <models> <corpus> <queries.tsv>
//! queries.tsv: query <TAB> must (file names, `;`) <TAB> also acceptable (`;`)
//! A query with no must and no acceptable names should find nothing.
use anyhow::Result;
use std::path::PathBuf;
use std::time::Instant;

fn main() -> Result<()> {
    tansu_core::maybe_run_worker();
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (db, models, corpus, qfile) = (PathBuf::from(&a[0]), PathBuf::from(&a[1]), &a[2], &a[3]);
    let fresh = !db.exists();
    let conn = tansu_core::db::open(&db)?;
    if fresh {
        tansu_core::db::add_root(&conn, &dunce::canonicalize(corpus)?.to_string_lossy())?;
        let t = Instant::now();
        tansu_core::Indexer::new(db.clone(), std::env::current_exe()?).run()?;
        eprintln!("indexed in {:.1}s", t.elapsed().as_secs_f64());
    }
    let sem = tansu_core::Semantic::load(&models)?;
    sem.embed_pending(&conn, || false, |_| {})?;
    let pics = tansu_core::photos::Photos::load(&models)?;
    pics.embed_pending(&conn, || false, |_| {})?;
    sem.refresh(&conn)?;
    pics.refresh(&conn)?;
    let (mut hits_all, mut good_all, mut must_all, mut found_all) = (0usize, 0usize, 0usize, 0usize);
    let (mut top_all, mut top_good) = (0usize, 0usize);
    for line in std::fs::read_to_string(qfile)?.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#')) {
        let f: Vec<&str> = line.split('\t').collect();
        let split = |i: usize| -> Vec<String> { f.get(i).map(|s| s.split(';').map(|x| x.trim().to_lowercase()).filter(|x| !x.is_empty()).collect()).unwrap_or_default() };
        let (q, must, ok) = (f[0], split(1), split(2));
        if let Some(file) = q.strip_prefix('~') {
            // Files similar to the one with this name, as the app asks for them.
            let doc: i64 = conn.query_row("SELECT id FROM docs WHERE name = ?1", [file], |r| r.get(0))?;
            let hits = tansu_core::search::similar(&conn, doc, &sem.like(doc, 20)?, &pics.like(doc, 20)?, 20)?;
            score(q, &hits, &must, &ok, &mut hits_all, &mut good_all, &mut must_all, &mut found_all);
            top5(&hits, &must, &ok, &mut top_all, &mut top_good);
            continue;
        }
        let pq = tansu_core::parse_query(q, tansu_core::index::now());
        let long = pq.text.trim().chars().count() >= 2;
        let r = if long { Some(sem.rank(&pq.text, 200)?) } else { None };
        let p = if long { Some(pics.rank(&pq.text, 60)?) } else { None };
        if std::env::var_os("DUMP").is_some() && long {
            let name = |d: i64| -> String { conn.query_row("SELECT name FROM docs WHERE id=?1", [d], |r| r.get(0)).unwrap_or_default() };
            let sm: Vec<String> = sem.scores(&pq.text, 6)?.into_iter().map(|(d, _, s)| format!("{s:.3} {}", name(d))).collect();
            let ph: Vec<String> = pics.scores(&pq.text, 5)?.into_iter().map(|(d, s, l)| format!("{s:.3}/{l:+.3} {}", name(d))).collect();
            println!("DUMP {q:?}\n  SEM {}\n  PIC {}", sm.join(" | "), ph.join(" | "));
        }
        let hits = tansu_core::search(&conn, &pq, 20, r.as_ref(), p.as_ref())?;
        score(q, &hits, &must, &ok, &mut hits_all, &mut good_all, &mut must_all, &mut found_all);
        top5(&hits, &must, &ok, &mut top_all, &mut top_good);
    }
    println!(
        "PRECISION {:.3} ({good_all}/{hits_all})  TOP-5 PRECISION {:.3} ({top_good}/{top_all})  RECALL {:.3} ({found_all}/{must_all})",
        good_all as f64 / hits_all.max(1) as f64,
        top_good as f64 / top_all.max(1) as f64,
        found_all as f64 / must_all.max(1) as f64
    );
    Ok(())
}

/// Of the first five results (what fits on screen), how many are right.
fn top5(hits: &[tansu_core::Hit], must: &[String], ok: &[String], all: &mut usize, good: &mut usize) {
    for h in hits.iter().take(5) {
        let n = h.name.to_lowercase();
        *all += 1;
        *good += must.iter().chain(ok).any(|m| n.contains(m.as_str())) as usize;
    }
}

#[allow(clippy::too_many_arguments)]
fn score(q: &str, hits: &[tansu_core::Hit], must: &[String], ok: &[String], hits_all: &mut usize, good_all: &mut usize, must_all: &mut usize, found_all: &mut usize) {
    {
        let mut line = String::new();
        let mut good = 0;
        for h in hits {
            let n = h.name.to_lowercase();
            let fine = must.iter().chain(ok).any(|m| n.contains(m.as_str()));
            good += fine as usize;
            let why = format!("{}{}{}{}", if h.matched_name { "N" } else { "" }, if h.matched_text { "T" } else { "" }, if h.matched_meaning { "M" } else { "" }, if h.matched_image { "I" } else { "" });
            line.push_str(&format!("\n    {} {} [{}]", if fine { "+" } else { "x" }, h.name, why));
        }
        let found = must.iter().filter(|m| hits.iter().any(|h| h.name.to_lowercase().contains(m.as_str()))).count();
        *hits_all += hits.len();
        *good_all += good;
        *must_all += must.len();
        *found_all += found;
        println!("{q:?}: {}/{} good, {}/{} expected{line}", good, hits.len(), found, must.len());
    }
}
