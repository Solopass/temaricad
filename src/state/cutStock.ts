// How many full sheets a cut list needs, and how its pieces lie on them. kernel/stockSheets works it out; here it is said in
// words what was given and what is only assumed, as people order material by this number.
import { type CutStock, roomOn } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { type Stock, type StockChoice, type StockGoal, type StockPiece, stockSteps } from "../kernel/stockSheets";
import type { CutList, CutSize } from "./cutList";

/** As much of a cut list as sheets are counted from. An estimate of trim has no more (state/trimJob). */
export type StockList = Pick<CutList, "units" | "count" | "fold" | "waste" | "stock"> & { sizes: Pick<CutSize, "id" | "cutWidth" | "cutHeight" | "count" | "unsure">[] };

export interface StockCount extends Stock {
  asked: CutStock;
  choice: StockChoice;
  /** The sizes of the list, in the order `layouts` names them. */
  pieces: (StockPiece & { id: string })[];
  /** The number in one sentence, then what it depends on. */
  notes: string[];
}

/** What is kept free for the cutter when nobody said: a common router bit. It is always told. */
export const usualGap = (units: "in" | "mm") => (units === "in" ? 6.35 : 6);
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
export const sheetText = (s: CutStock, units: "in" | "mm") => `${lengthText(s.width, units)} x ${lengthText(s.height, units)}`;

function notesOf(list: StockList, s: Omit<StockCount, "notes">): string[] {
  const say = (mm: number) => lengthText(mm, list.units);
  const { asked, choice } = s;
  const large = s.tooLarge.reduce((k, t) => k + s.pieces[t.piece].count, 0);
  const open = s.sheets && asked.margin === undefined && asked.margins === undefined ? " Still open: how much is trimmed off the edges of a sheet." : "";
  const out = [`${n(s.sheets, "full sheet")} of ${sheetText(asked, list.units)} for ${n(list.count - large, "panel")}.${!s.sheets ? "" : s.least === s.sheets ? " No layout in rows needs fewer." : s.least ? ` Any layout in rows needs at least ${s.least}.` : ""}${open}`];
  for (const turned of [true, false]) {
    const those = s.tooLarge.filter((t) => t.turned === turned).map((t) => s.pieces[t.piece]);
    if (those.length) out.push(`Not in that number, as ${turned ? "they only fit on a sheet when they are turned" : "they are larger than a sheet"}: ${those.map((p) => `${p.id} (${n(p.count, "panel")}, ${say(p.width)} x ${say(p.height)})`).join(", ")}.${turned ? " Ask whether they may be turned." : ""}`);
  }
  if (!list.fold) out.push("Folded edges were not given, so the pieces are only as large as the visible face. With folded edges more sheets are needed.");
  out.push(asked.gap === undefined ? `Nobody said how much the cutter needs between two pieces, so ${say(choice.gap)} is assumed.` : `${say(asked.gap)} between two pieces, as given.${asked.gap ? "" : " A cutter always takes some, so ask again."}`);
  if (asked.margins) {
    const m = asked.margins;
    out.push(`${say(m.left)} left, ${say(m.right)} right, ${say(m.top)} top and ${say(m.bottom)} bottom trimmed off or kept free along the edges of a sheet, as given.`);
  } else if (asked.margin === undefined) {
    const step = trimStep(list.units);
    const room = step * Math.floor(spareOf(s) / step + 1e-6);
    out.push(`Nobody said how much is trimmed off each edge of a sheet, so nothing is.${!s.sheets ? "" : room ? ` These layouts leave room for ${say(room)} on each edge. If more is trimmed, count again.` : " These layouts leave no room for it: with trimming the pieces have to be laid out again, and that can take more sheets."}`);
  } else out.push(asked.margin ? `${say(asked.margin)} trimmed off or kept free along each edge of a sheet, as given.` : "Nothing is trimmed off the edges of a sheet, as given.");
  // Which way a finish with a direction runs on the wall follows from this.
  const along = s.sheets && !asked.turn ? `, with their ${s.layouts[0].places[0].turned ? "height" : "width"} along the ${say(s.width)} side of the sheet` : "";
  out.push(asked.turn === undefined ? `Nobody said whether pieces may be turned, so all lie the same way${along}, and a finish with a direction runs alike.` : asked.turn ? "Pieces may be turned, as given, so a finish with a direction would not run alike on all of them." : `All pieces lie the same way, as given${along}.`);
  out.push(`No spare sheets are in the number${list.waste ? `, and the ${list.waste}% waste is not added to it` : ""}.`);
  const unsure = list.sizes.reduce((k, q) => k + q.unsure, 0);
  if (unsure) out.push(`${n(unsure, "panel")} that ${unsure === 1 ? "is" : "are"} not certain ${unsure === 1 ? "is" : "are"} counted too.`);
  return out;
}

/** The last ones, as every answer of the agent and every file asks again. */
const known = new Map<string, Stock>();
function* steps(list: StockList, goal: StockGoal = {}): Generator<undefined, StockCount | null, undefined> {
  const asked = list.stock;
  if (!asked) return null;
  const m = asked.margins;
  const room = roomOn(asked);
  const choice: StockChoice = { ...(m ? { width: room.width, height: room.height, margin: 0, asGiven: true } : { width: asked.width, height: asked.height, margin: asked.margin ?? 0 }), gap: asked.gap ?? usualGap(list.units), lay: asked.turn ? "any" : "same" };
  const pieces = list.sizes.map((s) => ({ id: s.id, width: s.cutWidth, height: s.cutHeight, count: s.count }));
  const key = JSON.stringify([goal, choice, m ?? null, pieces.map((p) => [p.width, p.height, p.count])]);
  const raw = known.get(key) ?? (yield* stockSteps(pieces, choice, undefined, goal));
  known.delete(key);
  known.set(key, raw);
  if (known.size > 30) known.delete(known.keys().next().value!);
  const stock = m ? { ...raw, width: room.long, height: room.short, layouts: raw.layouts.map((l) => ({ ...l, places: l.places.map((q) => ({ ...q, x: q.x + m.left, y: q.y + m.bottom })) })) } : raw;
  const s = { ...stock, asked, choice, pieces };
  return { ...s, notes: notesOf(list, s) };
}

/** Null when no sheet size was given. Can take seconds for a long list. */
export function stockOf(list: StockList): StockCount | null {
  const work = steps(list);
  for (;;) {
    const s = work.next();
    if (s.done) return s.value;
  }
}
/** The same for a window, which stays usable meanwhile. Undefined when `stop` said so. `goal`: when a rougher answer will do. */
export async function stockSoon(list: StockList, stop: () => boolean = () => false, goal: StockGoal = {}): Promise<StockCount | null | undefined> {
  const work = steps(list, goal);
  for (;;) {
    for (const from = Date.now(); Date.now() - from < 25; ) {
      const s = work.next();
      if (s.done) return s.value;
    }
    await new Promise((go) => setTimeout(go, 0));
    if (stop()) return undefined;
  }
}

/** Trimming is tried in these steps, mm, up to `MOST_TRIM` of them. */
const trimStep = (units: "in" | "mm") => (units === "in" ? 3.175 : 5);
const MOST_TRIM = { in: 8, mm: 5 };
/** What could still come off every edge of the sheets with all pieces left where they are, mm. */
function spareOf(s: Stock & { choice: StockChoice }): number {
  const { margin } = s.choice;
  const places = s.layouts.flatMap((l) => l.places);
  return places.length ? Math.max(0, Math.min(s.width - margin - Math.max(...places.map((p) => p.x + p.w)), s.height - margin - Math.max(...places.map((p) => p.y + p.h))) / 2) : 0;
}
const sameWith = (now: StockCount, then: StockCount) => then.sheets <= now.sheets && then.tooLarge.length <= now.tooLarge.length;
/** "76 full sheets", and what no longer fits on one. */
function takes(now: StockCount, then: StockCount): string {
  const lost = then.tooLarge.filter((t) => !now.tooLarge.some((q) => q.piece === t.piece)).map((t) => then.pieces[t.piece]);
  if (!lost.length) return n(then.sheets, "full sheet");
  const panels = lost.reduce((k, p) => k + p.count, 0);
  return `${n(then.sheets, "full sheet")} without ${n(panels, "panel")} that no longer ${panels === 1 ? "fits" : "fit"} (${lost.slice(0, 6).map((p) => p.id).join(", ")}${lost.length > 6 ? ` and ${lost.length - 6} more` : ""})`;
}
/** What an answer that is still missing does to the number: `ask` for the question, `short` for beside the number, empty when it stays. */
export interface Shift {
  ask: string;
  short: string;
}
/** How much may be trimmed off each edge before the number changes, and to what. Undefined when `stop` said so. */
export async function trimShift(list: CutList, now: StockCount, stop?: () => boolean): Promise<Shift | undefined> {
  const say = (k: number) => lengthText(k * step, list.units);
  const [step, most] = [trimStep(list.units), MOST_TRIM[list.units]];
  const at = (k: number) => stockSoon({ ...list, stock: { ...now.asked, margin: k * step } }, stop, { enough: now.sheets });
  const stays = `stays at ${n(now.sheets, "full sheet")}`;
  // What has room as it lies needs no count. A layout for much trimming also does for less, so the change is found by halves.
  let low = Math.min(most, Math.floor(spareOf(now) / step + 1e-6));
  let high = most;
  const end = low < most ? await at(most) : now;
  if (!end) return undefined;
  if (sameWith(now, end)) return { ask: `With up to ${say(most)} off each edge the number ${stays}.`, short: "" };
  let then = end;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    const s = await at(mid);
    if (!s) return undefined;
    if (sameWith(now, s)) low = mid;
    else [high, then] = [mid, s];
  }
  const more = takes(now, end) === takes(now, then) ? "" : `, and with ${say(most)} ${takes(now, end)}`;
  return {
    ask: `This changes how many to buy: ${low ? `with up to ${say(low)} off each edge it ${stays}, ` : ""}with ${say(high)} it takes ${takes(now, then)}${low ? "" : ` instead of ${now.sheets}`}${more}.`,
    short: `With ${say(high)} off each edge it is ${takes(now, then)}.`,
  };
}
/** The same for the room between two pieces: half of what is assumed, and twice as much. */
export async function gapShift(list: CutList, now: StockCount, stop?: () => boolean): Promise<Shift | undefined> {
  const said: string[] = [];
  for (const gap of [now.choice.gap / 2, now.choice.gap * 2]) {
    const s = await stockSoon({ ...list, stock: { ...now.asked, gap } }, stop, gap > now.choice.gap ? { enough: now.sheets } : { below: now.sheets });
    if (!s) return undefined;
    // More room can't need fewer sheets, nor less room more: that would only be a layout that was not found.
    if (gap < now.choice.gap ? s.sheets < now.sheets || s.tooLarge.length < now.tooLarge.length : !sameWith(now, s)) said.push(`with ${lengthText(gap, list.units)} it takes ${takes(now, s)}`);
  }
  return { ask: said.length ? `This changes how many to buy: now it is ${n(now.sheets, "full sheet")}, ${said.join(", and ")}.` : "", short: "" };
}
/** "P-1 x 4, P-7 x 2" */
export function onSheet(s: StockCount, layout: StockCount["layouts"][number]): string {
  const many = new Map<number, number>();
  for (const p of layout.places) many.set(p.piece, (many.get(p.piece) ?? 0) + 1);
  return [...many].sort(([a], [b]) => a - b).map(([i, k]) => `${s.pieces[i].id} x ${k}`).join(", ");
}
/** Part of a sheet that ends up in pieces, 0 to 1. */
export const usedOf = (s: StockCount, layout: StockCount["layouts"][number]) => {
  const area = s.width * s.height;
  return area > 0 ? layout.places.reduce((a, p) => a + p.w * p.h, 0) / area : 0;
};
