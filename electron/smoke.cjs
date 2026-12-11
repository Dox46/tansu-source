// Smoke test of the packaged app, used by CI on every system
// (scripts/smoke.mjs starts the app with these variables):
//   TANSU_SMOKE=<result.json>   turns this on; the app quits when done
//   TANSU_SMOKE_FOLDER=<dir>    a folder to index
//   TANSU_SMOKE_WORD=<word>     a word found only in one file of that folder
//   TANSU_DATA=<dir>            a separate index and settings (required)
// It checks that the engine starts and answers, that the folder is indexed
// and the word found (from the engine and from the page), that the main
// window, settings, quick bar and preview pages load without console errors,
// that the notch page loads with its bridge, and that the quick bar's apps,
// browsers and clipboard checks answer. The
// result goes to the json file; the exit code is 0 when everything passed.

const { app, BrowserWindow, clipboard, ClipboardItem } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const loaded = new Map();
const log = (...a) => console.error("[smoke]", ...a);

function attach() {
  if (!process.env.TANSU_DATA) throw new Error("TANSU_SMOKE needs TANSU_DATA (a throwaway folder)");
  app.on("web-contents-created", (_e, wc) => {
    const page = () => { try { return path.basename(new URL(wc.getURL()).pathname) || wc.getURL(); } catch { return "?"; } };
    wc.on("console-message", (...args) => {
      // Electron 35+: one event object; before: (event, level, message, line, source).
      const e = args[0];
      const level = typeof e?.level === "string" ? e.level : ["verbose", "info", "warning", "error"][args[1]] ?? "info";
      const message = typeof e?.message === "string" ? e.message : String(args[2] ?? "");
      if (level === "error") errors.push(`${page()}: ${message}`);
    });
    wc.on("preload-error", (_e2, file, err) => errors.push(`${page()}: preload ${file}: ${err?.message ?? err}`));
    wc.on("did-fail-load", (_e2, code, desc, url) => errors.push(`load failed ${url}: ${code} ${desc}`));
    wc.on("render-process-gone", (_e2, d) => errors.push(`${page()}: renderer gone (${d?.reason})`));
    wc.on("did-finish-load", () => loaded.set(page(), true));
  });
  return { run };
}

async function until(what, fn, ms) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
    await delay(500);
  }
  throw new Error(`timed out: ${what}${last ? ` (${last.message ?? last})` : ""}`);
}

const hitsFor = (r) => (Array.isArray(r) ? r : Array.isArray(r?.hits) ? r.hits : []);
const loadedPage = (w) => w && !w.isDestroyed() && !w.webContents.isLoading() && w.webContents.getURL() !== "";

async function run({ engine, getWin, getLauncher, toggleLauncher, extras, notch }) {
  const out = { platform: process.platform, arch: process.arch, version: app.getVersion(), packaged: app.isPackaged, checks: {}, info: {} };
  const check = async (name, fn) => {
    const t = Date.now();
    try {
      const v = await fn();
      out.checks[name] = { ok: true, ms: Date.now() - t, ...(v === undefined ? {} : { value: v }) };
      log("ok  ", name, v === undefined ? "" : JSON.stringify(v).slice(0, 200));
    } catch (e) {
      out.checks[name] = { ok: false, ms: Date.now() - t, error: String(e?.message ?? e) };
      log("FAIL", name, e?.message ?? e);
    }
  };
  const folder = process.env.TANSU_SMOKE_FOLDER;
  const word = process.env.TANSU_SMOKE_WORD;
  const watchdog = setTimeout(() => finish("watchdog: smoke test took more than 5 minutes"), 5 * 60 * 1000);

  async function finish(fatal) {
    clearTimeout(watchdog);
    if (fatal) out.fatal = fatal;
    out.errors = [...errors];
    out.ok = !fatal && !errors.length && Object.values(out.checks).every((c) => c.ok);
    try { fs.writeFileSync(process.env.TANSU_SMOKE, JSON.stringify(out, null, 2)); } catch (e) { log("cannot write result", e); }
    log(out.ok ? "PASSED" : "FAILED");
    engine.stop();
    setTimeout(() => app.exit(out.ok ? 0 : 1), 2000);
  }

  try {
    await check("engine answers", () => until("engine state", async () => {
      const s = await engine.call("state");
      return s && s.stats ? { files: s.stats.files ?? s.stats.docs ?? null } : null;
    }, 60000));
    if (folder && word) {
      await check("engine indexes and finds the word", async () => {
        await engine.call("add_folder", { path: folder });
        const hits = await until(`"${word}" found`, async () => {
          const found = hitsFor(await engine.call("search", { query: word, limit: 10 })).filter((h) => /notes\.txt$/.test(h.path));
          return found.length ? found : null;
        }, 120000);
        return hits.map((h) => path.basename(h.path));
      });
    }
    await check("main window loads", () => until("main window", () => loadedPage(getWin()) && getWin().webContents.getURL(), 60000).then((u) => path.basename(new URL(u).pathname)));
    const main = () => getWin().webContents;
    await check("main page bridge and settings", async () => {
      await delay(1500);
      return main().executeJavaScript(`(async () => {
        const t = window.tansu;
        if (!t) throw new Error("no window.tansu");
        const r = {
          platform: t.platform,
          info: await t.appInfo(),
          pause: await t.pausePrefs(),
          shortcut: await t.shortcut(),
          update: await t.updateState(),
          known: (await t.knownFolders()).length,
        };
        const s = document.getElementById("settings");
        if (s && typeof s.showModal === "function") { s.showModal(); await new Promise((ok) => setTimeout(ok, 1500)); r.settingsOpened = s.open; s.close(); }
        return r;
      })()`);
    });
    if (word) {
      await check("search from the page", () => main().executeJavaScript(`window.tansu.call("search", { query: ${JSON.stringify(word)}, limit: 5 })`)
        .then((r) => { const h = hitsFor(r); if (!h.length) throw new Error("no hits from the page"); return h.length; }));
    }
    await check("quick bar opens", async () => {
      toggleLauncher();
      await until("quick bar", () => loadedPage(getLauncher()), 30000);
      await delay(800);
      return getLauncher().isVisible();
    });
    const bar = () => getLauncher().webContents;
    await check("quick bar prefs and browsers", () => bar().executeJavaScript(`(async () => {
      const L = window.tansuLauncher;
      if (!L) throw new Error("no window.tansuLauncher");
      const prefs = await L.prefs();
      const browsers = await L.browsers();
      return { engines: prefs.engines.length, browsers: browsers.map((b) => b.name) };
    })()`));
    await check("installed apps listed", async () => {
      await extras.apps.refresh(true);
      const n = await bar().executeJavaScript("window.tansuLauncher.apps().then((a) => a.length)");
      out.info.appSample = extras.apps.list.slice(0, 8).map((a) => a.name);
      if (!n) throw new Error("no applications found");
      return n;
    });
    if (word) {
      await check("quick bar search", async () => {
        await bar().executeJavaScript(`(() => { const q = document.getElementById("q"); q.value = ${JSON.stringify(word)}; q.dispatchEvent(new Event("input")); })()`);
        await delay(2500);
        return bar().executeJavaScript(`document.body.innerText.includes("notes")`).then((v) => { if (!v) throw new Error("result not shown in the bar"); return v; });
      });
    }
    // Clipboard: plain text is kept, text marked concealed is not. Whether a
    // raw marker can be written here depends on the system: recorded, and
    // checked only where it could be written.
    await check("clipboard private marker", async () => {
      const marker = { darwin: "org.nspasteboard.ConcealedType", linux: "x-kde-passwordManagerHint", win32: "Clipboard Viewer Ignore" }[process.platform];
      await clipboard.writeText("smoke plain text");
      let items = await clipboard.read();
      const plain = await extras.isPrivate(items[0], items[0]?.types ?? []);
      if (plain) throw new Error("plain text taken for private");
      const raw = `electron application/osclipboard;format="${marker}"`;
      let written = false;
      for (const type of [raw, marker]) {
        try {
          await clipboard.write([new ClipboardItem({ "text/plain": "hunter2", [type]: new Blob(["secret"], { type: "text/plain" }) })]);
          items = await clipboard.read();
          written = true;
          break;
        } catch { /* this spelling is not writable here */ }
      }
      if (!written) return { markerWritable: false };
      const priv = await extras.isPrivate(items[0], items[0]?.types ?? []);
      out.info.clipboardTypes = items[0]?.types ?? [];
      await clipboard.writeText("");
      if (!priv) throw new Error(`content marked ${marker} was not taken for private (types: ${out.info.clipboardTypes.join(", ")})`);
      return { markerWritable: true, detected: priv };
    });
    await check("preview page loads", async () => {
      const peek = BrowserWindow.getAllWindows().find((w) => /peek\.html/.test(w.webContents.getURL()));
      if (peek) return true;
      const w = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true } });
      await w.loadFile(path.join(__dirname, "..", "dist", "peek.html"));
      await delay(800);
      w.destroy();
      return true;
    });
    // The notch is off by default: its page is opened for the check only.
    await check("notch page loads", () => notch.smokeCheck());
    await delay(1500);
    out.info.loaded = [...loaded.keys()];
    await finish();
  } catch (e) {
    await finish(String(e?.stack ?? e));
  }
}

module.exports = { attach };
