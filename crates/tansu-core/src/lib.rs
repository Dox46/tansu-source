//! Tansu: local file search that works in every language.

pub mod builtin;
pub mod db;
pub mod diagnose;
pub mod extract;
pub mod formats;
pub mod fullscreen;
pub mod index;
pub mod legacy;
pub mod library;
pub mod ocr;
pub mod opendoc;
pub mod photos;
pub mod query;
pub mod search;
pub mod semantic;
pub mod service;
pub mod text;
#[cfg(feature = "voice")]
pub mod voice;
pub mod watch;
pub mod worker;

pub use index::{Indexer, Progress};
pub use rusqlite;
pub use query::{parse as parse_query, parse_at as parse_query_at, Group, Query};
pub use search::{preview, search, stats, Hit, Preview, Stats};
pub use semantic::Semantic;
pub use worker::{worker_main, WORKER_FLAG};

/// Must be the first line of every binary that may act as an extraction
/// worker (the app and the CLI both do).
pub fn maybe_run_worker() {
    if std::env::args().any(|a| a == WORKER_FLAG) {
        worker_main();
    }
}

/// Reads the environment variable `TANSU_<name>`. The app was called Sift
/// before: `SIFT_<name>` is still read when the new name is not set, so
/// existing scripts keep working for one more version.
pub fn env_os(name: &str) -> Option<std::ffi::OsString> {
    std::env::var_os(format!("TANSU_{name}")).or_else(|| std::env::var_os(format!("SIFT_{name}")))
}

pub fn env_var(name: &str) -> Option<String> {
    env_os(name).and_then(|v| v.into_string().ok())
}
