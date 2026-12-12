// Development aid, off unless TANSU_REC is set: records the website's videos
// by driving the app with scripted steps, never by filming the screen.
//
//   TANSU_REC=<script.json>  turns this on; the app quits when the script ends
//   TANSU_DATA=<dir>         demo data only (required)
//
// The script is { "out": "<dir>", "steps": [...] }; optional "size": [w, h] (CSS
// pixels) and "scale" override the window's normal size and scaling.
// Steps run in order:
//   { "wait": ms }                         pause (frames keep coming while recording)
//   { "rec": "main" | "launcher" | "off" } start or stop capturing that window
//   { "type": "text", "into": "main" | "launcher", "ms": 70 }  type into the search box
//   { "clear": "main" | "launcher" }       empty the search box
//   { "js": "code", "into": "main" | "launcher" }  run code in that page
//   { "key": "ArrowDown", "into": ... }    send a key press
//   { "launcher": "show" | "hide" }        show the quick bar (in front, not focused)
//   { "shot": "<png>", "into": ... }       save one still of that window
// Frames go to <out>/<window>-NNNNN.jpg (.png for the quick bar) with their times in <out>/frames.json;
// ffmpeg turns them into a video afterwards (see docs/site-capture.md).

const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.error("[rec]", ...a);

function attach() {
  if (!process.env.TANSU_DATA) throw new Error("TANSU_REC needs TANSU_DATA (demo data)");
  // The window opens as it normally does (maximized on a first start, at the
  // display's own scaling) and is captured at its native pixels, 1:1.
  // "scale" in the script forces another device scale factor (not for the website).
  try {
    const scale = Number(JSON.parse(fs.readFileSync(process.env.TANSU_REC, "utf8")).scale);
    if (scale) app.commandLine.appendSwitch("force-device-scale-factor", String(scale));
  } catch { /* run() reports a bad script */ }
  return { run };
}

async function run({ getWin, getLauncher }) {
  const script = JSON.parse(fs.readFileSync(process.env.TANSU_REC, "utf8"));
  const out = script.out;
  fs.mkdirSync(out, { recursive: true });
  const frames = [];
  let target = null;
  let t0 = 0;

  const win = getWin();
  if (script.size) { win.unmaximize(); win.setContentSize(...script.size); win.center(); }
  win.webContents.setBackgroundThrottling(false);
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once("did-finish-load", r));
  await delay(script.settle ?? 6000);
  if (script.size) { win.unmaximize(); win.setContentSize(...script.size); } // a saved size may have been applied meanwhile
  await delay(500);

  const wc = (into) => (into === "launcher" ? getLauncher() : getWin()).webContents;
  const setQuery = (into, v) => wc(into).executeJavaScript(
    `(() => { const q = document.getElementById("q"); q.value = ${JSON.stringify(v)}; q.dispatchEvent(new Event("input", { bubbles: true })); })()`);

  // Capture loop: as close to 30 fps as capturePage allows; real times are kept.
  let busy = false;
  const timer = setInterval(async () => {
    if (!target || busy) return;
    busy = true;
    try {
      const bw = target === "launcher" ? getLauncher() : getWin();
      const img = await bw.webContents.capturePage();
      // The quick bar is translucent: PNG keeps its alpha. The window is opaque: JPEG is faster.
      const png = target === "launcher";
      const name = `${target}-${String(frames.length).padStart(5, "0")}.${png ? "png" : "jpg"}`;
      fs.writeFileSync(path.join(out, name), png ? img.toPNG() : img.toJPEG(92));
      frames.push({ name, t: Date.now() - t0, window: target, bounds: bw.getBounds() });
    } catch (e) { log(e.message); }
    busy = false;
  }, 33);

  for (const s of script.steps) {
    if (s.wait) await delay(s.wait);
    else if (s.rec) { if (!t0) t0 = Date.now(); target = s.rec === "off" ? null : s.rec; }
    else if (s.clear) await setQuery(s.clear, "");
    else if (s.type !== undefined) {
      for (let i = 1; i <= s.type.length; i++) { await setQuery(s.into || "main", s.type.slice(0, i)); await delay(s.ms ?? 70); }
    }
    else if (s.js) await wc(s.into).executeJavaScript(s.js);
    else if (s.key) {
      const c = wc(s.into);
      c.sendInputEvent({ type: "keyDown", keyCode: s.key });
      c.sendInputEvent({ type: "keyUp", keyCode: s.key });
    }
    else if (s.launcher === "show") {
      const l = getLauncher();
      if (l.webContents.isLoading()) await new Promise((r) => l.webContents.once("did-finish-load", r));
      l.webContents.setBackgroundThrottling(false);
      l.showInactive();
      l.webContents.send("launcher-shown");
      await delay(300);
    }
    else if (s.launcher === "hide") getLauncher().hide();
    else if (s.shot) fs.writeFileSync(s.shot, (await wc(s.into).capturePage()).toPNG());
  }
  target = null;
  clearInterval(timer);
  while (busy) await delay(20);
  fs.writeFileSync(path.join(out, "frames.json"), JSON.stringify({ frames }, null, 1));
  log(`${frames.length} frames in ${out}`);
  app.exit(0);
}

module.exports = { attach };
