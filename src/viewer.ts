// The file as it looks, in the preview pane: PDF pages as pages,
// Word with its layout, spreadsheets as tables, slides as slides, pictures,
// video and sound as themselves. Text files keep the text view.

import type { Hit, Preview } from "./shared";

export type ViewKind = "pdf" | "image" | "video" | "audio" | "html" | "docx" | "sheet" | "slides";

export const fileUrl = (path: string) => `tansu-file://f/?p=${encodeURIComponent(path)}`;

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "ico"]);
const VIDEO = new Set(["mp4", "m4v", "webm", "mov", "mkv", "ogv"]);
const AUDIO = new Set(["mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac"]);

export function viewKind(h: Pick<Hit, "ext">): ViewKind | null {
  const e = h.ext.toLowerCase();
  if (e === "pdf") return "pdf";
  if (IMAGE.has(e)) return "image";
  if (VIDEO.has(e)) return "video";
  if (AUDIO.has(e)) return "audio";
  if (e === "html" || e === "htm" || e === "xhtml") return "html";
  if (e === "docx" || e === "docm" || e === "dotx") return "docx";
  if (e === "xlsx" || e === "xlsm" || e === "ods" || e === "csv") return "sheet";
  if (e === "pptx" || e === "pptm") return "slides";
  return null;
}

const MAX_INLINE = { docx: 40e6, sheet: 25e6 } as const;

export type ViewText = { tooBig: string; sheetMore: (n: number) => string; slide: (n: number) => string };

/**
 * Fills `box` with the file as it looks. `page` opens a PDF where the match
 * is. Returns false when this file cannot be shown that way, or when the
 * person has moved on meanwhile (`isCurrent` turned false).
 *
 * The file is drawn into a stage of its own that stays invisible until it is
 * complete: a slow file the person has already left behind never shows up
 * under the next one, and never clears it. The stage is laid out (not
 * detached) because Word and slide rendering measure what they draw.
 */
export async function renderView(
  box: HTMLElement, h: Hit, pv: Preview | null, page: number | null, text: ViewText, isCurrent: () => boolean = () => true,
): Promise<boolean> {
  const stage = document.createElement("div");
  stage.className = "vw-stage pending";
  box.append(stage);
  let ok = false;
  try {
    ok = await fill(stage, box, h, pv, page, text, isCurrent);
  } finally {
    if (ok && isCurrent()) stage.classList.remove("pending");
    else stage.remove();
  }
  return ok && isCurrent();
}

async function fetchFile(url: string, isCurrent: () => boolean) {
  const res = await fetch(url);
  if (!isCurrent()) return null;
  const buf = await res.arrayBuffer();
  return isCurrent() ? buf : null;
}

async function fill(
  stage: HTMLElement, box: HTMLElement, h: Hit, pv: Preview | null, page: number | null, text: ViewText, isCurrent: () => boolean,
): Promise<boolean> {
  const kind = viewKind(h);
  const url = fileUrl(h.path);
  switch (kind) {
    case "pdf": {
      const { renderPdf } = await import("./pdfview");
      if (!isCurrent()) return false;
      return renderPdf(stage, box, url, h.size, page, isCurrent);
    }
    case "image": {
      const img = new Image();
      img.className = "vw-img";
      img.alt = h.name;
      img.src = url;
      stage.append(img);
      return true;
    }
    case "video": {
      const v = document.createElement("video");
      v.className = "vw-video";
      v.controls = true;
      v.preload = "metadata";
      v.src = url;
      stage.append(v);
      return true;
    }
    case "audio": {
      const a = document.createElement("audio");
      a.className = "vw-audio";
      a.controls = true;
      a.preload = "metadata";
      a.src = url;
      stage.append(a);
      return true;
    }
    case "html": {
      // No scripts, no network: the page as it is laid out.
      const f = document.createElement("iframe");
      f.className = "vw-html";
      f.title = h.name;
      f.setAttribute("sandbox", "");
      f.src = url;
      stage.append(f);
      return true;
    }
    case "docx": {
      if (h.size > MAX_INLINE.docx) return tooBig(stage, text);
      const buf = await fetchFile(url, isCurrent);
      if (!buf) return false;
      const { renderAsync } = await import("docx-preview");
      if (!isCurrent()) return false;
      const page = document.createElement("div");
      page.className = "vw-docx";
      stage.append(page);
      await renderAsync(buf, page, undefined, {
        className: "docx",
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        breakPages: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        experimental: false,
        useBase64URL: true,
      });
      if (!isCurrent()) return false;
      const w = page.querySelector<HTMLElement>("section.docx")?.offsetWidth ?? 0;
      const room = box.clientWidth - 32;
      if (w > room && room > 0) page.style.zoom = String(room / w);
      return true;
    }
    case "sheet": {
      if (h.size > MAX_INLINE.sheet) return tooBig(stage, text);
      const buf = await fetchFile(url, isCurrent);
      if (!buf) return false;
      const XLSX = await import("xlsx");
      if (!isCurrent()) return false;
      const wb = XLSX.read(buf, { type: "array", sheetRows: 500, dense: true });
      const wrap = document.createElement("div");
      wrap.className = "vw-sheet";
      const tabs = document.createElement("div");
      tabs.className = "vw-tabs";
      const table = document.createElement("div");
      table.className = "vw-table";
      const show = (name: string) => {
        tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.textContent === name));
        // sheet_to_html escapes cell values; the page runs no inline scripts.
        table.innerHTML = XLSX.utils.sheet_to_html(wb.Sheets[name], { header: "", footer: "" });
        const ws = wb.Sheets[name];
        const total = ws["!fullref"] ? XLSX.utils.decode_range(ws["!fullref"]).e.r + 1 : 0;
        if (total > 500) {
          const more = document.createElement("p");
          more.className = "vw-more";
          more.textContent = text.sheetMore(total - 500);
          table.append(more);
        }
      };
      if (wb.SheetNames.length > 1) {
        for (const name of wb.SheetNames) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "chip";
          b.textContent = name;
          b.onclick = () => show(name);
          tabs.append(b);
        }
        wrap.append(tabs);
      }
      wrap.append(table);
      stage.append(wrap);
      show(wb.SheetNames[0]);
      return true;
    }
    case "slides": {
      if (h.size <= MAX_INLINE.docx) {
        try {
          const buf = await fetchFile(url, isCurrent);
          if (!buf) return false;
          const { init } = await import("pptx-preview");
          if (!isCurrent()) return false;
          const deck = document.createElement("div");
          deck.className = "vw-pptx";
          stage.append(deck);
          const width = Math.max(320, box.clientWidth - 32);
          await init(deck, { width, height: Math.round(width * 9 / 16), mode: "list" }).preview(buf);
          return isCurrent();
        } catch {
          // Only this file's own stage is cleared, never a newer preview.
          if (!isCurrent()) return false;
          stage.replaceChildren();
        }
      }
      return slideCards(stage, pv, text);
    }
    default:
      return false;
  }
}

function slideCards(stage: HTMLElement, pv: Preview | null, text: ViewText) {
  if (!pv || !pv.passages.length) return false;
  const deck = document.createElement("div");
  deck.className = "vw-deck";
  const slides = new Map<number, string[]>();
  pv.passages.forEach((p, i) => {
    const k = p.loc ?? i + 1;
    (slides.get(k) ?? slides.set(k, []).get(k)!).push(p.text);
  });
  for (const [loc, parts] of slides) {
    const card = document.createElement("section");
    card.className = "vw-slide";
    const n = document.createElement("span");
    n.className = "vw-slide-n";
    n.textContent = text.slide(loc);
    const lines = parts.join("\n").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const title = document.createElement("h3");
    title.dir = "auto";
    title.textContent = lines[0] ?? "";
    const body = document.createElement("div");
    body.className = "vw-slide-body";
    body.dir = "auto";
    for (const l of lines.slice(1, 12)) {
      const p2 = document.createElement("p");
      p2.textContent = l;
      body.append(p2);
    }
    card.append(n, title, body);
    deck.append(card);
  }
  stage.append(deck);
  return true;
}

function tooBig(box: HTMLElement, text: ViewText) {
  const d = document.createElement("div");
  d.className = "pv-note";
  d.textContent = text.tooBig;
  box.append(d);
  return true;
}
