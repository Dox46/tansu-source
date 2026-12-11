// The notch's settings, placement and parsing: node --test test/
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const n = require("../electron/notch-core.cjs");

test("notch settings: off by default, every module listed once, unknown ones dropped", () => {
  const p = n.normalize(undefined, "win32");
  assert.equal(p.enabled, false);
  assert.equal(p.display, "primary");
  assert.equal(p.open, "hover");
  assert.equal(p.hideFullscreen, true);
  assert.deepEqual(p.modules.map((m) => m.id), n.MODULES);
  const q = n.normalize({ enabled: true, display: "cursor", open: "click", modules: [{ id: "timers", on: false }, { id: "nope" }, { id: "timers" }, { id: "shelf" }] }, "linux");
  assert.equal(q.enabled, true);
  assert.equal(q.display, "cursor");
  assert.equal(q.open, "click");
  assert.deepEqual(q.modules.slice(0, 2), [{ id: "timers", on: false }, { id: "shelf", on: true }]);
  assert.equal(q.modules.length, n.MODULES.length);
});

test("notch settings: no media module on macOS", () => {
  assert.ok(!n.normalize({ modules: [{ id: "media" }] }, "darwin").modules.some((m) => m.id === "media"));
});

test("notch placement: centred on the screen, hanging from the work area, in DIP", () => {
  const primary = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  assert.deepEqual(n.placement(primary), { x: 680, y: 0, width: n.WIDTH, height: n.HEIGHT });
  // A second screen at 150 % to the left, with a top taskbar.
  const left = { bounds: { x: -1707, y: -200, width: 1707, height: 960 }, workArea: { x: -1707, y: -152, width: 1707, height: 912 } };
  assert.deepEqual(n.placement(left), { x: -1707 + Math.round((1707 - n.WIDTH) / 2), y: -152, width: n.WIDTH, height: n.HEIGHT });
  // macOS: just below the menu bar.
  const mac = { bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 38, width: 1512, height: 944 } };
  assert.equal(n.placement(mac).y, 38);
  assert.deepEqual(n.placement(primary, n.STRIP), { x: 840, y: 0, width: n.STRIP.width, height: n.STRIP.height });
});

test("notch support: everywhere but native Wayland", () => {
  assert.equal(n.supported("win32"), true);
  assert.equal(n.supported("darwin"), true);
  assert.equal(n.supported("linux", "x11", ""), true);
  assert.equal(n.supported("linux", "wayland", ""), false);
  assert.equal(n.supported("linux", "wayland", "x11"), true);
});

test("shelf: unique absolute paths, newest first, capped", () => {
  const abs = path.isAbsolute;
  const base = path.resolve("/tmp");
  const a = path.join(base, "a.txt");
  const b = path.join(base, "b.txt");
  assert.deepEqual(n.addToShelf([a], [b, a, "relative.txt", ""], abs), [b, a]);
  const many = Array.from({ length: 60 }, (_, i) => path.join(base, `${i}.txt`));
  assert.equal(n.addToShelf([], many, abs).length, n.SHELF_MAX);
});

test("playerctl lines: status, title, artist, art and player", () => {
  const line = ["Playing", "Song", "Band", "file:///tmp/a.png", "spotify"].join("\u001f") + "\n";
  assert.deepEqual(n.parsePlayerctl(line), { title: "Song", artist: "Band", app: "spotify", playing: true, canNext: true, canPrev: true, artUrl: "file:///tmp/a.png" });
  assert.equal(n.parsePlayerctl(""), null);
  assert.equal(n.parsePlayerctl(["Paused", "T", "", "", "vlc"].join("\u001f")).playing, false);
});

test("timers: minutes in range only", () => {
  const t = n.makeTimer(25, 1000);
  assert.equal(t.ends, 1000 + 25 * 60000);
  assert.equal(t.total, 25 * 60000);
  for (const bad of [0, -1, "x", 24 * 60 + 1, NaN]) assert.equal(n.makeTimer(bad), null);
});
