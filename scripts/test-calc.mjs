// Checks the launcher's calculator (src/calc.ts): arithmetic, units, time
// zones and dates; and its emoji search (src/launcher-emoji.ts). Run with `node scripts/test-calc.mjs` (Node 22.18 or later,
// which reads TypeScript).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// src/ imports its neighbours without ".ts", as Vite allows.
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("./") && !/\.\w+$/.test(spec)) {
      try { return next(spec + ".ts", ctx); } catch { /* as written */ }
    }
    return next(spec, ctx);
  },
});

const { calculate, evalMath, parseClock } = await import("../src/calc.ts");

// Wednesday 9 December 2026, 12:00 UTC (17:30 in India).
const now = new Date(Date.UTC(2026, 11, 9, 12, 0));
const calc = (q, o = {}) => calculate(q, { lang: "en", now, zone: "Asia/Kolkata", ...o });

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
}
const answer = (q, o) => calc(q, o)?.copy;

check("precedence", () => assert.equal(answer("2+3*4"), "14"));
check("parentheses", () => assert.equal(answer("(2+3)*4"), "20"));
check("powers, right to left", () => assert.equal(answer("2^3^2"), "512"));
check("minus before a power", () => assert.equal(answer("-2^2"), "-4"));
check("decimals", () => assert.equal(answer("0.1+0.2"), "0.3"));
check("decimal comma", () => assert.equal(answer("1,5*2"), "3"));
check("thousands", () => assert.equal(answer("1,250 + 750"), "2000"));
check("division signs", () => assert.equal(answer("10 ÷ 4 × 2"), "5"));
check("x as times", () => assert.equal(answer("3 x 4"), "12"));
check("percent of", () => assert.equal(answer("20% of 150"), "30"));
check("add a percent", () => assert.equal(answer("200 + 10%"), "220"));
check("take off a percent", () => assert.equal(answer("80 - 25%"), "60"));
check("percent alone", () => assert.equal(answer("50%"), "0.5"));
check("functions", () => assert.equal(answer("sqrt(16) + abs(-2)"), "6"));
check("constants", () => assert.equal(answer("2pi"), String(Number((2 * Math.PI).toPrecision(12)))));
check("implicit times", () => assert.equal(answer("2(3+4)"), "14"));
check("factorial", () => assert.equal(answer("5!"), "120"));
check("modulo", () => assert.equal(answer("17 mod 5"), "2"));
check("trailing =", () => assert.equal(answer("6*7="), "42"));
check("a plain number is no sum", () => assert.equal(calc("2024"), null));
check("words are no sum", () => assert.equal(calc("iphone 12"), null));
check("a date is no sum", () => assert.equal(calc("2024-12-25"), null));
check("a phone number is no sum", () => assert.equal(calc("+33 6 12 34 56 78"), null));
check("division by zero", () => assert.equal(calc("1/0"), null));
check("evalMath", () => assert.equal(evalMath("1+1").v, 2));
check("shown with separators", () => assert.equal(calc("1000*1000").right.value, "1,000,000"));
check("shown in French", () => assert.equal(calc("1000*1.5", { lang: "fr" }).right.value, "1 500"));

const near = (q, want, o) => {
  const got = Number(answer(q, o));
  assert.ok(Math.abs(got - want) < Math.abs(want) * 1e-6 + 1e-9, `${q}: got ${got}, want ${want}`);
};
check("km in miles", () => near("5 km in miles", 3.10685596));
check("km in miles, shown", () => assert.match(calc("5 km in miles").right.value, /3\.1069 mi/));
check("unit names", () => assert.equal(calc("5 km in miles").right.note, "miles"));
check("fahrenheit to celsius", () => near("72 f to c", 22.2222222));
check("celsius alone", () => near("100 °C", 212));
check("kelvin", () => near("300 k to c", 26.85));
check("mass", () => near("10 kg to lb", 22.0462262));
check("glued", () => near("5km to mi", 3.10685596));
check("inches in centimetres", () => near("5 in in cm", 12.7));
check("feet and inches", () => near("5 ft 11 in to cm", 180.34));
check("volume", () => near("2 gallons to liters", 7.570823568));
check("area", () => near("1 acre to m2", 4046.8564224));
check("speed", () => near("100 km/h to mph", 62.1371192));
check("data", () => near("1 GiB to MB", 1073.741824));
check("data, French", () => near("500 Mo en Go", 0.5, { lang: "fr" }));
check("durations", () => near("90 min to hours", 1.5));
check("hours and minutes", () => near("2h30 to min", 150));
check("multilingual", () => near("10 kilomètres en miles", 6.21371192, { lang: "fr" }));
check("units must match", () => assert.equal(calc("5 km to kg"), null));
check("default target", () => near("5 km", 3.10685596));
check("not a unit", () => assert.equal(calc("5 apples"), null));

check("12pm", () => {
  const r = calc("12pm");
  assert.equal(r.kind, "time");
  assert.equal(r.right.value, "12:00 PM");
  assert.match(r.right.note, /December 9/);
  assert.match(r.right.note, /GMT\+5:30/);
});
check("clock forms", () => {
  assert.deepEqual(parseClock("3pm"), { h: 15, mi: 0 });
  assert.deepEqual(parseClock("12am"), { h: 0, mi: 0 });
  assert.deepEqual(parseClock("15h"), { h: 15, mi: 0 });
  assert.deepEqual(parseClock("15h30"), { h: 15, mi: 30 });
  assert.deepEqual(parseClock("7:45"), { h: 7, mi: 45 });
  assert.deepEqual(parseClock("noon"), { h: 12, mi: 0 });
  assert.equal(parseClock("25:00"), null);
  assert.equal(parseClock("13pm"), null);
});
check("3pm in Tokyo", () => {
  // 15:00 in India is 18:30 in Tokyo.
  const r = calc("3pm in Tokyo");
  assert.equal(r.right.value, "6:30 PM");
  assert.match(r.right.note, /^Tokyo/);
});
check("now in New York", () => {
  const r = calc("now in New York");
  assert.equal(r.right.value, "7:00 AM");
  assert.match(r.right.note, /GMT-5/);
});
check("time in a translated city", () => assert.equal(calc("heure à Londres", { lang: "fr" }).right.value, "12:00"));
check("Paris to Delhi", () => {
  const r = calc("15h Paris to Delhi");
  assert.equal(r.left.value, "3:00 PM");
  assert.equal(r.right.value, "7:30 PM");
});
check("a time there, here", () => assert.equal(calc("9am PST").right.value, "10:30 PM"));
check("daylight saving", () => {
  // In July New York is on UTC-4.
  const r = calc("now in New York", { now: new Date(Date.UTC(2026, 6, 1, 12)) });
  assert.equal(r.right.value, "8:00 AM");
});
check("UTC offsets", () => assert.equal(calc("noon utc+2 to utc").right.value, "10:00 AM"));
check("Tokyo time", () => assert.equal(calc("Tokyo time").right.value, "9:00 PM"));
check("a city alone is no question", () => assert.equal(calc("Tokyo"), null));

check("in 3 weeks", () => {
  const r = calc("in 3 weeks");
  assert.equal(r.kind, "date");
  assert.equal(r.right.value, "Wednesday, December 30, 2026");
  assert.equal(r.left.value, "in 3 weeks");
});
check("days ago", () => assert.equal(calc("10 days ago").right.value, "Sunday, November 29, 2026"));
check("in French", () => assert.equal(calc("dans 2 mois", { lang: "fr" }).right.value, "mardi 9 février 2027"));
check("days until 25 dec", () => {
  const r = calc("days until 25 dec");
  assert.equal(r.copy, "16");
  assert.equal(r.right.value, "16 days");
  assert.match(r.left.value, /Friday, December 25, 2026/);
});
check("days until a date already past this year", () => assert.equal(calc("days until 1 jan").copy, "23"));
check("days since", () => assert.equal(calc("days since 2026-01-01").copy, "342"));
check("weeks until christmas", () => assert.equal(calc("weeks until christmas").copy, String(Number((16 / 7).toPrecision(12)))));
check("French month names", () => assert.equal(calc("jours avant 14 juillet", { lang: "fr" }).copy, "217"));

{
  const fs = await import("node:fs");
  const { foldText } = await import("../src/launcher-match.ts");
  const { buildEmoji, matchEmoji, searchLangs } = await import("../src/launcher-emoji.ts");
  const read = (n) => JSON.parse(fs.readFileSync(new URL(`../src/emoji/${n}.json`, import.meta.url), "utf8"));
  const base = read("base");
  const en = read("en");
  const build = (langs) => buildEmoji(base, langs.map(read), en, 99);
  const top = (d, q) => matchEmoji(d, q, 12).found.map((e) => e.e);

  check("folding: accents and ligatures", () => {
    assert.equal(foldText("Cœur"), "coeur");
    assert.equal(foldText("CAFÉ"), "cafe");
    assert.equal(foldText("Straße"), "strasse");
  });
  check("languages searched: interface, English, system", () => {
    assert.deepEqual(searchLangs("en", ["fr-FR", "en-US", "de"]), ["en", "fr", "de"]);
    assert.deepEqual(searchLangs("ar", ["ms-MY"]), ["en", "id"]);
  });
  const enFr = build(searchLangs("en", ["fr-FR"]));
  check("English interface, French system: coeur", () => assert.ok(top(enFr, "coeur").includes("❤️"), top(enFr, "coeur").join(" ")));
  check("with the accent: cœur", () => assert.ok(top(enFr, "cœur").includes("❤️")));
  check("English still works: heart", () => assert.ok(top(enFr, "heart").includes("❤️")));
  check("case and accents: CAFE", () => assert.ok(matchEmoji(enFr, "CAFE", 20).found.some((e) => e.e === "☕"), top(enFr, "CAFE").join(" ")));
  check("names shown in the interface language", () => assert.equal(enFr.list.find((e) => e.e === "❤️").name, "red heart"));
  check("a name match is a strong match", () => {
    assert.ok(matchEmoji(enFr, "heart").best >= 80);
    assert.ok(matchEmoji(enFr, "coeur").best >= 80);
  });
  check("a keyword only is a weak match", () => {
    const m = matchEmoji(enFr, "love");
    assert.ok(m.found.length > 0 && m.best < 100);
  });
  const enOnly = build(searchLangs("en"));
  check("without French, coeur finds nothing by name", () => assert.ok(matchEmoji(enOnly, "coeur").best < 80));
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
