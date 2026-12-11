// Writes public/emoji-art/*.webp, the emoji pictures the launcher shows on
// Windows and Linux, from Microsoft's Fluent Emoji 3D set (MIT licence,
// https://github.com/microsoft/fluentui-emoji), and src/emoji/art.json, the
// list of emoji that have a picture. macOS keeps its own emoji font.
//
//   node scripts/emoji-art.mjs [path to a fluentui-emoji checkout]
//
// Without a path, the 3D pictures of the pinned commit below are fetched
// (sparse checkout, about 220 MB) into node_modules/.cache/fluentui-emoji.
// Each 256 px picture becomes a 64 px WebP (shown at 28 px: sharp on 2x
// screens). Chromium does the resizing and encoding, so the script re-runs
// itself in Electron; nothing else is needed.
//
// Run after scripts/emoji-data.mjs, which lists the emoji (src/emoji/base.json).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "https://github.com/microsoft/fluentui-emoji.git";
const COMMIT = "1ffb34c752ecf5d402f04cfb4b392c77f57c54bc";
const SIZE = 64;
const QUALITY = 0.82;
const out = path.join(root, "public", "emoji-art");
const manifest = path.join(root, "src", "emoji", "art.json");

if (!process.versions.electron) {
  const src = path.resolve(process.argv[2] ?? fetchFluent());
  if (!fs.existsSync(path.join(src, "assets"))) throw new Error(`no assets folder in ${src}`);
  const licence = fs.readFileSync(path.join(src, "LICENSE"), "utf8");
  if (!/MIT License/.test(licence)) throw new Error("fluentui-emoji: the licence is no longer MIT; check it before use");
  // Electron must start as itself, not as Node, whatever started this script.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(require("electron"), [fileURLToPath(import.meta.url), src], { stdio: "inherit", env });
  process.exit(r.status ?? 1);
}

function fetchFluent() {
  const dir = path.join(root, "node_modules", ".cache", "fluentui-emoji");
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "inherit" });
  if (!fs.existsSync(path.join(dir, ".git"))) {
    fs.mkdirSync(dir, { recursive: true });
    git("init", "-q");
    git("remote", "add", "origin", REPO);
    git("config", "core.sparseCheckout", "true");
    fs.writeFileSync(path.join(dir, ".git", "info", "sparse-checkout"), "/LICENSE\n/assets/*/metadata.json\n/assets/*/3D/*\n/assets/*/*/3D/*\n");
  }
  git("fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", COMMIT);
  git("checkout", "-q", COMMIT);
  return dir;
}

const keyOf = (cps) => cps.filter((c) => c !== 0xfe0f).map((c) => c.toString(16)).join("-");
const keyOfEmoji = (e) => keyOf(Array.from(e, (c) => c.codePointAt(0)));
const keyOfHex = (h) => keyOf(h.trim().split(/\s+/).map((x) => parseInt(x, 16)));

const TONE_DIRS = ["Default", "Light", "Medium-Light", "Medium", "Medium-Dark", "Dark"];

function indexFluent(src) {
  const pics = new Map();
  const png = (dir) => {
    try { return fs.readdirSync(dir).filter((f) => f.endsWith(".png")).map((f) => path.join(dir, f))[0]; } catch { return undefined; }
  };
  for (const name of fs.readdirSync(path.join(src, "assets"))) {
    const dir = path.join(src, "assets", name);
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, "metadata.json"), "utf8")); } catch { continue; }
    if (Array.isArray(meta.unicodeSkintones) && meta.unicodeSkintones.length === TONE_DIRS.length) {
      meta.unicodeSkintones.forEach((u, i) => {
        const f = png(path.join(dir, TONE_DIRS[i], "3D"));
        if (f) pics.set(keyOfHex(u), f);
      });
    }
    const f = png(path.join(dir, "3D")) ?? png(path.join(dir, "Default", "3D"));
    if (f && meta.unicode && !pics.has(keyOfHex(meta.unicode))) pics.set(keyOfHex(meta.unicode), f);
  }
  return pics;
}

async function convert(list, size, quality) {
  const res = [];
  for (const b64 of list) {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob, { resizeWidth: size, resizeHeight: size, resizeQuality: "high" });
    const c = new OffscreenCanvas(size, size);
    c.getContext("2d").drawImage(bmp, 0, 0);
    const webp = await c.convertToBlob({ type: "image/webp", quality });
    const bytes = new Uint8Array(await webp.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    res.push(btoa(s));
  }
  return res;
}

const { app, BrowserWindow } = require("electron");
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  try {
    const src = process.argv[process.argv.length - 1];
    const pics = indexFluent(src);
    const base = JSON.parse(fs.readFileSync(path.join(root, "src", "emoji", "base.json"), "utf8"));
    const wanted = new Set();
    for (const [e, , , tones] of base) {
      wanted.add(keyOfEmoji(e));
      for (const t of tones || []) wanted.add(keyOfEmoji(t));
    }
    const todo = [...wanted].filter((k) => pics.has(k)).sort();
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await win.loadURL("about:blank");
    let bytes = 0;
    for (let i = 0; i < todo.length; i += 40) {
      const batch = todo.slice(i, i + 40);
      const input = batch.map((k) => fs.readFileSync(pics.get(k)).toString("base64"));
      const webps = await win.webContents.executeJavaScript(`(${convert})(${JSON.stringify(input)}, ${SIZE}, ${QUALITY})`);
      batch.forEach((k, j) => {
        const buf = Buffer.from(webps[j], "base64");
        bytes += buf.length;
        fs.writeFileSync(path.join(out, `${k}.webp`), buf);
      });
      process.stdout.write(`\r${Math.min(i + 40, todo.length)} / ${todo.length}`);
    }
    fs.copyFileSync(path.join(src, "LICENSE"), path.join(out, "LICENSE.txt"));
    fs.writeFileSync(manifest, JSON.stringify(todo));
    const missing = [...wanted].filter((k) => !pics.has(k));
    console.log(`\n${todo.length} pictures, ${(bytes / 1048576).toFixed(1)} MB; ${missing.length} emoji without one (drawn by the system font)`);
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
