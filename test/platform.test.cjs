// Platform code paths, checked on every system: node --test test/platform.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const p = require("../electron/platform.cjs");

const FIX = path.join(__dirname, "fixtures");
const read = (name) => fs.readFileSync(path.join(FIX, name), "utf8");

// ---- .desktop files ----------------------------------------------------------

test("desktop entry: keys of [Desktop Entry] only, comments skipped, first key wins", () => {
  const d = p.parseDesktopEntry(read("firefox.desktop"));
  assert.equal(d.Name, "Firefox Web Browser");
  assert.equal(d["Name[fr]"], "Navigateur Web Firefox");
  assert.equal(d.Exec, "firefox %u");
  assert.equal(d.Type, "Application");
  // The [Desktop Action new-window] group must not override the entry.
  assert.notEqual(d.Exec, "firefox --new-window %u");
  assert.equal(p.localizedKey(d, "Name", "fr-FR"), "Navigateur Web Firefox");
  assert.equal(p.localizedKey(d, "Name", "de"), "Firefox Web Browser");
});

test("desktop entry: string escapes are undone", () => {
  const d = p.parseDesktopEntry("[Desktop Entry]\nName=A\\sB\\tC\\\\D\nComment=line\\nnext\n");
  assert.equal(d.Name, "A B\tC\\D");
  assert.equal(d.Comment, "line\nnext");
});

test("desktop entry: NoDisplay, Hidden, Type, OnlyShowIn, NotShowIn, TryExec", () => {
  const visible = (text, opts) => p.desktopEntryVisible(p.parseDesktopEntry(text), opts);
  const base = "[Desktop Entry]\nType=Application\nName=X\nExec=x\n";
  assert.equal(visible(base), true);
  assert.equal(visible(base + "NoDisplay=true\n"), false);
  assert.equal(visible(base + "Hidden=true\n"), false);
  assert.equal(visible(base + "NoDisplay=false\n"), true);
  assert.equal(visible("[Desktop Entry]\nType=Link\nName=X\nURL=https://example.com\n"), false);
  assert.equal(visible("[Desktop Entry]\nType=Application\nName=X\n"), false, "no Exec");
  assert.equal(visible(base + "OnlyShowIn=KDE;\n", { desktops: ["ubuntu", "GNOME"] }), false);
  assert.equal(visible(base + "OnlyShowIn=GNOME;Unity;\n", { desktops: ["ubuntu", "GNOME"] }), true);
  assert.equal(visible(base + "NotShowIn=GNOME;\n", { desktops: ["ubuntu", "GNOME"] }), false);
  assert.equal(visible(base + "TryExec=missing-program\n", { exists: () => false }), false);
  assert.equal(visible(base + "TryExec=present\n", { exists: () => true }), true);
  assert.equal(visible(read("hidden-helper.desktop")), false);
});

test("Exec field codes", () => {
  assert.deepEqual(p.execArgs("firefox %u"), ["firefox"]);
  assert.deepEqual(p.execArgs("firefox %u", ["https://a.b/"]), ["firefox", "https://a.b/"]);
  assert.deepEqual(p.execArgs("app %F %U", ["/f"]), ["app", "/f"], "the file goes once");
  assert.deepEqual(p.execArgs("gimp-2.10 %U --icon %i --caption %c %k"), ["gimp-2.10", "--icon", "--caption"]);
  assert.deepEqual(p.execArgs("app --file=%f", ["/x"]), ["app", "--file=", "/x"]);
  assert.deepEqual(p.execArgs("printf 100%%"), ["printf", "100%"]);
  assert.deepEqual(p.execArgs('"/opt/My App/app" --flag "two words"'), ["/opt/My App/app", "--flag", "two words"]);
  assert.deepEqual(p.execArgs('sh -c "echo \\"hi\\" \\$HOME"'), ["sh", "-c", 'echo "hi" $HOME']);
  assert.deepEqual(p.execArgs('app ""'), ["app", ""]);
  // A value read from a file goes through both escape layers.
  const d = p.parseDesktopEntry(read("quoted.desktop"));
  assert.deepEqual(p.execArgs(d.Exec), ["/opt/Odd \"Name\"/run", "C:\\temp", "50%"]);
});

test("autostart entry round-trips through the parser", () => {
  const exe = '/home/me/Apps/Tansu "beta" $1 50% \\x.AppImage';
  const text = p.autostartEntry(exe, ["--hidden"]);
  const d = p.parseDesktopEntry(text);
  assert.equal(d.Type, "Application");
  assert.deepEqual(p.execArgs(d.Exec), [exe, "--hidden"]);
  assert.equal(p.desktopEntryVisible(d), true);
});

// ---- Info.plist -----------------------------------------------------------------

test("Info.plist: XML read, names and bundle id", () => {
  const info = p.parsePlist(read("Info.plist"));
  assert.equal(info.CFBundleIdentifier, "com.example.MyEditor");
  assert.equal(info.CFBundleDisplayName, "My Editor & Co");
  assert.equal(info.LSUIElement, true);
  assert.deepEqual(info.CFBundleURLTypes[0].CFBundleURLSchemes, ["myeditor"]);
  assert.equal(info.LSMinimumSystemVersion, "13.0");
  assert.equal(info.NSHighResolutionCapable, true);
  assert.equal(info.SomeNumber, 42);
  const a = p.macAppFromInfo("/Applications/MyEditor.app", info);
  assert.equal(a.name, "MyEditor");
  assert.equal(a.bundleId, "com.example.MyEditor");
  assert.match(a.keywords, /My Editor & Co/);
});

test("Info.plist: background-only and non-app bundles are left out", () => {
  const bg = p.parsePlist('<?xml version="1.0"?><plist version="1.0"><dict><key>LSBackgroundOnly</key><true/><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  assert.equal(p.macAppFromInfo("/Applications/Agent.app", bg), null);
  const fw = p.parsePlist("<plist><dict><key>CFBundlePackageType</key><string>FMWK</string></dict></plist>");
  assert.equal(p.macAppFromInfo("/Applications/Thing.app", fw), null);
  // No or unreadable Info.plist: the file name is enough.
  assert.deepEqual(p.macAppFromInfo("/Applications/Old.app", null), { name: "Old", keywords: "", bundleId: "" });
  assert.equal(p.parsePlist(Buffer.from("bplist00\x00\x01")), null, "binary plists go through plutil");
});

// ---- Clipboard ----------------------------------------------------------------------

test("clipboard: password managers' markers are private", async () => {
  assert.equal(await p.isConcealed(["text/plain", p.osFormat("org.nspasteboard.ConcealedType")], "darwin"), true);
  assert.equal(await p.isConcealed(["text/plain", "org.nspasteboard.TransientType"], "darwin"), true);
  assert.equal(await p.isConcealed(["text/plain", "com.agilebits.onepassword"], "darwin"), true);
  assert.equal(await p.isConcealed(["text/plain", "text/html"], "darwin"), false);
  assert.equal(await p.isConcealed(["text/plain", "x-kde-passwordManagerHint"], "linux"), true);
  assert.equal(await p.isConcealed(["text/plain", p.osFormat("x-kde-passwordManagerHint")], "linux"), true);
  assert.equal(await p.isConcealed(["text/plain"], "linux"), false);
  // A marker from another system means nothing here.
  assert.equal(await p.isConcealed(["text/plain", "x-kde-passwordManagerHint"], "darwin"), false);
  assert.equal(await p.isConcealed(["text/plain", p.osFormat("Clipboard Viewer Ignore")], "win32"), true);
});

test("clipboard: Windows history flags are private when zero", async () => {
  const t = p.osFormat("CanIncludeInClipboardHistory");
  assert.equal(await p.isConcealed(["text/plain", t], "win32", async () => new Uint8Array([0, 0, 0, 0])), true);
  assert.equal(await p.isConcealed(["text/plain", t], "win32", async () => new Uint8Array([1, 0, 0, 0])), false);
  assert.equal(await p.isConcealed(["text/plain", t], "win32", async () => { throw new Error("gone"); }), true);
});

// ---- Programs, sessions, updates ---------------------------------------------------

test("findOnPath finds an executable and ignores the rest", { skip: process.platform === "win32" && "unix modes" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tansu-path-"));
  fs.writeFileSync(path.join(dir, "tool"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "data"), "x", { mode: 0o644 });
  const env = { PATH: ["/nonexistent", dir].join(path.delimiter) };
  assert.equal(p.findOnPath("tool", env, "linux"), path.join(dir, "tool"));
  assert.equal(p.findOnPath("data", env, "linux"), "");
  assert.equal(p.findOnPath("none", env, "linux"), "");
});

test("Linux session and paste command", () => {
  assert.equal(p.linuxSession({ XDG_SESSION_TYPE: "wayland" }), "wayland");
  assert.equal(p.linuxSession({ WAYLAND_DISPLAY: "wayland-0" }), "wayland");
  assert.equal(p.linuxSession({ DISPLAY: ":0" }), "x11");
  assert.equal(p.linuxSession({}), "");
  const has = (...names) => (c) => (names.includes(c) ? "/usr/bin/" + c : "");
  assert.deepEqual(p.linuxPasteCommand({ XDG_SESSION_TYPE: "x11" }, has("xdotool"))[0], "xdotool");
  assert.equal(p.linuxPasteCommand({ XDG_SESSION_TYPE: "x11" }, has()), null);
  // Under Wayland xdotool reaches only X11 windows: not used.
  assert.equal(p.linuxPasteCommand({ XDG_SESSION_TYPE: "wayland" }, has("xdotool")), null);
  assert.deepEqual(p.linuxPasteCommand({ XDG_SESSION_TYPE: "wayland" }, has("wtype"))[0], "wtype");
});

test("update mode per install", () => {
  assert.equal(p.updateMode({ platform: "win32", packaged: true }), "auto");
  assert.equal(p.updateMode({ platform: "win32", packaged: false }), "off");
  assert.equal(p.updateMode({ platform: "linux", packaged: true, appImage: "/x/Tansu.AppImage" }), "auto");
  assert.equal(p.updateMode({ platform: "linux", packaged: true, appImage: "" }), "notify");
  assert.equal(p.updateMode({ platform: "darwin", packaged: true, macSigned: false }), "notify");
  assert.equal(p.updateMode({ platform: "darwin", packaged: true, macSigned: true }), "auto");
  assert.equal(p.macSignedFromCodesign("Executable=/A\nSignature=adhoc\nTeamIdentifier=not set"), false);
  assert.equal(p.macSignedFromCodesign("Authority=Developer ID Application: X (ABCDE12345)\nTeamIdentifier=ABCDE12345"), true);
  assert.equal(p.macSignedFromCodesign(""), false);
});
