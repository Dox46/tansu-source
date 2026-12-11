# Screens and videos for the website

The website (`site/index.html`, `site/fr/index.html`) is laid out around the files listed below. Until a file exists, the page shows a calm placeholder of the same size, so nothing breaks. Put every finished file in `site/media/` with exactly the name given.

## General rules

- **Capture after the rename**, so every window, title and dialog says Tansu.
- **Light theme**, Windows 11, English interface. One set of media serves both the English and the French page (the French page uses the same files).
- **Ratio 16:10 for everything** (the frames on the page are 16:10 and crop with `object-fit: cover`). Crop to the app window plus a little of a plain desktop around it, never a busy wallpaper.
- **Screenshots**: 2400 × 1500 px, WebP, quality about 82. Aim for under 300 KB each.
- **Videos**: 1920 × 1200 px, 30 fps, 6 to 12 seconds, no sound, loop cleanly (last frame close to the first). Deliver two encodes plus a poster:
  - `name.webm` (VP9), `name.mp4` (H.264, `yuv420p`, `+faststart`), each ideally under 3 MB;
  - `name-poster.webp`, 1920 × 1200, a representative frame (shown alone when the visitor prefers reduced motion, and before the video plays).
- **Demo data only**: use a test folder with made-up documents (no real names, addresses, e-mails or paths with your user name). Use a neutral user folder such as `C:\Users\Demo\Documents`.
- Hide the mouse pointer in stills; in videos, move it calmly or not at all. Type at a natural speed.

## The list

| File(s) | Where on the page | What it should show |
| --- | --- | --- |
| `hero.webm`, `hero.mp4`, `hero-poster.webp` | Top of the page, large, on a dark band | Main window. Type a few words such as `rental contract`; results appear; the first result is a PDF and the preview opens it at the page that matched, words marked. Then move down one result (a Word document with its layout). Poster: the PDF state. |
| `meaning.webp` | "Search by meaning" | A search by meaning that finds documents using other words or another language. For example `notice period` finding an English lease and a French "bail" that talks about "préavis". Results list on the left, preview on the right with the passage visible. |
| `photos.webp` | "Find a photo by describing it" | Photo search on, query `lake at sunset`, the grid or list of matching photos with thumbnails, one shown in the preview. Use your own or free-licence photos. |
| `ocr.webp` | "Read the words in pictures" | A scanned receipt or a whiteboard photo found by a word printed on it (for example `croissant` or `roadmap`), the image in the preview with the word marked. |
| `quick.webm`, `quick.mp4`, `quick-poster.webp` | Quick search section, dark background | A plain desktop with another app open. Press Ctrl+Alt+Space, the bar appears, type 2 or 3 words, results fill the bar, press the right arrow: the large preview window opens; press Left to close, then Enter to open the file. Poster: the bar with results. |
| `previews.webm`, `previews.mp4`, `previews-poster.webp` | Previews section | In the main window, step through five results with the Down arrow, pausing about 1.5 s on each: a PDF page, a Word document with layout, a spreadsheet with sheet tabs, a slide, a code file in colour. Optionally end with Ctrl+F finding a word. Poster: the spreadsheet or slide state. |
| `why.webp` | "When it can't find a file" | The "Why can't I find a file?" window for a file in an excluded folder (or not in an indexed folder), with the explanation and the fix button visible. |
| `unreadable.webp` | "Files it could not read" | The list opened from "N could not be read": a few files with different reasons (password protected, in the cloud, damaged), with Open, Show in folder and Try again. |
| `og.png` | Link previews (Open Graph, social sites) | 1200 × 630 PNG. The wordmark and the headline "Find any file by what is inside it." on the ivory background (#f7f4ed), with a crop of the main window. Under 300 KB. |

Optional later: `og-fr.png` with the French headline ("Retrouvez un fichier par ce qu'il contient."), then point `og:image` in `site/fr/index.html` to it.

## Recording and encoding

Record with any screen recorder at the window size (ShareX, OBS, or the Xbox Game Bar on Windows), then crop and encode with ffmpeg. `ffmpeg` is installed on the development machine.

```sh
# Crop to 16:10 and scale to 1920x1200 (adjust crop=w:h:x:y to the recording)
ffmpeg -i raw.mp4 -vf "crop=2560:1600:0:0,scale=1920:1200:flags=lanczos,fps=30" -an -c:v libx264 -pix_fmt yuv420p -crf 23 -preset slow -movflags +faststart hero.mp4
ffmpeg -i hero.mp4 -an -c:v libvpx-vp9 -b:v 0 -crf 34 -row-mt 1 hero.webm

# Poster from a chosen moment (here 2.5 s)
ffmpeg -ss 2.5 -i hero.mp4 -frames:v 1 -c:v libwebp -quality 82 hero-poster.webp

# A still screenshot to WebP at 2400x1500
ffmpeg -i shot.png -vf "scale=2400:1500:flags=lanczos" -c:v libwebp -quality 82 meaning.webp
```

If a recording does not loop smoothly, trim it so the last frame matches the first (`-ss` and `-to`), or end on a still state that matches the start.

## Checking

Open the site with a local server (for example `python -m http.server -d site`), look at each frame at 1440 px and 390 px wide, and check that nothing important is cut off by the 16:10 crop on small screens.
