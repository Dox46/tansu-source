// Electron main process: owns the window and the search engine process.
const {
  app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, globalShortcut, protocol, nativeImage, clipboard, Tray, Menu,
  screen, session, powerMonitor,
} = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");
const { fileURLToPath } = require("node:url");

for (const [k, v] of Object.entries(process.env)) {
  if (!k.toUpperCase().startsWith("SIFT_")) continue;
  const name = "TANSU_" + k.slice(5);
  if (process.env[name] === undefined) process.env[name] = v;
}

const DEV_URL = process.env.TANSU_DEV_URL;
const MAC = process.platform === "darwin";
const LINUX = process.platform === "linux";
const platform = require("./platform.cjs");
const notch = require("./notch.cjs");
// CI smoke test of the packaged app (see electron/smoke.cjs); off otherwise.
const smoke = process.env.TANSU_SMOKE ? require("./smoke.cjs").attach() : null;
// Under Wayland, global shortcuts go through the desktop portal (GNOME 48+,
// KDE): Electron uses it only when asked. X11 is not affected.
if (LINUX && platform.linuxSession() === "wayland") app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");
// Quick search opens on a key combination the person can change. Many apps
// claim global shortcuts, so at start the saved one is tried first, then
// these in turn, and the first one free is used. On a Mac, Command takes the
// place of Control, as in every other Mac app.
const SHORTCUTS = MAC
  ? ["Command+Shift+Space", "Command+Alt+Space", "Control+Alt+Space", "Command+Alt+F"]
  : ["Control+Alt+Space", "Control+Alt+F", "Control+Shift+Space", "Alt+Shift+Space"];
let shortcut = null;
const VOICE_SHORTCUT = MAC ? "Command+Alt+M" : "Control+Alt+M";
const THEME = {
  dark: { bg: "#070707", symbols: "#f2f2ef" },
  light: { bg: "#f7f7f5", symbols: "#0c0d0f" },
};
const THEMES = ["system", "light", "dark"];
const savedTheme = () => (THEMES.includes(readPrefs().theme) ? readPrefs().theme : "system");

let win = null;
let launcher = null;
let shownOnce = false;
// Frosted glass needs Windows 11 (build 22000 or later); elsewhere the
// windows keep solid colours.
const GLASS = process.platform === "win32" && Number(os.release().split(".")[2] || 0) >= 22000 && !process.env.TANSU_NO_GLASS;
let tray = null;
let quitting = false;
let trayLabels = { show: "Open Tansu", quit: "Quit Tansu" };

// Thumbnails come from the system (the same pictures Explorer shows), served
// to the page on a private scheme so the page never gets file:// access.
protocol.registerSchemesAsPrivileged([
  { scheme: "tansu-thumb", privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: "tansu-file", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);
const THUMB_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "ico",
  "mp4", "mkv", "mov", "avi", "wmv", "webm", "m4v", "pdf", "psd", "svg", "dng", "cr2", "nef"]);
// Files are served, opened, shown and dragged only when they lie inside the
// folders the person chose and outside the ones they excluded. Paths are
// compared after links and junctions are resolved, so a link inside a chosen
// folder cannot lead elsewhere. The list is kept warm (engine start, every
// state reply, every folder change) so checks stay synchronous.

// Windows and macOS file systems ignore case; Linux does not.
const foldCase = (p) => (process.platform === "win32" || MAC ? p.toLowerCase() : p);
function realPath(p) {
  try { return fs.realpathSync.native(p); } catch { return null; }
}
const withSep = (dir) => (dir.endsWith(path.sep) ? dir : dir + path.sep);
const within = (file, dir) => file.startsWith(withSep(dir));

let roots = { at: 0, key: "", list: [], real: [], excluded: [] };
function setRoots(stats) {
  const list = Array.isArray(stats?.roots) ? stats.roots : [];
  const excluded = Array.isArray(stats?.excluded) ? stats.excluded : [];
  const key = JSON.stringify([list, excluded]);
  if (key === roots.key) { roots.at = Date.now(); return; }
  const resolve = (p) => foldCase(realPath(p) ?? path.resolve(p));
  roots = {
    at: Date.now(),
    key,
    list,
    real: list.map(resolve),
    excluded: [...new Set(excluded.flatMap((p) => [resolve(p), foldCase(path.resolve(p))]))],
  };
}
async function refreshRoots() {
  try { onEngineState(await engine.call("state")); } catch { /* keep the old list */ }
}

// The folders live in the index. A copy is kept in prefs.json, so that if the
// index ever comes back empty (damaged and rebuilt, deleted by hand) the
// folders are given back to the engine instead of being lost.

let restoreCheck = true;
let restoring = false;
let lastRepaired = null;
function onEngineState(s) {
  notch.onState(s);
  const stats = s?.stats;
  setRoots(stats);
  if (!stats || !Array.isArray(stats.roots) || restoring) return;
  const repairedAt = Number(s.repaired_at) || 0;
  if (lastRepaired !== null && repairedAt !== lastRepaired) restoreCheck = true;
  lastRepaired = repairedAt;
  const saved = readPrefs().folders;
  if (restoreCheck) {
    restoreCheck = false;
    if (!stats.roots.length && Array.isArray(saved?.roots) && saved.roots.length) return void restoreFolders(saved);
  }
  const now = { roots: stats.roots, excluded: Array.isArray(stats.excluded) ? stats.excluded : [] };
  if (JSON.stringify(now) !== JSON.stringify(saved)) writePrefs({ folders: now });
}
async function restoreFolders(saved) {
  restoring = true;
  console.error(`[engine] index came back empty: restoring ${saved.roots.length} folders`);
  try {
    for (const p of saved.roots) if (typeof p === "string") await engine.call("add_folder", { path: p }).catch(() => {});
    for (const p of saved.excluded ?? []) if (typeof p === "string") await engine.call("exclude_folder", { path: p }).catch(() => {});
  } finally {
    restoring = false;
  }
  void refreshRoots();
}

// ---- Pausing indexing -------------------------------------------------------

function pausePrefs() {
  const p = readPrefs();
  return { battery: p.pauseOnBattery !== false, fullscreen: p.pauseOnFullscreen !== false };
}
function onBattery() {
  try { return Boolean(powerMonitor.isOnBatteryPower()); } catch { return false; }
}
function applyPause() {
  const p = pausePrefs();
  engine.call("pause_watch", { fullscreen: p.fullscreen && process.platform === "win32" }).catch(() => {});
  engine.call("pause", { paused: p.battery && onBattery(), reason: "battery" }).catch(() => {});
}
async function freshRoots() {
  if (Date.now() - roots.at > 5000) await refreshRoots();
}

function isServable(file) {
  if (typeof file !== "string" || !file || !path.isAbsolute(file)) return false;
  const real = realPath(file);
  if (!real) return false;
  const f = foldCase(real);
  const literal = foldCase(path.resolve(file));
  if (!roots.real.some((r) => within(f, r))) return false;
  return !roots.excluded.some((x) => f === x || within(f, x) || literal === x || within(literal, x));
}

const RASTER = new Set(["png", "jpg", "jpeg"]);
async function systemThumbnail(file, ext, size) {
  if (!LINUX) return nativeImage.createThumbnailFromPath(file, { width: size, height: size });
  if (!RASTER.has(ext)) return nativeImage.createEmpty();
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return img;
  const { width, height } = img.getSize();
  if (width <= size && height <= size) return img;
  return img.resize(width >= height ? { width: size, quality: "good" } : { height: size, quality: "good" });
}

async function thumbnail(req) {
  const u = new URL(req.url);
  const file = u.searchParams.get("p") || "";
  const size = Math.min(1024, Math.max(32, Number(u.searchParams.get("s")) || 96));
  const ext = path.extname(file).slice(1).toLowerCase();
  await freshRoots();
  if (!THUMB_EXT.has(ext) || !isServable(file)) return new Response(null, { status: 404 });
  try {
    const img = await systemThumbnail(file, ext, size);
    if (img.isEmpty()) return new Response(null, { status: 404 });
    return new Response(img.toPNG(), { headers: { "content-type": "image/png", "cache-control": "max-age=600" } });
  } catch {
    return new Response(null, { status: 404 });
  }
}

const MIME = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  bmp: "image/bmp", svg: "image/svg+xml", avif: "image/avif", ico: "image/x-icon",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac",
  html: "text/html", htm: "text/html", xhtml: "application/xhtml+xml",
  docx: "application/octet-stream", xlsx: "application/octet-stream", xlsm: "application/octet-stream", ods: "application/octet-stream",
  csv: "text/csv", pptx: "application/octet-stream",
};
async function fileResponse(req) {
  const u = new URL(req.url);
  const file = u.searchParams.get("p") || "";
  const ext = path.extname(file).slice(1).toLowerCase();
  await freshRoots();
  if (!MIME[ext] || !isServable(file)) return new Response(null, { status: 404 });
  let size;
  try { size = fs.statSync(file).size; } catch { return new Response(null, { status: 404 }); }
  const { Readable } = require("node:stream");
  const headers = {
    "content-type": MIME[ext],
    "accept-ranges": "bytes",
    // Pages shown in the preview run no scripts and load nothing else.
    "content-security-policy": "default-src 'none'; img-src tansu-file: data:; style-src 'unsafe-inline'; media-src tansu-file:",
    "cache-control": "no-store",
    // The app's pages load from file:// (origin "null"); only they reach this scheme.
    "access-control-allow-origin": "*",
    // The PDF preview reads large files in pieces and needs their full size.
    "access-control-expose-headers": "Content-Range, Accept-Ranges, Content-Length",
  };
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...headers, "access-control-allow-methods": "GET, HEAD", "access-control-allow-headers": "Range" } });
  }
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  if (range && size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { headers: { ...headers, "content-length": String(size) } });
}

const engineDataDir = () => process.env.TANSU_DATA || path.join(app.getPath("userData"), "engine");

const engine = {
  proc: null,
  seq: 0,
  pending: new Map(),
  restarts: 0,
  stopping: false,

  exe() {
    const name = process.platform === "win32" ? "tansu.exe" : "tansu";
    return app.isPackaged
      ? path.join(process.resourcesPath, name)
      : path.join(__dirname, "..", "target", "release", name);
  },

  start() {
    const proc = spawn(this.exe(), ["serve", engineDataDir()], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.proc = proc;
    readline.createInterface({ input: proc.stdout }).on("line", (line) => this.onLine(line));
    readline.createInterface({ input: proc.stderr }).on("line", (line) => console.error("[engine]", line));
    proc.on("exit", (code) => {
      for (const { reject } of this.pending.values()) reject(new Error("engine stopped"));
      this.pending.clear();
      this.proc = null;
      if (this.stopping) return;
      const delay = Math.min(30000, 500 * 2 ** this.restarts++);
      console.error(`[engine] exited with ${code}, restarting in ${delay} ms`);
      setTimeout(() => this.start(), delay);
    });
  },

  onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.event === "ready") {
      this.restarts = 0;
      restoreCheck = true;
      applyPause();
      void refreshRoots();
      notch.onEngineReady();
      return;
    }
    if (msg.event) return notch.onEngineEvent(msg);
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
  },

  call(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.proc) return reject(new Error("engine starting"));
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ id, method, params: params ?? {} }) + "\n");
    });
  },

  stop() {
    this.stopping = true;
    if (this.proc) {
      this.proc.stdin.end();
      setTimeout(() => this.proc?.kill(), 1500);
    }
  },
};

function overlay() {
  const t = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light;
  return { color: GLASS ? "#00000000" : t.bg, symbolColor: t.symbols, height: 44 };
}

/**
 * The app's pages never navigate. Frames inside them (previews) may show
 * only the files Tansu serves, never a web page reached
 * through a link in a previewed document.
 */
const FRAME_OK = /^(tansu-file:|about:|chrome-extension:|chrome:|blob:|data:)/i;
function guardNavigation(w) {
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.on("will-frame-navigate", (e) => {
    if (!e.isMainFrame && !FRAME_OK.test(e.url)) e.preventDefault();
  });
}

function startedHidden() {
  if (process.argv.includes("--hidden")) return true;
  try { return MAC && app.getLoginItemSettings().wasOpenedAtLogin; } catch { return false; }
}

// The title bar: Windows and Linux draw their buttons over the page's top
// right; macOS keeps its traffic lights at the top left, inset.
function titleBar() {
  if (MAC) return { titleBarStyle: "hiddenInset" };
  return { titleBarStyle: "hidden", titleBarOverlay: overlay() };
}

function createWindow() {
  const t = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light;
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 560,
    minHeight: 440,
    show: false,
    backgroundColor: GLASS ? "#00000000" : t.bg,
    ...(GLASS ? { backgroundMaterial: "acrylic" } : {}),
    ...titleBar(),
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  const hidden = startedHidden();
  win.once("ready-to-show", () => {
    if (process.env.TANSU_SHOT) win.showInactive();
    else if (!hidden || shownOnce) win.show();
    shownOnce = true;
  });
  // Development aid: TANSU_SHOT=<png> [TANSU_SHOT_QUERY=<text>] saves a picture of the window and quits.
  if (process.env.TANSU_SHOT) {
    win.webContents.once("did-finish-load", () => {
      const query = process.env.TANSU_SHOT_QUERY;
      setTimeout(async () => {
        if (query) {
          await win.webContents.executeJavaScript(`(() => { const q = document.getElementById("q"); q.value = ${JSON.stringify(query)}; q.dispatchEvent(new Event("input")); })()`);
        }
        if (process.env.TANSU_SHOT_JS) await win.webContents.executeJavaScript(process.env.TANSU_SHOT_JS);
        setTimeout(async () => {
          if (process.env.TANSU_SHOT.endsWith(".json")) {
            fs.writeFileSync(process.env.TANSU_SHOT, JSON.stringify({ bounds: win.getBounds(), scale: screen.getPrimaryDisplay().scaleFactor }));
            return setTimeout(() => app.quit(), 4000);
          }
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.TANSU_SHOT, img.toPNG());
          app.quit();
        }, query ? 2500 : 600);
      }, Number(process.env.TANSU_SHOT_DELAY || 3000));
    });
  }
  guardNavigation(win);
  loadPage(win, "index");
  win.on("close", (e) => {
    if (!quitting && tray && !process.env.TANSU_SHOT) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => (win = null));
}

function loadPage(w, page) {
  const query = GLASS ? { glass: "1" } : {};
  if (DEV_URL) w.loadURL(`${DEV_URL}/${page === "index" ? "" : page + ".html"}${GLASS ? "?glass=1" : ""}`);
  else w.loadFile(path.join(__dirname, "..", "dist", `${page}.html`), { query });
}

const preferences = () => ({
  preload: path.join(__dirname, "preload.cjs"),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false,
});

const LAUNCHER_WIDTH = 744;
const LAUNCHER_BAR = 58;
const LAUNCHER_OPEN = 400;

function createLauncher() {
  const t = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light;
  launcher = new BrowserWindow({
    width: LAUNCHER_WIDTH,
    height: LAUNCHER_BAR,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: GLASS ? "#00000000" : t.bg,
    ...(GLASS ? { backgroundMaterial: "acrylic" } : {}),
    webPreferences: preferences(),
  });
  launcher.setAlwaysOnTop(true, "pop-up-menu");
  guardNavigation(launcher);
  launcher.on("blur", () => setTimeout(hideLauncherUnlessPeeking, 0));
  launcher.on("hide", hidePeek);
  launcher.on("closed", () => (launcher = null));
  loadPage(launcher, "launcher");
}

/**
 * The bar goes away when another app takes the keyboard. Under Wayland the
 * preview window can take focus (focusable: false is ignored there): that
 * is not leaving, so the bar stays and takes the keyboard back.
 */
function hideLauncherUnlessPeeking() {
  if (!launcher || process.env.TANSU_SHOT) return;
  const focused = BrowserWindow.getFocusedWindow();
  if (focused === launcher) return;
  if (peek && focused === peek) return launcher.focus();
  launcher.hide();
}

let peek = null;
function createPeek() {
  const t = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light;
  peek = new BrowserWindow({
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    backgroundColor: GLASS ? "#00000000" : t.bg,
    ...(GLASS ? { backgroundMaterial: "acrylic" } : {}),
    webPreferences: preferences(),
  });
  peek.setAlwaysOnTop(true, "pop-up-menu");
  guardNavigation(peek);
  peek.on("blur", () => setTimeout(hideLauncherUnlessPeeking, 0));
  peek.on("closed", () => (peek = null));
  loadPage(peek, "peek");
}

const PEEK_MIN_WIDTH = 520;
const PEEK_GAP = 12;
let barBefore = null;

function placePeek() {
  const b = launcher.getBounds();
  barBefore = b;
  const area = screen.getDisplayMatching(b).workArea;
  const top = Math.round(area.y + area.height * 0.06);
  const room = area.width - LAUNCHER_WIDTH - PEEK_GAP - 48;
  if (room >= PEEK_MIN_WIDTH) {
    const width = Math.round(Math.min(1100, room));
    const left = Math.round(area.x + (area.width - LAUNCHER_WIDTH - PEEK_GAP - width) / 2);
    launcher.setBounds({ x: left, y: top, width: LAUNCHER_WIDTH, height: b.height });
    peek.setBounds({ x: left + LAUNCHER_WIDTH + PEEK_GAP, y: top, width, height: Math.round(area.height * 0.88) });
    return;
  }
  const x = Math.round(area.x + (area.width - LAUNCHER_WIDTH) / 2);
  launcher.setBounds({ x, y: top, width: LAUNCHER_WIDTH, height: b.height });
  const width = Math.round(Math.min(1100, area.width - 32));
  const y = top + LAUNCHER_OPEN + PEEK_GAP;
  const height = Math.max(200, area.y + area.height - y - 16);
  peek.setBounds({ x: Math.round(area.x + (area.width - width) / 2), y, width, height });
}

function showPeek(hit, query) {
  if (!launcher) return;
  if (!peek) createPeek();
  const send = () => {
    if (!peek.isVisible()) placePeek();
    peek.webContents.send("peek", hit, query);
    if (!peek.isVisible()) peek.showInactive();
  };
  if (peek.webContents.isLoading()) peek.webContents.once("did-finish-load", send);
  else send();
}
function hidePeek() {
  if (!peek?.isVisible()) return;
  peek.hide();
  if (launcher?.isVisible()) {
    const now = launcher.getBounds();
    const same = barBefore && screen.getDisplayMatching(barBefore).id === screen.getDisplayMatching(now).id;
    if (same) launcher.setBounds({ x: barBefore.x, y: barBefore.y, width: LAUNCHER_WIDTH, height: now.height });
    else placeLauncher();
  }
  barBefore = null;
}

function placeLauncher() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const x = Math.round(area.x + (area.width - LAUNCHER_WIDTH) / 2);
  const y = Math.round(area.y + area.height * 0.2);
  launcher.setBounds({ x, y, width: LAUNCHER_WIDTH, height: launcher.getBounds().height });
}

function toggleLauncher() {
  if (!launcher) createLauncher();
  if (launcher.isVisible() && launcher.isFocused()) return launcher.hide();
  placeLauncher();
  const show = () => {
    launcher.show();
    launcher.focus();
    launcher.webContents.send("launcher-shown");
  };
  if (launcher.webContents.isLoading()) launcher.webContents.once("did-finish-load", show);
  else show();
}

function voiceShortcut() {
  if (!launcher) createLauncher();
  const go = () => launcher.webContents.send("voice-toggle");
  if (!launcher.isVisible()) {
    toggleLauncher();
    if (launcher.webContents.isLoading()) launcher.webContents.once("did-finish-load", () => setTimeout(go, 50));
    else setTimeout(go, 50);
  } else go();
}

function summon() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.webContents.send("focus-search");
}

const DIST = path.join(__dirname, "..", "dist");
function isAppPage(url) {
  if (DEV_URL && (url === DEV_URL || url.startsWith(DEV_URL + "/"))) return true;
  if (!url.startsWith("file:")) return false;
  try { return within(foldCase(fileURLToPath(url)), foldCase(DIST)); } catch { return false; }
}

function senderOf(e) {
  const frame = e.senderFrame;
  if (!frame || frame.parent || !isAppPage(frame.url)) return null;
  if (win && !win.isDestroyed() && e.sender === win.webContents) return "main";
  if (launcher && !launcher.isDestroyed() && e.sender === launcher.webContents) return "launcher";
  if (peek && !peek.isDestroyed() && e.sender === peek.webContents) return "peek";
  if (notch.senderIs(e)) return "notch";
  return null;
}

const MAIN = ["main"];
const BAR = ["launcher"];
const MAIN_BAR = ["main", "launcher"];
function handle(channel, who, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!who.includes(senderOf(e))) throw new Error("not allowed");
    return fn(e, ...args);
  });
}

const ENGINE_METHODS = {
  main: new Set(["search", "by_paths", "preview", "similar", "state", "add_folder", "remove_folder", "exclude_folder",
    "include_folder", "rescan", "photos_enable", "ocr_languages", "transcribe", "explain", "problems", "retry", "pause",
    "rebuild", "file_info", "tag_add", "tag_remove", "tags_list", "set_rating", "mark_opened", "suggest_tags", "set_note", "lib_briefs", "rated_count", "tag_set_color",
    "tag_rename", "tag_delete", "semantic_enable", "lib_export", "lib_import"]),
  launcher: new Set(["search", "preview", "state", "transcribe"]),
  peek: new Set(["preview", "state"]),
  notch: new Set(["search", "state"]),
};
const FOLDER_CHANGES = new Set(["add_folder", "remove_folder", "exclude_folder", "include_folder"]);

ipcMain.handle("engine", (e, method, params) => {
  const who = senderOf(e);
  method = String(method);
  if (!who || !ENGINE_METHODS[who].has(method)) throw new Error("not allowed");
  const p = engine.call(method, params);
  if (method === "state") p.then(onEngineState, () => {});
  if (FOLDER_CHANGES.has(method)) p.then(refreshRoots, refreshRoots);
  return p;
});
handle("pick-folders", MAIN, async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "multiSelections"] });
  return r.canceled ? [] : r.filePaths;
});
handle("pick-file", MAIN, async () => {
  if (process.env.TANSU_SHOT && process.env.TANSU_SHOT_PICK) return process.env.TANSU_SHOT_PICK;
  const r = await dialog.showOpenDialog(win, { properties: ["openFile"] });
  return r.canceled ? "" : r.filePaths[0] ?? "";
});
handle("pause-prefs", MAIN, () => ({ ...pausePrefs(), fullscreenSupported: process.platform === "win32" }));
handle("set-pause-prefs", MAIN, (_e, patch) => {
  const w = {};
  if (typeof patch?.battery === "boolean") w.pauseOnBattery = patch.battery;
  if (typeof patch?.fullscreen === "boolean") w.pauseOnFullscreen = patch.fullscreen;
  writePrefs(w);
  applyPause();
  return pausePrefs();
});
handle("known-folders", MAIN, () => {
  const out = [];
  for (const id of ["documents", "desktop", "downloads", "pictures", "videos", "music"]) {
    try {
      const p = app.getPath(id);
      if (p && fs.existsSync(p) && !out.some((o) => o.path === p)) out.push({ id, path: p });
    } catch { /* not available on this system */ }
  }
  return out;
});
const LANGUAGE_SETTINGS = {
  win32: "ms-settings:regionlanguage",
  darwin: "x-apple.systempreferences:com.apple.Localization-Settings.extension",
};
handle("open-language-settings", MAIN, () => {
  const url = LANGUAGE_SETTINGS[process.platform];
  if (url) return shell.openExternal(url);
});
handle("open-licences", MAIN, async () => {
  const file = app.isPackaged
    ? path.join(process.resourcesPath, "THIRD-PARTY-NOTICES.txt")
    : path.join(__dirname, "..", "build", "THIRD-PARTY-NOTICES.txt");
  const err = await shell.openPath(file);
  if (err) throw new Error(err);
});
const refusal = (p) => new Error(typeof p === "string" && path.isAbsolute(p) && !fs.existsSync(p) ? "missing" : "not allowed");
handle("open-file", MAIN_BAR, async (_e, p) => {
  if (!isServable(p)) throw refusal(p);
  const err = await shell.openPath(p);
  if (err) throw new Error(err);
});
handle("reveal-file", MAIN_BAR, (_e, p) => {
  if (!isServable(p)) throw refusal(p);
  shell.showItemInFolder(p);
});
// Moves one indexed file to the Recycle Bin / Trash (never deletes it for
// good), then takes it out of the index at once.
handle("trash-file", MAIN, async (_e, p) => {
  if (!isServable(p)) throw refusal(p);
  if (!fs.statSync(p).isFile()) throw new Error("not allowed");
  await shell.trashItem(p);
  await engine.call("forget", { path: p }).catch(() => {});
});

const prefsFile = () => path.join(app.getPath("userData"), "prefs.json");
function readPrefs() {
  try { return JSON.parse(fs.readFileSync(prefsFile(), "utf8")); } catch { return {}; }
}
function writePrefs(patch) {
  try { fs.writeFileSync(prefsFile(), JSON.stringify({ ...readPrefs(), ...patch }, null, 2)); } catch {}
}

function bindShortcut(acc) {
  if (acc === shortcut) return true;
  let ok = false;
  try { ok = globalShortcut.register(acc, toggleLauncher); } catch { ok = false; }
  if (!ok) return false;
  if (shortcut) globalShortcut.unregister(shortcut);
  shortcut = acc;
  updateTray();
  return true;
}

function bindFirstFreeShortcut() {
  const saved = readPrefs().shortcut;
  for (const acc of [saved, ...SHORTCUTS].filter(Boolean)) if (bindShortcut(acc)) return;
  // Some Wayland desktops give apps no global shortcut at all. `tansu
  // --launcher` opens the bar in the running Tansu: the desktop's own
  // keyboard settings can bind a key to it.
  console.error("[shortcut] no global shortcut could be registered; bind a key to `tansu --launcher` in the system's keyboard settings");
  if (LINUX && !readPrefs().shortcutHintShown && !smoke) {
    writePrefs({ shortcutHintShown: true });
    const { Notification } = require("electron");
    if (Notification.isSupported()) {
      new Notification({
        title: "Tansu",
        body: "This desktop does not let apps set a global shortcut. In your keyboard settings, add a custom shortcut that runs: tansu --launcher",
      }).show();
    }
  }
}

handle("shortcut", MAIN, () => shortcut ?? "");
handle("set-shortcut", MAIN, (_e, acc) => {
  acc = String(acc);
  if (!/^((Control|Command|Alt|Shift|Super)\+)+[A-Za-z0-9]+$/.test(acc) || !/(Control|Command|Alt|Super)\+/.test(acc)) return { ok: false };
  const ok = bindShortcut(acc);
  if (ok) writePrefs({ shortcut: acc });
  return { ok, shortcut };
});
handle("voice-shortcut", MAIN_BAR, () => VOICE_SHORTCUT);

const ACCELERATOR = /^((Control|Command|Alt|Shift|Super)\+)+([A-Za-z0-9]|F[1-9]|F1[0-2]|Space)$/;
const usable = (acc) => ACCELERATOR.test(acc) && /(Control|Command|Alt|Super)\+/.test(acc);
const itemBound = new Map();
let itemFailed = [];
function itemKeys() {
  const v = readPrefs().itemKeys;
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function runItem(key) {
  if (!launcher) createLauncher();
  const go = () => launcher.webContents.send("lx-run-item", key);
  if (launcher.webContents.isLoading()) launcher.webContents.once("did-finish-load", go);
  else go();
}
function bindItemKeys() {
  for (const acc of itemBound.keys()) globalShortcut.unregister(acc);
  itemBound.clear();
  itemFailed = [];
  for (const [key, v] of Object.entries(itemKeys())) {
    const acc = String(v?.acc || "");
    if (!acc) continue;
    let ok = false;
    if (usable(acc) && acc !== shortcut && acc !== VOICE_SHORTCUT && !itemBound.has(acc)) {
      try { ok = globalShortcut.register(acc, () => runItem(key)); } catch { ok = false; }
    }
    if (ok) itemBound.set(acc, key); else itemFailed.push(key);
  }
}
function isFree(acc) {
  if (itemBound.has(acc)) return true;
  let ok = false;
  try { ok = globalShortcut.register(acc, () => {}); } catch { ok = false; }
  if (ok) globalShortcut.unregister(acc);
  return ok;
}
handle("item-keys", MAIN_BAR, () => ({ keys: itemKeys(), failed: itemFailed, launcher: shortcut ?? "", voice: VOICE_SHORTCUT }));
handle("set-item-key", MAIN_BAR, (_e, key, acc, label) => {
  key = String(key);
  acc = String(acc || "");
  const all = { ...itemKeys() };
  if (acc) {
    if (!usable(acc)) return { ok: false, error: "invalid" };
    if (acc === shortcut || acc === VOICE_SHORTCUT) return { ok: false, error: "app" };
    const other = Object.entries(all).find(([k, v]) => k !== key && v?.acc === acc);
    if (other) return { ok: false, error: "conflict", with: String(other[1].label || other[0]) };
    if (!isFree(acc)) return { ok: false, error: "taken" };
    all[key] = { acc, label: String(label || all[key]?.label || key).slice(0, 200) };
  } else delete all[key];
  writePrefs({ itemKeys: all });
  bindItemKeys();
  return { ok: true };
});
handle("set-item-keys", MAIN, (_e, map) => {
  const all = {};
  for (const [k, v] of Object.entries(map && typeof map === "object" ? map : {})) {
    if (usable(String(v?.acc || ""))) all[String(k)] = { acc: String(v.acc), label: String(v.label || k).slice(0, 200) };
  }
  writePrefs({ itemKeys: all });
  bindItemKeys();
  return { failed: itemFailed };
});
handle("show-launcher", BAR, () => { if (!launcher?.isVisible()) toggleLauncher(); });
handle("copy-text", MAIN, (_e, text) => clipboard.writeText(String(text)));
handle("set-theme", MAIN, (_e, v) => {
  const theme = THEMES.includes(v) ? v : "system";
  writePrefs({ theme });
  nativeTheme.themeSource = theme;
  return theme;
});
handle("open-website", MAIN, () => shell.openExternal("https://dox46.github.io/tansu/"));

handle("lib-export", MAIN, async () => {
  const day = new Date().toISOString().slice(0, 10);
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath("documents"), `tansu-library-${day}.json`),
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (r.canceled || !r.filePath) return null;
  const data = await engine.call("lib_export");
  fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2));
  return { file: r.filePath, tags: data.tags.length, files: data.files.length };
});
handle("settings-export", MAIN, async (_e, text) => {
  const day = new Date().toISOString().slice(0, 10);
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath("documents"), `tansu-settings-${day}.json`),
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, String(text));
  return r.filePath;
});
handle("settings-import", MAIN, async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  if (fs.statSync(r.filePaths[0]).size > 64 * 1024 * 1024) throw new Error("too large");
  return fs.readFileSync(r.filePaths[0], "utf8");
});
handle("lib-import", MAIN, async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  if (fs.statSync(file).size > 64 * 1024 * 1024) throw new Error("too large");
  let data;
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new Error("not a Tansu library file"); }
  return engine.call("lib_import", { data });
});
handle("launcher-height", BAR, (_e, h) => {
  if (!launcher) return;
  const b = launcher.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const height = Math.max(LAUNCHER_BAR, Math.min(Math.round(Number(h) || LAUNCHER_BAR), area.y + area.height - b.y - 16));
  if (height !== b.height) launcher.setBounds({ ...b, height });
});

function autostartFile() {
  const base = process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config");
  return path.join(base, "autostart", "tansu.desktop");
}
function startsAtLogin() {
  if (LINUX) return fs.existsSync(autostartFile());
  return app.getLoginItemSettings().openAtLogin;
}
function setStartsAtLogin(on) {
  if (!LINUX) {
    // macOS says itself when it opened the app at login; Windows needs a flag.
    app.setLoginItemSettings(MAC ? { openAtLogin: on } : { openAtLogin: on, args: ["--hidden"] });
    return;
  }
  const file = autostartFile();
  if (!on) return fs.rmSync(file, { force: true });
  // An AppImage runs from a temporary mount: start the image itself.
  const exe = process.env.APPIMAGE || process.execPath;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, platform.autostartEntry(exe, ["--hidden"], { icon: "tansu" }));
}

handle("app-info", MAIN, () => ({ version: app.getVersion(), startup: startsAtLogin(), theme: savedTheme(), prerelease: readPrefs().prerelease === true }));
handle("set-startup", MAIN, (_e, on) => {
  if (!app.isPackaged) return false; // only the installed app may register itself
  try { setStartsAtLogin(Boolean(on)); } catch { /* keep the old setting */ }
  return startsAtLogin();
});
handle("quit", MAIN, () => { quitting = true; app.quit(); });
handle("hide-launcher", BAR, () => launcher?.hide());
// Dragging a result out of Tansu drops the real file into the other app.
// Synchronous, as the drag must start during the page's dragstart.
let dragIcon = null;
ipcMain.on("start-drag", (e, file) => {
  if (!MAIN_BAR.includes(senderOf(e)) || !isServable(file)) return;
  dragIcon ??= nativeImage.createFromPath(path.join(__dirname, "..", "build", "icon.png")).resize({ width: 32, height: 32 });
  e.sender.startDrag({ file, icon: dragIcon });
});
handle("peek", BAR, (_e, hit, query) => {
  if (!hit || typeof hit.path !== "string") return;
  showPeek(hit, String(query ?? ""));
});
handle("hide-peek", BAR, () => hidePeek());
handle("open-main", BAR, (_e, query) => {
  launcher?.hide();
  summon();
  const send = () => win?.webContents.send("set-query", String(query ?? ""));
  if (win?.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
});
handle("open-saved", BAR, (_e, id) => {
  launcher?.hide();
  summon();
  const send = () => win?.webContents.send("open-saved", String(id ?? ""));
  if (win?.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
});
handle("tray-labels", MAIN, (_e, labels) => {
  trayLabels = { show: String(labels?.show || trayLabels.show), quit: String(labels?.quit || trayLabels.quit) };
  updateTray();
});
const SHARED_WITH_MAIN = new Set(["lx-prefs", "lx-set-prefs", "lx-clip-clear", "lx-clip-pause", "lx-clip-list", "lx-clip-import"]);
const SHARED_WITH_NOTCH = new Set(["lx-prefs", "lx-clip-list", "lx-clip-thumb", "lx-clip-copy"]);
const handleBar = (channel, who, fn) => handle(channel, [
  ...who, ...(SHARED_WITH_MAIN.has(channel) ? ["main"] : []), ...(SHARED_WITH_NOTCH.has(channel) ? ["notch"] : []),
], fn);
require("./launcher-extras.cjs").register({
  handle: handleBar, BAR, launcher: () => launcher, main: () => win,
  onClipChanged: () => notch.getWindow()?.webContents.send("notch-clip-changed"),
});

// The notch hands a search over to the quick bar, typed in.
function handoff(query) {
  if (!launcher) createLauncher();
  const go = () => launcher.webContents.send("set-query", query);
  if (!launcher.isVisible()) toggleLauncher();
  else launcher.focus();
  if (launcher.webContents.isLoading()) launcher.webContents.once("did-finish-load", () => setTimeout(go, 50));
  else setTimeout(go, 50);
}
// Development aid for TANSU_SHOT_NOTCH: the Settings page of the notch.
async function shotSettings(file) {
  if (!win) createWindow();
  win.show();
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once("did-finish-load", r));
  await new Promise((r) => setTimeout(r, 2500));
  await win.webContents.executeJavaScript(`document.getElementById("settingsBtn").click(); document.querySelector('[data-sec="notch"]').click();`);
  await new Promise((r) => setTimeout(r, 1200));
  fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
}
notch.register({
  handle, engine, readPrefs, writePrefs, loadPage, preferences, guardNavigation, senderOf, isServable, platform, summon, handoff, shotSettings,
});

const firstLine = (e) => String(e?.message ?? e).split(/\r?\n/)[0];
const RELEASES_URL = "https://github.com/Dox46/tansu/releases/latest";

function macSigned() {
  try {
    const bundle = path.resolve(process.execPath, "..", "..", "..");
    const r = require("node:child_process").spawnSync("codesign", ["-dv", "--verbose=2", bundle], { encoding: "utf8", timeout: 5000 });
    return platform.macSignedFromCodesign(`${r.stdout}\n${r.stderr}`);
  } catch { return false; }
}

const updates = {
  state: { status: "idle", version: "", percent: 0, error: "" },
  updater: null,
  manual: false,

  set(patch) {
    this.state = { ...this.state, ...patch };
    for (const w of [win, launcher]) w?.webContents.send("update-state", this.state);
  },

  mode: "off",
  notified: "",

  init() {
    this.mode = platform.updateMode({
      platform: process.platform, packaged: app.isPackaged, appImage: process.env.APPIMAGE, macSigned: MAC && macSigned(),
    });
    if (this.mode === "off") return this.set({ status: "dev" });
    const { autoUpdater } = require("electron-updater");
    this.updater = autoUpdater;
    const auto = this.mode === "auto";
    autoUpdater.autoDownload = auto;
    autoUpdater.autoInstallOnAppQuit = auto;
    autoUpdater.allowPrerelease = readPrefs().prerelease === true;
    autoUpdater.on("checking-for-update", () => this.set({ status: "checking", error: "" }));
    autoUpdater.on("update-not-available", () => { this.manual = false; this.set({ status: "uptodate" }); });
    autoUpdater.on("update-available", (i) => (auto ? this.set({ status: "downloading", version: i.version, percent: 0 }) : this.announce(i.version)));
    autoUpdater.on("download-progress", (p) => this.set({ status: "downloading", percent: Math.round(p.percent) }));
    autoUpdater.on("update-downloaded", (i) => this.set({ status: "ready", version: i.version, percent: 100 }));
    // Background checks fail quietly (offline, no release yet); only a check
    // the person asked for shows the error.
    autoUpdater.on("error", (e) => this.fail(e));
    setTimeout(() => this.check(), 15000);
    setInterval(() => this.check(), 6 * 60 * 60 * 1000);
  },

  check() {
    if (!this.updater || ["checking", "downloading", "ready"].includes(this.state.status)) return;
    this.updater.checkForUpdates().catch((e) => this.fail(e));
  },

  fail(e) {
    if (this.manual) this.set({ status: "error", error: firstLine(e) });
    else this.set({ status: "idle", error: "" });
    this.manual = false;
  },

  announce(version) {
    const asked = this.manual;
    this.manual = false;
    this.set({ status: "manual", version, url: RELEASES_URL });
    if (this.notified === version && !asked) return;
    this.notified = version;
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: `Tansu ${version}`, body: `Tansu ${version} is available. Click to download it.` });
    n.on("click", () => shell.openExternal(RELEASES_URL));
    n.show();
  },

  install() {
    if (this.state.status === "manual") return shell.openExternal(RELEASES_URL);
    if (this.state.status !== "ready") return;
    quitting = true;
    this.updater.quitAndInstall(false, true);
  },
};

handle("update-state", MAIN, () => updates.state);
handle("update-check", MAIN, () => { updates.manual = true; updates.check(); });
handle("update-install", MAIN, () => updates.install());
handle("set-prerelease", MAIN, (_e, on) => {
  writePrefs({ prerelease: Boolean(on) });
  if (updates.updater) updates.updater.allowPrerelease = Boolean(on);
  return Boolean(on);
});

function keyLabel(acc) {
  const MAC_KEYS = { Command: "⌘", CommandOrControl: "⌘", Super: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧" };
  const OTHER = { Control: "Ctrl", CommandOrControl: "Ctrl", Command: "Ctrl", Super: process.platform === "win32" ? "Win" : "Super" };
  const parts = acc.split("+").map((k) => (MAC ? MAC_KEYS : OTHER)[k] ?? k);
  return parts.join(MAC ? " " : " + ");
}

function updateTray() {
  if (!tray) return;
  tray.setToolTip("Tansu");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: shortcut ? `${trayLabels.show}    ${keyLabel(shortcut)}` : trayLabels.show, click: summon },
    { type: "separator" },
    { label: trayLabels.quit, click: () => { quitting = true; app.quit(); } },
  ]));
}

// A one-colour tray picture lets macOS draw it to match the menu bar; Tansu
// ships none yet, so the coloured icon is used when it is missing.
function trayImage() {
  const mono = path.join(__dirname, "..", "build", "trayTemplate.png");
  if (MAC && fs.existsSync(mono)) {
    const img = nativeImage.createFromPath(mono);
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(__dirname, "..", "build", "icon.png")).resize({ width: 16, height: 16 });
}

function createTray() {
  const img = trayImage();
  tray = new Tray(img);
  tray.on("click", summon);
  updateTray();
}

// Development aid: TANSU_SHOT_LAUNCHER=<json> shows the bar with TANSU_SHOT_QUERY
// typed in, writes its screen position to the json file, and quits after a while
// so a screen capture can be taken meanwhile.
function launcherShot() {
  createLauncher();
  launcher.webContents.once("did-finish-load", () => {
    setTimeout(async () => {
      placeLauncher();
      launcher.showInactive();
      launcher.webContents.send("launcher-shown");
      const query = process.env.TANSU_SHOT_QUERY || "";
      await launcher.webContents.executeJavaScript(`(() => { const q = document.getElementById("q"); q.value = ${JSON.stringify(query)}; q.dispatchEvent(new Event("input")); })()`);
      setTimeout(() => {
        require("node:fs").writeFileSync(process.env.TANSU_SHOT_LAUNCHER, JSON.stringify({ bounds: launcher.getBounds(), scale: screen.getPrimaryDisplay().scaleFactor }));
        setTimeout(() => app.quit(), 4000);
      }, 2500);
    }, Number(process.env.TANSU_SHOT_DELAY || 4000));
  });
}

/**
 * A previewed page (HTML in a sandboxed frame) never reaches the network:
 * requests to the web from frames showing Tansu's files, and frames sent to
 * a web address, are cancelled. The app's own pages are not affected.
 */
function blockWebFromPreviews() {
  const WEB = /^(https?|wss?):/i;
  session.defaultSession.webRequest.onBeforeRequest((d, done) => {
    if (!WEB.test(d.url)) return done({});
    let fromPreview = d.resourceType === "subFrame";
    try {
      const f = d.frame;
      if (f && f.parent && /^tansu-file:/i.test(f.url)) fromPreview = true;
    } catch { /* frame already gone */ }
    done({ cancel: fromPreview });
  });
}

// Copies (never moves) the old Sift data: Electron names the settings folder after the app.
// TANSU_MIGRATE_FROM names another old folder, for tests. Test copies
// (TANSU_DATA) are never filled from the real Sift folder.

const MIGRATION_MARK = "migrated-from-sift.json";
function oldUserData() {
  if (process.env.TANSU_MIGRATE_FROM) return process.env.TANSU_MIGRATE_FROM;
  if (process.env.TANSU_DATA) return null;
  return path.join(app.getPath("appData"), "Sift");
}
// LevelDB's LOCK file stays locked while Sift runs, and is made anew anyway.
const copyable = (src) => path.basename(src) !== "LOCK";
// Copies a folder's contents into `dst` through a temporary folder, so an
// interrupted copy never leaves half an index under the real name. What was
// in `dst` goes, except "ui" (a test copy keeps its settings there).
function copyFolderInto(src, dst) {
  const tmp = dst + ".migrating";
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(src, tmp, { recursive: true, filter: copyable });
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(dst)) if (name !== "ui") fs.rmSync(path.join(dst, name), { recursive: true, force: true });
  for (const name of fs.readdirSync(tmp)) fs.renameSync(path.join(tmp, name), path.join(dst, name));
  fs.rmSync(tmp, { recursive: true, force: true });
}
function migrateFromSift() {
  const from = oldUserData();
  const to = app.getPath("userData");
  if (!from || path.resolve(from) === path.resolve(to)) return false;
  const markFile = path.join(to, MIGRATION_MARK);
  let mark = null;
  try { mark = JSON.parse(fs.readFileSync(markFile, "utf8")); } catch { /* first start */ }
  if (mark && mark.result !== "failed") return false;
  const note = (result, error) => {
    try {
      fs.mkdirSync(to, { recursive: true });
      fs.writeFileSync(markFile, JSON.stringify({ from, result, error, at: new Date().toISOString() }, null, 2));
    } catch { /* tried again next time */ }
  };
  const engineTo = engineDataDir();
  // An index made after a failed attempt is empty: it may be replaced.
  if (!mark && fs.existsSync(path.join(engineTo, "index.db"))) return note("already-indexed"), false;
  if (!fs.existsSync(from)) return note("nothing-to-copy"), false;
  try {
    for (const name of ["Local Storage", "prefs.json"]) {
      const src = path.join(from, name);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(to, name);
      fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(src, dst, { recursive: true, filter: copyable });
    }
    // The index last: once it is in place, the copy is complete.
    const engineFrom = path.join(from, "engine");
    if (fs.existsSync(engineFrom)) copyFolderInto(engineFrom, engineTo);
  } catch (e) {
    console.error("[migrate] copying Sift's data failed, will try again at next start:", e);
    note("failed", String(e?.message || e));
    return false;
  }
  note("copied");
  console.error(`[migrate] copied Sift's data from ${from}`);
  return true;
}

// Start at sign-in: if Sift started at sign-in, Tansu now does instead. Only
// the installed app registers itself. macOS keeps each app's login item to
// itself, so there the person turns it on again in Settings.
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
function migrateLoginItem() {
  if (!app.isPackaged || process.env.TANSU_MIGRATE_FROM) return;
  try {
    if (LINUX) {
      const old = path.join(path.dirname(autostartFile()), "sift.desktop");
      if (fs.existsSync(old)) { setStartsAtLogin(true); fs.rmSync(old, { force: true }); }
      return;
    }
    if (process.platform !== "win32") return;
    const { execFileSync } = require("node:child_process");
    // Electron names the entry after the app's AppUserModelId.
    for (const name of ["app.sift.search", "electron.app.Sift"]) {
      let out;
      try { out = execFileSync("reg", ["query", RUN_KEY, "/v", name], { encoding: "utf8", windowsHide: true }); } catch { continue; }
      const cmd = /REG_(?:EXPAND_)?SZ\s+(.+)$/m.exec(out)?.[1]?.trim();
      const exe = cmd && (/^"([^"]+)"/.exec(cmd)?.[1] ?? cmd.split(" ")[0]);
      if (!exe) continue;
      const on = app.getLoginItemSettings({ path: exe, args: ["--hidden"] }).executableWillLaunchAtLogin;
      if (!on) continue;
      setStartsAtLogin(true);
      app.setLoginItemSettings({ openAtLogin: false, path: exe, args: ["--hidden"], name });
      console.error(`[migrate] start at sign-in moved from ${exe}`);
    }
  } catch (e) {
    console.error("[migrate] start at sign-in:", e);
  }
}

// Test copies (TANSU_DATA) keep their settings and history apart from the
// installed app's.
if (process.env.TANSU_DATA) app.setPath("userData", path.join(process.env.TANSU_DATA, "ui"));
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Before the engine starts and before any page opens Local Storage.
  const migrated = migrateFromSift();
  app.on("second-instance", (_e, argv) => (argv.includes("--launcher") ? toggleLauncher() : summon()));
  app.on("activate", summon);
  app.whenReady().then(() => {
    app.setAppUserModelId("app.tansu.search");
    nativeTheme.themeSource = savedTheme();
    if (migrated) migrateLoginItem();
    protocol.handle("tansu-thumb", thumbnail);
    protocol.handle("tansu-file", fileResponse);
    // Tansu's own pages may use the microphone (voice search) and full screen
    // (videos in the preview), and nothing else.
    const ours = (url) => isAppPage(url);
    session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
      if (permission === "fullscreen") return done(ours(wc.getURL()));
      done(permission === "media" && ours(wc.getURL()) && (details.mediaTypes ?? []).every((m) => m === "audio"));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission) =>
      (permission === "media" || permission === "fullscreen") && ours(wc?.getURL() ?? ""));
    blockWebFromPreviews();
    powerMonitor.on("on-battery", applyPause);
    powerMonitor.on("on-ac", applyPause);
    // Changes made while asleep (or on another computer, for a shared drive)
    // were not reported: look at everything again.
    powerMonitor.on("resume", () => engine.call("rescan").catch(() => {}));
    // Linux sends no power events everywhere: look now and then.
    if (LINUX) setInterval(applyPause, 60000);
    engine.start();
    if (!process.env.TANSU_SHOT) createTray();
    if (process.env.TANSU_SHOT_LAUNCHER) return launcherShot();
    if (!process.env.TANSU_SHOT && !smoke) updates.init();
    if (process.env.TANSU_SHOT_NOTCH) return;
    createWindow();
    createLauncher();
    bindFirstFreeShortcut();
    try { globalShortcut.register(VOICE_SHORTCUT, voiceShortcut); } catch { /* taken, or not allowed here */ }
    bindItemKeys();
    smoke?.run({ engine, getWin: () => win, getLauncher: () => launcher, toggleLauncher, extras: require("./launcher-extras.cjs"), notch });
    // macOS has no title bar overlay (its buttons are drawn by the system).
    nativeTheme.on("updated", () => {
      if (!MAC) win?.setTitleBarOverlay(overlay());
      // Solid windows take the new ground at once (glass ones stay clear).
      const t = nativeTheme.shouldUseDarkColors ? THEME.dark : THEME.light;
      if (!GLASS) for (const w of [win, launcher, peek]) if (w && !w.isDestroyed()) w.setBackgroundColor(t.bg);
    });
  });
  app.on("before-quit", () => (quitting = true));
  app.on("window-all-closed", () => { if (!tray) app.quit(); });
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    engine.stop();
  });
}
