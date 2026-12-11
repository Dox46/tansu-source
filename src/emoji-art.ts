// Emoji pictures for the launcher on Windows and Linux: Microsoft's Fluent
// Emoji 3D (MIT), made small by scripts/emoji-art.mjs into
// public/emoji-art/. macOS draws emoji with its own font, as before. Only
// the picture changes: what is copied or pasted is still the character, and
// the app it goes to draws it in its own font. An emoji without a picture
// (flags, families, the newest ones) is drawn by the system font.

const ON = typeof window !== "undefined" && window.tansu?.platform !== "darwin";

let keys: Set<string> | null = null;
let loading: Promise<void> | null = null;

export function loadArt(): Promise<void> {
  if (!ON) return Promise.resolve();
  loading ??= import("./emoji/art.json")
    .then((m) => { keys = new Set(m.default as unknown as string[]); })
    .catch(() => { keys = new Set(); });
  return loading;
}

export function artKey(e: string) {
  const out: string[] = [];
  for (const c of e) {
    const cp = c.codePointAt(0)!;
    if (cp !== 0xfe0f) out.push(cp.toString(16));
  }
  return out.join("-");
}

export function artUrl(e: string): string | null {
  if (!keys) return null;
  const k = artKey(e);
  return keys.has(k) ? `emoji-art/${k}.webp` : null;
}

export function emojiNode(e: string): Node {
  const url = artUrl(e);
  if (!url) return document.createTextNode(e);
  const img = new Image();
  img.className = "emo";
  img.alt = e;
  img.draggable = false;
  img.loading = "lazy";
  img.decoding = "async";
  img.src = url;
  // A picture that fails to load gives way to the font.
  img.onerror = () => img.replaceWith(document.createTextNode(e));
  return img;
}

const MAYBE = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u;
let segmenter: Intl.Segmenter | null = null;

export function fillWithEmoji(el: HTMLElement, text: string) {
  if (!keys?.size || !MAYBE.test(text)) { el.textContent = text; return; }
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const parts: Node[] = [];
  let run = "";
  for (const { segment } of segmenter.segment(text)) {
    if (MAYBE.test(segment) && artUrl(segment)) {
      if (run) { parts.push(document.createTextNode(run)); run = ""; }
      parts.push(emojiNode(segment));
    } else run += segment;
  }
  if (run) parts.push(document.createTextNode(run));
  el.replaceChildren(...parts);
}
