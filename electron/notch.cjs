// The optional notch: a slim pill at the top centre of a screen that opens
// into a small panel of tools. Off by default (Settings > Notch). One
// transparent window; while closed it lets every click through, and nothing
// runs but system event listeners.

const { app, BrowserWindow, ipcMain, screen, shell, nativeImage, Notification, desktopCapturer } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const core = require("./notch-core.cjs");

const MAC = process.platform === "darwin";
const LINUX = process.platform === "linux";
const WIN = process.platform === "win32";

let ctx = null;
let win = null;
let prefs = null;
let placedOn = null;
let expanded = false;
let fsHidden = false;
let busy = false;
let media = null;
let timers = [];
const timerEnds = new Map();
let labels = { done: "Time is up", body: "Your timer has ended." };
let linuxMedia = null;
let linuxActive = null;
let macFollow = null;
let shotMode = false;

const NOTCH = ["notch"];

function supportedHere() {
  return core.supported(process.platform, ctx.platform.linuxSession(), app.commandLine.getSwitchValue("ozone-platform"));
}
function load() {
  prefs = core.normalize(ctx.readPrefs().notch, process.platform);
  if (!supportedHere()) prefs.enabled = false;
  return prefs;
}
const moduleOn = (id) => prefs.modules.some((m) => m.id === id && m.on);
const shelf = () => (Array.isArray(ctx.readPrefs().notchShelf) ? ctx.readPrefs().notchShelf.filter((p) => typeof p === "string") : []);
const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };

// ---- Window ------------------------------------------------------------------

function targetDisplay() {
  return prefs.display === "cursor" ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) : screen.getPrimaryDisplay();
}

function place(force = false) {
  if (!win || win.isDestroyed()) return;
  const d = targetDisplay();
  const key = JSON.stringify([d.id, d.bounds, d.workArea, d.scaleFactor, LINUX && !expanded]);
  if (!force && key === placedOn) return;
  const moved = placedOn && JSON.parse(placedOn)[0] !== d.id;
  placedOn = key;
  const size = LINUX && !expanded ? core.STRIP : { width: core.WIDTH, height: core.HEIGHT };
  const b = core.placement(d, size);
  win.setBounds(b);
  // Windows sizes a window by the scale of the screen it left; a second
  // call, once it is on the new screen, gives the right size.
  if (moved && WIN) win.setBounds(b);
}

function setInteractive(on) {
  if (!win || win.isDestroyed()) return;
  if (LINUX) return;
  if (on) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
}

function setExpanded(on) {
  expanded = !!on;
  if (!win || win.isDestroyed()) return;
  if (LINUX) place(true);
  if (!on) {
    setInteractive(false);
    if (win.isFocused()) win.blur();
  }
}

function create() {
  if (win && !win.isDestroyed()) return win;
  const opts = {
    width: core.WIDTH,
    height: core.HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    backgroundColor: "#00000000",
    webPreferences: { ...ctx.preferences(), backgroundThrottling: true },
  };
  if (MAC) opts.type = "panel";
  win = new BrowserWindow(opts);
  win.setAlwaysOnTop(true, "screen-saver");
  if (MAC) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: !prefs.hideFullscreen });
  ctx.guardNavigation(win);
  win.on("closed", () => { win = null; placedOn = null; expanded = false; });
  win.webContents.once("did-finish-load", () => {
    placedOn = null;
    place(true);
    setInteractive(false);
    if (!fsHidden) win.showInactive();
    // Development aid: the notch renderer's process id, to measure its cost.
    if (process.env.TANSU_NOTCH_PID) fs.writeFileSync(process.env.TANSU_NOTCH_PID, String(win.webContents.getOSProcessId()));
  });
  ctx.loadPage(win, "notch");
  return win;
}

function destroy() {
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
  placedOn = null;
}

// ---- System watches ------------------------------------------------------------

function onFullscreen(on) {
  fsHidden = on && prefs.enabled && prefs.hideFullscreen;
  if (!win || win.isDestroyed()) return;
  if (fsHidden) win.hide();
  else if (!win.isVisible()) win.showInactive();
}

function linuxActiveWatch(on) {
  if (!on) { linuxActive?.kill(); linuxActive = null; return; }
  if (linuxActive) return;
  try { linuxActive = spawn("xprop", ["-root", "-spy", "_NET_ACTIVE_WINDOW"], { stdio: ["ignore", "pipe", "ignore"] }); } catch { return; }
  linuxActive.on("error", () => { linuxActive = null; });
  linuxActive.on("exit", () => { linuxActive = null; });
  let buf = "";
  linuxActive.stdout.on("data", (d) => {
    buf += d;
    const lines = buf.split("\n");
    buf = lines.pop();
    const id = lines.map((l) => /window id # (0x[0-9a-f]+)/i.exec(l)?.[1]).filter(Boolean).pop();
    if (!id) return;
    if (prefs.display === "cursor") place();
    if (!prefs.hideFullscreen) return onFullscreen(false);
    execFile("xprop", ["-id", id, "_NET_WM_STATE"], { timeout: 2000 }, (err, out) => onFullscreen(!err && /_NET_WM_STATE_FULLSCREEN/.test(out)));
  });
}

async function linuxArt(url) {
  if (!url.startsWith("file://")) return null;
  try {
    const file = require("node:url").fileURLToPath(url);
    if (fs.statSync(file).size > 2 * 1024 * 1024) return null;
    return nativeImage.createFromPath(file).resize({ width: 128 }).toDataURL();
  } catch { return null; }
}

function linuxMediaWatch(on) {
  if (!on) { linuxMedia?.kill(); linuxMedia = null; return; }
  if (linuxMedia) return;
  try {
    linuxMedia = spawn("playerctl", ["--follow", "metadata", "--format", core.PLAYERCTL_FORMAT], { stdio: ["ignore", "pipe", "ignore"] });
  } catch { return setMedia({ unavailable: true }); }
  linuxMedia.on("error", () => { linuxMedia = null; setMedia({ unavailable: true }); });
  linuxMedia.on("exit", () => { linuxMedia = null; });
  let buf = "";
  linuxMedia.stdout.on("data", async (d) => {
    buf += d;
    const lines = buf.split("\n");
    buf = lines.pop();
    if (!lines.length) return;
    const m = core.parsePlayerctl(lines[lines.length - 1]);
    if (m) m.art = await linuxArt(m.artUrl);
    setMedia(m);
  });
}

function setMedia(m) {
  media = m ?? null;
  send("notch-media", media);
}

function macFollowWatch(on) {
  clearInterval(macFollow);
  macFollow = null;
  // macOS sends no event when the pointer moves to another screen: a light
  // look at its position, only while the notch follows the pointer.
  if (on) macFollow = setInterval(() => place(), 1500);
}

function applyWatches() {
  const on = prefs.enabled;
  const wantFs = on && (prefs.hideFullscreen || prefs.display === "cursor");
  if (WIN) ctx.engine.call("fullscreen_watch", { on: wantFs }).catch(() => {});
  if (LINUX) linuxActiveWatch(wantFs);
  if (MAC) {
    macFollowWatch(on && prefs.display === "cursor");
    if (win && !win.isDestroyed()) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: !prefs.hideFullscreen });
  }
  const wantMedia = on && moduleOn("media");
  if (WIN) ctx.engine.call("media_watch", { on: wantMedia }).catch(() => {});
  if (LINUX) linuxMediaWatch(wantMedia);
  if (!wantMedia) media = null;
  if (!prefs.hideFullscreen || !on) fsHidden = false;
}

function apply() {
  load();
  if (prefs.enabled) {
    create();
    place(true);
    if (!fsHidden && win && !win.webContents.isLoading()) win.showInactive();
  } else destroy();
  applyWatches();
  send("notch-prefs", publicPrefs());
}

function publicPrefs() {
  return { ...prefs, supported: supportedHere(), platform: process.platform, mediaAvailable: !MAC };
}

// ---- Timers ------------------------------------------------------------------

function sendTimers() { send("notch-timers", timers); }
function endTimer(id) {
  const t = timers.find((x) => x.id === id);
  timers = timers.filter((x) => x.id !== id);
  timerEnds.delete(id);
  sendTimers();
  if (!t) return;
  send("notch-timer-done", t);
  if (Notification.isSupported() && !shotMode) {
    new Notification({ title: labels.done, body: labels.body.replace("{n}", String(t.minutes)), silent: false }).show();
  }
}
function startTimer(minutes) {
  const t = core.makeTimer(minutes);
  if (!t) return null;
  timers = [...timers, t].sort((a, b) => a.ends - b.ends).slice(0, 8);
  timerEnds.set(t.id, setTimeout(() => endTimer(t.id), t.total));
  sendTimers();
  return t;
}
function cancelTimer(id) {
  clearTimeout(timerEnds.get(id));
  timerEnds.delete(id);
  timers = timers.filter((x) => x.id !== id);
  sendTimers();
}

// ---- Shelf -------------------------------------------------------------------

async function shelfView() {
  const out = [];
  for (const p of shelf()) {
    let icon = "";
    const exists = fs.existsSync(p);
    if (exists) { try { icon = (await app.getFileIcon(p, { size: "normal" })).toDataURL(); } catch { /* no icon */ } }
    out.push({ path: p, name: path.basename(p) || p, exists, icon });
  }
  return out;
}
function setShelf(list) {
  ctx.writePrefs({ notchShelf: list });
  send("notch-shelf");
}

// ---- Events from the app -----------------------------------------------------

function onEngineEvent(msg) {
  if (!prefs?.enabled) return;
  if (msg.event === "fullscreen") onFullscreen(!!msg.on);
  else if (msg.event === "foreground" && prefs.display === "cursor") place();
  else if (msg.event === "media" && WIN) setMedia(msg.media);
}

function onEngineReady() {
  if (prefs?.enabled) applyWatches();
}

function onState(s) {
  const p = s?.progress;
  const now = !!s && !s.paused && (!!s.repairing || (p && p.phase !== "idle"));
  if (now === busy) return;
  busy = now;
  send("notch-busy", busy);
}

// ---- Registration ------------------------------------------------------------

function register(c) {
  ctx = c;
  const { handle } = c;
  handle("notch-prefs", ["main"], () => publicPrefs());
  handle("set-notch-prefs", ["main"], (_e, patch) => {
    const cur = load();
    const next = core.normalize({ ...cur, ...(patch && typeof patch === "object" ? patch : {}) }, process.platform);
    if (!supportedHere()) next.enabled = false;
    ctx.writePrefs({ notch: next });
    apply();
    return publicPrefs();
  });
  handle("notch-init", NOTCH, () => ({ prefs: publicPrefs(), timers, media, busy, now: Date.now() }));
  handle("notch-labels", NOTCH, (_e, l) => {
    labels = { done: String(l?.done || labels.done), body: String(l?.body || labels.body) };
  });
  handle("notch-interactive", NOTCH, (_e, on) => setInteractive(!!on));
  handle("notch-expanded", NOTCH, (_e, on) => setExpanded(!!on));
  handle("notch-handoff", NOTCH, (_e, query) => c.handoff(String(query ?? "")));
  handle("notch-open-main", NOTCH, () => c.summon());
  handle("notch-open-file", NOTCH, async (_e, p) => {
    p = String(p);
    if (!c.isServable(p) && !shelf().includes(p)) throw new Error("not allowed");
    const err = await shell.openPath(p);
    if (err) throw new Error(err);
  });
  handle("notch-shelf-list", NOTCH, () => shelfView());
  handle("notch-shelf-add", NOTCH, (_e, paths) => {
    const list = [].concat(paths || []).map(String).filter((p) => fs.existsSync(p));
    setShelf(core.addToShelf(shelf(), list, path.isAbsolute));
  });
  handle("notch-shelf-remove", NOTCH, (_e, p) => setShelf(shelf().filter((x) => x !== String(p))));
  handle("notch-shelf-clear", NOTCH, () => setShelf([]));
  handle("notch-timer-start", NOTCH, (_e, minutes) => startTimer(minutes));
  handle("notch-timer-cancel", NOTCH, (_e, id) => cancelTimer(String(id)));
  handle("notch-media-cmd", NOTCH, (_e, cmd) => {
    cmd = String(cmd);
    if (!["toggle", "next", "prev"].includes(cmd)) return;
    if (WIN) return ctx.engine.call("media_cmd", { cmd });
    if (LINUX) execFile("playerctl", [{ toggle: "play-pause", next: "next", prev: "previous" }[cmd]], () => {});
  });
  // Dragging a shelf item out gives the real file to the other app. Only
  // paths the person put on the shelf.
  let dragIcon = null;
  ipcMain.on("notch-drag", (e, p) => {
    if (c.senderOf(e) !== "notch" || !shelf().includes(p) || !fs.existsSync(p)) return;
    dragIcon ??= nativeImage.createFromPath(path.join(__dirname, "..", "build", "icon.png")).resize({ width: 32, height: 32 });
    e.sender.startDrag({ file: p, icon: dragIcon });
  });

  app.whenReady().then(() => {
    for (const ev of ["display-added", "display-removed", "display-metrics-changed"]) screen.on(ev, () => place(true));
    if (process.env.TANSU_SHOT_NOTCH) return void shoot(process.env.TANSU_SHOT_NOTCH);
    if (!process.env.TANSU_SHOT) apply();
  });
  app.on("will-quit", () => {
    linuxMediaWatch(false);
    linuxActiveWatch(false);
    macFollowWatch(false);
    for (const t of timerEnds.values()) clearTimeout(t);
  });
}

const getWindow = () => win;
const senderIs = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;

// ---- Smoke test and screenshots ------------------------------------------------

/** Opens the notch page (without saving the setting) and reports its bridge. */
async function smokeCheck() {
  load();
  const was = win && !win.isDestroyed();
  create();
  const w = win;
  const end = Date.now() + 30000;
  while (w.webContents.isLoading() || w.webContents.getURL() === "") {
    if (Date.now() > end) throw new Error("notch page did not load");
    await new Promise((r) => setTimeout(r, 200));
  }
  await new Promise((r) => setTimeout(r, 800));
  const r = await w.webContents.executeJavaScript(`({ bridge: typeof window.tansuNotch, pill: !!document.getElementById("pill") })`);
  if (r.bridge !== "object" || !r.pill) throw new Error(`notch page incomplete: ${JSON.stringify(r)}`);
  if (!was) destroy();
  return r;
}

// Development aid: TANSU_SHOT_NOTCH=<folder> opens the notch, steps through
// its states and saves a picture of the screen region of each, then quits.
async function shoot(dir) {
  shotMode = true;
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  prefs = core.normalize({ ...ctx.readPrefs().notch, enabled: true }, process.platform);
  const player = await fakePlayer();
  create();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  applyWatches();
  ctx.writePrefs({ notchShelf: [path.join(__dirname, "..", "README.md"), path.join(__dirname, "..", "package.json"), path.join(__dirname, "..", "docs", "notch.md")] });
  startTimer(25);
  // Some copies for the clipboard module (when its history is on); the
  // clipboard is given back afterwards.
  const { clipboard } = require("electron");
  const before = await clipboard.readText();
  for (const text of ["Meeting moved to Thursday 10:30", "https://dox46.github.io/tansu/", "Invoice 2026-118: 1,240.00 EUR"]) {
    await clipboard.writeText(text);
    await wait(900);
  }
  await clipboard.writeText(before);
  await wait(1500);
  const js = (code) => win.webContents.executeJavaScript(code);
  const d = targetDisplay();
  const snap = async (name, h = core.HEIGHT) => {
    await wait(700);
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) } });
    const src = sources.find((s) => s.display_id === String(d.id)) ?? sources[0];
    const b = win.getBounds();
    const pad = 80;
    const sf = d.scaleFactor;
    const img = src.thumbnail.crop({
      x: Math.max(0, Math.round((b.x - d.bounds.x - pad) * sf)), y: Math.round((b.y - d.bounds.y) * sf),
      width: Math.round((b.width + pad * 2) * sf), height: Math.round(h * sf),
    });
    fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG());
  };
  await js(`window.__notchShot("theme", "dark"); window.__notchShot("collapse")`);
  cancelTimer(timers[0]?.id);
  await snap("collapsed", 60);
  for (const m of prefs.modules.filter((x) => x.on)) {
    await js(`window.__notchShot("open", ${JSON.stringify(m.id)})`);
    if (m.id === "search") await js(`window.__notchShot("type", "notch")`);
    await wait(m.id === "search" || m.id === "media" ? 1500 : 400);
    await snap(`expanded-${m.id}`);
  }
  startTimer(25);
  await js(`window.__notchShot("collapse")`);
  await snap("timer-pill", 60);
  await js(`window.__notchShot("theme", "light"); window.__notchShot("open", "timers")`);
  await snap("light-expanded-timers");
  await js(`window.__notchShot("collapse")`);
  await snap("light-timer-pill", 60);
  await js(`window.__notchShot("theme", "dark")`);
  player?.destroy();
  if (process.env.TANSU_SHOT_SETTINGS !== "0") await ctx.shotSettings?.(path.join(dir, "settings.png"));
  setTimeout(() => app.quit(), 500);
}

// A silent player in a hidden window, so the media module has something to
// show in screenshots (Chromium publishes it as a system media session).
async function fakePlayer() {
  if (!WIN) return null;
  const w = new BrowserWindow({ show: false, webPreferences: { autoplayPolicy: "no-user-gesture-required", sandbox: true } });
  const art = nativeImage.createFromPath(path.join(__dirname, "..", "build", "icon.png")).resize({ width: 256 }).toDataURL();
  const html = `<audio id=a loop></audio><script>
    const rate = 8000, n = rate * 60, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
    a.src = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    navigator.mediaSession.metadata = new MediaMetadata({ title: "Morning Light", artist: "Tansu Sessions", artwork: [{ src: ${JSON.stringify(art)}, sizes: "256x256", type: "image/png" }] });
    navigator.mediaSession.setActionHandler("nexttrack", () => {}); navigator.mediaSession.setActionHandler("previoustrack", () => {});
    a.play();
  </script>`;
  await w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  return w;
}

module.exports = { register, onEngineEvent, onEngineReady, onState, getWindow, senderIs, smokeCheck };
