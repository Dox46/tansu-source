# Tansu on Windows, macOS and Linux

## What is built

| System | Packages | Architectures | Updates |
|---|---|---|---|
| Windows 10/11 | NSIS installer (`Tansu-Setup-x.y.z.exe`) | x64 | automatic (electron-updater) |
| macOS 13.4+ | `.dmg` and `.zip`, ad-hoc signed | Apple Silicon (arm64) | announced; the person installs the new version |
| Linux | AppImage and `.deb` | x64 and arm64 | AppImage: automatic. `.deb`: announced |

Intel Macs are not built: ONNX Runtime (meaning and photo search) has no
prebuilt library for `x86_64-apple-darwin` in the `ort` version used, so an
x64 or universal build means compiling ONNX Runtime from source first.

## How it is built and tested

`.github/workflows/release.yml` (tags `v*`, or started by hand) builds each
package on its own system, then tests what it built before any release is
drafted:

1. `node --test test/platform.test.cjs`: the platform code without Electron
   (`electron/platform.cjs`): `.desktop` parsing (string escapes, NoDisplay,
   Hidden, OnlyShowIn/NotShowIn, TryExec, localized names), Exec field codes
   and quoting, the autostart entry, Info.plist reading (XML; binary ones go
   through `plutil`), private clipboard markers, paste commands for X11 and
   Wayland, and which installs update themselves.
2. The package is installed as a person would: the NSIS installer silently
   (`/S`), the `.dmg` mounted and the app copied out, the `.deb` with `apt`.
   On Linux the test first turns on `kernel.apparmor_restrict_unprivileged_userns`,
   as Ubuntu 24.04 desktops have it.
3. `scripts/smoke.mjs engine`: the engine binary inside the package indexes
   `test/fixtures/docs` and finds a word that is in one file only.
4. `scripts/smoke.mjs app`: the installed app is started with `TANSU_SMOKE`
   (see `electron/smoke.cjs`) on a throwaway index (`TANSU_DATA`): the engine
   answers, indexes the fixture folder and finds the word (from the engine
   and from the page), the main window loads, the settings dialog opens, the
   quick bar opens, lists installed apps and browsers, shows the result, the
   clipboard check tells text marked private (password managers) from plain
   text, the preview page loads, and no page logged an error. Linux runs it
   under `xvfb-run`, from the `.deb` and from the AppImage.
5. macOS also checks `codesign --verify --deep --strict` (a broken signature
   is what makes macOS call a download "damaged"), the architectures, and the
   Info.plist privacy strings.

`.github/workflows/ci.yml` (every push, macOS only when started by hand)
builds and tests the engine, runs the same platform tests and the engine
smoke test, and builds the interface.

To run them on a development machine:

```
node --test test/platform.test.cjs
node scripts/smoke.mjs engine target/release/tansu        # tansu.exe on Windows
node scripts/smoke.mjs app "$(node -e "console.log(require('electron'))")" .
```

## macOS

- **Signing.** There is no Apple Developer account, so the app is ad-hoc
  signed (`mac.identity: "-"`) without the hardened runtime (which ad-hoc
  signatures cannot use without turning off library validation, and which
  only notarisation needs). The whole bundle, engine included, carries a
  valid signature, so Apple Silicon does not report it as damaged.
- **First start.** Gatekeeper does not know the developer. macOS 13 and 14:
  Control-click (right-click) Tansu in Applications, choose Open, then Open
  again. macOS 15 and later: open it once, then System Settings > Privacy &
  Security > "Tansu was blocked" > Open Anyway, and confirm with the password.
  If a copy ever says "damaged" anyway (an old download), this clears the
  download flag: `xattr -dr com.apple.quarantine /Applications/Tansu.app`.
- **Updates.** macOS refuses to swap in an update of an app without a real
  signature, so Tansu only announces new versions (a notification that opens
  the download page; the update state is `manual`). It detects a Developer ID
  signature at run time and updates itself automatically once there is one.
- **Paste from quick search** presses Command-V through System Events. macOS
  asks for Accessibility (System Settings > Privacy & Security >
  Accessibility) and, the first time, for permission to control System
  Events. Until then the text is only copied and the bar says where to allow
  it. Ad-hoc signatures change with each version, so macOS may ask again
  after an update (remove the old Tansu entry from the Accessibility list).
- **Files.** Folders in Documents, Desktop, Downloads, removable and network
  volumes each bring up macOS's own permission question once (the Info.plist
  explains why). Mail, Messages, Safari data and other apps' Library folders
  need Full Disk Access (System Settings > Privacy & Security > Full Disk
  Access > add Tansu); without it those files are reported as unreadable.
- **Text in images (OCR)** uses the Vision framework (through `objc2-vision`),
  in the languages Vision knows; scanned PDFs are not read on macOS.
- **Live updates** use FSEvents. Renames come as two separate paths, matched
  by size and time (a file) or by their contents (a folder).
- Emoji are the system's Apple emoji; the menu bar shows the coloured icon
  (no template icon has been made yet).

## Linux

- **Sandbox.** The `.deb` installs electron-builder's AppArmor profile (Ubuntu
  24.04+) or makes `chrome-sandbox` setuid where user namespaces are off.
- **AppImage** needs FUSE 2 (`libfuse2t64` on Ubuntu 24.04, `fuse2` on Arch);
  without it, run it with `--appimage-extract-and-run`.
- **Global shortcut.** On X11 it works as elsewhere. On Wayland, Tansu asks
  through the desktop portal (`GlobalShortcutsPortal`, GNOME 48+ and KDE
  Plasma 6). Where no shortcut can be set, Tansu says so once, and the
  desktop's keyboard settings can bind a key to `tansu --launcher` (or the
  AppImage path with `--launcher`), which opens the bar in the running app.
- **Paste from quick search**: X11 uses `xdotool`, Wayland uses `wtype`
  (Sway, Hyprland, KDE). GNOME on Wayland lets no app type into another, and
  without those tools the text is copied and the person pastes it.
- **Tray.** GNOME shows tray icons only with the AppIndicator extension
  (installed by default on Ubuntu). Without it, closing the window keeps
  Tansu running; starting it again from the menu brings the window back.
- **Start at sign-in** writes `~/.config/autostart/tansu.desktop` (the
  AppImage's own path when run as an AppImage).
- **Updates.** The AppImage updates itself. The `.deb` would need root to
  install an update: Tansu announces new versions instead.
- **Thumbnails** are made by Tansu for PNG and JPEG only (Linux has no system
  thumbnailer API in Electron). **OCR** uses the `tesseract` command when it
  is installed, and `pdftoppm` (poppler-utils) for scanned PDFs; Settings says
  how to install it. It is looked for when Tansu starts.
- **Live updates** use inotify, one watch per folder. When the user's limit
  (`fs.inotify.max_user_watches`) is reached, Settings says so and how to raise
  it; folders left unwatched are checked every 5 minutes instead of 30.
  inotify sees no changes made on another computer to a network share.
- **Opening, revealing and trash** go through `xdg-open`, the file manager's
  D-Bus interface and `gio trash`.

## What an Apple Developer account ($99 a year) would add

- A Developer ID signature and notarisation: no Gatekeeper warning, no Open
  Anyway step.
- Automatic updates on macOS (Squirrel.Mac needs a stable signature).
- Accessibility and file permissions that survive updates (macOS ties them to
  the signing identity).

To use it: add the certificate (`CSC_LINK`, `CSC_KEY_PASSWORD`) and
`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` as secrets, remove
`mac.identity: "-"`, set `hardenedRuntime: true` with an entitlements file
allowing JIT (`com.apple.security.cs.allow-jit`), add `"notarize": true`,
and drop `CSC_IDENTITY_AUTO_DISCOVERY: "false"` for the macOS job.

## Verified where

All of the above is tested in GitHub's runners (Windows Server, macOS on
Apple Silicon, Ubuntu 24.04 x64 and arm64 under Xvfb). Not tested there: a
real desktop session (Wayland portals, tray hosts, Gatekeeper's dialogs on a
downloaded copy, Accessibility prompts, paste into another app).
