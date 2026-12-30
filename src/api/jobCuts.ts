// The counted panels of a job as a drawing, and a cutting file for every panel number. The drawing is made apart from any
// open one, with the same commands that a person would run one after the other: cutlist.draw, panels.number, panels.cut.
import { type CutExtra, type CutFixes, type CutFold, type CutHardware, type CutStock, isEmpty } from "../kernel/cutFixes";
import type { CadDocument } from "../kernel/types";
import { type CutList, type CutPage, shownName } from "../state/cutList";
import { drawArgs, originOf } from "../state/cutPanels";
import { type FullSheets, type CutSheet, type Leftover, type SheetPiece, fullSheetsSoon } from "../state/fullSheets";
import type { PanelState } from "../state/openQuestions";
import { drawnParts, partFiles } from "../state/panelParts";
import type { OpenPdf } from "../state/pdfFile";
import type { Side } from "../io/cutFiles";
import { execute } from "./commands";
import { Session, newDocument } from "./session";

export interface JobCuts {
  doc: CadDocument;
  /** Null when nothing can be cut; `left` says why. */
  zip: Uint8Array | null;
  /** Panels on the drawing, and those that a file is for. */
  panels: number;
  inFiles: number;
  /** How many files. */
  files: number;
  left: { panels: string[]; why: string }[];
  /** Panels with one number that are not alike got numbers of their own. */
  renamed: { from: string; to: string }[];
  /** The number each panel has there, by its key on the list. */
  numbers: Map<string, string>;
  check: string[];
  /** What each file is made from, and from which side they show it. */
  pieces: SheetPiece[];
  side: Side;
  /** The same panels laid out on full sheets. Missing when nobody gave the size of one. */
  sheets?: FullSheets;
}
export interface JobCutsOptions {
  /** The type and color, as the list calls it. */
  color: string;
  /** What it is called on the lists, where it only has a value on the sheets. */
  name?: string;
  pages: CutPage[];
  pdf: CutFixes["pdf"];
  open: () => Promise<OpenPdf>;
  /** Corrections. They go into the drawing, so that a list counted with it is the same. */
  fixes?: CutFixes;
  fold?: CutFold;
  /** What one fold takes off, mm. */
  bend?: number;
  waste?: number;
  stock?: CutStock;
  hardware?: CutHardware;
  /** How many full sheets the list counts. */
  together?: number;
  /** Minimum [short, long] size (mm) for leftover pieces to keep. */
  minLeftover?: [short: number, long: number];
  /** Full sheets already cut in the shop, and the highest sheet number given so far. */
  cutSheets?: CutSheet[];
  sheetsFrom?: number;
  piecesFrom?: number;
  /** Leftover pieces from a prior job to consume before cutting new full sheets. */
  priorLeftovers?: Leftover[];
  /** Asked now and then. True: the full sheets are left, as nobody waits for them any more. */
  stop?: () => boolean;
  /** What each panel waits for, by its key on the list. */
  states: Map<string, PanelState>;
}

/** Throws with what is wrong. */
export async function jobCuts(list: CutList, o: JobCutsOptions): Promise<JobCuts> {
  const blank = newDocument();
  const was = o.fixes ?? { pdf: o.pdf, panels: [], areas: [], sizes: [], added: [] };
  // What the job says goes before what an older drawing says about this color. What only the drawing knows stays.
  const old = was.extras?.find((e) => e.color?.toLowerCase() === o.color.toLowerCase());
  const given: CutExtra = { color: o.color, ...(o.fold ? { fold: o.fold } : {}), ...(o.bend === undefined ? {} : { bend: o.bend }), ...(o.waste === undefined ? {} : { waste: o.waste }), ...(o.stock ? { stock: o.stock } : {}), ...(o.hardware ? { hardware: { ...old?.hardware, ...o.hardware } } : {}) };
  const extras = o.fold || o.bend !== undefined || o.waste !== undefined || o.stock || o.hardware ? [...(was.extras ?? []).filter((e) => e !== old), { ...old, ...given }] : was.extras;
  const fixes: CutFixes = { ...was, pdf: o.pdf, ...(extras?.length ? { extras } : {}) };
  const any = !isEmpty(fixes);
  const s = new Session({ ...blank, ...(list.units === "mm" ? { units: "mm" as const, standard: "ISO" as const } : {}), ...(any ? { cutFixes: [fixes] } : {}) });
  const run = <T>(name: string, args: Record<string, unknown>): T => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as T;
  };
  const drawn = run<{ panels: number; check?: string[] }>("cutlist.draw", await drawArgs(list, o.color, o.pages, o.pdf, o.open));
  const { changed } = run<{ changed: { from: string; to: string }[] }>("panels.number", {});
  // As panels.cut does, sorted by what waits for an answer.
  const parts = drawnParts(s.doc, s.index.ctx);
  const numbers = new Map(parts.found.panels.flatMap((p) => { const key = originOf(p.e)?.key; return key && p.mark ? [[key, p.mark] as const] : []; }));
  const call = (color: string) => o.name ?? shownName(color);
  const cut = partFiles(s.doc, parts, { state: (p) => o.states.get(originOf(p.e)?.key ?? ""), call });
  const base = { doc: s.doc, panels: drawn.panels, numbers, pieces: cut.pieces, side: cut.side, renamed: changed.map(({ from, to }) => ({ from, to })) };
  const left = cut.left.map(({ panels, why }) => ({ panels, why }));
  const check = [...new Set([...(drawn.check ?? []), ...cut.check])];
  if (!cut.files.length) return { ...base, zip: null, inFiles: 0, files: 0, left, check: [...check, "There is nothing to cut."] };
  const full = await fullSheetsSoon(s.doc, cut, { ...(o.together === undefined ? {} : { together: o.together }), ...(o.minLeftover === undefined ? {} : { minLeftover: o.minLeftover }), ...(o.cutSheets?.length ? { cut: o.cutSheets, ...(o.sheetsFrom === undefined ? {} : { from: o.sheetsFrom }), ...(o.piecesFrom === undefined ? {} : { piecesFrom: o.piecesFrom }) } : {}), ...(o.priorLeftovers === undefined ? {} : { priorLeftovers: o.priorLeftovers }), call }, o.stop);
  return { ...base, zip: full?.zip ?? cut.zip, ...(full?.sheets ? { sheets: full.sheets } : {}), inFiles: cut.files.reduce((n, f) => n + f.count, 0), files: cut.files.length, left, check };
}
