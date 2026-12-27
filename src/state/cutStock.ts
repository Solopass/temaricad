// How many full sheets a cut list needs, and how its pieces lie on them. kernel/stockSheets works it out; here it is said in
// words what was given and what is only assumed, as people order material by this number.
import type { CutStock } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { type Stock, type StockChoice, type StockPiece, stockSteps } from "../kernel/stockSheets";
import type { CutList } from "./cutList";

export interface StockCount extends Stock {
  asked: CutStock;
  choice: StockChoice;
  /** The sizes of the list, in the order `layouts` names them. */
  pieces: (StockPiece & { id: string })[];
  /** The number in one sentence, then what it depends on. */
  notes: string[];
}

/** What is kept free for the cutter when nobody said: a common router bit. It is always told. */
const usualGap = (units: "in" | "mm") => (units === "in" ? 6.35 : 6);
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
export const sheetText = (s: CutStock, units: "in" | "mm") => `${lengthText(s.width, units)} x ${lengthText(s.height, units)}`;

function notesOf(list: CutList, s: Omit<StockCount, "notes">): string[] {
  const say = (mm: number) => lengthText(mm, list.units);
  const { asked, choice } = s;
  const large = s.tooLarge.reduce((k, t) => k + s.pieces[t.piece].count, 0);
  const out = [`${n(s.sheets, "full sheet")} of ${sheetText(asked, list.units)} for ${n(list.count - large, "panel")}.${!s.sheets ? "" : s.least === s.sheets ? " No layout in rows needs fewer." : s.least ? ` Any layout in rows needs at least ${s.least}.` : ""}`];
  for (const turned of [true, false]) {
    const those = s.tooLarge.filter((t) => t.turned === turned).map((t) => s.pieces[t.piece]);
    if (those.length) out.push(`Not in that number, as ${turned ? "they only fit on a sheet when they are turned" : "they are larger than a sheet"}: ${those.map((p) => `${p.id} (${n(p.count, "panel")}, ${say(p.width)} x ${say(p.height)})`).join(", ")}.${turned ? " Ask whether they may be turned." : ""}`);
  }
  if (!list.fold) out.push("Folded edges were not given, so the pieces are only as large as the visible face. With folded edges more sheets are needed.");
  out.push(asked.gap === undefined ? `Nobody said how much the cutter needs between two pieces, so ${say(choice.gap)} is assumed.` : `${say(asked.gap)} between two pieces, as given.${asked.gap ? "" : " A cutter always takes some, so ask again."}`);
  out.push(asked.margin === undefined ? "No margin along the edges of a sheet was given, so pieces go right up to them." : `${asked.margin ? say(asked.margin) : "No margin"} along the edges of a sheet, as given.`);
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
function* steps(list: CutList): Generator<undefined, StockCount | null, undefined> {
  const asked = list.stock;
  if (!asked) return null;
  const choice: StockChoice = { width: asked.width, height: asked.height, gap: asked.gap ?? usualGap(list.units), margin: asked.margin ?? 0, lay: asked.turn ? "any" : "same" };
  const pieces = list.sizes.map((s) => ({ id: s.id, width: s.cutWidth, height: s.cutHeight, count: s.count }));
  const key = JSON.stringify([choice, pieces.map((p) => [p.width, p.height, p.count])]);
  const stock = known.get(key) ?? (yield* stockSteps(pieces, choice));
  known.delete(key);
  known.set(key, stock);
  if (known.size > 30) known.delete(known.keys().next().value!);
  const s = { ...stock, asked, choice, pieces };
  return { ...s, notes: notesOf(list, s) };
}

/** Null when no sheet size was given. Can take seconds for a long list. */
export function stockOf(list: CutList): StockCount | null {
  const work = steps(list);
  for (;;) {
    const s = work.next();
    if (s.done) return s.value;
  }
}
/** The same for a window, which stays usable meanwhile. Undefined when `stop` said so. */
export async function stockSoon(list: CutList, stop: () => boolean = () => false): Promise<StockCount | null | undefined> {
  const work = steps(list);
  for (;;) {
    for (const from = Date.now(); Date.now() - from < 25; ) {
      const s = work.next();
      if (s.done) return s.value;
    }
    await new Promise((go) => setTimeout(go, 0));
    if (stop()) return undefined;
  }
}
/** "P-1 x 4, P-7 x 2" */
export function onSheet(s: StockCount, layout: StockCount["layouts"][number]): string {
  const many = new Map<number, number>();
  for (const p of layout.places) many.set(p.piece, (many.get(p.piece) ?? 0) + 1);
  return [...many].sort(([a], [b]) => a - b).map(([i, k]) => `${s.pieces[i].id} x ${k}`).join(", ");
}
/** Part of a sheet that ends up in pieces, 0 to 1. */
export const usedOf = (s: StockCount, layout: StockCount["layouts"][number]) => layout.places.reduce((a, p) => a + p.w * p.h, 0) / (s.width * s.height);
