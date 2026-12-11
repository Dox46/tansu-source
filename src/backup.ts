// Settings backup: one JSON file with the preferences of every window, the
// quick bar's settings, favourites, aliases, hotkeys and saved searches.
// Clipboard history and notes go in only when asked, encrypted with a
// passphrase (PBKDF2 + AES-GCM, WebCrypto); Tansu never keeps the passphrase.

// This app's storage, minus what is about this computer's screen or history.
const PREF_KEYS = [
  "accent", "defaultSort", "density", "hiddenKinds", "keepHistory", "lang", "lx-best", "lx-compact", "lx-sections", "lx-tone",
  "perGroup", "pvMode", "rowLib", "sidebar", "snippets", "sort", "textSize", "theme", "voiceLang",
  "lx-aliases", "lx-favs", "savedSearches", "pins",
];
const LX_KEYS = ["clipboard", "web", "clipIgnore", "clipRetention", "clipKeep"] as const;

export type Private = { clipboard: { text: string; at: number; pinned: boolean }[]; notes: { path: string; note: string }[] };
type Sealed = { kdf: "PBKDF2-SHA256"; iter: number; salt: string; iv: string; data: string };
export type Backup = {
  app: "tansu"; kind: "settings"; version: 1; exported_at: number;
  storage: Record<string, string>;
  quickbar: Partial<LauncherPrefs>;
  itemKeys: Record<string, { acc: string; label: string }>;
  shortcut: string;
  pause: { battery?: boolean; fullscreen?: boolean };
  private?: Sealed;
};

const ITER = 310000;
const b64 = (a: Uint8Array) => { let s = ""; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFor(pass: string, salt: Uint8Array, iter: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: iter }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(data: Private, pass: string): Promise<Sealed> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(pass, salt, ITER), new TextEncoder().encode(JSON.stringify(data)));
  return { kdf: "PBKDF2-SHA256", iter: ITER, salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(ct)) };
}
export async function unseal(s: Sealed, pass: string): Promise<Private | null> {
  try {
    const key = await keyFor(pass, unb64(s.salt), Number(s.iter) || ITER);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) as BufferSource }, key, unb64(s.data) as BufferSource);
    return JSON.parse(new TextDecoder().decode(plain)) as Private;
  } catch { return null; }
}

export async function buildBackup(pass: string | null): Promise<string> {
  const storage: Record<string, string> = {};
  for (const k of PREF_KEYS) { const v = localStorage.getItem(k); if (v !== null) storage[k] = v; }
  const lx = await window.tansuLauncher.prefs().catch(() => null);
  const quickbar: Partial<LauncherPrefs> = {};
  if (lx) for (const k of LX_KEYS) (quickbar as Record<string, unknown>)[k] = lx[k];
  const [keys, shortcut, pause] = await Promise.all([
    window.tansu.itemKeys().catch(() => null), window.tansu.shortcut().catch(() => ""), window.tansu.pausePrefs().catch(() => null),
  ]);
  const out: Backup = {
    app: "tansu", kind: "settings", version: 1, exported_at: Math.floor(Date.now() / 1000), storage, quickbar,
    itemKeys: keys?.keys ?? {}, shortcut, pause: pause ? { battery: pause.battery, fullscreen: pause.fullscreen } : {},
  };
  if (pass) {
    const clips = await window.tansuLauncher.clipList().catch(() => [] as ClipEntry[]);
    const lib = await window.tansu.call<{ files: { path: string; note: string }[] }>("lib_export").catch(() => ({ files: [] }));
    out.private = await seal({
      clipboard: clips.filter((c) => c.kind === "text" && c.text).map((c) => ({ text: c.text!, at: c.at, pinned: c.pinned })),
      notes: lib.files.filter((f) => f.note).map((f) => ({ path: f.path, note: f.note })),
    }, pass);
  }
  return JSON.stringify(out, null, 2);
}

export function parseBackup(text: string): Backup | null {
  try {
    const v = JSON.parse(text) as Backup;
    return v?.app === "tansu" && v.kind === "settings" && v.storage && typeof v.storage === "object" ? v : null;
  } catch { return null; }
}

export async function applyBackup(b: Backup, priv: Private | null) {
  for (const k of PREF_KEYS) {
    const v = b.storage[k];
    if (typeof v === "string") localStorage.setItem(k, v); else localStorage.removeItem(k);
  }
  const lx: Partial<LauncherPrefs> = {};
  for (const k of LX_KEYS) if (b.quickbar?.[k] !== undefined) (lx as Record<string, unknown>)[k] = b.quickbar[k];
  await window.tansuLauncher.setPrefs(lx).catch(() => {});
  await window.tansu.setItemKeys(b.itemKeys ?? {}).catch(() => {});
  if (b.shortcut) await window.tansu.setShortcut(b.shortcut).catch(() => {});
  if (b.pause) await window.tansu.setPausePrefs(b.pause).catch(() => {});
  const theme = b.storage.theme === "light" || b.storage.theme === "dark" ? b.storage.theme : "system";
  await window.tansu.setTheme(theme).catch(() => {});
  if (priv) {
    if (priv.clipboard?.length) await window.tansuLauncher.clipImport(priv.clipboard).catch(() => {});
    const files = (priv.notes ?? []).map((n) => ({ path: n.path, rating: 0, note: n.note, opened_at: 0 }));
    if (files.length) await window.tansu.call("lib_import", { data: { app: "tansu", kind: "library", version: 1, tags: [], colors: [], files } }).catch(() => {});
  }
}
