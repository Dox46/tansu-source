//! Voice search: speech to text on this computer with whisper.cpp and the
//! Whisper large-v3-turbo model (about a hundred languages). The model is
//! downloaded once from Hugging Face; after that nothing leaves the machine.

use anyhow::{anyhow, Context, Result};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

const REPO: &str = "ggerganov/whisper.cpp";
const FILE: &str = "ggml-large-v3-turbo-q5_0.bin";
pub const MODEL_BYTES: u64 = 574_041_195;

pub struct Voice {
    ctx: WhisperContext,
}

pub fn local_model(dir: &Path) -> Option<PathBuf> {
    let snaps = dir.join("models--ggerganov--whisper.cpp").join("snapshots");
    std::fs::read_dir(snaps).ok()?.flatten().map(|e| e.path().join(FILE)).find(|p| p.is_file())
}

#[derive(Default)]
pub struct Download {
    pub done: AtomicU64,
    pub total: AtomicU64,
}

struct Meter(Arc<Download>);
impl hf_hub::api::Progress for Meter {
    fn init(&mut self, size: usize, _filename: &str) {
        self.0.total.store(size as u64, Ordering::Relaxed);
        self.0.done.store(0, Ordering::Relaxed);
    }
    fn update(&mut self, size: usize) {
        self.0.done.fetch_add(size as u64, Ordering::Relaxed);
    }
    fn finish(&mut self) {}
}

pub fn download(dir: &Path, meter: Arc<Download>) -> Result<PathBuf> {
    if let Some(p) = local_model(dir) {
        return Ok(p);
    }
    std::fs::create_dir_all(dir)?;
    let api = hf_hub::api::sync::ApiBuilder::new().with_cache_dir(dir.to_path_buf()).with_progress(false).build()?;
    let path = api.model(REPO.to_owned()).download_with_progress(FILE, Meter(meter)).context("downloading the voice model")?;
    Ok(path)
}

impl Voice {
    pub fn load(model: &Path) -> Result<Self> {
        let mut p = WhisperContextParameters::default();
        p.use_gpu(false);

        let ctx = WhisperContext::new_with_params(model.to_str().ok_or_else(|| anyhow!("model path"))?, p)
            .map_err(|e| anyhow!("loading the voice model: {e}"))?;
        Ok(Self { ctx })
    }

    /// `pcm`: mono samples at 16 kHz in [-1, 1]. `lang`: a language code to
    /// expect, or None to let the model recognise it.
    pub fn transcribe(&self, pcm: &[f32], lang: Option<&str>) -> Result<String> {
        if pcm.len() < 16_000 / 4 {
            return Ok(String::new());
        }
        let mut state = self.ctx.create_state().map_err(|e| anyhow!("{e}"))?;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        let threads = crate::env_var("THREADS").and_then(|v| v.parse().ok())
            .unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8));
        params.set_n_threads(threads as i32);
        params.set_language(Some(lang.unwrap_or("auto")));
        params.set_translate(false);
        params.set_no_context(true);
        params.set_suppress_blank(true);
        // Whisper can loop, repeating the phrase until its token limit; that
        // is where the time goes. Nobody says more than about six tokens a
        // second, so cap the output to what the audio could hold.
        let secs_spoken = pcm.len() as f64 / 16_000.0;
        params.set_max_tokens((secs_spoken * 6.0 + 12.0) as i32);
        // One pass over the audio: otherwise Whisper moves on into the silence
        // that pads the window, encodes again and invents more words.
        params.set_single_segment(true);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        // Whisper always encodes a 30 s window (1500 frames). A search is a few
        // seconds long, so encode only as much as the audio needs, with room
        // to spare; this is many times faster for the same words.
        let secs = pcm.len() as f64 / 16_000.0;
        let ctx = crate::env_var("AUDIO_CTX").and_then(|v| v.parse().ok())
            .unwrap_or(((secs + 1.0) / 30.0 * 1500.0).ceil() as i32 + 64);
        if ctx < 1500 {
            params.set_audio_ctx(ctx.clamp(256, 1500));
        }
        state.full(params, pcm).map_err(|e| anyhow!("transcription failed: {e}"))?;
        let mut out = String::new();
        for seg in state.as_iter() {
            if let Ok(t) = seg.to_str_lossy() {
                out.push_str(&t);
            }
        }
        Ok(clean(&out))
    }
}

/// Whisper writes things like "[Music]" or "(silence)" for non-speech, and
/// ends short phrases with a full stop that a search does not want.
fn clean(s: &str) -> String {
    let mut out = String::new();
    let mut depth = 0;
    for c in s.chars() {
        match c {
            '[' | '(' => depth += 1,
            ']' | ')' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    let t = out.split_whitespace().collect::<Vec<_>>().join(" ");
    t.trim_end_matches(['.', '。', '!', '！', '?', '？']).trim().to_owned()
}

pub fn decode_pcm(b64: &str) -> Result<Vec<f32>> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).context("audio is not base64")?;
    Ok(bytes.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_whisper_output() {
        assert_eq!(clean(" [Music] facture d'électricité."), "facture d'électricité");
        assert_eq!(clean("家賃の契約書。"), "家賃の契約書");
        assert_eq!(clean("(silence)"), "");
    }

    #[test]
    fn decodes_pcm() {
        use base64::Engine;
        let raw: Vec<u8> = [0i16, 16384, -32768].iter().flat_map(|v| v.to_le_bytes()).collect();
        let b = base64::engine::general_purpose::STANDARD.encode(raw);
        assert_eq!(decode_pcm(&b).unwrap(), vec![0.0, 0.5, -1.0]);
    }
}
