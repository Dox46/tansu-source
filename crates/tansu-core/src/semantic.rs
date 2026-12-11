//! Search by meaning. EmbeddingGemma (Google, 300M parameters, 4-bit) maps
//! text in 100+ languages into one space, so a query in one language finds
//! documents written in another. Runs on the CPU, nothing leaves the machine.
//!
//! Vectors are computed in the background after the keyword index is ready,
//! for writing meant for people only (see PROSE_EXT: code and data files are
//! found well by keywords), smallest files first. They are kept in memory for
//! brute-force cosine search (a few milliseconds for hundreds of thousands of
//! passages).

use crate::search::Ranked;
use anyhow::{anyhow, Result};
use fastembed::{
    EmbeddingModel, InitOptionsUserDefined, OutputKey, Pooling, TextEmbedding, TextInitOptions, TokenizerFiles,
    UserDefinedEmbeddingModel,
};
use rusqlite::{params, Connection};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

pub const DIM: usize = 768;
const BATCH: usize = 8;
const BLOCK: usize = 512;
const QUIET_MS: u64 = 2500;

/// Milliseconds on a monotonic clock, from 1 up. A wall clock set back (or
/// forward) would pause background work for hours, or not at all.
fn mono_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

const PROSE_EXT: &[&str] = &[
    "txt", "md", "markdown", "rst", "org", "pdf", "docx", "docm", "dotx", "pptx", "pptm", "xlsx",
    "xlsm", "odt", "ods", "odp", "epub", "html", "htm", "xhtml", "rtf", "tex", "srt", "vtt", "log",
    "eml",
    "jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff",
];

pub struct Semantic {
    model: Mutex<TextEmbedding>,
    store: Mutex<Store>,
    last_query: AtomicU64,
}

#[derive(Default)]
struct Store {
    ids: Vec<(i64, i64)>, // (chunk, doc)
    vecs: Vec<f32>,
    loaded: (i64, i64),
}

impl Semantic {
    pub fn load(cache: &Path) -> Result<Self> {
        let model = match load_local(cache) {
            Some(m) => m,
            None => download(cache)?,
        };
        Ok(Self { model: Mutex::new(model), store: Mutex::default(), last_query: AtomicU64::new(0) })
    }

}

fn download(cache: &Path) -> Result<TextEmbedding> {
    TextEmbedding::try_new(
            TextInitOptions::new(EmbeddingModel::EmbeddingGemma300MQ4)
                .with_cache_dir(cache.to_path_buf())
                .with_show_download_progress(false),
        )
    .map_err(|e| anyhow!("embedding model: {e}"))
}

const REPO_DIR: &str = "models--onnx-community--embeddinggemma-300m-ONNX";

fn load_local(cache: &Path) -> Option<TextEmbedding> {
    let snaps = std::fs::read_dir(cache.join(REPO_DIR).join("snapshots")).ok()?;
    for snap in snaps.flatten() {
        let d = snap.path();
        let read = |name: &str| std::fs::read(d.join(name)).ok();
        let (Some(onnx), Some(data), Some(tok), Some(cfg), Some(special), Some(tcfg)) = (
            read("onnx/model_q4.onnx"),
            read("onnx/model_q4.onnx_data"),
            read("tokenizer.json"),
            read("config.json"),
            read("special_tokens_map.json"),
            read("tokenizer_config.json"),
        ) else {
            continue;
        };
        let files = TokenizerFiles { tokenizer_file: tok, config_file: cfg, special_tokens_map_file: special, tokenizer_config_file: tcfg };
        let mut m = UserDefinedEmbeddingModel::new(onnx, files)
            .with_pooling(Pooling::Mean)
            .with_external_initializer("model_q4.onnx_data".into(), data);
        m.output_key = Some(OutputKey::ByName("sentence_embedding"));
        match TextEmbedding::try_new_from_user_defined(m, InitOptionsUserDefined::new()) {
            Ok(t) => return Some(t),
            Err(e) => eprintln!("local model unusable, will download again: {e}"),
        }
    }
    None
}

impl Semantic {

    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        let mut m = self.model.lock().map_err(|_| anyhow!("model lock"))?;
        // A panic inside the runtime must not poison the lock, which would
        // turn off meaning search until restart.
        let mut out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| m.embed(texts, Some(BATCH))))
            .map_err(|_| anyhow!("embed: model crashed"))?
            .map_err(|e| anyhow!("embed: {e}"))?;
        for v in &mut out {
            normalize(v);
        }
        Ok(out)
    }

    pub fn embed_pending(&self, conn: &Connection, stop: impl Fn() -> bool, mut on_batch: impl FnMut(u64)) -> Result<u64> {
        let exts = PROSE_EXT.iter().map(|e| format!("'{e}'")).collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT c.id, d.name, c.text FROM chunks c JOIN docs d ON d.id = c.doc_id \
             WHERE c.vec IS NULL AND d.ext IN ({exts}) ORDER BY d.size, c.doc_id, c.ord LIMIT {BLOCK}"
        );
        let mut done = 0;
        // Finding the passages left scans every passage: done once per block,
        // not once per batch (it took longer than the model on large indexes).
        let mut queue: std::collections::VecDeque<(i64, String, String)> = Default::default();
        loop {
            if stop() {
                break;
            }
            let last = self.last_query.load(Ordering::Relaxed);
            if last != 0 && mono_ms().saturating_sub(last) < QUIET_MS {
                std::thread::sleep(std::time::Duration::from_millis(150));
                continue;
            }
            if queue.is_empty() {
                let mut st = conn.prepare_cached(&sql)?;
                for r in st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))? {
                    queue.push_back(r?);
                }
            }
            let rows: Vec<(i64, String, String)> = queue.drain(..queue.len().min(BATCH)).collect();
            if rows.is_empty() {
                break;
            }
            let texts: Vec<String> = rows.iter().map(|(_, name, text)| format!("title: {name} | text: {text}")).collect();
            let vecs = self.embed(&texts)?;
            let tx = conn.unchecked_transaction()?;
            let mut stored: Vec<(i64, i64, &Vec<f32>)> = Vec::new();
            {
                // The passage may have been replaced since the block was read
                // (its id reused by a new passage): only the same text gets it.
                let mut st = tx.prepare_cached("UPDATE chunks SET vec = ?2 WHERE id = ?1 AND vec IS NULL AND text = ?3")?;
                let mut doc = tx.prepare_cached("SELECT doc_id FROM chunks WHERE id = ?1")?;
                for ((id, _, text), v) in rows.iter().zip(&vecs) {
                    if st.execute(params![id, to_blob(v), text])? == 1 {
                        stored.push((*id, doc.query_row([id], |r| r.get(0))?, v));
                    }
                }
            }
            tx.commit()?;
            if let Ok(mut s) = self.store.lock() {
                for (c, d, v) in stored {
                    s.ids.push((c, d));
                    s.vecs.extend_from_slice(v);
                    s.loaded.0 += 1;
                    s.loaded.1 += c;
                }
            }
            done += rows.len() as u64;
            on_batch(rows.len() as u64);
        }
        Ok(done)
    }

    /// Reloads vectors from the database if passages were added or removed
    /// since last time. The only part of a search that reads the database:
    /// callers can hold a connection for this alone, not while the model runs.
    pub fn refresh(&self, conn: &Connection) -> Result<()> {
        let key: (i64, i64) =
            conn.query_row("SELECT COUNT(*), COALESCE(SUM(id), 0) FROM chunks WHERE vec IS NOT NULL", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let count = key.0;
        let mut s = self.store.lock().map_err(|_| anyhow!("store lock"))?;
        if key == s.loaded {
            return Ok(());
        }
        let mut st = conn.prepare("SELECT id, doc_id, vec FROM chunks WHERE vec IS NOT NULL")?;
        let mut ids = Vec::with_capacity(count as usize);
        let mut vecs = Vec::with_capacity(count as usize * DIM);
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Vec<u8>>(2)?)))?;
        for row in rows {
            let (c, d, b) = row?;
            if b.len() != DIM * 4 {
                continue;
            }
            ids.push((c, d));
            vecs.extend(b.chunks_exact(4).map(|x| f32::from_le_bytes([x[0], x[1], x[2], x[3]])));
        }
        *s = Store { ids, vecs, loaded: key };
        Ok(())
    }

    pub fn search(&self, conn: &Connection, query: &str, depth: usize) -> Result<Ranked> {
        self.last_query.store(mono_ms(), Ordering::Relaxed);
        self.refresh(conn)?;
        self.rank(query, depth)
    }

    pub fn rank(&self, query: &str, depth: usize) -> Result<Ranked> {
        let scored = self.scores(query, depth)?;
        let best = scored.first().map(|x| x.2).unwrap_or(0.0);
        let floor = MIN_SCORE.max(best - SPREAD);
        Ok(scored.into_iter().take_while(|x| x.2 >= floor).map(|(d, c, _)| (d, Some(c))).collect())
    }

    pub fn scores(&self, query: &str, depth: usize) -> Result<Vec<(i64, i64, f32)>> {
        self.last_query.store(mono_ms(), Ordering::Relaxed);
        let q = self.embed(&[format!("task: search result | query: {query}")])?.pop().unwrap_or_default();
        let s = self.store.lock().map_err(|_| anyhow!("store lock"))?;
        let mut scored: Vec<(f32, usize)> = s.vecs.chunks_exact(DIM).enumerate().map(|(i, v)| (dot(&q, v), i)).collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (score, i) in scored {
            if out.len() >= depth {
                break;
            }
            let (chunk, doc) = s.ids[i];
            if seen.insert(doc) {
                out.push((doc, chunk, score));
            }
        }
        Ok(out)
    }
}

impl Semantic {
    pub fn similar(&self, conn: &Connection, doc: i64, depth: usize) -> Result<Ranked> {
        self.refresh(conn)?;
        self.like(doc, depth)
    }

    pub fn like(&self, doc: i64, depth: usize) -> Result<Ranked> {
        let s = self.store.lock().map_err(|_| anyhow!("store lock"))?;
        let mut q = vec![0f32; DIM];
        let mut n = 0;
        for (i, (_, d)) in s.ids.iter().enumerate() {
            if *d == doc {
                q.iter_mut().zip(&s.vecs[i * DIM..(i + 1) * DIM]).for_each(|(a, b)| *a += b);
                n += 1;
            }
        }
        if n == 0 {
            return Ok(Vec::new());
        }
        normalize(&mut q);
        let mut centroids: std::collections::HashMap<i64, Vec<f32>> = std::collections::HashMap::new();
        for (i, (_, d)) in s.ids.iter().enumerate() {
            if *d != doc {
                let c = centroids.entry(*d).or_insert_with(|| vec![0f32; DIM]);
                c.iter_mut().zip(&s.vecs[i * DIM..(i + 1) * DIM]).for_each(|(a, b)| *a += b);
            }
        }
        let copies: std::collections::HashSet<i64> = centroids
            .into_iter()
            .filter_map(|(d, mut c)| {
                normalize(&mut c);
                (dot(&q, &c) >= DUPLICATE).then_some(d)
            })
            .collect();
        let mut scored: Vec<(f32, usize)> = s
            .vecs
            .chunks_exact(DIM)
            .enumerate()
            .filter(|(i, _)| s.ids[*i].1 != doc && !copies.contains(&s.ids[*i].1))
            .map(|(i, v)| (dot(&q, v), i))
            .collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        let trace = crate::env_os("TRACE").is_some();
        let floor = SIMILAR_MIN.max(scored.first().map(|x| x.0).unwrap_or(0.0) - SIMILAR_SPREAD);
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (score, i) in scored {
            if score < floor || out.len() >= depth {
                break;
            }
            let (chunk, d) = s.ids[i];
            if seen.insert(d) {
                if trace {
                    eprintln!("LIKE {score:.3} doc={d}");
                }
                out.push((d, Some(chunk)));
            }
        }
        Ok(out)
    }
}

/// Two documents on the same subject score above this; documents that only
/// share a language or a format score below.
/// Measured: a contract and its renewal 0.78, the same lease in French 0.60,
/// a contract and a water bill 0.52.
pub const SIMILAR_MIN: f32 = 0.55;
/// Kept documents are within this of the closest one.
pub const SIMILAR_SPREAD: f32 = 0.25;
/// Documents whose passages, taken together, point the same way as the
/// file's own are copies of it: "Similar files" leaves them out.
pub const DUPLICATE: f32 = 0.99;

/// Below this cosine similarity a passage is not about the query: passages
/// about it score 0.35 to 0.67 with EmbeddingGemma, unrelated ones reach 0.30
/// (short OCR text from screenshots and video stills sits near every query).
/// Measured on the fixture of `examples/relevance.rs`.
pub const MIN_SCORE: f32 = 0.33;
pub const SPREAD: f32 = 0.08;

fn normalize(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n > 0.0 {
        v.iter_mut().for_each(|x| *x /= n);
    }
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn to_blob(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}
