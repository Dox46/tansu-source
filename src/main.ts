import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/lora/400.css";
import "./style.css";
import { applyAppearance, isDark, onAppearance, theme as savedTheme, accent as savedAccent, textSize as savedSize, ACCENTS } from "./appearance";
import { LANGS, pickLang, translator, type AnyKey } from "./i18n";
import { launcherTranslator, type LKey } from "./i18n-launcher";
import { CHANGELOG } from "./changelog";
import {
  ctx, icon, GROUP_ICON, HAS_THUMB, nf, fmtSize, fmtDateTime, fmtWhen, dirOf, thumbUrl, marked, plainWords,
  nameRanges, shortDir, IS_MAC, modKey, MOD, keyParts, keyLabel, macKeys, isOffline,
  type Group, type Hit, type Theme, type Passage, type Preview, type AppState, type Tag, type TagCount, type TagKind, type FileInfo, type Brief, type UpdateState, type Problems, type Explain, type Category, type IslandState,
} from "./shared";
import { viewKind, renderView } from "./viewer";
import { openFind, closeFind } from "./find";
import { codeLang, highlightInto, highlighterReady, loadHighlighter, HIGHLIGHT_MAX } from "./code";
import { savedSearches, setSavedSearches, aliases, setAlias, accelerator, type SavedSearch } from "./saved";
import { buildBackup, parseBackup, applyBackup, unseal } from "./backup";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const q = $<HTMLInputElement>("q");
const results = $("results");
const pane = $("preview");
const status = $("status");
const count = $("count");
const clearBtn = $<HTMLButtonElement>("clearBtn");
const split = $("split");
const settings = $<HTMLDialogElement>("settings");
const help = $<HTMLDialogElement>("help");
const problemsDlg = $<HTMLDialogElement>("problems");
const whyDlg = $<HTMLDialogElement>("why");
const confirmBox = $<HTMLDialogElement>("confirmBox");
const rootsList = $("roots");
const langSelect = $<HTMLSelectElement>("lang");

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const TYPES: [string, AnyKey, string][] = [
  ["", "all", ""], ["document", "g_document", "type:doc"], ["pdf", "g_pdf", "type:pdf"],
  ["sheet", "g_sheet", "type:sheet"], ["slides", "g_slides", "type:slides"], ["text", "g_text", "type:text"],
  ["code", "g_code", "type:code"], ["image", "g_image", "type:image"],
];
const DATES: [string, AnyKey][] = [["", "anytime"], ["today", "d_today"], ["7d", "d_week"], ["30d", "d_month"], ["1y", "d_year"]];
/** Orders applied to the loaded results; "" keeps the engine's order. */
type SortKey = "" | "new" | "old" | "name" | "size";
const SORTS: [SortKey, AnyKey][] = [["", "sortRel"], ["new", "sortNew"], ["old", "sortOld"], ["name", "sortName"], ["size", "sortSize"]];
type Section = "all" | "recent" | "pinned";
const KIND_ICON: Record<string, string> = {
  document: "FileText", pdf: "ScrollText", sheet: "Sheet", slides: "Presentation", text: "NotebookText", code: "CodeXml", image: "Image",
};

let saved = store.get("lang");
let lang = pickLang(saved);
let t = translator(lang);
let typeFilter = "";
let dateFilter = "";
/** The order chosen in Settings; the title bar's Sort changes it for this session only. */
const defaultSortKey = (): SortKey => {
  const v = store.get("defaultSort") ?? store.get("sort");
  return SORTS.some(([k]) => k === v) ? v as SortKey : "";
};
let sortKey: SortKey = defaultSortKey();
let section: Section = "recent";
let hits: Hit[] = [];
let view: Hit[] = []; // rows in the order they are drawn, for the keyboard
let selected = 0;
let showWeak = false;
/** Set while the list shows files similar to this one instead of search results. */
let similarTo: Hit | null = null;
let last: AppState | null = null;
let searchSeq = 0;
let lastQuery = "";

document.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
  const size = el.closest(".chip, button.small, .selectwrap, .tbbtn, .seg") ? 16 : 18;
  el.prepend(icon(el.dataset.icon!, size));
});

function applyLang() {
  t = translator(lang);
  ctx.lang = lang;
  document.documentElement.lang = lang;
  document.documentElement.dir = LANGS[lang]?.rtl ? "rtl" : "ltr";
  q.placeholder = t("placeholder");
  document.querySelectorAll<HTMLElement>("[data-t]").forEach((el) => (el.textContent = t(el.dataset.t as AnyKey)));
  document.querySelectorAll<HTMLInputElement>("[data-ph]").forEach((el) => (el.placeholder = t(el.dataset.ph as AnyKey)));
  document.querySelectorAll<HTMLElement>("[data-label]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.label as AnyKey));
    el.title = t(el.dataset.label as AnyKey);
  });
  window.tansu.setTrayLabels({ show: t("trayShow"), quit: t("trayQuit") }).catch(() => {});
  const v = $("version").dataset.v;
  if (v) $("version").textContent = t("version", { v });
  if (typeof renderUpdate === "function" && v !== undefined) renderUpdate();
  sbKey = "";
  renderFilters();
  renderHelp();
  pane.dataset.shown = "";
  listsKey = "";
  render();
  if (last) showState(last);
  showAppearance();
  drawSearchOptions();
  showHistoryInfo();
  if (settings.open && setSec === "quickbar") void drawQuickBar();
  if (settings.open && setSec === "library") void drawTagManager();
}

langSelect.replaceChildren();
const autoOpt = new Option("", "auto");
autoOpt.dataset.t = "auto";
langSelect.append(autoOpt, ...Object.entries(LANGS).map(([code, l]) => new Option(l.name, code)));
langSelect.value = saved && LANGS[saved] ? saved : "auto";
langSelect.onchange = () => {
  const v = langSelect.value;
  store.set("lang", v === "auto" ? null : v);
  saved = v === "auto" ? null : v;
  lang = pickLang(saved);
  applyLang();
  showShortcut();
  if (!welcome.hidden) openWelcome();
};

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const withoutOps = (v: string, ops: string) => v.replace(new RegExp(`(^|\\s)(${ops})[:：]("[^"]*"|\\S+)`, "gi"), " ").replace(/\s+/g, " ").trim();
const withoutFolder = (v: string) => withoutOps(v, "in|path|folder");
const typedWords = (v: string) => plainWords(withoutOps(v, "[a-z]+"));
const sameDir = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

let folderFilter = "";
let tagFilter = "";
let ratingMin = 0;

const hasFilters = () => !!(typeFilter || dateFilter || folderFilter || tagFilter || ratingMin);
const curSection = (): Section => (q.value.trim() || (section === "recent" && hasFilters()) ? "all" : section);
const isHome = () => curSection() === "recent" && !similarTo;

function clearFilters() {
  typeFilter = dateFilter = folderFilter = tagFilter = "";
  ratingMin = 0;
}
function setFilter(apply: () => void) {
  apply();
  void loadTags();
  if (section === "pinned") section = "all";
  similarTo = null;
  renderFilters();
  runSearch();
}
function setSection(s: Section, top = false) {
  clearFilters();
  void loadTags();
  section = s;
  ratingMin = top ? 4 : 0;
  similarTo = null;
  q.value = "";
  selected = 0;
  renderFilters();
  runSearch();
}
const setKind = (k: string) => setFilter(() => (typeFilter = typeFilter === k ? "" : k));
const setFolder = (p: string) => setFilter(() => (folderFilter = sameDir(folderFilter, p) ? "" : p));
const setTag = (l: string) => setFilter(() => (tagFilter = tagFilter.toLowerCase() === l.toLowerCase() ? "" : l));
const setDate = (k: string) => setFilter(() => (dateFilter = k));
function setSort(key: SortKey) {
  sortKey = key;
  renderFilters();
  render();
}

function tagRows() {
  const by = new Map<string, { label: string; count: number; kinds: Set<string>; color: string }>();
  for (const x of tagList) {
    const k = x.label.toLowerCase();
    const e = by.get(k) ?? { label: x.label, count: 0, kinds: new Set<string>(), color: "" };
    e.count += x.count;
    e.kinds.add(x.kind);
    e.color ||= x.color;
    by.set(k, e);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, lang));
}

const fmenu = $("fmenu");
let fmenuFor = "";
let fmenuAnchor: HTMLElement | null = null;
type FItem = { label: string; on?: boolean; icon?: string; pick: () => void };

function showMenu(id: string, anchor: HTMLElement, items: FItem[]) {
  if (!fmenu.hidden && fmenuFor === id) { fmenu.hidden = true; return; }
  fmenu.classList.remove("palette");
  fmenu.removeAttribute("aria-label");
  fmenuFor = id;
  fmenuAnchor = anchor;
  fmenu.replaceChildren(...items.map((it) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(!!it.on));
    b.append(it.on ? icon("Check", 16) : document.createElement("i"));
    const l = document.createElement("span");
    l.className = "mlabel";
    l.textContent = it.label;
    b.append(l);
    b.onclick = (e) => { e.stopPropagation(); fmenu.hidden = true; it.pick(); };
    return b;
  }));
  fmenu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = fmenu.offsetWidth;
  const rtl = document.documentElement.dir === "rtl";
  const x = rtl ? r.left : r.right - w;
  fmenu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
  fmenu.style.top = `${r.bottom + 6}px`;
  (fmenu.querySelector<HTMLButtonElement>("[aria-checked=true]") ?? fmenu.querySelector<HTMLButtonElement>("button"))?.focus();
}
const openMenu = () => (fmenu.hidden ? null : fmenu);
document.addEventListener("click", (e) => { if (!fmenu.contains(e.target as Node)) fmenu.hidden = true; });
window.addEventListener("resize", () => (fmenu.hidden = true));

function menuBtn(id: string, iconName: string, label: string, on: boolean, clear: () => void, items: () => FItem[]) {
  const wrap = document.createElement("span");
  wrap.className = "tbchip" + (on ? " on" : "");
  const b = document.createElement("button");
  b.type = "button";
  b.className = "tbbtn";
  b.setAttribute("aria-haspopup", "menu");
  const l = document.createElement("span");
  l.className = "tblabel";
  l.textContent = label;
  b.append(icon(iconName, 15), l);
  if (!on) b.append(icon("ChevronDown", 14));
  b.title = label;
  b.onclick = (e) => { e.stopPropagation(); showMenu(id, wrap, items()); };
  wrap.append(b);
  if (on) {
    const x = document.createElement("button");
    x.type = "button";
    x.className = "tbx";
    const name = t("clearOne", { name: label });
    x.title = name;
    x.setAttribute("aria-label", name);
    x.append(icon("X", 13));
    x.onclick = (e) => { e.stopPropagation(); clear(); };
    wrap.append(x);
  }
  return wrap;
}

function renderFilters() {
  const date = DATES.find(([k]) => k === dateFilter)?.[1] ?? "anytime";
  const sort = SORTS.find(([k]) => k === sortKey)?.[1] ?? "sortRel";
  $("tbMenus").replaceChildren(
    menuBtn("date", "CalendarDays", t(date), !!dateFilter, () => setDate(""), () =>
      DATES.map(([k, label]) => ({ label: t(label), on: k === dateFilter, pick: () => setDate(k) }))),
    menuBtn("sort", "ArrowUpDown", sortKey ? t(sort) : t("sortBy"), !!sortKey, () => setSort(""), () =>
      SORTS.map(([k, label]) => ({ label: t(label), on: k === sortKey, pick: () => setSort(k) }))),
    tbIcon("exclBtn", "FolderX", t("exclFolder"), () => void excludeFolder(folderFilter)),
    tbIcon("saveSearchBtn", "BookmarkPlus", t("saveSearch"), () => void saveSearch()),
  );
  syncTbIcons();
  renderSidebar();
  renderTitle();
}

function tbIcon(id: string, iconName: string, label: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.id = id;
  b.className = "iconbtn tbicon";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(iconName, 16));
  b.onclick = onClick;
  return b;
}
/** Save shows when there is something to save; Exclude when the list is one folder that is not a chosen one. */
function syncTbIcons() {
  const save = document.getElementById("saveSearchBtn");
  if (save) save.hidden = !canSave() || savedSearches().some(sameSearch);
  const excl = document.getElementById("exclBtn");
  if (excl) excl.hidden = !folderFilter || (last?.stats.roots ?? []).some((r) => sameDir(r, folderFilter));
}

function currentSearch(): Omit<SavedSearch, "id" | "name"> {
  return {
    q: q.value.trim(), date: dateFilter, sort: sortKey,
    type: typeFilter || undefined, folder: folderFilter || undefined, tag: tagFilter || undefined, rating: ratingMin || undefined,
  };
}
const sameSearch = (s: SavedSearch) =>
  s.q === q.value.trim() && s.date === dateFilter && s.sort === sortKey && (s.type ?? "") === typeFilter &&
  (s.folder ?? "") === folderFilter && (s.tag ?? "") === tagFilter && (s.rating ?? 0) === ratingMin;
const canSave = () => !similarTo && (!!q.value.trim() || hasFilters());

function openSaved(s: SavedSearch) {
  clearFilters();
  q.value = s.q;
  clearBtn.hidden = !q.value;
  dateFilter = DATES.some(([k]) => k === s.date) ? s.date : "";
  sortKey = SORTS.some(([k]) => k === s.sort) ? s.sort as SortKey : "";
  typeFilter = s.type ?? "";
  folderFilter = s.folder ?? "";
  tagFilter = s.tag ?? "";
  ratingMin = s.rating ?? 0;
  section = "all";
  similarTo = null;
  selected = 0;
  void loadTags();
  renderFilters();
  runSearch();
}
function putSaved(list: SavedSearch[]) {
  setSavedSearches(list);
  sbKey = "";
  renderFilters();
}
async function saveSearch() {
  const r = await askText(t("saveSearch"), t("saveSearchHint"), q.value.trim() || viewTitle.textContent || "", t("saveBtn"));
  const name = r?.value.trim();
  if (!name) return;
  putSaved([...savedSearches(), { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, ...currentSearch() }]);
  showToast(t("searchSaved", { name }));
}
function savedMenu(s: SavedSearch, anchor: HTMLElement) {
  const list = savedSearches();
  const i = list.findIndex((x) => x.id === s.id);
  const move = (d: number) => { const l = [...list]; [l[i], l[i + d]] = [l[i + d], l[i]]; putSaved(l); };
  const items: FItem[] = [{
    label: t("renameSearch"), pick: async () => {
      const name = (await askText(t("renameSearch"), "", s.name, t("saveBtn")))?.value.trim();
      if (name) putSaved(savedSearches().map((x) => (x.id === s.id ? { ...x, name } : x)));
    },
  }];
  if (i > 0) items.push({ label: t("moveUp"), pick: () => move(-1) });
  if (i < list.length - 1) items.push({ label: t("moveDown"), pick: () => move(1) });
  items.push({
    label: t("deleteSearch"), pick: async () => {
      if (!(await confirmAsk(t("deleteSearchAsk", { name: s.name }), t("deleteSearchBody"), t("deleteSearch")))) return;
      putSaved(savedSearches().filter((x) => x.id !== s.id));
      setAlias("saved:" + s.id, "", s.name);
      void window.tansu.setItemKey("saved:" + s.id, "", s.name).catch(() => {});
    },
  });
  showMenu("saved:" + s.id, anchor, items);
}
window.tansu.onOpenSaved((id) => {
  const s = savedSearches().find((x) => x.id === id);
  if (s) openSaved(s);
});

async function excludeFolder(folder: string) {
  if (!folder) return;
  const name = baseName(folder);
  if (!(await confirmAsk(t("exclAsk", { name }), t("exclBody"), t("exclBtn")))) return;
  try { await window.tansu.call("exclude_folder", { path: folder }); } catch (e) { report(e); return; }
  const base = folder.replace(/[\\/]+$/, "").toLowerCase();
  const under = (p: string) => { const l = p.toLowerCase(); return l === base || l.startsWith(base + "\\") || l.startsWith(base + "/"); };
  hits = hits.filter((h) => !under(h.path));
  if (folderFilter && under(folderFilter)) folderFilter = "";
  showToast(t("exclDone", { name }));
  renderFilters();
  render();
  void refresh();
}

const sbNav = $("sbNav");
const viewTitle = $("viewTitle");
let ratedCount = 0;

function sbHead(text: string) {
  const h = document.createElement("div");
  h.className = "sb-head";
  h.textContent = text;
  return h;
}
function sbRow(iconName: string, label: string, active: boolean, onClick: () => void, n?: number, title?: string) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "sbrow" + (active ? " on" : "");
  if (active) b.setAttribute("aria-current", "true");
  const l = document.createElement("span");
  l.className = "sblabel";
  l.textContent = label;
  b.append(icon(iconName, 16), l);
  if (n !== undefined && n > 0) {
    const c = document.createElement("span");
    c.className = "sbcount";
    c.textContent = nf().format(n);
    b.append(c);
  }
  if (title) b.title = title;
  b.onclick = onClick;
  return b;
}

// Drawn again only when something in it changes: the state arrives every
// second, and redrawing would drop hover and focus.
let sbKey = "";
function renderSidebar() {
  const roots = last?.stats.roots ?? [];
  const offline = last?.stats.offline_roots ?? [];
  const scoped = !!(typeFilter || tagFilter || folderFilter);
  const sec = scoped ? "" : ratingMin === 4 && !q.value.trim() ? "top" : curSection();
  const saved = savedSearches();
  const key = JSON.stringify([lang, sec, typeFilter, folderFilter, tagFilter, roots, offline, last?.stats.docs, pinList().length, ratedCount, tagList, saved, saved.map(sameSearch)]);
  if (key === sbKey) return;
  sbKey = key;
  const views = document.createElement("div");
  views.className = "sb-views";
  views.append(
    sbRow("Files", t("everything"), sec === "all", () => setSection("all"), last?.stats.docs),
    sbRow("Clock", t("recentChanged"), sec === "recent", () => setSection("recent")),
    sbRow("Bookmark", t("saved"), sec === "pinned", () => setSection("pinned"), pinList().length),
    sbRow("Star", t("topRated"), sec === "top", () => setSection("all", true), ratedCount),
  );
  const rows: HTMLElement[] = [views];
  if (saved.length) {
    rows.push(sbHead(t("savedSearches")));
    for (const s of saved) {
      const b = sbRow("Search", s.name, sameSearch(s), () => openSaved(s), undefined, `${s.q ? s.q + "\n" : ""}${t("savedRowHint")}`);
      b.classList.add("saved");
      b.oncontextmenu = (e) => { e.preventDefault(); savedMenu(s, b); };
      rows.push(b);
    }
  }
  rows.push(sbHead(t("types")));
  const grid = document.createElement("div");
  grid.className = "sb-types";
  for (const [k, label] of TYPES.filter(([k]) => k)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `ttile g-${k === "document" ? "document" : k}` + (typeFilter === k ? " on" : "");
    b.setAttribute("aria-pressed", String(typeFilter === k));
    b.title = t(label);
    const l = document.createElement("span");
    l.textContent = t(label);
    b.append(icon(KIND_ICON[k] ?? "File", 17), l);
    b.onclick = () => setKind(k);
    grid.append(b);
  }
  rows.push(grid);
  const tags = tagRows().slice(0, 40);
  if (tags.length) {
    rows.push(sbHead(t("tagsHead")));
    const pills = document.createElement("div");
    pills.className = "sb-tags";
    for (const x of tags) {
      const b = document.createElement("button");
      b.type = "button";
      const on = tagFilter.toLowerCase() === x.label.toLowerCase();
      b.className = "sbpill" + (on ? " on" : "");
      b.setAttribute("aria-pressed", String(on));
      b.title = [...x.kinds].map((k) => t(`tk_${k}` as AnyKey)).join(", ");
      const l = document.createElement("span");
      l.dir = "auto";
      l.textContent = x.label;
      const c = document.createElement("small");
      c.textContent = nf().format(x.count);
      b.append(tagDot(x.color), l, c);
      b.oncontextmenu = (e) => { e.preventDefault(); showPalette(b, x.color, (col) => void setTagColor(x.label, col)); };
      b.onclick = () => setTag(x.label);
      pills.append(b);
    }
    rows.push(pills);
  }
  if (roots.length) {
    rows.push(sbHead(t("folders")));
    for (const r of roots) {
      const off = offline.includes(r);
      const b = sbRow(off ? "Unplug" : "Folder", baseName(r), sameDir(r, folderFilter), () => setFolder(r), undefined, off ? `${r}\n${t("offline")}` : r);
      b.classList.add("folder");
      if (off) b.classList.add("off");
      rows.push(b);
    }
  }
  sbNav.replaceChildren(...rows);
}

function renderTitle() {
  const kind = TYPES.find(([k]) => k === typeFilter && k)?.[1];
  const parts: string[] = [];
  if (similarTo) parts.push(t("similar"));
  else {
    if (folderFilter) parts.push(baseName(folderFilter));
    if (tagFilter) parts.push(tagFilter);
    if (kind) parts.push(t(kind));
    const sec = curSection();
    if (!parts.length) parts.push(ratingMin === 4 ? t("topRated") : t(sec === "pinned" ? "saved" : sec === "recent" ? "recentChanged" : "everything"));
  }
  viewTitle.textContent = parts.join("  ·  ");
  viewTitle.title = folderFilter;
  if (tagFilter && !similarTo) {
    const at = parts.indexOf(tagFilter);
    const before = parts.slice(0, at).join("  ·  ");
    const after = parts.slice(at + 1).join("  ·  ");
    viewTitle.replaceChildren(before ? `${before}  ·  ` : "", tagDot(colorOf(tagFilter)), tagFilter, after ? `  ·  ${after}` : "");
  }
}

function sorted(list: Hit[]): Hit[] {
  if (!sortKey) return list;
  const coll = new Intl.Collator(lang, { numeric: true, sensitivity: "base" });
  const by: Record<Exclude<SortKey, "">, (a: Hit, b: Hit) => number> = {
    new: (a, b) => b.mtime - a.mtime,
    old: (a, b) => a.mtime - b.mtime,
    name: (a, b) => coll.compare(a.name, b.name),
    size: (a, b) => b.size - a.size,
  };
  return [...list].sort(by[sortKey]);
}

const sidebar = $("sidebar");
const statusLine = $("statusLine");
const narrow = matchMedia("(max-width: 899px)");
let sbWanted = store.get("sidebar") !== "off";
let sbOverlay = false;
function applySidebar() {
  const open = narrow.matches ? sbOverlay : sbWanted;
  document.body.classList.toggle("sb-off", !open);
  document.body.classList.toggle("sb-over", open && narrow.matches);
  const home = open && !narrow.matches ? $("sbFoot") : $("miniStatus");
  if (statusLine.parentElement !== home) home.prepend(statusLine);
}
$("sbToggle").onclick = (e) => {
  e.stopPropagation();
  if (narrow.matches) sbOverlay = !sbOverlay;
  else {
    sbWanted = !sbWanted;
    store.set("sidebar", sbWanted ? null : "off");
  }
  applySidebar();
};
narrow.addEventListener("change", () => { sbOverlay = false; applySidebar(); closePane(); });
document.addEventListener("click", (e) => {
  if (!sbOverlay || !narrow.matches) return;
  const target = e.target as HTMLElement;
  if (sidebar.contains(target) && !target.closest("button")) return;
  sbOverlay = false;
  applySidebar();
});
applySidebar();

const scrim = $("pvScrim");
function openPane() {
  if (!narrow.matches || !view.length) return;
  document.body.classList.add("pv-open");
  scrim.hidden = false;
}
function closePane() {
  document.body.classList.remove("pv-open");
  scrim.hidden = true;
}
const paneOpen = () => document.body.classList.contains("pv-open");
scrim.onclick = closePane;

const splitter = $("splitter");
function setPaneWidth(px: number | null) {
  if (px === null) { split.style.removeProperty("--pv-w"); return; }
  const max = split.clientWidth - 340;
  split.style.setProperty("--pv-w", `${Math.round(Math.max(320, Math.min(px, max)))}px`);
}
setPaneWidth(Number(store.get("pvWidth")) || null);
splitter.addEventListener("pointerdown", (e) => {
  splitter.setPointerCapture(e.pointerId);
  document.body.classList.add("resizing");
  const move = (ev: PointerEvent) => {
    const r = split.getBoundingClientRect();
    const rtl = document.documentElement.dir === "rtl";
    setPaneWidth(rtl ? ev.clientX - r.left : r.right - ev.clientX);
  };
  const up = () => {
    splitter.removeEventListener("pointermove", move);
    document.body.classList.remove("resizing");
    const w = parseInt(split.style.getPropertyValue("--pv-w"));
    if (w) store.set("pvWidth", String(w));
  };
  splitter.addEventListener("pointermove", move);
  splitter.addEventListener("pointerup", up, { once: true });
});
splitter.ondblclick = () => { store.set("pvWidth", null); setPaneWidth(null); };

function effectiveQuery() {
  const parts = [q.value.trim()];
  const type = TYPES.find(([k]) => k === typeFilter)?.[2];
  if (type) parts.push(type);
  if (dateFilter) parts.push(`modified:${dateFilter}`);
  if (folderFilter) parts.push(`in:"${folderFilter}"`);
  if (tagFilter) parts.push(`tag:"${tagFilter}"`);
  if (ratingMin) parts.push(`rating:${ratingMin}`);
  return parts.filter(Boolean).join(" ");
}

const OPS: [string, AnyKey][] = [
  ["ext:pdf", "h_ext"], ["type:sheet", "h_type"], ["modified:30d", "h_modified"], ["modified:2026-01..2026-03", "h_range"],
  ["created:this-month", "h_created"], ["size:>10mb", "h_size"], ['in:"Clients"', "h_in"], ["name:budget", "h_name"],
  ['content:"net margin"', "h_content"], ['"annual report"', "h_phrase"], ["invoice | receipt", "h_or"],
  ["(invoice | receipt) 2026", "h_group"], ["-draft", "h_exclude"], ["-ext:pdf", "h_not"],
  ["tag:hydrology", "h_tag"], ["rating:>=4", "h_rating"], ["has:note", "h_has"],
];
function renderHelp() {
  const dl = $("ops");
  dl.replaceChildren();
  for (const [op, desc] of OPS) {
    const dt = document.createElement("dt");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "op";
    b.dir = "ltr";
    b.textContent = op;
    b.onclick = () => {
      q.value = (q.value.trim() + " " + op).trim() + " ";
      help.close();
      q.focus();
      onInput();
    };
    dt.append(b);
    const dd = document.createElement("dd");
    dd.textContent = t(desc);
    dl.append(dt, dd);
  }
}

function tileFor(h: { group: Group; path: string }, size: number) {
  const tile = document.createElement("span");
  tile.className = `tile g-${h.group}`;
  tile.append(icon(GROUP_ICON[h.group] ?? "File", size <= 40 ? 18 : 24));
  if (HAS_THUMB.has(h.group)) {
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.src = thumbUrl(h.path, size * 2);
    img.onload = () => { tile.classList.add("thumb"); tile.replaceChildren(img); };
  }
  return tile;
}

function row(h: Hit, words: string[]) {
  const i = view.length;
  view.push(h);
  const el = document.createElement("div");
  el.className = "hit" + (i === selected ? " sel" : "");
  el.setAttribute("role", "option");
  el.setAttribute("aria-selected", String(i === selected));
  el.dataset.i = String(i);

  const body = document.createElement("div");
  body.className = "hbody";
  const line = document.createElement("div");
  line.className = "hline";
  const name = marked(document.createElement("span"), h.name, nameRanges(h.name, words));
  name.className = "name";
  name.dir = "auto";
  line.append(name);
  if (h.loc) {
    const b = document.createElement("span");
    b.className = "badge";
    b.textContent = t("page", { n: h.loc });
    line.append(b);
  }
  if (isOffline(h.path)) line.append(offlineTag());
  const lib = document.createElement("span");
  lib.className = "hlib";
  body.append(line, lib);
  fillLib(lib, briefs.get(h.path));
  if (h.snippet && words.length) {
    const sub = document.createElement("div");
    sub.className = "sub snip";
    sub.dir = "auto";
    marked(sub, h.snippet, h.ranges);
    body.append(sub);
  }

  const meta = document.createElement("div");
  meta.className = "hmeta";
  const where = document.createElement("span");
  where.className = "m-where";
  where.dir = "ltr";
  where.textContent = shortDir(h.path);
  where.title = dirOf(h.path);
  const when = document.createElement("span");
  when.className = "m-when";
  when.textContent = `${fmtWhen(h.mtime)}  ·  ${fmtSize(h.size)}`;
  when.title = fmtDateTime(h.mtime);
  meta.append(where, when);
  el.append(tileFor(h, 32), body, meta);
  // The list takes the keys (Space opens the preview) until a letter is typed.
  el.onclick = () => { select(i); results.focus({ preventScroll: true }); openPane(); };
  el.ondblclick = () => openHit(i);
  el.draggable = true;
  el.ondragstart = (e) => { e.preventDefault(); window.tansu.startDrag(h.path); };
  return el;
}

let briefs = new Map<string, Brief>();
function fillLib(el: HTMLElement, b: Brief | undefined) {
  el.replaceChildren();
  if (!b) return;
  if (b.rating > 0) {
    const s = document.createElement("span");
    s.className = "mstars";
    s.title = t("rateN", { n: b.rating });
    for (let k = 0; k < b.rating; k++) s.append(icon("Star", 11));
    el.append(s);
  }
  for (const tag of b.tags) {
    const p = document.createElement("span");
    p.className = `mini k-${tag.kind}`;
    p.dir = "auto";
    p.title = tag.label;
    p.append(tagDot(tag.color), tag.label);
    el.append(p);
  }
  requestAnimationFrame(() => fitLib(el));
}
/** Tags that do not fit are left out whole and counted in a "+N" pill listing them. */
function fitLib(el: HTMLElement) {
  el.querySelector(".mini.extra")?.remove();
  const pills = [...el.querySelectorAll<HTMLElement>(".mini")];
  pills.forEach((p) => (p.hidden = false));
  if (!el.isConnected || el.scrollWidth <= el.clientWidth + 1) return;
  const more = document.createElement("span");
  more.className = "mini extra";
  el.append(more);
  for (let n = pills.length - 1; n >= 0; n--) {
    pills[n].hidden = true;
    const gone = pills.slice(n);
    more.textContent = `+${gone.length}`;
    more.title = gone.map((p) => p.title).join(", ");
    if (el.scrollWidth <= el.clientWidth + 1) break;
  }
}
new ResizeObserver(() => results.querySelectorAll<HTMLElement>(".hlib").forEach(fitLib)).observe(results);
let briefSeq = 0;
async function loadBriefs() {
  const seq = ++briefSeq;
  const paths = [...new Set(view.map((h) => h.path))];
  if (!paths.length) return;
  let r: Record<string, Brief>;
  try { r = await window.tansu.call<Record<string, Brief>>("lib_briefs", { paths }); } catch { return; }
  if (seq !== briefSeq) return;
  for (const p of paths) { if (r[p]) briefs.set(p, r[p]); else briefs.delete(p); }
  if (briefs.size > 3000) briefs = new Map(paths.filter((p) => r[p]).map((p) => [p, r[p]]));
  results.querySelectorAll<HTMLElement>(".hit").forEach((el) => {
    const h = view[Number(el.dataset.i)];
    const lib = el.querySelector<HTMLElement>(".hlib");
    if (h && lib) fillLib(lib, briefs.get(h.path));
  });
}
function updateBrief(path: string, info: FileInfo) {
  const b = { rating: info.rating, tags: info.tags };
  if (b.rating || b.tags.length) briefs.set(path, b); else briefs.delete(path);
  results.querySelectorAll<HTMLElement>(".hit").forEach((el) => {
    const h = view[Number(el.dataset.i)];
    const lib = el.querySelector<HTMLElement>(".hlib");
    if (h?.path === path && lib) fillLib(lib, briefs.get(path));
  });
}

function offlineTag() {
  const b = document.createElement("span");
  b.className = "badge off";
  b.append(icon("Unplug", 12), t("offline"));
  return b;
}

function heading(text: string, n?: number) {
  const h = document.createElement("div");
  h.className = "ghead";
  h.textContent = text;
  if (n !== undefined) {
    const c = document.createElement("span");
    c.textContent = nf().format(n);
    h.append(c);
  }
  return h;
}

/** Draws the results. A background refresh keeps the list where it was scrolled. */
function render(keepScroll = false) {
  const scrolled = results.scrollTop;
  results.replaceChildren();
  view = [];
  const query = q.value.trim();
  const words = typedWords(query);
  clearBtn.hidden = !q.value;
  count.textContent = query && hits.length ? nf().format(hits.length) : "";
  const home = isHome();
  renderSidebar();
  renderTitle();

  if (last && last.stats.roots.length === 0) {
    results.append(emptyState());
    renderPreview();
    return;
  }
  if (similarTo) {
    const bar = document.createElement("div");
    bar.className = "likebar";
    const back = document.createElement("button");
    back.className = "iconbtn small";
    back.title = t("similarBack");
    back.setAttribute("aria-label", t("similarBack"));
    back.append(icon("ArrowLeft", 16));
    back.onclick = leaveSimilar;
    const label = document.createElement("span");
    label.dir = "auto";
    label.textContent = t("similarTo", { name: similarTo.name });
    bar.append(back, label);
    results.append(bar);
    if (!hits.length) {
      const d = document.createElement("div");
      d.className = "none";
      d.textContent = t("similarNone");
      results.append(d);
    }
    for (const h of sorted(hits)) results.append(row(h, []));
    if (selected >= view.length) selected = Math.max(0, view.length - 1);
    renderPreview();
    return;
  }
  if (home && (hits.length || pinned.length)) {
    if (pinned.length) {
      results.append(heading(t("saved"), pinned.length));
      for (const h of sorted(pinned)) results.append(row(h, words));
    }
    const pinnedPaths = new Set(pinned.map((h) => h.path));
    if (pinned.length) results.append(heading(t("recentChanged")));
    for (const h of sorted(hits)) if (!pinnedPaths.has(h.path)) results.append(row(h, words));
    if (selected >= view.length) selected = Math.max(0, view.length - 1);
    if (keepScroll) results.scrollTop = scrolled;
    else if (selected === 0) results.scrollTop = 0;
    renderPreview();
    void loadBriefs();
    return;
  }
  if (!hits.length) {
    const d = document.createElement("div");
    d.className = "none";
    const filtered = hasFilters();
    d.textContent = words.length ? t("noResults", { q: withoutFolder(query) })
      : curSection() === "pinned" ? t("noSaved")
      : filtered ? t("filtersHide")
      : last ? t("noRecent") : "";
    if (filtered && curSection() !== "pinned") {
      if (words.length) {
        const p = document.createElement("p");
        p.textContent = t("filtersHide");
        d.append(p);
      }
      const b = document.createElement("button");
      b.append(icon("X", 16), t("clearFilters"));
      b.onclick = () => setFilter(clearFilters);
      d.append(b);
    }
    if (words.length) {
      const why = document.createElement("button");
      why.className = "link whylink";
      why.append(icon("FileQuestionMark", 14), t("whyTitle"));
      why.onclick = () => openWhy();
      d.append(why);
    }
    results.append(d);
    renderPreview();
    return;
  }
  if (!words.length || sortKey) {
    for (const h of sorted(hits)) results.append(row(h, words));
  } else {
    // Found by name or by the words first, grouped by kind; matches found
    // only by meaning go last, folded, unless they are all there is.
    // Words found in a name or a text beat a picture that merely looks related;
    // pictures lead only when nothing matched by words.
    const byWords = hits.some((h) => h.matched_name || h.matched_text);
    const isStrong = (h: Hit) => h.matched_name || h.matched_text || (!byWords && h.matched_image);
    const strong = hits.filter(isStrong);
    const weak = strong.length ? hits.filter((h) => !isStrong(h)) : [];
    const shown = strong.length ? strong : hits;
    const groups = new Map<Group, Hit[]>();
    for (const h of shown) (groups.get(h.group) ?? groups.set(h.group, []).get(h.group)!).push(h);
    const cap = perGroup();
    for (const [g, list] of groups) {
      if (groups.size > 1) results.append(heading(t(`g_${g}` as AnyKey), list.length));
      const all = groups.size === 1 || !cap || openGroups.has(g) || list.length <= cap + 1;
      for (const h of all ? list : list.slice(0, cap)) results.append(row(h, words));
      if (!all) {
        const b = document.createElement("button");
        b.className = "more ingroup";
        b.append(icon("ChevronRight", 16), t("moreInGroup", { n: nf().format(list.length - cap) }));
        b.onclick = () => { openGroups.add(g); render(true); };
        results.append(b);
      }
    }
    if (weak.length) {
      const b = document.createElement("button");
      b.className = "more" + (showWeak ? " open" : "");
      b.append(icon("ChevronRight", 16), t("weaker", { n: nf().format(weak.length) }));
      b.onclick = () => { showWeak = !showWeak; render(); };
      results.append(b);
      if (showWeak) for (const h of weak) results.append(row(h, words));
    }
  }
  if (selected >= view.length) selected = Math.max(0, view.length - 1);
  if (keepScroll) results.scrollTop = scrolled;
  else results.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  renderPreview();
  void loadBriefs();
}

function select(i: number, scroll = true) {
  if (!view.length) return;
  selected = Math.max(0, Math.min(i, view.length - 1));
  results.querySelectorAll(".hit").forEach((el) => {
    const on = Number((el as HTMLElement).dataset.i) === selected;
    el.classList.toggle("sel", on);
    el.setAttribute("aria-selected", String(on));
    if (on && scroll) el.scrollIntoView({ block: "nearest" });
  });
  renderPreview();
}

function emptyState() {
  const d = document.createElement("section");
  d.className = "empty";
  const art = document.createElement("div");
  art.className = "emptyart";
  art.append(icon("FolderOpen", 28));
  const h = document.createElement("h1");
  h.textContent = t("emptyTitle");
  const p = document.createElement("p");
  p.textContent = t("emptyBody");
  const b = document.createElement("button");
  b.className = "primary";
  b.append(icon("FolderPlus", 18), t("addFolder"));
  b.onclick = addFolder;
  d.append(art, h, p, b);
  return d;
}

const previews = new Map<string, Promise<Preview>>();
let previewSeq = 0;

function getPreview(h: Hit, query: string) {
  const key = `${h.doc_id}|${h.chunk}|${h.mtime}|${query}`;
  let p = previews.get(key);
  if (!p) {
    if (previews.size > 60) previews.clear();
    p = window.tansu.call<Preview>("preview", { doc_id: h.doc_id, chunk: h.chunk, query });
    p.catch(() => previews.delete(key));
    previews.set(key, p);
  }
  return p;
}

function actionButton(iconName: string, label: string, onClick: () => void, primary = false) {
  const b = document.createElement("button");
  b.type = "button";
  if (primary) b.className = "primary";
  const l = document.createElement("span");
  l.className = "lbl";
  l.textContent = label;
  b.append(icon(iconName, 16), l);
  b.onclick = onClick;
  return b;
}

/** What the pane shows, to leave it alone when asked to show it again. */
const shownKey = (h: Hit) => `${h.doc_id}|${h.chunk}|${h.mtime}|${lastQuery}|${isOffline(h.path)}`;

async function renderPreview() {
  const seq = ++previewSeq;
  const h = view[selected];
  if (!h) {
    pane.dataset.shown = "";
    pane.dataset.doc = "";
    pane.replaceChildren();
    if (viewer.open) viewer.close();
    if (last?.stats.roots.length) {
      const d = document.createElement("div");
      d.className = "pv-none";
      d.textContent = t("noPreview");
      pane.append(d);
    }
    return;
  }
  const query = lastQuery;
  let pv: Preview | null = null;
  try {
    const pending = getPreview(h, query);
    const quick = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), 40))]);
    if (seq !== previewSeq) return;
    if (!quick && pane.dataset.shown !== shownKey(h)) drawPreview(h, null);
    pv = await pending;
  } catch (e) {
    if (seq === previewSeq) report(e);
    return;
  }
  if (seq !== previewSeq) return;
  drawPreview(h, pv);
  if (viewer.open) drawViewer(h, pv);
}

let pvMode: "view" | "text" = store.get("pvMode") === "text" ? "text" : "view";
let ocrTextDoc: number | null = null;

/** Text read by OCR (a scan, a photo, even a few pages of a PDF) may not match the page. */
function isScanned(h: Hit, pv: Preview) {
  return !!pv.ocr || h.group === "image";
}

/**
 * How the viewer shows a file. A scan always opens as it looks, whatever was
 * chosen for other files: its text is only offered, for this file alone.
 */
function modeFor(h: Hit, pv: Preview): "view" | "text" {
  if (isScanned(h, pv)) return ocrTextDoc === h.doc_id ? "text" : "view";
  return pvMode;
}

function modeSwitch(h: Hit, pv: Preview) {
  const wrap = document.createElement("div");
  wrap.className = "pv-mode";
  wrap.setAttribute("role", "radiogroup");
  const scanned = isScanned(h, pv);
  const now = modeFor(h, pv);
  for (const [mode, label, ic] of [["view", "viewFile", "Eye"], ["text", scanned ? "ocrText" : "viewText", "TextSearch"]] as const) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(now === mode));
    b.className = now === mode ? "on" : "";
    b.append(icon(ic, 15), t(label));
    b.onclick = () => {
      if (now === mode) return;
      if (scanned) ocrTextDoc = mode === "text" ? h.doc_id : null;
      else {
        pvMode = mode;
        store.set("pvMode", mode);
      }
      viewer.dataset.shown = "";
      renderPreview();
    };
    wrap.append(b);
  }
  return wrap;
}

// The code highlighter is a separate file: fetched once the window is idle,
// so the first source file shown is already in colour.
requestIdleCallback(() => void loadHighlighter(), { timeout: 4000 });

function textArticle(h: Hit, pv: Preview, list: Passage[]) {
  const text = document.createElement("article");
  const lang = (pv.group === "code" && !/^x?html?$/i.test(h.ext)) || (pv.group === "text" && /^(md|markdown)$/i.test(h.ext)) ? codeLang(h.ext, h.name) : null;
  const colour = lang !== null && list.reduce((n, p) => n + p.text.length, 0) <= HIGHLIGHT_MAX;
  text.className = "pv-text" + (pv.group === "code" || colour ? " mono" : "") + (colour ? " code" : "");
  const paras: [HTMLElement, Passage][] = [];
  let lastLoc: number | null = null;
  for (const p of list) {
    if (p.loc !== null && p.loc !== lastLoc) {
      const l = document.createElement("div");
      l.className = "pv-loc";
      l.textContent = t("page", { n: p.loc });
      text.append(l);
    }
    lastLoc = p.loc;
    const para = document.createElement("p");
    if (!(colour && highlighterReady() && highlightInto(para, p.text, p.ranges, lang!))) marked(para, p.text, p.ranges);
    paras.push([para, p]);
    para.dir = colour ? "ltr" : "auto";
    if (pv.passages[pv.focus ?? -1] === p) para.dataset.focus = "1";
    text.append(para);
  }
  if (colour && !highlighterReady()) {
    // First code file shown: colour it as soon as the highlighter is here
    // (same text, same layout, so the scroll position holds).
    void loadHighlighter().then(() => {
      if (!text.isConnected) return;
      for (const [para, p] of paras) highlightInto(para, p.text, p.ranges, lang!);
    });
  }
  return text;
}

function statusNote(h: Hit, pv: Preview) {
  if (h.group === "image") return null;
  if (pv.status === 3) return note(t("nameOnlyBody"));
  if (pv.status === 2) return note(t("cannotRead"), pv.error ?? "");
  if (pv.status === 0) return note(t("notRead"));
  return null;
}

const IS_WIN = window.tansu.platform === "win32";

function saveButton(h: Hit) {
  const on = isPinned(h.path);
  const b = actionButton(on ? "BookmarkCheck" : "Bookmark", t(on ? "saved" : "save"), () => togglePin(h));
  b.classList.toggle("on", on);
  b.title = on ? t("unsave") : t("save");
  b.dataset.act = "save";
  return b;
}

function drawPreview(h: Hit, pv: Preview | null) {
  const key = shownKey(h);
  if (pv && pane.dataset.shown === key) {
    pane.querySelector("[data-act=save]")?.replaceWith(saveButton(h));
    return;
  }
  const changed = pane.dataset.doc !== String(h.doc_id);
  pane.dataset.doc = String(h.doc_id);
  const i = selected;

  const head = document.createElement("header");
  head.className = "pv-head";
  const title = document.createElement("div");
  title.className = "pv-title";
  const name = document.createElement("h2");
  name.dir = "auto";
  name.textContent = h.name;
  const where = document.createElement("button");
  where.className = "pv-path";
  where.dir = "ltr";
  where.title = t("reveal");
  where.textContent = dirOf(h.path);
  where.onclick = () => revealHit(i);
  const meta = document.createElement("div");
  meta.className = "pv-meta";
  const bits = [t(`g_${h.group}` as AnyKey), fmtSize(h.size), fmtDateTime(h.mtime)];
  if (pv?.pages && (h.group === "pdf" || h.group === "slides")) bits.push(t("pages", { n: nf().format(pv.pages) }));
  meta.textContent = bits.join("  ·  ");
  if (isOffline(h.path)) meta.append(" ", offlineTag());
  const opened = document.createElement("div");
  opened.className = "pv-opened";
  title.append(name, where, meta, opened);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "iconbtn small pv-close";
  close.title = t("closePane");
  close.setAttribute("aria-label", t("closePane"));
  close.append(icon("X", 16));
  close.onclick = closePane;
  head.append(title, close);

  const acts = document.createElement("div");
  acts.className = "pv-acts main";
  const open = actionButton("ExternalLink", t("open"), () => openHit(i), true);
  open.title = `${t("open")}   ↵`;
  const look = actionButton("Eye", t("viewFile"), () => openViewer());
  look.title = `${t("viewFile")}   Space`;
  const reveal = actionButton("FolderOpen", t("reveal"), () => revealHit(i));
  reveal.title = `${t("reveal")}   ${MOD} ↵`;
  acts.append(open, look, reveal);
  const more = document.createElement("div");
  more.className = "pv-acts more";
  const copy = actionButton("Copy", t("copyPath"), () => copyHit(i));
  copy.title = `${t("copyPath")}   ${MOD} ⇧ C`;
  more.append(copy, saveButton(h),
    actionButton("FolderSearch", t("searchHere"), () => setFilter(() => {
      folderFilter = dirOf(h.path);
      if (section === "recent") section = "all";
    })));
  const readable = !["other", "archive", "audio", "video", "code"].includes(h.group) || h.ext.toLowerCase() === "zip" || /^(html?|xhtml)$/i.test(h.ext);
  if (readable && (h.group !== "image" || last?.photos === "ready" || (pv?.passages.length ?? 0) > 0)) {
    more.append(actionButton("Shapes", t("similar"), () => showSimilar(h)));
  }
  more.append(actionButton("FolderX", t("exclFolder"), () => void excludeFolder(dirOf(h.path))));
  const bin = actionButton("Trash2", t(IS_WIN ? "trashWin" : "trashOther"), () => void trashHit(h));
  bin.classList.add("bin");
  more.append(bin);

  const card = document.createElement("section");
  card.className = "pv-card";
  const ch = document.createElement("div");
  ch.className = "pv-cardhead";
  const ct = document.createElement("h3");
  ct.textContent = t("tagsRating");
  const stars = document.createElement("div");
  stars.className = "pv-stars";
  ch.append(ct, stars);
  const lib = document.createElement("div");
  lib.className = "pv-lib";
  const noteBox = document.createElement("div");
  noteBox.className = "pv-notebox";
  card.append(ch, lib, noteBox);

  const nodes: HTMLElement[] = [head, acts, more, card];

  const why = document.createElement("section");
  why.className = "pv-whysec";
  const found = lastQuery.trim() && (h.matched_name || h.matched_text || h.matched_meaning || h.matched_image);
  if (found) {
    const wt = document.createElement("h3");
    wt.textContent = t("whyMatched");
    const tags = document.createElement("div");
    tags.className = "pv-why";
    for (const [on, k] of [[h.matched_name, "byName"], [h.matched_text, "byText"], [h.matched_meaning, "byMeaning"], [h.matched_image, "byImage"]] as const) {
      if (!on) continue;
      const c = document.createElement("span");
      c.className = "tag";
      c.textContent = t(k);
      tags.append(c);
    }
    const n = pv?.passages.reduce((s, p) => s + p.ranges.length, 0) ?? 0;
    if (n) {
      const c = document.createElement("span");
      c.className = "pv-count";
      c.textContent = t("matches", { n: nf().format(n) });
      tags.append(c);
    }
    why.append(wt, tags);
  }
  const body = document.createElement("div");
  body.className = "pv-snips";
  if (h.group === "image" || h.group === "video") {
    const img = new Image();
    img.className = "pv-img";
    img.alt = h.name;
    img.src = thumbUrl(h.path, 900);
    img.onerror = () => img.remove();
    img.onclick = () => openViewer();
    body.append(img);
  }
  if (pv) {
    const said = statusNote(h, pv);
    if (said) body.append(said);
    else if (pv.passages.length) {
      const hitsIn = pv.passages.filter((p) => p.ranges.length);
      const list = (hitsIn.length ? hitsIn : pv.passages).slice(0, hitsIn.length ? 4 : 2);
      if (h.group === "image") {
        const l = document.createElement("div");
        l.className = "pv-sec";
        l.textContent = t("ocrHeading");
        body.append(l);
      }
      if (isScanned(h, pv)) body.append(ocrNote());
      body.append(textArticle(h, pv, list));
    }
  }
  why.append(body);
  nodes.push(why);

  const scroll = changed ? 0 : pane.scrollTop;
  pane.replaceChildren(...nodes);
  pane.scrollTop = scroll;
  pane.dataset.shown = pv ? key : "";
  void loadInfo(h);
}

function ocrNote() {
  const d = document.createElement("div");
  d.className = "pv-ocrnote";
  d.append(icon("ScanText", 14), t("ocrNote"));
  return d;
}

function note(text: string, detail = "") {
  const d = document.createElement("div");
  d.className = "pv-note";
  d.textContent = text;
  if (detail) {
    const s = document.createElement("small");
    s.textContent = detail;
    d.append(s);
  }
  return d;
}

let tagList: TagCount[] = [];
const TAG_KINDS: TagKind[] = ["topic", "project", "method", "application", "person", "other"];
let suggested: { doc: number; words: string[] } | null = null;
let tagForm: { doc: number; kind: TagKind; color?: string } | null = null;

async function loadTags() {
  try {
    tagList = await window.tansu.call<TagCount[]>("tags_list");
  } catch { return; }
  $("tagOptions").replaceChildren(...[...new Set(tagList.map((x) => x.label))].map((l) => new Option(l)));
  renderSidebar();
}

async function loadInfo(h: Hit) {
  let info: FileInfo;
  try {
    info = await window.tansu.call<FileInfo>("file_info", { path: h.path });
  } catch { return; }
  if (pane.dataset.doc !== String(h.doc_id)) return;
  drawInfo(h, info);
}

function drawInfo(h: Hit, info: FileInfo) {
  updateBrief(h.path, info);
  const ago = info.opened_at ? t("openedAgo", { when: fmtWhen(info.opened_at) }) : "";
  const opened = pane.querySelector<HTMLElement>(".pv-opened");
  if (opened) opened.textContent = ago;
  const stars = pane.querySelector<HTMLElement>(".pv-stars");
  if (stars) {
    stars.replaceChildren();
    stars.setAttribute("role", "radiogroup");
    stars.setAttribute("aria-label", t("rating"));
    for (let k = 1; k <= 5; k++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "star" + (k <= info.rating ? " on" : "");
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(k === info.rating));
      const label = k === info.rating ? t("clearRating") : t("rateN", { n: k });
      b.title = label;
      b.setAttribute("aria-label", label);
      b.append(icon("Star", 18));
      b.onclick = async () => {
        await window.tansu.call("set_rating", { path: h.path, rating: k === info.rating ? 0 : k }).catch(report);
        if (ratingMin) runSearch(true);
        void loadInfo(h);
      };
      stars.append(b);
    }
  }
  const lib = pane.querySelector<HTMLElement>(".pv-lib");
  if (lib) drawTags(lib, h, info);
  const noteBox = pane.querySelector<HTMLElement>(".pv-notebox");
  if (noteBox && !noteBox.contains(document.activeElement)) {
    const l = document.createElement("label");
    l.className = "pv-sec";
    l.htmlFor = "noteIn";
    l.textContent = t("note");
    const ta = document.createElement("textarea");
    ta.id = "noteIn";
    ta.className = "pv-note-in";
    ta.dir = "auto";
    ta.rows = 3;
    ta.maxLength = 4000;
    ta.placeholder = t("notePh");
    ta.value = info.note ?? "";
    let tm: number | undefined;
    const save = () => {
      clearTimeout(tm);
      if (ta.value.trim() === (info.note ?? "").trim()) return;
      info.note = ta.value.trim();
      window.tansu.call("set_note", { path: h.path, note: info.note }).catch(report);
    };
    ta.oninput = () => { clearTimeout(tm); tm = window.setTimeout(save, 700); };
    ta.onblur = save;
    ta.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Escape") ta.blur(); };
    noteBox.replaceChildren(l, ta);
  }
}

const TAG_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown"] as const;
const colorName = (c: string) => (c ? t(`c_${c}` as AnyKey) : t("noColour"));
function tagDot(color: string) {
  const d = document.createElement("span");
  d.className = `tdot c-${color || "none"}`;
  d.setAttribute("aria-hidden", "true");
  return d;
}
const colorOf = (label: string) => tagList.find((x) => x.label.toLowerCase() === label.toLowerCase() && x.color)?.color ?? "";

function showPalette(anchor: HTMLElement, current: string, pick: (c: string) => void) {
  fmenu.hidden = true;
  fmenuFor = "palette";
  fmenuAnchor = anchor;
  fmenu.classList.add("palette");
  fmenu.setAttribute("aria-label", t("colour"));
  fmenu.replaceChildren(...["", ...TAG_COLORS].map((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch" + (c === current ? " on" : "");
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(c === current));
    b.title = colorName(c);
    b.setAttribute("aria-label", colorName(c));
    b.append(tagDot(c));
    if (c === current) b.append(icon("Check", 12));
    b.onclick = (e) => { e.stopPropagation(); fmenu.hidden = true; pick(c); };
    return b;
  }));
  fmenu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = fmenu.offsetWidth;
  fmenu.style.left = `${Math.max(8, Math.min(r.left - 8, window.innerWidth - w - 8))}px`;
  fmenu.style.top = `${r.bottom + 6}px`;
  fmenu.querySelector<HTMLButtonElement>(".swatch.on")?.focus();
}
async function setTagColor(label: string, color: string) {
  await window.tansu.call("tag_set_color", { label, color }).catch(report);
  await loadTags();
  render(true);
}

function pill(label: string, cls: string, onClick: () => void, onRemove?: () => void, removeLabel = "", color?: string, onColor?: (anchor: HTMLElement) => void) {
  const p = document.createElement("span");
  p.className = "pill " + cls;
  if (color !== undefined) {
    const d = document.createElement("button");
    d.type = "button";
    d.className = "pill-dot";
    d.title = `${t("colour")}: ${colorName(color)}`;
    d.setAttribute("aria-label", d.title);
    d.append(tagDot(color));
    d.onclick = (e) => { e.stopPropagation(); onColor?.(d); };
    p.append(d);
  }
  const b = document.createElement("button");
  b.type = "button";
  b.className = "pill-l";
  b.dir = "auto";
  b.textContent = label;
  b.onclick = onClick;
  p.append(b);
  if (onRemove) {
    const x = document.createElement("button");
    x.type = "button";
    x.className = "pill-x";
    x.title = removeLabel;
    x.setAttribute("aria-label", removeLabel);
    x.append(icon("X", 12));
    x.onclick = onRemove;
    p.append(x);
  }
  return p;
}

function drawTags(lib: HTMLElement, h: Hit, info: FileInfo) {
  lib.replaceChildren();
  const grid = document.createElement("div");
  grid.className = "tagrows";
  for (const kind of TAG_KINDS) {
    const tags = info.tags.filter((x) => x.kind === kind);
    if (!tags.length) continue;
    const k = document.createElement("span");
    k.className = "tagkind";
    k.textContent = t(`tk_${kind}` as AnyKey);
    const pills = document.createElement("div");
    pills.className = "pills";
    for (const tag of tags) {
      pills.append(pill(tag.label, `k-${kind}`, () => setTag(tag.label), async () => {
        await window.tansu.call("tag_remove", { path: h.path, kind: tag.kind, label: tag.label }).catch(report);
        afterTagChange(h);
      }, t("removeTag", { label: tag.label }), tag.color, (a) => showPalette(a, tag.color, async (c) => {
        await setTagColor(tag.label, c);
        void loadInfo(h);
      })));
    }
    grid.append(k, pills);
  }
  if (grid.childElementCount) lib.append(grid);

  const tools = document.createElement("div");
  tools.className = "tagtools";
  if (tagForm?.doc === h.doc_id) {
    const form = document.createElement("form");
    form.className = "tagform";
    const sel = document.createElement("select");
    sel.setAttribute("aria-label", t("tagsHead"));
    for (const kind of TAG_KINDS) sel.append(new Option(t(`tk_${kind}` as AnyKey), kind));
    sel.value = tagForm.kind;
    sel.onchange = () => { if (tagForm) tagForm.kind = sel.value as TagKind; };
    const wrap = document.createElement("label");
    wrap.className = "selectwrap";
    wrap.append(sel, icon("ChevronDown", 14));
    let color = tagForm.color ?? "";
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "formdot";
    const showDot = () => {
      dot.replaceChildren(tagDot(color));
      dot.title = `${t("colour")}: ${colorName(color)}`;
      dot.setAttribute("aria-label", dot.title);
    };
    showDot();
    dot.onclick = (e) => { e.stopPropagation(); showPalette(dot, color, (c) => { color = c; if (tagForm) tagForm.color = c; showDot(); input.focus(); }); };
    const input = document.createElement("input");
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = t("tagName");
    input.maxLength = 60;
    input.dir = "auto";
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") { tagForm = null; void loadInfo(h); }
    };
    const add = document.createElement("button");
    add.type = "submit";
    add.className = "primary";
    add.textContent = t("addBtn");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const label = input.value.trim();
      if (!label) return;
      const tag = await window.tansu.call<Tag>("tag_add", { path: h.path, kind: sel.value, label }).catch((e) => { report(e); return null; });
      if (tag && color && color !== tag.color) await window.tansu.call("tag_set_color", { label: tag.label, color }).catch(report);
      input.value = "";
      color = "";
      if (tagForm) tagForm.color = "";
      if (suggested?.doc === h.doc_id) suggested.words = suggested.words.filter((w) => w.toLowerCase() !== label.toLowerCase());
      afterTagChange(h);
    };
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "iconbtn small";
    cancel.title = t("cancel");
    cancel.setAttribute("aria-label", t("cancel"));
    cancel.append(icon("X", 15));
    cancel.onclick = () => { tagForm = null; void loadInfo(h); };
    form.append(wrap, dot, input, add, cancel);
    tools.append(form);
    const known = document.createElement("div");
    known.className = "pills known";
    const have = new Set(info.tags.map((x) => x.label.toLowerCase()));
    const offer = () => {
      const typed = input.value.trim().toLowerCase();
      known.replaceChildren(...tagRows()
        .filter((x) => !have.has(x.label.toLowerCase()) && (!typed || x.label.toLowerCase().includes(typed)))
        .slice(0, 8)
        .map((x) => {
          const p = pill(x.label, "k-known", () => { input.value = x.label; color = x.color; if (tagForm) tagForm.color = x.color; showDot(); form.requestSubmit(); });
          p.querySelector(".pill-l")?.prepend(tagDot(x.color));
          return p;
        }));
    };
    input.addEventListener("input", offer);
    offer();
    tools.append(known);
    requestAnimationFrame(() => input.focus());
  } else {
    const add = actionButton("Plus", t("addTag"), () => { tagForm = { doc: h.doc_id, kind: "topic" }; void loadInfo(h); });
    add.className = "soft";
    tools.append(add);
  }
  if (pane.dataset.doc === String(h.doc_id) && (last?.stats.with_text ?? 0) > 0 && h.group !== "image") {
    const sug = actionButton("ListPlus", t("suggestTags"), async () => {
      sug.disabled = true;
      const words = await window.tansu.call<string[]>("suggest_tags", { doc_id: h.doc_id, limit: 6 }).catch(() => [] as string[]);
      suggested = { doc: h.doc_id, words };
      void loadInfo(h);
    });
    sug.className = "soft";
    if (tagForm?.doc !== h.doc_id) tools.append(sug);
  }
  lib.append(tools);
  if (suggested?.doc === h.doc_id) {
    const box = document.createElement("div");
    box.className = "pills sugg";
    const have = new Set(info.tags.map((x) => x.label.toLowerCase()));
    // The file's own extension says nothing about its subject.
    const words = suggested.words.filter((w) => !have.has(w.toLowerCase()) && w.toLowerCase() !== h.ext.toLowerCase());
    if (!words.length) {
      const n = document.createElement("span");
      n.className = "pv-hint";
      n.textContent = t("suggestNone");
      box.append(n);
    }
    for (const w of words) {
      const p = pill(w, "k-suggest", async () => {
        await window.tansu.call("tag_add", { path: h.path, kind: "topic", label: w }).catch(report);
        afterTagChange(h);
      });
      p.querySelector("button")?.prepend(icon("Plus", 12));
      p.querySelector("button")!.title = t("addTag");
      box.append(p);
    }
    lib.append(box);
  }
}

function afterTagChange(h: Hit) {
  void loadInfo(h);
  void loadTags();
  if (tagFilter) runSearch(true);
}

const viewer = $<HTMLDialogElement>("viewer");
const viewerBody = $("viewerBody");
let findWhenShown = false;

function openViewer(find = false) {
  const h = view[selected];
  if (!h) return;
  findWhenShown = find;
  viewer.dataset.shown = "";
  if (!viewer.open) viewer.showModal();
  void renderPreview();
}
viewer.addEventListener("close", () => {
  closeFind();
  viewer.dataset.shown = "";
  viewerBody.replaceChildren();
});
viewer.addEventListener("click", (e) => { if (e.target === viewer) viewer.close(); });
$("viewerClose").onclick = () => viewer.close();
viewer.addEventListener("keydown", (e) => {
  const inInput = e.target instanceof HTMLInputElement;
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !inInput && !e.altKey) {
    select(selected + (e.key === "ArrowDown" ? 1 : -1));
    e.preventDefault();
  } else if ((e.key === "f" || e.key === "F") && modKey(e) && !e.shiftKey) {
    findInViewer();
    e.preventDefault();
  } else if (e.key === " " && !inInput && !(e.target instanceof HTMLButtonElement)) {
    viewer.close();
    e.preventDefault();
  }
});

function findInViewer() {
  const body = viewerBody.querySelector<HTMLElement>(".pv-body");
  if (!body || body.querySelector("iframe")) return;
  openFind(viewerBody, body, {
    placeholder: t("findIn"), none: t("findNone"), prev: t("findPrev"), next: t("findNext"), close: t("cancel"),
  }, (n) => icon(n, 16));
}

function drawViewer(h: Hit, pv: Preview) {
  const mode = modeFor(h, pv);
  const key = `${shownKey(h)}|${mode}`;
  if (viewer.dataset.shown === key) return;
  if (viewer.dataset.doc !== String(h.doc_id)) closeFind();
  viewer.dataset.doc = String(h.doc_id);
  const i = selected;
  $("viewerTitle").textContent = h.name;
  $("viewerPath").textContent = shortDir(h.path);
  $("viewerPath").title = h.path;
  const acts = $("viewerActs");
  const kind = viewKind(h);
  acts.replaceChildren(
    ...(kind ? [modeSwitch(h, pv)] : []),
    actionButton("FolderOpen", t("reveal"), () => revealHit(i)),
    actionButton("ExternalLink", t("open"), () => openHit(i), true),
  );
  viewer.dataset.shown = key;
  const asView = kind !== null && mode === "view";
  const body = document.createElement("div");
  viewerBody.replaceChildren(body);
  if (asView) {
    body.className = `pv-body pv-view pv-view-${kind}`;
    const isCurrent = () => viewer.dataset.shown === key && body.isConnected;
    const page = pv.passages[pv.focus ?? 0]?.loc ?? null;
    renderView(body, h, pv, kind === "pdf" ? page : null, {
      tooBig: t("viewTooBig"),
      sheetMore: (n) => t("viewMoreRows", { n: nf().format(n) }),
      slide: (n) => t("viewSlide", { n }),
    }, isCurrent)
      .then((ok) => {
        if (!isCurrent()) return;
        if (!ok) { drawViewerText(body, h, pv); body.className = "pv-body"; }
        if (findWhenShown) { findWhenShown = false; findInViewer(); }
      })
      .catch((e) => { if (isCurrent()) body.replaceChildren(note(t("viewFailed"), String(e?.message ?? e))); });
    return;
  }
  body.className = "pv-body";
  drawViewerText(body, h, pv);
  if (findWhenShown) { findWhenShown = false; findInViewer(); }
}

function drawViewerText(body: HTMLElement, h: Hit, pv: Preview) {
  body.replaceChildren();
  if (h.group === "image" || (h.group === "video" && pv.status !== 1)) {
    const img = new Image();
    img.className = "pv-img";
    img.alt = h.name;
    img.src = thumbUrl(h.path, 1600);
    img.onerror = () => img.remove();
    body.append(img);
  }
  const said = statusNote(h, pv);
  if (said) body.append(said);
  else if (pv.passages.length) {
    if (isScanned(h, pv)) body.append(ocrNote());
    body.append(textArticle(h, pv, pv.passages));
    if (pv.skipped > 0 || pv.skipped + pv.passages.length < pv.total) body.append(note(t("partial")));
  }
  requestAnimationFrame(() => {
    const focus = body.querySelector<HTMLElement>("[data-focus] mark") ?? body.querySelector<HTMLElement>("mark") ?? body.querySelector<HTMLElement>("[data-focus]");
    if (focus) body.scrollTop = Math.max(0, focus.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - body.clientHeight / 3);
  });
}

const toast = $("toast");
let toastTimer: number | undefined;
function showToast(text: string) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.hidden = true), 3200);
}

async function trashHit(h: Hit) {
  const ask = t(IS_WIN ? "trashAskWin" : "trashAskOther", { name: h.name });
  if (!(await confirmAsk(ask, t("trashBody"), t(IS_WIN ? "trashWin" : "trashOther")))) return;
  try {
    await window.tansu.trashFile(h.path);
  } catch (e) {
    const why = String(e).includes("missing") ? t("fileMissing") : String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, "");
    showToast(t("trashFailed", { e: why }));
    return;
  }
  hits = hits.filter((x) => x.path !== h.path);
  pinned = pinned.filter((x) => x.path !== h.path);
  if (isPinned(h.path)) store.set("pins", JSON.stringify(pinList().filter((p) => p !== h.path)) || null);
  if (viewer.open) viewer.close();
  render(true);
  void loadTags();
  showToast(t(IS_WIN ? "trashedWin" : "trashedOther"));
}

async function runSearch(keepSelection = false) {
  // A refresh in the background leaves the similar-files list alone; a new
  // search from the person ends it.
  if (similarTo && keepSelection) return;
  similarTo = null;
  const seq = ++searchSeq;
  const query = effectiveQuery();
  const keepId = keepSelection ? view[selected]?.doc_id : undefined;
  try {
    const words = typedWords(q.value).length > 0;
    const home = isHome();
    const pinView = curSection() === "pinned";
    const fetchPins = (home || pinView) && pinList().length;
    const limit = words ? 120 : home ? 60 : 500;
    const [r, pins, rated] = await Promise.all([
      pinView ? Promise.resolve([] as Hit[]) : window.tansu.call<Hit[]>("search", { query, limit, tz_offset_minutes: -new Date().getTimezoneOffset() }),
      fetchPins ? window.tansu.call<Hit[]>("by_paths", { paths: pinList() }).catch(() => [] as Hit[]) : Promise.resolve([] as Hit[]),
      window.tansu.call<number>("rated_count").catch(() => ratedCount),
    ]);
    if (seq !== searchSeq) return;
    ratedCount = rated;
    hits = pinView ? pins : r.filter((h) => !hiddenKinds.has(h.group));
    pinned = home ? pins : [];
    lastQuery = pinView ? "" : query;
    if (!keepSelection) { selected = 0; showWeak = false; openGroups.clear(); }
    render(keepSelection);
    rememberSoon();
    if (keepId !== undefined) {
      const k = view.findIndex((h) => h.doc_id === keepId);
      if (k >= 0 && k !== selected) select(k, false);
    }
  } catch (e) {
    if (!String(e).includes("starting")) report(e);
  }
}

async function showSimilar(h: Hit) {
  const seq = ++searchSeq;
  try {
    const r = await window.tansu.call<Hit[]>("similar", { doc_id: h.doc_id, limit: 60 });
    if (seq !== searchSeq) return;
    similarTo = h;
    hits = r;
    lastQuery = "";
    selected = 0;
    render();
    results.scrollTop = 0;
  } catch (e) {
    report(e);
  }
}

function leaveSimilar() {
  similarTo = null;
  runSearch();
  q.focus();
}

let timer: number | undefined;
/**
 * Enter right after typing: the search for the words typed now runs first,
 * so the file opened is never a result of the previous words.
 */
async function openSelected(reveal: boolean) {
  if (!similarTo && effectiveQuery() !== lastQuery) {
    clearTimeout(timer);
    await runSearch();
  }
  if (!view.length) return;
  if (reveal) revealHit(selected);
  else openHit(selected);
}
function onInput() {
  clearBtn.hidden = !q.value;
  syncTbIcons();
  renderSidebar();
  clearTimeout(timer);
  timer = window.setTimeout(runSearch, 110);
}
q.addEventListener("input", onInput);
clearBtn.onclick = () => { q.value = ""; q.focus(); runSearch(); };

// Past searches are never shown on their own: only as suggestions while typing,
// gone as soon as the field is left, like the search box of a browser.
const suggest = document.createElement("div");
suggest.id = "qSuggest";
suggest.className = "qsuggest";
suggest.setAttribute("role", "listbox");
suggest.hidden = true;
q.closest(".field")!.append(suggest);
let suggestAt = -1;
function suggestions(): string[] {
  const typed = q.value.trim().toLocaleLowerCase();
  if (!typed) return [];
  return history().filter((x) => { const l = x.toLocaleLowerCase(); return l !== typed && l.includes(typed); }).slice(0, 5);
}
function drawSuggest() {
  const list = document.activeElement === q ? suggestions() : [];
  suggestAt = Math.min(suggestAt, list.length - 1);
  suggest.replaceChildren(...list.map((text, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dir = "auto";
    b.setAttribute("role", "option");
    b.setAttribute("aria-selected", String(i === suggestAt));
    b.className = i === suggestAt ? "on" : "";
    b.append(icon("History", 14), text);
    b.onmousedown = (e) => { e.preventDefault(); pickSuggest(text); };
    return b;
  }));
  suggest.hidden = !list.length;
}
function pickSuggest(text: string) {
  q.value = text;
  suggestAt = -1;
  suggest.hidden = true;
  onInput();
}
q.addEventListener("input", () => { suggestAt = -1; drawSuggest(); });
q.addEventListener("focus", drawSuggest);
q.addEventListener("blur", () => { suggest.hidden = true; suggestAt = -1; });
q.addEventListener("keydown", (e) => {
  if (suggest.hidden) return;
  const n = suggest.children.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (e.key === "ArrowUp" && suggestAt < 0) return;
    suggestAt = e.key === "ArrowDown" ? Math.min(n - 1, suggestAt + 1) : suggestAt - 1;
    drawSuggest();
    e.preventDefault();
    e.stopImmediatePropagation();
  } else if (e.key === "Enter" && suggestAt >= 0) {
    pickSuggest(suggestions()[suggestAt]);
    e.preventDefault();
    e.stopImmediatePropagation();
  } else if (e.key === "Escape") {
    suggest.hidden = true;
    suggestAt = -1;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);
// Coming back to the window starts clean: no search left from last time.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !q.value) return;
  q.value = "";
  suggest.hidden = true;
  onInput();
});

const report = (e: unknown) => (status.textContent = String(e).replace(/^Error: /, ""));
// Kept on this computer only, in the app's own storage; "Clear" forgets them.

const HISTORY_MAX = 8;
let pinned: Hit[] = [];
function pinList(): string[] {
  try { return JSON.parse(store.get("pins") ?? "[]").filter((x: unknown) => typeof x === "string"); } catch { return []; }
}
const isPinned = (path: string) => pinList().includes(path);
function togglePin(h: Hit) {
  const list = pinList();
  const next = list.includes(h.path) ? list.filter((p) => p !== h.path) : [h.path, ...list].slice(0, 100);
  store.set("pins", next.length ? JSON.stringify(next) : null);
  pinned = next.includes(h.path) ? [h, ...pinned.filter((p) => p.path !== h.path)] : pinned.filter((p) => p.path !== h.path);
  if (curSection() === "pinned") {
    hits = next.includes(h.path) ? hits : hits.filter((p) => p.path !== h.path);
    render(true);
  } else if (isHome()) render(true);
  else renderPreview();
}

function history(): string[] {
  try { return JSON.parse(store.get("history") ?? "[]").filter((x: unknown) => typeof x === "string"); } catch { return []; }
}
function remember(text = q.value.trim()) {
  if (text.length < 2 || store.get("keepHistory") === "0") return;
  const list = [text, ...history().filter((x) => x.toLocaleLowerCase() !== text.toLocaleLowerCase())].slice(0, HISTORY_MAX);
  store.set("history", JSON.stringify(list));
}
// A search counts once its results were used, or looked at for a while.
let rememberTimer: number | undefined;
function rememberSoon() {
  clearTimeout(rememberTimer);
  if (hits.length && q.value.trim()) rememberTimer = window.setTimeout(() => remember(), 2500);
}

/** Opens or shows a file, saying so plainly when its drive is not connected or it is gone. */
function openPath(path: string, reveal: boolean) {
  if (isOffline(path)) return Promise.resolve(flash(t("driveOffline")));
  return (reveal ? window.tansu.revealFile(path) : window.tansu.openFile(path)).catch((e) => {
    if (String(e).includes("missing")) flash(t("fileMissing"));
    else report(e);
  });
}
const openHit = (i: number) => {
  remember();
  const h = view[i];
  if (!h) return;
  if (!isOffline(h.path)) window.tansu.call("mark_opened", { path: h.path }).then(() => { if (pane.dataset.doc === String(h.doc_id)) void loadInfo(h); }).catch(() => {});
  return openPath(h.path, false);
};
const revealHit = (i: number) => { remember(); return view[i] && openPath(view[i].path, true); };
function copyHit(i: number) {
  if (!view[i]) return;
  window.tansu.copyText(view[i].path).then(() => flash(t("copied"))).catch(report);
}
let flashTimer: number | undefined;
function flash(text: string) {
  status.textContent = text;
  status.classList.remove("busy");
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => last && showState(last), 1600);
}

document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  // Keys typed into an input method (Japanese, Chinese, Korean...) are its own.
  if (e.isComposing || e.keyCode === 229) return;
  const menu = openMenu();
  if (menu) {
    if (e.key === "Escape") { menu.hidden = true; fmenuAnchor?.querySelector<HTMLButtonElement>("button")?.focus(); e.preventDefault(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = [...menu.querySelectorAll<HTMLButtonElement>("button")];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      e.preventDefault();
    }
    return;
  }
  const inField = document.activeElement === q;
  if (e.key === "ArrowDown") { select(selected + 1); e.preventDefault(); }
  else if (e.key === "ArrowUp") { select(selected - 1); e.preventDefault(); }
  else if (e.key === "PageDown") { select(selected + 8); e.preventDefault(); }
  else if (e.key === "PageUp") { select(selected - 8); e.preventDefault(); }
  else if (e.key === "Enter" && (inField || !(document.activeElement instanceof HTMLButtonElement))) {
    if (!view.length && !inField) return;
    void openSelected(modKey(e));
    e.preventDefault();
  }
  else if ((e.key === "C" || e.key === "c") && modKey(e) && e.shiftKey) { copyHit(selected); e.preventDefault(); }
  else if ((e.key === "f" || e.key === "F") && modKey(e) && !e.shiftKey) {
    if (view.length) { openViewer(true); e.preventDefault(); }
  }
  else if (e.key === " " && !inField && !(document.activeElement instanceof HTMLButtonElement) && !(document.activeElement instanceof HTMLInputElement)) {
    if (view.length) { openViewer(); e.preventDefault(); }
  }
  else if (e.key === "Escape" && paneOpen()) closePane();
  else if (e.key === "Escape") {
    if (similarTo) leaveSimilar();
    else if (q.value) { q.value = ""; runSearch(); }
    else if (hasFilters() || section !== "recent" || lastQuery !== effectiveQuery()) setSection("recent");
    q.focus();
  }
  else if (e.key === "," && modKey(e)) { openSettings(); e.preventDefault(); }
  else if ((e.key === "k" || e.key === "l") && modKey(e)) { q.focus(); q.select(); e.preventDefault(); }
  else if (e.key.length === 1 && !inField && !e.ctrlKey && !e.metaKey && !e.altKey) q.focus();
});

async function addFolder() {
  const list = await window.tansu.pickFolders();
  for (const path of list) await window.tansu.call("add_folder", { path });
  refresh();
}
$("addFolder").onclick = addFolder;
$("excludeBtn").onclick = async () => {
  for (const path of await window.tansu.pickFolders()) await window.tansu.call("exclude_folder", { path });
  refresh();
};

const photosSwitch = $<HTMLButtonElement>("photosSwitch");
let photosWanted: boolean | null = null;

function setSwitch(b: HTMLButtonElement, on: boolean) {
  b.setAttribute("aria-checked", String(on));
}

function showPhotos(s: AppState) {
  const on = photosWanted ?? s.photos !== "off";
  if (photosWanted !== null && (s.photos !== "off") === photosWanted) photosWanted = null;
  setSwitch(photosSwitch, on);
  const info = $("photosInfo");
  info.title = s.photos_error;
  if (s.photos === "loading") info.textContent = t("photosPreparing");
  else if (s.photos === "failed") info.textContent = t("photosFailed");
  else if (s.photos === "ready" && s.photos_done < s.photos_total)
    info.textContent = t("photosReading", { done: nf().format(s.photos_done), total: nf().format(s.photos_total) });
  else if (s.photos === "ready") info.textContent = t("photosReady", { n: nf().format(s.photos_total) });
  else info.textContent = t("photosHint");
}

async function enablePhotos(on: boolean) {
  photosWanted = on;
  setSwitch(photosSwitch, on);
  window.tansu.call("photos_enable", { on }).catch(report).finally(refresh);
  setTimeout(refresh, 300);
}
function watchText(s: AppState): string {
  const w = s.watch;
  if (!w) return "";
  if (w.limit) return t("watchLimit", { n: nf().format(w.limit) });
  if (w.unwatched.length) return t("watchPartial", { folders: w.unwatched.join(", ") });
  return w.live ? t("watchLive") : "";
}

let ocrLangs: string[] | null = null;
async function showOcr() {
  if (ocrLangs === null) ocrLangs = await window.tansu.call<string[]>("ocr_languages").catch(() => []);
  const langs = new Intl.ListFormat(lang, { type: "conjunction" }).format(ocrLangs);
  const has = ocrLangs.length > 0;
  const p = window.tansu.platform;
  $("ocrInfo").textContent =
    p === "darwin" ? (has ? t("ocrMac", { langs }) : t("ocrMacNone"))
    : p === "linux" ? (has ? t("ocrLinux", { langs }) : t("ocrLinuxMissing"))
    : has ? t("ocrHint", { langs }) : t("ocrNone");
}
$("ocrAdd").onclick = () => { ocrLangs = null; window.tansu.openLanguageSettings(); };
// Only Windows adds text-recognition languages from a system page.
$("ocrAdd").hidden = window.tansu.platform !== "win32";
settings.addEventListener("toggle", () => { if (settings.open) showOcr(); });
window.addEventListener("focus", () => { if (settings.open) { ocrLangs = null; showOcr(); } });

photosSwitch.onclick = () => enablePhotos(photosSwitch.getAttribute("aria-checked") !== "true");

// Tansu reads nothing until the person chooses what it may read.

const welcome = $("welcome");
const wFolders = $("wfolders");
const wPhotos = $<HTMLButtonElement>("wPhotos");
let welcomeDecided = false;
const chosen = new Map<string, boolean>();
const FOLDER_ICON: Record<string, string> = {
  documents: "FileText", desktop: "Monitor", downloads: "FileDown", pictures: "Image", videos: "Video", music: "Music",
};

function folderRow(path: string, label: string, iconName: string) {
  const li = document.createElement("li");
  li.className = "srow";
  const ic = document.createElement("span");
  ic.append(icon(iconName, 18));
  const text = document.createElement("div");
  text.className = "stext";
  const name = document.createElement("span");
  name.textContent = label;
  const full = document.createElement("small");
  full.dir = "ltr";
  full.textContent = path;
  full.title = path;
  text.append(name, full);
  const sw = document.createElement("button");
  sw.type = "button";
  sw.className = "switch";
  sw.setAttribute("role", "switch");
  sw.setAttribute("aria-label", label);
  sw.append(document.createElement("i"));
  setSwitch(sw, chosen.get(path) ?? false);
  sw.onclick = () => {
    chosen.set(path, !chosen.get(path));
    setSwitch(sw, chosen.get(path)!);
    updateWelcome();
  };
  li.append(ic, text, sw);
  return li;
}

function updateWelcome() {
  const n = [...chosen.values()].filter(Boolean).length;
  const go = $<HTMLButtonElement>("wGo");
  go.disabled = n === 0;
  go.textContent = n > 1 ? t("allowAccessN", { n: nf().format(n) }) : t("allowAccess");
}

async function openWelcome() {
  // Videos and music have no text to read; they can still be added by hand.
  const known = (await window.tansu.knownFolders()).filter((k) => !["videos", "music"].includes(k.id));
  for (const k of known) if (!chosen.has(k.path)) chosen.set(k.path, ["documents", "desktop", "downloads", "pictures"].includes(k.id));
  const label = (id: string, p: string) => {
    const key = `f_${id}` as AnyKey;
    const v = t(key);
    return v && v !== key ? v : baseName(p);
  };
  const rows = known.map((k) => folderRow(k.path, label(k.id, k.path), FOLDER_ICON[k.id] ?? "Folder"));
  for (const [p] of chosen) if (!known.some((k) => k.path === p)) rows.push(folderRow(p, baseName(p), "Folder"));
  wFolders.replaceChildren(...rows);
  updateWelcome();
  welcome.hidden = false;
  welcome.scrollTop = 0;
  document.body.classList.add("welcoming");
}

function closeWelcome() {
  store.set("welcomed", "1");
  welcome.hidden = true;
  document.body.classList.remove("welcoming");
  render();
}

$("wAdd").onclick = async () => {
  for (const p of await window.tansu.pickFolders()) chosen.set(p, true);
  openWelcome();
};
wPhotos.onclick = () => setSwitch(wPhotos, wPhotos.getAttribute("aria-checked") !== "true");
$("wSkip").onclick = closeWelcome;
$("wGo").onclick = async () => {
  for (const [path, on] of chosen) if (on) await window.tansu.call("add_folder", { path });
  if (wPhotos.getAttribute("aria-checked") === "true") enablePhotos(true);
  closeWelcome();
  refresh();
  q.focus();
};
$("rescanBtn").onclick = () => window.tansu.call("rescan");
$("settingsBtn").onclick = () => openSettings();
$("helpBtn").onclick = () => help.showModal();
for (const d of [settings, help, problemsDlg, whyDlg]) d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
window.tansu.onFocusSearch(() => { q.focus(); q.select(); });

function showState(s: AppState) {
  const p = s.progress;
  const parts: (string | HTMLElement)[] = [];
  if (s.repairing) parts.push(t("repairing"));
  else if (s.paused) parts.push(t(`paused_${s.pause_reason || "user"}` as AnyKey), t("ready", { n: nf().format(s.stats.docs) }));
  else if (p.phase === "scanning") parts.push(t("scanning", { n: nf().format(p.files_seen) }));
  else if (p.phase === "indexing") parts.push(t("indexing", { done: nf().format(p.indexed + p.failed), total: nf().format(p.to_index) }));
  else parts.push(t("ready", { n: nf().format(s.stats.docs) }));
  if (s.stats.failed) {
    // A span, not a button, so a long status line can end in an ellipsis.
    const b = document.createElement("span");
    b.className = "statlink";
    b.role = "button";
    b.tabIndex = 0;
    b.textContent = t("failed", { n: nf().format(s.stats.failed) });
    b.onclick = openProblems;
    b.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openProblems(); } };
    parts.push(b);
  }
  if (s.semantic === "loading") parts.push(t("meaningLoading"));
  else if (s.semantic === "failed") parts.push(t("meaningFailed"));
  else if (s.embedding > 0) parts.push(t("embedding", { n: nf().format(s.embedding) }));
  if (s.photos === "loading") parts.push(t("photosPreparing"));
  else if (s.photos === "ready" && s.photos_done < s.photos_total)
    parts.push(t("photosReading", { done: nf().format(s.photos_done), total: nf().format(s.photos_total) }));
  // Two lines at most: what Tansu is doing, then everything else.
  const lines = parts.length > 1 ? [[parts[0]], parts.slice(1)] : [parts];
  status.replaceChildren(...lines.map((xs) => {
    const l = document.createElement("span");
    l.className = "sline";
    xs.forEach((x, i) => l.append(...(i ? [" · ", x] : [x])));
    return l;
  }));
  status.title = [...status.children].map((c) => c.textContent).join("  ·  ") + (s.semantic_error ? `
${s.semantic_error}` : "");
  status.classList.toggle("busy", !s.paused && (s.repairing || p.phase !== "idle" || s.embedding > 0 || s.semantic === "loading"));
  if (status.classList.contains("busy")) {
    const spin = icon("LoaderCircle", 12);
    spin.classList.add("spin");
    status.firstElementChild?.prepend(spin);
  }
  renderFilters();

  showPause(s);
  showNotice(s);
  $("problemsInfo").textContent = s.stats.failed ? t("failed", { n: nf().format(s.stats.failed) }) : "";
  showFolders(s);
  $("indexInfo").textContent = t("indexInfo", { n: nf().format(s.stats.docs), k: nf().format(s.stats.with_text) });
  $("watchInfo").textContent = watchText(s);
  showPhotos(s);
  if (!welcomeDecided && s.stats.roots.length === 0 && store.get("welcomed") !== "1") openWelcome();
  welcomeDecided = true;
  showMeaning(s);
}

// The folder lists in Settings are drawn again only when they change: the
// state arrives every second, and redrawing would drop focus and clicks.
let listsKey = "";
function showFolders(s: AppState) {
  const offline = s.stats.offline_roots ?? [];
  const key = JSON.stringify([s.stats.roots, s.stats.excluded ?? [], offline]);
  if (key === listsKey) return;
  listsKey = key;
  rootsList.replaceChildren(
    ...s.stats.roots.map((r) => {
      const li = document.createElement("li");
      li.className = "srow";
      const ic = document.createElement("span");
      ic.append(icon("Folder", 18));
      const text = document.createElement("div");
      text.className = "stext";
      const name = document.createElement("span");
      name.textContent = r.split(/[\\/]/).filter(Boolean).pop() ?? r;
      if (offline.includes(r)) name.append(" ", offlineTag());
      const full = document.createElement("small");
      full.dir = "ltr";
      full.textContent = r;
      full.title = r;
      text.append(name, full);
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "iconbtn small";
      rm.title = t("remove");
      rm.setAttribute("aria-label", t("remove"));
      rm.append(icon("Trash2", 16));
      rm.onclick = async () => { await window.tansu.call("remove_folder", { path: r }); refresh(); };
      li.append(ic, text, rm);
      return li;
    }),
  );
  $("excludedList").replaceChildren(
    ...(s.stats.excluded ?? []).map((r) => {
      const li = document.createElement("li");
      li.className = "srow";
      const ic = document.createElement("span");
      ic.append(icon("FolderX", 18));
      const text = document.createElement("div");
      text.className = "stext";
      const name = document.createElement("span");
      name.textContent = t("excludedName", { name: baseName(r) });
      const full = document.createElement("small");
      full.dir = "ltr";
      full.textContent = r;
      full.title = r;
      text.append(name, full);
      const back = document.createElement("button");
      back.type = "button";
      back.textContent = t("includeBtn");
      back.onclick = async () => { await window.tansu.call("include_folder", { path: r }); refresh(); };
      li.append(ic, text, back);
      return li;
    }),
  );
}

async function refresh() {
  try {
    const s = await window.tansu.call<AppState>("state");
    const before = last;
    last = s;
    ctx.roots = s.stats.roots;
    const offlineBefore = ctx.offline.join("\n");
    ctx.offline = s.stats.offline_roots ?? [];
    if (!flashTimer || status.textContent !== t("copied")) showState(s);
    const changed = !before || before.stats.roots.length !== s.stats.roots.length || before.stats.docs !== s.stats.docs
      || before.stats.with_text !== s.stats.with_text || before.progress.phase !== s.progress.phase;
    if (changed) void loadTags();
    if (changed && (!q.value.trim() || !before)) runSearch(true);
    else if (before && ((s.photos === "ready" && before.photos !== "ready") || (s.semantic === "ready" && before.semantic !== "ready"))) runSearch(true);
    else if (offlineBefore !== ctx.offline.join("\n")) render(true);
  } catch (e) {
    status.textContent = String(e).includes("starting") ? "" : String(e);
  }
}

const keysEl = $("shortcutKeys");
const shortcutBtn = $<HTMLButtonElement>("shortcutBtn");
const shortcutHint = $("shortcutHint");
let recording = false;

function showKeys(acc: string) {
  keysEl.replaceChildren(...keyParts(acc).map((k) => {
    const b = document.createElement("kbd");
    b.textContent = k;
    return b;
  }));
}

async function showShortcut(note = "") {
  const sc = await window.tansu.shortcut();
  currentShortcut = sc;
  if (sc) showKeys(sc);
  else keysEl.replaceChildren();
  shortcutHint.textContent = note || (sc ? t("shortcutHint") : t("shortcutNone"));
  shortcutHint.classList.toggle("warn", !!note || !sc);
  renderWelcomeKeys();
}
let currentShortcut = "";
showShortcut();

shortcutBtn.onclick = () => {
  recording = !recording;
  shortcutBtn.textContent = recording ? t("cancel") : t("shortcutChange");
  if (recording) {
    keysEl.replaceChildren();
    shortcutHint.textContent = macKeys(t("shortcutPress"));
    shortcutHint.classList.remove("warn");
  } else showShortcut();
};
document.addEventListener("keydown", async (e) => {
  if (!recording) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.key === "Escape") return shortcutBtn.click();
  const acc = accelerator(e);
  if (!acc) return;
  recording = false;
  shortcutBtn.textContent = t("shortcutChange");
  const r = await window.tansu.setShortcut(acc);
  await showShortcut(r.ok ? "" : t("shortcutBusy", { keys: keyLabel(acc) }));
}, true);
settings.addEventListener("close", () => {
  if (!recording) return;
  recording = false;
  shortcutBtn.textContent = t("shortcutChange");
  showShortcut();
});

function renderWelcomeKeys() {
  const el = document.getElementById("wShortcut");
  const rowEl = document.getElementById("wShortcutRow");
  if (rowEl) rowEl.hidden = !currentShortcut;
  if (!el) return;

  el.textContent = currentShortcut ? t("shortcutWelcome", { keys: keyLabel(currentShortcut) }) : "";
}

const startup = $<HTMLButtonElement>("startup");
window.tansu.appInfo().then((info) => {
  $("version").textContent = t("version", { v: info.version });
  $("version").dataset.v = info.version;
  renderUpdate();
  startup.setAttribute("aria-checked", String(info.startup));
  setSwitch(prereleaseSwitch, info.prerelease);
  if (info.theme !== savedTheme()) { store.set("theme", info.theme === "system" ? null : info.theme); applyAppearance(); showAppearance(); }
});
startup.onclick = async () => {
  const on = await window.tansu.setStartup(startup.getAttribute("aria-checked") !== "true");
  startup.setAttribute("aria-checked", String(on));
};
$("quitBtn").onclick = () => window.tansu.quit();
$("licBtn").onclick = () => { window.tansu.openLicences().catch(() => { /* not built: pnpm notices */ }); };

const news = $<HTMLDialogElement>("news");
let update: UpdateState = { status: "idle", version: "", percent: 0, error: "" };

function renderUpdate() {
  const title = $("updTitle");
  const detail = $("updDetail");
  const btn = $<HTMLButtonElement>("updBtn");
  const v = $("version").dataset.v ?? "";
  btn.hidden = false;
  btn.disabled = false;
  btn.className = "";
  title.textContent = t("version", { v });
  detail.textContent = "";
  switch (update.status) {
    case "checking":
      detail.textContent = t("checking");
      btn.textContent = t("checkUpdates");
      btn.disabled = true;
      break;
    case "downloading":
      title.textContent = t("updateDownloading", { p: update.percent });
      detail.textContent = t("updateAvailable", { v: update.version });
      btn.hidden = true;
      break;
    case "ready":
      title.textContent = t("updateReady", { v: update.version });
      btn.textContent = t("restart");
      btn.className = "primary";
      break;
    case "error":
      title.textContent = t("updateError");
      detail.textContent = update.error;
      detail.title = update.error;
      btn.textContent = t("checkUpdates");
      break;
    case "dev":
      detail.textContent = t("devBuild");
      btn.hidden = true;
      break;
    case "manual":
      title.textContent = t("updManual");
      detail.textContent = t("updateAvailable", { v: update.version });
      btn.textContent = t("download");
      btn.className = "primary";
      break;
    default:
      if (update.status === "uptodate") detail.textContent = t("upToDate");
      btn.textContent = t("checkUpdates");
  }
  const latest = CHANGELOG[0];
  $("newsLatest").textContent = `${latest.version}  ·  ${releaseDate(latest.date)}`;
}

$("updBtn").onclick = () => (update.status === "ready" || update.status === "manual" ? window.tansu.installUpdate() : window.tansu.checkUpdates());
window.tansu.onUpdateState((s) => { update = s; renderUpdate(); });
window.tansu.updateState().then((s) => { update = s; renderUpdate(); });

// Release dates are calendar days ("2026-12-09"), read as midnight UTC: shown
// in UTC so they are the same day everywhere.
const releaseDate = (d: string) => new Intl.DateTimeFormat(lang, { dateStyle: "long", timeZone: "UTC" }).format(new Date(d));

function renderNews() {
  const list = $("newsList");
  list.replaceChildren(
    ...CHANGELOG.map((r) => {
      const sec = document.createElement("section");
      const h = document.createElement("h3");
      h.textContent = t("version", { v: r.version });
      const d = document.createElement("span");
      d.className = "newsdate";
      d.textContent = releaseDate(r.date);
      h.append(d);
      const ul = document.createElement("ul");
      for (const n of r.notes[lang] ?? r.notes.en) {
        const li = document.createElement("li");
        li.textContent = n;
        ul.append(li);
      }
      sec.append(h, ul);
      return sec;
    }),
  );
}
function openNews() {
  renderNews();
  news.showModal();
}
$("newsBtn").onclick = () => { settings.close(); openNews(); };
news.addEventListener("click", (e) => { if (e.target === news) news.close(); });

window.tansu.appInfo().then(({ version }) => {
  let seen: string | null = null;
  try { seen = localStorage.getItem("seenVersion"); localStorage.setItem("seenVersion", version); } catch { /* ignore */ }
  if (seen && seen !== version && CHANGELOG.some((r) => r.version === version)) openNews();
});

const pauseBtn = $<HTMLButtonElement>("pauseBtn");
const pauseSwitch = $<HTMLButtonElement>("pauseSwitch");
const batterySwitch = $<HTMLButtonElement>("batterySwitch");
const fullscreenSwitch = $<HTMLButtonElement>("fullscreenSwitch");
let userPaused = false;

function showPause(s: AppState) {
  userPaused = s.paused && s.pause_reason === "user";
  const label = t(userPaused ? "resumeIndexing" : "pauseIndexing");
  pauseBtn.replaceChildren(icon(userPaused ? "Play" : "Pause", 15));
  pauseBtn.title = label;
  pauseBtn.setAttribute("aria-label", label);
  pauseBtn.classList.toggle("on", s.paused);
  setSwitch(pauseSwitch, userPaused);
}
async function setUserPause(on: boolean) {
  userPaused = on;
  setSwitch(pauseSwitch, on);
  await window.tansu.call("pause", { paused: on, reason: "user" }).catch(report);
  refresh();
}
pauseBtn.onclick = () => setUserPause(!userPaused);
pauseSwitch.onclick = () => setUserPause(!userPaused);

async function showPausePrefs() {
  const p = await window.tansu.pausePrefs();
  setSwitch(batterySwitch, p.battery);
  setSwitch(fullscreenSwitch, p.fullscreen);
  $("fullscreenRow").hidden = !p.fullscreenSupported;
}
batterySwitch.onclick = async () => {
  const p = await window.tansu.setPausePrefs({ battery: batterySwitch.getAttribute("aria-checked") !== "true" });
  setSwitch(batterySwitch, p.battery);
  setTimeout(refresh, 200);
};
fullscreenSwitch.onclick = async () => {
  const p = await window.tansu.setPausePrefs({ fullscreen: fullscreenSwitch.getAttribute("aria-checked") !== "true" });
  setSwitch(fullscreenSwitch, p.fullscreen);
  setTimeout(refresh, 200);
};
settings.addEventListener("toggle", () => { if (settings.open) showPausePrefs(); });
showPausePrefs();

function confirmAsk(title: string, body: string, ok: string): Promise<boolean> {
  $("confirmTitle").textContent = title;
  $("confirmBody").textContent = body;
  $("confirmOk").textContent = ok;
  confirmBox.returnValue = "";
  confirmBox.showModal();
  return new Promise((resolve) => confirmBox.addEventListener("close", () => resolve(confirmBox.returnValue === "ok"), { once: true }));
}
function askText(title: string, body: string, value: string, ok: string, opts: { password?: boolean; alt?: string } = {}): Promise<{ value: string; alt: boolean } | null> {
  const box = $<HTMLDialogElement>("askBox");
  const input = $<HTMLInputElement>("askInput");
  $("askTitle").textContent = title;
  $("askBody").textContent = body;
  $("askBody").hidden = !body;
  $("askOk").textContent = ok;
  const alt = $<HTMLButtonElement>("askAlt");
  alt.hidden = !opts.alt;
  alt.textContent = opts.alt ?? "";
  input.type = opts.password ? "password" : "text";
  input.placeholder = opts.password ? t("passPh") : t("searchName");
  input.value = value;
  box.returnValue = "";
  box.showModal();
  input.select();
  input.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); box.close("ok"); } };
  return new Promise((resolve) => box.addEventListener("close", () => {
    const v = input.value;
    input.value = "";
    resolve(box.returnValue === "ok" ? { value: v, alt: false } : box.returnValue === "alt" ? { value: "", alt: true } : null);
  }, { once: true }));
}
$("rebuildBtn").onclick = async () => {
  if (!(await confirmAsk(t("rebuildConfirm"), t("rebuildBody"), t("rebuildBtn")))) return;
  await window.tansu.call("rebuild").catch(report);
  settings.close();
  refresh();
};

const notice = $("notice");
function showNotice(s: AppState) {
  const seen = store.get("seenRepair");
  if (!s.repaired_at || seen === String(s.repaired_at)) { notice.hidden = true; return; }
  $("noticeText").textContent = t("repairedNotice");
  notice.hidden = false;
}
$("noticeClose").onclick = () => {
  if (last) store.set("seenRepair", String(last.repaired_at));
  notice.hidden = true;
};

const CATEGORY_KEY = (c: Category) => `cat_${c}` as AnyKey;
const probList = $("probList");
const probMore = $<HTMLButtonElement>("probMore");
let probOffset = 0;
let probSeq = 0;

function problemRow(p: Problems["items"][number]) {
  const li = document.createElement("li");
  li.className = "prow";
  const tile = document.createElement("span");
  tile.className = "tile";
  tile.append(icon("FileX", 18));
  const text = document.createElement("div");
  text.className = "stext";
  const name = document.createElement("span");
  name.dir = "auto";
  name.textContent = p.name;
  const where = document.createElement("small");
  where.dir = "ltr";
  where.textContent = shortDir(p.path);
  where.title = p.path;
  const why = document.createElement("small");
  why.className = "reason";
  why.textContent = t(CATEGORY_KEY(p.category));
  if (p.error) why.title = p.error;
  text.append(name, where, why);
  const acts = document.createElement("div");
  acts.className = "pacts";
  const small = (ic: string, label: string, fn: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "iconbtn small";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(icon(ic, 16));
    b.onclick = fn;
    return b;
  };
  acts.append(
    small("ExternalLink", t("open"), () => openPath(p.path, false)),
    small("FolderOpen", t("reveal"), () => openPath(p.path, true)),
    small("RotateCcw", t("tryAgain"), async () => {
      await window.tansu.call("retry", { path: p.path }).catch(report);
      li.remove();
      setTimeout(refresh, 300);
    }),
  );
  li.append(tile, text, acts);
  return li;
}

async function loadProblems(reset: boolean) {
  const seq = ++probSeq;
  if (reset) probOffset = 0;
  let r: Problems;
  try {
    r = await window.tansu.call<Problems>("problems", { limit: 100, offset: probOffset });
  } catch (e) {
    report(e);
    return;
  }
  if (seq !== probSeq) return;
  if (reset) {
    probList.replaceChildren();
    const counts = $("probCounts");
    counts.replaceChildren(
      ...(Object.entries(r.counts) as [Category, number][])
        .sort((a, b) => b[1] - a[1])
        .map(([c, n]) => {
          const chip = document.createElement("span");
          chip.className = "pcount";
          chip.textContent = `${t(CATEGORY_KEY(c))}  ${nf().format(n)}`;
          return chip;
        }),
    );
    $("probIntro").textContent = r.total ? t("problemsIntro") : t("problemsNone");
  }
  probList.append(...r.items.map(problemRow));
  probOffset += r.items.length;
  probMore.hidden = probOffset >= r.total;
  $<HTMLButtonElement>("probRetry").hidden = r.total === 0;
}

async function openProblems() {
  help.close();
  settings.close();
  await loadProblems(true);
  if (!problemsDlg.open) problemsDlg.showModal();
}
probMore.onclick = () => loadProblems(false);
$("probRetry").onclick = async () => {
  await window.tansu.call("retry", { all_failed: true }).catch(report);
  flash(t("retryQueued"));
  problemsDlg.close();
  setTimeout(refresh, 300);
};
$("problemsBtn").onclick = openProblems;
$("helpProblems").onclick = openProblems;

const whyResult = $("whyResult");
let whyPath = "";
let whySeq = 0;

function whyText(e: Explain): [AnyKey, AnyKey] {
  const kind = e.kind === "indexed" ? (e.how ?? "content") : e.kind;
  return [`w_${kind}_t` as AnyKey, `w_${kind}_b` as AnyKey];
}

function whyFix(e: Explain): HTMLButtonElement | null {
  const make = (label: string, ic: string, fn: () => Promise<unknown>) => {
    const b = actionButton(ic, label, async () => {
      b.disabled = true;
      await fn().catch(report);
      refresh();
      setTimeout(() => explainPath(whyPath), 900);
      setTimeout(() => explainPath(whyPath), 4000);
    }, true);
    return b;
  };
  if (e.kind === "outside" && e.folder) return make(t("fixInclude"), "FolderPlus", () => window.tansu.call("add_folder", { path: e.folder }));
  if (e.kind === "excluded" && e.folder) return make(t("fixStopExcluding"), "FolderOpen", () => window.tansu.call("include_folder", { path: e.folder }));
  if (e.kind === "not_yet_seen") return make(t("fixScan"), "RefreshCw", () => window.tansu.call("rescan"));
  if (e.kind === "indexed" && (e.how === "failed" || (e.how === "name_only" && e.category && e.error)))
    return make(t("tryAgain"), "RotateCcw", () => window.tansu.call("retry", { path: e.path }));
  return null;
}

async function explainPath(path: string) {
  if (!path) return;
  const seq = ++whySeq;
  whyPath = path;
  let e: Explain;
  try {
    e = await window.tansu.call<Explain>("explain", { path });
  } catch (err) {
    if (seq === whySeq) { whyResult.hidden = false; whyResult.replaceChildren(note(String(err).replace(/^Error: /, ""))); }
    return;
  }
  if (seq !== whySeq) return;
  const [title, body] = whyText(e);
  const card = document.createElement("div");
  card.className = "whycard";
  const file = document.createElement("div");
  file.className = "whyfile";
  const name = document.createElement("span");
  name.dir = "auto";
  name.textContent = baseName(e.path);
  const full = document.createElement("small");
  full.dir = "ltr";
  full.textContent = dirOf(e.path);
  full.title = e.path;
  file.append(name, full);
  const h = document.createElement("h3");
  h.textContent = t(title);
  const p = document.createElement("p");
  p.textContent = t(body);
  card.append(file, h, p);
  if (e.category) {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = t(CATEGORY_KEY(e.category));
    if (e.error) tag.title = e.error;
    card.append(tag);
  }
  if (e.folder && e.kind !== "outside") {
    const f = document.createElement("code");
    f.dir = "ltr";
    f.textContent = e.folder;
    card.append(f);
  }
  const fix = whyFix(e);
  if (fix) {
    const row = document.createElement("div");
    row.className = "whyacts";
    row.append(fix);
    card.append(row);
  }
  whyResult.replaceChildren(card);
  whyResult.hidden = false;
}

function openWhy(path = "") {
  help.close();
  if (!path) { whyResult.hidden = true; whyResult.replaceChildren(); whyPath = ""; }
  if (!whyDlg.open) whyDlg.showModal();
  if (path) void explainPath(path);
}
$("whyPick").onclick = async () => {
  const p = await window.tansu.pickFile();
  if (p) explainPath(p);
};
$("helpWhy").onclick = () => openWhy();

document.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});
document.addEventListener("drop", (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  e.preventDefault();
  const p = window.tansu.pathForFile(f);
  if (!p) return;
  settings.close();
  problemsDlg.close();
  openWhy(p);
});

if (new URLSearchParams(location.search).has("glass")) document.documentElement.classList.add("glass");
// macOS keeps its window buttons inside the page's top left corner.
if (IS_MAC) document.documentElement.classList.add("mac");
window.tansu.onSetQuery((v) => { q.value = v; q.focus(); onInput(); });

const setNav = $("setNav");
const SECTIONS = ["general", "appearance", "island", "search", "quickbar", "shortcuts", "indexing", "library", "privacy", "about"] as const;
type SetSection = (typeof SECTIONS)[number];
let setSec: SetSection = SECTIONS.includes(store.get("setSec") as SetSection) ? store.get("setSec") as SetSection : "general";

function showSection(sec: SetSection) {
  setSec = sec;
  store.set("setSec", sec);
  setNav.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    const on = b.dataset.sec === sec;
    b.classList.toggle("on", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  });
  document.querySelectorAll<HTMLElement>(".set-sec").forEach((el) => (el.hidden = el.dataset.sec !== sec));
  $("setMain").scrollTop = 0;
  if (sec === "library") void drawTagManager();
  if (sec === "quickbar") void drawQuickBar();
  if (sec === "island") void drawIsland();
  if (sec === "search") void drawBuiltin();
  if (sec === "shortcuts") void drawShortcuts();
  if (sec === "privacy") showHistoryInfo();
}
setNav.querySelectorAll<HTMLButtonElement>("button").forEach((b) => (b.onclick = () => showSection(b.dataset.sec as SetSection)));
setNav.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const i = SECTIONS.indexOf(setSec) + (e.key === "ArrowDown" ? 1 : -1);
  const sec = SECTIONS[(i + SECTIONS.length) % SECTIONS.length];
  showSection(sec);
  setNav.querySelector<HTMLButtonElement>(`[data-sec="${sec}"]`)?.focus();
  e.preventDefault();
});

function openSettings(sec?: SetSection) {
  showSection(sec ?? setSec);
  showAppearance();
  drawSearchOptions();
  if (!settings.open) settings.showModal();
  setNav.querySelector<HTMLButtonElement>(".on")?.focus();
}
$("settingsClose").onclick = () => settings.close();

function seg(id: string, current: string, pick: (v: string) => void) {
  $(id).querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    const on = b.dataset.v === current;
    b.classList.toggle("on", on);
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(on));
    b.onclick = () => pick(b.dataset.v!);
  });
}
const isOn = (b: HTMLButtonElement) => b.getAttribute("aria-checked") === "true";
function rowSay(el: HTMLElement, text: string) {
  const before = el.dataset.t ? t(el.dataset.t as AnyKey) : el.textContent ?? "";
  el.textContent = text;
  window.setTimeout(() => { if (el.textContent === text) el.textContent = before; }, 4000);
}

const themeBtn = $<HTMLButtonElement>("themeBtn");
async function setTheme(v: Theme) {
  store.set("theme", v === "system" ? null : v);
  applyAppearance();
  showAppearance();
  await window.tansu.setTheme(v).catch(() => {});
  showAppearance();
}
function showThemeButton() {
  const dark = isDark();
  themeBtn.replaceChildren(icon(dark ? "Sun" : "Moon", 16));
  themeBtn.title = t(dark ? "toLight" : "toDark");
  themeBtn.setAttribute("aria-label", themeBtn.title);
}
themeBtn.onclick = () => setTheme(isDark() ? "light" : "dark");

const snipSwitch = $<HTMLButtonElement>("snipSwitch");
const libSwitch = $<HTMLButtonElement>("libSwitch");
function applyListPrefs() {
  document.body.classList.toggle("dense", store.get("density") === "compact");
  document.body.classList.toggle("no-snips", store.get("snippets") === "0");
  document.body.classList.toggle("no-lib", store.get("rowLib") === "0");
}
function showAppearance() {
  seg("themeSeg", savedTheme(), (v) => setTheme(v as Theme));
  seg("accentSeg", savedAccent(), (v) => { store.set("accent", v === "jade" ? null : v); applyAppearance(); showAppearance(); });
  $("accentSeg").querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    b.title = t(`acc_${b.dataset.v}` as AnyKey);
    b.setAttribute("aria-label", b.title);
    b.replaceChildren(...(b.dataset.v === savedAccent() ? [icon("Check", 14)] : []));
  });
  $("accentName").textContent = t(`acc_${savedAccent()}` as AnyKey);
  seg("sizeSeg", savedSize(), (v) => { store.set("textSize", v === "normal" ? null : v); applyAppearance(); showAppearance(); });
  seg("densitySeg", store.get("density") === "compact" ? "compact" : "comfortable", (v) => {
    store.set("density", v === "compact" ? v : null);
    applyListPrefs();
    showAppearance();
  });
  setSwitch(snipSwitch, store.get("snippets") !== "0");
  setSwitch(libSwitch, store.get("rowLib") !== "0");
  showThemeButton();
}
snipSwitch.onclick = () => { store.set("snippets", isOn(snipSwitch) ? "0" : null); applyListPrefs(); showAppearance(); };
libSwitch.onclick = () => { store.set("rowLib", isOn(libSwitch) ? "0" : null); applyListPrefs(); showAppearance(); };
onAppearance(showAppearance);
applyListPrefs();

const prereleaseSwitch = $<HTMLButtonElement>("prereleaseSwitch");
prereleaseSwitch.onclick = async () => setSwitch(prereleaseSwitch, await window.tansu.setPrerelease(!isOn(prereleaseSwitch)));

const meaningSwitch = $<HTMLButtonElement>("meaningSwitch");
let meaningWanted: boolean | null = null;
function showMeaning(s: AppState) {
  const on = meaningWanted ?? s.semantic !== "off";
  if (meaningWanted !== null && (s.semantic !== "off") === meaningWanted) meaningWanted = null;
  setSwitch(meaningSwitch, on);
  const info = $("meaningInfo");
  info.title = s.semantic_error;
  info.textContent = !on ? t("meaningOffInfo")
    : s.semantic === "failed" ? t("meaningFailed")
    : s.semantic === "loading" || s.semantic === "waiting" ? `${t("meaningHint")} · ${t("mPrep")}`
    : t("meaningHint");
}
meaningSwitch.onclick = async () => {
  meaningWanted = !isOn(meaningSwitch);
  setSwitch(meaningSwitch, meaningWanted);
  await window.tansu.call("semantic_enable", { on: meaningWanted }).catch(report);
  await refresh();
  runSearch(true);
};

const KIND_ORDER: Group[] = ["document", "pdf", "sheet", "slides", "text", "code", "image", "audio", "video", "email", "archive", "other"];
let hiddenKinds = new Set<Group>((() => { try { return JSON.parse(store.get("hiddenKinds") ?? "[]") as Group[]; } catch { return []; } })());
function drawKindChips() {
  $("kindChips").replaceChildren(...KIND_ORDER.map((g) => {
    const b = document.createElement("button");
    b.type = "button";
    const on = !hiddenKinds.has(g);
    b.className = "chip" + (on ? " on" : "");
    b.setAttribute("aria-pressed", String(on));
    b.append(icon(on ? "Check" : (GROUP_ICON[g] ?? "File"), 14), t(`g_${g}` as AnyKey));
    b.onclick = () => {
      if (on) hiddenKinds.add(g); else hiddenKinds.delete(g);
      store.set("hiddenKinds", hiddenKinds.size ? JSON.stringify([...hiddenKinds]) : null);
      drawKindChips();
      runSearch(true);
    };
    return b;
  }));
}

const PER_GROUP = ["", "5", "10", "25"];
const perGroup = () => Number(store.get("perGroup") || 0);
const openGroups = new Set<Group>();
const perGroupSel = $<HTMLSelectElement>("perGroup");
perGroupSel.onchange = () => { store.set("perGroup", perGroupSel.value || null); openGroups.clear(); render(true); };
const defaultSortSel = $<HTMLSelectElement>("defaultSort");
defaultSortSel.onchange = () => { store.set("defaultSort", defaultSortSel.value || null); store.set("sort", null); setSort(defaultSortSel.value as SortKey); };
function drawSearchOptions() {
  drawKindChips();
  perGroupSel.replaceChildren(...PER_GROUP.map((v) => new Option(v ? nf().format(Number(v)) : t("perGroupAll"), v)));
  perGroupSel.value = PER_GROUP.includes(store.get("perGroup") ?? "") ? store.get("perGroup")! : "";
  defaultSortSel.replaceChildren(...SORTS.map(([k, label]) => new Option(t(label), k)));
  defaultSortSel.value = defaultSortKey();
}

// Kept where the bar reads them: its own settings file (clipboard, web) and
// this app's storage (sections, how many items to keep, skin tone).

const LX_SECTIONS: [string, string, LKey | null][] = [
  ["calc", "Calculator", "s_calc"], ["link", "Link", "s_link"], ["saved", "Search", null], ["apps", "AppWindow", "s_apps"], ["cmds", "Command", "s_commands"],
  ["files", "Files", "s_files"], ["emoji", "Smile", "s_emoji"], ["clip", "ClipboardList", "s_clip"], ["web", "Globe", null],
];
const ENGINE_NAMES: Record<string, string> = { google: "Google", duckduckgo: "DuckDuckGo", bing: "Bing", wikipedia: "Wikipedia", youtube: "YouTube" };
type LxSection = { id: string; on: boolean };
function lxSections(): LxSection[] {
  let saved: LxSection[] = [];
  try { saved = (JSON.parse(store.get("lx-sections") ?? "[]") as LxSection[]).filter((x) => LX_SECTIONS.some(([id]) => id === x.id)); } catch { /* the default */ }
  for (const [id] of LX_SECTIONS) if (!saved.some((x) => x.id === id)) saved.push({ id, on: true });
  return saved;
}
const lxBestSwitch = $<HTMLButtonElement>("lxBestSwitch");
lxBestSwitch.onclick = () => { store.set("lx-best", isOn(lxBestSwitch) ? "0" : null); void drawQuickBar(); };
const lxCompactSwitch = $<HTMLButtonElement>("lxCompactSwitch");
lxCompactSwitch.onclick = () => { store.set("lx-compact", isOn(lxCompactSwitch) ? null : "1"); void drawQuickBar(); };
const clipSwitch = $<HTMLButtonElement>("clipSwitch");
const clipKeepSel = $<HTMLSelectElement>("clipKeep");
// "1d", "7d", "30d", or "n:<count>" for the last items.
const CLIP_KEEP = ["1d", "7d", "30d", "n:25", "n:50", "n:100", "n:200", "n:500"];
clipKeepSel.onchange = async () => {
  const v = clipKeepSel.value;
  const patch: Partial<LauncherPrefs> = v.startsWith("n:") ? { clipRetention: "n", clipKeep: Number(v.slice(2)) } : { clipRetention: v as LauncherPrefs["clipRetention"] };
  await window.tansuLauncher.setPrefs(patch).catch(() => {});
};
let lxPrefs: LauncherPrefs | null = null;

function settingRow(iconEl: Element, label: string, hint: string, control: HTMLElement) {
  const li = document.createElement("li");
  li.className = "srow";
  const ic = document.createElement("span");
  ic.append(iconEl);
  const text = document.createElement("div");
  text.className = "stext";
  const name = document.createElement("span");
  name.textContent = label;
  text.append(name);
  if (hint) {
    const small = document.createElement("small");
    small.textContent = hint;
    text.append(small);
  }
  li.append(ic, text, control);
  return li;
}
function switchBtn(on: boolean, label: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "switch";
  b.setAttribute("role", "switch");
  b.setAttribute("aria-label", label);
  b.append(document.createElement("i"));
  setSwitch(b, on);
  b.onclick = onClick;
  return b;
}
function smallBtn(iconName: string, label: string, onClick: () => void, disabled = false) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "iconbtn small";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(iconName, 16));
  b.disabled = disabled;
  b.onclick = onClick;
  return b;
}

// Tansu Island (Atoll, in resources/island): Windows only.
const islandSwitch = $<HTMLButtonElement>("islandSwitch");
const islandSettingsBtn = $<HTMLButtonElement>("islandSettingsBtn");
function showIsland(st: IslandState) {
  $("islandMissing").hidden = st.installed;
  $("islandBlocked").hidden = !st.blocked;
  islandSwitch.disabled = !st.installed;
  setSwitch(islandSwitch, st.enabled);
  islandSettingsBtn.disabled = !st.installed;
}
islandSwitch.onclick = async () => {
  if (islandSwitch.disabled) return;
  try { showIsland(await window.tansu.setIsland(!isOn(islandSwitch))); } catch { /* drawn again on the next visit */ }
};
islandSettingsBtn.onclick = async () => {
  try { showIsland(await window.tansu.islandSettings()); } catch { /* not installed */ }
};
async function drawIsland() {
  try { showIsland(await window.tansu.islandState()); } catch { /* not answered */ }
}
if (IS_WIN) setNav.querySelector<HTMLElement>('[data-sec="island"]')!.hidden = false;
else if (setSec === "island") setSec = "general";

async function drawBuiltin() {
  let list: { id: string; on: boolean }[];
  try { list = await window.tansu.call("builtin_list"); } catch { return; }
  $("builtinList").replaceChildren(...list.map((r) => {
    const row = settingRow(icon("FolderX", 18), r.id, "", switchBtn(r.on, r.id, async () => {
      await window.tansu.call("builtin_set", { id: r.id, on: !r.on }).catch(report);
      void drawBuiltin();
    }));
    row.querySelector(".stext span")?.setAttribute("dir", "ltr");
    return row;
  }));
}

async function drawQuickBar() {
  const lt = launcherTranslator(lang);
  setSwitch(lxBestSwitch, store.get("lx-best") !== "0");
  setSwitch(lxCompactSwitch, store.get("lx-compact") === "1");
  const list = lxSections();
  const save = (l: LxSection[]) => { store.set("lx-sections", JSON.stringify(l)); void drawQuickBar(); };
  $("lxSections").replaceChildren(...list.map((sec, i) => {
    const [, ic, key] = LX_SECTIONS.find(([id]) => id === sec.id)!;
    const label = key ? lt(key) : sec.id === "saved" ? t("savedSearches") : t("lxWeb");
    const acts = document.createElement("div");
    acts.className = "rowacts";
    const move = (d: number) => { const l = [...list]; [l[i], l[i + d]] = [l[i + d], l[i]]; save(l); };
    acts.append(
      smallBtn("ArrowUp", t("moveUp"), () => move(-1), i === 0),
      smallBtn("ArrowDown", t("moveDown"), () => move(1), i === list.length - 1),
      switchBtn(sec.on, label, () => save(list.map((x) => (x.id === sec.id ? { ...x, on: !x.on } : x)))),
    );
    return settingRow(icon(ic, 18), label, "", acts);
  }));
  try { lxPrefs = await window.tansuLauncher.prefs(); } catch { lxPrefs = null; }
  const p = lxPrefs;
  $("lxWeb").replaceChildren(...(p?.engines ?? []).map((id) => {
    const glyph = document.createElement("span");
    glyph.className = "lxglyph";
    glyph.textContent = (ENGINE_NAMES[id] ?? id).slice(0, 1);
    const name = ENGINE_NAMES[id] ?? id;
    return settingRow(glyph, name, "", switchBtn(p!.web.includes(id), name, async () => {
      const web = p!.web.includes(id) ? p!.web.filter((x) => x !== id) : [...p!.web, id];
      await window.tansuLauncher.setPrefs({ web }).catch(() => {});
      void drawQuickBar();
    }));
  }));
  setSwitch(clipSwitch, !!p?.clipboard);
  const oldKeep = store.get("lx-clipKeep");
  if (oldKeep && p) { store.set("lx-clipKeep", null); Object.assign(p, await window.tansuLauncher.setPrefs({ clipRetention: "n", clipKeep: Number(oldKeep) }).catch(() => ({}))); }
  clipKeepSel.replaceChildren(...CLIP_KEEP.map((v) => new Option(v.startsWith("n:") ? t("retN", { n: nf().format(Number(v.slice(2))) }) : t(`ret_${v}` as AnyKey), v)));
  const keepNow = p?.clipRetention && p.clipRetention !== "n" ? p.clipRetention : `n:${p?.clipKeep ?? 200}`;
  if (!CLIP_KEEP.includes(keepNow)) clipKeepSel.append(new Option(t("retN", { n: nf().format(p?.clipKeep ?? 200) }), keepNow));
  clipKeepSel.value = keepNow;
  drawClipPrivacy(p);
  const tone = Math.max(0, Math.min(5, Number(store.get("lx-tone") || 0) || 0));
  seg("toneSeg", String(tone), (v) => { store.set("lx-tone", v === "0" ? null : v); void drawQuickBar(); });
  $("toneSeg").querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    b.title = t(`tone_${b.dataset.v}` as AnyKey);
    b.setAttribute("aria-label", b.title);
    b.replaceChildren(...(b.dataset.v === String(tone) ? [icon("Check", 14)] : []));
  });
  $("toneName").textContent = t(`tone_${tone}` as AnyKey);
}
clipSwitch.onclick = async () => {
  await window.tansuLauncher.setPrefs({ clipboard: !isOn(clipSwitch) }).catch(() => {});
  void drawQuickBar();
};
async function clearClipboardHistory(say: HTMLElement) {
  if (!(await confirmAsk(t("clipClearAsk"), t("clipClearBody"), t("clearBtn")))) return;
  await window.tansuLauncher.clipClear().catch(report);
  rowSay(say, t("clipCleared"));
}
$("clipClearBtn").onclick = () => clearClipboardHistory($("clipClearBtn").previousElementSibling!.querySelector("small")!);
$("clipClearBtn2").onclick = () => clearClipboardHistory($("clipClearBtn2").previousElementSibling!.querySelector("small")!);

// Apps whose copies are never kept (password managers to start with), and a
// five-minute pause. The bar's own settings hold both.

function drawClipPrivacy(p: LauncherPrefs | null) {
  const list = p?.clipIgnore ?? [];
  $("clipIgnoreList").replaceChildren(...list.map((name) => {
    const chip = document.createElement("span");
    chip.className = "ignchip";
    const l = document.createElement("span");
    l.textContent = name;
    const x = smallBtn("X", t("remove"), async () => {
      await window.tansuLauncher.setPrefs({ clipIgnore: list.filter((n) => n !== name) }).catch(() => {});
      void drawQuickBar();
    });
    chip.append(l, x);
    return chip;
  }));
  const until = p?.pausedUntil ?? 0;
  const paused = until > Date.now();
  const hint = $("clipPauseHint");
  hint.textContent = paused ? t("clipPausedTill", { time: new Intl.DateTimeFormat(lang, { timeStyle: "short" }).format(until) }) : t("clipPauseHint");
  const btn = $<HTMLButtonElement>("clipPauseBtn");
  btn.textContent = paused ? t("clipResume") : t("clipPauseBtn");
  btn.disabled = !p?.clipboard;
  btn.onclick = async () => {
    await window.tansuLauncher.clipPause(paused ? 0 : 5).catch(() => {});
    void drawQuickBar();
  };
}
$("clipIgnoreForm").onsubmit = async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("clipIgnoreIn");
  const name = input.value.trim();
  if (!name) return;
  const list = lxPrefs?.clipIgnore ?? [];
  if (!list.some((n) => n.toLowerCase() === name.toLowerCase())) await window.tansuLauncher.setPrefs({ clipIgnore: [...list, name] }).catch(() => {});
  input.value = "";
  void drawQuickBar();
};

// Item hotkeys are registered by the main process; aliases live in this app's
// storage. A clash is shown on both rows.

let scRecording = "";
function keycaps(acc: string) {
  const s = document.createElement("span");
  s.className = "keycaps";
  s.dir = "ltr";
  s.append(...keyParts(acc).map((k) => { const b = document.createElement("kbd"); b.textContent = k; return b; }));
  return s;
}
function scRow(iconName: string, label: string, hint: string, control: HTMLElement, warn = false) {
  const li = settingRow(icon(iconName, 18), label, hint, control);
  if (warn) li.querySelector("small")?.classList.add("warn");
  return li;
}
async function drawShortcuts() {
  const lt = launcherTranslator(lang);
  const info = await window.tansu.itemKeys().catch(() => ({ keys: {} as Record<string, { acc: string; label: string }>, failed: [] as string[], launcher: currentShortcut, voice: "" }));
  const names = aliases();
  const appKeys: [string, string][] = [[info.launcher, t("scQuickBar")], [info.voice, t("scVoice")]];
  const clashOf = (key: string, acc: string) => {
    if (!acc) return "";
    const app = appKeys.find(([a]) => a === acc);
    if (app) return app[1];
    const other = Object.entries(info.keys).find(([k, v]) => k !== key && v.acc === acc);
    return other ? other[1].label : "";
  };
  const appRow = (acc: string, label: string, hint: string, iconName: string) => {
    const clash = Object.values(info.keys).find((v) => v.acc === acc);
    return scRow(iconName, label, clash ? t("scConflict", { name: clash.label }) : hint, acc ? keycaps(acc) : document.createElement("span"), !!clash);
  };
  $("scApp").replaceChildren(
    appRow(info.launcher, t("scQuickBar"), t("scChangeIn"), "Command"),
    appRow(info.voice, t("scVoice"), t("scFixed"), "Mic"),
  );
  const keys = [...new Set([...Object.keys(info.keys), ...Object.keys(names)])];
  const aliasCount = new Map<string, number>();
  for (const v of Object.values(names)) aliasCount.set(v.alias.toLowerCase(), (aliasCount.get(v.alias.toLowerCase()) ?? 0) + 1);
  const rows = keys.map((key) => {
    const hk = info.keys[key];
    const al = names[key];
    const label = hk?.label ?? al?.label ?? key;
    const acts = document.createElement("div");
    acts.className = "rowacts scacts";
    const rec = document.createElement("button");
    rec.type = "button";
    rec.className = "screc";
    rec.title = t("scHotkey");
    if (scRecording === key) rec.textContent = macKeys(t("scPress"));
    else if (hk?.acc) rec.append(keycaps(hk.acc));
    else rec.textContent = t("scNoKey");
    rec.onclick = () => { scRecording = scRecording === key ? "" : key; void drawShortcuts(); };
    const input = document.createElement("input");
    input.className = "scalias";
    input.value = al?.alias ?? "";
    input.placeholder = t("scAlias");
    input.setAttribute("aria-label", t("scAlias"));
    input.maxLength = 40;
    input.onchange = () => {
      const r = setAlias(key, input.value, label);
      if (!r.ok) { input.value = al?.alias ?? ""; showToast(t("scAliasTaken", { alias: input.value, name: r.with })); }
      void drawShortcuts();
    };
    const rm = smallBtn("X", t("scRemove"), async () => {
      setAlias(key, "", label);
      await window.tansu.setItemKey(key, "", label).catch(() => {});
      void drawShortcuts();
    });
    acts.append(rec, input, rm);
    const notes: string[] = [];
    const clash = clashOf(key, hk?.acc ?? "");
    if (clash) notes.push(t("scConflict", { name: clash }));
    else if (hk && info.failed.includes(key)) notes.push(t("scTaken"));
    if (al && (aliasCount.get(al.alias.toLowerCase()) ?? 0) > 1) notes.push(t("scAliasTaken", { alias: al.alias, name: label }));
    const kind = key.slice(0, key.indexOf(":"));
    const ic = kind === "app" ? "AppWindow" : kind === "saved" ? "Search" : kind === "file" ? "File" : "Command";
    return scRow(ic, label, notes.join(" · "), acts, notes.length > 0);
  });
  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "setempty";
    li.textContent = t("scNone", { keys: keyLabel(IS_MAC ? "Command+K" : "Control+K") });
    rows.push(li);
  }
  $("scItems").replaceChildren(...rows);
  const MODK = IS_MAC ? "Command" : "Control";
  $("scBar").replaceChildren(
    scRow("Ellipsis", t("scActions"), "", keycaps(`${MODK}+K`)),
    scRow("PanelsTopLeft", t("scOpenMain"), "", keycaps(`${MODK}+O`)),
    scRow("Copy", t("scCopyPath"), "", keycaps(`${MODK}+Shift+C`)),
    scRow("FolderOpen", lt("showFolder"), "", keycaps(`${MODK}+Enter`)),
  );
}
document.addEventListener("keydown", async (e) => {
  if (!scRecording) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const key = scRecording;
  if (e.key === "Escape") { scRecording = ""; return void drawShortcuts(); }
  const label = (await window.tansu.itemKeys().catch(() => null))?.keys[key]?.label ?? aliases()[key]?.label ?? key;
  if (e.key === "Backspace" || e.key === "Delete") {
    scRecording = "";
    await window.tansu.setItemKey(key, "", label).catch(() => {});
    return void drawShortcuts();
  }
  const acc = accelerator(e);
  if (!acc) return;
  scRecording = "";
  const r = await window.tansu.setItemKey(key, acc, label).catch(() => ({ ok: false, error: "taken" as const, with: "" }));
  if (!r.ok) {
    showToast(r.error === "conflict" ? t("scConflict", { name: r.with ?? "" }) : r.error === "app" ? t("scConflict", { name: "Tansu" })
      : r.error === "invalid" ? macKeys(t("scInvalid")) : t("scTaken"));
  }
  void drawShortcuts();
}, true);
settings.addEventListener("close", () => { scRecording = ""; });

const setPrivateSwitch = $<HTMLButtonElement>("setPrivateSwitch");
setPrivateSwitch.onclick = () => setSwitch(setPrivateSwitch, !isOn(setPrivateSwitch));
$("setExportBtn").onclick = async () => {
  let pass: string | null = null;
  if (isOn(setPrivateSwitch)) {
    pass = (await askText(t("passTitle"), t("passBody"), "", t("exportBtn"), { password: true }))?.value ?? "";
    if (!pass) return;
  }
  try {
    const file = await window.tansu.settingsExport(await buildBackup(pass));
    if (file) rowSay($("setExportHint"), t("setExported"));
  } catch (e) { rowSay($("setExportHint"), String(e).replace(/^Error: /, "")); }
};
$("setImportBtn").onclick = async () => {
  const say = $("setImportHint");
  let text: string | null = null;
  try { text = await window.tansu.settingsImport(); } catch (e) { return rowSay(say, String(e).replace(/^Error: /, "")); }
  if (text === null) return;
  const b = parseBackup(text);
  if (!b) return rowSay(say, t("setImportFailed"));
  let priv = null;
  if (b.private) {
    for (;;) {
      const r = await askText(t("passEnter"), t("passEnterBody"), "", t("importBtn"), { password: true, alt: t("passSkip") });
      if (!r) return;
      if (r.alt) break;
      priv = await unseal(b.private, r.value);
      if (priv) break;
      showToast(t("passWrong"));
    }
  }
  await applyBackup(b, priv);
  rowSay(say, t("setImported"));
  window.setTimeout(() => location.reload(), 600);
};

let renaming = "";
let paletteFor = "";
async function drawTagManager() {
  await loadTags();
  const rows = tagRows();
  const ul = $("tagMgr");
  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "setempty";
    li.textContent = t("tagsNone");
    ul.replaceChildren(li);
    return;
  }
  ul.replaceChildren(...rows.map((r) => {
    const li = document.createElement("li");
    li.className = "tagrow";
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "tdotbtn";
    dot.title = `${t("colour")}: ${colorName(r.color)}`;
    dot.setAttribute("aria-label", dot.title);
    dot.setAttribute("aria-expanded", String(paletteFor === r.label));
    dot.append(tagDot(r.color));
    dot.onclick = () => { paletteFor = paletteFor === r.label ? "" : r.label; void drawTagManager(); };
    const text = document.createElement("div");
    text.className = "stext";
    const acts = document.createElement("div");
    acts.className = "rowacts";
    if (renaming === r.label) {
      const input = document.createElement("input");
      input.value = r.label;
      input.maxLength = 60;
      input.setAttribute("aria-label", t("renameTag"));
      const done = async () => {
        const to = input.value.trim();
        renaming = "";
        if (!to || to === r.label) return void drawTagManager();
        const other = rows.find((x) => x.label.toLowerCase() === to.toLowerCase() && x.label !== r.label);
        if (other && !(await confirmAsk(t("mergeAsk", { from: r.label, to: other.label }), t("mergeBody", { from: r.label, to: other.label }), t("mergeTag").replace("…", "")))) return void drawTagManager();
        await window.tansu.call("tag_rename", { from: r.label, to }).catch(report);
        afterTagsChanged(r.label);
      };
      input.onkeydown = (e) => {
        if (e.key === "Enter") { e.preventDefault(); void done(); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); renaming = ""; void drawTagManager(); }
      };
      text.append(input);
      const save = document.createElement("button");
      save.type = "button";
      save.className = "primary";
      save.textContent = t("renameSave");
      save.onclick = () => void done();
      acts.append(save, smallBtn("X", t("cancel"), () => { renaming = ""; void drawTagManager(); }));
      requestAnimationFrame(() => { input.focus(); input.select(); });
    } else {
      const name = document.createElement("span");
      name.dir = "auto";
      name.textContent = r.label;
      const n = document.createElement("small");
      n.textContent = `${r.count === 1 ? t("tagFile1") : t("tagFiles", { n: nf().format(r.count) })} · ${[...r.kinds].map((k) => t(`tk_${k}` as AnyKey)).join(", ")}`;
      text.append(name, n);
      const ren = document.createElement("button");
      ren.type = "button";
      ren.append(icon("Pencil", 14), t("renameTag"));
      ren.onclick = () => { renaming = r.label; void drawTagManager(); };
      acts.append(ren);
      const others = rows.filter((x) => x.label !== r.label);
      if (others.length) {
        const wrap = document.createElement("label");
        wrap.className = "selectwrap";
        const sel = document.createElement("select");
        sel.setAttribute("aria-label", t("mergePick"));
        const first = new Option(t("mergeTag"), "");
        first.disabled = true;
        sel.append(first, ...others.map((x) => new Option(x.label, x.label)));
        sel.value = "";
        sel.onchange = async () => {
          const to = sel.value;
          sel.value = "";
          if (!to || !(await confirmAsk(t("mergeAsk", { from: r.label, to }), t("mergeBody", { from: r.label, to }), t("mergeTag").replace("…", "")))) return;
          await window.tansu.call("tag_rename", { from: r.label, to }).catch(report);
          afterTagsChanged(r.label);
        };
        wrap.append(sel, icon("ChevronDown", 16));
        acts.append(wrap);
      }
      acts.append(smallBtn("Trash2", t("deleteTag"), async () => {
        if (!(await confirmAsk(t("deleteTagAsk", { label: r.label }), t("deleteTagBody", { n: nf().format(r.count) }), t("deleteTag")))) return;
        await window.tansu.call("tag_delete", { label: r.label }).catch(report);
        afterTagsChanged(r.label);
      }));
    }
    li.append(dot, text, acts);
    if (paletteFor === r.label) {
      const pal = document.createElement("div");
      pal.className = "tagpal";
      pal.setAttribute("role", "radiogroup");
      pal.setAttribute("aria-label", t("colour"));
      for (const c of ["", ...TAG_COLORS]) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = c === r.color ? "on" : "";
        b.title = colorName(c);
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(c === r.color));
        b.setAttribute("aria-label", b.title);
        b.append(tagDot(c));
        b.onclick = async () => { paletteFor = ""; await setTagColor(r.label, c); void drawTagManager(); };
        pal.append(b);
      }
      li.append(pal);
    }
    return li;
  }));
}
function afterTagsChanged(label: string) {
  if (tagFilter.toLowerCase() === label.toLowerCase()) tagFilter = "";
  briefs.clear();
  pane.dataset.shown = "";
  void drawTagManager();
  runSearch(true);
}
$("libExportBtn").onclick = async () => {
  const say = $("libExportBtn").previousElementSibling!.querySelector("small")!;
  try {
    const r = await window.tansu.libExport();
    if (r) rowSay(say, t("libExported", { tags: nf().format(r.tags), files: nf().format(r.files) }));
  } catch (e) { rowSay(say, String(e).replace(/^Error: /, "")); }
};
$("libImportBtn").onclick = async () => {
  const say = $("libImportInfo");
  try {
    const r = await window.tansu.libImport();
    if (!r) return;
    rowSay(say, t("libImported", { tags: nf().format(r.tags), files: nf().format(r.files) }));
    afterTagsChanged("");
  } catch (e) {
    rowSay(say, /not a Tansu|too large/.test(String(e)) ? t("libImportFailed") : String(e).replace(/^Error: /, ""));
  }
};

const histSwitch = $<HTMLButtonElement>("histSwitch");
function showHistoryInfo() {
  setSwitch(histSwitch, store.get("keepHistory") !== "0");
  const n = history().length;
  $("histInfo").textContent = n ? t("histCount", { n: nf().format(n) }) : t("histNone");
  $<HTMLButtonElement>("histClearBtn").disabled = n === 0;
}
histSwitch.onclick = () => {
  const on = !isOn(histSwitch);
  store.set("keepHistory", on ? null : "0");
  if (!on) store.set("history", null);
  showHistoryInfo();
  if (isHome()) render(true);
};
$("histClearBtn").onclick = () => {
  store.set("history", null);
  showHistoryInfo();
  rowSay($("histInfo"), t("searchesCleared"));
  if (isHome()) render(true);
};

$("webBtn").onclick = () => { window.tansu.openWebsite().catch(() => {}); };

settings.addEventListener("close", () => { renaming = ""; paletteFor = ""; });

applyLang();
refresh();
setInterval(refresh, 1000);

// Tags in use, for the sidebar and the add-tag suggestions.
void loadTags();
