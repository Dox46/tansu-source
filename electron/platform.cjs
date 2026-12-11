// Platform details that need no Electron: reading .desktop files and
// Info.plist, splitting Exec lines, spotting private clipboard content,
// finding programs on PATH, and how updates can be installed. Kept apart so
// that `node --test test/platform.test.cjs` checks them on every system (see test/platform.test.cjs).

const fs = require("node:fs");
const path = require("node:path");

function unescapeDesktopValue(v) {
  return v.replace(/\\(.)/g, (m, c) => ({ s: " ", n: "\n", t: "\t", r: "\r", "\\": "\\", ";": "\\;" }[c] ?? m));
}

function parseDesktopEntry(text) {
  const out = {};
  let inEntry = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) { inEntry = line === "[Desktop Entry]"; continue; }
    if (!inEntry) continue;
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    if (!(key in out)) out[key] = unescapeDesktopValue(line.slice(i + 1).trim());
  }
  return out;
}

const listOf = (v) => String(v || "").split(";").map((s) => s.trim()).filter(Boolean);

function desktopEntryVisible(d, { desktops = [], exists = () => true } = {}) {
  if (!d || d.Type !== "Application" || !d.Exec) return false;
  if (d.NoDisplay === "true" || d.Hidden === "true") return false;
  const here = desktops.map((s) => s.toLowerCase());
  const only = listOf(d.OnlyShowIn).map((s) => s.toLowerCase());
  if (only.length && !only.some((s) => here.includes(s))) return false;
  const not = listOf(d.NotShowIn).map((s) => s.toLowerCase());
  if (not.some((s) => here.includes(s))) return false;
  if (d.TryExec && !exists(d.TryExec)) return false;
  return true;
}

function localizedKey(d, key, locale) {
  const lang = String(locale || "en").replace("-", "_");
  const base = lang.split(/[_.@]/)[0];
  return d[`${key}[${lang}]`] || d[`${key}[${base}]`] || d[key] || "";
}

function execArgs(exec, extra = []) {
  const parts = [];
  let cur = "", q = false, any = false;
  for (let i = 0; i < exec.length; i++) {
    const ch = exec[i];
    if (ch === '"') { q = !q; any = true; continue; }
    if (ch === "\\" && q && i + 1 < exec.length) { cur += exec[++i]; continue; }
    if ((ch === " " || ch === "\t") && !q) { if (cur || any) parts.push(cur); cur = ""; any = false; continue; }
    cur += ch;
  }
  if (cur || any) parts.push(cur);
  const out = [];
  let placed = false;
  for (const p of parts) {
    if (/^%[uUfF]$/.test(p)) { if (!placed) { out.push(...extra); placed = true; } continue; }
    if (/^%[a-zA-Z]$/.test(p)) continue;
    // A field code inside a word ("--file=%f") is removed too.
    out.push(p.replace(/%(%|[a-zA-Z])/g, (_m, c) => (c === "%" ? "%" : "")));
  }
  if (!placed) out.push(...extra);
  return out;
}

function desktopExecQuote(arg) {
  const inQuotes = String(arg).replace(/(["`$\\])/g, "\\$1");
  return `"${inQuotes.replace(/\\/g, "\\\\").replace(/%/g, "%%")}"`;
}

function autostartEntry(exe, args = [], { name = "Tansu", icon = "" } = {}) {
  return [
    "[Desktop Entry]", "Type=Application", `Name=${name}`,
    `Exec=${[exe, ...args].map((a, i) => (i === 0 ? desktopExecQuote(a) : /^[\w=.,:/+-]+$/.test(a) ? a : desktopExecQuote(a))).join(" ")}`,
    ...(icon ? [`Icon=${icon}`] : []),
    "Terminal=false", "X-GNOME-Autostart-enabled=true", "NoDisplay=false", "",
  ].join("\n");
}

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENTITIES[e] ?? m);

function parsePlist(text) {
  const s = Buffer.isBuffer(text) ? text.toString("utf8") : String(text);
  if (s.startsWith("bplist")) return null;
  const re = /<(\/?)(dict|array|key|string|integer|real|true|false|date|data)\s*(\/?)>|<\/plist>/g;
  const stack = [];
  let root;
  let key = null;
  let start = 0;
  const put = (v) => {
    const top = stack[stack.length - 1];
    if (!top) { root = v; return; }
    if (Array.isArray(top)) top.push(v);
    else if (key !== null) { top[key] = v; key = null; }
  };
  for (let m; (m = re.exec(s));) {
    const [, close, tag, selfClose] = m;
    if (!tag) break;
    if (selfClose) {
      if (tag === "true" || tag === "false") put(tag === "true");
      else if (tag === "dict") put({});
      else if (tag === "array") put([]);
      else if (tag === "string") put("");
      continue;
    }
    if (!close) {
      if (tag === "dict" || tag === "array") { const v = tag === "dict" ? {} : []; put(v); stack.push(v); }
      else if (tag === "true" || tag === "false") put(tag === "true");
      else start = re.lastIndex;
      continue;
    }
    if (tag === "dict" || tag === "array") { stack.pop(); continue; }
    const body = s.slice(start, m.index);
    if (tag === "key") key = decodeXml(body);
    else if (tag === "string" || tag === "date") put(decodeXml(body));
    else if (tag === "integer") put(parseInt(body, 10));
    else if (tag === "real") put(parseFloat(body));
    else if (tag === "data") put(body.replace(/\s+/g, ""));
  }
  return root ?? null;
}

/**
 * What the launcher keeps of an app bundle, or null for one that is not
 * started by people (LSBackgroundOnly). Menu bar apps (LSUIElement) stay: they
 * are opened from the launcher like any other.
 */
function macAppFromInfo(bundlePath, info) {
  const file = path.basename(bundlePath).replace(/\.app$/i, "");
  if (!info || typeof info !== "object") return { name: file, keywords: "", bundleId: "" };
  const truthy = (v) => v === true || v === 1 || v === "1" || v === "YES" || v === "true";
  if (truthy(info.LSBackgroundOnly)) return null;
  if (info.CFBundlePackageType && info.CFBundlePackageType !== "APPL") return null;
  // Finder shows the bundle's file name; the display name helps searching.
  const names = [info.CFBundleDisplayName, info.CFBundleName].filter((n) => typeof n === "string" && n && n !== file);
  return { name: file, keywords: [...new Set(names)].join(" "), bundleId: String(info.CFBundleIdentifier || "") };
}

const osFormat = (format) => `electron application/osclipboard;format="${format}"`;

// nspasteboard.org markers (1Password, Bitwarden, KeePassXC, Keychain...),
// Windows' history opt-outs, and KDE's password hint on Linux (KeePassXC sets
// it under KDE and GNOME alike).
const PRIVATE_FORMATS = {
  darwin: ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType", "org.nspasteboard.AutoGeneratedType", "com.agilebits.onepassword"],
  win32: ["ExcludeClipboardContentFromMonitorProcessing", "Clipboard Viewer Ignore"],
  linux: ["x-kde-passwordManagerHint"],
};
// Windows: a DWORD 0 in these says "not in clipboard history" / "not to the cloud".
const ZERO_MEANS_PRIVATE = { win32: ["CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"] };

function privateTypes(platform) {
  return (PRIVATE_FORMATS[platform] || []).flatMap((f) => [f, osFormat(f)]);
}

async function isConcealed(types, platform, bytesOf = async () => null) {
  const list = (types || []).map(String);
  const lower = new Set(list.map((t) => t.toLowerCase()));
  if (privateTypes(platform).some((t) => lower.has(t.toLowerCase()))) return true;
  for (const f of ZERO_MEANS_PRIVATE[platform] || []) {
    const t = list.find((x) => x === f || x === osFormat(f));
    if (!t) continue;
    let b;
    try { b = await bytesOf(t); } catch { return true; }
    if (!b) return true;
    const bytes = new Uint8Array(b);
    if (bytes.length && bytes.every((x) => x === 0)) return true;
  }
  return false;
}

function findOnPath(cmd, env = process.env, platform = process.platform) {
  const exts = platform === "win32" ? (env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && (platform === "win32" || (st.mode & 0o111))) return p;
      } catch { /* not here */ }
    }
  }
  return "";
}

function linuxSession(env = process.env) {
  const t = String(env.XDG_SESSION_TYPE || "").toLowerCase();
  if (t === "wayland" || t === "x11") return t;
  if (env.WAYLAND_DISPLAY) return "wayland";
  if (env.DISPLAY) return "x11";
  return "";
}

function linuxPasteCommand(env = process.env, find = (c) => findOnPath(c, env, "linux")) {
  if (linuxSession(env) === "wayland") {
    // wtype works on wlroots compositors (Sway, Hyprland) and KDE; GNOME offers
    // no virtual keyboard, so there the text is only copied.
    if (find("wtype")) return ["wtype", "-M", "ctrl", "-k", "v", "-m", "ctrl"];
    return null;
  }
  if (find("xdotool")) return ["xdotool", "key", "--clearmodifiers", "ctrl+v"];
  return null;
}

/**
 * How Tansu updates itself on this install:
 *   "auto"   electron-updater downloads and installs (Windows NSIS, AppImage,
 *            a macOS build signed with a Developer ID);
 *   "notify" a newer version is announced, the person installs it (the .deb,
 *            which needs root, and unsigned macOS builds, which macOS refuses
 *            to replace in place);
 *   "off"    development builds.
 */
function updateMode({ platform, packaged, appImage, macSigned }) {
  if (!packaged) return "off";
  if (platform === "win32") return "auto";
  if (platform === "darwin") return macSigned ? "auto" : "notify";
  if (platform === "linux") return appImage ? "auto" : "notify";
  return "notify";
}

function macSignedFromCodesign(output) {
  const s = String(output || "");
  if (/Signature=adhoc/i.test(s)) return false;
  return /Authority=Developer ID Application/i.test(s) && !/TeamIdentifier=not set/i.test(s);
}

module.exports = {
  parseDesktopEntry, unescapeDesktopValue, desktopEntryVisible, localizedKey, execArgs, desktopExecQuote, autostartEntry,
  parsePlist, macAppFromInfo,
  osFormat, privateTypes, isConcealed,
  findOnPath, linuxSession, linuxPasteCommand, updateMode, macSignedFromCodesign,
};
