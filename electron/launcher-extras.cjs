// What the launcher finds besides files: installed applications, web
// browsers, clipboard history, and pasting into the app that was in front.
// Everything stays on this computer: the only thing that ever goes out is a
// web page the person chose to open.
//
// main.cjs calls register() once; every request here is answered only for
// the launcher's own page (see `handle` in main.cjs).

const { app, shell, clipboard, nativeImage, systemPreferences, ClipboardItem } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile, spawn, spawnSync } = require("node:child_process");
const { fileURLToPath, pathToFileURL } = require("node:url");
const privacy = require("./clip-privacy.cjs");
const platform = require("./platform.cjs");

const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";
const LINUX = process.platform === "linux";

let getLauncher = () => null;
let getMain = () => null;
let onClipChanged = () => {};
const sendToLauncher = (channel, ...args) => {
  const l = getLauncher();
  if (l && !l.isDestroyed()) l.webContents.send(channel, ...args);
};
const userFile = (name) => path.join(app.getPath("userData"), name);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const fold = (s) => String(s).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();

const WEB_ENGINES = ["google", "duckduckgo", "bing", "wikipedia", "youtube"];
const DEFAULT_PREFS = { clipboard: false, web: ["google", "duckduckgo"], ...privacy.DEFAULTS };
let prefs = null;
function readPrefs() {
  if (prefs) return prefs;
  try { prefs = { ...DEFAULT_PREFS, ...JSON.parse(fs.readFileSync(userFile("launcher.json"), "utf8")) }; } catch { prefs = { ...DEFAULT_PREFS }; }
  return prefs;
}
function writePrefs(patch) {
  const p = { ...readPrefs() };
  if (typeof patch?.clipboard === "boolean") p.clipboard = patch.clipboard;
  if (Array.isArray(patch?.web)) p.web = WEB_ENGINES.filter((e) => patch.web.includes(e));
  Object.assign(p, privacy.cleanPrefs(patch));
  prefs = p;
  try { fs.writeFileSync(userFile("launcher.json"), JSON.stringify(p, null, 2)); } catch { /* kept for this session */ }
  if (p.clipboard) clip.start(); else clip.stop();
  if (clip.loaded && clip.prune()) clip.changed();
  return p;
}

function systemLanguages() {
  const out = [];
  try { out.push(...app.getPreferredSystemLanguages()); } catch { /* older systems */ }
  try { out.push(app.getSystemLocale(), app.getLocale()); } catch { /* ignore */ }
  return [...new Set(out.filter((l) => typeof l === "string" && l))];
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 60000, encoding: "utf8", ...opts }, (err, out) => resolve(err ? null : out));
  });
}
const powershell = (script) =>
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
    `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`]);
const which = (cmd) => Boolean(platform.findOnPath(cmd));
function detach(cmd, args) {
  const p = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: false });
  p.on("error", () => {});
  p.unref();
}

async function fileIconURL(p, size = 64) {
  try {
    if (WIN || MAC) {
      const img = await nativeImage.createThumbnailFromPath(p, { width: size, height: size });
      if (!img.isEmpty()) return img.toDataURL();
    }
  } catch { /* below */ }
  try {
    const img = await app.getFileIcon(p, { size: "large" });
    if (!img.isEmpty()) return img.toDataURL();
  } catch { /* none */ }
  return "";
}

// One list per system, kept in apps.json so the launcher has it at once;
// refreshed in the background when it is older than ten minutes.

const apps = {
  list: [],
  byId: new Map(),
  icons: new Map(),
  scannedAt: 0,
  scanning: null,
  loaded: false,

  load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const c = JSON.parse(fs.readFileSync(userFile("apps.json"), "utf8"));
      if (Array.isArray(c.list)) this.set(c.list, false);
      this.scannedAt = 0; // known, but look again once per session
    } catch { /* first time */ }
    try {
      const icons = JSON.parse(fs.readFileSync(userFile("app-icons.json"), "utf8"));
      for (const [k, v] of Object.entries(icons)) if (typeof v === "string") this.icons.set(k, v);
    } catch { /* first time */ }
  },
  set(list, save = true) {
    this.list = list;
    this.byId = new Map(list.map((a) => [a.id, a]));
    if (save) {
      try { fs.writeFileSync(userFile("apps.json"), JSON.stringify({ at: Date.now(), list })); } catch { /* next time */ }
    }
  },
  async refresh(force = false) {
    if (this.scanning) return this.scanning;
    if (!force && Date.now() - this.scannedAt < 10 * 60 * 1000) return;
    this.scanning = (async () => {
      try {
        const list = WIN ? await scanWindows() : MAC ? await scanMac() : LINUX ? await scanLinux() : [];
        list.sort((a, b) => a.name.localeCompare(b.name));
        const before = JSON.stringify(this.list.map((a) => a.id));
        this.set(list);
        this.scannedAt = Date.now();
        if (JSON.stringify(list.map((a) => a.id)) !== before) sendToLauncher("lx-apps-changed");
      } catch (e) {
        console.error("[launcher] listing applications failed:", e);
      } finally {
        this.scanning = null;
      }
    })();
    return this.scanning;
  },
  view() {
    return this.list.map((a) => ({ id: a.id, name: a.name, kind: a.kind, path: a.path ?? "", keywords: a.keywords ?? "" }));
  },
  saveIconsSoon: null,
  async icon(id) {
    if (this.icons.has(id)) return this.icons.get(id);
    const a = this.byId.get(id);
    if (!a) return "";
    let url = "";
    if (a.logo) url = logoURL(a.logo);
    else if (a.iconFile) url = iconFileURL(a.iconFile);
    else if (a.target && /\.exe$/i.test(a.target) && fs.existsSync(a.target)) url = await fileIconURL(a.target);
    if (!url && a.path) url = await fileIconURL(a.path);
    this.icons.set(id, url);
    clearTimeout(this.saveIconsSoon);
    this.saveIconsSoon = setTimeout(() => {
      const keep = Object.fromEntries([...this.icons].filter(([k, v]) => v && this.byId.has(k)));
      try { fs.writeFileSync(userFile("app-icons.json"), JSON.stringify(keep)); } catch { /* next time */ }
    }, 2000);
    return url;
  },
};

function logoURL(file) {
  try {
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return "";
    const { width } = img.getSize();
    return (width > 64 ? img.resize({ width: 64, quality: "best" }) : img).toDataURL();
  } catch { return ""; }
}
function iconFileURL(file) {
  try {
    if (file.endsWith(".svg")) return "data:image/svg+xml;base64," + fs.readFileSync(file).toString("base64");
    return logoURL(file);
  } catch { return ""; }
}

function walk(dir, exts, depth = 4, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0 && !(MAC && e.name.endsWith(".app"))) walk(p, exts, depth - 1, out);
      else if (MAC && e.name.endsWith(".app") && exts.includes(".app")) out.push(p);
    } else if (exts.includes(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

const NOT_AN_APP = /\b(uninstall|uninstaller|deinstall|désinstaller|desinstalar|remove|readme|read me|release notes|license|licence|help|documentation|manual|website|web site|changelog)\b/i;
const DOC_EXT = new Set([".chm", ".txt", ".pdf", ".html", ".htm", ".url", ".rtf", ".md", ".hlp", ".ini", ".log", ".xml"]);

async function scanWindows() {
  const roots = [
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
    path.join(process.env.APPDATA || app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs"),
  ];
  const byName = new Map();
  for (const lnk of roots.flatMap((r) => walk(r, [".lnk"]))) {
    const name = path.basename(lnk, ".lnk");
    if (NOT_AN_APP.test(name)) continue;
    let target = "";
    try { target = shell.readShortcutLink(lnk).target || ""; } catch { /* an installer shortcut: still an app */ }
    if (target && DOC_EXT.has(path.extname(target).toLowerCase())) continue;
    const key = fold(name);
    if (!byName.has(key)) byName.set(key, { id: "lnk:" + lnk, name, kind: "app", path: lnk, target });
  }
  const out = await powershell("Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress");
  let start = [];
  try { start = [].concat(JSON.parse(out || "[]") || []); } catch { start = []; }
  const families = new Map();
  const list = [...byName.values()];
  for (const s of start) {
    const name = String(s?.Name ?? "").trim();
    const aumid = String(s?.AppID ?? "").trim();
    if (!name || !aumid || NOT_AN_APP.test(name)) continue;
    const known = byName.get(fold(name));
    if (known) { known.aumid = aumid; continue; }
    if (/^https?:|^[a-z]+:\/\//i.test(aumid) || DOC_EXT.has(path.extname(aumid).toLowerCase())) continue;
    const entry = { id: "aumid:" + aumid, name, kind: "app", aumid };
    if (aumid.includes("!")) families.set(aumid.split("!")[0], null);
    list.push(entry);
  }
  if (families.size) {
    const pk = await powershell("Get-AppxPackage | Select-Object PackageFamilyName, InstallLocation | ConvertTo-Json -Compress");
    let pkgs = [];
    try { pkgs = [].concat(JSON.parse(pk || "[]") || []); } catch { pkgs = []; }
    for (const p of pkgs) if (families.has(p?.PackageFamilyName)) families.set(p.PackageFamilyName, p.InstallLocation);
    for (const a of list) {
      if (!a.aumid?.includes("!") || a.path) continue;
      const [family, appId] = a.aumid.split("!");
      const dir = families.get(family);
      if (!dir) continue;
      a.installDir = dir;
      a.logo = storeLogo(dir, appId);
    }
  }
  return list;
}

function storeLogo(dir, appId) {
  let xml;
  try { xml = fs.readFileSync(path.join(dir, "AppxManifest.xml"), "utf8"); } catch { return undefined; }
  const block = new RegExp(`<Application[^>]*\\bId="${appId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[\\s\\S]*?</Application>`, "i").exec(xml)?.[0] ?? xml;
  const rel = /Square44x44Logo="([^"]+)"/.exec(block)?.[1] ?? /Square150x150Logo="([^"]+)"/.exec(block)?.[1] ?? /\bLogo="([^"]+)"/.exec(block)?.[1];
  if (!rel) return undefined;
  const full = path.join(dir, rel);
  if (fs.existsSync(full)) return full;
  const folder = path.dirname(full);
  const base = path.basename(full, path.extname(full)).toLowerCase();
  let names = [];
  try { names = fs.readdirSync(folder).filter((n) => n.toLowerCase().startsWith(base + ".") && n.toLowerCase().endsWith(".png")); } catch { return undefined; }
  const score = (n) => {
    const l = n.toLowerCase();
    if (l.includes("contrast") || l.includes("lightunplated")) return -1;
    let s = 0;
    if (l.includes("altform-unplated")) s += 4;
    if (l.includes("targetsize-48")) s += 3;
    else if (l.includes("targetsize-64") || l.includes("targetsize-32")) s += 2;
    else if (l.includes("scale-200")) s += 1;
    return s;
  };
  names.sort((a, b) => score(b) - score(a));
  return names.length && score(names[0]) >= 0 ? path.join(folder, names[0]) : undefined;
}

async function scanMac() {
  const roots = ["/Applications", "/System/Applications", path.join(app.getPath("home"), "Applications"), "/System/Library/CoreServices/Applications"];
  const seen = new Set();
  const list = [];
  for (const p of roots.flatMap((r) => walk(r, [".app"], 2))) {
    const a = platform.macAppFromInfo(p, readInfoPlist(p));
    if (!a) continue;
    const key = a.bundleId || fold(a.name);
    if (seen.has(key) || seen.has(fold(a.name))) continue;
    seen.add(key);
    seen.add(fold(a.name));
    list.push({ id: "mac:" + p, name: a.name, kind: "app", path: p, keywords: a.keywords });
  }
  return list;
}

function readInfoPlist(bundle) {
  const file = path.join(bundle, "Contents", "Info.plist");
  let buf;
  try { buf = fs.readFileSync(file); } catch { return null; }
  const info = platform.parsePlist(buf);
  if (info) return info;
  try {
    const r = spawnSync("plutil", ["-convert", "xml1", "-o", "-", file], { encoding: "utf8", timeout: 5000 });
    return r.status === 0 ? platform.parsePlist(r.stdout) : null;
  } catch { return null; }
}

function desktopDirs() {
  const home = app.getPath("home");
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const dataDirs = (process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":").filter(Boolean);
  return [dataHome, ...dataDirs, "/var/lib/flatpak/exports/share", path.join(dataHome, "flatpak", "exports", "share"), "/var/lib/snapd/desktop"]
    .map((d) => path.join(d, "applications"));
}
function readDesktop(file) {
  try { return platform.parseDesktopEntry(fs.readFileSync(file, "utf8")); } catch { return null; }
}
function linuxIcon(name) {
  if (!name) return undefined;
  if (path.isAbsolute(name)) return fs.existsSync(name) ? name : undefined;
  const home = app.getPath("home");
  const bases = [path.join(home, ".local", "share", "icons"), path.join(home, ".icons"), "/usr/share/icons", "/usr/local/share/icons"];
  const themes = ["hicolor", "Adwaita", "breeze", "Papirus", "Yaru"];
  for (const base of bases) for (const theme of themes) {
    for (const size of ["256x256", "128x128", "96x96", "64x64", "48x48", "scalable"]) {
      for (const ext of [".png", ".svg"]) {
        const p = path.join(base, theme, size, "apps", name + ext);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  for (const ext of [".png", ".svg", ".xpm"]) {
    const p = path.join("/usr/share/pixmaps", name + ext);
    if (fs.existsSync(p) && ext !== ".xpm") return p;
  }
  return undefined;
}
async function scanLinux() {
  const locale = app.getLocale() || "en";
  const desktops = String(process.env.XDG_CURRENT_DESKTOP || "").split(":").filter(Boolean);
  const exists = (cmd) => (path.isAbsolute(cmd) ? fs.existsSync(cmd) : which(cmd));
  const seen = new Set();
  const list = [];
  for (const dir of desktopDirs()) {
    for (const file of walk(dir, [".desktop"], 2)) {
      const id = path.relative(dir, file).replace(/[\\/]/g, "-");
      if (seen.has(id)) continue; // the first directory wins, as in the menus
      seen.add(id);
      const d = readDesktop(file);
      if (!platform.desktopEntryVisible(d, { desktops, exists })) continue;
      const name = platform.localizedKey(d, "Name", locale);
      if (!name) continue;
      list.push({
        id: "desktop:" + file, name, kind: "app", path: file, desktopId: id.replace(/\.desktop$/, ""), exec: d.Exec,
        iconFile: linuxIcon(d.Icon),
        keywords: [platform.localizedKey(d, "GenericName", locale), d.GenericName, platform.localizedKey(d, "Keywords", locale), d.Comment]
          .filter(Boolean).join(" ").replace(/;/g, " "),
        browser: /(^|;)WebBrowser(;|$)/.test(d.Categories || ""),
      });
    }
  }
  return list;
}

const { execArgs } = platform;

async function openApp(id) {
  const a = apps.byId.get(String(id));
  if (!a) throw new Error("unknown app");
  if (WIN) {
    if (a.path) {
      const err = await shell.openPath(a.path);
      if (!err) return;
    }
    if (a.aumid) return detach("explorer.exe", [`shell:AppsFolder\\${a.aumid}`]);
    throw new Error("cannot open");
  }
  if (MAC) {
    const err = await shell.openPath(a.path);
    if (err) detach("open", ["-a", a.path]);
    return;
  }
  if (LINUX) {
    if (which("gtk-launch")) return detach("gtk-launch", [a.desktopId]);
    const [cmd, ...args] = execArgs(a.exec);
    if (cmd) detach(cmd, args);
  }
}
function revealApp(id) {
  const a = apps.byId.get(String(id));
  const where = a?.path || a?.installDir;
  if (!where) throw new Error("no folder");
  if (a.path) shell.showItemInFolder(a.path);
  else shell.openPath(where);
}

let browsers = null;
async function listBrowsers() {
  if (browsers) return browsers;
  const out = [];
  if (WIN) {
    const seen = new Set();
    for (const root of ["HKCU\\SOFTWARE\\Clients\\StartMenuInternet", "HKLM\\SOFTWARE\\Clients\\StartMenuInternet", "HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet"]) {
      const text = await run("reg", ["query", root, "/s"]);
      if (!text) continue;
      const keys = new Map();
      let key = "";
      for (const line of text.split(/\r?\n/)) {
        if (/^HKEY_/.test(line)) { key = line.trim(); continue; }
        const m = /^\s+\(([^)]*)\)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/.exec(line);
        if (m && key) keys.set(key.toLowerCase(), m[2].trim());
      }
      for (const [k, name] of keys) {
        const rest = k.slice(k.indexOf("startmenuinternet\\") + 18);
        if (!rest || rest.includes("\\")) continue;
        const cmd = keys.get(`${k}\\shell\\open\\command`);
        const exe = cmd && (/^"([^"]+)"/.exec(cmd)?.[1] ?? cmd.split(" ")[0]);
        if (!exe || !fs.existsSync(exe) || seen.has(exe.toLowerCase())) continue;
        seen.add(exe.toLowerCase());
        out.push({ id: "win:" + exe, name, exe });
      }
    }
  } else if (MAC) {
    const names = ["Safari", "Google Chrome", "Firefox", "Brave Browser", "Microsoft Edge", "Arc", "Opera", "Vivaldi", "Chromium", "Orion", "Zen", "DuckDuckGo", "Firefox Developer Edition", "Google Chrome Canary"];
    for (const n of names) {
      for (const dir of ["/Applications", path.join(app.getPath("home"), "Applications")]) {
        const p = path.join(dir, n + ".app");
        if (fs.existsSync(p)) { out.push({ id: "mac:" + p, name: n.replace(/ Browser$/, ""), app: p }); break; }
      }
    }
  } else if (LINUX) {
    await apps.refresh();
    for (const a of apps.list) if (a.browser) out.push({ id: a.id, name: a.name, exec: a.exec });
  }
  browsers = out;
  return out;
}

function checkURL(url) {
  let u;
  try { u = new URL(String(url)); } catch { throw new Error("not a link"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("not a web link");
  return u.toString();
}
async function openURL(url, browserId) {
  const link = checkURL(url);
  if (!browserId) return shell.openExternal(link);
  const b = (await listBrowsers()).find((x) => x.id === browserId);
  if (!b) return shell.openExternal(link);
  if (b.exe) return detach(b.exe, [link]);
  if (b.app) return detach("open", ["-a", b.app, link]);
  if (b.exec) {
    const [cmd, ...args] = execArgs(b.exec, [link]);
    if (cmd) detach(cmd, args);
  }
}

// Off until the person turns it on. Then the clipboard is looked at every
// 0.7 s and what changed is kept, newest first, in clipboard.json (pictures
// as PNG files next to it), for as long as chosen in Settings. Nothing marked private
// by the app that copied it is kept (password managers mark passwords so).

const OS = (format) => `electron application/osclipboard;format="${format}"`;
const MAX_TEXT = 100000;

const clip = {
  timer: null,
  entries: [],
  loaded: false,
  lastSig: "",
  lastImage: "",
  ticks: 0,
  busy: false,
  saveTimer: null,

  dir() { return userFile("clipboard"); },
  file() { return userFile("clipboard.json"); },
  load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const data = JSON.parse(fs.readFileSync(this.file(), "utf8"));
      if (Array.isArray(data.entries)) this.entries = data.entries.filter((e) => e && typeof e.id === "string");
    } catch { this.entries = []; }
  },
  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        fs.writeFileSync(this.file(), JSON.stringify({ entries: this.entries }));
      } catch (e) { console.error("[clipboard] saving failed:", e); }
    }, 300);
  },
  start() {
    this.load();
    if (this.timer) return;
    this.lastSig = "";
    this.tick(true).finally(() => { this.timer = setInterval(() => this.tick(false), 700); });
  },
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    privacy.stop();
  },
  prune() {
    const kept = privacy.keep(this.entries, readPrefs());
    if (kept.length === this.entries.length) return false;
    const gone = this.entries.filter((e) => !kept.includes(e));
    this.entries = kept;
    for (const e of gone) this.dropFile(e);
    return true;
  },
  changed() {
    this.save();
    sendToLauncher("lx-clip-changed");
    onClipChanged();
  },

  async tick(prime) {
    if (this.busy) return;
    this.busy = true;
    try {
      const items = await clipboard.read();
      const item = items?.[0];
      if (!item) return;
      const types = item.types || [];
      const has = (t) => types.includes(t);
      let text = "";
      if (has("text/plain")) text = await clipboard.readText();
      const sig = types.join("|") + "\n" + text;
      // A picture alone looks the same from outside: look at its bytes now and then.
      const imageOnly = !text && has("image/png") && !has("text/uri-list");
      this.ticks++;
      if (this.ticks % 500 === 0 && this.prune()) this.changed();
      if (sig === this.lastSig && !(imageOnly && this.ticks % 4 === 0)) return;
      const firstLook = sig !== this.lastSig;
      this.lastSig = sig;
      if (prime) {
        if (imageOnly) {
          const blob = await item.getType("image/png").catch(() => null);
          if (blob) this.lastImage = hash(Buffer.from(await blob.arrayBuffer()));
        }
        return;
      }
      if (await isPrivate(item, types)) return;
      if (privacy.paused() || await privacy.fromIgnoredApp(readPrefs().clipIgnore)) return;
      if (has("text/uri-list")) {
        const blob = await item.getType("text/uri-list").catch(() => null);
        const files = blob ? (await blob.text()).split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith("file:")).map((u) => { try { return fileURLToPath(u); } catch { return ""; } }).filter(Boolean) : [];
        if (files.length) return this.add({ kind: "files", files, key: "f:" + files.join("\n") });
      }
      if (text.trim()) {
        const t = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
        return this.add({ kind: "text", text: t, key: "t:" + hash(t) });
      }
      if (has("image/png")) {
        const blob = await item.getType("image/png").catch(() => null);
        if (!blob) return;
        const buf = Buffer.from(await blob.arrayBuffer());
        const h = hash(buf);
        if (h === this.lastImage) return;
        this.lastImage = h;
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) return;
        fs.mkdirSync(this.dir(), { recursive: true });
        const file = path.join(this.dir(), h + ".png");
        if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
        const { width, height } = img.getSize();
        return this.add({ kind: "image", image: h + ".png", width, height, bytes: buf.length, key: "i:" + h });
      }
    } catch (e) {
      // The clipboard can be held by another app for a moment: look next time.
    } finally {
      this.busy = false;
    }
  },

  add(e) {
    const now = Date.now();
    const old = this.entries.findIndex((x) => x.key === e.key);
    if (old === 0) { this.entries[0].at = now; return this.changed(); }
    let pinned = false;
    if (old > 0) { pinned = this.entries[old].pinned; this.entries.splice(old, 1); }
    this.entries.unshift({ id: crypto.randomUUID(), at: now, pinned, ...e });
    this.prune();
    this.changed();
  },
  dropFile(e) {
    if (e.kind !== "image" || this.entries.some((x) => x !== e && x.image === e.image)) return;
    fs.rmSync(path.join(this.dir(), e.image), { force: true });
  },
  get(id) { return this.entries.find((x) => x.id === id); },
  view() {
    this.load();
    return this.entries.map((e) => ({
      id: e.id, at: e.at, pinned: !!e.pinned, kind: e.kind, text: e.kind === "text" ? e.text : undefined,
      files: e.kind === "files" ? e.files : undefined, width: e.width, height: e.height, bytes: e.bytes,
    }));
  },
  thumb(id, size) {
    const e = this.get(id);
    if (!e || e.kind !== "image") return "";
    try {
      const img = nativeImage.createFromPath(path.join(this.dir(), e.image));
      const { width } = img.getSize();
      const w = Math.max(16, Math.min(Number(size) || 96, 1200));
      return (width > w ? img.resize({ width: w, quality: "good" }) : img).toDataURL();
    } catch { return ""; }
  },
  async restore(id) {
    const e = this.get(id);
    if (!e) throw new Error("gone");
    if (e.kind === "text") await clipboard.writeText(e.text);
    else if (e.kind === "image") {
      const buf = fs.readFileSync(path.join(this.dir(), e.image));
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([buf], { type: "image/png" }) })]);
    } else if (e.kind === "files") {
      const uris = e.files.map((f) => pathToFileURL(f).toString()).join("\r\n");
      await clipboard.write([new ClipboardItem({ "text/uri-list": uris, "text/plain": e.files.join("\n") })]).catch(() => clipboard.writeText(e.files.join("\n")));
    }
  },
  pin(id, on) {
    const e = this.get(id);
    if (e) { e.pinned = !!on; this.changed(); }
  },
  remove(id) {
    const i = this.entries.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [e] = this.entries.splice(i, 1);
    this.dropFile(e);
    this.changed();
  },
  clear() {
    const keep = this.entries.filter((e) => e.pinned);
    for (const e of this.entries) if (!e.pinned) this.dropFile(e);
    this.entries = keep;
    this.changed();
  },
};

const hash = (data) => crypto.createHash("sha1").update(data).digest("hex").slice(0, 20);

/**
 * True when the app that copied asked histories not to keep it (password
 * managers do). The markers are raw system formats: they are looked for among
 * the item's types and asked for directly, as a platform may not list them.
 */
async function isPrivate(item, types) {
  const all = [...types];
  for (const t of platform.privateTypes(process.platform)) {
    if (all.includes(t)) continue;
    try { if (await clipboard.has(t)) all.push(t); } catch { /* not a format this system knows */ }
  }
  return platform.isConcealed(all, process.platform, async (t) => (await item.getType(t)).arrayBuffer());
}

let helper = null;
// Windows: a small PowerShell kept running, so a paste does not wait for one
// to start. It only ever presses Ctrl+V.
const WIN_HELPER = `
$sig = '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);'
$k = Add-Type -MemberDefinition $sig -Name Keys -Namespace TansuPaste -PassThru
[Console]::Out.WriteLine("ready")
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line -eq "paste") {
    foreach ($m in 0x10, 0x12, 0x5B, 0x5C) { $k::keybd_event($m, 0, 2, [UIntPtr]::Zero) }
    $k::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
    $k::keybd_event(0x56, 0, 0, [UIntPtr]::Zero)
    $k::keybd_event(0x56, 0, 2, [UIntPtr]::Zero)
    $k::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
    [Console]::Out.WriteLine("done")
  }
}`;
function winHelper() {
  if (helper && !helper.proc.killed && helper.proc.exitCode === null) return helper;
  const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand",
    Buffer.from(WIN_HELPER, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const h = { proc, ready: null, waiters: [] };
  let buf = "";
  h.ready = new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 8000);
    proc.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line === "ready") { clearTimeout(t); resolve(true); }
        else if (line === "done") h.waiters.shift()?.(true);
      }
    });
    proc.on("exit", () => { clearTimeout(t); resolve(false); for (const w of h.waiters.splice(0)) w(false); });
    proc.on("error", () => resolve(false));
  });
  app.once("will-quit", () => { try { proc.kill(); } catch { /* gone */ } });
  helper = h;
  return h;
}
function warmPaste() {
  if (WIN) winHelper();
}

async function pasteIntoFront() {
  const l = getLauncher();
  if (WIN) {
    const h = winHelper();
    l?.hide();
    if (!(await h.ready)) return "copied";
    await delay(140);
    const done = new Promise((resolve) => { h.waiters.push(resolve); setTimeout(() => resolve(false), 2000); });
    h.proc.stdin.write("paste\n");
    return (await done) ? "pasted" : "copied";
  }
  if (MAC) {
    if (!systemPreferences.isTrustedAccessibilityClient(false)) {
      systemPreferences.isTrustedAccessibilityClient(true);
      return "permission";
    }
    // Hiding the whole app gives the keyboard back to the app before it,
    // unless the main window is open.
    const main = getMain();
    if (main?.isVisible()) l?.hide(); else app.hide();
    await delay(180);
    const out = await new Promise((resolve) => execFile("osascript", ["-e", 'tell application "System Events" to keystroke "v" using command down'],
      (err) => resolve(err ? String(err.message) : "")));
    if (!out) return "pasted";
    // -1719 / 1002: no Accessibility; -1743: Automation of System Events refused.
    return /not allowed|not authori[sz]ed|1002|-1719|-1743|assistive/i.test(out) ? "permission" : "copied";
  }
  if (LINUX) {
    l?.hide();
    // X11: xdotool. Wayland: wtype where the compositor allows it; GNOME
    // allows no program to type, so there the text is only copied.
    const cmd = platform.linuxPasteCommand();
    if (!cmd) return "copied";
    await delay(160);
    const ok = await new Promise((resolve) => execFile(cmd[0], cmd.slice(1), (err) => resolve(!err)));
    return ok ? "pasted" : "copied";
  }
  return "copied";
}

function register({ handle, BAR, launcher, main, onClipChanged: clipHook }) {
  getLauncher = launcher;
  getMain = main;
  if (clipHook) onClipChanged = clipHook;

  handle("lx-prefs", BAR, () => ({ ...readPrefs(), engines: WEB_ENGINES, languages: systemLanguages(), pausedUntil: privacy.pausedTill() }));
  handle("lx-set-prefs", BAR, (_e, patch) => writePrefs(patch));

  handle("lx-apps", BAR, () => {
    apps.load();
    apps.refresh().catch(() => {});
    return apps.view();
  });
  handle("lx-app-icons", BAR, async (_e, ids) => {
    const out = {};
    for (const id of [].concat(ids || []).slice(0, 60)) out[id] = await apps.icon(String(id));
    return out;
  });
  handle("lx-open-app", BAR, (_e, id) => openApp(id));
  handle("lx-reveal-app", BAR, (_e, id) => revealApp(id));

  handle("lx-browsers", BAR, async () => (await listBrowsers()).map((b) => ({ id: b.id, name: b.name })));
  handle("lx-open-url", BAR, (_e, url, browserId) => openURL(url, browserId ? String(browserId) : ""));

  handle("lx-copy", BAR, (_e, text) => clipboard.writeText(String(text ?? "")));
  handle("lx-paste", BAR, async (_e, what) => {
    if (typeof what?.clip === "string") await clip.restore(what.clip);
    else await clipboard.writeText(String(what?.text ?? ""));
    return pasteIntoFront();
  });
  handle("lx-warm-paste", BAR, () => warmPaste());

  handle("lx-clip-list", BAR, () => (readPrefs().clipboard ? clip.view() : []));
  handle("lx-clip-thumb", BAR, (_e, id, size) => clip.thumb(String(id), size));
  handle("lx-clip-copy", BAR, (_e, id) => clip.restore(String(id)));
  handle("lx-clip-pin", BAR, (_e, id, on) => clip.pin(String(id), on));
  handle("lx-clip-delete", BAR, (_e, id) => clip.remove(String(id)));
  handle("lx-clip-clear", BAR, () => clip.clear());
  handle("lx-clip-pause", BAR, (_e, minutes) => privacy.pause(Number(minutes) || 0));
  handle("lx-clip-import", BAR, (_e, list) => {
    clip.load();
    const have = new Set(clip.entries.map((e) => e.key));
    for (const e of [].concat(list || []).slice(0, 1000)) {
      if (typeof e?.text !== "string" || !e.text) continue;
      const text = e.text.slice(0, MAX_TEXT);
      const key = "t:" + hash(text);
      if (have.has(key)) continue;
      have.add(key);
      clip.entries.push({ id: crypto.randomUUID(), at: Number(e.at) || Date.now(), pinned: !!e.pinned, kind: "text", text, key });
    }
    clip.entries.sort((a, b) => b.at - a.at);
    clip.prune();
    clip.changed();
  });

  app.whenReady().then(() => {
    if (readPrefs().clipboard) clip.start();
    setTimeout(() => { apps.load(); apps.refresh().catch(() => {}); }, 4000);
  });
  app.on("will-quit", () => clip.stop());

  // Development aid, with TANSU_SHOT_LAUNCHER (see launcherShot in main.cjs):
  // TANSU_SHOT_JS runs in the launcher once the query is typed.
  if (process.env.TANSU_SHOT_LAUNCHER && process.env.TANSU_SHOT_JS) {
    app.on("browser-window-created", (_e, w) => {
      setTimeout(() => {
        if (w !== getLauncher()) return;
        w.webContents.once("did-finish-load", () => {
          setTimeout(() => w.webContents.executeJavaScript(process.env.TANSU_SHOT_JS).catch(() => {}),
            Number(process.env.TANSU_SHOT_DELAY || 4000) + 1200);
        });
      }, 0);
    });
  }
}

module.exports = { register, execArgs, apps, isPrivate };
