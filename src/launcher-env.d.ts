// Types for the launcher's own bridge (electron/preload.cjs, "tansuLauncher")
// and for the emoji data files it imports.

declare module "*.json" {
  const value: unknown;
  export default value;
}

type LauncherApp = { id: string; name: string; kind: string; path: string; keywords: string };
type LauncherPrefs = {
  clipboard: boolean; web: string[]; engines: string[]; languages?: string[];
  clipIgnore: string[]; clipRetention: "1d" | "7d" | "30d" | "n"; clipKeep: number; pausedUntil?: number;
};
type ClipEntry = {
  id: string; at: number; pinned: boolean; kind: "text" | "image" | "files";
  text?: string; files?: string[]; width?: number; height?: number; bytes?: number;
};
type PasteResult = "pasted" | "copied" | "permission";

interface Window {
  tansuLauncher: {
    prefs(): Promise<LauncherPrefs>;
    setPrefs(patch: Partial<LauncherPrefs>): Promise<LauncherPrefs>;
    apps(): Promise<LauncherApp[]>;
    appIcons(ids: string[]): Promise<Record<string, string>>;
    openApp(id: string): Promise<void>;
    revealApp(id: string): Promise<void>;
    onAppsChanged(fn: () => void): void;
    browsers(): Promise<{ id: string; name: string }[]>;
    openUrl(url: string, browserId?: string): Promise<void>;
    copy(text: string): Promise<void>;
    paste(what: { text: string } | { clip: string }): Promise<PasteResult>;
    warmPaste(): Promise<void>;
    clipList(): Promise<ClipEntry[]>;
    clipThumb(id: string, size: number): Promise<string>;
    clipCopy(id: string): Promise<void>;
    clipPin(id: string, on: boolean): Promise<void>;
    clipDelete(id: string): Promise<void>;
    clipClear(): Promise<void>;
    onClipChanged(fn: () => void): void;
    clipPause(minutes: number): Promise<number>;
    clipImport(list: { text: string; at: number; pinned: boolean }[]): Promise<void>;
    onRunItem(fn: (key: string) => void): void;
    showLauncher(): Promise<void>;
  };
}
