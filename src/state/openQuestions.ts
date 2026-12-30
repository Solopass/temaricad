// Which panels of a job wait for an answer. Every question names the panels that its answer could change (`holds`), so one open
// question no longer keeps back the whole job, and an answer sets exactly those free.
//
// What can't be told holds every panel: a panel that a question could change must never look finished. And no open question
// doesn't mean that a panel is right. A person releases panels; the program never does. What was released is kept by number and
// size, so a later run can say when a released panel is no longer what it was.
import type { Box } from "../kernel/colorFaces";
import { lengthText } from "../kernel/readPanels";
import type { CutList, CutSize } from "./cutList";
import type { Finding } from "./firstCheck";

/** What an item of a job says about panels. */
export interface Holding {
  no: number;
  ask: boolean;
  /** The panels that its answer could change, by their keys. */
  holds: string[];
  /** The wait for an approver's answer: no tick and no question settles it. */
  approval?: true;
}
export interface HeldPanel {
  key: string;
  page: number;
  box: Box;
}
export interface PanelState {
  /** Numbers of the questions, and of the things to look at, that it waits for. */
  waits: number[];
  released?: true;
}
export type StateName = "released" | "open" | "waiting";
/** In the order they are shown in. */
export const STATES: { name: StateName; words: string; color: string }[] = [
  { name: "released", words: "Released by you", color: "#2f6fde" },
  { name: "open", words: "No open question", color: "#35a853" },
  { name: "waiting", words: "Waiting for an answer", color: "#ff9f1c" },
];
/** A panel that nothing is known about waits. */
export const stateName = (s: PanelState | undefined): StateName => (!s || s.waits.length ? "waiting" : s.released ? "released" : "open");

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const some = (all: string[], most = 12) => (all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.join(", "));
const byMark = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** The panels that the answer to a finding of the first check could change. Its colors are for state/panelJob, which knows them. */
export function reachOf<P extends HeldPanel>(f: Pick<Finding, "holds" | "ask" | "places">, panels: P[]): P[] {
  const reach = f.holds ?? (f.ask ? "all" : "none");
  if (reach === "none") return [];
  if (reach === "all" || reach === "color") return panels;
  if (typeof reach === "object") return panels.filter((p) => reach.pages.includes(p.page));
  const over = (a: Box, b: Box, x: boolean) => (x ? a.minX < b.maxX && a.maxX > b.minX : a.minY < b.maxY && a.maxY > b.minY);
  // A size often stands far from the panels it is for, so it is about all that lie between its ends, above or below.
  return panels.filter((p) => f.places.some((q) => q.page === p.page && (reach === "high" || over(p.box, q.box, true)) && (reach === "wide" || over(p.box, q.box, false))));
}

/** The state of every panel, before anything is released. */
export function statesOf(items: Holding[], keys: string[]): Map<string, PanelState> {
  const out = new Map(keys.map((k) => [k, { waits: [] } as PanelState]));
  for (const q of items) for (const k of new Set(q.holds)) out.get(k)?.waits.push(q.no);
  return out;
}

/** Panels that a person released for cutting, as job.json keeps them, by color. */
export interface Released {
  panel: string;
  /** Of the visible face and of what is cut, mm, and the face of one, mm². */
  width: number;
  height: number;
  cutWidth: number;
  cutHeight: number;
  face: number;
  /** The folded edges in words: two ways to fold can have one cut size. */
  fold: string;
  /** How many of them. */
  count: number;
}
/** How many panels of one number are in each state. */
export interface SizeState {
  id: string;
  count: number;
  released: number;
  open: number;
  waiting: number;
  /** What the waiting ones wait for. */
  waits: number[];
}
export interface ColorState {
  sizes: SizeState[];
  /** Released panels that are not what they were. They must not be cut as they are. */
  recalled: string[];
}
const asReleased = (s: CutSize, fold: string, count: number): Released => ({ panel: s.id, width: +s.width.toFixed(2), height: +s.height.toFixed(2), cutWidth: +s.cutWidth.toFixed(2), cutHeight: +s.cutHeight.toFixed(2), face: Math.round(s.face), fold, count });

/** Marks the released panels in `states`, and says which released ones have changed since. */
export function withReleased(list: CutList, fold: string, states: Map<string, PanelState>, released: Released[]): ColorState {
  const recalled: string[] = [];
  const say = (w: number, h: number) => `${lengthText(w, list.units)} x ${lengthText(h, list.units)}`;
  const sizes = list.sizes.map((s): SizeState => {
    const mine = list.pieces.filter((p) => !p.out && p.id === s.id).map((p) => states.get(p.key)!);
    const free = mine.filter((q) => !q.waits.length);
    const waits = [...new Set(mine.flatMap((q) => q.waits))].sort((a, b) => a - b);
    const was = released.find((r) => r.panel === s.id);
    let of = 0;
    if (was) {
      const now = asReleased(s, fold, 0);
      const same = (["width", "height", "cutWidth", "cutHeight"] as const).every((k) => Math.abs(was[k] - now[k]) < 0.1) && Math.abs(was.face - now.face) < 600;
      if (!same) recalled.push(`${s.id} was released as ${say(was.width, was.height)}, cut ${say(was.cutWidth, was.cutHeight)}. Now it is ${say(s.width, s.height)}, cut ${say(s.cutWidth, s.cutHeight)}${Math.abs(was.width - now.width) + Math.abs(was.height - now.height) < 0.2 && Math.abs(was.face - now.face) >= 600 ? ", with another notch or slant" : ""}.`);
      else if (was.fold !== fold) recalled.push(`${s.id} was released with folded edges ${was.fold}. Now they are ${fold}.`);
      else {
        of = Math.min(was.count, free.length);
        if (was.count > mine.length) recalled.push(`${was.count} of ${s.id} were released, and only ${mine.length} ${mine.length === 1 ? "is" : "are"} in the list now.`);
        else if (was.count > free.length) recalled.push(`${was.count} of ${s.id} ${was.count === 1 ? "was" : "were"} released, and now ${n(mine.length - free.length, "panel")} with that number ${mine.length - free.length === 1 ? "waits" : "wait"} for no. ${waits.join(", ")}.`);
      }
      for (const q of free.slice(0, of)) q.released = true;
    }
    return { id: s.id, count: mine.length, released: of, open: free.length - of, waiting: mine.length - free.length, waits };
  });
  for (const r of released) if (!list.sizes.some((s) => s.id === r.panel)) recalled.push(`${r.panel} was released (${r.count} of ${say(r.width, r.height)}), and no panel has that number any more.`);
  return { sizes, recalled };
}

export interface ReleaseList {
  color: string;
  name: string;
  list: CutList;
  fold: string;
  states: Map<string, PanelState>;
}
/**
 * What a person typed to release: "all", "none" to take everything back, or numbers such as "P-1, P-7". With several colors the
 * color goes before its numbers: "Oak: P-1, P-7; Slate: all". Only panels without an open question can be released. Throws with
 * what is wrong, and then nothing is released.
 */
export function release(typed: string, lists: ReleaseList[], had: Record<string, Released[]>): Record<string, Released[]> {
  const out = Object.fromEntries(Object.entries(had).map(([k, v]) => [k, [...v]]));
  for (const part of typed.split(";").map((s) => s.trim()).filter(Boolean)) {
    // A color's name can have a colon in it, a panel number can't.
    const cut = part.lastIndexOf(":");
    const word = part.slice(0, Math.max(0, cut)).trim().toLowerCase();
    const those = word ? lists.filter((l) => [l.name, l.color].some((s) => s.toLowerCase() === word)) : lists;
    if (!those.length) throw new Error(`No color of this job is called "${part.slice(0, cut).trim()}". There are: ${lists.map((l) => l.name).join("; ")}.`);
    const marks = part.slice(cut + 1).split(",").map((s) => s.trim()).filter(Boolean);
    if (!marks.length) throw new Error('Say which panels to release: numbers such as "P-1, P-7", or all.');
    const [all, none] = ["all", "none"].map((w) => marks.length === 1 && marks[0].toLowerCase() === w);
    if (none) {
      // What an older list had goes too.
      for (const k of word ? those.map((l) => l.color) : Object.keys(out)) delete out[k];
      continue;
    }
    const give = (l: ReleaseList, s: CutSize): boolean => {
      const free = l.list.pieces.filter((p) => !p.out && p.id === s.id && !l.states.get(p.key)!.waits.length).length;
      if (free) out[l.color] = [...(out[l.color] ?? []).filter((r) => r.panel !== s.id), asReleased(s, l.fold, free)];
      return free > 0;
    };
    if (all) {
      for (const l of those) for (const s of l.list.sizes) give(l, s);
      continue;
    }
    for (const m of marks) {
      const fit = those.flatMap((l) => l.list.sizes.filter((s) => s.id.toLowerCase() === m.toLowerCase()).map((s) => ({ l, s })));
      if (!fit.length) throw new Error(`There is no panel ${m} in the list, so nothing was released.`);
      if (fit.length > 1) throw new Error(`${m} is a number of ${fit.map(({ l }) => l.name).join(" and ")}. Put the color before it, such as "${fit[0].l.name}: ${m}".`);
      const [{ l, s }] = fit;
      if (!give(l, s)) throw new Error(`${s.id} waits for no. ${[...new Set(l.list.pieces.filter((p) => !p.out && p.id === s.id).flatMap((p) => l.states.get(p.key)!.waits))].join(", ")}, so it can't be released and nothing was. Settle that first.`);
    }
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v.length));
}

/** What each open question holds, in lines. `panels` have the names to call them by. */
export function holdLines(items: Holding[], panels: { key: string; name: string }[]): string[] {
  const names = new Map(panels.map((p) => [p.key, p.name]));
  const out: string[] = [];
  const free: number[] = [];
  for (const q of items) {
    const keys = [...new Set(q.holds)].filter((k) => names.has(k));
    if (!keys.length) {
      if (q.ask) free.push(q.no);
      continue;
    }
    const many = new Map<string, number>();
    for (const k of keys) many.set(names.get(k)!, (many.get(names.get(k)!) ?? 0) + 1);
    const which = keys.length === panels.length ? (panels.length === 1 ? names.get(keys[0])! : `all ${n(panels.length, "panel")}`) : `${n(keys.length, "panel")}: ${some([...many].sort(([a], [b]) => byMark(a, b)).map(([m, k]) => (k > 1 ? `${m} (${k})` : m)))}`;
    out.push(`No. ${q.no}${q.approval ? ", the approval," : q.ask ? "" : ", to look at yourself,"} holds ${which}.`);
  }
  if (free.length) out.push(`${free.length === 1 ? "Question" : "Questions"} ${free.join(", ")} ${free.length === 1 ? "changes" : "change"} no panel that is in the list.`);
  return out;
}
/** "300 of 355 panels have no open question, 55 wait." */
export function countText(c: { panels: number; open: number; waiting: number; released: number }): string {
  if (c.waiting === c.panels) return c.panels === 1 ? "The panel waits for an answer." : `All ${c.panels} panels wait for an answer.`;
  const parts = [...(c.released ? [`${c.released} released by you`] : []), `${c.open} without an open question`, `${c.waiting} waiting for an answer`];
  return `Of ${n(c.panels, "panel")}: ${parts.join(", ")}.`;
}
export const totalOf = (sizes: SizeState[]) => sizes.reduce((t, s) => ({ panels: t.panels + s.count, open: t.open + s.open, waiting: t.waiting + s.waiting, released: t.released + s.released }), { panels: 0, open: 0, waiting: 0, released: 0 });
export const NOT_RIGHT = "No open question does not mean that a panel is right. Compare it with the sheets, then release it yourself.";
