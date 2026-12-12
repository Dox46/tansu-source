// Writes build/THIRD-PARTY-NOTICES.txt: Tansu's licence, then the licence of
// every open-source component shipped with the app. Run by `pnpm build:ui`;
// electron-builder copies the file next to the app (extraResources).
//
// - Rust crates linked into the engine: from `cargo metadata` for this
//   platform, following normal dependencies from tansu-core (no dev or build
//   dependencies, no disabled optional features), with the licence files from
//   each crate's source in the Cargo registry.
// - JavaScript: the packages in "dependencies" and everything they depend on,
//   plus the few dev dependencies that are bundled into the interface (fonts,
//   icons).
// - Native libraries built into crates whose own licence files do not cover
//   them (SQLite, ONNX Runtime, Oniguruma).
// - Artwork: the Fluent Emoji pictures (scripts/emoji-art.mjs).
// Electron's and Chromium's licences are added by electron-builder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "build", "THIRD-PARTY-NOTICES.txt");

// Dev dependencies whose code or files end up in dist/.
const BUNDLED_DEV = ["@fontsource/lora", "@fontsource/poppins", "lucide", "emojibase-data"];

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense|copyright)([-._].*)?$/i;
const RULE = "=".repeat(78);
const printed = new Map(); // licence text -> first component printed with it
const rule = "-".repeat(78);

const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n").trim();

function licenceFiles(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && LICENSE_FILE.test(e.name)).map((e) => e.name);
  } catch { /* no folder */ }
  return names.sort().map((n) => ({ name: n, text: read(path.join(dir, n)) }));
}

function rustPackages() {
  const host = /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1];
  const meta = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", host], {
    cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
  }));
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const start = meta.packages.find((p) => p.name === "tansu-core").id;
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const node = nodes.get(queue.shift());
    for (const d of node?.deps ?? []) {
      if (!d.dep_kinds.some((k) => k.kind === null)) continue; // normal deps only
      if (!seen.has(d.pkg)) { seen.add(d.pkg); queue.push(d.pkg); }
    }
  }
  seen.delete(start);
  return [...seen].map((id) => byId.get(id)).filter((p) => p.source) // registry or git, not workspace
    .map((p) => {
      const dir = path.dirname(p.manifest_path);
      const files = licenceFiles(dir);
      if (!files.length && p.license_file) {
        const f = path.resolve(dir, p.license_file);
        if (fs.existsSync(f)) files.push({ name: path.basename(f), text: read(f) });
      }
      return { name: p.name, version: p.version, license: p.license || "see licence text", url: p.repository || p.homepage || "", files };
    });
}

function resolvePkg(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name, "package.json");
    if (fs.existsSync(candidate)) return path.dirname(fs.realpathSync(candidate));
    if (path.dirname(dir) === dir) return null;
  }
}

function jsPackages() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const found = new Map();
  const queue = [...Object.keys(pkg.dependencies ?? {}), ...BUNDLED_DEV].map((n) => [n, root]);
  while (queue.length) {
    const [name, from] = queue.shift();
    const dir = resolvePkg(name, from);
    if (!dir) {
      // Optional dependencies may be missing on this platform; a required one is a broken install.
      if (!pkg.dependencies?.[name] && !BUNDLED_DEV.includes(name)) continue;
      throw new Error(`notices: package ${name} not found; run pnpm install`);
    }
    if (found.has(dir)) continue;
    const p = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const repo = typeof p.repository === "string" ? p.repository : p.repository?.url ?? "";
    const license = typeof p.license === "string" ? p.license : p.license?.type ?? (p.licenses ?? []).map((l) => l.type).join(" OR ");
    found.set(dir, { name: p.name, version: p.version, license: license || "see licence text", url: repo.replace(/^git\+/, "") || p.homepage || "", files: licenceFiles(dir) });
    for (const dep of Object.keys(p.dependencies ?? {})) queue.push([dep, dir]);
  }
  return [...found.values()];
}

const NATIVE = [
  {
    name: "SQLite", version: "(bundled by libsqlite3-sys)", license: "Public domain", url: "https://sqlite.org/copyright.html",
    files: [{ name: "", text: "The SQLite source code is in the public domain. See https://sqlite.org/copyright.html" }],
  },
  {
    name: "ONNX Runtime", version: "(linked by the ort crate)", license: "MIT", url: "https://github.com/microsoft/onnxruntime",
    files: [{ name: "", text: `MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.` }],
  },
  {
    name: "Oniguruma", version: "(bundled by onig_sys)", license: "BSD-2-Clause", url: "https://github.com/kkos/oniguruma",
    files: [{ name: "", text: `Oniguruma LICENSE
-----------------

Copyright (c) 2002-2021  K.Kosako  <kkosako0@gmail.com>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE AUTHOR AND CONTRIBUTORS \`\`AS IS'' AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED.  IN NO EVENT SHALL THE AUTHOR OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
SUCH DAMAGE.` }],
  },
];

function artwork() {
  const licence = path.join(root, "public", "emoji-art", "LICENSE.txt");
  if (!fs.existsSync(licence)) return [];
  return [{
    name: "Fluent Emoji (3D)", version: "(pictures in emoji-art)", license: "MIT", url: "https://github.com/microsoft/fluentui-emoji",
    files: [{ name: "LICENSE", text: read(licence).replace(/^ {4}/gm, "") }],
  }];
}

/**
 * Tansu Island (Windows only): Atoll, the .NET runtime it is published with,
 * and its NuGet packages. Licence files come from the NuGet cache when there.
 */
function islandParts() {
  if (process.platform !== "win32") return [];
  const nuget = path.join(process.env.NUGET_PACKAGES || path.join(process.env.USERPROFILE || "", ".nuget", "packages"));
  const pkg = (id, version, license, url) => ({ name: id, version, license, url, files: licenceFiles(path.join(nuget, id.toLowerCase(), version)) });
  return [
    { name: "Atoll", version: "2.4.0 (as Tansu Island)", license: "MIT", url: "https://github.com/Fuwni/dynamic-island-windows",
      files: [{ name: "LICENSE", text: read(path.join(root, "island", "LICENSE")) }] },
    { name: ".NET runtime and Windows Desktop runtime", version: "10", license: "MIT", url: "https://github.com/dotnet/runtime", files: [] },
    pkg("Microsoft.Web.WebView2", "1.0.4314.35", "Microsoft WebView2 SDK licence (BSD-style)", "https://www.nuget.org/packages/Microsoft.Web.WebView2"),
    pkg("Microsoft.Diagnostics.Tracing.TraceEvent", "4.0.0", "MIT", "https://github.com/microsoft/perfview"),
    pkg("NAudio.Core", "3.3.0", "MIT", "https://github.com/naudio/NAudio"),
    pkg("NAudio.Wasapi", "3.3.0", "MIT", "https://github.com/naudio/NAudio"),
    pkg("NAudio.WinMM", "3.3.0", "MIT", "https://github.com/naudio/NAudio"),
    pkg("ScreenRecorderLib", "7.0.1", "MIT", "https://github.com/sskodje/ScreenRecorderLib"),
    pkg("ZXing.Net", "0.16.11", "Apache-2.0", "https://github.com/micjahn/ZXing.Net"),
  ];
}

/**
 * Some crates ship no licence file and only name a standard licence (MIT,
 * Apache-2.0...). Its text is printed once, at the end, taken from another
 * component that ships it in a file of its own (LICENSE-MIT, LICENSE-APACHE...).
 */
const STANDARD_FILE = [
  [/^licen[cs]e[-_.]?mit/i, "MIT"],
  [/^licen[cs]e[-_.]?apache/i, "Apache-2.0"],
  [/^licen[cs]e[-_.]?zlib/i, "Zlib"],
  [/^(licen[cs]e[-_.]?)?unlicen[cs]e/i, "Unlicense"],
];
function standardTexts(all) {
  const texts = new Map();
  for (const p of all) for (const f of p.files) {
    const hit = STANDARD_FILE.find(([re]) => re.test(f.name));
    if (hit && !texts.has(hit[1])) texts.set(hit[1], f.text);
  }
  // The ISC licence is short and rarely shipped as a file of its own.
  if (!texts.has("ISC")) texts.set("ISC", `ISC License

Copyright (c) the authors of the component

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`);
  return texts;
}

function section(title, list, standard, missing) {
  const lines = [RULE, title, RULE, ""];
  for (const p of list.sort((a, b) => a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)))) {
    lines.push(rule, `${p.name} ${p.version}`, `Licence: ${p.license}`);
    if (p.url) lines.push(`Source: ${p.url}`);
    lines.push("");
    if (p.files.length) {
      // Licence texts repeat a lot (Apache-2.0, MIT): each exact text is printed once.
      for (const f of p.files) {
        const key = f.text.replace(/\s+/g, " ");
        const first = printed.get(key);
        if (first) lines.push(`${f.name || "Licence"}: same text as ${first} above.`, "");
        else { printed.set(key, `${p.name} ${p.version}`); lines.push(f.text, ""); }
      }
    } else {
      const ids = p.license.split(/\s+(?:OR|AND|WITH)\s+|[()/]/).map((s) => s.trim()).filter(Boolean);
      const known = ids.filter((id) => standard.has(id));
      if (known.length) lines.push(`The text of the ${known.join(" and ")} licence is in "Standard licence texts" at the end of this file.`, "");
      else missing.push(`${p.name} ${p.version} (${p.license})`);
      known.forEach((id) => standard.get(id).used = true);
    }
  }
  return lines;
}

const rust = rustPackages();
const js = jsPackages();
const art = artwork();
const island = islandParts();
const standardRaw = standardTexts([...rust, ...js]);
const standard = new Map([...standardRaw].map(([id, text]) => [id, { text, used: false }]));
const missing = [];

const body = [
  "Tansu",
  "Third-party notices",
  "",
  "Tansu is free and open source, under the GNU General Public License v3.0",
  "or later (GPL-3.0); its licence comes first below. Tansu includes the",
  "open-source components listed after it. Each one remains under its own",
  "licence, reproduced here. Electron's and Chromium's licences are in",
  "LICENSE.electron.txt and LICENSES.chromium.html, installed next to this file.",
  "",
  RULE, "Tansu licence (GPL-3.0-or-later)", RULE, "",
  read(path.join(root, "LICENSE")), "",
  ...section("Engine (Rust crates)", rust, standard, missing),
  ...section("Native libraries", NATIVE, standard, missing),
  ...section("Interface (JavaScript packages and fonts)", js, standard, missing),
  ...(art.length ? section("Artwork", art, standard, missing) : []),
  ...(island.length ? section("Tansu Island (Windows): Atoll and its components", island, standard, missing) : []),
];
const used = [...standard].filter(([, s]) => s.used);
if (used.length) {
  body.push(RULE, "Standard licence texts", RULE, "");
  for (const [id, s] of used) body.push(rule, id, "", s.text, "");
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, body.join("\n").replace(/\n{3,}/g, "\n\n") + "\n");
console.log(`notices: ${rust.length} crates, ${js.length} JavaScript packages -> ${path.relative(root, out)}`);
if (missing.length) console.warn(`notices: no licence text found for:\n  ${missing.join("\n  ")}`);
