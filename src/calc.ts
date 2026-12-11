// The launcher's calculator: arithmetic, unit conversions, times across time
// zones and date arithmetic, worked out on this computer as the person
// types. Nothing here touches the page: the launcher shows the answer, and
// scripts/test-calc.mjs checks it.

import { findPlace, type Place } from "./calc-places";

export type CalcSide = { value: string; note: string };
export type Calc = {
  kind: "math" | "unit" | "time" | "date";
  left: CalcSide;
  right: CalcSide;
  copy: string;
};
export type CalcOptions = { lang?: string; now?: Date; zone?: string };

type Ctx = { lang: string; now: Date; zone: string };

export function calculate(input: string, o: CalcOptions = {}): Calc | null {
  const c: Ctx = {
    lang: o.lang ?? "en",
    now: o.now ?? new Date(),
    zone: o.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const text = input.trim().replace(/\s+/g, " ");
  if (!text || text.length > 200) return null;
  try {
    return timeQuery(text, c) ?? dateQuery(text, c) ?? unitQuery(text, c) ?? mathQuery(text, c);
  } catch {
    return null;
  }
}

/** Twelve significant digits: 0.1 + 0.2 is 0.3. */
const tidy = (v: number) => (v === 0 ? 0 : Number(v.toPrecision(12)));

function fmtNumber(v: number, lang: string, maxFrac = 10) {
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e21 || a < 1e-7)) {
    return new Intl.NumberFormat(lang, { notation: "scientific", maximumFractionDigits: 6 }).format(v);
  }
  return new Intl.NumberFormat(lang, { maximumFractionDigits: maxFrac }).format(tidy(v));
}
const plain = (v: number) => {
  const t = tidy(v);
  const a = Math.abs(t);
  return a !== 0 && (a >= 1e21 || a < 1e-7) ? t.toExponential() : String(t);
};

type Tok = { t: "num"; v: number } | { t: "op"; v: string } | { t: "id"; v: string };

const FUNCS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp,
};
const CONSTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI };

function tokenize(s: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === " ") { i++; continue; }
    const num = /^(\d+(?:[.,]\d+)*(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?/i.exec(s.slice(i));
    if (num && /[\d.,]/.test(ch)) {
      let n = num[1];
      // "1,234,567" and "1.234.567" group thousands; "1,5" is a decimal comma.
      const groups = n.split(/[.,]/);
      const seps = n.replace(/\d/g, "");
      if (seps.length > 1 && new Set(seps).size === 1 && groups.slice(1).every((g) => g.length === 3)) n = groups.join("");
      else if (seps.length === 2 && seps[0] !== seps[1]) n = n.replace(new RegExp(`\\${seps[0]}`, "g"), "").replace(seps[1], ".");
      else if (seps === "," && groups[1].length === 3 && groups[0] !== "0") n = groups.join("");
      else if (seps.length === 1) n = n.replace(",", ".");
      else if (seps.length > 1) return null;
      const exp = num[0].slice(num[1].length);
      const v = Number(n + exp);
      if (!Number.isFinite(v)) return null;
      out.push({ t: "num", v });
      i += num[0].length;
      continue;
    }
    if (s.startsWith("**", i)) { out.push({ t: "op", v: "^" }); i += 2; continue; }
    const OPS: Record<string, string> = {
      "+": "+", "-": "-", "−": "-", "–": "-", "*": "*", "×": "*", "·": "*", "/": "/", "÷": "/", "^": "^",
      "%": "%", "(": "(", ")": ")", "!": "!",
    };
    if (OPS[ch]) { out.push({ t: "op", v: OPS[ch] }); i++; continue; }
    const id = /^[a-zπ][a-z0-9]*/i.exec(s.slice(i));
    if (id) {
      const w = id[0].toLowerCase();
      if (w === "x" && out.length && out[out.length - 1].t !== "op") out.push({ t: "op", v: "*" });
      else if (w === "mod") out.push({ t: "op", v: "mod" });
      else if (w === "of" || w === "de" || w === "von") out.push({ t: "op", v: "of" });
      else out.push({ t: "id", v: w });
      i += id[0].length;
      continue;
    }
    return null;
  }
  return out;
}

type Val = { v: number; pct: boolean };

class Parser {
  i = 0;
  ops = 0;
  toks: Tok[];
  constructor(toks: Tok[]) { this.toks = toks; }
  peek() { return this.toks[this.i]; }
  isOp(v: string) { const t = this.peek(); return t?.t === "op" && t.v === v; }
  expr(): Val {
    let a = this.term();
    while (this.isOp("+") || this.isOp("-")) {
      const op = (this.toks[this.i++] as { v: string }).v;
      this.ops++;
      const b = this.term();
      // 200 + 10% is 220, as on a pocket calculator.
      const bv = b.pct ? a.v * b.v : b.v;
      a = { v: op === "+" ? a.v + bv : a.v - bv, pct: false };
    }
    return a;
  }
  term(): Val {
    let a = this.unary();
    for (;;) {
      if (this.isOp("*") || this.isOp("/") || this.isOp("mod") || this.isOp("of")) {
        const op = (this.toks[this.i++] as { v: string }).v;
        this.ops++;
        const b = this.unary();
        if (op === "/") a = { v: a.v / b.v, pct: false };
        else if (op === "mod") a = { v: ((a.v % b.v) + b.v) % b.v, pct: false };
        else a = { v: a.v * b.v, pct: false };
        continue;
      }
      // 2(3 + 4), 2pi: written side by side, multiplied.
      const t = this.peek();
      if (t && (t.t === "id" || (t.t === "op" && t.v === "("))) {
        this.ops++;
        const b = this.unary();
        a = { v: a.v * b.v, pct: false };
        continue;
      }
      return a;
    }
  }
  unary(): Val {
    if (this.isOp("-")) { this.i++; const v = this.unary(); return { v: -v.v, pct: v.pct }; }
    if (this.isOp("+")) { this.i++; return this.unary(); }
    return this.power();
  }
  power(): Val {
    const base = this.postfix();
    if (this.isOp("^")) {
      this.i++;
      this.ops++;
      const e = this.unary();
      return { v: Math.pow(base.v, e.v), pct: false };
    }
    return base;
  }
  postfix(): Val {
    let a = this.primary();
    for (;;) {
      if (this.isOp("%")) { this.i++; this.ops++; a = { v: a.v / 100, pct: true }; continue; }
      if (this.isOp("!")) {
        this.i++;
        this.ops++;
        if (a.v < 0 || a.v > 170 || !Number.isInteger(a.v)) throw new Error("factorial");
        let f = 1;
        for (let k = 2; k <= a.v; k++) f *= k;
        a = { v: f, pct: false };
        continue;
      }
      return a;
    }
  }
  primary(): Val {
    const t = this.toks[this.i++];
    if (!t) throw new Error("end");
    if (t.t === "num") return { v: t.v, pct: false };
    if (t.t === "op" && t.v === "(") {
      const v = this.expr();
      if (this.isOp(")")) this.i++; // a missing last ")" is forgiven
      return { v: v.v, pct: false };
    }
    if (t.t === "id") {
      if (t.v in CONSTS) { this.ops++; return { v: CONSTS[t.v], pct: false }; }
      if (t.v in FUNCS) { this.ops++; const x = this.power(); return { v: FUNCS[t.v](x.v), pct: false }; }
    }
    throw new Error("unexpected");
  }
}

export function evalMath(s: string): { v: number; ops: number } | null {
  const toks = tokenize(s);
  if (!toks || !toks.length) return null;
  const p = new Parser(toks);
  let v: Val;
  try { v = p.expr(); } catch { return null; }
  if (p.i !== toks.length || !Number.isFinite(v.v)) return null;
  return { v: v.v, ops: p.ops };
}

const DATE_LIKE = /^\d{4}-\d{1,2}-\d{1,2}$|^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$|^\+?\d[\d -]{7,}\d$/;

function mathQuery(text: string, c: Ctx): Calc | null {
  const s = text.replace(/=\s*$/, "").trim();
  if (DATE_LIKE.test(s) || !/[\d(π]/.test(s)) return null;
  const r = evalMath(s);
  if (!r || r.ops === 0) return null;
  const pretty = s.replace(/\*\*/g, "^").replace(/\*/g, " × ").replace(/\//g, " ÷ ").replace(/(\S)([+])(\S)/g, "$1 $2 $3")
    .replace(/\s+/g, " ").trim();
  return {
    kind: "math",
    left: { value: pretty, note: "" },
    right: { value: fmtNumber(r.v, c.lang), note: "" },
    copy: plain(r.v),
  };
}

type Cat = "length" | "mass" | "temp" | "volume" | "area" | "speed" | "data" | "time";
type Unit = { id: string; cat: Cat; f: number; intl?: string; sym: string; names: string };

// f: how many base units (m, kg, L, m², m/s, byte, s) one of this unit is.
// names: other ways to write it, in several languages, separated by "|".
const UNITS: Unit[] = [
  { id: "mm", cat: "length", f: 1e-3, intl: "millimeter", sym: "mm", names: "millimeter|millimeters|millimetre|millimetres|millimètre|millimètres|milímetro|milímetros|millimeter|мм" },
  { id: "cm", cat: "length", f: 1e-2, intl: "centimeter", sym: "cm", names: "centimeter|centimeters|centimetre|centimetres|centimètre|centimètres|centímetro|centímetros|zentimeter|см" },
  { id: "m", cat: "length", f: 1, intl: "meter", sym: "m", names: "meter|meters|metre|metres|mètre|mètres|metro|metros|м|метр|метра|метров|米" },
  { id: "km", cat: "length", f: 1e3, intl: "kilometer", sym: "km", names: "kilometer|kilometers|kilometre|kilometres|kilomètre|kilomètres|kilómetro|kilómetros|quilômetro|quilômetros|kms|км|公里|キロ" },
  { id: "in", cat: "length", f: 0.0254, intl: "inch", sym: "in", names: "inch|inches|pouce|pouces|pulgada|pulgadas|polegada|polegadas|zoll|дюйм|дюйма|дюймов|\"|″" },
  { id: "ft", cat: "length", f: 0.3048, intl: "foot", sym: "ft", names: "foot|feet|pied|pieds|pie|pies|pé|pés|fuß|fuss|фут|фута|футов|'|′" },
  { id: "yd", cat: "length", f: 0.9144, intl: "yard", sym: "yd", names: "yard|yards|yarda|yardas|ярд" },
  { id: "mi", cat: "length", f: 1609.344, intl: "mile", sym: "mi", names: "mile|miles|milla|millas|milha|milhas|meile|meilen|миля|мили|миль" },
  { id: "nmi", cat: "length", f: 1852, sym: "nmi", names: "nautical mile|nautical miles|mille marin|milles marins" },
  { id: "mg", cat: "mass", f: 1e-6, intl: "milligram", sym: "mg", names: "milligram|milligrams|milligramme|milligrammes|miligramo|miligramos|мг" },
  { id: "g", cat: "mass", f: 1e-3, intl: "gram", sym: "g", names: "gram|grams|gramme|grammes|gramo|gramos|grama|gramas|gramm|г|克" },
  { id: "kg", cat: "mass", f: 1, intl: "kilogram", sym: "kg", names: "kilogram|kilograms|kilogramme|kilogrammes|kilo|kilos|kilogramo|kilogramos|quilo|quilos|кг|公斤" },
  { id: "t", cat: "mass", f: 1000, sym: "t", names: "tonne|tonnes|ton|tons|tonelada|toneladas|т" },
  { id: "oz", cat: "mass", f: 0.028349523125, intl: "ounce", sym: "oz", names: "ounce|ounces|once|onces|onza|onzas|unze|унция" },
  { id: "lb", cat: "mass", f: 0.45359237, intl: "pound", sym: "lb", names: "lbs|pound|pounds|livre|livres|libra|libras|pfund|фунт|фунта|фунтов" },
  { id: "st", cat: "mass", f: 6.35029318, intl: "stone", sym: "st", names: "stone|stones" },
  { id: "c", cat: "temp", f: 1, intl: "celsius", sym: "°C", names: "°c|celsius|centigrade|degc|degrees celsius|degré celsius|degrés celsius|grados celsius|grad celsius|цельсия|摂氏" },
  { id: "f", cat: "temp", f: 1, intl: "fahrenheit", sym: "°F", names: "°f|fahrenheit|degf|degrees fahrenheit|degrés fahrenheit|grados fahrenheit|фаренгейта|華氏" },
  { id: "k", cat: "temp", f: 1, sym: "K", names: "kelvin|kelvins" },
  { id: "ml", cat: "volume", f: 1e-3, intl: "milliliter", sym: "mL", names: "milliliter|milliliters|millilitre|millilitres|mililitro|mililitros|мл" },
  { id: "cl", cat: "volume", f: 1e-2, sym: "cL", names: "centiliter|centilitre|centilitres|centilitro" },
  { id: "dl", cat: "volume", f: 0.1, sym: "dL", names: "deciliter|decilitre|décilitre|décilitres" },
  { id: "l", cat: "volume", f: 1, intl: "liter", sym: "L", names: "liter|liters|litre|litres|litro|litros|л|литр|литра|литров|升" },
  { id: "m3", cat: "volume", f: 1000, sym: "m³", names: "m^3|cubic meter|cubic meters|cubic metre|cubic metres|mètre cube|mètres cubes" },
  { id: "tsp", cat: "volume", f: 0.00492892159375, sym: "tsp", names: "teaspoon|teaspoons|cuillère à café|cuillères à café" },
  { id: "tbsp", cat: "volume", f: 0.01478676478125, sym: "tbsp", names: "tablespoon|tablespoons|cuillère à soupe|cuillères à soupe" },
  { id: "floz", cat: "volume", f: 0.0295735295625, intl: "fluid-ounce", sym: "fl oz", names: "fl oz|fluid ounce|fluid ounces|fl. oz|floz" },
  { id: "cup", cat: "volume", f: 0.2365882365, sym: "cup", names: "cups|tasse|tasses|taza|tazas|xícara|xícaras" },
  { id: "pt", cat: "volume", f: 0.473176473, sym: "pt", names: "pint|pints|pinte|pintes|pinta|pintas" },
  { id: "qt", cat: "volume", f: 0.946352946, sym: "qt", names: "quart|quarts" },
  { id: "gal", cat: "volume", f: 3.785411784, intl: "gallon", sym: "gal", names: "gallon|gallons|galón|galones|galão|galões|галлон" },
  { id: "cm2", cat: "area", f: 1e-4, sym: "cm²", names: "cm^2|sq cm|square centimeter|square centimeters|square centimetre|centimètre carré|centimètres carrés" },
  { id: "m2", cat: "area", f: 1, sym: "m²", names: "m^2|sqm|sq m|square meter|square meters|square metre|square metres|mètre carré|mètres carrés|metro cuadrado|metros cuadrados|metro quadrado|metros quadrados|quadratmeter|кв м|м²" },
  { id: "km2", cat: "area", f: 1e6, sym: "km²", names: "km^2|sq km|square kilometer|square kilometers|square kilometre|square kilometres|kilomètre carré|kilomètres carrés|км²" },
  { id: "ha", cat: "area", f: 1e4, intl: "hectare", sym: "ha", names: "hectare|hectares|hectárea|hectáreas|hektar|га" },
  { id: "acre", cat: "area", f: 4046.8564224, intl: "acre", sym: "ac", names: "acres|ac|acre|акр" },
  { id: "ft2", cat: "area", f: 0.09290304, sym: "ft²", names: "ft^2|sq ft|sqft|square foot|square feet|pied carré|pieds carrés" },
  { id: "in2", cat: "area", f: 0.00064516, sym: "in²", names: "in^2|sq in|square inch|square inches" },
  { id: "yd2", cat: "area", f: 0.83612736, sym: "yd²", names: "yd^2|sq yd|square yard|square yards" },
  { id: "mi2", cat: "area", f: 2589988.110336, sym: "mi²", names: "mi^2|sq mi|square mile|square miles" },
  { id: "mps", cat: "speed", f: 1, intl: "meter-per-second", sym: "m/s", names: "mps|meters per second|metres per second|mètres par seconde|м/с" },
  { id: "kmh", cat: "speed", f: 1000 / 3600, intl: "kilometer-per-hour", sym: "km/h", names: "kph|kmh|kmph|km/hr|kilometers per hour|kilometres per hour|kilomètres par heure|kilómetros por hora|км/ч" },
  { id: "mph", cat: "speed", f: 0.44704, intl: "mile-per-hour", sym: "mph", names: "mi/h|miles per hour|milles par heure|millas por hora" },
  { id: "kn", cat: "speed", f: 1852 / 3600, sym: "kn", names: "knot|knots|kt|kts|nœud|noeud|nœuds|noeuds|nudo|nudos" },
  { id: "fps", cat: "speed", f: 0.3048, sym: "ft/s", names: "feet per second" },
  { id: "bit", cat: "data", f: 1 / 8, intl: "bit", sym: "bit", names: "bits" },
  { id: "kbit", cat: "data", f: 125, intl: "kilobit", sym: "kbit", names: "kb|kbits|kilobit|kilobits" },
  { id: "mbit", cat: "data", f: 125e3, intl: "megabit", sym: "Mbit", names: "mbits|megabit|megabits" },
  { id: "gbit", cat: "data", f: 125e6, intl: "gigabit", sym: "Gbit", names: "gbits|gigabit|gigabits" },
  { id: "B", cat: "data", f: 1, intl: "byte", sym: "B", names: "byte|bytes|octet|octets|o|байт" },
  { id: "KB", cat: "data", f: 1e3, intl: "kilobyte", sym: "KB", names: "kilobyte|kilobytes|ko|kio|кб" },
  { id: "MB", cat: "data", f: 1e6, intl: "megabyte", sym: "MB", names: "megabyte|megabytes|mo|мб" },
  { id: "GB", cat: "data", f: 1e9, intl: "gigabyte", sym: "GB", names: "gigabyte|gigabytes|go|гб|gigas" },
  { id: "TB", cat: "data", f: 1e12, intl: "terabyte", sym: "TB", names: "terabyte|terabytes|to|тб" },
  { id: "PB", cat: "data", f: 1e15, intl: "petabyte", sym: "PB", names: "petabyte|petabytes" },
  { id: "KiB", cat: "data", f: 1024, sym: "KiB", names: "kibibyte|kibibytes" },
  { id: "MiB", cat: "data", f: 1024 ** 2, sym: "MiB", names: "mebibyte|mebibytes" },
  { id: "GiB", cat: "data", f: 1024 ** 3, sym: "GiB", names: "gibibyte|gibibytes" },
  { id: "TiB", cat: "data", f: 1024 ** 4, sym: "TiB", names: "tebibyte|tebibytes" },
  { id: "ms", cat: "time", f: 1e-3, intl: "millisecond", sym: "ms", names: "millisecond|milliseconds|milliseconde|millisecondes|milisegundo|milisegundos|мс" },
  { id: "s", cat: "time", f: 1, intl: "second", sym: "s", names: "sec|secs|second|seconds|seconde|secondes|segundo|segundos|sekunde|sekunden|сек|секунд|секунды|секунда|秒" },
  { id: "min", cat: "time", f: 60, intl: "minute", sym: "min", names: "mins|minute|minutes|minuto|minutos|minuten|мин|минут|минуты|минута|分" },
  { id: "h", cat: "time", f: 3600, intl: "hour", sym: "h", names: "hr|hrs|hour|hours|heure|heures|hora|horas|stunde|stunden|ч|час|часа|часов|小时|時間" },
  { id: "d", cat: "time", f: 86400, intl: "day", sym: "d", names: "day|days|jour|jours|j|día|días|dia|dias|tag|tage|tagen|день|дня|дней|天|日" },
  { id: "wk", cat: "time", f: 604800, intl: "week", sym: "wk", names: "week|weeks|w|semaine|semaines|semana|semanas|woche|wochen|неделя|недели|недель|周|週" },
  { id: "mo", cat: "time", f: 2629746, intl: "month", sym: "mo", names: "month|months|mois|mes|meses|mês|monat|monate|месяц|месяца|месяцев|月" },
  { id: "yr", cat: "time", f: 31556952, intl: "year", sym: "yr", names: "year|years|y|an|ans|année|années|año|años|ano|anos|jahr|jahre|год|года|лет|年" },
];

let unitIndex: Map<string, Unit> | null = null;
function unitTable() {
  if (unitIndex) return unitIndex;
  unitIndex = new Map();
  for (const u of UNITS) {
    const keys = [u.id, u.sym, ...u.names.split("|")];
    for (const k of keys) {
      const key = k.toLowerCase();
      if (!unitIndex.has(key)) unitIndex.set(key, u);
    }
  }
  return unitIndex;
}
export function findUnit(text: string): Unit | null {
  const k = text.trim().toLowerCase().replace(/\.$/, "").replace(/^° ?/, "°").replace(/\s+/g, " ");
  const t = unitTable();
  return t.get(k) ?? (k.startsWith("°") ? null : t.get("°" + k)) ?? null;
}

const DEFAULT_TO: Record<string, string> = {
  km: "mi", mi: "km", m: "ft", ft: "m", cm: "in", in: "cm", mm: "in", yd: "m", nmi: "km",
  kg: "lb", lb: "kg", g: "oz", oz: "g", t: "lb", st: "kg", mg: "g",
  c: "f", f: "c", k: "c",
  l: "gal", gal: "l", ml: "floz", floz: "ml", cup: "ml", tsp: "ml", tbsp: "ml", pt: "ml", qt: "l", cl: "ml", dl: "ml", m3: "l",
  m2: "ft2", ft2: "m2", km2: "mi2", mi2: "km2", ha: "acre", acre: "ha", cm2: "in2", in2: "cm2", yd2: "m2",
  kmh: "mph", mph: "kmh", mps: "kmh", kn: "kmh", fps: "mps",
  B: "KB", KB: "MB", MB: "GB", GB: "MB", TB: "GB", PB: "TB", KiB: "KB", MiB: "MB", GiB: "GB", TiB: "TB",
  bit: "B", kbit: "KB", mbit: "MB", gbit: "MB",
  ms: "s", s: "min", min: "h", h: "min", d: "h", wk: "d", mo: "d", yr: "d",
};

function toBase(u: Unit, v: number) {
  if (u.cat !== "temp") return v * u.f;
  if (u.id === "c") return v;
  if (u.id === "f") return (v - 32) * 5 / 9;
  return v - 273.15;
}
function fromBase(u: Unit, v: number) {
  if (u.cat !== "temp") return v / u.f;
  if (u.id === "c") return v;
  if (u.id === "f") return v * 9 / 5 + 32;
  return v + 273.15;
}

function unitFormat(u: Unit, v: number, lang: string, display: "short" | "long") {
  const digits = Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 4 : 6;
  if (u.intl) {
    try {
      return new Intl.NumberFormat(lang, { style: "unit", unit: u.intl, unitDisplay: display, maximumFractionDigits: digits }).format(tidy(v));
    } catch { /* unit unknown to this engine */ }
  }
  return `${fmtNumber(v, lang, digits)} ${u.sym}`;
}
function unitName(u: Unit, v: number, lang: string) {
  if (u.intl) {
    try {
      const parts = new Intl.NumberFormat(lang, { style: "unit", unit: u.intl, unitDisplay: "long" }).formatToParts(tidy(v));
      const name = parts.filter((p) => p.type === "unit").map((p) => p.value).join(" ").trim();
      if (name) return name;
    } catch { /* below */ }
  }
  return u.sym;
}

const INTO = "in|into|to|as|en|à|a|para|em|nach|zu|в|во|ke|dalam";
const INTO_RE = new RegExp(`(?<=\\s|^)(?:${INTO})(?=\\s|$)|->|→|=`, "gi");

function quantity(s: string): { base: number; unit: Unit; value: number } | null {
  const text = s.trim()
    .replace(/^(\d+)\s*h\s*(\d{1,2})$/i, "$1 h $2 min")
    .replace(/(\d)(?=[^\d\s.,eE])/g, "$1 ")
    .replace(/(\d)([eE])(?![+-]?\d)/g, "$1 $2");
  const words = text.split(/\s+/).filter(Boolean);
  let total = 0;
  let unit: Unit | null = null;
  let value = 0;
  let pieces = 0;
  let i = 0;
  while (i < words.length) {
    const n = /^[-+]?(?:\d[\d.,]*|[.,]\d+)(?:e[+-]?\d+)?$/i.test(words[i]) ? evalMath(words[i].replace(/^\+/, "")) : null;
    if (!n) return null;
    i++;
    let j = i;
    while (j < words.length && !/^[-+]?[\d.,]/.test(words[j])) j++;
    if (j === i) return null;
    const u = findUnit(words.slice(i, j).join(" "));
    if (!u) return null;
    if (unit && (u.cat !== unit.cat || u.cat === "temp")) return null;
    total += toBase(u, n.v);
    if (!unit) { unit = u; value = n.v; }
    pieces++;
    i = j;
  }
  if (!unit) return null;
  return { base: total, unit, value: pieces > 1 ? fromBase(unit, total) : value };
}

function unitQuery(text: string, c: Ctx): Calc | null {
  const s = text.replace(/(\d)\s*°\s*([cfk])\b/gi, "$1 °$2").replace(/\bsq\.?\s+/gi, "sq ");
  let from: ReturnType<typeof quantity> = null;
  let to: Unit | null = null;
  // "5 in in cm": the joining word can also be a unit, so try each place.
  for (const m of s.matchAll(INTO_RE)) {
    const left = s.slice(0, m.index).trim();
    const right = s.slice(m.index! + m[0].length).trim();
    const q = quantity(left);
    const u = findUnit(right);
    if (q && u && u.cat === q.unit.cat) { from = q; to = u; break; }
  }
  if (!from) {
    // "5 km" alone: into its usual counterpart. Not for a lone small time
    // like "3 h", which is too often part of something else.
    const q = quantity(s);
    if (!q || !/\d/.test(s) || !/[^\d\s.,]/.test(s)) return null;
    if (/^\d{1,2}h(\d{2})?$/i.test(s)) return null; // "15h" is a time of day
    from = q;
    to = UNITS.find((u) => u.id === DEFAULT_TO[q.unit.id]) ?? null;
    if (!to) return null;
  }
  const out = fromBase(to!, from.base);
  if (!Number.isFinite(out)) return null;
  const srcValue = from.value;
  return {
    kind: "unit",
    left: { value: unitFormat(from.unit, srcValue, c.lang, "short"), note: unitName(from.unit, srcValue, c.lang) },
    right: { value: unitFormat(to!, out, c.lang, "short"), note: unitName(to!, out, c.lang) },
    copy: plain(Number(out.toPrecision(10))),
  };
}

type Wall = { y: number; mo: number; d: number; h: number; mi: number };

function wallIn(t: number, zone: string): Wall & { s: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(new Date(t));
  const g = (k: string) => Number(parts.find((p) => p.type === k)?.value);
  return { y: g("year"), mo: g("month"), d: g("day"), h: g("hour") % 24, mi: g("minute"), s: g("second") };
}
function offsetAt(t: number, zone: string) {
  const w = wallIn(t, zone);
  return Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(t / 1000) * 1000) / 60000);
}
function instantOf(w: Wall, zone: string) {
  const guess = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);
  let t = guess - offsetAt(guess, zone) * 60000;
  t = guess - offsetAt(t, zone) * 60000;
  return t;
}

const NOW_WORDS = new Set(["now", "time", "current time", "the time", "maintenant", "heure", "l heure", "ahora", "hora", "agora", "jetzt",
  "uhrzeit", "сейчас", "время", "现在", "時間", "今", "지금", "sekarang", "jam", "अभी", "समय", "الآن", "الوقت"]);
const NOON = new Set(["noon", "midday", "midi", "mediodia", "meio dia", "mittag", "полдень", "正午", "정오"]);
const MIDNIGHT = new Set(["midnight", "minuit", "medianoche", "meia noite", "mitternacht", "полночь", "午夜", "자정"]);

export function parseClock(s: string): { h: number; mi: number } | null {
  const t = s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[-’']/g, " ").normalize("NFKD").replace(/\p{M}/gu, "");
  if (NOON.has(t)) return { h: 12, mi: 0 };
  if (MIDNIGHT.has(t)) return { h: 0, mi: 0 };
  let m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.?m\.?|p\.?m\.?)$/.exec(t);
  if (m) {
    let h = Number(m[1]);
    const mi = Number(m[2] ?? 0);
    if (h < 1 || h > 12 || mi > 59) return null;
    const pm = m[3].startsWith("p");
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
    return { h, mi };
  }
  m = /^(\d{1,2}):(\d{2})$/.exec(t) ?? /^(\d{1,2})h(?: ?(\d{2}))?$/.exec(t) ?? /^(\d{1,2})時(?:(\d{1,2})分)?$/.exec(t) ?? /^(\d{1,2})시(?: ?(\d{1,2})분)?$/.exec(t);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2] ?? 0);
    if (h > 24 || mi > 59) return null;
    return { h: h % 24, mi };
  }
  return null;
}

const isNow = (s: string) => NOW_WORDS.has(s.trim().toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’]/g, " "));

function zoneLabel(zone: string, t: number, lang: string) {
  try {
    const p = new Intl.DateTimeFormat(lang, { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(new Date(t));
    return p.find((x) => x.type === "timeZoneName")?.value ?? zone;
  } catch { return zone; }
}
function fmtClock(t: number, zone: string, lang: string) {
  return new Intl.DateTimeFormat(lang, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(new Date(t));
}
function fmtDay(t: number, zone: string, lang: string) {
  return new Intl.DateTimeFormat(lang, { timeZone: zone, weekday: "short", month: "long", day: "numeric" }).format(new Date(t));
}
function timeSide(t: number, place: Place | null, c: Ctx): CalcSide {
  const zone = place?.zone ?? c.zone;
  const note = [place?.name, fmtDay(t, zone, c.lang), zoneLabel(zone, t, c.lang)].filter(Boolean).join(" · ");
  return { value: fmtClock(t, zone, c.lang), note };
}

const AT = "(?:in|at|en|à|a|em|para|no|na|nach|um|in|в|di|ke|to|->|→)";
const AT_RE = new RegExp(`^(.+?)\\s+${AT}\\s+(.+)$`, "i");

function timeQuery(text: string, c: Ctx): Calc | null {
  const s = text.replace(/\?$/, "").trim();
  const now = c.now.getTime();
  const mk = (t: number, from: Place | null, to: Place | null, copyZone: string): Calc => ({
    kind: "time",
    left: timeSide(t, from, c),
    right: timeSide(t, to, c),
    copy: fmtClock(t, copyZone, c.lang),
  });
  const at = (clock: { h: number; mi: number }, place: Place | null) => {
    const zone = place?.zone ?? c.zone;
    const today = wallIn(now, zone);
    return instantOf({ y: today.y, mo: today.mo, d: today.d, h: clock.h, mi: clock.mi }, zone);
  };

  const alone = parseClock(s);
  if (alone) {
    const t = at(alone, null);
    return { kind: "time", left: { value: s, note: timeSide(t, null, c).note }, right: timeSide(t, null, c), copy: fmtClock(t, c.zone, c.lang) };
  }

  // "time in Tokyo", "now in New York", "heure à Paris", "Tokyo time"
  const m1 = AT_RE.exec(s);
  if (m1 && isNow(m1[1])) {
    const place = findPlace(m1[2]);
    if (place) return mk(now, null, place, place.zone);
  }
  const m2 = /^(.+?)\s+(?:time|now|heure|hora|zeit|uhrzeit|время)$/i.exec(s);
  if (m2) {
    const place = findPlace(m2[1]);
    if (place) return mk(now, null, place, place.zone);
  }

  // "15h Paris to Delhi", "3pm Tokyo in London"
  const m3 = AT_RE.exec(s);
  if (m3) {
    const head = m3[1];
    const toPlace = findPlace(m3[2]);
    if (toPlace) {
      const words = head.split(" ");
      for (let i = 1; i < words.length; i++) {
        const clock = parseClock(words.slice(0, i).join(" "));
        const from = clock && findPlace(words.slice(i).join(" "));
        if (clock && from) return mk(at(clock, from), from, toPlace, toPlace.zone);
      }
      const clock = parseClock(head);
      if (clock) return mk(at(clock, null), null, toPlace, toPlace.zone);
    }
  }

  const words = s.split(" ");
  for (let i = 1; i < words.length; i++) {
    const clock = parseClock(words.slice(0, i).join(" "));
    const from = clock && findPlace(words.slice(i).join(" "));
    if (clock && from) return mk(at(clock, from), from, null, c.zone);
  }
  return null;
}

const DAY = 86400000;
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\.$/, "");

let monthCache: { lang: string; map: Map<string, number> } | null = null;
function months(lang: string) {
  if (monthCache?.lang === lang) return monthCache.map;
  const map = new Map<string, number>();
  for (const l of ["en", lang]) {
    for (const style of ["long", "short"] as const) {
      for (const fmt of [{ month: style }, { month: style, day: "numeric" }] as const) {
        const f = new Intl.DateTimeFormat(l, { ...fmt, timeZone: "UTC" });
        for (let m = 0; m < 12; m++) {
          const parts = f.formatToParts(new Date(Date.UTC(2021, m, 15)));
          const name = parts.find((p) => p.type === "month")?.value;
          if (name && !/^\d+$/.test(name)) map.set(fold(name), m);
        }
      }
    }
  }
  map.set("sept", 8);
  monthCache = { lang, map };
  return map;
}

const HOLIDAYS: Record<string, [number, number]> = {
  christmas: [11, 25], xmas: [11, 25], noel: [11, 25], navidad: [11, 25], natal: [11, 25], weihnachten: [11, 25],
  "new year": [0, 1], "new years": [0, 1], "nouvel an": [0, 1], "jour de l an": [0, 1], "ano nuevo": [0, 1], neujahr: [0, 1],
  halloween: [9, 31], "valentines day": [1, 14], "saint valentin": [1, 14],
};

function parseDay(s: string, c: Ctx, future: boolean): number | null {
  const t = fold(s.trim()).replace(/,/g, " ").replace(/\s+/g, " ").replace(/(\d)(st|nd|rd|th|er|e|º|°)\b/g, "$1");
  const today = wallIn(c.now.getTime(), c.zone);
  const todayUtc = Date.UTC(today.y, today.mo - 1, today.d);
  const pick = (mo: number, d: number, y: number | null) => {
    if (mo < 0 || mo > 11 || d < 1 || d > 31) return null;
    if (y !== null) return Date.UTC(y < 100 ? 2000 + y : y, mo, d);
    let v = Date.UTC(today.y, mo, d);
    if (future && v < todayUtc) v = Date.UTC(today.y + 1, mo, d);
    if (!future && v > todayUtc) v = Date.UTC(today.y - 1, mo, d);
    return v;
  };
  if (t === "today" || t === "aujourd hui" || t === "aujourd'hui" || t === "hoy" || t === "hoje" || t === "heute") return todayUtc;
  if (t === "tomorrow" || t === "demain" || t === "manana" || t === "amanha" || t === "morgen") return todayUtc + DAY;
  if (HOLIDAYS[t]) return pick(HOLIDAYS[t][0], HOLIDAYS[t][1], null);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return pick(Number(m[2]) - 1, Number(m[3]), Number(m[1]));
  m = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?$/.exec(t);
  if (m) {
    const monthFirst = /^en(-US)?$/i.test(c.lang) || c.lang === "en";
    const [a, b] = [Number(m[1]), Number(m[2])];
    return monthFirst ? pick(a - 1, b, m[3] ? Number(m[3]) : null) : pick(b - 1, a, m[3] ? Number(m[3]) : null);
  }
  const mm = months(c.lang);
  m = /^(\d{1,2}) (?:de )?([^\d\s]+)(?: (?:de )?(\d{4}))?$/.exec(t);
  if (m && mm.has(m[2])) return pick(mm.get(m[2])!, Number(m[1]), m[3] ? Number(m[3]) : null);
  m = /^([^\d\s]+) (\d{1,2})(?: (\d{4}))?$/.exec(t);
  if (m && mm.has(m[1])) return pick(mm.get(m[1])!, Number(m[2]), m[3] ? Number(m[3]) : null);
  return null;
}

const SPAN_UNITS: Record<string, "day" | "week" | "month" | "year"> = {};
for (const [k, words] of Object.entries({
  day: "day|days|d|jour|jours|j|dia|dias|día|días|tag|tage|tagen|день|дня|дней|hari",
  week: "week|weeks|w|wk|wks|semaine|semaines|semana|semanas|woche|wochen|неделю|недели|недель|неделя|minggu",
  month: "month|months|mo|mois|mes|meses|mês|monat|monate|monaten|месяц|месяца|месяцев|bulan",
  year: "year|years|y|yr|yrs|an|ans|annee|annees|ano|anos|año|años|jahr|jahre|jahren|год|года|лет|tahun",
})) for (const w of words.split("|")) SPAN_UNITS[fold(w)] = k as "day";

function addSpan(dayUtc: number, n: number, unit: "day" | "week" | "month" | "year") {
  const d = new Date(dayUtc);
  if (unit === "day") return dayUtc + n * DAY;
  if (unit === "week") return dayUtc + n * 7 * DAY;
  if (unit === "month") d.setUTCMonth(d.getUTCMonth() + n);
  else d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.getTime();
}

const fmtFullDay = (dayUtc: number, lang: string) =>
  new Intl.DateTimeFormat(lang, { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(dayUtc));

function dateQuery(text: string, c: Ctx): Calc | null {
  const t = fold(text).replace(/\s+/g, " ").trim();
  const today = wallIn(c.now.getTime(), c.zone);
  const todayUtc = Date.UTC(today.y, today.mo - 1, today.d);
  const rtf = new Intl.RelativeTimeFormat(c.lang, { numeric: "auto" });
  const todayNote = fmtFullDay(todayUtc, c.lang);

  // "in 3 weeks", "3 days ago", "dans 2 mois", "hace 3 días", "через 3 недели"
  const span =
    /^(?:in|dans|en|em|daqui a|in|через|dalam)\s+(\d+)\s+(\S+)$/.exec(t) ??
    /^(\d+)\s+(\S+)\s+(?:from now|from today|later|plus tard)$/.exec(t);
  const ago = /^(\d+)\s+(\S+)\s+(?:ago|назад|lalu)$/.exec(t) ?? /^(?:il y a|hace|ha|vor)\s+(\d+)\s+(\S+)$/.exec(t);
  const sm = span ?? ago;
  if (sm && SPAN_UNITS[sm[2]]) {
    const n = Number(sm[1]) * (ago ? -1 : 1);
    const unit = SPAN_UNITS[sm[2]];
    const day = addSpan(todayUtc, n, unit);
    const v = fmtFullDay(day, c.lang);
    return {
      kind: "date",
      left: { value: rtf.format(n, unit), note: todayNote },
      right: { value: v, note: rtf.format(Math.round((day - todayUtc) / DAY), "day") },
      copy: v,
    };
  }

  // "days until 25 dec", "weeks until christmas", "days since 1 jan"
  const um =
    /^(days|weeks|jours|semaines|dias|días|semanas|tage|wochen|дней|недель)\s+(until|till|to|before|jusqu.a|avant|hasta|ate|até|bis|до|since|depuis|desde|seit|с)\s+(.+)$/.exec(t);
  if (um) {
    const since = /^(since|depuis|desde|seit|с)$/.test(um[2]);
    const day = parseDay(um[3], c, !since);
    if (day === null) return null;
    const days = Math.round((since ? todayUtc - day : day - todayUtc) / DAY);
    const weeks = /^(weeks|semaines|semanas|wochen|недель)$/.test(um[1]);
    const nfUnit = (n: number, unit: "day" | "week") =>
      new Intl.NumberFormat(c.lang, { style: "unit", unit, unitDisplay: "long", maximumFractionDigits: 1 }).format(n);
    const main = weeks ? nfUnit(days / 7, "week") : nfUnit(days, "day");
    const w = Math.floor(Math.abs(days) / 7), d = Math.abs(days) % 7;
    const other = weeks ? nfUnit(days, "day") : w ? `${nfUnit(w, "week")}, ${nfUnit(d, "day")}` : rtf.format(since ? -days : days, "day");
    return {
      kind: "date",
      left: { value: fmtFullDay(day, c.lang), note: todayNote },
      right: { value: main, note: other },
      copy: String(weeks ? tidy(days / 7) : days),
    };
  }
  return null;
}
