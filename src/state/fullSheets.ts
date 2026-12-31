import { roomOn } from "../kernel/cutFixes";
// Cutting files for full sheets of material: the panels of state/panelParts laid out, with a DXF for every way that a sheet is
// cut and how many sheets are cut like it. The files of single panels stay beside them, as some shops lay out sheets themselves.
//
// A sheet is cut as a whole, so one panel that may still change spoils it. Panels that wait for an answer are therefore never
// on a sheet with others, and their files say so in the folder, in the name and beside every panel. As long as nobody has said
// how much the cutter needs and what is trimmed off a sheet, no place on a sheet is final, and all of them are marked.
import { strToU8, zipSync } from "fflate";
import { type CutPart, LAYERS, NOTE_LAYER, materialIn } from "../io/cutFiles";
import { type PlacedPart, type Rect, laidPart, leftOver, sheetDxf, sheetFault } from "../io/panelSheets";
import { type Cell, writeXlsx } from "../io/xlsx";
import type { CutStock } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { type Stock, stockSteps } from "../kernel/stockSheets";
import type { CadDocument } from "../kernel/types";
import { MM_PER } from "../kernel/units";
import { pdfPrint } from "../io/pdfStamp";
import { PAINTS } from "./cutListFiles";
import { stockFor } from "./cutPanels";
import { sheetText, usualGap } from "./cutStock";
import { type DrawnSheet, layoutPdf } from "./cutStockFiles";
import { NOT_RIGHT, STATES, type StateName } from "./openQuestions";
import type { PartSet } from "./panelParts";
import { shownName } from "./cutList";

/** A panel number that has a cutting file. */
export interface SheetPiece {
  mark: string;
  part: CutPart;
  /** What the list calls the type and color, and the PDF it is from. */
  color: string | null;
  print?: string;
  /** How many, by what they wait for in a job. Null: not part of a job. */
  lots: { count: number; state: StateName | null; waits: number[] }[];
  /** Why it must not be cut yet, besides open questions, in words that follow a panel number. */
  hold: string[];
}

export interface SheetFile {
  /** With its folder. */
  name: string;
  /** The same without what the material is called, which can change: files of older versions, and what a recut notes. */
  key: string;
  /** How many sheets are cut by this file. */
  times: number;
  /** Its number in the name. */
  no: number;
  /** Panels on one of them, with the size each is cut at, mm. */
  panels: CutSheet["panels"];
  /** Not to be cut yet. */
  held: boolean;
  /** Of a job: nothing is open, but nobody has released these panels. */
  unreleased?: true;
  color: string | null;
  /** Pieces of each sheet that are left over and large enough to keep, at their places on it. */
  over: Rect[];
  /** Its panels lie turned by a quarter. Null: some do. */
  turned: boolean | null;
  /** A print of what is on it and where, without the name of the material. */
  stamp: string;
}
/** Full sheets or leftover pieces that were cut in the shop, as they were then. Their panels are not laid out again. */
export interface CutSheet {
  no: number;
  name: string;
  color: string | null;
  /** How many sheets of this file. */
  times: number;
  /** On one of them. */
  panels: { mark: string; count: number; width: number; height: number }[];
  /** Set for a leftover piece: its size, mm. It is not used again. Its number counts apart from those of the sheets. */
  piece?: { w: number; h: number };
}
export const cutSheetOf = ({ no, name, color, times, panels }: SheetFile): CutSheet => ({ no, name, color, times, panels });
const SHEET_HOW = 'Say which full sheets are cut, by their numbers, and how many where a file is cut more than once: "1, 2, 4 x 3". A leftover piece has an L before its number: "L1".';
/** `before` are the sheets that the last run gave the shop. Adds those that `typed` names to `had`. Throws where it can't. */
export function markCut(before: CutSheet[], had: CutSheet[], typed: string): CutSheet[] {
  const out = new Map(had.map((s) => [s.name, s]));
  const parts = typed.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error(SHEET_HOW);
  for (const part of parts) {
    const m = /^(L\s*)?(\d+)(?:\s*[x×]\s*(\d+))?$/i.exec(part);
    if (!m) throw new Error(`${SHEET_HOW} "${part}" is not like that.`);
    const sheet = before.find((s) => s.no === Number(m[2]) && !!s.piece === !!m[1]);
    if (!sheet) throw new Error(`The last run had no ${m[1] ? "leftover piece" : "sheet"} ${m[2]} that may be cut.${before.length ? ` It had ${before.map((s) => `${s.piece ? "L" : ""}${s.no}`).join(", ")}.` : ""}`);
    const times = m[3] === undefined ? sheet.times : Number(m[3]);
    if (!(times >= 1 && times <= sheet.times)) throw new Error(`${m[1] ? "Leftover piece" : "Sheet"} ${sheet.no} is cut ${sheet.times} times at most, not ${times}.`);
    out.set(sheet.name, { ...sheet, times });
  }
  return [...out.values()];
}
export interface FullSheets {
  files: SheetFile[];
  sheets: number;
  /** Those that must not be cut yet. */
  held: number;
  /** Those that wait only for a person to release them. */
  unreleased: number;
  panels: number;
  /** How many of `panels` are cut from leftover pieces, so on no full sheet. */
  fromLeftovers?: number;
  /** The leftover pieces that have files, to be marked once they are cut. */
  pieces: CutSheet[];
  /** Panels with a file of their own that are on no sheet, and why. */
  left: { panels: string[]; why: string }[];
  /** What the numbers stand on, in sentences. */
  notes: string[];
}
export interface FullSheetOptions {
  /** The sheet for panels of every color. Default: what the drawing remembers for each. */
  stock?: CutStock;
  /** How many the list counts when all panels are laid out together. */
  together?: number;
  /** What a type and color is called, where the drawing only knows its value. */
  call?: (color: string) => string;
  /** Minimum [short, long] size (mm) for leftover pieces to keep. Defaults to 12" x 24" (in) or 300 x 600 mm (mm). */
  minLeftover?: [short: number, long: number];
  /** Sheets and leftover pieces already cut in the shop. Their panels are left off the new ones. */
  cut?: CutSheet[];
  /** New sheets are numbered after this, so that none is taken for one of an earlier run. */
  from?: number;
  /** The same for leftover pieces. */
  piecesFrom?: number;
  /** Leftover pieces from a prior job (e.g. from `leftoversFrom`) to consume before cutting new full sheets. */
  priorLeftovers?: Leftover[];
}

/** A piece left over from a sheet of an earlier job. */
export interface Leftover {
  key: string;
  w: number;
  h: number;
  times: number;
  /** Type and color as its sheet was called. Only panels of the same are cut from it. */
  color?: string | null;
  /** How the panels of its sheet lay, which the new ones keep where they may not be turned. Default false. Null: unknown. */
  turned?: boolean | null;
}
/** Where a panel fits on a piece beside those that are on it, with room for the cutter on every side: the edge of a piece
 *  left over is rough, and it has to be held somewhere. `turns`: the ways it may lie. */
export function spotOn(piece: { w: number; h: number; on: Rect[] }, w: number, h: number, gap: number, turns: boolean[]): { rect: Rect; turned: boolean } | null {
  for (const turned of turns) {
    const [x, y] = turned ? [h, w] : [w, h];
    const spot = leftOver(piece.on, { width: piece.w, height: piece.h, gap, margin: gap }, [Math.min(x, y) - 0.01, Math.max(x, y) - 0.01]).find((r) => r.w >= x - 0.01 && r.h >= y - 0.01);
    if (spot) return { rect: { x: spot.x, y: spot.y, w: x, h: y }, turned };
  }
  return null;
}

/** Smaller pieces are not worth keeping, mm: 12" x 24" or 300 x 600 mm. Our own choice. */
const KEEP = { in: [304.8, 609.6], mm: [300, 600] } as const;
/** No cutter fits in less, mm. */
const LEAST_GAP = 1;
export const SHEETS_FOLDER = "Full sheets";
const STOP_FOLDER = "DO NOT CUT YET";
const PIECES_FOLDER = "Leftover pieces";
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const some = (all: string[], most = 15) => (all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.join(", "));
const uniq = <T,>(all: T[]) => [...new Set(all)];
const sameColor = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Panels that are laid out together. */
interface Batch {
  color: string | null;
  stock: CutStock;
  state: StateName | null;
  held: boolean;
  pieces: { of: SheetPiece; count: number; waits: number[] }[];
}

/** Adds files for full sheets to a set, in short steps. `sheets` is null when nobody gave the size of a sheet. */
export function* fullSheetSteps(doc: CadDocument, set: PartSet, o: FullSheetOptions = {}): Generator<undefined, { zip: Uint8Array; sheets: FullSheets | null }, undefined> {
  const { unit, side } = set;
  const say = (mm: number) => lengthText(mm, unit);
  const num = (mm: number) => +(unit === "in" ? mm / MM_PER.in : mm).toFixed(unit === "in" ? 4 : 2);
  const left: FullSheets["left"] = [];
  const colors = new Map<string, { color: string | null; stock: CutStock; pieces: SheetPiece[] }>();
  const bare: string[] = [];
  for (const p of set.pieces) {
    const stock = o.stock ?? stockFor(doc, p.print, p.color ?? undefined);
    if (!stock) {
      bare.push(p.mark);
      continue;
    }
    const key = JSON.stringify([p.print, p.color]);
    (colors.get(key) ?? colors.set(key, { color: p.color, stock, pieces: [] }).get(key)!).pieces.push(p);
  }
  if (!colors.size) return { zip: set.zip, sheets: null };
  for (const c of colors.values()) if (c.color !== null) c.color = (o.call ?? shownName)(c.color);
  if (bare.length) left.push({ panels: bare, why: "Nobody has said how large their full sheets are." });

  const notes: string[] = [];
  const entries: Record<string, Uint8Array> = {};
  const files: SheetFile[] = [];
  let panels = 0;
  const done = o.cut ?? [];
  const cutPieces = done.filter((c) => c.piece);
  let count = done.length ? Math.max(o.from ?? 0, ...done.filter((c) => !c.piece).map((c) => c.no)) : 0;
  const before = done.length ? Math.max(o.piecesFrom ?? 0, ...cutPieces.map((c) => c.no)) : 0;
  /** Panels on the cut sheets that still have to be left off, by number and size. */
  const owed = done.flatMap((c) => c.panels.map((p) => ({ ...p, color: c.color, left: p.count * c.times })));
  let leftOff = 0;
  const priorPool = (o.priorLeftovers ?? []).filter((r) => r.w > 0 && r.h > 0 && r.times > 0).map((r) => ({ ...r }));
  let priorUsedPanels = 0;
  // A piece that is cut is gone, though it may still be in what was given.
  for (const c of cutPieces) {
    const gone = priorPool.find((q) => q.times > 0 && sameColor(q.color, c.color) && Math.abs(q.w - c.piece!.w) < 0.5 && Math.abs(q.h - c.piece!.h) < 0.5);
    if (gone) gone.times--;
  }
  const free = priorPool.some((q) => q.times > 0);
  /** Leftover pieces that panels are cut from, by the folder of their files. */
  type Used = { key: string; color: string | null; w: number; h: number; on: Rect[]; placed: PlacedPart[]; no: number; unreleased: boolean };
  const used: (Used & { folder: string })[] = [];
  /** What belongs in each folder, for its list, picture and instructions. */
  const folders = new Map<string, { held: boolean; batches: { b: Batch; stock: Stock; at: { file: SheetFile; placed: PlacedPart[]; over: Rect[] }[] }[] }>();
  for (const { color, stock, pieces } of colors.values()) {
    const of = colors.size > 1 ? `${color ?? "Panels without a color"}: ` : "";
    if (stock.gap !== undefined && stock.gap < LEAST_GAP) {
      left.push({ panels: pieces.map((p) => p.mark), why: `${say(stock.gap)} between two pieces leaves no room for a cutter. Ask the shop how much it needs.` });
      continue;
    }
    const open = [...(stock.gap === undefined ? ["how much room the cutter needs between two pieces"] : []), ...(stock.margin === undefined && stock.margins === undefined ? ["how much is trimmed off each edge of a sheet"] : [])];
    if (open.length) notes.push(`${of}NOBODY HAS SAID ${open.join(" or ")}, so the places on the sheets are not final. Do not cut any of these sheets yet. Give the amounts, and the sheets are made again.`);
    const batches: Batch[] = [];
    for (const p of pieces) for (const lot of p.lots) {
      const held = !!open.length || lot.state === "waiting" || p.hold.length > 0;
      const state = lot.state && (held ? "waiting" : lot.state);
      const b = batches.find((q) => q.state === state && q.held === held) ?? batches[batches.push({ color, stock, state, held, pieces: [] }) - 1];
      const same = b.pieces.find((q) => q.of === p);
      if (same) [same.count, same.waits] = [same.count + lot.count, uniq([...same.waits, ...lot.waits]).sort((x, y) => x - y)];
      else b.pieces.push({ of: p, count: lot.count, waits: lot.waits });
    }
    batches.sort((a, b) => STATES.findIndex((s) => s.name === a.state) - STATES.findIndex((s) => s.name === b.state) || Number(a.held) - Number(b.held));
    // Those that are cut already: first of the ones that may be cut.
    for (const b of batches) for (const p of b.pieces) for (const q of owed) {
      if (q.mark !== p.of.mark || (colors.size > 1 && q.color !== color) || Math.abs(q.width - p.of.part.width) > 0.5 || Math.abs(q.height - p.of.part.height) > 0.5) continue;
      const k = Math.min(p.count, q.left);
      p.count -= k;
      q.left -= k;
      leftOff += k;
    }
    let mine = 0;
    for (const b of batches) {
      b.pieces = b.pieces.filter((p) => p.count > 0);
      const remCounts = b.pieces.map((p) => p.count);
      if (!b.held && b.state !== "open" && priorPool.length > 0) {
        const folder = `${b.state ? `${STATES.find((s) => s.name === b.state)!.words}/` : ""}${SHEETS_FOLDER}/${PIECES_FOLDER}`;
        const gap = b.stock.gap ?? usualGap(unit);
        const lie = (turned: boolean | null | undefined) => (b.stock.turn ? [false, true] : turned === null ? [] : [turned ?? false]);
        const mine: ((typeof used)[number] & { turns: boolean[] })[] = [];
        // The largest panels first, as they have the fewest places to go.
        const order = b.pieces.map((p, i) => ({ p, i })).sort((x, y) => y.p.of.part.width * y.p.of.part.height - x.p.of.part.width * x.p.of.part.height);
        for (const { p, i } of order) {
          const { width: w, height: h } = p.of.part;
          const put = (bin: (typeof mine)[number]) => {
            const spot = spotOn(bin, w, h, gap, bin.turns);
            if (!spot) return false;
            bin.on.push(spot.rect);
            bin.placed.push({ mark: p.of.mark, part: p.of.part, x: spot.rect.x, y: spot.rect.y, turned: spot.turned, ...(color ? { material: color } : {}) });
            return true;
          };
          while (remCounts[i] > 0) {
            if (!mine.some(put)) {
              const next = priorPool.filter((q) => q.times > 0 && sameColor(q.color, color) && spotOn({ w: q.w, h: q.h, on: [] }, w, h, gap, lie(q.turned))).sort((x, y) => x.w * x.h - y.w * y.h)[0];
              if (!next) break;
              next.times--;
              const bin = { key: next.key, color, w: next.w, h: next.h, on: [] as Rect[], placed: [] as PlacedPart[], no: before + used.length + mine.length + 1, unreleased: false, folder, turns: lie(next.turned) };
              put(bin);
              mine.push(bin);
            }
            remCounts[i]--;
            priorUsedPanels++;
            panels++;
          }
        }
        // Looked at once more by the shapes that are cut.
        for (const bin of mine) {
          const fault = sheetFault(bin.placed, { width: bin.w, height: bin.h, gap, margin: gap });
          if (fault) {
            left.push({ panels: bin.placed.map((p) => p.mark), why: `The leftover piece for them did not pass the check, as ${fault}. Cut them from the files of the single panels.` });
            continue;
          }
          entries[`${bin.folder}/${materialIn(color ?? (colors.size > 1 ? "no color" : null))}Prior leftover ${bin.no}_${side}.dxf`] = strToU8(sheetDxf(bin.placed, unit));
          used.push(bin);
        }
      }
      const activePieces = b.pieces.map((p, i) => ({ ...p, count: remCounts[i] })).filter((p) => p.count > 0);
      if (!activePieces.length) continue;
      const m = stock.margins;
      const gap = stock.gap ?? usualGap(unit);
      const trimmed = roomOn(stock);
      const room = m ? { gap, margin: 0 } : { gap, margin: stock.margin ?? 0 };
      const innerW = m ? trimmed.width : stock.width;
      const innerH = m ? trimmed.height : stock.height;
      const rawLaid = yield* stockSteps(activePieces.map(({ of: p, count }) => ({ width: p.part.width, height: p.part.height, count })), { width: innerW, height: innerH, ...room, lay: stock.turn ? "any" : "same", ...(m ? { asGiven: true } : {}) });
      const laid = m ? { ...rawLaid, width: trimmed.long, height: trimmed.short, layouts: rawLaid.layouts.map((l) => ({ ...l, places: l.places.map((q) => ({ ...q, x: q.x + m.left, y: q.y + m.bottom })) })) } : rawLaid;
      for (const turned of [true, false]) {
        const those = laid.tooLarge.filter((t) => t.turned === turned).map((t) => activePieces[t.piece].of.mark);
        if (those.length) left.push({ panels: those, why: turned ? "They only fit on a sheet when they are turned. Ask whether they may be." : "They are larger than a full sheet." });
      }
      if (!laid.sheets) continue;
      const placed = laid.layouts.map((l) => l.places.map((q): PlacedPart => {
        const { of: p, waits } = activePieces[q.piece];
        return { mark: p.mark, part: p.part, x: q.x, y: q.y, turned: q.turned, ...(color ? { material: color } : {}), ...(b.held ? { note: `DO NOT CUT YET${waits.length ? `, WAITS FOR NO. ${waits.join(", ")}` : ""}` } : {}) };
      }));
      // Looked at once more by the shapes that are cut, and counted: a sheet cut wrongly can't be put right.
      const size = { width: laid.width, height: laid.height, gap, margin: room.margin };
      const innerSize = { width: innerW, height: innerH, gap, margin: room.margin };
      const got = new Map<string, number>();
      laid.layouts.forEach((l, i) => placed[i].forEach((p) => got.set(p.mark, (got.get(p.mark) ?? 0) + l.times)));
      const wrong = activePieces.find((p, i) => (got.get(p.of.mark) ?? 0) !== (laid.tooLarge.some((t) => t.piece === i) ? 0 : p.count));
      // With trim by side, the sheet that is left after trimming is what every piece has to lie on.
      const onIt = (p: PlacedPart[]) => (m ? sheetFault(p.map((q) => ({ ...q, x: q.x - m.left, y: q.y - m.bottom })), innerSize) : sheetFault(p, size));
      const fault = wrong ? `the number of ${wrong.of.mark} doesn't come out right` : placed.map(onIt).find(Boolean);
      if (fault) {
        left.push({ panels: activePieces.map((p) => p.of.mark), why: `Their sheets did not pass the check, as ${fault}. Lay them out from the files of the single panels.` });
        continue;
      }
      const folder = b.state ? `${STATES.find((s) => s.name === b.state)!.words}/${SHEETS_FOLDER}` : b.held ? `${SHEETS_FOLDER}/${STOP_FOLDER}` : SHEETS_FOLDER;
      const f = folders.get(folder) ?? folders.set(folder, { held: b.held, batches: [] }).get(folder)!;
      const at = laid.layouts.map((l, i) => {
        // One count over all folders, so that no two files of a set have the same number.
        const front = b.held ? `${STOP_FOLDER} - ` : b.state === "open" ? "NOT RELEASED - " : "";
        const sheet = `Sheet ${String(++count).padStart(2, "0")} x ${l.times}_${side}.dxf`;
        const many = new Map<string, number>();
        for (const p of placed[i]) many.set(p.mark, (many.get(p.mark) ?? 0) + 1);
        const keepMin = o.minLeftover ?? KEEP[unit];
        const over = m
          ? leftOver(rawLaid.layouts[i].places, innerSize, [...keepMin]).map((r) => ({ ...r, x: r.x + m.left, y: r.y + m.bottom }))
          : leftOver(l.places, size, [...keepMin]);
        const turned = placed[i].every((p) => p.turned) || (placed[i].some((p) => p.turned) ? null : false);
        const key = `${folder}/${front}${sheet}`;
        const stamp = pdfPrint(strToU8(JSON.stringify([laid.width, laid.height, placed[i].map((p) => [p.mark, p.x, p.y, p.turned, p.part.width, p.part.height, p.part.cut, p.part.slits, p.part.grooves, p.part.drill, p.part.fixed, p.part.slide])])));
        const file: SheetFile = { name: `${folder}/${front}${materialIn(color ?? (colors.size > 1 ? "no color" : null))}${sheet}`, key, times: l.times, no: count, panels: [...many].map(([mark, k]) => { const { part } = placed[i].find((p) => p.mark === mark)!; return { mark, count: k, width: part.width, height: part.height }; }).sort((x, y) => x.mark.localeCompare(y.mark, "en", { numeric: true })), held: b.held, ...(b.state === "open" ? { unreleased: true as const } : {}), color, over, turned, stamp };
        entries[file.name] = strToU8(sheetDxf(placed[i], unit));
        files.push(file);
        return { file, placed: placed[i], over };
      });
      yield;
      f.batches.push({ b, stock: laid, at });
      mine += laid.sheets;
      panels += [...got.values()].reduce((s, k) => s + k, 0);
    }
    if (batches.length > 1) notes.push(`${of}Panels that wait for something are never on a sheet with others, and released ones only with released ones, so this takes ${n(mine, "full sheet")}.${o.together !== undefined && o.together < mine ? ` The ${o.together} of the cut list are only enough when all panels are cut in one go.` : ""}`);
  }
  /** What the whole set has to say besides the sheets, also in its first READ ME. */
  const above: string[] = [];
  if (priorUsedPanels > 0) above.push(`Reused ${n(used.length, "leftover piece")} from prior jobs for ${n(priorUsedPanels, "panel")}. Their files are in the folders "${PIECES_FOLDER}", and they are on no full sheet.`);
  if (free && !priorUsedPanels) above.push("No panel is cut from the leftover pieces you gave. Only released panels are, of the same color, and only where one fits with room for the cutter on every side.");
  const cutSheetsNow = done.reduce((s, c) => s + (c.piece ? 0 : c.times), 0);
  const cutNow = cutSheetsNow + cutPieces.length;
  const what = [...(cutSheetsNow ? [n(cutSheetsNow, "sheet")] : []), ...(cutPieces.length ? [n(cutPieces.length, "leftover piece")] : [])].join(" and ");
  if (cutNow) above.push(`${what} ${cutNow === 1 ? "is" : "are"} already cut, so ${n(leftOff, "panel")} ${leftOff === 1 ? "is" : "are"} left off the sheets here. The files of the single panels still have every panel: do not cut those ones again from them.`);
  const lost = uniq(owed.filter((q) => q.left > 0).map((q) => q.mark));
  if (lost.length) above.push(`STOP: ${some(lost)} on sheets or pieces that are already cut ${lost.length === 1 ? "is" : "are"} not in this job at that size any more. The cut ones may not fit. Compare them with the list before anyone cuts more.`);
  notes.push(...above);

  // ---- What stands beside the files of the leftover pieces ----
  for (const folder of uniq(used.map((u) => u.folder))) {
    const mine = used.filter((u) => u.folder === folder);
    const fileOf = (u: Used) => `${materialIn(u.color ?? (colors.size > 1 ? "no color" : null))}Prior leftover ${u.no}_${side}.dxf`;
    const on = (u: Used) => { const many = new Map<string, number>(); for (const p of u.placed) many.set(p.mark, (many.get(p.mark) ?? 0) + 1); return [...many].map(([mark, count]) => `${mark} x ${count}`).join(", "); };
    entries[`${folder}/Piece list.xlsx`] = writeXlsx([{ name: "Pieces", widths: [50, 30, 70, 14, 14, 60], total: 0, rows: [["File", "Type and color", "Panels on it", `Piece length (${unit})`, `Piece width (${unit})`, "Which piece"], ...mine.map((u): Cell[] => [fileOf(u), u.color ?? "", on(u), num(u.w), num(u.h), u.key])] }]);
    const sizes = uniq(mine.map((u) => `${u.w}x${u.h}`));
    for (const [i, size] of sizes.entries()) {
      const those = mine.filter((u) => `${u.w}x${u.h}` === size);
      const [{ w, h }] = those;
      entries[`${folder}/Picture of the pieces${sizes.length > 1 ? ` ${i + 1}` : ""}.pdf`] = layoutPdf({ title: "Leftover pieces", first: `Pieces of ${say(w)} x ${say(h)}, seen from the ${side === "back" ? "back" : "finished face"}, as in the files.`, lines: ["Sizes are those that are cut, with folded edges where there are any.", "Drawn to a scale: cut by the files and not by measuring here."], units: unit, width: w, height: h, sheets: those.map((u): DrawnSheet => ({ head: `${fileOf(u).replace(/_(?:back|face)\.dxf$/, "")}: ${n(u.placed.length, "piece")}.`, stop: false, pieces: u.placed.map((p, k) => { const l = laidPart(p); return { x: p.x, y: p.y, w: l.width, h: l.height, id: p.mark, size: `${say(p.part.width)} x ${say(p.part.height)}`, color: PAINTS[k % PAINTS.length], rings: l.cut, lines: l.grooves }; }), left: [] })) });
    }
    entries[`${folder}/READ ME FIRST.txt`] = strToU8(`${[
      `LEFTOVER PIECES: ${n(mine.length, "piece")} of earlier jobs`,
      "Find each piece in the shop and measure it before you cut: the app has its size only from what was given.",
      ...mine.map((u) => `${fileOf(u)}: on a piece of ${say(u.w)} x ${say(u.h)}${u.color ? ` of ${u.color}` : ""}, cut ${on(u)}.`),
      "Each DXF is one piece at full size (1:1), with 0,0 at its lower left corner. These panels are on no full sheet. Cut by these files OR by the files of the single panels, never by both.",
      "No professional has checked these files.",
    ].join("\r\n\r\n")}\r\n`);
  }

  // ---- What stands beside the files in each folder ----
  for (const [folder, { held, batches }] of folders) {
    const all = batches.flatMap((q) => q.at.map((a) => ({ ...a, ...q })));
    const sheets = all.reduce((s, a) => s + a.file.times, 0);
    const base = (name: string) => name.slice(folder.length + 1);
    const of = uniq(batches.flatMap(({ b }) => b.color ?? []));
    const named = of.length > 0;
    const colorOf = (b: Batch) => (named ? [b.color ?? ""] : []);
    const totals = new Map<string, { b: Batch; count: number }>();
    for (const { b, file } of all) for (const p of file.panels) { const key = `${b.color}\n${p.mark}`; totals.set(key, { b, count: (totals.get(key)?.count ?? 0) + p.count * file.times }); }
    const sum = (rows: Cell[][], i: number): Cell => ({ sum: [2, rows.length + 1], value: rows.reduce((s, r) => s + (r[i] as number), 0) });
    const used = (a: (typeof all)[number]) => a.placed.reduce((s, p) => s + p.part.width * p.part.height, 0) / (a.stock.width * a.stock.height);
    const color = named ? ["Type and color"] : [];
    const one = all.map((a): Cell[] => [base(a.file.name), a.file.times, ...colorOf(a.b), a.placed.length, a.file.panels.map((p) => `${p.mark} x ${p.count}`).join(", "), num(a.stock.width), num(a.stock.height), Math.round(100 * used(a))]);
    const per = [...totals].map(([key, { b, count }]): Cell[] => [key.split("\n")[1], count, ...colorOf(b)]);
    const over = all.flatMap((a) => a.over.map((r): Cell[] => [`${say(Math.max(r.w, r.h))} x ${say(Math.min(r.w, r.h))}`, a.file.times, num(Math.max(r.w, r.h)), num(Math.min(r.w, r.h)), base(a.file.name), ...colorOf(a.b)]));
    entries[`${folder}/Sheet list.xlsx`] = writeXlsx([
      { name: "Sheets", widths: [named ? 60 : 38, 14, ...color.map(() => 30), 14, 70, 14, 14, 10], total: 1, rows: [["File", "Cut how many", ...color, "Pieces on one", "Panels on one", `Sheet length (${unit})`, `Sheet width (${unit})`, "Used, %"], ...one, ["Total", sum(one, 1)]] },
      { name: "Panels", widths: [14, 14, ...color.map(() => 30)], total: 1, rows: [["Panel", "Quantity", ...color], ...per, ["Total", sum(per, 1)]] },
      { name: "Left over", widths: [24, 12, 14, 14, named ? 60 : 38, ...color.map(() => 30)], rows: [["Piece left over", "How many", `Length (${unit})`, `Width (${unit})`, "From file", ...color], ...over] },
    ]);
    const reasons = held ? uniq(batches.flatMap(({ b }) => b.pieces.flatMap((p) => p.of.hold))).map((why) => `${some(uniq(batches.flatMap(({ b }) => b.pieces.filter((p) => p.of.hold.includes(why)).map((p) => p.of.mark))))}: ${why}.`) : [];
    // Sizes differ between types, so each has its own pages.
    for (const [i, { b, stock, at }] of batches.entries()) {
      const drawn = at.map(({ file, placed, over }): DrawnSheet => ({
        head: `${base(file.name).replace(/_(?:back|face)\.dxf$/, "")}: ${file.times > 1 ? `cut ${file.times} sheets like this` : "cut 1 sheet like this"}. ${n(placed.length, "piece")}${file.times > 1 ? " on each" : ""}.`,
        stop: held,
        pieces: placed.map((p) => { const l = laidPart(p); return { x: p.x, y: p.y, w: l.width, h: l.height, id: p.mark, size: `${say(p.part.width)} x ${say(p.part.height)}`, color: PAINTS[Math.max(0, b.pieces.findIndex((q) => q.of.mark === p.mark)) % PAINTS.length], rings: l.cut, lines: l.grooves }; }),
        left: over.map((r) => ({ ...r, size: `${say(Math.max(r.w, r.h))} x ${say(Math.min(r.w, r.h))}` })),
      }));
      const title = `${b.color && b.color.length < 60 ? `${b.color}: ` : ""}full sheets${held ? ", DO NOT CUT YET" : ""}`;
      entries[`${folder}/Picture of the sheets${batches.length > 1 ? ` ${i + 1}` : ""}.pdf`] = layoutPdf({ title, first: `${n(stock.sheets, "full sheet")} of ${sheetText(b.stock, unit)}, seen from the ${side === "back" ? "back" : "finished face"}, as in the files.`, lines: ["Sizes are those that are cut, with folded edges where there are any. Gray pieces are left over and large enough to keep.", "Drawn to a scale: cut by the files and not by measuring here."], units: unit, width: stock.width, height: stock.height, sheets: drawn });
    }
    const layers = LAYERS.filter((_, i) => all.some(({ placed }) => placed.some(({ part: p }) => [p.cut, p.slits, p.grooves, p.drill, p.fixed, p.slide, p.clips ?? []][i].length)));
    const rooms = batches.map(({ b }) => `${colors.size > 1 ? `${b.color ?? "Panels without a color"}: ` : ""}${sheetText(b.stock, unit)}, ${say(b.stock.gap ?? usualGap(unit))} between two pieces${b.stock.gap === undefined ? " (ASSUMED)" : ""}, ${b.stock.margins ? `${say(b.stock.margins.left)} left, ${say(b.stock.margins.right)} right, ${say(b.stock.margins.top)} top and ${say(b.stock.margins.bottom)} bottom free along the edges` : b.stock.margin ? `${say(b.stock.margin)} free along each edge` : b.stock.margin === undefined ? "nothing free along the edges (NOT ASKED YET)" : "nothing free along the edges, as given"}`);
    entries[`${folder}/READ ME FIRST.txt`] = strToU8(`${[
      `${held ? "DO NOT CUT YET: " : ""}FULL SHEETS${of.length ? ` of ${of.join("; ")}` : ""}: ${n(sheets, "sheet")} in ${n(all.length, "file")}`,
      ...(held ? ["These panels can still change. Every file says so in its name and beside every panel.", ...(reasons.length ? [`Why:\r\n${reasons.map((r) => `  - ${r}`).join("\r\n")}`] : [])] : []),
      ...(batches.some(({ b }) => b.state === "open" && !b.held) ? [`NOT RELEASED: ${NOT_RIGHT}`] : []),
      ...notes,
      "No professional has checked these files. Cut one sheet, measure the panels, and only then cut the rest.",
      "Cut by these files OR by the files of the single panels, never by both: they are the same panels.",
      "All files of a run belong together. A new run lays the panels out again, so never mix sheets of two runs. If some sheets are cut already, say so before anyone makes new files.",
      `Every DXF is one full sheet at full size (1:1). "x 4" in the name means: cut 4 sheets by this file. One drawing unit is one ${unit === "in" ? "inch" : "millimeter"}. 0,0 is the lower left corner of the SHEET, X runs along its long side. The outline of the sheet is not in the files, so that it isn't cut.`,
      `Sheets: ${uniq(rooms).join("; ")}. The cutter has to be narrower than the room between two pieces.${batches.some(({ b }) => b.stock.margin || (b.stock.margins && (b.stock.margins.left || b.stock.margins.right || b.stock.margins.top || b.stock.margins.bottom))) ? " Where the edges are trimmed first, 0,0 is the corner of the sheet BEFORE trimming." : ""}`,
      side === "back" ? "The files show the BACK, as the sheet lies with its finished face down. They are already mirrored: do not mirror them again." : "The files show the FINISHED FACE. Mirror whole sheets if you cut with the finished face down.",
      batches.some(({ b }) => b.stock.turn) ? "Some pieces lie turned by a quarter, as was allowed, so a finish with a direction does not run alike on all of them." : "All pieces lie the same way, so that a finish with a direction runs alike. Lay every sheet with the arrows on its film pointing the same way.",
      `Layers:\r\n${[...layers, NOTE_LAYER].map((l) => `  ${l.name.padEnd(16)} ${l.name === "DRILL" ? "Holes, at the size drawn. Drill them first." : l.what}`).join("\r\n")}`,
      `"Sheet list.xlsx" has the panels on every sheet, how many of each there are in all, and the pieces left over that are at least ${say((o.minLeftover ?? KEEP[unit])[0])} x ${say((o.minLeftover ?? KEEP[unit])[1])}.`,
    ].join("\r\n\r\n")}\r\n`);
  }
  const sheets: FullSheets = { files, sheets: files.reduce((s, f) => s + f.times, 0), held: files.reduce((s, f) => s + (f.held ? f.times : 0), 0), unreleased: files.reduce((s, f) => s + (f.unreleased ? f.times : 0), 0), panels, ...(priorUsedPanels ? { fromLeftovers: priorUsedPanels } : {}), pieces: used.map((u): CutSheet => {
    const many = new Map<string, number>();
    for (const p of u.placed) many.set(p.mark, (many.get(p.mark) ?? 0) + 1);
    return { no: u.no, name: `Leftover piece ${u.no} (${say(u.w)} x ${say(u.h)})`, color: u.color, times: 1, piece: { w: u.w, h: u.h }, panels: [...many].map(([mark, count]) => { const { part } = u.placed.find((p) => p.mark === mark)!; return { mark, count, width: part.width, height: part.height }; }) };
  }), left, notes };
  const main = "READ ME FIRST.txt";
  const words = files.length ? `FULL SHEETS: the folders named "${SHEETS_FOLDER}" have the same panels laid out on full sheets, ${n(sheets.sheets, "sheet")} in ${n(files.length, "file")}. Cut by those files or by those of the single panels, never by both.${stateText(sheets)}${sheets.held || sheets.unreleased ? " The names of the files say so." : ""}` : "";
  const lines = [...(words ? [words] : []), ...above, ...left.map((l) => `ON NO FULL SHEET: ${some(l.panels)}. ${l.why}`)];
  const packed = { ...set.entries, ...entries, ...(set.entries[main] && lines.length ? { [main]: strToU8(`${new TextDecoder().decode(set.entries[main])}\r\n${lines.join("\r\n\r\n")}\r\n`) } : {}) };
  return { zip: zipSync(packed), sheets };
}

/** Portable list of leftover pieces from a job's full-sheet layouts, ready to feed into another job or recut. */
export function leftoversFrom(sheets: FullSheets): Leftover[] {
  return sheets.files.filter((f) => !f.held).flatMap((f) => f.over.map((r) => ({ key: `${f.key}@${r.x.toFixed(1)},${r.y.toFixed(1)}`, w: r.w, h: r.h, times: f.times, color: f.color, turned: f.turned })));
}

/** All at once. Can take seconds for many sizes. */
export function withFullSheets(doc: CadDocument, set: PartSet, o?: FullSheetOptions) {
  const steps = fullSheetSteps(doc, set, o);
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
}
/** The same for a window, which stays usable meanwhile. Undefined when `stop` said so. */
export async function fullSheetsSoon(doc: CadDocument, set: PartSet, o?: FullSheetOptions, stop: () => boolean = () => false) {
  const steps = fullSheetSteps(doc, set, o);
  for (;;) {
    for (const from = Date.now(); Date.now() - from < 25; ) {
      const s = steps.next();
      if (s.done) return s.value;
    }
    await new Promise((go) => setTimeout(go, 0));
    if (stop()) return undefined;
  }
}
/** Which of the sheets are not for the shop yet. */
const stateText = (s: FullSheets) => `${s.held ? (s.held === s.sheets ? " DO NOT CUT any of them yet." : ` DO NOT CUT ${s.held} of them yet, as something is still open.`) : ""}${s.unreleased ? ` ${s.unreleased === s.sheets ? "Nobody has released them yet." : `${s.unreleased} have no open question, but nobody has released them.`}` : ""}`;
/** The outcome in a few sentences, for a notice or a page. */
export function sheetsText(s: FullSheets): string[] {
  return [
    ...(s.files.length ? [`Full sheets: ${n(s.sheets, "sheet")} in ${n(s.files.length, "file")} for ${n(s.panels - (s.fromLeftovers ?? 0), "panel")}.${stateText(s)}`] : []),
    ...s.notes,
    ...s.left.map((l) => `On no full sheet: ${some(l.panels)}. ${l.why}`),
  ];
}
/** For the answer of a command. */
export const toldSheets = (s: FullSheets) => ({ sheets: s.sheets, files: s.files.length, panels: s.panels, notToCutYet: s.held, ...(s.unreleased ? { notReleased: s.unreleased } : {}), ...(s.notes.length ? { notes: s.notes } : {}), ...(s.left.length ? { onNoSheet: s.left } : {}) });
