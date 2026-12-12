//! Whether a full-screen app, game or presentation is in front (Windows).
//! Used to pause indexing; `tansu fullscreen` prints what
//! it sees.

use serde::Serialize;

/// What the full-screen check saw: `tansu fullscreen` prints it.
#[derive(Debug, Serialize)]
pub struct FullscreenProbe {
    pub on: bool,
    /// SHQueryUserNotificationState: 1 not present, 2 busy, 3 D3D full screen,
    /// 4 presentation mode, 5 accepts notifications, 6 quiet time, 7 app.
    pub quns: i32,
    pub window: Option<FgWindow>,
}

#[derive(Debug, Serialize)]
pub struct FgWindow {
    pub process: String,
    pub class: String,
    pub rect: [i32; 4],
    pub monitor: [i32; 4],
    pub covers_monitor: bool,
    /// Why it does not count, when it does not.
    pub skipped: Option<&'static str>,
}

#[cfg(windows)]
pub fn probe() -> FullscreenProbe {
    use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN};
    // SAFETY: takes no input and only writes the value it returns.
    let quns = unsafe { SHQueryUserNotificationState() }.map(|s| s.0).unwrap_or(0);
    let window = foreground_window();
    // QUNS_BUSY alone is not trusted: Windows also reports it for topmost
    // windows that do not fill the screen (overlays, tool windows).
    let fg_full = window.as_ref().is_some_and(|w| w.covers_monitor && w.skipped.is_none());
    let on = quns == QUNS_RUNNING_D3D_FULL_SCREEN.0 || quns == QUNS_PRESENTATION_MODE.0 || fg_full;
    FullscreenProbe { on, quns, window }
}

#[cfg(not(windows))]
pub fn probe() -> FullscreenProbe {
    FullscreenProbe { on: false, quns: 0, window: None }
}

#[cfg(windows)]
fn foreground_window() -> Option<FgWindow> {
    use windows::Win32::Foundation::{CloseHandle, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, IsZoomed, GWL_EXSTYLE, GWL_STYLE, WS_CAPTION, WS_EX_TOOLWINDOW,
    };
    // SAFETY: plain queries on a window handle (a stale one makes them fail,
    // which is handled); every buffer is owned and sized here.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }
        let mut buf = [0u16; 256];
        let n = GetClassNameW(hwnd, &mut buf).max(0) as usize;
        let class = String::from_utf16_lossy(&buf[..n]);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let mut process = String::new();
        if let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            let mut name = [0u16; 1024];
            let mut len = name.len() as u32;
            if QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, windows::core::PWSTR(name.as_mut_ptr()), &mut len).is_ok() {
                let full = String::from_utf16_lossy(&name[..len as usize]);
                process = full.rsplit(['\\', '/']).next().unwrap_or_default().to_string();
            }
            let _ = CloseHandle(h);
        }
        let mut r = RECT::default();
        let _ = GetWindowRect(hwnd, &mut r);
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let _ = GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut mi);
        let m = mi.rcMonitor;
        let covers_monitor = m.right > m.left && r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), 4);
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        let own = pid == std::process::id()
            || crate::env_var("APP_PID").and_then(|p| p.parse::<u32>().ok()) == Some(pid)
            || process.to_ascii_lowercase().starts_with("tansu");
        let skipped = if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            Some("hidden")
        } else if cloaked != 0 {
            Some("cloaked")
        } else if ex & WS_EX_TOOLWINDOW.0 != 0 {
            Some("tool window")
        } else if own {
            Some("Tansu")
        } else if hwnd == GetShellWindow() || hwnd == GetDesktopWindow() || class == "Progman" || class == "WorkerW" {
            Some("desktop")
        } else if IsZoomed(hwnd).as_bool() && style & WS_CAPTION.0 == WS_CAPTION.0 {
            // A maximized window with a title bar fills the screen when the
            // taskbar hides itself; that is not full screen.
            Some("maximized")
        } else {
            None
        };
        Some(FgWindow { process, class, rect: [r.left, r.top, r.right, r.bottom], monitor: [m.left, m.top, m.right, m.bottom], covers_monitor, skipped })
    }
}
