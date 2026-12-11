// The notch's pure parts, tested on every system: node --test test/

const MODULES = ["search", "status", "shelf", "clip", "media", "timers"];
const WIDTH = 560;
const HEIGHT = 340;
// The resting strip on Linux, where windows cannot pass clicks through:
// the window shrinks to it while closed.
const STRIP = { width: 240, height: 14 };
const SHELF_MAX = 40;

const DEFAULTS = { enabled: false, display: "primary", open: "hover", hideFullscreen: true };

function modulesFor(platform) {
  return platform === "darwin" ? MODULES.filter((m) => m !== "media") : MODULES;
}

/** Saved notch settings, made safe: unknown values fall back to defaults. */
function normalize(raw, platform) {
  const r = raw && typeof raw === "object" ? raw : {};
  const known = modulesFor(platform);
  const seen = new Set();
  const modules = [];
  for (const m of Array.isArray(r.modules) ? r.modules : []) {
    const id = String(m?.id ?? "");
    if (!known.includes(id) || seen.has(id)) continue;
    seen.add(id);
    modules.push({ id, on: m.on !== false });
  }
  for (const id of known) if (!seen.has(id)) modules.push({ id, on: true });
  return {
    enabled: r.enabled === true,
    display: r.display === "cursor" ? "cursor" : DEFAULTS.display,
    open: r.open === "click" ? "click" : DEFAULTS.open,
    hideFullscreen: r.hideFullscreen !== false,
    modules,
  };
}

/**
 * Where the window goes on a display (all values in DIP, as Electron gives
 * them, so mixed scaling needs no extra maths). It hangs from the top of the
 * work area: below the menu bar on macOS, below a top taskbar or panel
 * elsewhere, centred on the whole screen.
 */
function placement(display, size = { width: WIDTH, height: HEIGHT }) {
  const b = display.bounds;
  const a = display.workArea ?? b;
  return {
    x: Math.round(b.x + (b.width - size.width) / 2),
    y: Math.round(a.y),
    width: size.width,
    height: size.height,
  };
}

/** Whether the notch can work here; on native Wayland it cannot. */
function supported(platform, session, ozone) {
  if (platform !== "linux") return true;
  return session !== "wayland" || ozone === "x11";
}

/** Keeps a shelf list to unique absolute paths, newest first, capped. */
function addToShelf(list, paths, isAbsolute) {
  const out = [];
  for (const p of [...paths, ...list]) {
    if (typeof p !== "string" || !p || !isAbsolute(p) || out.includes(p)) continue;
    out.push(p);
  }
  return out.slice(0, SHELF_MAX);
}

// playerctl --follow prints one line per change in the format below: fields
// joined by a unit separator, which titles never contain.
const SEP = "\u001f";
const PLAYERCTL_FORMAT = ["{{status}}", "{{xesam:title}}", "{{xesam:artist}}", "{{mpris:artUrl}}", "{{playerName}}"].join(SEP);
function parsePlayerctl(line) {
  const [status, title, artist, art, player] = String(line).replace(/\r?\n$/, "").split(SEP);
  if (!title) return null;
  return {
    title,
    artist: artist ?? "",
    app: player ?? "",
    playing: status === "Playing",
    canNext: true,
    canPrev: true,
    artUrl: art ?? "",
  };
}

/** A running timer from a number of minutes; null when out of range. */
function makeTimer(minutes, now = Date.now()) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0 || m > 24 * 60) return null;
  const ms = Math.round(m * 60000);
  return { id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, minutes: m, ends: now + ms, total: ms };
}

module.exports = { MODULES, WIDTH, HEIGHT, STRIP, SHELF_MAX, modulesFor, normalize, placement, supported, addToShelf, PLAYERCTL_FORMAT, parsePlayerctl, makeTimer };
