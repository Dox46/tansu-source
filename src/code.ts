// Source files shown in colour, like in a code editor, with the search
// matches still marked. The highlighter (hl.ts) is loaded on demand.
//
// Files are untrusted: the highlighter's HTML is parsed in an inert
// <template>, then rebuilt node by node (only <span class>, text as text
// nodes), and used only if its text is exactly the file's text. Nothing of
// the file is ever inserted as HTML.

export const HIGHLIGHT_MAX = 200_000;

const BY_EXT: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  py: "python", pyw: "python", rs: "rust", go: "go", java: "java", kt: "kotlin", kts: "kotlin", gradle: "kotlin",
  swift: "swift", c: "c", h: "cpp", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", cs: "csharp",
  php: "php", rb: "ruby", scala: "scala", lua: "lua", pl: "perl", r: "r", dart: "dart",
  sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", psm1: "powershell", bat: "dos", cmd: "dos",
  css: "css", scss: "scss", less: "less", sql: "sql",
  json: "json", jsonl: "json", xml: "xml", svg: "xml", vue: "xml", svelte: "xml",
  yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", cfg: "ini", conf: "ini", properties: "properties", env: "bash",
  dockerfile: "dockerfile", makefile: "makefile", mk: "makefile",
  md: "markdown", markdown: "markdown",
};
const BY_NAME: Record<string, string> = {
  dockerfile: "dockerfile", containerfile: "dockerfile", makefile: "makefile", gnumakefile: "makefile",
  ".env": "bash", ".bashrc": "bash", ".zshrc": "bash", ".profile": "bash", ".gitconfig": "ini", ".editorconfig": "ini",
};

export function codeLang(ext: string, name: string): string | null {
  const n = name.toLowerCase();
  return BY_NAME[n] ?? BY_EXT[ext.toLowerCase().replace(/^\./, "")] ?? (/^dockerfile\./.test(n) ? "dockerfile" : null);
}

type HL = typeof import("./hl");
let hl: HL | null = null;
let loading: Promise<HL | null> | null = null;

export function loadHighlighter() {
  loading ??= import("./hl").then((m) => (hl = m), () => { loading = null; return null; });
  return loading;
}
export const highlighterReady = () => hl !== null;

type Seg = { text: string; cls: string };

function tokens(text: string, lang: string): Seg[] | null {
  if (!hl) return null;
  let html: string | null;
  try { html = hl.highlightHtml(text, lang); } catch { return null; }
  if (html === null) return null;
  const tpl = document.createElement("template");
  tpl.innerHTML = html; // inert: nothing in a template runs or loads
  const out: Seg[] = [];
  let ok = true;
  const walk = (node: Node, cls: string) => {
    for (const ch of Array.from(node.childNodes)) {
      if (ch.nodeType === Node.TEXT_NODE) out.push({ text: ch.nodeValue ?? "", cls });
      else if (ch.nodeType === Node.ELEMENT_NODE && (ch as Element).tagName === "SPAN") {
        const own = Array.from((ch as Element).classList).filter((c) => /^[a-z][\w-]*$/i.test(c)).join(" ");
        // Nested scopes ("hljs-meta hljs-string"): the inner one is kept last,
        // and painted on the innermost span so it wins.
        walk(ch, own ? (cls ? `${cls}|${own}` : own) : cls);
      } else ok = false;
    }
  };
  walk(tpl.content, "");
  if (!ok || out.map((s) => s.text).join("") !== text) return null;
  return out;
}

function piece(text: string, cls: string): Node {
  if (!cls) return document.createTextNode(text);
  let node: Node = document.createTextNode(text);
  for (const c of cls.split("|").reverse()) {
    const s = document.createElement("span");
    s.className = c;
    s.append(node);
    node = s;
  }
  return node;
}

export function highlightInto(el: HTMLElement, text: string, ranges: [number, number][], lang: string) {
  // Windows line endings: the HTML parser turns CR LF into LF, so the tokens
  // would no longer match the text. Drop the CRs (invisible anyway) and move
  // the match ranges, given in code points, to the shorter text.
  if (text.includes("\r")) {
    const cps = Array.from(text);
    const at: number[] = [];
    let dropped = 0;
    for (const ch of cps) {
      at.push(at.length - dropped);
      if (ch === "\r") dropped++;
    }
    at.push(cps.length - dropped);
    const end = at.length - 1;
    ranges = ranges.map(([a, b]) => [at[Math.min(a, end)], at[Math.min(b, end)]] as [number, number]);
    text = text.replace(/\r/g, "");
  }
  const segs = tokens(text, lang);
  if (!segs) return false;
  const u16: number[] = [];
  let at = 0;
  for (const ch of text) { u16.push(at); at += ch.length; }
  u16.push(at);
  const marks: [number, number][] = [];
  let last = 0;
  for (const [a, b] of ranges) {
    if (a < last || b <= a || a >= u16.length) continue;
    marks.push([u16[a], u16[Math.min(b, u16.length - 1)]]);
    last = b;
  }
  const frag = document.createDocumentFragment();
  let pos = 0;
  let m = 0;
  let mark: HTMLElement | null = null;
  for (const s of segs) {
    let i = 0;
    while (i < s.text.length) {
      const abs = pos + i;
      while (m < marks.length && marks[m][1] <= abs) { m++; mark = null; }
      const inMark = m < marks.length && marks[m][0] <= abs;
      const stop = Math.min(pos + s.text.length, m < marks.length ? (inMark ? marks[m][1] : marks[m][0]) : Infinity);
      const node = piece(s.text.slice(i, stop - pos), s.cls);
      if (inMark) {
        if (!mark) { mark = document.createElement("mark"); frag.append(mark); }
        mark.append(node);
      } else {
        mark = null;
        frag.append(node);
      }
      i = stop - pos;
    }
    pos += s.text.length;
  }
  el.replaceChildren(frag);
  return true;
}
