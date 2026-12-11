// Find in the preview (Ctrl+F): every match marked, the current one stronger,
// Enter / Shift+Enter to move. Uses CSS highlights, so the preview's own
// markup (Word pages, tables, marked words) is never changed.

type Labels = { placeholder: string; none: string; prev: string; next: string; close: string };

let bar: HTMLElement | null = null;

const BLOCK = "p, div, li, td, th, tr, h1, h2, h3, h4, h5, h6, pre, section, article, blockquote, dt, dd, table";

/**
 * All the text under `root`, lower-cased for matching, with the way back to
 * the page: for each character of the folded text, where its source
 * character starts and ends in the joined original text. Lower-casing may
 * change the length ("İ" becomes two characters), so offsets in the folded
 * text cannot be used on the page directly. Text split across nodes (a word
 * half inside a <mark>) is joined, so it is found too.
 */
function foldedText(root: HTMLElement) {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let folded = "";
  const from: number[] = [];
  const to: number[] = [];
  let pos = 0;
  let lastBlock: Element | null = null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const value = n.nodeValue ?? "";
    if (!value) continue;
    const block = n.parentElement?.closest(BLOCK) ?? null;
    if (nodes.length && block !== lastBlock) {
      folded += "\n";
      from.push(pos);
      to.push(pos);
    }
    lastBlock = block;
    nodes.push(n);
    starts.push(pos);
    for (const ch of value) {
      const f = ch.toLocaleLowerCase();
      for (let k = 0; k < f.length; k++) { from.push(pos); to.push(pos + ch.length); }
      folded += f;
      pos += ch.length;
    }
  }
  return { nodes, starts, folded, from, to };
}

function locate(nodes: Text[], starts: number[], off: number, isEnd: boolean): [Text, number] {
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (isEnd ? starts[mid] < off : starts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  const n = nodes[lo];
  return [n, Math.min(Math.max(0, off - starts[lo]), n.length)];
}

function findRanges(root: HTMLElement, query: string, max: number) {
  const needle = query.toLocaleLowerCase();
  const out: Range[] = [];
  if (!needle) return out;
  const { nodes, starts, folded, from, to } = foldedText(root);
  for (let i = folded.indexOf(needle); i >= 0 && out.length < max; i = folded.indexOf(needle, i + needle.length)) {
    const [sn, so] = locate(nodes, starts, from[i], false);
    const [en, eo] = locate(nodes, starts, to[i + needle.length - 1], true);
    try {
      const r = new Range();
      r.setStart(sn, so);
      r.setEnd(en, eo);
      if (!r.collapsed) out.push(r);
    } catch { /* the page changed underneath: skip this one */ }
  }
  return out;
}

export function closeFind() {
  bar?.remove();
  bar = null;
  CSS.highlights?.delete("find");
  CSS.highlights?.delete("find-now");
}

export function openFind(where: HTMLElement, body: HTMLElement, labels: Labels, iconFor: (name: string) => Node) {
  if (bar && body.isConnected && bar.isConnected) {
    bar.querySelector("input")!.select();
    return;
  }
  closeFind();
  bar = document.createElement("div");
  bar.className = "pv-find";
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = labels.placeholder;
  input.spellcheck = false;
  const count = document.createElement("span");
  count.className = "pv-find-n";
  const btn = (ic: string, label: string, fn: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "iconbtn small";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(iconFor(ic));
    b.onclick = fn;
    return b;
  };
  let ranges: Range[] = [];
  let at = 0;
  const show = () => {
    if (!CSS.highlights) return;
    CSS.highlights.set("find", new Highlight(...ranges));
    if (ranges[at]) {
      CSS.highlights.set("find-now", new Highlight(ranges[at]));
      const r = ranges[at].getBoundingClientRect();
      const box = body.getBoundingClientRect();
      if (r.top < box.top + 20 || r.bottom > box.bottom - 20) body.scrollTop += r.top - box.top - box.height / 3;
    } else CSS.highlights.delete("find-now");
    count.textContent = input.value && !ranges.length ? labels.none : ranges.length ? `${at + 1}/${ranges.length}` : "";
  };
  const search = () => {
    ranges = findRanges(body, input.value, 2000);
    at = 0;
    show();
  };
  const move = (d: number) => {
    if (!ranges.length) return;
    at = (at + d + ranges.length) % ranges.length;
    show();
  };
  input.oninput = search;
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { move(e.shiftKey ? -1 : 1); e.preventDefault(); }
    else if (e.key === "Escape") { closeFind(); e.preventDefault(); }
  };
  bar.append(iconFor("Search"), input, count, btn("ChevronUp", labels.prev, () => move(-1)), btn("ChevronDown", labels.next, () => move(1)), btn("X", labels.close, closeFind));
  if (body.parentElement === where) where.insertBefore(bar, body);
  else where.prepend(bar);
  input.focus();
}
