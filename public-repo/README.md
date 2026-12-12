<img src="apple-touch-icon.png" width="96" height="96" alt="Tansu logo">

# Tansu

Tansu is a free, open-source desktop app for Windows, macOS and Linux that finds your files by what is inside them, in any language. Type a few words or describe what you are looking for: Tansu searches file names, the text of your documents, scans and photos, and their meaning. Everything runs on your computer; there is no account and nothing is sent anywhere.

Website: https://dox46.github.io/tansu/ · Source code: https://github.com/Dox46/tansu-source

<img src="media/app-dark.webp" width="800" alt="Tansu's window in dark mode: places, types and tags on the left, results in the middle, and the selected file's actions, tags, stars and note on the right.">

## What's new in 0.8.0

- A three-pane window: places, file types, tags and folders on the left; results in the middle; every action on the right.
- Coloured tags, star ratings and private notes on any file. Saved searches.
- The preview opens in a large frame. Light and dark mode.
- A quick bar: apps, calculator, units and time zones, emoji, clipboard history (off until you turn it on; copies from password managers are never kept), web search, favourites, and an alias or hotkey for any item.
- Tansu Island (Windows): a dynamic island at the top of the screen, with music and lyrics, timers, weather, clipboard, notes, calendar, file shelf and more. Based on [Atoll](https://github.com/Fuwni/dynamic-island-windows) by mykolaichechelnytskyi (MIT).
- Files are tracked live. Search syntax: `OR`, `"exact phrases"`, `tag:`, `rating:`, `has:`, `created:` and date ranges such as `modified:2026-01..2026-03`.
- Text recognition on macOS (images) and Linux (Tesseract), as well as Windows.
- A new logo and a liquid glass design. Settings backup and restore.
- Tansu is now open source, under the GPL-3.0 licence.

The full notes for every version are on the [releases page](https://github.com/Dox46/tansu/releases) and in the app, under What's new.

## Download

Get the latest version from the [releases page](https://github.com/Dox46/tansu/releases/latest):

- **Windows 10 and 11**: `Tansu-Setup-<version>.exe`
- **macOS 13.4 or later**: `.dmg`
- **Linux**: `.AppImage` or `.deb`

Tansu updates itself when a new version is published.

The builds are not code-signed yet, so Windows SmartScreen and macOS show a warning on first launch. The website explains how to go on.

## Check a download

Each release lists the SHA-256 checksum of every file (in `SHA256SUMS.txt`, and next to each file on the releases page). To compare it with the file you downloaded:

- **Windows** (PowerShell, in your Downloads folder):
  ```powershell
  Get-FileHash .\Tansu-Setup-x.exe -Algorithm SHA256
  ```
- **macOS** (Terminal):
  ```sh
  shasum -a 256 ~/Downloads/Tansu-x-arm64.dmg
  ```
- **Linux**:
  ```sh
  sha256sum Tansu-x.AppImage
  ```

Replace `x` with the version you downloaded. The result must be the same as the checksum published for that file.

## Report a problem

Open an [issue](https://github.com/Dox46/tansu/issues). Say which system you use, the Tansu version (Settings, at the bottom) and what happened. Feedback on macOS and Linux is especially welcome.

## Licence

Tansu is free and open source under the [GNU General Public License v3.0 or later](LICENSE). The source code is at [Dox46/tansu-source](https://github.com/Dox46/tansu-source). The open-source components it includes keep their own licences; they are listed in the app (Settings, "Licences"). Tansu Island is based on [Atoll](https://github.com/Fuwni/dynamic-island-windows), under the MIT licence.

© 2026 Dox46
