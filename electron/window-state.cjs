// The main window's size and place, kept between runs. The first time, or when
// what was kept no longer fits (a monitor unplugged, another scaling, a size
// under the minimum), the window opens maximized on the display it is on.
// Afterwards it comes back as it was left, maximized or not, but always on a
// screen; this is checked again when a monitor goes away or the scaling or
// work area changes.

const { screen } = require("electron");

const KEY = "window";
const SLACK = 8; // Windows counts an invisible resize border outside the frame

const inside = (b, a) => b.x >= a.x - SLACK && b.y >= a.y - SLACK && b.x + b.width <= a.x + a.width + SLACK && b.y + b.height <= a.y + a.height + SLACK;
const overlap = (b, a) => Math.max(0, Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x)) * Math.max(0, Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y));

/** Bounds moved and shrunk to lie in the work area of the display they cover most. */
function fit(b, min) {
  const area = screen.getDisplayMatching(b).workArea;
  const width = Math.max(Math.min(b.width, area.width), Math.min(min.width, area.width));
  const height = Math.max(Math.min(b.height, area.height), Math.min(min.height, area.height));
  const x = Math.min(Math.max(b.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(b.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}

/** Default bounds centred on a display's work area. */
function centred(area, def) {
  const width = Math.min(def.width, area.width), height = Math.min(def.height, area.height);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
}

/**
 * Where the window opens: { bounds, maximized }. Kept bounds that are off
 * every screen, or smaller than the minimum, count as none.
 */
function initial(readPrefs, def, min) {
  const kept = readPrefs()[KEY];
  const ok = kept && [kept.x, kept.y, kept.width, kept.height].every(Number.isFinite) && kept.width >= min.width && kept.height >= min.height;
  if (ok) {
    const b = { x: kept.x, y: kept.y, width: kept.width, height: kept.height };
    const visible = screen.getAllDisplays().some((d) => inside(b, d.workArea));
    const mostly = screen.getAllDisplays().some((d) => overlap(b, d.workArea) >= b.width * b.height * 0.5);
    if (visible) return { bounds: b, maximized: !!kept.maximized };
    if (mostly) return { bounds: fit(b, min), maximized: !!kept.maximized };
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  return { bounds: centred(area, def), maximized: true };
}

/** Keeps the window's state and holds it on screen when the displays change. */
function track(win, writePrefs, start, min) {
  win.once("show", () => { if (start.maximized && !win.isMaximized()) win.maximize(); });
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = null;
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    writePrefs({ [KEY]: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() } });
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 600); };
  win.on("resize", later);
  win.on("move", later);
  win.on("maximize", save);
  win.on("unmaximize", save);
  win.on("close", () => { if (timer) save(); });

  const recheck = () => {
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen() || win.isMinimized()) return;
    const b = win.getBounds();
    if (!screen.getAllDisplays().some((d) => inside(b, d.workArea))) win.setBounds(fit(b, min));
  };
  // The displays settle a moment after the change is reported.
  const soon = () => setTimeout(recheck, 300);
  screen.on("display-removed", soon);
  screen.on("display-metrics-changed", soon);
  win.on("closed", () => { screen.off("display-removed", soon); screen.off("display-metrics-changed", soon); });
}

/** Shows the window only once its page has painted a complete first frame (fonts loaded, two frames drawn). */
function reveal(win, show) {
  const painted = win.webContents.executeJavaScript(
    "document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))", true);
  const late = new Promise((r) => setTimeout(r, 1500));
  Promise.race([painted, late]).catch(() => {}).then(() => { if (!win.isDestroyed()) show(); });
}

module.exports = { initial, track, reveal, fit };
