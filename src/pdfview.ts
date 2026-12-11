// PDF pages as they look, drawn by pdf.js: white pages on the dark pane, one
// under the other, like Word files. Only the pages near the view are drawn;
// a large file is read in pieces, never as a whole.

import {
  getDocument, GlobalWorkerOptions, PDFDataRangeTransport, PDFWorker, PixelsPerInch, TextLayer,
  type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type RenderTask,
} from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerSrc;

// Data pdf.js may ask for: character maps (Chinese, Japanese, Korean files),
// the 14 standard fonts, and image decoders. Built in, each loaded when first
// needed (the app's pages come from file://, which fetch cannot read).
type Loaders = Record<string, () => Promise<string>>;
const DATA: Record<string, Loaders> = {
  cMapUrl: import.meta.glob("../node_modules/pdfjs-dist/cmaps/*.bcmap", { query: "?url&inline", import: "default" }) as Loaders,
  standardFontDataUrl: import.meta.glob("../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", { query: "?url&inline", import: "default" }) as Loaders,
  wasmUrl: import.meta.glob("../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm", { query: "?url&inline", import: "default" }) as Loaders,
};

class BuiltInData {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const table = DATA[kind] ?? {};
    const load = Object.entries(table).find(([k]) => k.endsWith("/" + filename))?.[1];
    if (!load) throw new Error(`No ${kind} ${filename}`);
    const url = await load();
    const bin = atob(url.slice(url.indexOf(",") + 1));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
}

document.addEventListener("pointerup", () => {
  for (const el of document.querySelectorAll(".textLayer.selecting")) el.classList.remove("selecting");
});

let worker: PDFWorker | null = null;
const sharedWorker = () => (worker && !worker.destroyed ? worker : (worker = new PDFWorker()));

class Ranges extends PDFDataRangeTransport {
  private ctl = new AbortController();
  constructor(length: number, first: Uint8Array, private url: string) { super(length, first); }
  override requestDataRange(begin: number, end: number) {
    fetch(this.url, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal: this.ctl.signal })
      .then((r) => r.arrayBuffer())
      .then((b) => this.onDataRange(begin, new Uint8Array(b)))
      .catch(() => { /* the file went away or the preview closed */ });
  }
  override abort() { this.ctl.abort(); }
}

const SMALL = 4 << 20;
const FIRST = 1 << 18;

async function openSource(url: string, size: number, signal: AbortSignal) {
  if (size > 0 && size <= SMALL) {
    return { data: new Uint8Array(await (await fetch(url, { signal })).arrayBuffer()) };
  }
  const res = await fetch(url, { headers: { Range: `bytes=0-${FIRST - 1}` }, signal });
  const first = new Uint8Array(await res.arrayBuffer());
  if (res.status !== 206) return { data: first };
  const total = Number(/\/(\d+)\s*$/.exec(res.headers.get("content-range") ?? "")?.[1]) || size;
  if (total <= first.length) return { data: first };
  return { range: new Ranges(total, first, url) };
}

type Slot = {
  el: HTMLDivElement;
  w: number;
  h: number;
  known: boolean;
  page: PDFPageProxy | null;
  canvas: HTMLCanvasElement | null;
  task: RenderTask | null;
  text: TextLayer | null;
  textEl: HTMLDivElement | null;
  drawnFor: number;
  busy: boolean;
  near: boolean;
  inText: boolean;
};

const CSS_UNITS = PixelsPerInch.PDF_TO_CSS_UNITS;
/** Canvas size cap (pixels), so a huge page cannot exhaust memory. */
const MAX_PIXELS = 16e6;

/**
 * Draws the PDF at `url` into `stage`, `box` being the pane that scrolls.
 * Resolves true once the first page to show is drawn (scrolled to `page`),
 * false when the file cannot be read (broken, locked by a password) or the
 * preview moved on. Drawing then follows the scroll until the preview goes.
 */
export async function renderPdf(
  stage: HTMLElement, box: HTMLElement, url: string, size: number, page: number | null, isCurrent: () => boolean,
): Promise<boolean> {
  let dead = false;
  const ctl = new AbortController();
  let task: PDFDocumentLoadingTask | null = null;
  let near: IntersectionObserver | null = null;
  let far: IntersectionObserver | null = null;
  let resize: ResizeObserver | null = null;
  let watch = 0;
  const slots: Slot[] = [];
  // While opening, the caller says whether this is still wanted. Once shown,
  // the pages live as long as they are on screen: the caller may keep them
  // through a refresh of the same file, and replaces them to show another.
  let shown = false;
  const alive = () => !dead && (shown || isCurrent()) && stage.isConnected && box.isConnected;
  const stop = () => {
    if (dead) return;
    dead = true;
    ctl.abort();
    clearInterval(watch);
    near?.disconnect();
    far?.disconnect();
    resize?.disconnect();
    for (const s of slots) {
      s.task?.cancel();
      s.text?.cancel();
      if (s.canvas) s.canvas.width = s.canvas.height = 0;
    }
    void task?.destroy();
  };

  try {
    watch = window.setInterval(() => { if (!alive()) stop(); }, 1000);
    const src = await openSource(url, size, ctl.signal);
    if (!alive()) return (stop(), false);
    task = getDocument({
      ...src,
      worker: sharedWorker(),
      disableAutoFetch: true,
      disableStream: true,
      rangeChunkSize: 1 << 18,
      enableXfa: false,
      cMapUrl: "cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "fonts/",
      useWorkerFetch: false,
      BinaryDataFactory: BuiltInData,
    });
    const doc: PDFDocumentProxy = await task.promise;
    if (!alive()) return (stop(), false);

    const list = document.createElement("div");
    list.className = "vw-pdf";
    stage.append(list);
    const room = () => Math.max(120, box.clientWidth - 32);
    const fit = (s: Slot) => Math.min(1, room() / s.w);
    const place = (s: Slot) => {
      const k = fit(s);
      s.el.style.width = `${Math.floor(s.w * k)}px`;
      s.el.style.height = `${Math.floor(s.h * k)}px`;
    };
    const measure = (s: Slot, p: PDFPageProxy) => {
      const vp = p.getViewport({ scale: CSS_UNITS });
      s.w = vp.width;
      s.h = vp.height;
      s.known = true;
      place(s);
    };

    const p1 = await doc.getPage(1);
    if (!alive()) return (stop(), false);
    const base = p1.getViewport({ scale: CSS_UNITS });
    for (let i = 0; i < doc.numPages; i++) {
      const el = document.createElement("div");
      el.className = "vw-page";
      el.dataset.i = String(i);
      const s: Slot = {
        el, w: base.width, h: base.height, known: i === 0, page: i === 0 ? p1 : null,
        canvas: null, task: null, text: null, textEl: null, drawnFor: 0, busy: false, near: false, inText: false,
      };
      place(s);
      slots.push(s);
      list.append(el);
    }

    const getPage = async (s: Slot, i: number) => {
      if (!s.page) s.page = await doc.getPage(i + 1);
      if (!s.known) measure(s, s.page);
      return s.page;
    };

    const draw = async (i: number): Promise<void> => {
      const s = slots[i];
      if (s.busy || dead) return;
      s.busy = true;
      try {
        const p = await getPage(s, i);
        if (dead || !s.near) return;
        const width = room();
        if (s.canvas && s.drawnFor === width) return;
        const vp = p.getViewport({ scale: CSS_UNITS * fit(s) });
        const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (vp.width * vp.height)));
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(vp.width * ratio);
        canvas.height = Math.floor(vp.height * ratio);
        s.task = p.render({ canvas, viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
        try {
          await s.task.promise;
        } finally {
          s.task = null;
        }
        if (dead || !s.near) {
          canvas.width = canvas.height = 0;
          return;
        }
        if (s.canvas) s.canvas.width = s.canvas.height = 0;
        s.canvas?.remove();
        s.canvas = canvas;
        s.drawnFor = width;
        s.el.prepend(canvas);
        // The words over the picture, invisible: found by Ctrl+F, selectable.
        s.el.style.setProperty("--scale-factor", String(vp.scale));
        s.el.style.setProperty("--user-unit", String(vp.userUnit ?? 1));
        if (s.text) s.text.update({ viewport: vp });
        else if (s.inText) {
          const textEl = document.createElement("div");
          textEl.className = "textLayer";
          s.textEl = textEl;
          s.el.append(textEl);
          s.text = new TextLayer({ textContentSource: p.streamTextContent({ includeMarkedContent: true }), container: textEl, viewport: vp });
          await s.text.render().catch(() => {});
          // As in pdf.js's viewer: a drag past the last word keeps the selection sane.
          const end = document.createElement("div");
          end.className = "endOfContent";
          textEl.append(end);
          textEl.addEventListener("pointerdown", () => textEl.classList.add("selecting"));
        }
      } catch {
      } finally {
        s.busy = false;
      }
      if (!dead && s.near && s.drawnFor !== room()) void draw(i);
    };

    const release = (s: Slot) => {
      s.task?.cancel();
      if (s.canvas) {
        s.canvas.width = s.canvas.height = 0;
        s.canvas.remove();
        s.canvas = null;
        s.drawnFor = 0;
      }
      s.page?.cleanup();
    };
    const dropText = (s: Slot) => {
      s.text?.cancel();
      s.textEl?.remove();
      s.text = null;
      s.textEl = null;
    };

    near = new IntersectionObserver((entries) => {
      if (!alive()) return stop();
      for (const e of entries) {
        const i = Number((e.target as HTMLElement).dataset.i);
        const s = slots[i];
        s.near = e.isIntersecting;
        if (s.near) void draw(i);
        else release(s);
      }
    }, { root: box, rootMargin: "150% 0px" });
    far = new IntersectionObserver((entries) => {
      if (!alive()) return stop();
      for (const e of entries) {
        const s = slots[Number((e.target as HTMLElement).dataset.i)];
        s.inText = e.isIntersecting;
        if (!s.inText) dropText(s);
      }
    }, { root: box, rootMargin: "600% 0px" });

    let lastRoom = room();
    let redraw = 0;
    resize = new ResizeObserver(() => {
      if (!alive()) return stop();
      if (room() === lastRoom) return;
      lastRoom = room();
      slots.forEach(place);
      clearTimeout(redraw);
      redraw = window.setTimeout(() => slots.forEach((s, i) => { if (s.near) void draw(i); }), 150);
    });
    resize.observe(box);

    const at = Math.min(Math.max(1, page ?? 1), doc.numPages) - 1;
    const target = slots[at];
    target.near = target.inText = true;
    await getPage(target, at).catch(() => {});
    if (!alive()) return (stop(), false);
    box.scrollTop = at > 0 ? target.el.offsetTop : 0;
    await draw(at);
    if (!alive()) return (stop(), false);
    for (const s of slots) {
      near.observe(s.el);
      far.observe(s.el);
    }
    shown = true;
    return true;
  } catch {
    stop();
    return false;
  }
}
