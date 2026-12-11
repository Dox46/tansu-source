// Smoke tests run by CI on the built packages.
//   node scripts/smoke.mjs engine <tansu engine binary>
//       indexes test/fixtures/docs with the engine's command line and
//       searches a word found in one file only.
//   node scripts/smoke.mjs app <app executable> [args...]
//       starts the packaged app with TANSU_SMOKE (see electron/smoke.cjs),
//       on a throwaway index, and checks its report.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docs = path.join(root, "test", "fixtures", "docs");
const WORD = "zephyrquartz";
const [mode, exe, ...rest] = process.argv.slice(2);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tansu-smoke-"));
// The fixtures are copied: the index then holds a path no other test shares.
const folder = path.join(tmp, "docs");
fs.cpSync(docs, folder, { recursive: true });

function fail(msg) {
  console.error(`smoke: FAILED: ${msg}`);
  process.exit(1);
}
if (!exe || !fs.existsSync(exe)) fail(`no such program: ${exe}`);

if (mode === "engine") {
  const db = path.join(tmp, "index.db");
  const run = (...args) => {
    const r = spawnSync(exe, ["--db", db, ...args], { encoding: "utf8", timeout: 180000 });
    console.log(`$ tansu ${args.join(" ")}\n${r.stdout}${r.stderr}`);
    if (r.status !== 0) fail(`tansu ${args[0]} exited with ${r.status ?? r.signal ?? r.error}`);
    return r.stdout;
  };
  run("add", folder);
  run("index");
  const out = run("search", WORD);
  if (!/notes\.txt/.test(out)) fail(`"${WORD}" did not find notes.txt`);
  if (/other\.md/.test(out)) fail("search returned a file without the word");
  console.log("smoke: engine PASSED");
} else if (mode === "app") {
  const result = path.join(tmp, "result.json");
  const env = {
    ...process.env,
    TANSU_SMOKE: result,
    TANSU_SMOKE_FOLDER: folder,
    TANSU_SMOKE_WORD: WORD,
    TANSU_DATA: path.join(tmp, "data"),
    ELECTRON_ENABLE_LOGGING: "1",
  };
  const child = spawn(exe, rest, { env, stdio: "inherit" });
  const killer = setTimeout(() => { console.error("smoke: app still running after 6 minutes, killing it"); child.kill("SIGKILL"); }, 6 * 60 * 1000);
  child.on("error", (e) => fail(`could not start ${exe}: ${e.message}`));
  child.on("exit", (code, signal) => {
    clearTimeout(killer);
    let report = null;
    try { report = JSON.parse(fs.readFileSync(result, "utf8")); } catch { /* below */ }
    if (!report) fail(`no report written (exit ${code ?? signal})`);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) fail([report.fatal, ...Object.entries(report.checks).filter(([, c]) => !c.ok).map(([k, c]) => `${k}: ${c.error}`), ...report.errors].filter(Boolean).join("\n  "));
    if (code !== 0) fail(`app exited with ${code ?? signal}`);
    console.log("smoke: app PASSED");
  });
} else {
  fail("usage: smoke.mjs engine|app <program> [args]");
}
