# Screens and videos for the website

The website (`site/index.html`, `site/fr/index.html`) is laid out around the files listed below. Until a file exists, the page shows a calm placeholder of the same size, so nothing breaks. Put every finished file in `site/media/` with exactly the name given.

## General rules

- **The current app, at full size.** Every picture and video comes from the app itself, at 1920 × 1080, never from a screen recording of a real desktop.
- **Demo data only**: the demo folder `T:\Users\Demo` and its index (no real names, e-mails or paths). Island pictures are Atoll's own MIT screenshots (`island/docs/screenshots/en/`).
- **Ratio 16:9 for everything**: the frames on the page are 16:9 (`.media` in `site/style.css`) and crop with `object-fit: cover`.
- **Screenshots**: 1920 × 1080 WebP, quality 80 (dialogs: a 1440 × 810 crop around the dialog). Under 300 KB each.
- **Videos**: 30 fps, no sound, WebM (VP9) and MP4 (H.264, `yuv420p`, `+faststart`), each under 2.5 MB, plus a WebP poster. Hero and previews 1600 × 900; quick bar 1280 × 720.
- One set of media serves both the English and the French page.

## The list

| File(s) | Where on the page | What it shows | Script |
| --- | --- | --- | --- |
| `hero.webm`, `hero.mp4`, `hero-poster.webp` | Top of the page, on the dark band | `rental contract` typed, the PDF opened in the preview frame, then the theme switched to light and `budget` searched. | `hero.json` |
| `meaning.webp` | "Search by meaning" | `lease agreement for a flat` finding the rental contract and a French "bail". | `stills-dark.json` |
| `photos.webp` | "Find a photo by describing it" | `lake at sunset`, light theme. | `stills-light.json` |
| `ocr.webp` | "Read the words in pictures" | `grocery receipt` finding a scanned receipt. | `stills-dark.json` |
| `tags-light.webp` | "Coloured tags, stars and notes" | `tag:Housing rating:>=3`, the file's tags, stars and note. | `stills-light.json` |
| `app-light.webp` | "Light or dark" | `budget`, light theme. | `stills-light.json` |
| `quick.webm`, `quick.mp4`, `quick-poster.webp` | Quick bar section | The bar alone (its own window, composed on a plain dark green backdrop): `rental`, `12*24+7`, `3 km to miles`, `:party`. | `quick.json` |
| `previews.webm`, `previews.mp4`, `previews-poster.webp` | Previews section | Five files in the preview frame: PDF, Word, spreadsheet, slides, TypeScript. | `previews.json` |
| `island.webp` | Tansu Island section | Atoll's `music.png` and `timer.png` on the dark band colour. | none |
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

## Checking

Open the site with a local server (`python -m http.server -d site`), look at it at 1440 px and 375 px wide, and check every frame: no pane missing or half drawn. The page's motion (reveal, tilt, parallax) turns itself off with "reduce motion".
