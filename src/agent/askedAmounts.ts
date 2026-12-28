// Small models fill in amounts that nobody gave, such as a usual 1" fold. A whole job is cut from them, so every amount
// has to stand in the words of the user.
import { lengthArg } from "../api/registry";
import { MM_PER } from "../kernel/units";

const FRACTIONS: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8" };
const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const PARTS: Record<string, number> = { half: 0.5, quarter: 0.25, "three quarters": 0.75 };

/** Every number in words, also fractions and numbers that are spelled. */
export function numbersIn(words: string): number[] {
  const text = words.toLowerCase().replace(/[½¼¾⅛⅜⅝⅞]/g, (c) => ` ${FRACTIONS[c]}`).replace(/three[\s-]quarters?/g, "three quarters");
  const out = [...text.matchAll(/(\d+)(?:\s+|-)(\d+)\/(\d+)|(\d+)\/(\d+)|\d+(?:\.\d+)?/g)].map((m) => (m[1] ? +m[1] + +m[2] / +m[3] : m[4] ? +m[4] / +m[5] : +m[0]));
  for (const m of text.matchAll(new RegExp(`\\b(?:(${WORDS.join("|")}) and an? (half|quarter)|${Object.keys(PARTS).join("|")}|${WORDS.join("|")})\\b`, "g"))) {
    out.push(m[1] ? WORDS.indexOf(m[1]) + 1 + PARTS[m[2]] : (PARTS[m[0]] ?? WORDS.indexOf(m[0]) + 1));
  }
  return out.filter(Number.isFinite);
}
const NONE = /\b(?:no|none|not|nothing|without|zero|0|flat|don't|doesn't|never)\b/i;

/** Whether a size in mm stands in the words, in whatever unit. */
export function sizeSaid(mm: number, words: string): boolean {
  if (Math.abs(mm) < 1e-6) return NONE.test(words);
  const all = numbersIn(words);
  const near = (v: number) => Math.abs(v - mm) < 0.2;
  return all.some((v, i) => [1, 10, 1000, MM_PER.in, MM_PER.ft].some((k) => near(v * k)) || (i + 1 < all.length && near(v * MM_PER.ft + all[i + 1] * MM_PER.in)));
}
export const percentSaid = (v: number, words: string) => (v === 0 ? NONE.test(words) : numbersIn(words).some((n) => Math.abs(n - v) < 1e-6));

/** A size with its unit as the model typed it, in mm. Null when it is none, or has no unit. */
export function typedSize(v: unknown): number | null {
  if (typeof v !== "string" || !/["'″”′’]|[a-z]/i.test(v)) return null;
  try {
    return lengthArg(v, "mm", "size");
  } catch {
    return null;
  }
}
