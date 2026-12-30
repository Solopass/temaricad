// Lengths measured on site, in a panel job. A wall is never quite what is drawn, so the drawn panels don't fill it, or don't fit.
//
// Which panels take up the difference is a decision: it changes how the wall looks, and which panels can't be cut yet. So the
// program works out what each way would give and suggests one, and nothing changes before a person has chosen. After that every
// measured row has to add up again; where it can't, the measurements contradict each other, and that is said too.
//
// Differences count, not totals: a row that is 1/16" off on the sheet by rounding stays so.
import { type SiteSize, type SiteTaker, MAX_SITE, roomOn, samePanel } from "../kernel/cutFixes";
import { POINT_MM } from "../kernel/sheetPage";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import { parseLength } from "../kernel/units";
import type { CutList, CutPiece } from "./cutList";
import { isRect } from "./cutList";
import { wallWords } from "./wallLists";
import { type Span, type SpanPlace, type SpanRow, placeOfSpan, sizeBefore, spanAt, spansOf } from "./siteSpans";

/** A length that can be measured, with the number it has on paper. */
export interface NumberedSpan extends Span {
  no: number;
}
export interface SpanNumber extends SpanPlace {
  no: number;
}
export const siteName = (no: number) => `S-${no}`;

/** Numbers for all of them. Those that were given before stay, as people write on the printed page. */
export function numberedSpans(spans: Span[], known: SpanNumber[]): NumberedSpan[] {
  const had = new Map<Span, number>();
  const used = new Set<number>();
  for (const k of known) {
    const s = spanAt(spans, k);
    if (s && !had.has(s) && !used.has(k.no)) {
      had.set(s, k.no);
      used.add(k.no);
    }
  }
  let last = Math.max(0, ...known.map((k) => k.no));
  return spans.map((s) => ({ ...s, no: had.get(s) ?? ++last })).sort((a, b) => a.no - b.no);
}
/** For job.json. Numbers whose place is gone stay in there, so that nothing else gets them. */
export const spanNumbers = (spans: NumberedSpan[], known: SpanNumber[] = []): SpanNumber[] => [...known.filter((k) => !spans.some((s) => s.no === k.no)).map(({ no, ...p }) => ({ no, ...placeOfSpan(p) })), ...spans.map((s) => ({ no: s.no, ...placeOfSpan(s) }))].sort((a, b) => a.no - b.no);

/** One way to share out a difference, and what comes of it. */
export interface SiteOption {
  who: SiteTaker;
  /** How much larger each panel gets, mm. */
  moves: Map<string, number>;
  /** How much wider each joint gets, mm. */
  joint: number;
}
export interface SiteResult {
  site: SiteSize;
  /** Missing when the place is not on the sheets any more. */
  span?: NumberedSpan;
  /** By how much the wall is larger than drawn, mm. */
  off: number;
  /** What is still to be shared out after the other measurements, mm. For an opening: what the panels beside it have to give. */
  rest: number;
  /**
   * `fits`: nothing to share out. `open`: someone has to choose. `done`: shared out as chosen. `against`: it can't add up with
   * the other measurements, or the choice can't be carried out. `lost`: no such place on the sheets.
   */
  state: "fits" | "open" | "done" | "against" | "lost";
  options: SiteOption[];
  suggest?: SiteOption;
  /** Why it is `against`. */
  why?: string;
}
export interface SiteSettled {
  results: SiteResult[];
  /** The measurements with what comes of them, to save. */
  sites: SiteSize[];
  /** Panels whose joints were in line with those of a panel that changed, and are not any more. */
  beside: { key: string; of: string; by: number; side: "width" | "height" }[];
  /** Panels with a notch or a slant that changed. */
  cutOut: string[];
}

/** A tape shows no less than this, mm. */
export const TAPE = 1.6;
/** Panels in line may be off by no more than this, mm: 0.03" in the usual specification for these panels. */
const IN_LINE = 0.8;
const NOTHING = 0.05;

interface Settling {
  units: SheetUnits;
  pieces: Map<string, CutPiece>;
  /** Mm for a point of the page. */
  K: Map<number, number>;
  joint: number;
  /** Whether a panel of this visible size can still be cut from a full sheet. Null when nobody gave the size of one. */
  fits: (p: CutPiece, width: number, height: number) => boolean | null;
}
type Lists = Pick<CutList, "pieces" | "areas" | "scales" | "joint" | "units" | "stock" | "fold">[];
function settling(lists: Lists): Settling {
  const pieces = new Map(lists.flatMap((l) => l.pieces.filter((p) => !p.out).map((p) => [p.key, p] as const)));
  const of = new Map(lists.flatMap((l) => l.pieces.map((p) => [p.key, l] as const)));
  return {
    units: lists[0].units,
    pieces,
    K: new Map(lists.flatMap((l) => l.scales.map((s) => [s.page, s.scale * POINT_MM] as const))),
    joint: Math.max(0, ...lists.map((l) => l.joint)),
    fits: (p, width, height) => {
      const l = of.get(p.key);
      if (!l?.stock) return null;
      const [w, h] = [width + (l.fold ? l.fold.left + l.fold.right : 0), height + (l.fold ? l.fold.top + l.fold.bottom : 0)];
      const room = roomOn(l.stock);
      const [a, b] = [room.width + 0.01, room.height + 0.01];
      return (w <= a && h <= b) || (l.stock.turn !== false && w <= b && h <= a);
    },
  };
}

/** Equal parts in sixteenths or millimeters, the first ones a step larger, that add up exactly. */
export function shares(all: number, n: number, units: SheetUnits): number[] {
  const step = units === "in" ? 25.4 / 16 : 1;
  const steps = Math.trunc(all / step + Math.sign(all) * 1e-6);
  const each = Math.trunc(steps / n);
  const more = Math.abs(steps - each * n);
  const out = Array.from({ length: n }, (_, i) => (each + (i < more ? Math.sign(all) : 0)) * step);
  out[0] += all - steps * step;
  return out;
}

const isWhole = (s: Span) => !s.opening && s.rows.some((r) => r.gaps.length > 0);
const crosses = (r: SpanRow, s: Span) => s.rows.some((q) => Math.min(q.hi, r.hi) - Math.max(q.lo, r.lo) > 0.2);
const near = (a: number, b: number) => Math.abs(a - b) < 1.6;

/** Works out what comes of every measurement. `lists` are those of all colors; what earlier measurements changed in them doesn't matter. */
export function settleSites(spans: NumberedSpan[], sites: SiteSize[], lists: Lists): SiteSettled {
  const c = settling(lists);
  const results = sites.map((site): SiteResult => {
    const span = spanAt(spans, site) as NumberedSpan | undefined;
    const off = span ? site.measured - (site.instead ?? span.drawn) : 0;
    return { site, ...(span ? { span } : {}), off, rest: 0, state: span ? "open" : "lost", options: [] };
  });
  const beside: SiteSettled["beside"] = [];
  const total = { width: new Map<string, number>(), height: new Map<string, number>() };
  for (const side of ["width", "height"] as const) {
    const mine = results.filter((r) => r.span && r.span.side === side);
    const by = total[side];
    const move = (moves: Map<string, number>) => { for (const [k, v] of moves) by.set(k, (by.get(k) ?? 0) + v); };
    const parts = mine.filter((r) => !r.span!.opening && !isWhole(r.span!));
    /** Panels that a measurement of their own part of the wall decides about. */
    const settled = new Set(parts.flatMap((r) => r.span!.rows.flatMap((q) => q.keys)));
    /** How much larger the openings in a row are. Those nobody measured are as drawn. */
    const openings = (r: SpanRow, page: number) => r.gaps.reduce((sum, g) => sum + (mine.find((m) => m.span!.opening && m.span!.page === page && near(m.span!.from, g.from) && near(m.span!.to, g.to) && crosses(r, m.span!) && m.site.who !== "joints")?.off ?? 0), 0);
    /** How much larger a row has become: its panels, and the joints of its parts. */
    const inRow = (r: SpanRow, own?: SiteResult) => r.keys.reduce((sum, k) => sum + (by.get(k) ?? 0), 0) + parts.reduce((sum, m) => sum + (m !== own && m.state === "done" && m.site.who === "joints" && m.span!.rows.some((q) => q.keys.length < r.keys.length && crosses(r, m.span!) && q.keys.every((k) => r.keys.includes(k))) ? m.rest : 0), 0);
    const order = (r: SiteResult) => (r.span!.opening ? 0 : isWhole(r.span!) ? 2 : 1);
    const long = (r: SiteResult) => r.span!.to - r.span!.from;
    // Openings first and the whole wall last, so that what is left for the larger one is known.
    for (const r of [...mine].sort((a, b) => order(a) - order(b) || long(a) - long(b))) {
      const span = r.span!;
      const { opening } = span;
      const rows = span.rows.map((row) => ({ row, left: opening ? -r.off : r.off - inRow(row, r) - openings(row, span.page) }));
      r.rest = rows.reduce((a, q) => (Math.abs(q.left) > Math.abs(a) ? q.left : a), 0);
      const free = (k: string) => (isWhole(span) || opening ? !settled.has(k) : true);
      if (opening && span.rows.every((q) => !q.keys.some(free))) {
        // Both neighbors are measured themselves, so nothing is left to choose.
        r.state = "fits";
        continue;
      }
      r.options = optionsOf(c, span, rows, free);
      r.suggest = suggestOf(c, span, r.options, r.rest);
      if (Math.abs(r.rest) <= TAPE) r.state = "fits";
      else if (r.site.who === undefined) {
        if (!r.options.length) Object.assign(r, { state: "against", why: "every panel in it has a measured size of its own" });
      } else {
        const got = shareOut(c, span, rows, r.site.who, free);
        if (typeof got === "string") Object.assign(r, { state: "against", why: got });
        else {
          r.state = "done";
          move(got.moves);
          r.options = [got, ...r.options.filter((o) => String(o.who) !== String(got.who))];
        }
      }
    }
    // Everything together: a panel can stand in several rows that were measured.
    for (const r of mine) {
      if (r.span!.opening || (r.state !== "fits" && r.state !== "done")) continue;
      const mostly = r.site.who === "joints" && r.state === "done" ? r.rest : 0;
      const wrong = r.span!.rows.map((row) => r.off - inRow(row, r) - openings(row, r.span!.page) - mostly).reduce((a, v) => (Math.abs(v) > Math.abs(a) ? v : a), 0);
      if (Math.abs(wrong) > (r.state === "fits" || mostly ? TAPE + NOTHING : NOTHING)) Object.assign(r, { state: "against", why: `with the other measurements it comes out ${lengthText(Math.abs(wrong), c.units)} ${wrong > 0 ? "too short" : "too long"}` });
    }
    // Joints of the next row that were in line.
    for (const [key, v] of by) {
      if (Math.abs(v) < NOTHING) continue;
      const p = c.pieces.get(key)!;
      const reach = (c.joint + 25) / c.K.get(p.page)!;
      const [lo, hi, a, b] = side === "width" ? (["minX", "maxX", "minY", "maxY"] as const) : (["minY", "maxY", "minX", "maxX"] as const);
      for (const q of c.pieces.values()) {
        if (q === p || q.page !== p.page || q.angle) continue;
        const apart = Math.max(q.box[a] - p.box[b], p.box[a] - q.box[b]);
        if (apart < -0.5 || apart > reach) continue;
        const [x, y] = [Math.abs(q.box[lo] - p.box[lo]) < 0.8, Math.abs(q.box[hi] - p.box[hi]) < 0.8];
        const d = v - (by.get(q.key) ?? 0);
        if ((x || y) && Math.abs(d) > IN_LINE && !beside.some((t) => t.side === side && ((t.key === q.key && t.of === key) || (t.key === key && t.of === q.key)))) beside.push({ key: q.key, of: key, by: Math.abs(d), side });
      }
    }
  }
  const out = results.map((r): SiteSize => {
    // It can be about panels of another color, in a list of its own.
    if (r.state === "lost" && !r.site.moves?.some(([k]) => [...c.pieces.keys()].some((q) => samePanel(q, k)))) return r.site;
    const { moves: _m, ...s } = r.site;
    const got = r.state === "done" && r.options.length ? [...r.options[0].moves].filter(([, v]) => Math.abs(v) >= NOTHING).map(([k, v]): [string, number] => [k, +v.toFixed(4)]) : [];
    return { ...s, ...(got.length ? { moves: got } : {}) };
  });
  const changed = new Set([...total.width, ...total.height].filter(([, v]) => Math.abs(v) >= NOTHING).map(([k]) => k));
  return { results: results.map((r, i) => ({ ...r, site: out[i] })), sites: out, beside, cutOut: [...changed].filter((k) => !isRect(c.pieces.get(k)!)) };
}

/** Shares it out one way. In words why that can't be done. */
function shareOut(c: Settling, span: Span, rows: { row: SpanRow; left: number }[], who: SiteTaker, free: (k: string) => boolean): SiteOption | string {
  const moves = new Map<string, number>();
  if (who === "joints") {
    if (span.opening) {
      const joint = rows[0].left / 2;
      if (c.joint + joint < 0.25 * c.joint) return "the joints are too narrow for it";
      return { who, moves, joint };
    }
    const most = rows.map(({ row, left }) => (row.joints ? left / row.joints : Infinity)).reduce((a, v) => (Math.abs(v) > Math.abs(a) ? v : a), 0);
    if (!Number.isFinite(most)) return "it has no joint that could take it";
    if (c.joint + most < 0.25 * c.joint) return "the joints are too narrow for it";
    return { who, moves, joint: most };
  }
  const i = span.side === "width" ? 0 : 1;
  for (const { row, left } of rows) {
    const rest = left - row.keys.reduce((s, k) => s + (moves.get(k) ?? 0), 0);
    if (Math.abs(rest) < NOTHING) continue;
    const could = row.keys.filter(free);
    const named = typeof who === "string" ? null : row.keys.filter((k) => who.some((w) => samePanel(w, k)));
    const ends = who === "first" ? [row.keys[0]] : who === "last" ? [row.keys.at(-1)!] : who === "both" ? [row.keys[0], row.keys.at(-1)!] : (named ?? could);
    const takers = [...new Set(ends)].filter((k) => could.includes(k) && !moves.has(k));
    // Named panels stand in some rows only. The others need one of their own.
    if (!takers.length) return named && !named.length ? "one of its rows has none of the panels that were chosen" : "the panels that were chosen have a measured size of their own";
    shares(rest, takers.length, c.units).forEach((v, k) => moves.set(takers[k], v));
  }
  for (const [k, v] of moves) if (sizeBefore(c.pieces.get(k)!)[i] + v < 25) return "nothing would be left of a panel";
  return { who, moves, joint: 0 };
}

function optionsOf(c: Settling, span: Span, rows: { row: SpanRow; left: number }[], free: (k: string) => boolean): SiteOption[] {
  const one = span.rows.every((r) => r.keys.length === 1);
  const whos: SiteTaker[] = one ? ["last"] : ["first", "last", "both", ...(span.opening || isWhole(span) ? [] : (["all"] as const)), "joints"];
  const out: SiteOption[] = [];
  for (const who of whos) {
    if (who === "joints" && isWhole(span)) continue;
    const o = shareOut(c, span, rows, who, free);
    if (typeof o === "string") continue;
    // Two panels in a row: both ends and all are the same thing.
    const same = (q: SiteOption) => who !== "joints" && q.who !== "joints" && q.moves.size === o.moves.size && [...o.moves].every(([k, v]) => Math.abs((q.moves.get(k) ?? 1e9) - v) < NOTHING);
    if (!out.some(same)) out.push(o);
  }
  return out;
}

/**
 * The way that shows least. Joints, when each one changes by less than panels in line may be off. Else the panel at the end
 * that is cut to size there anyway; both ends when they are alike, so that the wall stays even; and of a height the top, which
 * mostly ends below a cap. Never a panel that then fits on no full sheet, when there is another way.
 */
function suggestOf(c: Settling, span: Span, options: SiteOption[], rest: number): SiteOption | undefined {
  if (Math.abs(rest) <= TAPE) return undefined;
  const by = (who: SiteTaker) => options.find((o) => o.who === who);
  const i = span.side === "width" ? 0 : 1;
  const tooLarge = (o: SiteOption) => [...o.moves].some(([k, v]) => { const p = c.pieces.get(k)!; const s = sizeBefore(p); const was = c.fits(p, s[0], s[1]); return was === true && c.fits(p, i ? s[0] : s[0] + v, i ? s[1] + v : s[1]) === false; });
  const joints = by("joints");
  if (joints && Math.abs(joints.joint) <= IN_LINE) return joints;
  const ends = span.rows.map((r) => [r.keys[0], r.keys.at(-1)!].map((k) => sizeBefore(c.pieces.get(k)!)[i]));
  const even = ends.every(([a, b]) => Math.abs(a - b) < 1);
  const usual = (() => { const n = new Map<number, number>(); for (const r of span.rows) for (const k of r.keys) { const v = Math.round(sizeBefore(c.pieces.get(k)!)[i]); n.set(v, (n.get(v) ?? 0) + 1); } return [...n].sort((a, b) => b[1] - a[1])[0][0]; })();
  const odd = (e: 0 | 1) => ends.every((q) => Math.abs(q[e] - usual) > 1);
  const want: SiteTaker[] = span.opening ? ["both"] : even && i === 0 ? ["both"] : odd(1) && !odd(0) ? ["last"] : odd(0) && !odd(1) ? ["first"] : i ? ["last"] : ["both"];
  const order = [...want, "both", "last", "first", "all"].flatMap((w) => by(w as SiteTaker) ?? []);
  return order.find((o) => !tooLarge(o)) ?? order[0] ?? joints;
}

// ---- What people type ----

const WORDS: [RegExp, SiteTaker][] = [[/^(?:left|bottom|lower)(?: end)?$/, "first"], [/^(?:right|top|upper)(?: end)?$/, "last"], [/^both(?: ends)?$/, "both"], [/^all(?: panels)?$/, "all"], [/^(?:the )?joints?$/, "joints"]];
/** What a way to share out is called, by the direction. */
export const takerWords = (who: SiteTaker, s: Pick<Span, "side" | "opening">): string =>
  who === "joints" ? "joints" : typeof who !== "string" ? "" : who === "all" || who === "both" ? who : s.side === "width" ? (who === "first" ? "left" : "right") : who === "first" ? "bottom" : "top";
/** Two lengths of a size as people write it: 40' 3 1/4" or 482 1/4, inches or millimeters by the sheet. */
function lengthOf(typed: string, units: SheetUnits): number {
  try {
    const v = parseLength(typed.trim(), units === "in" ? "architectural" : "mm");
    if (v > 0) return v;
  } catch {
    // Told below.
  }
  throw new Error(`"${typed.trim()}" is not a length. Type it like ${units === "in" ? `40' 3 1/4" or 483 1/4` : "12280"}.`);
}
export interface SiteTyped {
  /** `S-3 = 40' 3 1/4"; S-4 = 483 1/4 for 483; S-5 = none`. */
  measured?: string;
  /** `S-3 = right; S-4 = P-12, P-14; S-5 = ask`. */
  take?: string;
}
const each = (typed: string | undefined, what: string, how: string): [number, string][] =>
  (typed ?? "").split(";").map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^s\s*-?\s*(\d+)\s*[=:]\s*(.+)$/is.exec(s);
    if (!m) throw new Error(`"${s}" can't be read as ${what}. Type it like ${how}, with ; between several.`);
    return [Number(m[1]), m[2].trim()];
  });
/** Puts what was typed into the measurements. `marks` are the panels by the numbers people know them by. Throws with what is wrong. */
export function typeSites(typed: SiteTyped, spans: NumberedSpan[], had: SiteSize[], units: SheetUnits, marks: { key: string; id: string }[]): SiteSize[] {
  let out = [...had];
  const at = (no: number) => spans.find((s) => s.no === no);
  for (const [no, text] of each(typed.measured, "a measured length", units === "in" ? `S-3 = 40' 3 1/4"` : "S-3 = 12280")) {
    if (/^none$/i.test(text)) {
      if (!out.some((s) => s.no === no)) throw new Error(`Nothing was measured for ${siteName(no)}, so there is nothing to take back.`);
      out = out.filter((s) => s.no !== no);
      continue;
    }
    const span = at(no);
    if (!span) throw new Error(`There is no ${siteName(no)} on these sheets. The numbers are on "${MEASURE_FILE}".`);
    const [a, b] = text.split(/\s+(?:for|instead of)\s+/i);
    const [measured, instead] = [lengthOf(a, units), b === undefined ? undefined : lengthOf(b, units)];
    checkSite(span, measured, instead, units);
    out = [...out.filter((s) => s.no !== no), siteOf(span, measured, instead, out.find((s) => s.no === no)?.who)];
  }
  for (const [no, text] of each(typed.take, "who takes a difference up", "S-3 = right")) {
    const site = out.find((s) => s.no === no);
    if (!site) throw new Error(`Type first what was measured for ${siteName(no)}.`);
    const { who: _w, moves: _m, ...rest } = site;
    let who: SiteTaker | undefined;
    if (!/^(?:ask|open)$/i.test(text)) {
      const word = WORDS.find(([re]) => re.test(text.toLowerCase()));
      const wrong = word && (site.side === "width" ? /^(?:top|bottom|upper|lower)/i : /^(?:left|right)/i).test(text);
      if (wrong) throw new Error(`${siteName(no)} is a ${site.side}, so "${text}" is not one of its ends. It has ${site.side === "width" ? "left and right" : "bottom and top"}.`);
      if (word) who = word[1];
      else {
        const span = at(no);
        const inIt = new Set(span?.rows.flatMap((r) => r.keys));
        who = text.split(",").map((t) => t.trim()).filter(Boolean).flatMap((t) => {
          const those = marks.filter((m) => m.id.toLowerCase() === t.toLowerCase() && inIt.has(m.key)).map((m) => m.key);
          if (!those.length) throw new Error(`"${t}" is no panel in ${siteName(no)}. Type ${site.side === "width" ? "left, right" : "bottom, top"}, both, all, joints, or numbers of panels in it.`);
          return those;
        });
      }
    }
    out = out.map((s) => (s === site ? { ...rest, ...(who ? { who } : {}) } : s));
  }
  return out.sort((a, b) => a.no - b.no);
}
/** Throws where a measurement can't be meant for this place. */
export function checkSite(span: NumberedSpan, measured: number, instead: number | undefined, units: SheetUnits): void {
  const off = measured - (instead ?? span.drawn);
  if (Math.abs(off) > Math.min(MAX_SITE, 0.25 * span.drawn)) throw new Error(`${siteName(span.no)} is ${lengthText(instead ?? span.drawn, units)} on the drawing, and ${lengthText(measured, units)} was typed. That is too far off to be the same length. Look at the number and at the place.`);
}
export const siteOf = (span: NumberedSpan, measured: number, instead?: number, who?: SiteTaker): SiteSize => ({ no: span.no, ...placeOfSpan(span), measured, ...(instead === undefined ? {} : { instead }), ...(who ? { who } : {}) });

export const MEASURE_FILE = "What to measure on site.pdf";
/** All lengths of the lists with their numbers, and the measurements that were made worked out. */
export function sitesOf(lists: Lists, known: SpanNumber[], sites: SiteSize[], typed?: SiteTyped, marks: { key: string; id: string }[] = []): SiteSettled & { spans: NumberedSpan[] } {
  // A measurement has its own number and place, also in a drawing without a job.
  const all = spansOf(lists);
  const own = sites.filter((s) => !known.some((k) => k.no === s.no));
  // Without a job the others keep the numbers they have without any measurement.
  const others = known.length ? [] : numberedSpans(all, []).filter((s) => !own.some((q) => q.no === s.no));
  const spans = numberedSpans(all, [...known, ...own, ...others]);
  const now = typed?.measured || typed?.take ? typeSites(typed, spans, sites, lists[0].units, marks) : sites;
  return { spans, ...settleSites(spans, now, lists) };
}

// ---- In words ----

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const listed = (all: string[], most = 8) => (all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);

/** What it is, such as "width of 5 panels, P-1 to P-5". */
export function spanWords(s: Span, call: (key: string) => string): string {
  const [first, last] = [s.rows[0].keys[0], s.rows[0].keys.at(-1)!].map(call);
  if (s.opening) return s.side === "width" ? `width of the opening between ${first} and ${last}` : `height of the opening between ${first} below and ${last} above`;
  const [least, most] = [Math.min(...s.rows.map((r) => r.keys.length)), Math.max(...s.rows.map((r) => r.keys.length))];
  const many = least === most ? n(most, "panel") : `${least} to ${most} panels`;
  const rows = s.rows.length > 1 ? ` in ${s.rows.length} ${s.side === "width" ? "rows" : "columns"}` : "";
  const inside = isWhole(s) ? ", with the openings in it" : "";
  return `${s.side === "width" ? "width" : "height"} of ${many}${rows}${most > 1 ? `, ${s.rows.length > 1 ? "the first " : ""}from ${first} to ${last}` : ` (${listed([...new Set(s.rows.flatMap((r) => r.keys).map(call))], 4)})`}${inside}`;
}
/** What one way does, with its sizes: `right: P-5 gets 30 1/4" instead of 30"`. */
export function optionWords(o: SiteOption, s: Span, lists: Lists, call: (key: string) => string): string {
  const { units } = lists[0];
  const say = (mm: number) => lengthText(mm, units);
  const name = typeof o.who === "string" ? takerWords(o.who, s) : listed([...new Set(o.who.map(call))]);
  if (o.who === "joints") return s.opening ? `joints: no panel changes, and the space on each side of the opening gets ${say(Math.abs(o.joint))} ${o.joint < 0 ? "narrower" : "wider"}` : `joints: no panel changes, and each joint gets up to ${say(Math.round(Math.abs(o.joint) * 100) / 100)} ${o.joint < 0 ? "narrower" : "wider"}`;
  const i = s.side === "width" ? 0 : 1;
  const all = new Map<string, number>();
  for (const [k, v] of o.moves) {
    const p = lists.flatMap((l) => l.pieces).find((q) => q.key === k)!;
    const was = sizeBefore(p)[i];
    const line = `${call(k)} ${say(was + v)} instead of ${say(was)}`;
    all.set(line, (all.get(line) ?? 0) + 1);
  }
  return `${name}: ${listed([...all].map(([line, k]) => (k > 1 ? `${k} times ${line}` : line)), 5)}`;
}
/** The ends of the question that only a choice settles. */
export const TAKE_ASK = "Which panels take up the difference?";
export const AGAIN_ASK = "Please measure it again.";
/** Large enough for a mistake with the tape. */
const LOT = 50;

export interface SiteItem {
  ask: boolean;
  text: string;
  /** Panels that the answer could change. */
  holds: string[];
  span?: NumberedSpan;
}
/** Everything about the measurements that someone has to decide or look at. */
export function siteItems(settled: SiteSettled, lists: Lists, call: (key: string) => string): SiteItem[] {
  const { units } = lists[0];
  const say = (mm: number) => lengthText(mm, units);
  const out: SiteItem[] = [];
  for (const r of settled.results) {
    const { site, span } = r;
    if (!span) {
      out.push({ ask: false, holds: [], text: `${siteName(site.no)}, measured ${say(site.measured)}, was on page ${site.page}, and there is no such row among the panels of this list. It changes no panel here. Look what it was for, and take it back when it is over.` });
      continue;
    }
    if (r.state !== "open" && r.state !== "against") continue;
    const holds = [...new Set(span.rows.flatMap((q) => q.keys))];
    const where = `${span.wall ? `${wallWords(span.wall)}, ` : ""}${siteName(site.no)}: the ${spanWords(span, call)}, is ${say(site.measured)} on site and ${say(site.instead ?? span.drawn)} on the drawing.`;
    if (r.state === "against") {
      out.push({ ask: true, span, holds, text: `${where} That does not work: ${r.why}. ${AGAIN_ASK} If the length is right, choose again which panels take up the difference.` });
      continue;
    }
    const left = Math.abs(Math.abs(r.rest) - Math.abs(r.off)) > TAPE ? ` After the other measurements ${say(Math.abs(r.rest))} ${r.rest > 0 ? "is left to fill" : "is too much"}.` : "";
    const lot = Math.abs(r.off) > LOT ? " That is a lot, so measure it again first." : "";
    const others = r.options.filter((o) => o !== r.suggest).map((o) => optionWords(o, span, lists, call));
    out.push({ ask: true, span, holds, text: `${where}${lot}${left} ${TAKE_ASK}${r.suggest ? ` I suggest ${optionWords(r.suggest, span, lists, call)}.` : ""}${others.length ? ` Other ways: ${others.join("; ")}.` : ""} Until someone decides, the drawn sizes are in the list.` });
  }
  if (settled.beside.length) {
    const pairs = settled.beside.map((b) => `${call(b.of)} beside ${call(b.key)}, by ${say(Math.round(b.by * 100) / 100)}`);
    out.push({ ask: false, holds: [...new Set(settled.beside.flatMap((b) => [b.key, b.of]))], text: `After the measured sizes, joints that are drawn in one line are not in line any more: ${listed([...new Set(pairs)], 6)}. Measure the row next to it as well, or decide that it may stay.` });
  }
  if (settled.cutOut.length) out.push({ ask: false, holds: settled.cutOut, text: `${listed([...new Set(settled.cutOut.map(call))])} ${settled.cutOut.length === 1 ? "has" : "have"} a notch or a slanted edge and another size by the measurements. A notch kept its size and its distance from the nearer edge. Compare it with what is there on site.` });
  return out;
}
/** What became of a measurement, in a few words. */
export function resultWords(r: SiteResult, lists: Lists, call: (key: string) => string): string {
  if (r.state === "lost") return "not on the sheets any more";
  if (r.state === "fits") return Math.abs(r.off) <= TAPE ? "as drawn, nothing changes" : r.span!.opening ? "the panels beside it are measured themselves" : "the other measurements take it up";
  if (r.state === "open") return "nobody has decided which panels take it up";
  if (r.state === "against") return `does not work: ${r.why}`;
  return optionWords(r.options[0], r.span!, lists, call);
}
