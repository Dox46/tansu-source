// Clipboard history privacy: apps whose copies are never kept, how long items
// are kept, and a short pause. Used by launcher-extras.cjs.

const fs = require("node:fs");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");

const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";

const DEFAULT_IGNORE = ["1Password", "Bitwarden", "KeePass", "KeePassXC", "Dashlane", "LastPass", "Proton Pass"];
const RETENTION = ["1d", "7d", "30d", "n"];
const DAYS = { "1d": 1, "7d": 7, "30d": 30 };
const DEFAULTS = { clipIgnore: DEFAULT_IGNORE, clipRetention: "n", clipKeep: 200 };
// Kept whatever the retention, so the history file stays small.
const HARD_CAP = 1000;

function cleanPrefs(patch) {
  const out = {};
  if (Array.isArray(patch?.clipIgnore)) {
    out.clipIgnore = [...new Set(patch.clipIgnore.map((s) => String(s).trim().slice(0, 80)).filter(Boolean))].slice(0, 100);
  }
  if (RETENTION.includes(patch?.clipRetention)) out.clipRetention = patch.clipRetention;
  const n = Math.round(Number(patch?.clipKeep));
  if (n >= 10 && n <= HARD_CAP) out.clipKeep = n;
  return out;
}

function keep(entries, prefs) {
  const days = DAYS[prefs.clipRetention];
  const limit = days ? HARD_CAP : Math.min(HARD_CAP, Number(prefs.clipKeep) || 200);
  const since = days ? Date.now() - days * 864e5 : 0;
  let unpinned = 0;
  return entries.filter((e) => e.pinned || (e.at >= since && ++unpinned <= limit));
}

let pausedUntil = 0;
const pause = (minutes) => (pausedUntil = minutes > 0 ? Date.now() + Math.min(minutes, 24 * 60) * 60000 : 0);
const paused = () => Date.now() < pausedUntil;
const pausedTill = () => (paused() ? pausedUntil : 0);

// Windows: the clipboard's owner window, else the window in front, asked of
// a small PowerShell kept running while history is on. macOS: the frontmost
// app (lsappinfo, no permission needed). Linux: the active X window, when
// xdotool is there.

const WIN_FRONT = `
$sig = @'
[DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
'@
$w = Add-Type -MemberDefinition $sig -Name Front -Namespace TansuClip -PassThru
[Console]::Out.WriteLine("ready")
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $names = foreach ($h in $w::GetClipboardOwner(), $w::GetForegroundWindow()) {
    $procId = [uint32]0
    if ($h -ne [IntPtr]::Zero) { [void]$w::GetWindowThreadProcessId($h, [ref]$procId) }
    $p = if ($procId) { Get-Process -Id $procId -ErrorAction SilentlyContinue }
    if ($p) { $p.ProcessName + ' ' + $p.Description + ' ' + $p.Path }
  }
  [Console]::Out.WriteLine(($names -join ' ') -replace '[\\r\\n]', ' ')
}`;

let helper = null;
function winHelper() {
  if (helper && helper.proc.exitCode === null && !helper.proc.killed) return helper;
  const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand",
    Buffer.from(WIN_FRONT, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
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
        if (line === "ready") { clearTimeout(t); resolve(true); } else h.waiters.shift()?.(line);
      }
    });
    proc.on("exit", () => { clearTimeout(t); resolve(false); for (const w of h.waiters.splice(0)) w(""); });
    proc.on("error", () => resolve(false));
  });
  helper = h;
  return h;
}
function stop() {
  try { helper?.proc.kill(); } catch { /* gone */ }
  helper = null;
}

const run = (cmd, args) => new Promise((resolve) =>
  execFile(cmd, args, { timeout: 1500, windowsHide: true }, (err, out) => resolve(err ? "" : String(out))));

async function frontApp() {
  if (WIN) {
    const h = winHelper();
    if (!(await h.ready)) return "";
    const answer = new Promise((resolve) => { h.waiters.push(resolve); setTimeout(() => resolve(""), 1500); });
    h.proc.stdin.write("front\n");
    return answer;
  }
  if (MAC) {
    const asn = (await run("lsappinfo", ["front"])).trim();
    if (!asn) return "";
    return (await run("lsappinfo", ["info", "-only", "name", asn])) + " " + (await run("lsappinfo", ["info", "-only", "bundleid", asn]));
  }
  const pid = (await run("xdotool", ["getactivewindow", "getwindowpid"])).trim();
  if (!/^\d+$/.test(pid)) return "";
  let words = "";
  try { words += fs.readFileSync(`/proc/${pid}/comm`, "utf8"); } catch { /* gone */ }
  try { words += " " + path.basename(fs.readlinkSync(`/proc/${pid}/exe`)); } catch { /* not ours to read */ }
  return words;
}

const squash = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

async function fromIgnoredApp(list) {
  const names = (list ?? []).map(squash).filter(Boolean);
  if (!names.length) return false;
  const words = squash(await frontApp().catch(() => ""));
  return !!words && names.some((n) => words.includes(n));
}

module.exports = { DEFAULTS, cleanPrefs, keep, pause, paused, pausedTill, fromIgnoredApp, stop };
