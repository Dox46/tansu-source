// Tansu Island: Atoll (island/, MIT), built by scripts/build-island.ps1 and
// shipped in resources/island on Windows. Tansu starts it when the switch in
// Settings > Island is on and stops it when the switch goes off or Tansu
// quits. The island also closes itself if the Tansu process that started it
// is gone (TANSU_PARENT_PID), so a crash leaves nothing behind.

const { app } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { spawn, spawnSync, execFile } = require("node:child_process");

const WIN = process.platform === "win32";
let child = null;
// Another island holds the single-instance lock (most often a separately
// installed Atoll, which shares it): Tansu Island cannot start until it is
// closed. Tansu only reports it, it never ends a program it did not start.
let blocked = false;
let prefs = { read: () => ({}), write: () => {} };

function exePath() {
  const base = app.isPackaged ? path.join(process.resourcesPath, "island") : path.join(__dirname, "..", "island", "publish");
  return path.join(base, "DynamicIsland.exe");
}
const installed = () => WIN && fs.existsSync(exePath());
const running = () => !!child && child.exitCode === null && child.signalCode === null;

function env() {
  const e = { ...process.env, TANSU_ISLAND: "1", TANSU_PARENT_PID: String(process.pid) };
  // A separate Tansu data folder (tests, TANSU_DATA) keeps the island's data in it too.
  if (process.env.TANSU_DATA) {
    e.TANSU_ISLAND_DATA = path.join(process.env.TANSU_DATA, "island");
    e.TANSU_ISLAND_LOCAL = path.join(process.env.TANSU_DATA, "island-local");
  }
  return e;
}

function run(args) {
  return spawn(exePath(), args, { env: env(), detached: false, stdio: "ignore", windowsHide: false });
}

/** Paths of the island programs running that Tansu did not start (Atoll, another Tansu's island). */
function otherIslands() {
  if (!WIN) return Promise.resolve([]);
  const ours = running() ? child.pid : -1;
  const script = "Get-CimInstance Win32_Process -Filter \"Name='DynamicIsland.exe' or Name='Atoll.exe'\" | ForEach-Object { [string]$_.ProcessId + '|' + $_.ExecutablePath + '|' + $_.CommandLine }";
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 10000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).split(/\r?\n/).map((l) => l.trim().split("|")).filter((f) => f.length >= 2 && Number(f[0]) !== ours)
        // its elevated FPS helper holds no lock
        .filter((f) => !/--fps-helper/.test(f[2] || "")).map((f) => f[1]));
    });
  });
}

/** Whether the island can start now; false while another island holds the lock. */
async function checkBlocked() {
  blocked = !running() && (await otherIslands()).length > 0;
  return blocked;
}

/**
 * Starts the island, unless another island holds the lock: then it is only
 * reported. Resolves once the island is up, or closed at once anyway.
 */
async function start(extra = []) {
  if (!installed() || running()) return;
  if (await checkBlocked()) return;
  if (running()) return;
  const c = run(extra);
  c.startedAt = Date.now();
  child = c;
  return new Promise((resolve) => {
    // A copy that finds the lock taken closes within a moment.
    const settled = setTimeout(resolve, 2500);
    c.on("error", () => { if (child === c) child = null; clearTimeout(settled); resolve(); });
    c.on("exit", () => {
      if (child === c) child = null;
      clearTimeout(settled);
      if (Date.now() - c.startedAt < 8000 && prefs.read().island) checkBlocked().then(resolve, resolve);
      else resolve();
    });
  });
}

// "--quit" from a second copy asks the running island to close the way its own
// Exit does (settings saved, tray icon removed); a copy that does not close in
// time is ended.
function stop(sync = false) {
  if (!running()) return;
  const c = child;
  if (sync) {
    child = null;
    spawnSync(exePath(), ["--quit"], { env: env(), timeout: 4000, windowsHide: true });
    const nap = new Int32Array(new SharedArrayBuffer(4));
    const until = Date.now() + 2500;
    while (Date.now() < until) {
      try { process.kill(c.pid, 0); } catch { return; }
      Atomics.wait(nap, 0, 0, 100);
    }
    try { c.kill(); } catch { /* already gone */ }
    return;
  }
  // A copy only a moment old has not set up its "--quit" listener or cleared its
  // startup marker yet; ending it then makes its next start think it crashed.
  const young = Math.max(0, (c.startedAt || 0) + 4000 - Date.now());
  setTimeout(() => {
    if (c.exitCode !== null || prefs.read().island) return;  // gone, or switched back on meanwhile
    if (child === c) child = null;
    run(["--quit"]);
    setTimeout(() => { if (c.exitCode === null) try { c.kill(); } catch { /* already gone */ } }, 5000);
  }, young);
}

function state() {
  return { supported: WIN, installed: installed(), enabled: !!prefs.read().island, running: running(), blocked: blocked && !running() };
}

function register({ handle, MAIN, readPrefs, writePrefs }) {
  prefs = { read: readPrefs, write: writePrefs };
  handle("island-state", MAIN, async () => {
    // On but not running: tell whether another island is in the way.
    if (installed() && prefs.read().island && !running()) await checkBlocked();
    return state();
  });
  handle("island-set", MAIN, async (_e, on) => {
    if (!WIN) return state();
    prefs.write({ island: !!on });
    if (on) await start();
    else { stop(); blocked = false; }
    return state();
  });
  handle("island-settings", MAIN, async () => {
    if (!installed()) return state();
    if (!prefs.read().island) prefs.write({ island: true });
    if (running()) run(["--settings"]);
    else await start(["--settings"]);
    return state();
  });
}

/** At Tansu's start: the island comes back if it was on. */
function init() {
  if (WIN && prefs.read().island) start();
}

module.exports = { register, init, stop, state, exePath };
