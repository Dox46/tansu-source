# Tansu

This is the source code of Tansu, free and open source under the [GNU General Public License v3.0 or later](LICENSE). Installers, the website and bug reports live in the public repository [Dox46/tansu](https://github.com/Dox46/tansu), whose files are in [`public-repo/`](public-repo) and [`site/`](site) here (see "Releases and website" below).

Tansu (箪笥) is a Japanese chest of drawers. The app was called Sift before; on its first start, Tansu copies Sift's index and settings, so nothing has to be read again.

Tansu is a desktop app that finds files on your computer by what is inside them, in any language. Type a few words, or describe what you are looking for, and Tansu searches file names, the text of your documents and their meaning. Everything runs locally.

The search engine is written in Rust (`crates/tansu-core`); the interface is an Electron app written in TypeScript.

## Features

- **Search by words or by meaning.** Free words are matched against names and text, and a multilingual embedding model also matches documents about the same subject, even when they use other words or another language.
- **Quick-search bar** over any window (Ctrl+Alt+Space by default, configurable in Settings). Type, press Enter to open. The right arrow shows the selected file large in a window of its own.
- **Preview beside the results**: PDFs in a real PDF viewer at the page that matched, Word documents with their layout, spreadsheets as tables, slides as they are drawn, pictures, videos and sound as themselves. A Text mode shows the matches marked, and Ctrl+F finds words in the file shown.
- **Filters and operators**: by type and date in the interface, and operators such as `ext:pdf` or `modified:30d` in the search box (see below).
- **Text in images**: screenshots, scans and photos of documents are read offline, with the OCR engine built into Windows (also scanned PDFs, page by page), Apple's Vision framework on macOS (images only), or Tesseract on Linux when it is installed (scanned PDFs too, with `pdftoppm`).
- **Live updates**: new, changed, renamed and deleted files show up in search within a second or so (ReadDirectoryChangesW, FSEvents, inotify). Tags, ratings and notes follow a file that is renamed or moved. A full check still runs every 30 minutes and on waking from sleep.
- **Photo search (optional)**: describe a picture in any language ("lake at sunset") and Tansu finds it. Turned on in Settings.
- **Similar files**: documents about the same subject in any language, and pictures that look alike; copies of the same file first.
- **Pinned files, recent files and recent searches** on the start screen. Recent searches stay on the computer and can be cleared.
- **Drag a result** into another app (an e-mail, a chat, a folder) to drop the file itself.
- **Folder control**: choose which folders are indexed, exclude folders; in code projects, folders listed in `.gitignore` are skipped.
- **"Why can't I find a file?"**: drop a file on the window and Tansu explains how it sees it, with the fix when there is one. Files that could not be read are listed with the reason (password protected, in the cloud, damaged, took too long).
- **Gentle indexing**: pauses on battery and, on Windows, while a full-screen app, game or presentation is in front. Searching keeps working while files are indexed.
- **Robust index**: checked at start; a damaged index is set aside and rebuilt, keeping your folders.
- **Drives and cloud folders**: files on a disconnected drive are marked "Not connected" and read again when the drive comes back. OneDrive and iCloud files that are not on the computer are found by name and never downloaded by indexing.
- **Tansu Island (Windows, optional)**: a Dynamic Island at the top of the screen (music and lyrics, weather, timers, screenshots, clipboard, widgets, themes and more), turned on in Settings > Island. It is [Atoll](https://github.com/Fuwni/dynamic-island-windows), shipped inside Tansu and started and stopped by it.
- **Automatic updates** from the GitHub Releases of the public repository.
- **Interface in 12 languages**: English, French, Spanish, Portuguese, German, Russian, Arabic, Hindi, Chinese, Japanese, Korean and Indonesian.

The full history is in [`src/changelog.ts`](src/changelog.ts).

## Supported formats

| Kind | Extensions |
| --- | --- |
| PDF | `.pdf` (scanned PDFs through OCR on Windows, and on Linux with Tesseract and `pdftoppm`) |
| Word processing | `.docx` `.docm` `.dotx`, `.doc` `.dot`, `.rtf`, `.odt` `.ott` `.fodt`, `.odg` `.otg` `.fodg` |
| Spreadsheets | `.xlsx` `.xlsm`, `.xls` `.xlt` `.xlsb`, `.ods` `.ots` `.fods`, `.csv` `.tsv` |
| Presentations | `.pptx` `.pptm`, `.ppt` `.pps` `.pot`, `.odp` `.otp` `.fodp` |
| Books | `.epub` |
| E-mail | `.eml`, `.msg` (Outlook) |
| Web pages | `.html` `.htm` `.xhtml` |
| Archives | `.zip` (file names inside, and the text documents it holds) |
| Text and code | `.txt` `.md` `.rst` `.org` `.log` `.json` `.xml` `.yaml` `.toml` `.ini` `.srt` `.vtt` `.tex` `.sql`, and most source code (`.rs` `.py` `.js` `.ts` `.go` `.java` `.c` `.cpp` `.cs` `.rb` `.php` `.swift` `.sh` `.ps1` and more) |
| Images (OCR) | `.jpg` `.jpeg` `.png` `.webp` `.bmp` `.gif` `.tif` `.tiff` |

Any other file is still found by its name.

## Platforms

- **Windows 10 and 11**: the platform Tansu is developed and tested on.
- **macOS and Linux**: builds are produced by CI (`.dmg`/`.zip`, `.AppImage`/`.deb`) but are less tested. Text in images uses Vision on macOS and needs Tesseract on Linux (`sudo apt install tesseract-ocr`). The builds are not code-signed, so macOS Gatekeeper and Windows SmartScreen will warn on first launch.

## Privacy

Your files, the index and your searches stay on your computer. Tansu has no account, no telemetry and no server of its own.

Tansu connects to the network only to:

- **Download its models once**, from Hugging Face, into its data folder. After that they are loaded from disk with no network access.
  - Semantic search: `onnx-community/embeddinggemma-300m-ONNX` (quantized EmbeddingGemma 300M), downloaded on first start.
  - Photo search, only when you turn it on (about 470 MB): CLIP ViT-B/32 (`Qdrant/clip-ViT-B-32-vision`, through fastembed) for images and `sentence-transformers/clip-ViT-B-32-multilingual-v1` for queries.
  - Voice search (optional build, see below): a Whisper model from `ggerganov/whisper.cpp`.
- **Check for updates** on GitHub Releases.

OCR runs offline: the engine built into Windows, Vision on macOS, Tesseract on Linux.

## Building

Prerequisites:

- [Rust](https://rustup.rs/) stable
- [Node.js](https://nodejs.org/) 20 or later
- [pnpm](https://pnpm.io/) 10
- On Windows, for Tansu Island: the [.NET 10 SDK](https://dotnet.microsoft.com/download) (`pnpm dist:win` runs `scripts/build-island.ps1`, a self-contained `dotnet publish` into `island/publish`)
- On Linux: a C toolchain, `pkg-config`, `cmake` and `clang` (for example `sudo apt install build-essential pkg-config cmake clang`)

```sh
pnpm install
pnpm start        # builds the engine and the UI, then starts the app
```

To build an installer for the current platform (written to `release/`):

```sh
pnpm dist:win     # Windows: NSIS installer
pnpm dist:mac     # macOS: .dmg and .zip
pnpm dist:linux   # Linux: .AppImage and .deb
```

The ONNX Runtime library is downloaded by the `ort` crate while the engine builds.

`pnpm build:ui` also runs `scripts/notices.mjs`, which writes `build/THIRD-PARTY-NOTICES.txt`: Tansu's licence followed by the licence texts of every Rust crate linked into the engine (from `cargo metadata` for the current platform and the Cargo registry), every JavaScript runtime dependency, the bundled fonts and icons, and the native libraries (SQLite, ONNX Runtime, Oniguruma). The installers ship it next to the engine, and Settings > "Licences" opens it. Run `pnpm notices` to regenerate it alone.

### Optional: voice search (Windows)

Voice search (speech to text with whisper.cpp) is behind the `voice` Cargo feature and is not part of the default build: it works but is slow on CPU. Building it needs CMake, Visual Studio 2022 and libclang. Adjust `LIBCLANG_PATH` in `.cargo/voice-windows.toml` to your machine, then:

```sh
cargo build -p tansu-core --release --features voice --config .cargo/voice-windows.toml
```

## Development

| Command | What it does |
| --- | --- |
| `pnpm engine` | Builds the Rust engine (`cargo build -p tansu-core --release`) |
| `pnpm dev` | Builds the engine, starts Vite on port 1420 and Electron with live reload |
| `pnpm ui` | Starts the Vite dev server only |
| `pnpm build:ui` | Type-checks and builds the interface into `dist/`, then writes the third-party notices |
| `pnpm start` | Builds everything and starts the app |
| `pnpm dist`, `dist:win`, `dist:mac`, `dist:linux` | Builds installers with electron-builder into `release/` |
| `cargo test -p tansu-core` | Runs the engine tests |
| `pnpm exec tsc --noEmit -p .` | Type-checks the interface |

The engine also has a small command-line front end, useful for testing:

```sh
cargo run -p tansu-core --release -- add <folder>
cargo run -p tansu-core --release -- index
cargo run -p tansu-core --release -- search <words>
cargo run -p tansu-core --release -- extract <file>
```

Environment variables for development: `TANSU_DEV_URL` (load the UI from a dev server, set by `pnpm dev`), `TANSU_DATA` (use a separate data folder), `TANSU_NO_GLASS` (turn off the Windows 11 glass effect), `TANSU_MIGRATE_FROM` (test the move from Sift with another old settings folder). The app was called Sift before: the older `SIFT_*` names still work for this version.

## Project layout

```
crates/tansu-core/    Rust engine: indexing, text extraction, search, models
  src/bin/tansu.rs    Command-line front end; `tansu serve` is what the app runs
  src/extract.rs      Text extraction and file kinds
  src/formats.rs      RTF, e-mail and zip readers
  src/legacy.rs       Older Office formats (.doc, .xls, .ppt, .msg)
  src/opendoc.rs      OpenDocument and EPUB
  src/ocr.rs          OCR: Windows engine, Vision (macOS), Tesseract (Linux)
  src/watch.rs        Live change tracking
  src/semantic.rs     Text embeddings (semantic search)
  src/photos.rs       Photo search (CLIP)
  src/voice.rs        Voice search (optional feature)
  src/query.rs        Query language and operators
  src/search.rs       Ranking
  src/index.rs        Folder scanning and indexing
  src/service.rs      Service the Electron app talks to
electron/             Electron main process and preload script (island.cjs starts and stops Tansu Island)
island/               Tansu Island: Atoll 2.4.0 (C# WPF, .NET 10, MIT), vendored with Tansu's changes
src/                  Interface (TypeScript): main window, quick-search bar, preview
index.html            Main window
launcher.html         Quick-search bar
peek.html             Large preview window of the quick-search bar
build/                Application icons (and the generated THIRD-PARTY-NOTICES.txt)
scripts/notices.mjs   Collects the licences of the bundled open-source components
site/                 Website (English, and French in site/fr/)
public-repo/          README, LICENSE and .nojekyll of the public repository
.cargo/               Cargo configuration (voice-windows.toml for the voice build)
```

## Search operators

Free words are searched in names, text and meaning. Operators narrow the results; their names are the same in every interface language. Values with spaces go in quotes.

Space means AND. `OR` (in capitals) or `|` means OR, and brackets group: `(invoice | receipt) 2026`. A phrase in quotes must appear exactly, in the name or the text. A `-` (or `NOT`) before a word, a phrase, a group or any operator leaves those files out: `-ext:pdf`, `-in:Archive`, `-tag:old`.

| Operator | Meaning | Examples |
| --- | --- | --- |
| `ext:` | File extension (comma-separated list) | `ext:pdf`, `ext:docx,odt` |
| `type:` (`kind:`) | Group of file types: `pdf`, `doc`, `sheet`, `slides`, `code`, `text`, `image`, `audio`, `video`, `archive`, `email` | `type:sheet`, `type:email` |
| `modified:` (`date:`, `mod:`) | Modification date: `today`, `yesterday`, `this-week`, `last-week`, `this-month`, `last-month`, `this-year`, `last-year`, a span back from now (`h`, `d`, `w`, `m`, `y`), a year, month or day (`2026`, `2026-03`, `2026-03-14`), after or before a date (`>2026-06-01`, `>=2026-01`, `<2025`), or a range (`2026-01..2026-03`, `2026-05..`) | `modified:30d`, `modified:last-week`, `date:2026-03` |
| `created:` | Creation date, same values as `modified:` (the modification date where the system keeps none) | `created:this-month`, `created:2026-01..2026-03` |
| `size:` | File size, with `>`, `<`, `>=`, `<=` or a range `a..b`; units `kb`, `mb`, `gb`. A bare size means "at least". | `size:>2mb`, `size:100kb..1mb` |
| `in:` (`path:`, `folder:`) | Path contains this text | `in:"Clients/2026"` |
| `name:` (`file:`) | Word that must appear in the file name | `name:budget` |
| `content:` (`text:`) | Word or phrase that must appear in the text | `content:"net margin"` |
| `tag:` | Files with this tag | `tag:clients` |
| `rating:` | Stars: `4` or `>=4` (4 or more), `<3`, `<=2`, `2..4`, `0` (not rated) | `rating:>=4` |
| `has:` | Files with a `note`, a `tag` or a `rating` | `has:note`, `-has:tag` |
| `-word` | Exclude files containing this word (or phrase, or any operator) | `report -draft`, `-"first draft"` |

Examples:

```
invoice ext:pdf modified:30d
type:sheet size:>2mb in:"Clients/2026"
report -draft name:budget content:"net margin"
(invoice | receipt) -in:archive created:this-year
tag:clients rating:>=4 -has:note
```

Dates follow your time zone.

## Keyboard shortcuts

On macOS, Command replaces Ctrl.

Anywhere:

| Keys | Action |
| --- | --- |
| Ctrl+Alt+Space | Show or hide the quick-search bar (configurable; if it is taken, Ctrl+Alt+F, Ctrl+Shift+Space or Alt+Shift+Space is used; on macOS Command+Shift+Space first) |

Main window:

| Keys | Action |
| --- | --- |
| Up / Down, Page Up / Page Down | Move through results |
| Enter | Open the selected file |
| Ctrl+Enter | Show the file in its folder |
| Ctrl+Shift+C | Copy the file's path |
| Ctrl+F | Find words in the file shown in the preview (Enter for the next one) |
| Ctrl+K or Ctrl+L | Focus the search box |
| Ctrl+, | Settings |
| Esc | Leave "Similar files", or clear the search |

Quick-search bar:

| Keys | Action |
| --- | --- |
| Up / Down | Move through results |
| Enter | Open the selected file |
| Ctrl+Enter | Show the file in its folder |
| Right arrow (at the end of the text) | Show the selected file large; Left arrow or Esc closes it |
| Tab | Continue in the main window |
| Esc | Clear the search, then hide the bar |

## Releases and website

Installers and the website are published from the repository `Dox46/tansu`.

- **Releases**: push a tag `vX.Y.Z`. `.github/workflows/release.yml` builds the installers on Windows, macOS and Linux, writes `SHA256SUMS.txt`, and creates a **draft** release with the same tag in `Dox46/tansu` (installers, `.blockmap` and `latest*.yml` for the updater, and the checksums). Review it there and publish it. The app's updater reads the releases of `Dox46/tansu` (`publish` in `package.json`).
- **Website**: `.github/workflows/pages.yml` ("Publish site") copies `site/` and the files in `public-repo/` to the root of `Dox46/tansu` on every push to `main` that changes them; GitHub Pages serves that repository's `main` branch at https://dox46.github.io/tansu/.
- Both workflows need the secret `RELEASES_TOKEN`: a fine-grained token with Contents read and write on `Dox46/tansu` only.

## Credits

Tansu Island is based on **Atoll** by mykolaichechelnytskyi (https://github.com/Fuwni/dynamic-island-windows), under the MIT licence:

> Copyright (c) 2026 mykolaichechelnytskyi
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The full text is in [`island/LICENSE`](island/LICENSE) and in the third-party notices shipped with the app.
