//! System hooks for the optional notch: what is playing (Windows media
//! sessions) and whether a full-screen app is in front. Both are driven by
//! system events; nothing here polls. Changes go out as engine events:
//!   {"event": "media", "media": {...} | null}
//!   {"event": "fullscreen", "on": true | false}
//!   {"event": "foreground"}  (another window came to the front)

use serde_json::Value;
use std::sync::{Mutex, OnceLock};

type Emit = Box<dyn Fn(Value) + Send + Sync>;
static EMIT: OnceLock<Emit> = OnceLock::new();

pub fn set_emitter(f: impl Fn(Value) + Send + Sync + 'static) {
    let _ = EMIT.set(Box::new(f));
}

fn emit(v: Value) {
    if let Some(f) = EMIT.get() {
        f(v);
    }
}

static LAST_MEDIA: Mutex<Option<String>> = Mutex::new(None);

/// Sends the media state only when it differs from the last one sent.
fn emit_media(m: Value) {
    let key = m.to_string();
    if let Ok(mut last) = LAST_MEDIA.lock() {
        if last.as_deref() == Some(key.as_str()) {
            return;
        }
        *last = Some(key);
    }
    emit(serde_json::json!({ "event": "media", "media": m }));
}

pub fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(windows)]
mod win {
    use super::{emit, emit_media};
    use anyhow::Result;
    use serde_json::{json, Value};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Storage::Streams::DataReader;

    struct Watch {
        mgr: Manager,
        changed: i64,
        session: Option<(Session, i64, i64)>,
    }
    static WATCH: Mutex<Option<Watch>> = Mutex::new(None);
    const ART_MAX: u64 = 2 * 1024 * 1024;

    fn read_art(s: &Session) -> Option<String> {
        let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
        let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > ART_MAX {
            return None;
        }
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).ok()?).ok()?;
        let n = reader.LoadAsync(size as u32).ok()?.join().ok()?;
        let mut buf = vec![0u8; n as usize];
        reader.ReadBytes(&mut buf).ok()?;
        let mime = if buf.starts_with(&[0x89, b'P']) { "image/png" } else { "image/jpeg" };
        Some(format!("data:{mime};base64,{}", super::base64(&buf)))
    }

    fn describe(s: &Session) -> Option<Value> {
        let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
        let title = props.Title().map(|h| h.to_string()).unwrap_or_default();
        if title.is_empty() {
            return None;
        }
        let info = s.GetPlaybackInfo().ok()?;
        let controls = info.Controls().ok()?;
        Some(json!({
            "title": title,
            "artist": props.Artist().map(|h| h.to_string()).unwrap_or_default(),
            "app": s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default(),
            "playing": info.PlaybackStatus().map(|p| p == Status::Playing).unwrap_or(false),
            "canNext": controls.IsNextEnabled().unwrap_or(false),
            "canPrev": controls.IsPreviousEnabled().unwrap_or(false),
            "art": read_art(s),
        }))
    }

    fn publish() {
        let session = WATCH.lock().ok().and_then(|w| w.as_ref().and_then(|w| w.session.as_ref().map(|s| s.0.clone())));
        emit_media(session.as_ref().and_then(describe).unwrap_or(Value::Null));
    }

    fn follow_current() {
        let Ok(mut g) = WATCH.lock() else { return };
        let Some(w) = g.as_mut() else { return };
        if let Some((s, a, b)) = w.session.take() {
            let _ = s.RemoveMediaPropertiesChanged(a);
            let _ = s.RemovePlaybackInfoChanged(b);
        }
        if let Ok(s) = w.mgr.GetCurrentSession() {
            let a = s.MediaPropertiesChanged(&TypedEventHandler::new(|_, _| {
                std::thread::spawn(publish);
                Ok(())
            }));
            let b = s.PlaybackInfoChanged(&TypedEventHandler::new(|_, _| {
                std::thread::spawn(publish);
                Ok(())
            }));
            if let (Ok(a), Ok(b)) = (a, b) {
                w.session = Some((s, a, b));
            }
        }
    }

    pub fn watch_media(on: bool) -> Result<()> {
        if !on {
            if let Some(w) = WATCH.lock().map_err(|_| anyhow::anyhow!("media"))?.take() {
                let _ = w.mgr.RemoveCurrentSessionChanged(w.changed);
                if let Some((s, a, b)) = w.session {
                    let _ = s.RemoveMediaPropertiesChanged(a);
                    let _ = s.RemovePlaybackInfoChanged(b);
                }
            }
            if let Ok(mut l) = super::LAST_MEDIA.lock() {
                *l = None;
            }
            return Ok(());
        }
        if WATCH.lock().map(|w| w.is_some()).unwrap_or(false) {
            std::thread::spawn(publish);
            return Ok(());
        }
        let mgr = Manager::RequestAsync()?.join()?;
        let changed = mgr.CurrentSessionChanged(&TypedEventHandler::new(|_, _| {
            std::thread::spawn(|| {
                follow_current();
                publish();
            });
            Ok(())
        }))?;
        *WATCH.lock().map_err(|_| anyhow::anyhow!("media"))? = Some(Watch { mgr, changed, session: None });
        follow_current();
        std::thread::spawn(publish);
        Ok(())
    }

    pub fn media_cmd(cmd: &str) -> Result<()> {
        let session = WATCH.lock().ok().and_then(|w| w.as_ref().and_then(|w| w.session.as_ref().map(|s| s.0.clone())));
        let Some(s) = session else { return Ok(()) };
        match cmd {
            "toggle" => s.TryTogglePlayPauseAsync()?.join()?,
            "next" => s.TrySkipNextAsync()?.join()?,
            "prev" => s.TrySkipPreviousAsync()?.join()?,
            _ => anyhow::bail!("unknown media command"),
        };
        Ok(())
    }

    // ---- Full screen ---------------------------------------------------------

    static FS_ON: AtomicBool = AtomicBool::new(false);
    static FS_STARTED: AtomicBool = AtomicBool::new(false);
    static FS_LAST: Mutex<Option<bool>> = Mutex::new(None);

    fn check_fullscreen() {
        if !FS_ON.load(Ordering::Relaxed) {
            return;
        }
        let now = crate::service::fullscreen_now();
        if let Ok(mut last) = FS_LAST.lock() {
            if *last == Some(now) {
                return;
            }
            *last = Some(now);
        }
        emit(json!({ "event": "fullscreen", "on": now }));
    }

    unsafe extern "system" fn on_event(
        _hook: windows::Win32::UI::Accessibility::HWINEVENTHOOK,
        event: u32,
        hwnd: windows::Win32::Foundation::HWND,
        id_object: i32,
        _child: i32,
        _thread: u32,
        _time: u32,
    ) {
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, EVENT_OBJECT_LOCATIONCHANGE, EVENT_SYSTEM_FOREGROUND, OBJID_WINDOW};
        // The app uses this to follow the pointer's screen without polling.
        if event == EVENT_SYSTEM_FOREGROUND && FS_ON.load(Ordering::Relaxed) {
            emit(json!({ "event": "foreground" }));
        }
        // Location changes come from every window; only the one in front can
        // enter or leave full screen (F11 in a browser, a game's video mode).
        if event == EVENT_OBJECT_LOCATIONCHANGE && (id_object != OBJID_WINDOW.0 || hwnd != unsafe { GetForegroundWindow() }) {
            return;
        }
        check_fullscreen();
    }

    pub fn watch_fullscreen(on: bool) {
        FS_ON.store(on, Ordering::Relaxed);
        if let Ok(mut l) = FS_LAST.lock() {
            *l = None;
        }
        if !on {
            return;
        }
        check_fullscreen();
        if FS_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = std::thread::Builder::new().name("notch-fullscreen".into()).spawn(|| {
            use windows::Win32::UI::Accessibility::SetWinEventHook;
            use windows::Win32::UI::WindowsAndMessaging::{
                DispatchMessageW, GetMessageW, EVENT_OBJECT_LOCATIONCHANGE, EVENT_SYSTEM_FOREGROUND, MSG, WINEVENT_OUTOFCONTEXT,
                WINEVENT_SKIPOWNPROCESS,
            };
            // SAFETY: out-of-context hooks run `on_event` on this thread, from
            // the message loop below, which never ends.
            unsafe {
                let flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
                SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(on_event), 0, 0, flags);
                SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, None, Some(on_event), 0, 0, flags);
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    DispatchMessageW(&msg);
                }
            }
        });
    }
}

#[cfg(windows)]
pub use win::{media_cmd, watch_fullscreen, watch_media};

#[cfg(not(windows))]
pub fn watch_media(_on: bool) -> anyhow::Result<()> {
    Ok(())
}
#[cfg(not(windows))]
pub fn media_cmd(_cmd: &str) -> anyhow::Result<()> {
    Ok(())
}
#[cfg(not(windows))]
pub fn watch_fullscreen(_on: bool) {}

#[cfg(test)]
mod tests {
    #[test]
    fn base64_matches_rfc4648() {
        for (raw, enc) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg=="), ("fooba", "Zm9vYmE="), ("foobar", "Zm9vYmFy")] {
            assert_eq!(super::base64(raw.as_bytes()), enc);
        }
    }
}
