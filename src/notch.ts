// The notch: a slim pill at the top of the screen that opens into a panel
// of small tools. The window passes clicks through until the pointer reaches
// the pill; module views are built only while the panel is open.

import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "./style.css";
import "./notch.css";
import { applyAppearance } from "./appearance";
import { pickLang, translator, LANGS, type AnyKey } from "./i18n";
import { icon, GROUP_ICON, shortDir, nf, type Hit, type AppState, type NotchPrefs, type NotchModule } from "./shared";
import { createElement, SkipBack, SkipForward, Play, Pause, Trash2, X, Gauge, Layers, ClipboardList, Music, Timer, Search, ExternalLink, type IconNode } from "lucide";

type Media = { title: string; artist: string; app: string; playing: boolean; canNext: boolean; canPrev: boolean; art?: string | null; unavailable?: boolean } | null;
type TimerT = { id: string; minutes: number; ends: number; total: number };
type ShelfItem = { path: string; name: string; exists: boolean; icon: string };

declare global {
  interface Window {
    tansuNotch: {
      init(): Promise<{ prefs: NotchPrefs; timers: TimerT[]; media: Media; busy: boolean; now: number }>;
      setLabels(l: { done: string; body: string }): Promise<void>;
      interactive(on: boolean): Promise<void>;
      expanded(on: boolean): Promise<void>;
      handoff(query: string): Promise<void>;
      openMain(): Promise<void>;
      openFile(path: string): Promise<void>;
      shelf(): Promise<ShelfItem[]>;
      shelfAdd(paths: string[]): Promise<void>;
      shelfRemove(path: string): Promise<void>;
      shelfClear(): Promise<void>;
      drag(path: string): void;
      timerStart(minutes: number): Promise<TimerT | null>;
      timerCancel(id: string): Promise<void>;
      mediaCmd(cmd: "toggle" | "next" | "prev"): Promise<void>;
      clipOn(): Promise<boolean>;
      clipList(): Promise<ClipEntry[]>;
      clipThumb(id: string, size: number): Promise<string>;
      clipCopy(id: string): Promise<void>;
      on(channel: string, fn: (...args: any[]) => void): void;
      __shot?: boolean;
    };
    __notchShot(cmd: string, arg?: string): void;
  }
}
type ClipEntry = { id: string; at: number; kind: "text" | "image" | "files"; text?: string; files?: string[] };

const N = window.tansuNotch;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pill = $("pill");
const pillTimer = $("pillTimer");
const panel = $("panel");
const body = $("body");
const tabs = $("tabs");
const nq = $<HTMLInputElement>("nq");

const ICON: Record<string, IconNode> = { SkipBack, SkipForward, Play, Pause, Trash2, X, Gauge, Layers, ClipboardList, Music, Timer, Search, ExternalLink };
function ic(name: string, size = 18) {
  const el = createElement(ICON[name]);
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("stroke-width", "1.75");
  el.setAttribute("aria-hidden", "true");
  return el;
}
const TAB_ICON: Record<NotchModule, string> = { search: "Search", status: "Gauge", shelf: "Layers", clip: "ClipboardList", media: "Music", timers: "Timer" };

let t = translator("en");
let prefs: NotchPrefs;
let timers: TimerT[] = [];
let media: Media = null;
let busy = false;
let skew = 0;
let expanded = false;
let interactive = false;
let tab: NotchModule = "status";
let hits: Hit[] = [];
let intentT = 0;
let leaveT = 0;
let unmountT = 0;
let tickT = 0;
let pollT = 0;
let searchT = 0;
let searchSeq = 0;
const now = () => Date.now() + skew;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function btn(cls: string, label: string, child: Node | string, onClick: () => void) {
  const b = el("button", cls);
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(child);
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
}

function lang() {
  let saved: string | null = null;
  try { saved = localStorage.getItem("lang"); } catch { /* ignore */ }
  const l = pickLang(saved);
  document.documentElement.lang = l;
  document.documentElement.dir = LANGS[l]?.rtl ? "rtl" : "ltr";
  t = translator(l);
  pill.setAttribute("aria-label", t("notchLabel"));
  nq.placeholder = t("notchSearchPh");
  void N.setLabels({ done: t("timerDone"), body: t("timerDoneBody") });
}

const modules = () => prefs.modules.filter((m) => m.on).map((m) => m.id);
const panelTabs = (): NotchModule[] => modules().filter((m) => m !== "search");

// ---- Pill ----------------------------------------------------------------------

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

function drawPill() {
  const next = modules().includes("timers") ? timers[0] : undefined;
  pill.classList.toggle("timing", !!next);
  pill.classList.toggle("busy", busy && modules().includes("status"));
  pillTimer.hidden = !next;
  if (next) {
    if (!pillTimer.firstChild) pillTimer.append(ic("Timer", 14), el("span", "ptext"));
    pillTimer.querySelector(".ptext")!.textContent = clock(next.ends - now());
  } else pillTimer.replaceChildren();
}

function tick() {
  drawPill();
  if (expanded && tab === "timers") drawTimerList();
}
function syncTicker() {
  clearInterval(tickT);
  tickT = 0;
  if (timers.length) tickT = window.setInterval(tick, 1000);
  tick();
}

// ---- Opening and closing -------------------------------------------------------

function setInteractive(on: boolean) {
  if (interactive === on) return;
  interactive = on;
  pill.classList.toggle("hot", on);
  void N.interactive(on);
}

function expand(to?: NotchModule) {
  clearTimeout(intentT);
  clearTimeout(leaveT);
  clearTimeout(unmountT);
  if (to) tab = to;
  if (!panelTabs().includes(tab)) tab = panelTabs()[0] ?? "status";
  setInteractive(true);
  if (expanded) return render();
  expanded = true;
  void N.expanded(true);
  document.body.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  drawHead();
  render();
}

function collapse() {
  clearTimeout(intentT);
  clearTimeout(leaveT);
  if (!expanded) return setInteractive(false);
  expanded = false;
  document.body.classList.remove("open");
  panel.setAttribute("aria-hidden", "true");
  stopPolling();
  nq.blur();
  interactive = false;
  pill.classList.remove("hot");
  void N.expanded(false);
  // Views are kept for a moment in case it opens again, then let go.
  unmountT = window.setTimeout(() => { body.replaceChildren(); hits = []; nq.value = ""; }, 30000);
}

function scheduleCollapse() {
  if (!expanded || leaveT) return;
  if (document.activeElement === nq && nq.value.trim()) return;
  leaveT = window.setTimeout(() => { leaveT = 0; collapse(); }, 320);
}
function keepOpen() {
  clearTimeout(leaveT);
  leaveT = 0;
}

function within(r: DOMRect, x: number, y: number, padX: number, padY: number) {
  return x >= r.left - padX && x <= r.right + padX && y >= r.top - padY && y <= r.bottom + padY;
}

document.addEventListener("mousemove", (e) => {
  if (expanded) {
    if (within(panel.getBoundingClientRect(), e.clientX, e.clientY, 4, 4)) keepOpen();
    else scheduleCollapse();
    return;
  }
  const r = pill.getBoundingClientRect();
  const hot = within(r, e.clientX, e.clientY, 18, 0) && e.clientY <= r.bottom + 10;
  if (hot && !interactive) {
    setInteractive(true);
    if (prefs.open === "hover") intentT = window.setTimeout(() => expand(), 170);
  } else if (!hot && interactive) {
    clearTimeout(intentT);
    setInteractive(false);
  }
});
document.documentElement.addEventListener("mouseleave", () => {
  if (expanded) scheduleCollapse();
  else { clearTimeout(intentT); setInteractive(false); }
});
pill.addEventListener("click", () => expand());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") collapse();
});
nq.addEventListener("blur", () => setTimeout(() => {
  if (expanded && !panel.matches(":hover")) scheduleCollapse();
}, 0));

// Files dragged to the top of the screen open the shelf.
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
document.addEventListener("dragenter", (e) => {
  if (!hasFiles(e) || !modules().includes("shelf")) return;
  expand("shelf");
});
document.addEventListener("dragover", (e) => {
  if (!hasFiles(e) || !modules().includes("shelf")) return;
  e.preventDefault();
  keepOpen();
  if (tab !== "shelf") expand("shelf");
  body.classList.add("dropping");
});
document.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) { body.classList.remove("dropping"); scheduleCollapse(); }
});
document.addEventListener("drop", (e) => {
  body.classList.remove("dropping");
  if (!hasFiles(e)) return;
  e.preventDefault();
  const paths = [...(e.dataTransfer?.files ?? [])].map((f) => window.tansu.pathForFile(f)).filter(Boolean);
  if (paths.length) void N.shelfAdd(paths);
});

// ---- Header: search and tabs -----------------------------------------------------

function drawHead() {
  const on = modules().includes("search");
  $("searchBox").hidden = !on;
  if (!$("searchIcon").firstChild) $("searchIcon").append(ic("Search", 16));
  tabs.replaceChildren(...panelTabs().map((m) => {
    const b = btn("ntab", t(`nm_${m}` as AnyKey), ic(TAB_ICON[m], 17), () => { tab = m; nq.value = ""; hits = []; drawHead(); render(); });
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(m === tab && !nq.value.trim()));
    b.classList.toggle("on", m === tab && !nq.value.trim());
    return b;
  }));
}

nq.addEventListener("input", () => {
  clearTimeout(searchT);
  drawHead();
  if (!nq.value.trim()) { hits = []; return render(); }
  searchT = window.setTimeout(runSearch, 160);
});
nq.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && nq.value.trim()) {
    e.preventDefault();
    const q = nq.value;
    collapse();
    void N.handoff(q);
  } else if (e.key === "ArrowDown") {
    (body.querySelector(".nhit") as HTMLElement | null)?.focus();
    e.preventDefault();
  }
});

async function runSearch() {
  const my = ++searchSeq;
  const query = nq.value.trim();
  let r: Hit[] | { hits: Hit[] } = [];
  try { r = await window.tansu.call<Hit[] | { hits: Hit[] }>("search", { query, limit: 5, tz_offset_minutes: -new Date().getTimezoneOffset() }); } catch { /* engine busy */ }
  if (my !== searchSeq || !expanded) return;
  hits = (Array.isArray(r) ? r : r.hits ?? []).slice(0, 5);
  render();
}

// ---- Module views ------------------------------------------------------------------

function render() {
  if (!expanded) return;
  stopPolling();
  body.dataset.view = nq.value.trim() ? "search" : tab;
  if (nq.value.trim()) return drawSearch();
  ({ status: drawStatus, shelf: drawShelf, clip: drawClip, media: drawMedia, timers: drawTimers, search: drawStatus }[tab] ?? drawStatus)();
}

function drawSearch() {
  const list = el("div", "nhits");
  for (const h of hits) {
    const row = el("button", "nhit");
    row.type = "button";
    const name = el("span", "nhname", h.name);
    name.dir = "auto";
    const dir = el("span", "nhdir", shortDir(h.path));
    dir.dir = "ltr";
    const text = el("span", "nhtext");
    text.append(name, dir);
    row.append(icon(GROUP_ICON[h.group] ?? "File", 18), text);
    row.onclick = () => { void N.openFile(h.path); collapse(); };
    row.onkeydown = (e) => {
      const sib = e.key === "ArrowDown" ? row.nextElementSibling : e.key === "ArrowUp" ? row.previousElementSibling : null;
      if (sib) { (sib as HTMLElement).focus(); e.preventDefault(); } else if (e.key === "ArrowUp") nq.focus();
    };
    list.append(row);
  }
  const hint = el("p", "nhint", t("notchEnterHint"));
  body.replaceChildren(list, hint);
}

function startPolling(fn: () => Promise<void>, ms: number) {
  stopPolling();
  void fn();
  pollT = window.setInterval(() => void fn(), ms);
}
function stopPolling() {
  clearInterval(pollT);
  pollT = 0;
}

function drawStatus() {
  const line = el("p", "nbig");
  const sub = el("p", "nsub");
  sub.dir = "auto";
  const bar = el("div", "nbar");
  const fill = el("i");
  bar.append(fill);
  const open = btn("nlink", t("openTansu"), t("openTansu"), () => { void N.openMain(); collapse(); });
  open.prepend(ic("ExternalLink", 15));
  body.replaceChildren(line, bar, sub, open);
  startPolling(async () => {
    let s: AppState;
    try { s = await window.tansu.call<AppState>("state"); } catch { return; }
    const p = s.progress;
    let frac = -1;
    if (s.repairing) line.textContent = t("repairing");
    else if (s.paused) line.textContent = t(`paused_${s.pause_reason || "user"}` as AnyKey);
    else if (p.phase === "scanning") line.textContent = t("scanning", { n: nf().format(p.files_seen) });
    else if (p.phase === "indexing") {
      line.textContent = t("indexing", { done: nf().format(p.indexed + p.failed), total: nf().format(p.to_index) });
      frac = p.to_index ? (p.indexed + p.failed) / p.to_index : 0;
    } else line.textContent = t("ready", { n: nf().format(s.stats.docs) });
    sub.textContent = p.phase !== "idle" && p.current ? p.current.split(/[\\/]/).pop() ?? "" : s.stats.failed ? t("failed", { n: nf().format(s.stats.failed) }) : "";
    bar.hidden = frac < 0;
    fill.style.transform = `scaleX(${Math.max(0.02, Math.min(1, frac))})`;
  }, 1500);
}

async function drawShelf() {
  const items = await N.shelf().catch(() => [] as ShelfItem[]);
  if (!expanded || tab !== "shelf" || nq.value.trim()) return;
  if (!items.length) {
    const empty = el("div", "nempty");
    empty.append(ic("Layers", 26), el("p", "", t("shelfEmpty")));
    return body.replaceChildren(empty);
  }
  const grid = el("div", "nshelf");
  for (const it of items) {
    const tile = el("div", "ntile");
    tile.classList.toggle("gone", !it.exists);
    tile.title = it.exists ? it.path : `${it.path}\n${t("shelfGone")}`;
    tile.draggable = it.exists;
    const img = el("img");
    if (it.icon) img.src = it.icon;
    img.alt = "";
    const name = el("span", "ntname", it.name);
    name.dir = "auto";
    tile.append(img, name, btn("ntx", t("shelfRemove"), ic("X", 13), () => void N.shelfRemove(it.path)));
    tile.ondragstart = (e) => { e.preventDefault(); N.drag(it.path); };
    tile.ondblclick = () => { if (it.exists) void N.openFile(it.path); };
    grid.append(tile);
  }
  const clear = btn("nlink", t("shelfClear"), t("shelfClear"), () => void N.shelfClear());
  clear.prepend(ic("Trash2", 15));
  body.replaceChildren(grid, clear);
}

const ago = (ms: number) => {
  const s = Math.round((Date.now() - ms) / 1000);
  const rtf = new Intl.RelativeTimeFormat(document.documentElement.lang, { numeric: "auto", style: "narrow" });
  if (s < 60) return rtf.format(-s, "second");
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / 86400), "day");
};

async function drawClip() {
  const [on, list] = await Promise.all([N.clipOn().catch(() => false), N.clipList().catch(() => [] as ClipEntry[])]);
  if (!expanded || tab !== "clip" || nq.value.trim()) return;
  if (!on || !list.length) {
    const off = el("div", "nempty");
    off.append(ic("ClipboardList", 26), el("p", "", on ? t("clipEmpty") : t("clipOff")));
    return body.replaceChildren(off);
  }
  const rows = el("div", "nclips");
  for (const c of list.slice(0, 6)) {
    const row = el("button", "nclip");
    row.type = "button";
    const main = el("span", "ncmain");
    main.dir = "auto";
    if (c.kind === "text") main.textContent = (c.text ?? "").replace(/\s+/g, " ").trim();
    else if (c.kind === "files") main.textContent = (c.files ?? []).map((f) => f.split(/[\\/]/).pop()).join(", ");
    else {
      const img = el("img", "ncimg");
      img.alt = "";
      void N.clipThumb(c.id, 96).then((u) => { if (u) img.src = u; });
      main.append(img);
    }
    row.append(main, el("span", "nctime", ago(c.at)));
    row.onclick = async () => {
      await N.clipCopy(c.id).catch(() => {});
      row.classList.add("done");
      row.querySelector(".nctime")!.textContent = t("copied");
    };
    rows.append(row);
  }
  body.replaceChildren(rows);
}

function drawMedia() {
  const m = media;
  if (!m || m.unavailable) {
    const none = el("div", "nempty");
    none.append(ic("Music", 26), el("p", "", m?.unavailable ? t("mediaNoTool") : t("mediaNone")));
    return body.replaceChildren(none);
  }
  const wrap = el("div", "nmedia");
  const art = el("div", "nart");
  if (m.art) {
    const img = el("img");
    img.src = m.art;
    img.alt = "";
    art.append(img);
  } else art.append(ic("Music", 30));
  const info = el("div", "ninfo");
  const title = el("p", "nmtitle", m.title);
  title.dir = "auto";
  const artist = el("p", "nmartist", m.artist);
  artist.dir = "auto";
  const ctl = el("div", "nctl");
  // Media keys keep their direction whatever way the text runs.
  ctl.dir = "ltr";
  const prev = btn("nround", t("mediaPrev"), ic("SkipBack", 18), () => void N.mediaCmd("prev"));
  prev.disabled = !m.canPrev;
  const play = btn("nround nplay", t(m.playing ? "mediaPause" : "mediaPlay"), ic(m.playing ? "Pause" : "Play", 20), () => void N.mediaCmd("toggle"));
  const next = btn("nround", t("mediaNext"), ic("SkipForward", 18), () => void N.mediaCmd("next"));
  next.disabled = !m.canNext;
  ctl.append(prev, play, next);
  info.append(title, artist, ctl);
  wrap.append(art, info);
  body.replaceChildren(wrap);
}

function drawTimers() {
  const quick = el("div", "nquick");
  for (const m of [5, 10, 25]) quick.append(btn("nchip", t("timerMin", { n: nf().format(m) }), t("timerMin", { n: nf().format(m) }), () => void N.timerStart(m)));
  const custom = el("form", "ncustom");
  const input = el("input");
  input.type = "number";
  input.min = "1";
  input.max = "1440";
  input.placeholder = t("timerCustom");
  input.setAttribute("aria-label", t("timerCustom"));
  const go = el("button", "nchip strong", t("timerStart"));
  go.type = "submit";
  custom.append(input, go);
  custom.onsubmit = (e) => {
    e.preventDefault();
    const v = Number(input.value);
    if (v > 0) { void N.timerStart(v); input.value = ""; }
  };
  quick.append(custom);
  body.replaceChildren(quick, el("div", "ntimers"));
  drawTimerList();
}

function drawTimerList() {
  const list = body.querySelector(".ntimers");
  if (!list) return;
  if (!timers.length) return void list.replaceChildren(el("p", "nsub", t("timerNone")));
  list.replaceChildren(...timers.map((x) => {
    const row = el("div", "ntimer");
    const left = x.ends - now();
    const ring = el("i", "nring");
    ring.style.setProperty("--p", String(1 - Math.max(0, left) / x.total));
    const time = el("span", "nttime", clock(left));
    time.dir = "ltr";
    row.append(ring, time, el("span", "ntlabel", t("timerMin", { n: nf().format(x.minutes) })), btn("ntx", t("timerStop"), ic("X", 14), () => void N.timerCancel(x.id)));
    return row;
  }));
}

// ---- Events from the app -------------------------------------------------------------

function applyPrefs(p: NotchPrefs) {
  prefs = p;
  document.body.dataset.open = p.open;
  drawPill();
  if (expanded) { drawHead(); render(); }
}

N.on("notch-prefs", (p: NotchPrefs) => applyPrefs(p));
N.on("notch-timers", (list: TimerT[]) => { timers = list; syncTicker(); if (expanded && tab === "timers") drawTimerList(); });
N.on("notch-timer-done", () => {
  pill.classList.remove("ding");
  void pill.offsetWidth;
  pill.classList.add("ding");
});
N.on("notch-media", (m: Media) => { media = m; if (expanded && tab === "media" && !nq.value.trim()) drawMedia(); });
N.on("notch-busy", (b: boolean) => { busy = b; drawPill(); });
N.on("notch-shelf", () => { if (expanded && tab === "shelf") void drawShelf(); });
N.on("notch-clip-changed", () => { if (expanded && tab === "clip") void drawClip(); });
window.addEventListener("storage", (e) => {
  if (e.key === "lang" || e.key === null) { lang(); if (expanded) { drawHead(); render(); } }
});

// Development aid for screenshots (TANSU_SHOT_NOTCH in electron/notch.cjs).
window.__notchShot = (cmd, arg) => {
  if (cmd === "open") { nq.value = ""; hits = []; expand(arg as NotchModule); drawHead(); }
  else if (cmd === "collapse") collapse();
  else if (cmd === "type") { nq.value = arg ?? ""; nq.dispatchEvent(new Event("input")); }
  else if (cmd === "theme") { try { localStorage.setItem("theme", arg ?? "dark"); } catch { /* ignore */ } applyAppearance(); }
};

void (async () => {
  lang();
  const s = await N.init();
  skew = s.now - Date.now();
  timers = s.timers;
  media = s.media;
  busy = s.busy;
  applyPrefs(s.prefs);
  syncTicker();
})();
