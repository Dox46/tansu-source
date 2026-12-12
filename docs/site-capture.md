# Screens and videos for the website

The website (`site/index.html`, `site/fr/index.html`) is laid out around the files listed below. Until a file exists, the page shows a calm placeholder of the same size, so nothing breaks. Put every finished file in `site/media/` with exactly the name given.

## General rules

- **The current app, as it opens.** The window opens the normal way (maximized on a first start, at the display's own scaling) and is captured at its native pixels, 1:1: no forced scale factor, no zoom, no custom window size, nothing enlarged. On the development PC (1920 × 1200 at 150 %) that is 1920 × 1152. Too large? Crop, never shrink text.
- **Never a real desktop.** Pictures and videos come from the app's own windows (`capturePage`) and from the island's own rendering.
- **Demo data only**: the demo folder mapped as `T:` (`subst T: <scratch>\demo`, so paths read `T:\Users\Demo`) and its index. Check that no result says "Not connected" before using a capture.
- **Ratio 5:3**: the frames on the page are 5:3 (`.media` in `site/style.css`), the shape of the maximized window.
- **Screenshots**: WebP, quality 90, at native size (1920 × 1152; dialogs a 1120 × 672 crop around the dialog). Under 300 KB each.
- **Videos**: native 1920 × 1152, 30 fps, no sound, MP4 (H.264, `-tune animation`, CRF 18 to 19) and WebM (VP9, CRF 26 to 27), each under 4 MB, plus a WebP poster.
- The site has seven pages (index, features, quick-bar, island, privacy, download, help), English in `site/` and French in `site/fr/`. One set of media serves both languages. The island page also uses `island-music`, `island-timer`, `island-weather` and `island-home.webp` (one snapshot each, 1600 × 960 on the dark band colour); the home teaser uses `tour-quick.webp`, a crop of the quick-bar poster. Home also uses `step-folders.webp` and `step-background.webp` (Settings, Search and Indexing sections, 1650 × 990 crops around the dialog) and `mail.webp` and `code.webp` (searches “team offsite” and “forecast”, dark), all from the demo data. No credit lines for third-party code in visible text: licences live in `island/LICENSE` and `build/THIRD-PARTY-NOTICES.txt`.

## The list

| File(s) | Where on the page | What it shows | Script |
| --- | --- | --- | --- |
| `hero.webm`, `hero.mp4`, `hero-poster.webp` | Top of the page, on the dark band | `rental contract` typed, the PDF opened in the preview frame, then the theme switched to light and `budget` searched. | `hero.json` |
| `meaning.webp` | "Search by meaning" | `lease agreement for a flat` finding the rental contract and a French "bail". | `stills-dark.json` |
| `photos.webp` | "Find a photo by describing it" | `lake at sunset`, light theme. | `stills-light.json` |
| `ocr.webp` | "Read the words in pictures" | `grocery receipt` finding a scanned receipt. | `stills-dark.json` |
| `tags-light.webp` | "Coloured tags, stars and notes" | `tag:Housing rating:>=3`, the file's tags, stars and note. | `stills-light.json` |
| `app-light.webp` | "Light or dark" | `budget`, light theme. | `stills-light.json` |
| `quick.webm`, `quick.mp4`, `quick-poster.webp` | Quick bar section | The bar alone (its own window, at native size, composed on a plain dark green backdrop): `rental`, `12*24+7`, `3 km to miles`, `:party`. | `quick.json` |
| `previews.webm`, `previews.mp4`, `previews-poster.webp` | Previews section | Five files in the preview frame: PDF, Word, spreadsheet, slides, TypeScript. | `previews.json` |
| `island.webp` | Tansu Island section | Real Tansu Island renders on demo data (music, timer, home, weather), from the island's own `--snapshot` mode, shown at 1.5× on the dark band colour (2560 × 1536). | see below |
| `why.webp` | "When it can't find a file" | "Why can't I find a file?" for a file in an excluded folder. | `stills-light.json` (needs the shot aid, below) |
| `unreadable.webp` | "Files it could not read" | The list opened from "N could not be read". | `stills-dark.json` |
| `app-dark.webp` | README of Dox46/tansu | Main window, dark, `rental contract`. | `stills-dark.json` |
| `og.png` | Link previews | 1200 × 630: logo, headline, a crop of `app-dark`. | none |

## The recorder

`electron/recorder.cjs` is a development aid, off unless `TANSU_REC` is set. It drives the app with the scripted steps of a JSON file (typing, running code in the page, showing the quick bar), captures the window with `webContents.capturePage` about 30 times a second while recording, saves stills on request, and quits. The scripts are in `docs/site-rec/`.

```sh
pnpm exec vite build
cp -r <demo data> rec-data            # a throwaway copy: the app writes to it
# set "theme" in rec-data/ui/prefs.json to "dark" or "light" first
TANSU_DATA=rec-data TANSU_REC=docs/site-rec/hero.json node_modules/electron/dist/electron.exe .
python docs/site-rec/encode.py site/media hero previews quick
```

Frames and stills go to `rec/`: delete it afterwards, it is not part of the repository. `stills-light.json` opens "Why can't I find a file?", whose file picker needs the shot aid's fake answer: also set `TANSU_SHOT=rec/ignored.json TANSU_SHOT_DELAY=9999999 TANSU_SHOT_PICK=<a file in an excluded folder>`. The stills are then converted with Pillow (WebP, quality 80; dialogs cropped to 1440 × 810 around the centre).

The window may open maximized (`electron/window-state.cjs`); the recorder un-maximizes it and sets the size from the script.

## Tansu Island pictures

The island's Debug build has a `--snapshot <folder>` mode (`island/MainWindow.Demo.cs`) that renders every tab on made-up demo data to transparent PNGs at 2×, from its own visual tree (RenderTargetBitmap): nothing of the screen or of the user's data. It runs beside an island that is already open (its own single-instance lock), and with `TANSU_ISLAND_DATA` and `TANSU_ISLAND_LOCAL` pointing at scratch folders it writes nothing to the real ones.

```sh
dotnet build island/DynamicIsland.csproj -c Debug -o <scratch>/islbuild
TANSU_ISLAND_DATA=<scratch>/roam TANSU_ISLAND_LOCAL=<scratch>/local <scratch>/islbuild/DynamicIsland.exe --snapshot <scratch>/shots
```

## Checking

Open the site with a local server (`python -m http.server -d site`), look at it at 1440 px and 375 px wide, and check every frame: no pane missing or half drawn. The page's motion (reveal, tilt, parallax) turns itself off with "reduce motion".
