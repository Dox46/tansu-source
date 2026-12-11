// The large preview opened from the quick-search bar (right arrow), like
// Quick Look: the file as it looks, in a window of its own. It never takes
// the keyboard: the bar keeps it, so the arrows move through the results.

import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/lora/400.css";
import "./style.css";
import "./launcher.css";
import "./appearance";
import { pickLang, translator, LANGS } from "./i18n";
import { ctx, nf, shortDir, type Hit, type Preview } from "./shared";
import { renderView, viewKind } from "./viewer";
import { codeLang, highlightInto, loadHighlighter, HIGHLIGHT_MAX } from "./code";

const $ = (id: string) => document.getElementById(id)!;
const view = $("view");
let seq = 0;

if (new URLSearchParams(location.search).has("glass")) document.documentElement.classList.add("glass");

function lang() {
  let saved: string | null = null;
  try { saved = localStorage.getItem("lang"); } catch { /* ignore */ }
  const l = pickLang(saved);
  ctx.lang = l;
  document.documentElement.lang = l;
  document.documentElement.dir = LANGS[l]?.rtl ? "rtl" : "ltr";
  return translator(l);
}

async function show(h: Hit, query: string) {
  const my = ++seq;
  // Each await below may find a newer file already asked for.
  const isCurrent = () => my === seq;
  const t = lang();
  $("name").textContent = h.name;
  $("where").textContent = shortDir(h.path);
  // The arrow that closes points back at the bar, whichever way the text runs.
  $("keys").textContent = t("peekKeys", { close: document.documentElement.dir === "rtl" ? "→" : "←" });
  view.className = `pv-body pv-view pv-view-${viewKind(h) ?? "none"}`;
  view.replaceChildren();
  let pv: Preview | null = null;
  try { pv = await window.tansu.call<Preview>("preview", { doc_id: h.doc_id, chunk: h.chunk, query }); } catch { /* shown without it */ }
  if (!isCurrent()) return;
  const page = pv?.passages[pv.focus ?? 0]?.loc ?? null;
  const ok = await renderView(view, h, pv, viewKind(h) === "pdf" ? page : null, {
    tooBig: t("viewTooBig"),
    sheetMore: (n) => t("viewMoreRows", { n: nf().format(n) }),
    slide: (n) => t("viewSlide", { n }),
  }, isCurrent).catch(() => false);
  if (!isCurrent() || ok) return;
  const text = pv?.passages.map((p) => p.text).join("\n\n").trim();
  const el = document.createElement(text ? "article" : "div");
  el.className = text ? "pv-text pk-text" : "pv-note";
  el.dir = "auto";
  el.textContent = text || t("viewFailed");
  // Text recognised in a scan may not match the page: say so above it.
  if (text && (pv?.ocr || h.group === "image")) {
    const n = document.createElement("div");
    n.className = "pv-ocrnote";
    n.textContent = t("ocrNote");
    view.append(n);
  }
  view.append(el);
  const codeAs = text && ((h.group === "code" && !/^x?html?$/i.test(h.ext)) || (h.group === "text" && /^(md|markdown)$/i.test(h.ext))) ? codeLang(h.ext, h.name) : null;
  if (codeAs && text!.length <= HIGHLIGHT_MAX) {
    el.classList.add("mono", "code");
    el.dir = "ltr";
    if ((await loadHighlighter()) && isCurrent()) highlightInto(el, text!, [], codeAs);
  } else if (h.group === "code") el.classList.add("mono");
}

window.tansu.onPeek((h, query) => void show(h, query));
