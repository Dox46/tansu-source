# Notch mode for Tansu: research (2026-12-11)

> **Status:** kept as research only. Tansu's own notch was removed; on Windows, Tansu now ships
> [Atoll](https://github.com/Fuwni/dynamic-island-windows) (MIT) as **Tansu Island** (`island/`,
> `electron/island.cjs`, Settings > Island).

Goal: an optional notch at the top centre of the screen, turned on in Settings.
At rest it is a small pill. On hover it opens into a panel with Tansu tools.
This note lists capabilities only. We build our own design, not a copy of anyone's.

## 1. Vayli, the app the owner likes

Sources: https://vayli.in/ and https://apps.microsoft.com/detail/9pj5b1hxnskv
- Made by Modi Studio (India). Runs on Windows 10 1809+ and 11, x64. Built on .NET. Download is about 11.5 MB.
- **At rest:** a slim black line at the top centre that stays clear of windows.
- **Opening:** hover, click or a keyboard shortcut opens it. It folds back when the cursor leaves.
- **Live activities:** short pop-ups that tuck away again:
  - music: art, time left, play/pause/skip, then shrinks to a slim line after a few seconds;
  - a timer countdown;
  - a volume bar when volume keys are pressed;
  - an optional tick on copy;
  - a custom message.
- **Edge light:** an optional glow around the notch. In music mode it takes its colour from the album art.
- **18 tools:** Home, System, Clipboard (drag items into apps), Notes, Timers, File Shelf, Drop (phone to PC by QR code on the local network), Calendar, Clock, Weather, File Converter, Links, Units, Message, Screen Time, Analytics/Revenue (Stripe, Gumroad, Plausible), AI Coding. It also has an on-screen pet.
- **Full-screen apps and games:** the site says it "steps aside". Multi-monitor support and animation details are not documented.
- **Settings:** turn modules on or off and reorder them by drag, 4 themes (the resting notch is always black), licence, and a privacy page that shows what each tool stores and clears it in one click.
- **Memory (vendor figures):** about 16 MB closed, 90-120 MB open, with peaks near 200 MB. These are the numbers to beat.
- **Price:** 3-day full trial, then a one-time ₹199 + GST (taxes vary by country). One PC per key, 1.x updates included, 3-day refund window.
  - Licence checks run online. Licensed tools keep working offline for up to 14 days.
  - The trial sends hashed machine identifiers to the vendor.
  - A video posted in December 2026 announces a free tier, so pricing may change.

## 2. Comparable apps

| App | OS | Notable features | Licence / price | URL |
|---|---|---|---|---|
| DynamicWin | Win | media with favourites, Google Calendar, file tray (open/share/hold), Bluetooth battery, scroll to switch views | CC BY-SA 4.0; repo hosts releases only, no source | github.com/FlorianButz/DynamicWin |
| Yata Notch | Win | island, synced lyrics, meeting reminders | MIT (per AlternativeTo, unverified) | alternativeto.net/software/yata-notch |
| Windows Notch Overlay | Win | Electron, hover control centre | open repo, licence not checked | github.com/Taxperia/windows-notch-overlay |
| Notchify | Win | island or notch mode, monitor picker, start at login | paid after trial (MS Store) | windowscentral.com article |
| Boring Notch | macOS 14+ | music with visualiser, file shelf + AirDrop, calendar, HUD replacement; battery and mirror on roadmap | **GPL-3.0** | github.com/TheBoredTeam/boring.notch |
| NotchNook | macOS | music (+ lyrics in Pro), next meeting with join buttons, drop tray + AirDrop, camera mirror, notes, to-dos, timers, Pomodoro, Shortcuts | proprietary; $15 lifetime or $3/mo, 48 h trial | lo.cafe/notchnook |
| Alcove | macOS | animated alerts, media, native notifications | proprietary, paid with trial | (no official page checked) |
| DynaNotch / DynamicNotch, MediaMate | macOS | media/HUD | proprietary freemium (AlternativeTo) | not verified |
| NexNotch | GNOME 49 | hover island combining several tools | GPL-3.0+ | github.com/NexVar/NexNotch |
| Linux Dynamic Island (fork) | GNOME | media, volume and brightness, battery, Bluetooth, auto-hides in fullscreen | open | github.com/Pheem49/linux_dynamic_island |
| ActivSpot, MewLine | Hyprland | island tied to compositor keybinds | open | github.com/Devvvmn/ActivSpot |
| dynamic-island (Tauri) | Win+Linux | MPRIS/playerctl media | open | github.com/thanvish21/dynamic-island |

Common features across these apps:
- media controls with now-playing info;
- a file shelf/tray for drag-in and drag-out;
- calendar and next meeting;
- timers;
- volume, brightness and battery HUD;
- clipboard;
- phone-to-PC sharing;
- camera mirror.

Boring Notch is GPL-3.0, so its code could legally be reused once Tansu is GPL-3.0. Even so, we only learn from its approach.

## 3. Technical feasibility in Electron

**Window**
- A second `BrowserWindow`: `frame:false`, `transparent:true`, `resizable:false`, `skipTaskbar:true`, `focusable:false` while collapsed, and `hasShadow:false`.
- Size it to the expanded panel (for example 640x360) and draw the pill with CSS. Resizing the native window on every hover causes flicker.
- Position: `screen.getDisplayNearestPoint(cursor)` or the display picked in Settings, at x = centre minus half the width, y = `display.bounds.y`.
- **Click-through:** call `setIgnoreMouseEvents(true, {forward:true})` while collapsed. The renderer gets `mousemove`. When the pointer enters the pill rectangle, switch to `setIgnoreMouseEvents(false)`. On `mouseleave`, add a short delay (about 300 ms) and then set it back to ignore.
  - `forward` works only on Windows and macOS (Electron docs).
  - Add a hover-intent delay (about 150 ms) so passing the cursor to the top edge doesn't open the panel.
- **Keyboard:** reuse the existing global shortcut system for "open notch". Make the window focusable only while it is open.
- **Multi-monitor:** listen to `display-added`, `display-removed` and `display-metrics-changed`. Offer three choices: primary, cursor's display, or all displays (one window each, costs more).
- **Animation:** CSS transforms and opacity only (GPU-composited), with spring-like easing. Respect `prefers-reduced-motion`.

**Windows**
- Use `setAlwaysOnTop(true, 'screen-saver')`. The top centre is free because the taskbar is usually at the bottom. Handle a top taskbar through `workArea` versus `bounds`.
- **Full-screen and games:** `SHQueryUserNotificationState` returns `QUNS_BUSY`, `QUNS_RUNNING_D3D_FULL_SCREEN` or `QUNS_PRESENTATION_MODE`. It can be polled from Rust every 2 s, or you can compare the foreground window rect with the monitor rect.
  - When full-screen, hide the notch completely (default setting).
  - Exclusive-fullscreen D3D games can't be overlaid safely. Anti-cheat tools also dislike topmost overlays.
- **Now playing:** the WinRT `GlobalSystemMediaTransportControlsSessionManager` (Windows.Media.Control) is a public API.
  - From Rust, use the `windows` crate with the `Media_Control` feature. It gives title, artist, thumbnail stream, timeline and playback status, plus play/pause/next/prev.
  - It works for any app that publishes SMTC: Spotify, browsers, Media Player.
  - No permission needed.

**macOS**
- Real notch: Electron does not expose `NSScreen.safeAreaInsets` / `auxiliaryTopLeftArea`. Either read them through a tiny native addon or Swift helper, or estimate the menu-bar height from `bounds.height - workArea.height`.
- To sit over the menu bar: frameless window, `setAlwaysOnTop(true,'screen-saver')`, `setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true})`, and possibly `type:'panel'`.
  - Placing a window inside the menu bar strip needs testing. macOS may constrain the position, and `enableLargerThanScreen` or a native `setFrame` may be needed.
  - On Macs without a notch, draw a fake pill.
- **Now playing:** there is no public read API. WWDC26 "Now Playing framework" only lets an app publish its own playback.
  - Since macOS 15.4, `mediaremoted` rejects clients without the entitlement to the private MediaRemote framework.
  - The workaround is ungive/mediaremote-adapter, which runs a Perl script through the entitled `/usr/bin/perl`. The Rust crate `media-remote` wraps it.
  - **Risk:** it is a private API, the authors say macOS updates may break it, and it would block a Mac App Store release. The fallback is AppleScript/JXA for Music and Spotify only, which triggers an Automation permission prompt.
  - Ship media on macOS as "best effort" behind a flag.

**Linux**
- **X11:** works like Windows, using `_NET_WM_STATE_ABOVE` through `setAlwaysOnTop`. `forward` click-through is not supported, so use a small hover strip window that grows on enter. Full-screen check: `_NET_WM_STATE_FULLSCREEN` on the active window.
- **Wayland:** `setPosition` and `setAlwaysOnTop` levels are not supported (Electron docs). A window cannot place itself at the top centre or stay above others.
  - The proper way is `wlr-layer-shell` (wlroots/KDE, not GNOME), which Electron doesn't support. That would need a separate GTK4 + gtk4-layer-shell helper.
  - On GNOME the only real path is a Shell extension.
- **v1 on Linux:** support X11 and XWayland (`--ozone-platform=x11`). Hide the option on native Wayland and explain why.
- **Now playing:** MPRIS over D-Bus (`org.mpris.MediaPlayer2.*`) from Rust with `zbus` or the `mpris` crate. It is public, standard and needs no permission.

**Battery and CPU**
- Don't poll the renderer. While collapsed, the window should run no timers and no animations: use `backgroundThrottling` and CSS `animation-play-state` paused.
- Use events, not polling, for media. SMTC and MPRIS both emit change signals, and the macOS adapter streams.
- Render the panel lazily: mount module views only when the notch opens, and unmount them after about 30 s closed.
- The full-screen check runs in Rust every 2 s with a tiny cost, or on a foreground-change hook (`SetWinEventHook EVENT_SYSTEM_FOREGROUND`).
- One extra renderer process costs about 40-80 MB. Possible savings:
  - share the process with the launcher window through the same `webPreferences` partition (Electron may still split it);
  - destroy the window when the setting is off.
- Target: < 0.5% CPU idle and under Vayli's open-state memory.

## 4. Recommended Tansu notch v1

**Must**
| Item | What | Effort |
|---|---|---|
| Notch shell | setting (off by default), window, click-through + hover intent, shortcut, display choice, hide in full-screen, reduced motion | 4-5 d |
| Quick search entry | search field in the expanded notch that opens the existing quick bar results inline (or hands off to the quick bar) | 1-2 d |
| Indexing status | small dot/ring when collapsed while indexing. Expanded view shows progress, paused state and last error. Data already exists in the Rust core | 1 d |
| File shelf | drop files on the pill to hold them. Drag out with `webContents.startDrag`. Kept as path references, not copies. Session or persisted, user's choice | 2-3 d |

**Should**
| Item | What | Effort |
|---|---|---|
| Recent clipboard | last N items from Tansu's existing clipboard history, with click to copy and drag-out. Follows the current clipboard privacy rules (password managers excluded, etc.) | 1-2 d |
| Media controls (Win + Linux) | SMTC and MPRIS helpers in Rust, track/art/progress, play/pause/next, brief "now playing" activity | 3-4 d |
| Timers | named countdowns and a stopwatch, collapsed countdown activity, end notification. Timers live in the main process so they survive window recreation | 1-2 d |

**Could**
- macOS media through mediaremote-adapter, behind a flag (2-3 d plus upkeep).
- Live "activity" when a saved search gets new matches, from the live file tracking already shipped (1-2 d).
- Calendar next event from a local ICS URL (2 d).
- Per-module enable and reorder (1 d).
- Linux Wayland layer-shell helper (5+ d).

**Risks**
- **Private API:** macOS MediaRemote can break on any macOS update and rules out the Mac App Store. Keep it optional.
- **Permissions:** the macOS AppleScript fallback triggers an Automation prompt. Clipboard and shelf data stay local and are covered by the existing privacy page/backup.
- **Full-screen games:** overlays can stutter frames or alarm anti-cheat. Default to hiding on `QUNS_RUNNING_D3D_FULL_SCREEN`/`QUNS_BUSY`, with no opt-out for exclusive full-screen.
- **Wayland:** not feasible with plain Electron, so say so in Settings.
- **Hover false positives:** the top edge is busy (tabs, title bars). Mitigate with hover intent, a small hit area, and an option for "click to open" instead of hover.
- **DPI and multi-monitor:** mixed scaling changes the pill size. Recompute on `display-metrics-changed`.
- **Accessibility:** add keyboard navigation inside the panel, readable contrast in light and dark themes, and reduced motion.
