// Writes src/emoji/*.json, the launcher's emoji search data, from the CLDR
// annotations packaged by emojibase-data (MIT). Run after updating that
// package: `node scripts/emoji-data.mjs`.
//
// base.json   every emoji in order: [emoji, group, version, skin tones or 0]
// <lang>.json names and keywords in one language, in the same order, and the
//             names of the groups and skin tones.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "src", "emoji");
fs.mkdirSync(out, { recursive: true });

// Tansu's languages and the CLDR data used for each. Arabic has none in
// emojibase: English is searched for it, as for every language.
const LOCALES = { en: "en", fr: "fr", es: "es", pt: "pt", de: "de", ru: "ru", hi: "hi", zh: "zh", ja: "ja", ko: "ko", id: "ms" };

const data = require("emojibase-data/en/data.json");
// Components (skin tones, hair) are not emoji on their own.
const list = data.filter((e) => e.group !== undefined && e.group !== 2).sort((a, b) => a.order - b.order);
const base = list.map((e) => {
  const tones = (e.skins ?? []).filter((s) => typeof s.tone === "number").sort((a, b) => a.tone - b.tone).map((s) => s.emoji);
  return [e.emoji, e.group, e.version, tones.length === 5 ? tones : 0];
});
fs.writeFileSync(path.join(out, "base.json"), JSON.stringify(base));

for (const [lang, src] of Object.entries(LOCALES)) {
  const loc = require(`emojibase-data/${src}/compact.json`);
  const messages = require(`emojibase-data/${src}/messages.json`);
  const byHex = new Map(loc.map((e) => [e.hexcode, e]));
  const names = list.map((e) => {
    const l = byHex.get(e.hexcode);
    if (!l) return "";
    const words = [...new Set((l.tags ?? []).filter((t) => t && t !== l.label))];
    return [l.label ?? "", words.join(" ")].join("\t");
  });
  const groups = [];
  for (const g of messages.groups) groups[g.order] = g.message;
  const toneKey = ["light", "medium-light", "medium", "medium-dark", "dark"];
  const tones = toneKey.map((k) => messages.skinTones.find((t) => t.key === k)?.message ?? k);
  fs.writeFileSync(path.join(out, `${lang}.json`), JSON.stringify({ groups, tones, names }));
}
console.log(`${base.length} emoji, ${Object.keys(LOCALES).length} languages`);
