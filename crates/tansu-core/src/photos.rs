//! Search photos by what they show. Each image is turned into a vector by
//! CLIP (ViT-B/32, OpenAI). A multilingual text encoder trained to land in
//! the same space (sentence-transformers clip-ViT-B-32-multilingual-v1, 50+
//! languages) turns the query into a vector, so "beach at sunset", "plage au
//! coucher du soleil" and "夕焼けの海" find the same pictures.
//!
//! Optional: the two models weigh about 470 MB and are downloaded only when
//! the person turns photo search on. Everything runs on the CPU, locally.

use crate::search::{Looks, Ranked};
use anyhow::{anyhow, Context, Result};
use fastembed::{
    ImageEmbedding, ImageEmbeddingModel, ImageInitOptions, InitOptionsUserDefined, Pooling, TextEmbedding,
    TokenizerFiles, UserDefinedEmbeddingModel,
};
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const DIM: usize = 512;
const TEXT_DIM: usize = 768;
const BATCH: usize = 8;

pub const PHOTO_EXT: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff"];

const TEXT_REPO: &str = "sentence-transformers/clip-ViT-B-32-multilingual-v1";
const TEXT_FILES: &[&str] = &[
    "onnx/model_quint8_avx2.onnx",
    "2_Dense/model.safetensors",
    "tokenizer.json",
    "config.json",
    "special_tokens_map.json",
    "tokenizer_config.json",
];

pub struct Photos {
    vision: Mutex<ImageEmbedding>,
    text: Mutex<TextEmbedding>,
    dense: Vec<f32>,
    null: Vec<f32>,
    store: Mutex<Store>,
}

/// Words about nothing in particular, and about many unrelated things. How
/// close a picture is to them says how close it is to any query: plain
/// gradients, noise and video frames sit near everything (hubs), so their raw
/// score means nothing until this baseline is taken away.
const NULL_PROMPTS: &[&str] = &[
    "a photo", "an image", "a picture", "a screenshot", "a document", "some text", "a texture", "a pattern",
    "a colour", "a background", "an object", "something", "a scene", "a frame", "a graphic", "a person",
    "an animal", "a car", "food", "a building", "a tree", "a room", "a city street", "a sports game", "a machine",
    "a musical instrument", "a book", "a computer", "clothes", "the sky", "water", "a toy",
];

#[derive(Default)]
struct Store {
    ids: Vec<i64>,
    vecs: Vec<f32>,
    base: Vec<f32>,
    loaded: (i64, i64, i64),
}

impl Photos {
    pub fn load(cache: &Path) -> Result<Self> {
        let t = std::time::Instant::now();
        let trace = |w: &str| if crate::env_os("TRACE").is_some() { eprintln!("photos: {w} at {:?}", t.elapsed()) };
        trace("start");
        let vision = ImageEmbedding::try_new(
            ImageInitOptions::new(ImageEmbeddingModel::ClipVitB32)
                .with_cache_dir(cache.to_path_buf())
                .with_show_download_progress(false),
        )
        .map_err(|e| anyhow!("image model: {e}"))?;
        trace("vision loaded");
        let dir = text_files(cache)?;
        trace("text files found");
        let read = |f: &str| std::fs::read(dir.join(f)).with_context(|| format!("reading {f}"));
        let files = TokenizerFiles {
            tokenizer_file: read("tokenizer.json")?,
            config_file: read("config.json")?,
            special_tokens_map_file: read("special_tokens_map.json")?,
            tokenizer_config_file: read("tokenizer_config.json")?,
        };
        let model = UserDefinedEmbeddingModel::new(read("onnx/model_quint8_avx2.onnx")?, files).with_pooling(Pooling::Mean);
        let text = TextEmbedding::try_new_from_user_defined(model, InitOptionsUserDefined::new())
            .map_err(|e| anyhow!("photo text model: {e}"))?;
        trace("text loaded");
        let dense = read_dense(&read("2_Dense/model.safetensors")?)?;
        let mut me = Self { vision: Mutex::new(vision), text: Mutex::new(text), dense, null: Vec::new(), store: Mutex::default() };
        let mut null = vec![0f32; DIM];
        for p in NULL_PROMPTS {
            me.embed_query(p)?.iter().zip(null.iter_mut()).for_each(|(a, b)| *b += a);
        }
        normalize(&mut null);
        me.null = null;
        trace("null prompts");
        Ok(me)
    }

    fn embed_query(&self, query: &str) -> Result<Vec<f32>> {
        let mut m = self.text.lock().map_err(|_| anyhow!("model lock"))?;
        // Mean pooling then a linear map with no bias, so projecting the
        // normalized vector gives the same direction as projecting the raw one.
        let t = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| m.embed(&[query], None)))
            .map_err(|_| anyhow!("embed: model crashed"))?
            .map_err(|e| anyhow!("embed: {e}"))?
            .pop()
            .unwrap_or_default();
        if t.len() != TEXT_DIM {
            return Err(anyhow!("unexpected text vector size {}", t.len()));
        }
        let mut out: Vec<f32> = self.dense.chunks_exact(TEXT_DIM).map(|row| dot(row, &t)).collect();
        normalize(&mut out);
        Ok(out)
    }

    pub fn embed_pending(&self, conn: &Connection, stop: impl Fn() -> bool, mut on_batch: impl FnMut(u64)) -> Result<u64> {
        let exts = PHOTO_EXT.iter().map(|e| format!("'{e}'")).collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT d.id, d.path, d.mtime FROM docs d LEFT JOIN photo_vec p ON p.doc_id = d.id \
             WHERE d.ext IN ({exts}) AND (p.doc_id IS NULL OR p.mtime != d.mtime) ORDER BY d.mtime DESC LIMIT {BATCH}"
        );
        let mut done = 0;
        loop {
            if stop() {
                break;
            }
            let rows: Vec<(i64, String, i64)> = {
                let mut st = conn.prepare_cached(&sql)?;
                let r = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
                r
            };
            if rows.is_empty() {
                break;
            }
            // An error here (the model is unusable) stops the pass without
            // writing anything: marking the batch unreadable would hide good
            // photos until they change.
            let vecs = self.embed_images(&rows.iter().map(|r| PathBuf::from(&r.1)).collect::<Vec<_>>())?;
            let tx = conn.unchecked_transaction()?;
            for ((id, _, mtime), v) in rows.iter().zip(vecs) {
                // An empty vector marks a picture that could not be read, so
                // it is not tried again until the file changes.
                let blob = v.map(|v| to_blob(&v)).unwrap_or_default();
                tx.execute(
                    "INSERT INTO photo_vec(doc_id, mtime, vec) VALUES (?1, ?2, ?3) \
                     ON CONFLICT(doc_id) DO UPDATE SET mtime = excluded.mtime, vec = excluded.vec",
                    params![id, mtime, blob],
                )?;
            }
            tx.commit()?;
            done += rows.len() as u64;
            on_batch(rows.len() as u64);
        }
        Ok(done)
    }

    /// One bad file must not sink the batch: on failure, retry one by one.
    /// None for a picture that cannot be read; Err when the model cannot be
    /// used at all.
    fn embed_images(&self, paths: &[PathBuf]) -> Result<Vec<Option<Vec<f32>>>> {
        let mut m = self.vision.lock().map_err(|_| anyhow!("image model lock poisoned"))?;
        let fix = |mut v: Vec<f32>| {
            normalize(&mut v);
            v
        };
        // A decoder panicking on one odd picture must neither poison the lock
        // (every later photo would fail) nor lose the batch.
        let mut embed = |batch: Vec<PathBuf>, size: usize| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| m.embed(batch, Some(size)))).ok().and_then(Result::ok)
        };
        if let Some(all) = embed(paths.to_vec(), BATCH) {
            return Ok(all.into_iter().map(|v| Some(fix(v))).collect());
        }
        Ok(paths.iter().map(|p| embed(vec![p.clone()], 1).and_then(|mut v| v.pop()).map(fix)).collect())
    }

    /// Reloads vectors from the database if photos were added, changed or
    /// removed. The only part of a search that reads the database: callers
    /// can hold a connection for this alone, not while the model runs.
    pub fn refresh(&self, conn: &Connection) -> Result<()> {
        // Only rows of photo files whose vector matches the file as it is:
        // a row left by a deleted photo whose id now names another file, or
        // by an older version of the picture, is not this file's look.
        let exts = PHOTO_EXT.iter().map(|e| format!("'{e}'")).collect::<Vec<_>>().join(",");
        let from = format!(
            "FROM photo_vec p JOIN docs d ON d.id = p.doc_id AND d.mtime = p.mtime WHERE length(p.vec) > 0 AND d.ext IN ({exts})"
        );
        let key: (i64, i64, i64) = conn.query_row(
            &format!("SELECT COUNT(*), COALESCE(SUM(p.doc_id), 0), COALESCE(SUM(p.mtime), 0) {from}"),
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let mut s = self.store.lock().map_err(|_| anyhow!("store lock"))?;
        if key == s.loaded {
            return Ok(());
        }
        let mut st = conn.prepare(&format!("SELECT p.doc_id, p.vec {from}"))?;
        let mut ids = Vec::new();
        let mut vecs = Vec::new();
        for row in st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))? {
            let (d, b) = row?;
            if b.len() != DIM * 4 {
                continue;
            }
            ids.push(d);
            vecs.extend(b.chunks_exact(4).map(|x| f32::from_le_bytes([x[0], x[1], x[2], x[3]])));
        }
        let base = vecs.chunks_exact(DIM).map(|v| dot(&self.null, v)).collect();
        *s = Store { ids, vecs, base, loaded: key };
        Ok(())
    }

    /// Photos ranked by how well they match the words, weak ones dropped.
    pub fn search(&self, conn: &Connection, query: &str, depth: usize) -> Result<Looks> {
        self.refresh(conn)?;
        self.rank(query, depth)
    }

    /// [`Self::search`] over the vectors already loaded by [`Self::refresh`].
    /// A picture is kept when the words lift it clearly above its own
    /// baseline, its raw similarity is that of a real match, and it is close
    /// to the best picture found.
    pub fn rank(&self, query: &str, depth: usize) -> Result<Looks> {
        let scored = self.scores(query, depth)?;
        let best = scored.first().map(|x| x.2).unwrap_or(0.0);
        let floor = MIN_LIFT.max(best - LIFT_SPREAD);
        Ok(scored.into_iter().filter(|x| x.2 >= floor && x.1 >= MIN_SCORE).map(|x| (x.0, x.2)).collect())
    }

    pub fn scores(&self, query: &str, depth: usize) -> Result<Vec<(i64, f32, f32)>> {
        let q = self.embed_query(query)?;
        let s = self.store.lock().map_err(|_| anyhow!("store lock"))?;
        let mut scored: Vec<(i64, f32, f32)> = s
            .vecs
            .chunks_exact(DIM)
            .zip(&s.ids)
            .zip(&s.base)
            .map(|((v, d), b)| {
                let raw = dot(&q, v);
                (*d, raw, raw - b)
            })
            .collect();
        scored.sort_by(|a, b| b.2.total_cmp(&a.2));
        scored.truncate(depth);
        Ok(scored)
    }
}

impl Photos {
    pub fn similar(&self, conn: &Connection, doc: i64, depth: usize) -> Result<Ranked> {
        self.refresh(conn)?;
        self.like(doc, depth)
    }

    pub fn like(&self, doc: i64, depth: usize) -> Result<Ranked> {
        let s = self.store.lock().map_err(|_| anyhow!("store lock"))?;
        let Some(pos) = s.ids.iter().position(|d| *d == doc) else { return Ok(Vec::new()) };
        let q = s.vecs[pos * DIM..(pos + 1) * DIM].to_vec();
        let mut scored: Vec<(f32, i64)> =
            s.vecs.chunks_exact(DIM).zip(&s.ids).filter(|(_, d)| **d != doc).map(|(v, d)| (dot(&q, v), *d)).filter(|x| x.0 < COPY).collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        if crate::env_os("TRACE").is_some() {
            for (sc, d) in scored.iter().take(8) {
                eprintln!("LOOK {sc:.3} doc={d}");
            }
        }
        let best = scored.first().map(|x| x.0).unwrap_or(0.0);
        let floor = LOOK_MIN.max(best - LOOK_SPREAD);
        Ok(scored.into_iter().take_while(|(sc, _)| *sc >= floor).take(depth).map(|(_, d)| (d, None)).collect())
    }
}

/// Pictures compared with pictures score high: landscapes are all around
/// 0.8 with one another. Copies score 1.0, the same scene about 0.9.
pub const LOOK_MIN: f32 = 0.85;
pub const LOOK_SPREAD: f32 = 0.1;
/// Above this the two pictures are the same one (a copy, a resized or
/// re-encoded export): not shown as "similar".
/// Measured: a resized, re-encoded export 0.983; another shot of the same
/// scene 0.94.
pub const COPY: f32 = 0.97;

/// CLIP similarities are low in absolute terms: a picture of the thing asked
/// for scores 0.26 to 0.30, while gradients, noise and dark video frames
/// score 0.22 to 0.25 for any words at all. Measured on the fixture of
/// `examples/relevance.rs`.
pub const MIN_SCORE: f32 = 0.25;
/// Lift over the picture's own baseline: matches rise 0.025 to 0.075 above
/// it, unrelated pictures stay within about 0.015.
pub const MIN_LIFT: f32 = 0.025;
/// Kept pictures are within this of the best lift.
pub const LIFT_SPREAD: f32 = 0.025;

fn text_files(cache: &Path) -> Result<PathBuf> {
    let repo_dir = cache.join(format!("models--{}", TEXT_REPO.replace('/', "--"))).join("snapshots");
    if let Ok(snaps) = std::fs::read_dir(&repo_dir) {
        for snap in snaps.flatten() {
            let d = snap.path();
            if TEXT_FILES.iter().all(|f| d.join(f).is_file()) {
                return Ok(d);
            }
        }
    }
    let api = hf_hub::api::sync::ApiBuilder::new()
        .with_cache_dir(cache.to_path_buf())
        .with_progress(false)
        .build()
        .map_err(|e| anyhow!("download setup: {e}"))?;
    let repo = api.model(TEXT_REPO.to_string());
    let mut first = None;
    for f in TEXT_FILES {
        let p = repo.get(f).map_err(|e| anyhow!("downloading {f}: {e}"))?;
        if first.is_none() {
            first = Some(p);
        }
    }
    // The first file is onnx/model…; its snapshot folder is two levels up.
    first
        .and_then(|p| p.parent().and_then(Path::parent).map(Path::to_path_buf))
        .ok_or_else(|| anyhow!("model files not found"))
}

fn read_dense(bytes: &[u8]) -> Result<Vec<f32>> {
    let n = u64::from_le_bytes(bytes.get(..8).ok_or_else(|| anyhow!("short file"))?.try_into()?) as usize;
    let header: serde_json::Value = serde_json::from_slice(bytes.get(8..8 + n).ok_or_else(|| anyhow!("short header"))?)?;
    let (_, t) = header
        .as_object()
        .and_then(|o| o.iter().find(|(k, _)| k.as_str() != "__metadata__"))
        .ok_or_else(|| anyhow!("no tensor"))?;
    if t["dtype"] != "F32" || t["shape"] != serde_json::json!([DIM, TEXT_DIM]) {
        return Err(anyhow!("unexpected dense layer {t}"));
    }
    let off = |i: usize| t["data_offsets"][i].as_u64().map(|x| x as usize).ok_or_else(|| anyhow!("offsets"));
    let data = bytes.get(8 + n + off(0)?..8 + n + off(1)?).ok_or_else(|| anyhow!("short data"))?;
    Ok(data.chunks_exact(4).map(|x| f32::from_le_bytes([x[0], x[1], x[2], x[3]])).collect())
}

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
