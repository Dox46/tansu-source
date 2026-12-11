//! Prototype benchmark for local AI in Tansu: document summaries (text model)
//! and image descriptions (vision model), with llama.cpp through `llama-cpp-2`.
//!
//!   tansu-ai text  --model M.gguf --file doc.txt [options]
//!   tansu-ai image --model M.gguf --mmproj P.gguf --image pic.png [options]
//!
//! Options: --threads N (default: physical cores guess), --gpu-layers N (default 0),
//! --max-input N tokens (default 3000), --max-gen N tokens (default 320),
//! --image-max-tokens N (vision budget, default model's), --quiet (no streaming).

use std::io::Write;
use std::num::NonZeroU32;
use std::time::Instant;

use llama_cpp_2::context::params::LlamaContextParams;
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::model::LlamaModel;
use llama_cpp_2::mtmd::{
    mtmd_default_marker, MtmdBitmap, MtmdContext, MtmdContextParams, MtmdInputText,
};
use llama_cpp_2::sampling::LlamaSampler;
use llama_cpp_2::token::LlamaToken;

const SUMMARY_PROMPT: &str =
    "Summarise this document in 3–5 sentences, in the language of the document.";
const IMAGE_PROMPT: &str = "Describe this image in one or two sentences so it can be found by search; mention visible text.";

struct Opts {
    mode: String,
    model: String,
    mmproj: Option<String>,
    file: Option<String>,
    image: Option<String>,
    threads: i32,
    gpu_layers: u32,
    max_input: usize,
    max_gen: usize,
    image_max_tokens: i32,
    quiet: bool,
    /// Name the output language explicitly (e.g. "Japanese"); small models
    /// often answer in English when only told "the language of the document".
    lang: Option<String>,
}

fn parse() -> Opts {
    let mut a = std::env::args().skip(1);
    let mode = a.next().unwrap_or_default();
    let mut o = Opts {
        mode,
        model: String::new(),
        mmproj: None,
        file: None,
        image: None,
        threads: std::thread::available_parallelism().map(|n| n.get() as i32 / 2).unwrap_or(4).max(1),
        gpu_layers: 0,
        max_input: 3000,
        max_gen: 320,
        image_max_tokens: -1,
        quiet: false,
        lang: None,
    };
    while let Some(k) = a.next() {
        let mut v = || a.next().expect("missing value");
        match k.as_str() {
            "--model" => o.model = v(),
            "--mmproj" => o.mmproj = Some(v()),
            "--file" => o.file = Some(v()),
            "--image" => o.image = Some(v()),
            "--threads" => o.threads = v().parse().unwrap(),
            "--gpu-layers" => o.gpu_layers = v().parse().unwrap(),
            "--max-input" => o.max_input = v().parse().unwrap(),
            "--max-gen" => o.max_gen = v().parse().unwrap(),
            "--image-max-tokens" => o.image_max_tokens = v().parse().unwrap(),
            "--quiet" => o.quiet = true,
            "--lang" => o.lang = Some(v()),
            _ => panic!("unknown option {k}"),
        }
    }
    o
}

fn main() {
    let o = parse();
    if o.mode != "text" && o.mode != "image" {
        eprintln!("usage: tansu-ai text|image --model M [--mmproj P] [--file F | --image I] ...");
        std::process::exit(2);
    }
    let t0 = Instant::now();
    let mut backend = LlamaBackend::init().expect("backend");
    backend.void_logs();
    let mparams = LlamaModelParams::default().with_n_gpu_layers(o.gpu_layers);
    let model = LlamaModel::load_from_file(&backend, &o.model, &mparams).expect("load model");
    let mut mtmd = o.mmproj.as_ref().map(|p| {
        let params = MtmdContextParams {
            use_gpu: o.gpu_layers > 0,
            print_timings: false,
            n_threads: o.threads,
            media_marker: std::ffi::CString::new(mtmd_default_marker()).unwrap(),
            image_min_tokens: -1,
            image_max_tokens: o.image_max_tokens,
        };
        MtmdContext::init_from_file(p, &model, &params).expect("load mmproj")
    });
    let n_ctx = (o.max_input + o.max_gen + 512).max(2048) as u32;
    let cparams = LlamaContextParams::default()
        .with_n_ctx(NonZeroU32::new(n_ctx))
        .with_n_batch(512)
        .with_n_ubatch(512)
        .with_n_threads(o.threads)
        .with_n_threads_batch(o.threads);
    let mut ctx = model.new_context(&backend, cparams).expect("context");
    let load_s = t0.elapsed().as_secs_f64();
    let vocab = model.vocab();

    // ---- prompt ----
    let t_prompt = Instant::now();
    let n_prompt: usize;
    let mut n_past: i32;
    let extra;
    if o.mode == "text" {
        let text = std::fs::read_to_string(o.file.as_ref().expect("--file")).expect("read file");
        let mut doc = vocab.tokenize(text.trim().as_bytes(), false, false);
        let doc_tokens = doc.len();
        doc.truncate(o.max_input);
        extra = format!("doc_tokens={doc_tokens} used={}", doc.len());
        // Qwen3 ChatML; the empty think block is what the template emits for
        // enable_thinking=false, and /no_think makes it explicit.
        let pre = "<|im_start|>user\n<document>\n";
        let instruction = match &o.lang {
            Some(l) => format!("Summarise this document in 3–5 sentences, in {l}."),
            None => SUMMARY_PROMPT.to_string(),
        };
        // Qwen3-VL Instruct has no thinking mode: plain ChatML for it.
        let post = if o.model.contains("VL") {
            format!("\n</document>\n\n{instruction}<|im_end|>\n<|im_start|>assistant\n")
        } else {
            format!(
                "\n</document>\n\n{instruction} /no_think<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
            )
        };
        let mut toks: Vec<LlamaToken> = vocab.tokenize(pre.as_bytes(), false, true);
        toks.extend(doc);
        toks.extend(vocab.tokenize(post.as_bytes(), false, true));
        n_prompt = toks.len();
        let mut batch = LlamaBatch::new(512, 1);
        let last = toks.len() - 1;
        for (ci, chunk) in toks.chunks(512).enumerate() {
            batch.clear();
            for (j, t) in chunk.iter().enumerate() {
                let i = ci * 512 + j;
                batch.add(*t, i as i32, &[0], i == last).unwrap();
            }
            ctx.decode(&mut batch).expect("decode prompt");
        }
        n_past = toks.len() as i32;
    } else {
        let m = mtmd.as_mut().expect("--mmproj required for image");
        let path = o.image.as_ref().expect("--image");
        let bmp = MtmdBitmap::from_file(m, path, false).expect("load image");
        extra = format!("image={}x{}", bmp.nx(), bmp.ny());
        let text = format!(
            "<|im_start|>user\n{}{IMAGE_PROMPT}<|im_end|>\n<|im_start|>assistant\n",
            mtmd_default_marker()
        );
        let chunks = m
            .tokenize(MtmdInputText { text, add_special: true, parse_special: true }, &[&bmp])
            .expect("tokenize");
        n_prompt = chunks.total_tokens();
        n_past = chunks.eval_chunks(m, &mut ctx, 0, 0, 512, true).expect("eval chunks");
    }
    let prompt_s = t_prompt.elapsed().as_secs_f64();

    // ---- generate ----
    let mut sampler = LlamaSampler::chain_simple([
        LlamaSampler::top_k(20),
        LlamaSampler::top_p(0.8, 1),
        LlamaSampler::temp(0.7),
        LlamaSampler::dist(42),
    ]);
    let t_gen = Instant::now();
    let mut ttft = 0.0;
    let mut out: Vec<u8> = Vec::new();
    let mut n_gen = 0usize;
    let mut batch = LlamaBatch::new(1, 1);
    let mut stdout = std::io::stdout();
    let mut printed = 0usize;
    while n_gen < o.max_gen {
        let tok = sampler.sample(&ctx, -1);
        sampler.accept(tok);
        if n_gen == 0 {
            ttft = t_prompt.elapsed().as_secs_f64();
        }
        if vocab.is_eog(tok) {
            break;
        }
        n_gen += 1;
        out.extend(vocab.token_to_piece(tok, false, None));
        if !o.quiet {
            // print only complete UTF-8
            let valid = match std::str::from_utf8(&out[printed..]) {
                Ok(s) => s.len(),
                Err(e) => e.valid_up_to(),
            };
            stdout.write_all(&out[printed..printed + valid]).ok();
            stdout.flush().ok();
            printed += valid;
        }
        batch.clear();
        batch.add(tok, n_past, &[0], true).unwrap();
        n_past += 1;
        ctx.decode(&mut batch).expect("decode");
    }
    let gen_s = t_gen.elapsed().as_secs_f64();
    let total_s = t0.elapsed().as_secs_f64();
    if o.quiet {
        println!("{}", String::from_utf8_lossy(&out));
    } else {
        println!();
    }
    let (peak_ws, peak_priv) = peak_mem_mb();
    println!(
        "RESULT mode={} threads={} gpu_layers={} {extra} load_s={load_s:.2} prompt_tokens={n_prompt} prompt_s={prompt_s:.2} pp_tps={:.1} ttft_s={ttft:.2} gen_tokens={n_gen} gen_s={gen_s:.2} gen_tps={:.1} total_s={total_s:.2} peak_ws_mb={peak_ws} peak_private_mb={peak_priv}",
        o.mode,
        o.threads,
        o.gpu_layers,
        n_prompt as f64 / prompt_s,
        n_gen.saturating_sub(1) as f64 / gen_s.max(1e-9),
    );
}

#[cfg(windows)]
fn peak_mem_mb() -> (u64, u64) {
    #[repr(C)]
    #[derive(Default)]
    struct Pmc {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn K32GetProcessMemoryInfo(p: isize, c: *mut Pmc, cb: u32) -> i32;
    }
    let mut c = Pmc { cb: std::mem::size_of::<Pmc>() as u32, ..Default::default() };
    unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb) };
    ((c.peak_working_set_size >> 20) as u64, (c.peak_pagefile_usage >> 20) as u64)
}

#[cfg(not(windows))]
fn peak_mem_mb() -> (u64, u64) {
    (0, 0)
}
