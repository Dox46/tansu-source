// Saved searches and the aliases of quick bar items, kept in this app's
// storage, which every Tansu window shares. Hotkeys live in the main process
// (it registers them); see "item-keys" in electron/main.cjs.

import { IS_MAC } from "./shared";

export type SavedSearch = {
  id: string; name: string; q: string; date: string; sort: string;
  type?: string; folder?: string; tag?: string; rating?: number;
};
export type Named = { alias: string; label: string };
export type ItemKeys = {
  keys: Record<string, { acc: string; label: string }>; failed: string[]; launcher: string; voice: string;
};

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => {
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* not kept */ }
};
function json<T>(k: string, fallback: T): T {
  try { const v = JSON.parse(read(k) ?? "null"); return v && typeof v === "object" ? v as T : fallback; } catch { return fallback; }
}

export const savedSearches = (): SavedSearch[] => {
  const v = json<SavedSearch[]>("savedSearches", []);
  return Array.isArray(v) ? v.filter((s) => s && typeof s.id === "string" && typeof s.name === "string") : [];
};
export const setSavedSearches = (list: SavedSearch[]) => write("savedSearches", list.length ? JSON.stringify(list) : null);

export const aliases = (): Record<string, Named> => json<Record<string, Named>>("lx-aliases", {});
const foldAlias = (s: string) => s.trim().toLowerCase();
export const aliasOwner = (typed: string) => {
  const f = foldAlias(typed);
  return f ? Object.entries(aliases()).find(([, v]) => foldAlias(v.alias) === f)?.[0] : undefined;
};
export function setAlias(key: string, alias: string, label: string): { ok: true } | { ok: false; with: string } {
  const all = aliases();
  const a = alias.trim().replace(/\s+/g, " ").slice(0, 40);
  if (a) {
    const owner = aliasOwner(a);
    if (owner && owner !== key) return { ok: false, with: all[owner].label };
    all[key] = { alias: a, label };
  } else delete all[key];
  write("lx-aliases", Object.keys(all).length ? JSON.stringify(all) : null);
  return { ok: true };
}

export function accelerator(e: KeyboardEvent) {
  const mods = [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && (IS_MAC ? "Command" : "Super")].filter(Boolean) as string[];
  let key = "";
  if (e.code === "Space") key = "Space";
  else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(e.code)) key = e.code;
  if (!key || !mods.some((m) => m !== "Shift")) return "";
  return [...mods, key].join("+");
}
