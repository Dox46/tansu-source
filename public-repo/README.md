# Tansu

Tansu is a free desktop app for Windows, macOS and Linux that finds your files by what is inside them, in any language. Type a few words or describe what you are looking for: Tansu searches file names, the text of your documents, scans and photos, and their meaning. Everything runs on your computer; there is no account and nothing is sent anywhere.

Website: https://dox46.github.io/tansu/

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

Tansu is free and open source under the [GNU General Public License v3.0 or later](LICENSE). The source code is at [Dox46/tansu-source](https://github.com/Dox46/tansu-source). The open-source components it includes keep their own licences; they are listed in the app (Settings, "Licences").

© 2026 Dox46
