// How an imported dimension writes its length: the number rules of the CAD program it came from.
import type { DimNumber } from "./types";

const FORMS: DimNumber["form"][] = ["decimal", "architectural", "engineering", "fractional"];

/** A decimal number with leading / trailing zeros dropped as asked, and the chosen decimal mark. */
function decimal(v: number, n: DimNumber): string {
  // 1.0325 is a hair under itself in binary; the nudge rounds it up like CAD programs do.
  let s = (v + 1e-9).toFixed(n.decimals);
  if (n.dropTrailing && s.includes(".")) s = s.replace(/\.?0+$/, "");
  if (n.dropLeading) s = s.replace(/^0(?=\.)/, "");
  return n.mark === "," ? s.replace(".", ",") : s;
}

/** Whole and fraction of `v`, to the nearest 1/`den`. */
function split(v: number, den: number): { whole: number; frac: string } {
  const total = Math.round(v * den);
  const whole = Math.floor(total / den);
  let a = total - whole * den;
  let b = den;
  while (a && a % 2 === 0 && b % 2 === 0) {
    a /= 2;
    b /= 2;
  }
  return { whole, frac: a ? `${a}/${b}` : "" };
}

function body(v: number, n: DimNumber): string {
  if (n.form === "decimal") return decimal(v, n);
  const den = 2 ** n.decimals;
  if (n.form === "fractional") {
    const { whole, frac } = split(v, den);
    return frac ? (whole ? `${whole} ${frac}` : frac) : `${whole}`;
  }
  // Feet and inches: round first, so 11.999" carries into the feet.
  const step = n.form === "architectural" ? den : 10 ** n.decimals;
  const r = Math.round(v * step) / step;
  const feet = Math.floor(r / 12 + 1e-12);
  const inches = Math.max(0, r - feet * 12);
  const zeroInches = inches * step < 0.5;
  let inch: string;
  if (n.form === "engineering") inch = decimal(inches, n);
  else {
    const { whole, frac } = split(inches, den);
    // "2'-0 1/2"" keeps the zero; a bare half inch is just 1/2".
    inch = frac ? (whole || feet || !n.dropZeroFeet ? `${whole} ${frac}` : frac) : `${whole}`;
  }
  if (!feet && n.dropZeroFeet) return `${inch}"`;
  if (zeroInches && n.dropZeroInches) return `${feet}'`;
  return `${feet}'-${inch}"`;
}

/** Text of a measured length (model mm). `symbol` is the R or ⌀ in front, which a style's own prefix replaces. */
export function formatDimNumber(mm: number, n: DimNumber, symbol = ""): string {
  let v = Math.abs(mm) * n.per;
  if (n.roundTo) v = Math.round(v / n.roundTo) * n.roundTo;
  const main = `${n.prefix || symbol}${body(v, n)}${n.suffix ?? ""}`;
  return n.alt ? `${main} [${formatDimNumber(mm, { ...n.alt, alt: undefined })}]` : main;
}

const str = (v: unknown): v is string => typeof v === "string" && v.length <= 100;
const pos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Keep a well-formed number rule from untrusted data. */
export function readDimNumber(raw: unknown, nested = false): DimNumber | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (!FORMS.includes(r.form as DimNumber["form"]) || !pos(r.per) || !Number.isInteger(r.decimals) || (r.decimals as number) < 0 || (r.decimals as number) > 8) return undefined;
  const n: DimNumber = { form: r.form as DimNumber["form"], per: r.per, decimals: r.decimals as number };
  for (const k of ["dropLeading", "dropTrailing", "dropZeroFeet", "dropZeroInches"] as const) if (r[k] === true) n[k] = true;
  if (r.mark === ",") n.mark = ",";
  if (str(r.prefix) && r.prefix) n.prefix = r.prefix;
  if (str(r.suffix) && r.suffix) n.suffix = r.suffix;
  if (pos(r.roundTo)) n.roundTo = r.roundTo;
  const alt = nested ? undefined : readDimNumber(r.alt, true);
  if (alt) n.alt = alt;
  return n;
}
