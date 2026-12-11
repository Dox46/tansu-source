// The launcher: one field over any window, on the global shortcut. What is
// typed is worked out (sums, units, times), matched against installed apps,
// Tansu's files, emoji, clipboard history and a few commands, and offered as
// web searches; the results come in sections, best first, in one list that
// the arrows walk through. Enter does the first action of the selected
// result; Ctrl+K (Command-K) shows all of them.

import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/lora/400.css";
import "./style.css";
import "./launcher.css";
import "./appearance";
import { pickLang, translator, LANGS } from "./i18n";
import { launcherTranslator, type LKey } from "./i18n-launcher";
import { xTranslator } from "./i18n-extras";
import { savedSearches, aliases, aliasOwner, setAlias, accelerator, type SavedSearch } from "./saved";
import {
  ctx, icon as sharedIcon, GROUP_ICON, HAS_THUMB, marked, plainWords, nameRanges, shortDir, thumbUrl, nf, modKey,
  IS_MAC, MOD, isOffline, keyLabel, type Hit, type Group,
} from "./shared";
import { calculate, type Calc } from "./calc";
import { matchScore, foldText } from "./launcher-match";
import { loadEmoji, emojiReady, matchEmoji, searchEmoji, withTone, type Emoji } from "./launcher-emoji";
import { loadArt, emojiNode, fillWithEmoji } from "./emoji-art";
import {
  createElement, Calculator, AppWindow, Globe, Smile, ClipboardList, ArrowRight, Sparkles, Settings2, ArrowLeft, Link,
  Search, Copy, ClipboardPaste, Pin, PinOff, Trash2, Eraser, Eye, PanelsTopLeft, ExternalLink, Check, Image as ImageIcon,
  Files, Type, ToggleLeft, ToggleRight, FolderOpen, Hand, Clock, CalendarDays, Ruler, type IconNode,
} from "lucide";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const q = $<HTMLInputElement>("q");
const body = $("body");
const list = $("list");
const side = $("side");
const foot = $("foot");
const panel = $("panel");
const toastEl = $("toast");
const L = window.tansuLauncher;

if (new URLSearchParams(location.search).has("glass")) document.documentElement.classList.add("glass");
if (IS_MAC) document.documentElement.classList.add("mac");

let lang = "en";
let t = translator(lang);
let lt = launcherTranslator(lang);
let xt = xTranslator(lang);
const ltEn = launcherTranslator("en");
const xtEn = xTranslator("en");

function applyLang() {
  let saved: string | null = null;
  try { saved = localStorage.getItem("lang"); } catch { /* ignore */ }
  lang = pickLang(saved);
  t = translator(lang);
  lt = launcherTranslator(lang);
  xt = xTranslator(lang);
  ctx.lang = lang;
  document.documentElement.lang = lang;
  document.documentElement.dir = LANGS[lang]?.rtl ? "rtl" : "ltr";
  $("aiLabel").textContent = lt("askAI");
  const home = $("homeBtn");
  home.replaceChildren(el("span", "lx-mark"), el("span", "", lt("cmdTansu")), ...keyCaps({ key: "o", mod: true }));
  $("ai").title = lt("askAISetup");
  const ab = $("actionsBtn");
  ab.replaceChildren(document.createTextNode(lt("actions")), ...keyCaps({ key: "k", mod: true }));
  setPlaceholder();
}

const ICONS: Record<string, IconNode> = {
  Calculator, AppWindow, Globe, Smile, ClipboardList, ArrowRight, Sparkles, Settings2, ArrowLeft, Link, Search, Copy,
  ClipboardPaste, Pin, PinOff, Trash2, Eraser, Eye, PanelsTopLeft, ExternalLink, Check, Image: ImageIcon, Files, Type,
  ToggleLeft, ToggleRight, FolderOpen, Hand, Clock, CalendarDays, Ruler,
};
function ic(name: string, size = 18) {
  if (!ICONS[name]) return sharedIcon(name, size);
  const el = createElement(ICONS[name]);
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("stroke-width", "1.75");
  el.setAttribute("aria-hidden", "true");
  return el;
}
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

type Shortcut = { key: string; mod?: boolean; shift?: boolean };
const ENTER: Shortcut = { key: "Enter" };
const MOD_ENTER: Shortcut = { key: "Enter", mod: true };
const KEY_NAMES: Record<string, string> = { Enter: "↵", Backspace: "⌫", Delete: "Del", ArrowRight: "→", ArrowLeft: "←", Tab: "Tab" };
function keyCaps(s: Shortcut) {
  const parts: string[] = [];
  if (s.mod) parts.push(MOD);
  if (s.shift) parts.push(IS_MAC ? "⇧" : "Shift");
  parts.push(KEY_NAMES[s.key] ?? s.key.toUpperCase());
  return parts.map((p) => el("kbd", "", p));
}
const keyMatches = (s: Shortcut, e: KeyboardEvent) =>
  e.key.toLowerCase() === s.key.toLowerCase() && !!s.mod === modKey(e) && !!s.shift === e.shiftKey && !e.altKey &&
  (IS_MAC ? !e.ctrlKey : !e.metaKey);

type Action = { label: string; icon: string; keys?: Shortcut; run: () => unknown };
type Kind = "calc" | "app" | "file" | "emoji" | "clip" | "web" | "link" | "cmd" | "setting" | "more" | "saved";
type Item = {
  key: string;
  kind: Kind;
  title: string;
  subtitle?: string;
  accessory?: string;
  leading?: () => HTMLElement;
  actions: Action[];
  hit?: Hit;
  calc?: Calc;
  emoji?: Emoji;
  clip?: ClipEntry;
  ranges?: [number, number][];
  off?: boolean;
};
type Section = { id: string; title: string; layout?: "list" | "grid" | "card"; score: number; items: Item[]; note?: HTMLElement };

type Mode = "root" | "emoji" | "clip" | "settings";
let mode: Mode = "root";
let rootQuery = "";
let sections: Section[] = [];
let items: Item[] = [];
let selected = 0;
let panelOpen = false;
let panelSel = 0;

let apps: LauncherApp[] = [];
const appIcons = new Map<string, string>();
const iconWaiting = new Set<string>();
let systemLangs: string[] = [];
let prefs: LauncherPrefs = { clipboard: false, web: ["google", "duckduckgo"], engines: ["google", "duckduckgo", "bing", "wikipedia", "youtube"],
  clipIgnore: [], clipRetention: "n", clipKeep: 200 };
let clips: ClipEntry[] = [];
const clipThumbs = new Map<string, string>();
let browsers: { id: string; name: string }[] | null = null;
let hits: Hit[] = [];
let hitsFor = "";
let seq = 0;
let tone = 0;
try { tone = Number(localStorage.getItem("lx-tone") || 0) || 0; } catch { /* ignore */ }

const enc = encodeURIComponent;
const WIKI_LANGS = new Set(["en", "fr", "es", "pt", "de", "ru", "ar", "hi", "zh", "ja", "ko", "id"]);
const ENGINES: Record<string, { name: string; letter: string; url: (q: string) => string }> = {
  google: { name: "Google", letter: "G", url: (s) => `https://www.google.com/search?q=${enc(s)}` },
  duckduckgo: { name: "DuckDuckGo", letter: "D", url: (s) => `https://duckduckgo.com/?q=${enc(s)}` },
  bing: { name: "Bing", letter: "B", url: (s) => `https://www.bing.com/search?q=${enc(s)}` },
  wikipedia: { name: "Wikipedia", letter: "W", url: (s) => `https://${WIKI_LANGS.has(lang) ? lang : "en"}.wikipedia.org/w/index.php?search=${enc(s)}` },
  youtube: { name: "YouTube", letter: "Y", url: (s) => `https://www.youtube.com/results?search_query=${enc(s)}` },
};

// Endings that make "word.ending" a web address rather than a file name.
const TLD = new Set(("com org net io dev app ai co fr de uk in es it nl eu info edu gov me tv ly gg xyz ru jp cn br ca au ch be se no pl us " +
  "at dk fi pt cz ie nz za mx ar kr tw hk sg id my th vn tr gr hu ro ua il ae sa ng ke page site blog shop store tech cloud online").split(" "));
function asUrl(s: string): string | null {
  const text = s.trim();
  if (/\s/.test(text) || text.length > 2000) return null;
  if (/^https?:\/\/\S+$/i.test(text)) { try { return new URL(text).toString(); } catch { return null; } }
  const m = /^(?:www\.)?((?:[\p{L}\d-]+\.)+([a-z]{2,}))(?::\d+)?(?:[/?#]\S*)?$/iu.exec(text);
  if (m && (TLD.has(m[2].toLowerCase()) || /^www\./i.test(text))) { try { return new URL("https://" + text).toString(); } catch { return null; } }
  if (/^localhost:\d+(\/\S*)?$/i.test(text)) return "http://" + text;
  return null;
}

function glyph(name: string, cls = "") {
  const s = el("span", `lx-glyph ${cls}`);
  s.append(ic(name, 17));
  return s;
}
function fileTile(h: { group: Group; path: string }) {
  const s = el("span", `lx-glyph file g-${h.group}`);
  s.append(ic(GROUP_ICON[h.group] ?? "File", 16));
  if (HAS_THUMB.has(h.group)) {
    const img = new Image();
    img.alt = "";
    img.src = thumbUrl(h.path, 64);
    img.onload = () => { s.classList.add("thumb"); s.replaceChildren(img); };
  }
  return s;
}
function appTile(a: LauncherApp) {
  const s = el("span", "lx-glyph app");
  const url = appIcons.get(a.id);
  if (url) {
    const img = new Image();
    img.alt = "";
    img.src = url;
    s.append(img);
    s.classList.add("pic");
  } else {
    s.append(ic("AppWindow", 17));
    if (!appIcons.has(a.id)) wantIcon(a.id);
  }
  return s;
}
let iconTimer: number | undefined;
function wantIcon(id: string) {
  iconWaiting.add(id);
  clearTimeout(iconTimer);
  iconTimer = window.setTimeout(async () => {
    const ids = [...iconWaiting].slice(0, 40);
    ids.forEach((i) => iconWaiting.delete(i));
    const got = await L.appIcons(ids).catch(() => ({} as Record<string, string>));
    let any = false;
    for (const i of ids) { appIcons.set(i, got[i] ?? ""); if (got[i]) any = true; }
    if (any) {
      list.querySelectorAll<HTMLElement>("[data-app]").forEach((row) => {
        const url = appIcons.get(row.dataset.app!);
        const g = row.querySelector(".lx-glyph");
        if (url && g && !g.classList.contains("pic")) {
          const img = new Image();
          img.alt = "";
          img.src = url;
          g.replaceChildren(img);
          g.classList.add("pic");
        }
      });
    }
  }, 30);
}
function engineTile(id: string) {
  const s = el("span", `lx-glyph engine e-${id}`, ENGINES[id]?.letter ?? "?");
  return s;
}

let toastTimer: number | undefined;
function toast(text: string, iconName = "Check", ms = 2600) {
  toastEl.replaceChildren(ic(iconName, 14), el("span", "", text));
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("on"), ms);
  if (body.hidden) showBody(true);
}
const hide = () => window.tansu.hideLauncher().catch(() => {});
function doneWith(text: string) {
  toast(text);
  window.setTimeout(hide, 650);
}

async function copyText(text: string) {
  await L.copy(text);
  doneWith(lt("copied"));
}
async function pasteWhat(what: { text: string } | { clip: string }) {
  const r = await L.paste(what).catch(() => "copied" as PasteResult);
  if (r === "permission") toast(lt("macAccess"), "Hand", 9000);
}

function askAI(query: string) {
  void query;
  toast(lt("askAISetup"), "Sparkles", 3200);
}

const ROOT_FILES = 6;
const ROOT_APPS = 5;
const ROOT_EMOJI = 12;

function calcItem(c: Calc): Item {
  return {
    key: "calc", kind: "calc", title: c.right.value, calc: c,
    actions: [
      { label: lt("copyAnswer"), icon: "Copy", keys: ENTER, run: () => copyText(c.copy) },
      { label: lt("pasteAnswer"), icon: "ClipboardPaste", keys: MOD_ENTER, run: () => pasteWhat({ text: c.copy }) },
    ],
  };
}

function appItem(a: LauncherApp): Item {
  return {
    key: "app:" + a.id, kind: "app", title: a.name, accessory: lt("t_app"), leading: () => appTile(a),
    actions: [
      { label: lt("open"), icon: "AppWindow", keys: ENTER, run: async () => { hide(); await L.openApp(a.id).catch(() => toast(lt("openFailed"), "AppWindow")); } },
      ...(a.path ? [
        { label: lt("showFolder"), icon: "FolderOpen", keys: MOD_ENTER, run: async () => { hide(); await L.revealApp(a.id).catch(() => {}); } },
        { label: lt("copyPath"), icon: "Copy", keys: { key: "c", mod: true, shift: true }, run: () => copyText(a.path) },
      ] : []),
    ],
  };
}

function fileItem(h: Hit, words: string[]): Item {
  const offline = isOffline(h.path);
  return {
    key: "file:" + h.path, kind: "file", title: h.name, hit: h, ranges: nameRanges(h.name, words),
    subtitle: shortDir(h.path),
    accessory: offline ? t("driveOffline") : h.loc ? t("page", { n: h.loc }) : undefined,
    leading: () => fileTile(h),
    actions: [
      { label: lt("open"), icon: "ExternalLink", keys: ENTER, run: () => { window.tansu.openFile(h.path).catch(() => {}); hide(); } },
      { label: lt("showFolder"), icon: "FolderOpen", keys: MOD_ENTER, run: () => { window.tansu.revealFile(h.path).catch(() => {}); hide(); } },
      { label: lt("preview"), icon: "Eye", keys: { key: "ArrowRight" }, run: () => { peeking = true; peekSel(); } },
      { label: lt("copyPath"), icon: "Copy", keys: { key: "c", mod: true, shift: true }, run: () => copyText(h.path) },
      { label: lt("showAll"), icon: "PanelsTopLeft", keys: { key: "o", mod: true }, run: () => window.tansu.openMain(q.value) },
    ],
  };
}

function emojiItem(em: Emoji): Item {
  const e = withTone(em, tone);
  return {
    key: "emoji:" + em.i, kind: "emoji", title: em.name, emoji: em,
    actions: [
      { label: lt("copyEmoji"), icon: "Copy", keys: ENTER, run: () => copyText(e) },
      { label: lt("pasteEmoji"), icon: "ClipboardPaste", keys: MOD_ENTER, run: () => pasteWhat({ text: e }) },
      { label: lt("copyName"), icon: "Type", keys: { key: "c", mod: true, shift: true }, run: () => copyText(em.name) },
      ...(em.tones ? toneActions() : []),
    ],
  };
}
function toneActions(): Action[] {
  const d = emojiReady();
  const names = [lt("toneDefault"), ...(d?.tones ?? [])];
  return names.map((n, i) => ({
    label: `${lt("skinTone")}: ${n}${i === tone ? "  ✓" : ""}`, icon: "Hand",
    run: () => setTone(i),
  }));
}
function setTone(i: number) {
  tone = i;
  try { localStorage.setItem("lx-tone", String(i)); } catch { /* ignore */ }
  refresh();
}

function clipTitle(c: ClipEntry) {
  if (c.kind === "image") return `${lt("clipImage")} ${c.width ?? ""}×${c.height ?? ""}`;
  if (c.kind === "files") return c.files!.length === 1 ? c.files![0].split(/[\\/]/).pop()! : lt("clipFiles", { n: nf().format(c.files!.length) });
  return (c.text ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
}
const rtfAgo = (ms: number) => {
  const s = (ms - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  const a = Math.abs(s);
  if (a < 60) return rtf.format(Math.round(s), "second");
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86400), "day");
};
function clipItem(c: ClipEntry): Item {
  return {
    key: "clip:" + c.id, kind: "clip", title: clipTitle(c), clip: c, accessory: mode === "clip" ? undefined : rtfAgo(c.at),
    leading: () => c.kind === "image" ? clipThumbTile(c) : glyph(c.kind === "files" ? "Files" : "Type", "clip"),
    actions: [
      { label: lt("copy"), icon: "Copy", keys: ENTER, run: async () => { await L.clipCopy(c.id); doneWith(lt("copied")); } },
      { label: lt("paste"), icon: "ClipboardPaste", keys: MOD_ENTER, run: () => pasteWhat({ clip: c.id }) },
      c.pinned
        ? { label: lt("unpin"), icon: "PinOff", keys: { key: "p", mod: true }, run: () => L.clipPin(c.id, false) }
        : { label: lt("pin"), icon: "Pin", keys: { key: "p", mod: true }, run: () => L.clipPin(c.id, true) },
      { label: lt("remove"), icon: "Trash2", keys: { key: "d", mod: true }, run: () => L.clipDelete(c.id) },
      { label: lt("clearAll"), icon: "Eraser", keys: { key: "d", mod: true, shift: true }, run: clearHistory },
    ],
  };
}
let clearArmed = 0;
function clearHistory() {
  if (Date.now() - clearArmed > 4000) {
    clearArmed = Date.now();
    toast(lt("clearConfirm"), "Eraser", 4000);
    return;
  }
  clearArmed = 0;
  void L.clipClear();
}
function clipThumbTile(c: ClipEntry) {
  const s = el("span", "lx-glyph clip pic");
  const set = (url: string) => { const img = new Image(); img.alt = ""; img.src = url; s.replaceChildren(img); };
  const known = clipThumbs.get(c.id + ":64");
  if (known) set(known);
  else {
    s.append(ic("Image", 16));
    L.clipThumb(c.id, 64).then((u) => { if (u) { clipThumbs.set(c.id + ":64", u); set(u); } }).catch(() => {});
  }
  return s;
}

function webItems(query: string): Item[] {
  const out: Item[] = [];
  for (const id of prefs.web) {
    const eng = ENGINES[id];
    if (!eng) continue;
    const url = eng.url(query);
    out.push({
      key: "web:" + id, kind: "web", title: lt("search", { name: eng.name }), accessory: lt("t_web"), leading: () => engineTile(id),
      actions: urlActions(url),
    });
  }
  return out;
}
function urlActions(url: string): Action[] {
  const acts: Action[] = [{ label: lt("open"), icon: "Globe", keys: ENTER, run: () => { hide(); void L.openUrl(url); } }];
  for (const b of browsers ?? []) acts.push({ label: lt("openIn", { name: b.name }), icon: "AppWindow", run: () => { hide(); void L.openUrl(url, b.id); } });
  acts.push({ label: lt("copyLink"), icon: "Link", keys: { key: "c", mod: true, shift: true }, run: () => copyText(url) });
  return acts;
}
function linkItem(url: string): Item {
  let shown = url;
  try { const u = new URL(url); shown = u.host + (u.pathname === "/" ? "" : u.pathname) + u.search; } catch { /* as is */ }
  return { key: "link", kind: "link", title: lt("openLink", { url: shown }), accessory: lt("t_link"), leading: () => glyph("Globe", "link"), actions: urlActions(url) };
}

type Cmd = { id: string; title: string; en: string; words: string[]; icon: string; run: () => unknown };
function commands(): Cmd[] {
  const on = prefs.clipboard;
  return [
    { id: "clip", title: lt("cmdClip"), en: ltEn("cmdClip"), words: ["clipboard", "paste", "history", "copied"], icon: "ClipboardList", run: () => enterMode("clip") },
    { id: "calc", title: lt("s_calc"), en: ltEn("s_calc"), words: ["calculator", "math", "convert"], icon: "Calculator", run: () => hint(lt("calcHint")) },
    { id: "files", title: lt("cmdFiles"), en: ltEn("cmdFiles"), words: ["files", "documents", "search"], icon: "Search", run: () => hint(lt("filesHint")) },
    { id: "emoji", title: lt("cmdEmoji"), en: ltEn("cmdEmoji"), words: ["emoji", "emoticon", "smiley", "symbols"], icon: "Smile", run: () => enterMode("emoji") },
    { id: "cliptoggle", title: on ? lt("cmdClipOff") : lt("cmdClipOn"), en: on ? ltEn("cmdClipOff") : ltEn("cmdClipOn"), words: ["clipboard"], icon: on ? "ToggleRight" : "ToggleLeft", run: () => setClipboard(!on) },
    ...(on ? [{
      id: "clippause", title: clipPaused() ? xt("cmdClipResume") : xt("cmdClipPause"), en: clipPaused() ? xtEn("cmdClipResume") : xtEn("cmdClipPause"),
      words: ["clipboard", "pause", "private", "resume"], icon: clipPaused() ? "Play" : "Timer", run: () => pauseClipboard(!clipPaused()),
    }] : []),
    { id: "settings", title: lt("cmdSettings"), en: ltEn("cmdSettings"), words: ["settings", "preferences", "web search", "launcher"], icon: "Settings2", run: () => enterMode("settings") },
    { id: "tansu", title: lt("cmdTansu"), en: ltEn("cmdTansu"), words: ["tansu", "search files"], icon: "PanelsTopLeft", run: () => { void window.tansu.openMain(""); } },
  ];
}
const clipPaused = () => (prefs.pausedUntil ?? 0) > Date.now();
async function pauseClipboard(on: boolean) {
  prefs.pausedUntil = await L.clipPause(on ? 5 : 0).catch(() => 0);
  doneWith(on ? xt("clipPausedToast") : xt("clipResumedToast"));
}

function savedItem(s: SavedSearch): Item {
  return {
    key: "saved:" + s.id, kind: "saved", title: s.name, subtitle: s.q || undefined, accessory: xt("t_saved"), leading: () => glyph("Search", "cmd"),
    actions: [{ label: lt("open"), icon: "PanelsTopLeft", keys: ENTER, run: () => window.tansu.openSaved(s.id) }],
  };
}
function itemForKey(key: string): Item | null {
  const at = key.indexOf(":");
  const [kind, id] = [key.slice(0, at), key.slice(at + 1)];
  if (kind === "app") { const a = apps.find((x) => x.id === id); return a ? appItem(a) : null; }
  if (kind === "cmd") { const c = commands().find((x) => x.id === id); return c ? cmdItem(c) : null; }
  if (kind === "saved") { const s = savedSearches().find((x) => x.id === id); return s ? savedItem(s) : null; }
  if (kind === "file") { const f = favs().find((x) => x.key === key); return f?.hit ? fileItem(f.hit, []) : null; }
  return null;
}
function cmdItem(c: Cmd): Item {
  return {
    key: "cmd:" + c.id, kind: "cmd", title: c.title, accessory: lt("t_command"), leading: () => glyph(c.icon, "cmd"),
    actions: [{ label: lt("open"), icon: "ArrowRight", keys: ENTER, run: c.run }],
  };
}

type Fav = { key: string; hit?: Hit };
function favs(): Fav[] {
  try { const v = JSON.parse(readStore("lx-favs") ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function saveFavs(list: Fav[]) {
  try { localStorage.setItem("lx-favs", JSON.stringify(list)); } catch { /* not kept */ }
  refresh();
}
const HOME_CMDS = ["clip", "emoji", "calc", "files", "settings", "tansu"];
function homeSections(): Section[] {
  const cmds = commands();
  const favItems = favs().map((f) => itemForKey(f.key)).filter((x): x is Item => !!x);
  const pinned = new Set(favItems.map((i) => i.key));
  const list = HOME_CMDS.map((id) => cmds.find((c) => c.id === id)!).filter((c) => c && !pinned.has("cmd:" + c.id)).map(cmdItem);
  list.push({ key: "cmd:ai", kind: "cmd", title: lt("askAI"), accessory: lt("comingSoon"), leading: () => glyph("Sparkles", "cmd"), actions: [], off: true });
  const out: Section[] = [];
  if (favItems.length) out.push({ id: "favs", title: lt("s_favorites"), score: 0, items: favItems });
  out.push({ id: "home", title: lt("s_commands"), score: 0, items: list });
  return out;
}
function withFav(it: Item): Item {
  if (it.off || !(it.kind === "app" || it.kind === "cmd" || it.kind === "file" || it.kind === "saved")) return it;
  const list = favs();
  const at = list.findIndex((f) => f.key === it.key);
  if (at < 0) {
    it.actions = [...it.actions, { label: lt("favAdd"), icon: "Star", run: () => saveFavs([...list, { key: it.key, hit: it.hit }]) }];
    if (it.kind !== "file") it.actions.push(...keyActions(it));
    return it;
  }
  const swap = (d: number) => { const l = [...list]; [l[at], l[at + d]] = [l[at + d], l[at]]; saveFavs(l); };
  const extra: Action[] = [{ label: lt("favRemove"), icon: "X", run: () => saveFavs(list.filter((_, i) => i !== at)) }];
  if (at > 0) extra.push({ label: lt("favUp"), icon: "ArrowUp", run: () => swap(-1) });
  if (at < list.length - 1) extra.push({ label: lt("favDown"), icon: "ArrowDown", run: () => swap(1) });
  it.actions = [...it.actions, ...extra, ...keyActions(it)];
  return it;
}

let itemHotkeys: Record<string, { acc: string; label: string }> = {};
const loadHotkeys = () => window.tansu.itemKeys().then((r) => { itemHotkeys = r.keys; }).catch(() => {});
let asking: { kind: "alias" | "hotkey"; item: Item } | null = null;

function keyActions(it: Item): Action[] {
  const out: Action[] = [
    { label: xt("setHotkey"), icon: "Keyboard", run: () => ask("hotkey", it) },
    { label: xt("setAlias"), icon: "AtSign", run: () => ask("alias", it) },
  ];
  if (itemHotkeys[it.key]) out.push({ label: xt("removeHotkey"), icon: "X", run: () => saveHotkey(it, "") });
  if (aliases()[it.key]) out.push({ label: xt("removeAlias"), icon: "X", run: () => saveAlias(it, "") });
  return out;
}
function ask(kind: "alias" | "hotkey", it: Item) {
  asking = { kind, item: it };
  q.value = kind === "alias" ? aliases()[it.key]?.alias ?? "" : "";
  q.placeholder = kind === "alias" ? xt("typeAlias", { name: it.title }) : xt("pressKeys", { name: it.title });
  q.focus();
  q.select();
  refresh();
}
function stopAsking() {
  asking = null;
  q.value = "";
  setPlaceholder();
  refresh();
}
async function saveHotkey(it: Item, acc: string) {
  const r = await window.tansu.setItemKey(it.key, acc, it.title).catch(() => ({ ok: false as const, error: "taken" as const, with: "" }));
  await loadHotkeys();
  if (r.ok) toast(acc ? xt("hotkeySet", { keys: keyLabel(acc) }) : xt("hotkeyRemoved"), "Keyboard");
  else if (r.error === "conflict") toast(xt("scConflict", { name: r.with ?? "" }), "Keyboard", 4000);
  else if (r.error === "app") toast(xt("scConflict", { name: "Tansu" }), "Keyboard", 4000);
  else if (r.error === "invalid") toast(xt("scInvalid"), "Keyboard", 4000);
  else toast(xt("scTaken"), "Keyboard", 4000);
  return r.ok;
}
function saveAlias(it: Item, alias: string) {
  const r = setAlias(it.key, alias, it.title);
  if (!r.ok) { toast(xt("scAliasTaken", { alias, name: r.with }), "AtSign", 4000); return false; }
  toast(alias.trim() ? xt("aliasSet", { alias: alias.trim() }) : xt("aliasRemoved"), "AtSign");
  return true;
}
function askKeys(e: KeyboardEvent) {
  if (!asking) return false;
  const { kind, item } = asking;
  if (e.key === "Escape") { stopAsking(); e.preventDefault(); return true; }
  if (kind === "alias") {
    if (e.key === "Enter") { if (saveAlias(item, q.value)) stopAsking(); e.preventDefault(); }
    return true;
  }
  e.preventDefault();
  if (e.key === "Backspace" || e.key === "Delete") { void saveHotkey(item, "").then(stopAsking); return true; }
  const acc = accelerator(e);
  if (acc) void saveHotkey(item, acc).then((ok) => { if (ok) stopAsking(); });
  return true;
}

const NEEDS_BAR = new Set(["cmd:clip", "cmd:emoji", "cmd:settings", "cmd:calc", "cmd:files"]);
L.onRunItem(async (key) => {
  if (!apps.length) await loadData();
  const it = itemForKey(key);
  const a = it?.actions[0];
  if (!it || !a) return;
  if (NEEDS_BAR.has(key)) await L.showLauncher().catch(() => {});
  void a.run();
});
function hint(text: string) {
  q.value = "";
  q.placeholder = text;
  q.focus();
  refresh();
}

async function setClipboard(on: boolean) {
  prefs = await L.setPrefs({ clipboard: on });
  clips = on ? await L.clipList() : [];
  refresh();
}

function rootSections(query: string): Section[] {
  const s = query.trim();
  if (!s) return readStore("lx-compact") === "1" ? [] : homeSections();
  const secs: Section[] = [];
  const calc = calculate(s, { lang });
  if (calc) secs.push({ id: "calc", title: lt("s_calc"), layout: "card", score: 1000, items: [calcItem(calc)] });
  const url = asUrl(s);
  if (url) secs.push({ id: "link", title: lt("s_link"), score: 900, items: [linkItem(url)] });

  const appHits = apps
    .map((a) => ({ a, s: Math.max(matchScore(a.name, s), a.keywords ? matchScore(a.keywords, s) * 0.5 : 0) }))
    .filter((x) => x.s >= 20)
    .sort((x, y) => y.s - x.s || x.a.name.length - y.a.name.length)
    .slice(0, ROOT_APPS);
  if (appHits.length) secs.push({ id: "apps", title: lt("s_apps"), score: appHits[0].s, items: appHits.map((x) => appItem(x.a)) });

  const savedHits = savedSearches()
    .map((x) => ({ x, s: Math.max(matchScore(x.name, s), x.q ? matchScore(x.q, s) * 0.8 : 0) }))
    .filter((x) => x.s >= 60)
    .sort((a, b) => b.s - a.s);
  if (savedHits.length) secs.push({ id: "saved", title: xt("savedSearches"), score: savedHits[0].s - 2, items: savedHits.map((x) => savedItem(x.x)) });

  const cmdHits = commands()
    .map((c) => ({ c, s: Math.max(matchScore(c.title, s), matchScore(c.en, s), ...c.words.map((w) => matchScore(w, s))) }))
    .filter((x) => x.s >= 60)
    .sort((x, y) => y.s - x.s);
  if (cmdHits.length) secs.push({ id: "cmds", title: lt("s_commands"), score: cmdHits[0].s - 3, items: cmdHits.map((x) => cmdItem(x.c)) });

  if (hitsFor === s && hits.length) {
    const words = plainWords(s);
    const strong = hits.filter((h) => h.matched_name || h.matched_text);
    const ordered = [...strong.filter((h) => h.matched_name), ...strong.filter((h) => !h.matched_name), ...hits.filter((h) => !h.matched_name && !h.matched_text)];
    const shown = ordered.slice(0, ROOT_FILES).map((h) => fileItem(h, words));
    if (hits.length > ROOT_FILES) {
      shown.push({
        key: "more", kind: "more", title: lt("showAll"), accessory: nf().format(hits.length), leading: () => glyph("PanelsTopLeft", "cmd"),
        actions: [{ label: lt("showAll"), icon: "PanelsTopLeft", keys: ENTER, run: () => window.tansu.openMain(q.value) }],
      });
    }
    const named = hits.some((h) => h.matched_name && matchScore(h.name.replace(/\.[^.]+$/, ""), s) >= 80);
    secs.push({ id: "files", title: lt("s_files"), score: named ? 80 : hits.some((h) => h.matched_name) ? 70 : 50, items: shown });
  }

  if (s.length >= 2 && !calc && !url) {
    const d = emojiReady(lang, systemLangs);
    if (!d) void loadEmoji(lang, systemLangs).then(() => { if (mode === "root" && q.value.trim() === s) refresh(); });
    else {
      const { found, best } = matchEmoji(d, s, ROOT_EMOJI);
      // An emoji's very name ("heart", "coeur") comes before files that
      // only hold the word; a file named so stays first.
      const score = best >= 100 ? 75 : best >= 80 ? 65 : best >= 66 ? 55 : 36;
      if (found.length) secs.push({ id: "emoji", title: lt("s_emoji"), layout: "grid", score, items: found.map(emojiItem) });
    }
  }

  if (prefs.clipboard && s.length >= 2) {
    const f = foldText(s);
    const found = clips.filter((c) => clipMatches(c, f)).slice(0, 3);
    if (found.length) secs.push({ id: "clip", title: lt("s_clip"), score: 45, items: found.map(clipItem) });
  }

  if (prefs.web.length) secs.push({ id: "web", title: lt("s_web", { q: s }), score: -1, items: webItems(s) });
  const order = shownSections();
  let kept = secs.filter((x) => order.has(x.id));
  if (readStore("lx-best") === "0") kept.sort((a, b) => order.get(a.id)! - order.get(b.id)! || b.score - a.score);
  else kept.sort((a, b) => b.score - a.score);
  const owner = aliasOwner(s);
  const named = owner ? itemForKey(owner) : null;
  if (named) {
    kept = kept.map((x) => ({ ...x, items: x.items.filter((i) => i.key !== named.key) })).filter((x) => x.items.length);
    kept.unshift({ id: "alias", title: "", score: 5000, items: [named] });
  }
  return kept;
}
function clipMatches(c: ClipEntry, f: string) {
  if (c.kind === "text") return foldText(c.text ?? "").includes(f);
  if (c.kind === "files") return c.files!.some((p) => foldText(p).includes(f));
  return foldText(lt("clipImage")).startsWith(f);
}

function emojiSections(query: string): Section[] {
  const d = emojiReady(lang, systemLangs);
  if (!d) {
    void loadEmoji(lang, systemLangs).then(() => { if (mode === "emoji") refresh(); });
    return [];
  }
  if (query.trim()) {
    const found = searchEmoji(d, query, 600);
    return [{ id: "emoji", title: lt("s_emoji"), layout: "grid", score: 0, items: found.map(emojiItem) }];
  }
  const groups = new Map<number, Emoji[]>();
  for (const em of d.list) (groups.get(em.group) ?? groups.set(em.group, []).get(em.group)!).push(em);
  return [...groups].map(([g, ems]) => ({ id: "g" + g, title: d.groups[g] ?? "", layout: "grid" as const, score: 0, items: ems.map(emojiItem) }));
}

function clipSections(query: string): Section[] {
  if (!prefs.clipboard) {
    const note = el("div", "lx-note");
    note.append(glyph("ClipboardList", "big"), el("h3", "", lt("clipOffTitle")), el("p", "", lt("clipOffBody")));
    return [{
      id: "off", title: "", score: 0, note,
      items: [{
        key: "clip-on", kind: "cmd", title: lt("cmdClipOn"), leading: () => glyph("ToggleLeft", "cmd"),
        actions: [{ label: lt("clipTurnOn"), icon: "ToggleRight", keys: ENTER, run: () => setClipboard(true) }],
      }],
    }];
  }
  const f = foldText(query.trim());
  const shown = f ? clips.filter((c) => clipMatches(c, f)) : clips;
  if (!shown.length) {
    const note = el("div", "lx-note");
    note.append(glyph("ClipboardList", "big"), el("p", "", query.trim() ? lt("noResults", { q: query.trim() }) : lt("clipEmpty")));
    return [{ id: "empty", title: "", score: 0, note, items: [] }];
  }
  const pinned = shown.filter((c) => c.pinned);
  const rest = shown.filter((c) => !c.pinned);
  const out: Section[] = [];
  if (pinned.length) out.push({ id: "pinned", title: lt("s_pinned"), score: 0, items: pinned.map(clipItem) });
  if (rest.length) out.push({ id: "recent", title: lt("s_recent"), score: 0, items: rest.map(clipItem) });
  return out;
}

function settingsSections(query: string): Section[] {
  const f = foldText(query.trim());
  const keep = (title: string) => !f || foldText(title).includes(f);
  const out: Section[] = [];
  const clipTitle = lt("s_clip");
  if (keep(clipTitle)) {
    out.push({
      id: "clip", title: clipTitle, score: 0, items: [{
        key: "set:clip", kind: "setting", title: prefs.clipboard ? lt("cmdClipOff") : lt("cmdClipOn"),
        accessory: prefs.clipboard ? lt("on") : lt("off"), leading: () => glyph(prefs.clipboard ? "ToggleRight" : "ToggleLeft", prefs.clipboard ? "on" : "cmd"),
        actions: [{ label: prefs.clipboard ? lt("cmdClipOff") : lt("cmdClipOn"), icon: "ToggleRight", keys: ENTER, run: () => setClipboard(!prefs.clipboard) }],
      }],
    });
  }
  const engines = prefs.engines.filter((id) => ENGINES[id] && keep(ENGINES[id].name));
  if (engines.length) {
    out.push({
      id: "web", title: lt("settingsWeb"), score: 0, items: engines.map((id) => {
        const on = prefs.web.includes(id);
        return {
          key: "set:web:" + id, kind: "setting" as const, title: ENGINES[id].name, accessory: on ? lt("on") : lt("off"),
          leading: () => engineTile(id),
          actions: [{
            label: on ? lt("off") : lt("on"), icon: on ? "ToggleLeft" : "ToggleRight", keys: ENTER,
            run: async () => {
              const web = on ? prefs.web.filter((x) => x !== id) : [...prefs.web, id];
              prefs = { ...(await L.setPrefs({ web })), engines: prefs.engines };
              refresh();
            },
          }],
        };
      }),
    });
  }
  return out;
}

const MODE_INFO: Record<Exclude<Mode, "root">, { title: LKey; icon: string; placeholder: LKey }> = {
  emoji: { title: "s_emoji", icon: "Smile", placeholder: "searchEmoji" },
  clip: { title: "s_clip", icon: "ClipboardList", placeholder: "searchClip" },
  settings: { title: "s_settings", icon: "Settings2", placeholder: "cmdSettings" },
};

function setPlaceholder() {
  q.placeholder = mode === "root" ? lt("placeholder") : mode === "settings" ? "" : lt(MODE_INFO[mode].placeholder);
}

function enterMode(m: Mode, query = "") {
  if (mode === "root") rootQuery = q.value;
  mode = m;
  peeking = false;
  peekSel();
  document.body.dataset.mode = m;
  const back = $("back");
  back.hidden = m === "root";
  $("barIcon").hidden = m !== "root";
  if (m !== "root") {
    back.replaceChildren(ic("ArrowLeft", 15), el("span", "", lt(MODE_INFO[m].title)));
    back.title = lt("back");
  }
  q.value = query;
  setPlaceholder();
  renderBarExtra();
  selected = 0;
  if (m === "clip") void L.clipList().then((c) => { clips = c; refresh(); });
  if (m === "emoji" || m === "clip") void L.warmPaste().catch(() => {});
  refresh();
  q.focus();
}
function leaveMode() {
  const back = rootQuery;
  mode = "root";
  enterMode("root", back);
}
$("back").onclick = () => leaveMode();

function renderBarExtra() {
  const x = $("barExtra");
  x.replaceChildren();
  if (mode !== "emoji") return;
  const b = el("button", "lx-tone");
  b.tabIndex = -1;
  b.title = lt("skinTone");
  b.append(emojiNode(["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"][tone] ?? "✋"));
  b.onclick = () => { setTone((tone + 1) % 6); renderBarExtra(); q.focus(); };
  x.append(b);
}

function refresh() {
  if (asking) {
    sections = [{ id: "ask", title: asking.item.title, score: 0, items: [] }];
    items = [];
    selected = 0;
    return draw();
  }
  const query = q.value;
  const keepKey = items[selected]?.key;
  sections = mode === "root" ? rootSections(query) : mode === "emoji" ? emojiSections(query) : mode === "clip" ? clipSections(query) : settingsSections(query);
  items = sections.flatMap((s) => s.items).map(withFav);
  // The top result stays selected as results come in; a result the person
  // moved to stays selected while it is still there.
  const again = keepKey && selected > 0 ? items.findIndex((i) => i.key === keepKey) : -1;
  selected = again >= 0 ? again : 0;
  draw();
}

function draw() {
  drawnAt = performance.now();
  list.replaceChildren();
  const showing = mode !== "root" || sections.length > 0;
  let index = 0;
  for (const sec of sections) {
    const wrap = el("section", `lx-sec lx-${sec.layout ?? "list"}`);
    wrap.dataset.sec = sec.id;
    if (sec.title) wrap.append(el("h2", "lx-head", sec.title));
    if (sec.note) wrap.append(sec.note);
    const box = sec.layout === "grid" ? el("div", "lx-grid-box") : wrap;
    if (box !== wrap) wrap.append(box);
    for (const it of sec.items) {
      box.append(drawItem(it, index));
      index++;
    }
    list.append(wrap);
  }
  if (mode === "root" && q.value.trim() && !items.length) {
    list.append(el("div", "lx-none", lt("noResults", { q: q.value.trim() })));
  }
  showBody(showing || !!q.value.trim());
  markSelected(false);
  if (mode === "clip") drawSide();
}

// The list redraws under a still mouse: only a real move selects.
let lastMouse = "";
let drawnAt = 0;
function moved(e: MouseEvent) {
  const at = `${e.screenX},${e.screenY}`;
  // Moves Chromium makes up when the page changes under the pointer have no movement.
  if (performance.now() - drawnAt < 250 || (e.movementX === 0 && e.movementY === 0)) { lastMouse = at; return false; }
  if (at === lastMouse) return false;
  const first = !lastMouse;
  lastMouse = at;
  return !first;
}

function drawItem(it: Item, i: number): HTMLElement {
  if (it.kind === "calc") return drawCalc(it, i);
  if (it.kind === "emoji") {
    const b = el("div", "lx-emoji");
    b.dataset.i = String(i);
    b.setAttribute("role", "option");
    b.title = it.title;
    // The character on macOS; a Fluent picture elsewhere (copied as the character).
    b.append(emojiNode(withTone(it.emoji!, tone)));
    b.onmousemove = (e) => { if (moved(e) && selected !== i) select(i, false); };
    b.onclick = () => runPrimary();
    b.oncontextmenu = (e) => { e.preventDefault(); select(i, false); openPanel(); };
    return b;
  }
  const row = el("div", `lx-row k-${it.kind}${it.off ? " off" : ""}`);
  row.dataset.i = String(i);
  row.setAttribute("role", "option");
  if (it.kind === "app") row.dataset.app = it.key.slice(4);
  if (it.leading) row.append(it.leading());
  const text = el("div", "lx-text");
  const title = el("span", "lx-title");
  title.dir = "auto";
  if (it.ranges?.length) marked(title, it.title, it.ranges);
  else if (it.kind === "clip") fillWithEmoji(title, it.title);
  else title.textContent = it.title;
  text.append(title);
  if (it.subtitle) {
    const sub = el("span", "lx-sub", it.subtitle);
    sub.dir = "auto";
    text.append(sub);
  }
  row.append(text);
  if (it.accessory) row.append(el("span", "lx-acc", it.accessory));
  row.onmousemove = (e) => { if (moved(e) && selected !== i) select(i, false); };
  row.onclick = () => runPrimary();
  row.oncontextmenu = (e) => { e.preventDefault(); select(i, false); openPanel(); };
  if (it.hit) {
    const path = it.hit.path;
    row.draggable = true;
    row.ondragstart = (e) => { e.preventDefault(); window.tansu.startDrag(path); };
  }
  return row;
}

function drawCalc(it: Item, i: number) {
  const c = it.calc!;
  const card = el("div", `lx-calc kind-${c.kind}`);
  card.dataset.i = String(i);
  card.setAttribute("role", "option");
  const half = (s: { value: string; note: string }) => {
    const h = el("div", "lx-half");
    const v = el("div", "lx-big", s.value);
    v.dir = "auto";
    if (s.value.length > 22) v.classList.add("long");
    h.append(v);
    if (s.note) h.append(el("div", "lx-pill", s.note));
    return h;
  };
  const arrow = el("div", "lx-arrow");
  arrow.append(ic("ArrowRight", 22));
  card.append(half(c.left), arrow, half(c.right));
  card.onmousemove = (e) => { if (moved(e) && selected !== i) select(i, false); };
  card.onclick = () => runPrimary();
  card.oncontextmenu = (e) => { e.preventDefault(); select(i, false); openPanel(); };
  return card;
}

function drawSide() {
  const it = items[selected];
  side.replaceChildren();
  const c = it?.clip;
  if (!c) { side.hidden = true; return; }
  side.hidden = false;
  const view = el("div", "lx-side-view");
  if (c.kind === "text") {
    const pre = el("pre", "lx-side-text");
    fillWithEmoji(pre, c.text!.length > 20000 ? c.text!.slice(0, 20000) + "…" : c.text!);
    pre.dir = "auto";
    view.append(pre);
  } else if (c.kind === "image") {
    const img = new Image();
    img.alt = "";
    const k = c.id + ":640";
    const known = clipThumbs.get(k);
    if (known) img.src = known;
    else L.clipThumb(c.id, 640).then((u) => { clipThumbs.set(k, u); img.src = u; }).catch(() => {});
    view.append(img);
    view.classList.add("pic");
  } else {
    const ul = el("ul", "lx-side-files");
    for (const f of c.files!.slice(0, 50)) { const li = el("li", "", f); li.dir = "ltr"; ul.append(li); }
    view.append(ul);
  }
  const meta = el("dl", "lx-meta");
  const row = (k: string, v: string) => { meta.append(el("dt", "", k), el("dd", "", v)); };
  if (c.kind === "text") row(lt("clipText"), lt("clipChars", { n: nf().format(c.text!.length) }));
  else if (c.kind === "image") row(lt("clipImage"), `${nf().format(c.width ?? 0)} × ${nf().format(c.height ?? 0)}`);
  else row(lt("clipFiles", { n: nf().format(c.files!.length) }), "");
  row(lt("copied"), `${rtfAgo(c.at)} · ${new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(c.at))}`);
  side.append(view, meta);
}

function markSelected(scroll = true) {
  list.querySelectorAll<HTMLElement>("[data-i]").forEach((e) => {
    const on = Number(e.dataset.i) === selected;
    e.classList.toggle("sel", on);
    e.setAttribute("aria-selected", String(on));
    if (on && scroll) e.scrollIntoView({ block: "nearest" });
  });
  if (scroll && selected === 0) list.scrollTop = 0;
  drawFoot();
  if (mode === "clip") drawSide();
  peekSel();
}

function select(i: number, scroll = true) {
  if (!items.length) return;
  selected = Math.max(0, Math.min(i, items.length - 1));
  if (panelOpen) closePanel();
  markSelected(scroll);
}

function drawFoot() {
  const it = items[selected];
  const p = $("primary");
  p.replaceChildren();
  const a = it?.actions[0];
  if (a) p.append(document.createTextNode(a.label), ...keyCaps(ENTER));
  p.hidden = !a;
  $("actionsBtn").hidden = !it || it.actions.length < 2;
  document.querySelector<HTMLElement>(".lx-sep")!.hidden = !a || !it || it.actions.length < 2;
}

const BAR_H = 58;
const FOOT_H = 42;
const DEFAULT_H = 470;
let curH = BAR_H;
let anim = 0;
function showBody(open: boolean) {
  body.hidden = !open;
  foot.hidden = !open;
  document.body.classList.toggle("open", open);
  requestAnimationFrame(fit);
}
function targetHeight() {
  if (body.hidden) return BAR_H;
  const max = Math.round(screen.availHeight * 0.7);
  let content = list.scrollHeight;
  if (mode === "clip" && !side.hidden) content = Math.max(content, 420);
  if (mode === "emoji") content = Math.max(content, 380);
  let h = BAR_H + content + FOOT_H;
  if (panelOpen) h = Math.max(h, BAR_H + panel.offsetHeight + FOOT_H + 20);
  return Math.min(max, Math.max(DEFAULT_H, h));
}
function fit() {
  const target = targetHeight();
  if (target === curH) return;
  cancelAnimationFrame(anim);
  const from = curH;
  const start = performance.now();
  const dur = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 130;
  const step = (now: number) => {
    const k = dur ? Math.min(1, (now - start) / dur) : 1;
    const e = 1 - Math.pow(1 - k, 3);
    curH = Math.round(from + (target - from) * e);
    window.tansu.setLauncherHeight(curH).catch(() => {});
    if (k < 1) anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
}

function openPanel() {
  const it = items[selected];
  if (!it || !it.actions.length) return;
  panelOpen = true;
  panelSel = 0;
  drawPanel();
  panel.hidden = false;
  document.body.classList.add("panel-open");
  requestAnimationFrame(fit);
}
function closePanel() {
  panelOpen = false;
  panel.hidden = true;
  document.body.classList.remove("panel-open");
  requestAnimationFrame(fit);
}
function drawPanel() {
  const it = items[selected];
  panel.replaceChildren();
  if (!it) return;
  const head = el("div", "lx-panel-head");
  if (it.kind === "emoji") head.append(emojiNode(withTone(it.emoji!, tone)), "  ");
  head.append(it.title);
  head.dir = "auto";
  panel.append(head);
  it.actions.forEach((a, i) => {
    const row = el("div", "lx-act" + (i === panelSel ? " sel" : ""));
    row.setAttribute("role", "menuitem");
    row.append(ic(a.icon, 15), el("span", "lx-act-label", a.label));
    if (a.keys) { const k = el("span", "lx-keys"); k.append(...keyCaps(a.keys)); row.append(k); }
    row.onmousemove = () => { if (panelSel !== i) { panelSel = i; drawPanel(); } };
    row.onclick = () => { closePanel(); void a.run(); };
    panel.append(row);
  });
}

function runPrimary() {
  const a = items[selected]?.actions[0];
  if (a) void a.run();
}

async function searchFiles() {
  const n = ++seq;
  const query = q.value.trim();
  if (mode !== "root") return;
  if (!query) { hits = []; hitsFor = ""; return; }
  try {
    const r = await window.tansu.call<Hit[]>("search", { query, limit: 40, tz_offset_minutes: -new Date().getTimezoneOffset() });
    if (n !== seq || mode !== "root") return;
    hits = r;
    hitsFor = query;
    try {
      const st = (await window.tansu.call<{ stats: { roots: string[]; offline_roots?: string[] } }>("state")).stats;
      ctx.roots = st.roots;
      ctx.offline = st.offline_roots ?? [];
    } catch { /* keep the last known */ }
    if (n !== seq) return;
    refresh();
  } catch { /* the engine is starting */ }
}

let peeking = false;
function peekSel() {
  const h = items[selected]?.hit;
  if (!peeking || !h) {
    if (peeking && !h) peeking = false;
    return void window.tansu.hidePeek().catch(() => {});
  }
  window.tansu.peek(h, hitsFor).catch(() => {});
}

let fileTimer: number | undefined;
q.addEventListener("input", () => {
  if (asking) return;
  if (mode === "root" && q.value.startsWith(":") && q.value.length >= 1) {
    enterMode("emoji", q.value.slice(1));
    rootQuery = "";
    return;
  }
  selected = 0;
  if (mode === "root" && q.value.trim() !== hitsFor) hits = [];
  refresh();
  clearTimeout(fileTimer);
  if (mode === "root") fileTimer = window.setTimeout(searchFiles, 90);
});

const rtl = () => getComputedStyle(q).direction === "rtl";
const caretAtEnd = () => q.selectionStart === q.selectionEnd && q.selectionEnd === q.value.length;

function sectionRange(i: number): [number, number, Section | undefined] {
  let start = 0;
  for (const s of sections) {
    if (i < start + s.items.length) return [start, start + s.items.length, s];
    start += s.items.length;
  }
  return [0, 0, undefined];
}
function gridCols(i: number) {
  const a = list.querySelector<HTMLElement>(`[data-i="${i}"]`);
  const box = a?.parentElement;
  if (!a || !box) return 1;
  return Math.max(1, getComputedStyle(box).gridTemplateColumns.split(" ").filter(Boolean).length);
}
function move(dir: 1 | -1) {
  const [start, end, sec] = sectionRange(selected);
  if (sec?.layout === "grid") {
    const cols = gridCols(selected);
    const col = (selected - start) % cols;
    const next = selected + dir * cols;
    if (next >= start && next < end) return select(next);
    if (dir > 0 && Math.floor((selected - start) / cols) < Math.floor((end - 1 - start) / cols)) return select(end - 1);
    if (dir > 0) return select(end < items.length ? end : selected);
    if (start === 0) return select(selected);
    const [pStart, pEnd, pSec] = sectionRange(start - 1);
    if (pSec?.layout === "grid") {
      const pc = gridCols(start - 1);
      const lastRow = pStart + Math.floor((pEnd - 1 - pStart) / pc) * pc;
      return select(Math.min(pEnd - 1, lastRow + col));
    }
    return select(start - 1);
  }
  const next = selected + dir;
  if (next < 0 || next >= items.length) return;
  const [nStart, nEnd, nSec] = sectionRange(next);
  if (dir < 0 && nSec?.layout === "grid") {
    const cols = gridCols(next);
    return select(nStart + Math.floor((nEnd - 1 - nStart) / cols) * cols);
  }
  select(next);
}

document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (askKeys(e)) return;
  const it = items[selected];

  if (panelOpen) {
    const acts = it?.actions ?? [];
    if (e.key === "ArrowDown") { panelSel = (panelSel + 1) % acts.length; drawPanel(); e.preventDefault(); return; }
    if (e.key === "ArrowUp") { panelSel = (panelSel - 1 + acts.length) % acts.length; drawPanel(); e.preventDefault(); return; }
    if (e.key === "Enter" && !modKey(e)) { const a = acts[panelSel]; closePanel(); if (a) void a.run(); e.preventDefault(); return; }
    if (e.key === "Escape" || (e.key.toLowerCase() === "k" && modKey(e))) { closePanel(); e.preventDefault(); return; }
  }

  if (e.key.toLowerCase() === "k" && modKey(e) && !e.shiftKey && !e.altKey) { if (panelOpen) closePanel(); else openPanel(); e.preventDefault(); return; }

  if (it && (modKey(e) || e.key === "Enter")) {
    const a = it.actions.find((x) => x.keys && x.keys.key !== "ArrowRight" && keyMatches(x.keys, e));
    if (a) {
      if (panelOpen) closePanel();
      // Typed faster than the search: Enter waits for what is typed now.
      if (it.kind === "file" && q.value.trim() !== hitsFor) { void searchFiles().then(() => runAgain(e)); e.preventDefault(); return; }
      void a.run();
      e.preventDefault();
      return;
    }
  }

  if (e.key.toLowerCase() === "o" && modKey(e) && !e.shiftKey && !e.altKey) { void window.tansu.openMain(mode === "root" ? q.value : ""); e.preventDefault(); return; }

  const forward = rtl() ? "ArrowLeft" : "ArrowRight";
  const backward = rtl() ? "ArrowRight" : "ArrowLeft";
  const plain = !e.shiftKey && !modKey(e) && !e.altKey;
  const inGrid = sectionRange(selected)[2]?.layout === "grid";

  if (e.key === "ArrowDown") { move(1); e.preventDefault(); }
  else if (e.key === "ArrowUp") { move(-1); e.preventDefault(); }
  else if (inGrid && plain && (e.key === "ArrowRight" || e.key === "ArrowLeft") && (mode === "emoji" || caretAtEnd())) {
    const [start, end] = sectionRange(selected);
    const d = (e.key === forward ? 1 : -1);
    const n = selected + d;
    if (n >= start && n < end) select(n);
    e.preventDefault();
  }
  else if (e.key === forward && plain && caretAtEnd() && it?.kind === "file") { peeking = true; peekSel(); e.preventDefault(); }
  else if (e.key === backward && plain && peeking) { peeking = false; peekSel(); e.preventDefault(); }
  else if (e.key === "Tab" && !e.shiftKey) { askAI(q.value); e.preventDefault(); }
  else if (e.key === "Backspace" && mode !== "root" && !q.value) { leaveMode(); e.preventDefault(); }
  else if (e.key === "Escape") {
    if (peeking) { peeking = false; peekSel(); }
    else if (mode !== "root") leaveMode();
    else if (q.value) { q.value = ""; q.dispatchEvent(new Event("input")); }
    else hide();
    e.preventDefault();
  }
});
function runAgain(e: KeyboardEvent) {
  const it = items[selected];
  const a = it?.actions.find((x) => x.keys && keyMatches(x.keys, e));
  if (a) void a.run();
}

$("ai").onclick = () => { askAI(q.value); q.focus(); };
$("primary").onclick = () => { runPrimary(); q.focus(); };
$("homeBtn").onclick = () => { void window.tansu.openMain(mode === "root" ? q.value : ""); };
$("actionsBtn").onclick = () => { if (panelOpen) closePanel(); else openPanel(); q.focus(); };
document.addEventListener("mousedown", (e) => {
  if ((e.target as HTMLElement).closest?.("button, .lx-panel, .lx-emoji, .lx-calc, .lx-foot")) e.preventDefault();
}, true);

const readStore = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
function shownSections() {
  const all = ["calc", "link", "saved", "apps", "cmds", "files", "emoji", "clip", "web"];
  let saved: { id: string; on: boolean }[] = [];
  try { saved = JSON.parse(readStore("lx-sections") ?? "[]"); } catch { /* every section */ }
  const list = [...saved.filter((x) => all.includes(x.id)), ...all.filter((id) => !saved.some((x) => x.id === id)).map((id) => ({ id, on: true }))];
  return new Map(list.filter((x) => x.on !== false).map((x, i) => [x.id, i]));
}

async function loadData() {
  const [a, p] = await Promise.all([L.apps().catch(() => apps), L.prefs().catch(() => prefs)]);
  apps = a;
  prefs = p;
  if (p.languages?.length) systemLangs = p.languages;
  clips = prefs.clipboard ? await L.clipList().catch(() => clips) : [];
  void loadHotkeys();
  tone = Number(readStore("lx-tone") || 0) || 0;
  if (!browsers) L.browsers().then((b) => { browsers = b; }).catch(() => {});
}
L.onAppsChanged(() => { void L.apps().then((a) => { apps = a; if (mode === "root") refresh(); }); });
L.onClipChanged(() => {
  if (!prefs.clipboard) return;
  void L.clipList().then((c) => { clips = c; if (mode === "clip" || (mode === "root" && q.value.trim())) refresh(); });
});

window.tansu.onLauncherShown(async () => {
  peeking = false;
  if (asking) stopAsking();
  lastMouse = "";
  closePanel();
  applyLang();
  setPlaceholder();
  if (mode !== "root") { mode = "root"; enterMode("root", q.value); }
  q.focus();
  q.select();
  document.body.classList.remove("appear");
  void document.body.offsetWidth;
  document.body.classList.add("appear");
  await loadData();
  refresh();
  if (q.value.trim()) void searchFiles();
});

// A search handed over from the notch.
window.tansu.onSetQuery((v) => { q.value = v; q.dispatchEvent(new Event("input")); q.focus(); });

applyLang();
document.body.dataset.mode = "root";
$("barIcon").append(ic("Search", 19));
q.focus();
void loadData().then(() => { if (q.value.trim()) refresh(); });
void loadArt().then(() => { if (mode === "clip") refresh(); });
curH = window.innerHeight || BAR_H;
fit();
