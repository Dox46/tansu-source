// How well a name matches what is typed, for apps and commands: 0 for not
// at all, up to 100 for the very name.

// Letters that are not a base letter plus an accent, so NFKD leaves them:
// "cœur" is found by "coeur", "straße" by "strasse".
const LIGATURES: Record<string, string> = { "œ": "oe", "æ": "ae", "ß": "ss", "ø": "o", "ł": "l", "đ": "d", "ð": "d", "þ": "th", "ı": "i", "ĳ": "ij" };
export const foldText = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[œæßøłđðþıĳ]/g, (c) => LIGATURES[c]);
const words = (s: string) => s.split(/[\s\-_.()[\]/:,&+]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean);

export function matchScore(name: string, query: string): number {
  const q = foldText(query).trim();
  if (!q) return 0;
  const n = foldText(name).trim();
  if (n === q) return 100;
  if (n.startsWith(q)) return 95 - Math.min(10, (n.length - q.length) / 4);
  const nw = words(name).map(foldText);
  if (nw.some((w) => w.startsWith(q))) return 85;
  const qw = q.split(/\s+/).filter(Boolean);
  if (qw.length > 1 && qw.every((w) => nw.some((x) => x.startsWith(w)))) return 78;
  if (q.length >= 2 && nw.map((w) => w[0]).join("").startsWith(q)) return 76;
  if (q.length >= 3 && n.includes(q)) return 62;
  if (q.length >= 3) {
    let i = 0, gaps = 0, last = -1;
    for (let k = 0; k < n.length && i < q.length; k++) {
      if (n[k] === q[i]) { if (last >= 0) gaps += k - last - 1; last = k; i++; }
    }
    if (i === q.length && gaps <= q.length * 2) return Math.max(20, 48 - gaps * 3);
  }
  return 0;
}
