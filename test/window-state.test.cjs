// The main window's kept size and place (electron/window-state.cjs), against
// made-up displays: 1920x1080 and 1366x768 at 100, 125 and 150 % scaling.
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

let displays = [];
const screen = {
  getAllDisplays: () => displays,
  getDisplayMatching: (b) => {
    const area = (d) => Math.max(0, Math.min(b.x + b.width, d.workArea.x + d.workArea.width) - Math.max(b.x, d.workArea.x)) * Math.max(0, Math.min(b.y + b.height, d.workArea.y + d.workArea.height) - Math.max(b.y, d.workArea.y));
    return [...displays].sort((a, c) => area(c) - area(a))[0];
  },
  getDisplayNearestPoint: () => displays[0],
  getCursorScreenPoint: () => ({ x: 10, y: 10 }),
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === "electron" ? { screen } : load.call(this, request, ...rest); };
const ws = require("../electron/window-state.cjs");
Module._load = load;

// A display's work area in Electron's units (device-independent pixels), with a 48 px taskbar.
const display = (w, h, scale, x = 0) => ({ workArea: { x, y: 0, width: Math.round(w / scale), height: Math.round(h / scale) - 48 } });
const DEF = { width: 1180, height: 760 }, MIN = { width: 560, height: 440 };
const prefs = (window) => () => (window ? { window } : {});

for (const [w, h] of [[1920, 1080], [1366, 768]]) for (const scale of [1, 1.25, 1.5]) {
  test(`${w}x${h} at ${scale * 100}%: first launch opens maximized, within the work area`, () => {
    displays = [display(w, h, scale)];
    const r = ws.initial(prefs(null), DEF, MIN);
    assert.equal(r.maximized, true);
    const a = displays[0].workArea;
    assert.ok(r.bounds.width <= a.width && r.bounds.height <= a.height);
    assert.ok(r.bounds.x >= a.x && r.bounds.y >= a.y);
  });
}

test("kept bounds on screen come back as they were, maximized or not", () => {
  displays = [display(1920, 1080, 1)];
  assert.deepEqual(ws.initial(prefs({ x: 100, y: 80, width: 900, height: 600, maximized: false }), DEF, MIN), { bounds: { x: 100, y: 80, width: 900, height: 600 }, maximized: false });
  assert.equal(ws.initial(prefs({ x: 100, y: 80, width: 900, height: 600, maximized: true }), DEF, MIN).maximized, true);
});

test("kept bounds off every screen, or under the minimum, open maximized", () => {
  displays = [display(1366, 768, 1.25)];
  assert.equal(ws.initial(prefs({ x: 3000, y: 80, width: 900, height: 600 }), DEF, MIN).maximized, true);
  assert.equal(ws.initial(prefs({ x: 10, y: 10, width: 300, height: 200 }), DEF, MIN).maximized, true);
  assert.equal(ws.initial(prefs({ x: "a" }), DEF, MIN).maximized, true);
});

test("a second monitor unplugged: the window is pulled back onto the one left", () => {
  displays = [display(1920, 1080, 1), display(1920, 1080, 1, 1920)];
  const kept = { x: 2200, y: 100, width: 1000, height: 700 };
  assert.deepEqual(ws.initial(prefs(kept), DEF, MIN).bounds, kept);
  displays = [display(1366, 768, 1.5)];
  assert.equal(ws.initial(prefs(kept), DEF, MIN).maximized, true);
  // Mostly on screen: moved and shrunk to fit.
  const b = ws.fit({ x: 400, y: 0, width: 1000, height: 700 }, MIN);
  const a = displays[0].workArea;
  assert.ok(b.x >= 0 && b.x + b.width <= a.width && b.height <= a.height && b.width >= Math.min(MIN.width, a.width));
});
