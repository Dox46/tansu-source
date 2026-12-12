// Tansu Island: Atoll (island/, MIT), built by scripts/build-island.ps1 and
// shipped in resources/island on Windows. Tansu starts it when the switch in
// Settings > Island is on and stops it when the switch goes off or Tansu
// quits. The island also closes itself if the Tansu process that started it
// is gone (TANSU_PARENT_PID), so a crash leaves nothing behind.

const { app } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { spawn, spawnSync } = require("node:child_process");

const WIN = process.platform === "win32";
let child = null;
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

function start(extra = []) {
  if (!installed() || running()) return;
  const c = run(extra);
  child = c;
  c.on("error", () => { if (child === c) child = null; });
  c.on("exit", () => { if (child === c) child = null; });
}

// "--quit" from a second copy asks the running island to close the way its own
// Exit does (settings saved, tray icon removed); a copy that does not close in
// time is ended.
function stop(sync = false) {
  if (!running()) return;
  const c = child;
  child = null;
  if (sync) {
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
  run(["--quit"]);
  setTimeout(() => { if (c.exitCode === null) try { c.kill(); } catch { /* already gone */ } }, 5000);
}

function state() {
  return { supported: WIN, installed: installed(), enabled: !!prefs.read().island, running: running() };
}

function register({ handle, MAIN, readPrefs, writePrefs }) {
  prefs = { read: readPrefs, write: writePrefs };
  handle("island-state", MAIN, () => state());
  handle("island-set", MAIN, (_e, on) => {
    if (!WIN) return state();
    prefs.write({ island: !!on });
    if (on) start(); else stop();
    return state();
  });
  handle("island-settings", MAIN, () => {
    if (!installed()) return state();
    if (!prefs.read().island) prefs.write({ island: true });
    if (running()) run(["--settings"]);
    else start(["--settings"]);
    return state();
  });
}

/** At Tansu's start: the island comes back if it was on. */
function init() {
  if (WIN && prefs.read().island) start();
}

module.exports = { register, init, stop, state, exePath };
