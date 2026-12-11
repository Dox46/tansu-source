// How Tansu looks, the same in every window (main window, quick bar,
// preview): light or dark, the shade of green, the text size. Chosen in
// Settings and kept in the app's storage; a change made in one window
// reaches the others at once through the storage event. The main process
// also sets the system theme for the windows (title bar, scroll bars, menus).

export type Theme = "system" | "light" | "dark";
export const ACCENTS = ["jade", "emerald", "forest", "sage"] as const;
export type Accent = (typeof ACCENTS)[number];
export const SIZES = ["small", "normal", "large"] as const;
export type TextSize = (typeof SIZES)[number];

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };

export const theme = (): Theme => { const v = read("theme"); return v === "light" || v === "dark" ? v : "system"; };
export const accent = (): Accent => { const v = read("accent"); return (ACCENTS as readonly string[]).includes(v ?? "") ? v as Accent : "jade"; };
export const textSize = (): TextSize => { const v = read("textSize"); return (SIZES as readonly string[]).includes(v ?? "") ? v as TextSize : "normal"; };

export const isDark = () => theme() === "dark" || (theme() === "system" && matchMedia("(prefers-color-scheme: dark)").matches);

export function applyAppearance() {
  const html = document.documentElement;
  html.dataset.theme = theme();
  html.dataset.accent = accent();
  html.dataset.size = textSize();
}

const KEYS = new Set(["theme", "accent", "textSize"]);
const listeners: (() => void)[] = [];
export const onAppearance = (fn: () => void) => listeners.push(fn);
window.addEventListener("storage", (e) => {
  if (e.key !== null && !KEYS.has(e.key)) return;
  applyAppearance();
  for (const fn of listeners) fn();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { for (const fn of listeners) fn(); });

applyAppearance();
