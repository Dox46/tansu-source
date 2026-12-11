//! Extraction runs in child processes. If a parser crashes, loops or eats
//! memory on one bad file, only that child dies: the file is marked failed,
//! a fresh child starts, and indexing goes on. This is the main reliability
//! difference from indexers that parse inside their own process.

use crate::extract::{self, NameOnly, Segment};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const WORKER_FLAG: &str = "--tansu-extract-worker";

/// Time kept back from the worker's limit for the reader to stop and reply:
/// a slow reader (OCR) stops this long before the worker would be killed,
/// so what it has read so far is not lost.
const MARGIN: Duration = Duration::from_secs(15);

/// Memory one worker may use. A reader that needs more is stopped by the
/// system and the file is marked failed, instead of the computer swapping.
/// Applied on Windows (job object) and Linux (address space); macOS has no
/// per-process limit that it enforces.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
const MEMORY_LIMIT: u64 = 3 << 30;

#[derive(Serialize, Deserialize)]
struct Request {
    path: PathBuf,
    #[serde(default)]
    budget_ms: u64,
}

#[derive(Serialize, Deserialize)]
enum Reply {
    Ok(Vec<Segment>),
    Err(String),
    NameOnly(String),
}

#[derive(Debug)]
pub enum Outcome {
    Text(Vec<Segment>),
    NameOnly(String),
}

/// Entry point of the child. Call this first thing in `main` when
/// `std::env::args()` contains [`WORKER_FLAG`]; it never returns.
pub fn worker_main() -> ! {
    std::panic::set_hook(Box::new(|_| {}));
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let reply = match serde_json::from_str::<Request>(&line) {
            Ok(req) => {
                let budget = if req.budget_ms == 0 { extract::DEFAULT_BUDGET } else { Duration::from_millis(req.budget_ms) };
                let deadline = Instant::now() + budget;
                match std::panic::catch_unwind(|| extract::extract_until(&req.path, deadline)) {
                    Ok(Ok(segs)) => Reply::Ok(segs),
                    Ok(Err(e)) => match e.downcast_ref::<NameOnly>() {
                        Some(n) => Reply::NameOnly(n.0.clone()),
                        None => Reply::Err(format!("{e:#}")),
                    },
                    Err(_) => Reply::Err("parser crashed".into()),
                }
            }
            Err(e) => Reply::Err(format!("bad request: {e}")),
        };
        let mut s = serde_json::to_string(&reply).unwrap_or_else(|_| "{\"Err\":\"encode\"}".into());
        s.push('\n');
        if stdout.write_all(s.as_bytes()).and_then(|_| stdout.flush()).is_err() {
            break;
        }
    }
    std::process::exit(0)
}

pub struct Worker {
    exe: PathBuf,
    proc: Option<(Child, ChildStdin, crossbeam_channel::Receiver<String>)>,
    #[cfg(windows)]
    job: Option<job::Job>,
}

impl Worker {
    pub fn new(exe: PathBuf) -> Self {
        Self {
            exe,
            proc: None,
            #[cfg(windows)]
            job: job::Job::new(MEMORY_LIMIT),
        }
    }

    fn spawn(&mut self) -> std::io::Result<()> {
        let mut cmd = Command::new(&self.exe);
        cmd.arg(WORKER_FLAG).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
            cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // SAFETY: runs in the child between fork and exec; it only makes
            // system calls, which is allowed there.
            unsafe {
                cmd.pre_exec(|| {
                    let _ = libc::nice(10);
                    #[cfg(target_os = "linux")]
                    {
                        // Address space, the only memory limit Linux enforces
                        // per process. macOS does not apply it.
                        let mut cur = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
                        if libc::getrlimit(libc::RLIMIT_AS, &mut cur) == 0 {
                            let lim = (MEMORY_LIMIT as libc::rlim_t).min(cur.rlim_max);
                            let new = libc::rlimit { rlim_cur: lim, rlim_max: cur.rlim_max };
                            let _ = libc::setrlimit(libc::RLIMIT_AS, &new);
                        }
                    }
                    Ok(())
                });
            }
        }
        let mut child = cmd.spawn()?;
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.assign(&child);
        }
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = crossbeam_channel::bounded(1);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        self.proc = Some((child, stdin, rx));
        Ok(())
    }

    pub fn stop(&mut self) {
        self.kill();
    }

    fn kill(&mut self) {
        if let Some((mut child, _, _)) = self.proc.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    /// Extracts one file, giving up after `timeout`, or as soon as `cancel`
    /// is set: the child is then killed and Err(None) returned, so the file
    /// is neither failed nor done and is read again next time.
    pub fn extract(&mut self, path: &Path, timeout: Duration, cancel: &AtomicBool) -> Result<Outcome, Option<String>> {
        if self.proc.is_none() {
            self.spawn().map_err(|e| Some(format!("cannot start worker: {e}")))?;
        }
        let (_, stdin, _) = self.proc.as_mut().unwrap();
        let budget_ms = timeout.saturating_sub(MARGIN).max(timeout / 2).as_millis() as u64;
        let mut req = serde_json::to_string(&Request { path: path.to_owned(), budget_ms }).map_err(|e| Some(e.to_string()))?;
        req.push('\n');
        if stdin.write_all(req.as_bytes()).and_then(|_| stdin.flush()).is_err() {
            self.kill();
            return Err(Some("worker died".into()));
        }
        let deadline = Instant::now() + timeout;
        loop {
            if cancel.load(Ordering::Relaxed) {
                self.kill();
                return Err(None);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            let rx = &self.proc.as_ref().unwrap().2;
            match rx.recv_timeout(left.min(Duration::from_millis(200))) {
                Ok(line) => {
                    return match serde_json::from_str::<Reply>(&line) {
                        Ok(Reply::Ok(s)) => Ok(Outcome::Text(s)),
                        Ok(Reply::NameOnly(why)) => Ok(Outcome::NameOnly(why)),
                        Ok(Reply::Err(e)) => Err(Some(e)),
                        Err(e) => Err(Some(format!("bad reply: {e}"))),
                    }
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) if left.is_zero() => {
                    self.kill();
                    return Err(Some(format!("timed out after {}s", timeout.as_secs())));
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                Err(_) => {
                    self.kill();
                    return Err(Some("parser crashed".into()));
                }
            }
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
    };

    pub struct Job(HANDLE);

    // SAFETY: a job handle may be used from any thread.
    unsafe impl Send for Job {}

    impl Job {
        pub fn new(memory: u64) -> Option<Self> {
            // SAFETY: plain Win32 calls on a handle owned here.
            unsafe {
                let h = CreateJobObjectW(None, windows::core::PCWSTR::null()).ok()?;
                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                info.ProcessMemoryLimit = memory as usize;
                let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
                if SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const _, size).is_err() {
                    let _ = CloseHandle(h);
                    return None;
                }
                Some(Self(h))
            }
        }

        pub fn assign(&self, child: &std::process::Child) {
            // SAFETY: the child's handle is valid while `child` lives.
            let _ = unsafe { AssignProcessToJobObject(self.0, HANDLE(child.as_raw_handle())) };
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle was created by this Job and is closed once.
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}
