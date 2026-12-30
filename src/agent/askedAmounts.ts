// Small models fill in amounts that nobody gave, such as a usual 1" fold. A whole job is cut from them, so every amount
// has to stand in the words of the user.
import { lengthArg } from "../api/registry";
import { MM_PER, parseLength } from "../kernel/units";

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

/** Whether every length measured on site stands in the words. `S-3 = 40' 3 1/4"; S-4 = 483 1/4 for 483; S-5 = none`. */
export function measuredSaid(typed: string, words: string): boolean {
  return typed.split(";").every((one) => {
    const text = /[=:]\s*(.+)$/s.exec(one)?.[1]?.trim();
    // What can't be read is told by the job itself.
    if (!text) return true;
    if (/^none$/i.test(text)) return /\b(?:none|no longer|not|back|remove|forget|delete|cancel|wrong|drop|ignore)\b/i.test(words);
    return text.split(/\s+(?:for|instead of)\s+/i).every((length) => {
      const read = (["architectural", "mm"] as const).flatMap((as) => {
        try {
          return [parseLength(length.trim(), as)];
        } catch {
          return [];
        }
      });
      return !read.length || read.some((mm) => sizeSaid(mm, words));
    });
  });
}
/** Whether who takes a difference up stands in the words. `S-3 = right; S-4 = P-12, P-14; S-5 = ask`. */
export function takeSaid(typed: string, words: string): boolean {
  const ways: [RegExp, RegExp][] = [
    [/^(?:left|bottom|lower)(?: end)?$/i, /\b(?:left|bottom|lower|first)\b/i],
    [/^(?:right|top|upper)(?: end)?$/i, /\b(?:right|top|upper|last)\b/i],
    [/^both(?: ends)?$/i, /\bboth\b|\bleft\b.*\bright\b|\bbottom\b.*\btop\b/is],
    [/^all(?: panels)?$/i, /\b(?:all|every|each)\b/i],
    [/^(?:the )?joints?$/i, /\bjoints?\b/i],
  ];
  return typed.split(";").every((one) => {
    const text = /[=:]\s*(.+)$/s.exec(one)?.[1]?.trim();
    if (!text || /^(?:ask|open)$/i.test(text)) return true;
    const way = ways.find(([w]) => w.test(text));
    if (way) return way[1].test(words);
    // Numbers of panels: "7" is enough for P-7, but P-7 is not in "P-71".
    return text.split(",").every((panel) => {
      const digits = /\d+[a-z]?$/i.exec(panel.trim())?.[0];
      return !!digits && new RegExp(`(?<!\\d)${digits}(?![\\da-z])`, "i").test(words);
    });
  });
}
const THINGS = { profile: /profile|trim|extrusion|channel|reveal|edging|mou?lding/i, fasteners: /fasten|clip|screw|rivet|anchor|nail|bracket|fixing/i };
const EVERY = /\b(?:all|every|each|around|perimeter|whole|four sides|4 sides)\b/i;
/** Whether the edges that get a profile or fasteners stand in the words. In an answer to a question the thing needn't be named. */
export function edgesSaid(what: "profile" | "fasteners", typed: string, words: string, answer: boolean): boolean {
  if (!answer && !THINGS[what].test(words)) return false;
  const v = typed.trim().toLowerCase();
  if (v === "none") return NONE.test(words);
  if (v === "shared") return /\bshar|\bjoints?\b|\bone\b.*\b(?:for|between)\b|\bboth panels\b/is.test(words);
  const named = (side: string) => new RegExp(`\\b${side}s?\\b`, "i").test(words);
  const sides = /\bsides?\b|\bvertical/i.test(words);
  if (v === "all") return EVERY.test(words) || ["left", "right", "top", "bottom"].every(named);
  if (v === "sides") return sides || (named("left") && named("right"));
  const wanted = ["left", "right", "top", "bottom"].filter((s) => v.includes(s));
  // Anything else is told by the job itself.
  return !wanted.length || EVERY.test(words) || wanted.every((s) => named(s) || (s === "left" || s === "right" ? sides : /\bhorizontal/i.test(words)));
}
