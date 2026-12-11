// Pieces shared by the main window and the launcher bar.
import {
  createElement, Search, Settings, FolderPlus, FolderOpen, ExternalLink, X, RefreshCw, FileText,
  FileSpreadsheet, Presentation, FileImage, FileMusic, FileVideo, FileCode, File, Trash2, Languages,
  ShieldCheck, CircleHelp, CalendarDays, ChevronDown, ChevronRight, Copy, Check, FileArchive, NotebookText,
  CornerDownLeft, PanelsTopLeft, Keyboard, Brain, Power, Folder, Mic, Square, LoaderCircle, Download, Sparkle,
  FolderLock, Image, Monitor, Music, Video, FileDown, House, ScanText, Shapes, ArrowLeft, FolderX, Mail, Eye, TextSearch, FolderSearch, Pin, PinOff, ChevronUp,
  Pause, Play, BatteryLow, Gamepad2, FileX, FileQuestionMark, FileSearch, RotateCcw, Wrench, Unplug,
  Files, Clock, PanelLeft, ArrowUpDown, ScrollText, Sheet, CodeXml, Star, Tag as TagIcon, Trash, Plus, Bookmark, BookmarkCheck, Maximize2, ListPlus, Ellipsis, Archive, Pencil,
  Sun, Moon, Palette, SlidersHorizontal, Gauge, Tags, Info, ArrowUp, ArrowDown, Merge, Upload, ClipboardList, Eraser, Globe, ALargeSmall, Rows3, Rows2, History, Hand, Lock, Smile, Calculator, AppWindow, Link, Command, Layers, ListFilter, TextQuote, Sparkles,
  BookmarkPlus, AtSign, Timer, PanelTop, type IconNode,
} from "lucide";

export type Group = "pdf" | "document" | "sheet" | "slides" | "code" | "text" | "image" | "audio" | "video" | "archive" | "email" | "other";
export type Hit = {
  doc_id: number; path: string; name: string; ext: string; group: Group; size: number; mtime: number;
  score: number; chunk: number | null; loc: number | null; snippet: string; ranges: [number, number][];
  matched_name: boolean; matched_text: boolean; matched_meaning: boolean; matched_image: boolean;
};
export type Passage = { chunk: number; loc: number | null; text: string; ranges: [number, number][]; ocr?: boolean };
export type Preview = {
  doc_id: number; path: string; name: string; ext: string; group: Group; size: number; mtime: number;
  status: number; error: string | null; passages: Passage[]; focus: number | null; total: number;
  pages: number | null; skipped: number;
  ocr?: boolean; ocr_pages?: number[];
};
export type Progress = { phase: string; files_seen: number; to_index: number; indexed: number; failed: number; current: string };
export type Stats = {
  roots: string[]; excluded: string[]; docs: number; with_text: number; name_only: number; failed: number; chunks: number;
  embedded: number; offline_roots: string[];
};
export type UpdateState = {
  status: "idle" | "dev" | "checking" | "uptodate" | "downloading" | "ready" | "error" | "manual";
  version: string; percent: number; error: string;
  url?: string;
};
export type Theme = "system" | "light" | "dark";
export type NotchModule = "search" | "status" | "shelf" | "clip" | "media" | "timers";
export type NotchPrefs = {
  enabled: boolean; display: "primary" | "cursor"; open: "hover" | "click"; hideFullscreen: boolean;
  modules: { id: NotchModule; on: boolean }[]; supported: boolean; platform: string; mediaAvailable: boolean;
};
export type VoiceState = "absent" | "downloading" | "available" | "loading" | "ready" | "failed";
export type AppState = {
  stats: Stats; progress: Progress; semantic: "waiting" | "loading" | "ready" | "failed" | "off"; semantic_error: string; embedding: number;
  photos: "off" | "loading" | "ready" | "failed"; photos_error: string; photos_done: number; photos_total: number;
  voice: VoiceState; voice_error: string; voice_done: number; voice_total: number;
  paused: boolean; pause_reason: "" | "user" | "battery" | "fullscreen"; repairing: boolean; repaired_at: number;
  watch?: { live: boolean; unwatched: string[]; limit: number | null };
};
export type TagKind = "topic" | "project" | "method" | "application" | "person" | "other";
export type Tag = { kind: TagKind; label: string; color: string };
export type TagCount = Tag & { count: number };
export type FileInfo = { tags: Tag[]; rating: number; opened_at: number; note: string };
export type Brief = { rating: number; tags: Tag[] };
export type Category = "password" | "cloud" | "binary" | "too_large" | "timeout" | "access" | "unsupported" | "damaged";
export type Problem = {
  doc_id: number; path: string; name: string; ext: string; size: number; mtime: number; status: number;
  error: string | null; category: Category;
};
export type Problems = { total: number; counts: Partial<Record<Category, number>>; items: Problem[] };
export type Explain = {
  kind: "indexed" | "outside" | "offline_root" | "missing" | "folder" | "excluded" | "system" | "hidden" | "gitignored" | "not_yet_seen";
  path: string; root: string | null; folder: string | null; how: "content" | "name_only" | "failed" | "pending" | null;
  category: Category | null; error: string | null; doc_id: number | null;
};

declare global {
  interface Window {
    tansu: {
      platform: string;
      call<T>(method: string, params?: unknown): Promise<T>;
      pickFolders(): Promise<string[]>;
      pickFile(): Promise<string>;
      pathForFile(file: File): string;
      pausePrefs(): Promise<{ battery: boolean; fullscreen: boolean; fullscreenSupported: boolean }>;
      setPausePrefs(patch: { battery?: boolean; fullscreen?: boolean }): Promise<{ battery: boolean; fullscreen: boolean }>;
      knownFolders(): Promise<{ id: string; path: string }[]>;
      openLanguageSettings(): Promise<void>;
      openLicences(): Promise<void>;
      openFile(path: string): Promise<void>;
      revealFile(path: string): Promise<void>;
      trashFile(path: string): Promise<void>;
      shortcut(): Promise<string>;
      peek: (hit: Hit, query: string) => Promise<void>;
      hidePeek: () => Promise<void>;
      onPeek: (fn: (hit: Hit, query: string) => void) => void;
      startDrag: (path: string) => void;
      setShortcut(acc: string): Promise<{ ok: boolean; shortcut?: string | null }>;
      copyText(text: string): Promise<void>;
      setTrayLabels(labels: { show: string; quit: string }): Promise<void>;
      onFocusSearch(fn: () => void): void;
      openMain(query: string): Promise<void>;
      hideLauncher(): Promise<void>;
      setLauncherHeight(h: number): Promise<void>;
      onLauncherShown(fn: () => void): void;
      onSetQuery(fn: (q: string) => void): void;
      appInfo(): Promise<{ version: string; startup: boolean; theme: Theme; prerelease: boolean }>;
      setTheme(theme: Theme): Promise<Theme>;
      setPrerelease(on: boolean): Promise<boolean>;
      openWebsite(): Promise<void>;
      libExport(): Promise<{ file: string; tags: number; files: number } | null>;
      libImport(): Promise<{ tags: number; files: number } | null>;
      setStartup(on: boolean): Promise<boolean>;
      quit(): Promise<void>;
      voiceShortcut(): Promise<string>;
      updateState(): Promise<UpdateState>;
      checkUpdates(): Promise<void>;
      installUpdate(): Promise<void>;
      onUpdateState(fn: (s: UpdateState) => void): void;
      onVoiceToggle(fn: () => void): void;
      itemKeys(): Promise<{ keys: Record<string, { acc: string; label: string }>; failed: string[]; launcher: string; voice: string }>;
      setItemKey(key: string, acc: string, label: string): Promise<{ ok: boolean; error?: "invalid" | "app" | "conflict" | "taken"; with?: string }>;
      setItemKeys(map: Record<string, { acc: string; label: string }>): Promise<{ failed: string[] }>;
      openSaved(id: string): Promise<void>;
      onOpenSaved(fn: (id: string) => void): void;
      settingsExport(text: string): Promise<string | null>;
      settingsImport(): Promise<string | null>;
      notchPrefs(): Promise<NotchPrefs>;
      setNotchPrefs(patch: Partial<NotchPrefs>): Promise<NotchPrefs>;
    };
  }
}

const ICONS: Record<string, IconNode> = {
  Search, Settings, FolderPlus, FolderOpen, ExternalLink, X, RefreshCw, FileText, FileSpreadsheet,
  Presentation, FileImage, FileMusic, FileVideo, FileCode, File, Trash2, Languages, ShieldCheck, CircleHelp,
  CalendarDays, ChevronDown, ChevronRight, Copy, Check, FileArchive, NotebookText, CornerDownLeft, PanelsTopLeft,
  Keyboard, Brain, Power, Folder, Mic, Square, LoaderCircle, Download, Sparkle,
  FolderLock, Image, Monitor, Music, Video, FileDown, House, ScanText, Shapes, ArrowLeft, FolderX, Mail, Eye, TextSearch, FolderSearch, Pin, PinOff, ChevronUp,
  Pause, Play, BatteryLow, Gamepad2, FileX, FileQuestionMark, FileSearch, RotateCcw, Wrench, Unplug,
  Files, Clock, PanelLeft, ArrowUpDown, ScrollText, Sheet, CodeXml, Star, Tag: TagIcon, Trash, Plus, Bookmark, BookmarkCheck, Maximize2, ListPlus, Ellipsis, Archive, Pencil,
  Sun, Moon, Palette, SlidersHorizontal, Gauge, Tags, Info, ArrowUp, ArrowDown, Merge, Upload, ClipboardList, Eraser, Globe, ALargeSmall, Rows3, Rows2, History, Hand, Lock, Smile, Calculator, AppWindow, Link, Command, Layers, ListFilter, TextQuote, Sparkles,
  BookmarkPlus, AtSign, Timer, PanelTop,
};
export function icon(name: string, size = 18) {
  const el = createElement(ICONS[name] ?? File);
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("stroke-width", "1.75");
  el.setAttribute("aria-hidden", "true");
  return el;
}

export const GROUP_ICON: Record<Group, string> = {
  pdf: "FileText", document: "FileText", sheet: "FileSpreadsheet", slides: "Presentation", code: "FileCode",
  text: "NotebookText", image: "FileImage", audio: "FileMusic", video: "FileVideo", archive: "FileArchive", email: "Mail", other: "File",
};
export const HAS_THUMB = new Set<Group>(["image", "video"]);

// Macs use Command where other systems use Control, and write keys as symbols.

export const IS_MAC = window.tansu?.platform === "darwin";
export const modKey = (e: KeyboardEvent | MouseEvent) => (IS_MAC ? e.metaKey : e.ctrlKey);
export const MOD = IS_MAC ? "⌘" : "Ctrl";
export function keyParts(acc: string) {
  const mac: Record<string, string> = { Command: "⌘", CommandOrControl: "⌘", Super: "⌘", Meta: "⌘", Control: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧" };
  const other: Record<string, string> = {
    Control: "Ctrl", CommandOrControl: "Ctrl", Command: "Ctrl", Super: window.tansu?.platform === "win32" ? "Win" : "Super",
  };
  return acc.split("+").map((k) => (IS_MAC ? mac : other)[k] ?? k);
}
export const keyLabel = (acc: string) => keyParts(acc).join(IS_MAC ? " " : " + ");
export const macKeys = (s: string) => (IS_MAC ? s.replace(/\b(Ctrl|Strg)\b/g, "⌘").replace(/\bAlt\b/g, "⌥") : s);

export const ctx = { lang: "en", roots: [] as string[], offline: [] as string[] };
export function isOffline(path: string) {
  const p = path.toLowerCase();
  return ctx.offline.some((r) => {
    const root = r.toLowerCase();
    return p.startsWith(/[\\/]$/.test(root) ? root : root + (root.includes("\\") ? "\\" : "/"));
  });
}
export const nf = () => new Intl.NumberFormat(ctx.lang);
export function fmtSize(b: number) {
  // Unit names as each language writes them ("Ko" in French, "КБ" in Russian).
  const u = ["byte", "kilobyte", "megabyte", "gigabyte"];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return new Intl.NumberFormat(ctx.lang, { style: "unit", unit: u[i], unitDisplay: "short", maximumFractionDigits: i ? 1 : 0 }).format(b);
}
export const fmtDate = (s: number) => new Intl.DateTimeFormat(ctx.lang, { dateStyle: "medium" }).format(new Date(s * 1000));
export const fmtDateTime = (s: number) => new Intl.DateTimeFormat(ctx.lang, { dateStyle: "long", timeStyle: "short" }).format(new Date(s * 1000));
export function fmtWhen(s: number) {
  const days = Math.floor((Date.now() / 1000 - s) / 86400);
  if (days < 0 || days >= 7) return fmtDate(s);
  if (days === 0) return new Intl.DateTimeFormat(ctx.lang, { timeStyle: "short" }).format(new Date(s * 1000));
  return new Intl.RelativeTimeFormat(ctx.lang, { numeric: "auto" }).format(-days, "day");
}
export function dirOf(p: string) {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i > 0 ? p.slice(0, i) : p;
}
export function shortDir(p: string) {
  const dir = dirOf(p);
  const low = dir.toLowerCase();
  const root = ctx.roots.filter((r) => low.startsWith(r.toLowerCase())).sort((a, b) => b.length - a.length)[0];
  if (!root) return dir;
  const base = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  const rest = dir.slice(root.length).split(/[\\/]/).filter(Boolean);
  return [base, ...rest].join(" › ");
}
export const thumbUrl = (path: string, size: number) => `tansu-thumb://t/?s=${size}&p=${encodeURIComponent(path)}`;

export function marked(el: HTMLElement, text: string, ranges: [number, number][]) {
  const chars = Array.from(text);
  let pos = 0;
  for (const [a, b] of ranges) {
    if (a < pos) continue;
    el.append(chars.slice(pos, a).join(""));
    const m = document.createElement("mark");
    m.textContent = chars.slice(a, b).join("");
    el.append(m);
    pos = b;
  }
  el.append(chars.slice(pos).join(""));
  return el;
}

export function plainWords(query: string) {
  return query.split(/\s+/).filter((w) => w && !w.startsWith("-") && !/^[a-z]+[:：]/i.test(w)).map((w) => w.replace(/["“”「」]/g, ""));
}
export const fold = (c: string) => c.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
export const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
export function nameRanges(name: string, words: string[]): [number, number][] {
  const chars = Array.from(name);
  let folded = "";
  const map: number[] = [];
  chars.forEach((c, i) => { for (const f of fold(c)) { folded += f; map.push(i); } });
  const out: [number, number][] = [];
  for (const w of words) {
    const n = Array.from(w).map(fold).join("");
    if (n.length < 2 && !UNSPACED.test(n)) continue;
    let at = folded.indexOf(n);
    while (at >= 0 && n) {
      out.push([map[at], map[at + n.length - 1] + 1]);
      at = folded.indexOf(n, at + n.length);
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

