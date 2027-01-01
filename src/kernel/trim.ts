// Folded trim (cornices, fascias, soffits) from a profile and the lengths of the runs: which panels there are and how much
// joint, edge and corner they have. Nothing here reads a drawing. All lengths inside are mm, as typed they are inches or mm.
import { roomOn, type CutFold, type CutStock } from "./cutFixes";
import type { SheetUnits } from "./sheetDims";
import type { TrimMark } from "./trimMeasure";
import { parseLength } from "./units";

export const ENDS = ["outside", "inside", "straight", "butt", "end"] as const;
export type TrimEnd = (typeof ENDS)[number];
export const SIDES_OF_SOFFIT = ["front", "back", "left", "right"] as const;
export interface TrimPieceTyped { name?: string; /** Visible legs, added up: "4+8+2". */ face: string; back?: string; deep?: string }
export interface TrimProfileTyped { name: string; height?: string; pieces: TrimPieceTyped[]; between?: ("joint" | "open" | "")[]; below?: "free" | "soffit" }
export interface TrimRunTyped { building: string; name: string; ref?: string; profile: string; length: string; ends?: (TrimEnd | "")[]; /** As drawn: "3'-5; 8' x 7; rest". Empty: split evenly. */ pieces?: string; times?: number; /** Where it was measured on the PDF (kernel/trimMeasure). */ at?: TrimMark }
export interface TrimSoffitTyped { building: string; name: string; across: string; deep: string; joined?: (typeof SIDES_OF_SOFFIT)[number][]; times?: number }
export interface TrimBuildingTyped { name: string; prefix?: string; round?: string }
/** What job.json holds under "trim". */
export interface TrimTyped {
  name?: string;
  units?: SheetUnits;
  joint?: string;
  longest?: string;
  buildings: TrimBuildingTyped[];
  profiles: TrimProfileTyped[];
  runs: TrimRunTyped[];
  soffits?: TrimSoffitTyped[];
  /** Of the PDF the runs were measured on, so that their points never go onto another file. */
  print?: string;
  /** What an AI could not read from the drawings, in words. */
  unread?: string[];
}

/** One panel size of one building, with its number. */
export interface TrimSize {
  id: string;
  /** Visible face of the first panel of this size, and the sheet it is cut from, mm. */
  length: number;
  width: number;
  cutLength: number;
  cutWidth: number;
  count: number;
  where: string[];
}
/** In feet and square feet, or in m and m². */
export interface TrimTotals {
  panels: number;
  sizes: number;
  coverage: number;
  soffits: number;
  /** Height x length of the runs whose profile has a height, only for comparison. */
  straight: number;
  length: number;
  horizontal: number;
  open: number;
  vertical: number;
  verticalNo: number;
  outsideEnds: number;
  insideEnds: number;
  straightEnds: number;
  buttEnds: number;
  /** Length of the mitres of each kind of corner: two ends are one corner. */
  outsideMitres: number;
  insideMitres: number;
  straightMitres: number;
  edges: number;
  outside: number;
}
export interface TrimRunOut { building: string; name: string; ref: string; profile: string; length: number; ends: TrimEnd[]; times: number; /** Lengths of the panels of the first row, mm. */ panels: number[]; count: number }
export interface TrimBuilding { name: string; prefix: string; totals: TrimTotals; sizes: TrimSize[] }
export interface TrimResult {
  units: SheetUnits;
  joint: number;
  /** The longest panel that was used, mm. Null: one panel for each run. */
  longest: number | null;
  buildings: TrimBuilding[];
  runs: TrimRunOut[];
  /** Rows that can't be counted, in words. While there are any, the numbers are not complete. */
  problems: string[];
  /** Drawn panels that are longer than the longest, and soffits that are missing. */
  looks: string[];
}
export interface TrimRules { fold?: CutFold | null; stock?: CutStock | null }

const MM_PER_FOOT = 304.8;
export const trimUnits = (t: TrimTyped): SheetUnits => (t.units === "mm" ? "mm" : "in");
/** Throws with words that name the field. */
export function trimLength(text: string, units: SheetUnits, what: string): number {
  let mm: number;
  try {
    mm = parseLength(text.trim(), units === "in" ? "inches" : "mm");
  } catch {
    throw new Error(`${what}: "${text}" is not a length.`);
  }
  if (!Number.isFinite(mm) || mm < 0 || mm > 1_000_000) throw new Error(`${what}: "${text}" is not a length that fits here.`);
  return mm;
}
/** "4+8+2" */
export const faceOf = (p: TrimPieceTyped, units: SheetUnits, what: string) => p.face.split("+").reduce((s, part) => s + trimLength(part, units, what), 0);
/** "3'-5; 8' x 7; rest" as a list, null where it says rest. */
export function lengthList(text: string, units: SheetUnits, what: string): (number | null)[] {
  return text.split(";").map((s) => s.trim()).filter(Boolean).flatMap((s) => {
    if (/^rest$/i.test(s)) return [null];
    const m = /^(.*?)\s*[x×]\s*(\d+)$/i.exec(s);
    const [size, times] = m ? [m[1], Number(m[2])] : [s, 1];
    if (times < 1 || times > 500) throw new Error(`${what}: "${s}" is not a number of panels.`);
    return Array<number>(times).fill(trimLength(size, units, what));
  });
}

const blank = (): TrimTotals => ({ panels: 0, sizes: 0, coverage: 0, soffits: 0, straight: 0, length: 0, horizontal: 0, open: 0, vertical: 0, verticalNo: 0, outsideEnds: 0, insideEnds: 0, straightEnds: 0, buttEnds: 0, outsideMitres: 0, insideMitres: 0, straightMitres: 0, edges: 0, outside: 0 });
const up = (v: number, step: number) => Math.ceil(v / step - 1e-6) * step;

/** The longest visible length that can be cut from one sheet, with its folded ends, or `many` of them. Null without a sheet. */
export function fitsSheet(rules: TrimRules, units: SheetUnits, many = 1): number | null {
  const s = rules.stock;
  if (!s) return null;
  const gap = s.gap ?? (units === "in" ? 6.35 : 6);
  const each = (roomOn(s).width - gap * (many - 1)) / many - (rules.fold?.left ?? 0) - (rules.fold?.right ?? 0);
  const step = units === "in" ? 3.175 : 1;
  const v = Math.floor(each / step + 1e-6) * step;
  return v > 0 ? v : null;
}

/** `longest`: used where the job says none. */
export function computeTrim(t: TrimTyped, rules: TrimRules = {}, longest?: number | null): TrimResult {
  const units = trimUnits(t);
  const problems: string[] = [];
  const looks: string[] = [];
  const attempt = <T,>(work: () => T): T | undefined => {
    try {
      return work();
    } catch (e) {
      problems.push((e as Error).message);
      return undefined;
    }
  };
  const optional = (text: string | undefined, what: string) => (text?.trim() ? attempt(() => trimLength(text, units, what)) : undefined);
  const joint = optional(t.joint, "Joint") ?? 0;
  const given = optional(t.longest, "Longest panel");
  const most = given || (longest === undefined ? fitsSheet(rules, units) : longest) || null;
  const basic = units === "in" ? 3.175 : 1;
  const fold = rules.fold;
  const [ends2, sides2] = [(fold?.left ?? 0) + (fold?.right ?? 0), (fold?.top ?? 0) + (fold?.bottom ?? 0)];

  const names = t.buildings.map((b) => b.name.trim());
  const prefixes = new Set<string>();
  const kept = t.buildings.map((b, i) => {
    if (names.indexOf(names[i]) !== i) problems.push(`Two buildings are called "${names[i]}".`);
    const initials = names[i].split(/\s+/).map((w) => w[0]?.toUpperCase() ?? "").join("");
    let prefix = b.prefix?.trim() || (t.buildings.length > 1 ? `${initials || i + 1}-` : "P-");
    while (prefixes.has(prefix.toLowerCase())) prefix = `${i + 1}${prefix}`;
    prefixes.add(prefix.toLowerCase());
    return { name: names[i], prefix, round: optional(b.round, `Rounding of ${names[i]}`) || basic, q: blank(), cuts: new Map<string, Omit<TrimSize, "id">>() };
  });
  const buildingOf = (name: string, what: string) => {
    const b = kept.find((k) => k.name === name.trim());
    if (!b) throw new Error(`${what}: there is no building "${name}".`);
    return b;
  };
  type Kept = (typeof kept)[number];
  const panel = (b: Kept, length: number, width: number, times: number, where: string) => {
    b.q.panels += times;
    b.q.coverage += length * width * times;
    b.q.edges += 2 * (length + width) * times;
    const cutLength = up(up(length + ends2, basic), b.round);
    const cutWidth = up(width + sides2, basic);
    const key = `${cutLength.toFixed(2)} ${cutWidth.toFixed(2)}`;
    const size = b.cuts.get(key) ?? b.cuts.set(key, { length, width, cutLength, cutWidth, count: 0, where: [] }).get(key)!;
    size.count += times;
    if (!size.where.includes(where)) size.where.push(where);
  };

  const profiles = new Map(t.profiles.map((p) => [p.name.trim(), p]));
  const runs: TrimRunOut[] = [];
  for (const r of t.runs) {
    if (!r.length.trim()) continue;
    const what = `Run "${r.name || "without a name"}" of ${r.building}`;
    attempt(() => {
      const b = buildingOf(r.building, what);
      const p = profiles.get(r.profile.trim());
      if (!p) throw new Error(`${what}: there is no profile "${r.profile}".`);
      if (!p.pieces.length) throw new Error(`Profile "${p.name}" has no pieces.`);
      const faces = p.pieces.map((q, i) => {
        const v = faceOf(q, units, `Profile "${p.name}", ${q.name || `piece ${i + 1}`}`);
        if (!(v > 0)) throw new Error(`Profile "${p.name}": give the visible legs of ${q.name || `piece ${i + 1}`}.`);
        return v;
      });
      const face = faces.reduce((s, v) => s + v, 0);
      const back = p.pieces.map((q) => (q.back?.trim() ? trimLength(q.back, units, `Profile "${p.name}", set back`) : 0));
      const deep = p.pieces.map((q, i) => (q.deep?.trim() ? trimLength(q.deep, units, `Profile "${p.name}", rearmost part`) : back[i + 1] ?? back[i]));
      const L = trimLength(r.length, units, what);
      if (!(L > 0)) throw new Error(`${what}: the length must be above zero.`);
      const times = r.times ?? 1;
      if (!(Number.isInteger(times) && times >= 1 && times <= 1000)) throw new Error(`${what}: "times" must be a whole number from 1.`);
      const ends: TrimEnd[] = [0, 1].map((i) => r.ends?.[i] || "end");
      if (ends.some((e) => !ENDS.includes(e))) throw new Error(`${what}: an end is one of ${ENDS.join(", ")}.`);
      const add = faces.map((_, i) => ends.map((e) => (e === "outside" ? -back[i] : e === "inside" ? deep[i] : 0)));
      let s: number[];
      if (r.pieces?.trim()) {
        const list = lengthList(r.pieces, units, what);
        const rests = list.filter((v) => v === null).length;
        const sum = list.reduce<number>((k, v) => k + (v ?? 0), 0);
        if (rests > 1) throw new Error(`${what}: only one panel can be "rest".`);
        if (!rests && Math.abs(sum - L) > 3.2) throw new Error(`${what}: the drawn panels don't add up to its length. Write "rest" for the one that takes what is left.`);
        s = list.map((v) => v ?? L - sum).map((v, i, all) => v - (joint / 2) * (Number(i > 0) + Number(i < all.length - 1)));
      } else {
        const longestEnd = (n: number) => (L - (n - 1) * joint) / n + Math.max(...add.map((a) => (n === 1 ? a[0] + a[1] : Math.max(a[0], a[1]))));
        let n = most ? Math.max(1, Math.ceil((L + joint) / (most + joint) - 1e-9)) : 1;
        while (most && n < 2000 && longestEnd(n) > most + 1e-6) n++;
        if (n >= 2000) throw new Error(`${what}: no panel of it fits into the longest length.`);
        s = Array<number>(n).fill((L - (n - 1) * joint) / n);
      }
      const n = s.length;
      const q = b.q;
      faces.forEach((width, i) => {
        const lengths = s.map((v, k) => v + (k === 0 ? add[i][0] : 0) + (k === n - 1 ? add[i][1] : 0));
        if (lengths.some((v) => v <= 0)) throw new Error(`${what}: a panel comes out without any length. Check its length, ends, drawn panels and set backs.`);
        if (r.pieces?.trim() && most && lengths.some((v) => v > most + 0.5)) looks.push(`${what}: a drawn panel is longer than the longest panel.`);
        for (const v of lengths) panel(b, v, width, times, r.name);
        const row = lengths.reduce((k, v) => k + v, 0);
        const above = i ? p.between?.[i - 1] || "joint" : null;
        const below = i < faces.length - 1 ? p.between?.[i] || "joint" : p.below ?? "free";
        q.outside += row * times * (Number(!above || above === "open") + Number(below === "open" || below === "free"));
      });
      q.length += L * times;
      if (p.height?.trim()) q.straight += L * trimLength(p.height, units, `Profile "${p.name}", height`) * times;
      for (let i = 0; i < faces.length - 1; i++) q[p.between?.[i] === "open" ? "open" : "horizontal"] += L * times;
      q.verticalNo += (n - 1) * times;
      q.vertical += (n - 1) * face * times;
      for (const e of ends) {
        if (e === "outside" || e === "inside" || e === "straight") {
          q[`${e}Ends`] += times;
          q[`${e}Mitres`] += (face / 2) * times;
        } else if (e === "butt") {
          q.buttEnds += times;
          q.verticalNo += 0.5 * times;
          q.vertical += (face / 2) * times;
        } else q.outside += face * times;
      }
      runs.push({ building: b.name, name: r.name, ref: r.ref ?? "", profile: p.name, length: L, ends, times, panels: s.map((v, k) => v + (k === 0 ? add[0][0] : 0) + (k === n - 1 ? add[0][1] : 0)), count: n * faces.length * times });
    });
  }
  for (const s of t.soffits ?? []) {
    if (!s.across.trim() && !s.deep.trim()) continue;
    const what = `Soffit "${s.name || "without a name"}" of ${s.building}`;
    attempt(() => {
      const b = buildingOf(s.building, what);
      const [A, D] = [s.across, s.deep].map((text) => lengthList(text, units, what).map((v) => { if (!v) throw new Error(`${what}: give every panel its size.`); return v; }));
      if (!A.length || !D.length) throw new Error(`${what}: give the sizes across and from front to back.`);
      const times = s.times ?? 1;
      if (!(Number.isInteger(times) && times >= 1 && times <= 1000)) throw new Error(`${what}: "times" must be a whole number from 1.`);
      for (const a of A) for (const d of D) { panel(b, a, d, times, s.name); b.q.soffits += a * d * times; }
      const sum = (all: number[]) => all.reduce((k, v) => k + v, 0);
      const [wide, deep] = [sum(A) + joint * (A.length - 1), sum(D) + joint * (D.length - 1)];
      const j = (side: (typeof SIDES_OF_SOFFIT)[number]) => Number(!!s.joined?.includes(side));
      b.q.horizontal += wide * (D.length - 1 + j("front") + j("back")) * times;
      const up_ = A.length - 1 + j("left") + j("right");
      b.q.vertical += deep * up_ * times;
      b.q.verticalNo += up_ * times;
      b.q.outside += (sum(A) * (2 - j("front") - j("back")) + sum(D) * (2 - j("left") - j("right"))) * times;
    });
  }
  for (const b of kept) {
    const needs = t.runs.some((r) => r.building.trim() === b.name && profiles.get(r.profile.trim())?.below === "soffit");
    if (needs && !(t.soffits ?? []).some((s) => s.building.trim() === b.name)) looks.push(`${b.name}: a soffit joins under a profile, but no soffit is typed in.`);
  }

  const [perLength, perArea] = units === "in" ? [MM_PER_FOOT, MM_PER_FOOT ** 2] : [1000, 1e6];
  const LENGTHS = ["length", "horizontal", "open", "vertical", "outsideMitres", "insideMitres", "straightMitres", "edges", "outside"] as const;
  const buildings = kept.map((b): TrimBuilding => {
    const sizes = [...b.cuts.values()].sort((a, c) => c.cutWidth - a.cutWidth || c.cutLength - a.cutLength).map((s, i) => ({ id: `${b.prefix}${i + 1}`, ...s }));
    const q = { ...b.q, sizes: sizes.length };
    for (const k of LENGTHS) q[k] /= perLength;
    for (const k of ["coverage", "soffits", "straight"] as const) q[k] /= perArea;
    return { name: b.name, prefix: b.prefix, totals: q, sizes };
  });
  return { units, joint, longest: most, buildings, runs, problems: [...new Set(problems)], looks: [...new Set(looks)] };
}

/** All buildings together. Sizes are counted per building, as the numbers are. */
export function addTotals(all: TrimTotals[]): TrimTotals {
  const out = blank();
  for (const t of all) for (const k of Object.keys(out) as (keyof TrimTotals)[]) out[k] += t[k];
  return out;
}
