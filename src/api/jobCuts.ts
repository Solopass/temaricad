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
import { strToU8, unzipSync, zipSync } from "fflate";
import { fileSafe, materialIn } from "../io/cutFiles";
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
  const full = await fullSheetsSoon(s.doc, cut, { ...(o.together === undefined ? {} : { together: o.together }), ...(o.minLeftover === undefined ? {} : { minLeftover: o.minLeftover }), ...(o.cutSheets?.length ? { cut: o.cutSheets } : {}), ...(o.sheetsFrom === undefined ? {} : { from: o.sheetsFrom }), ...(o.piecesFrom === undefined ? {} : { piecesFrom: o.piecesFrom }), ...(o.priorLeftovers === undefined ? {} : { priorLeftovers: o.priorLeftovers }), call }, o.stop);
  return { ...base, zip: full?.zip ?? cut.zip, ...(full?.sheets ? { sheets: full.sheets } : {}), inFiles: cut.files.reduce((n, f) => n + f.count, 0), files: cut.files.length, left, check };
}

/** What the folder of a color is called among the cutting files. */
export const colorFolder = (name: string) => materialIn(name).slice(0, -" - ".length) || "no color";
/** The drawing of the panels of one color, in a job with several. */
export const colorDrawing = (name: string) => `Drawing - ${fileSafe(name).slice(0, 60)}.tcad`;

/** Several colors become one set, with a folder for each: numbers start again for every color, so nothing of two may lie
 *  together. `each` has the files as they are called in the set. A color without panels has no entry. */
export function joinCuts(colors: { name: string; cuts: JobCuts }[]): { all: JobCuts; each: JobCuts[] } {
  const packed: Record<string, Uint8Array> = {};
  const each = colors.map(({ name, cuts }) => {
    const folder = colorFolder(name);
    const within = (path: string) => `${folder}/${path}`;
    const inner = cuts.zip ? Object.fromEntries(Object.entries(unzipSync(cuts.zip)).map(([k, v]) => [within(k), v])) : {};
    Object.assign(packed, inner);
    const sheets = cuts.sheets && { ...cuts.sheets, files: cuts.sheets.files.map((f) => ({ ...f, name: within(f.name), key: within(f.key) })), pieces: cuts.sheets.pieces.map((p) => ({ ...p, name: within(p.name) })) };
    return { ...cuts, zip: cuts.zip && zipSync(inner), ...(sheets ? { sheets } : {}) };
  });
  const sum = (of: (c: JobCuts) => number) => each.reduce((s, c) => s + of(c), 0);
  const told = <T,>(of: (c: JobCuts, name: string) => T[]) => each.flatMap((c, i) => of(c, colors[i].name));
  const withSheets = each.filter((c) => c.sheets);
  const sheets: JobCuts["sheets"] = withSheets.length ? {
    files: told((c) => c.sheets?.files ?? []),
    pieces: told((c) => c.sheets?.pieces ?? []),
    sheets: sum((c) => c.sheets?.sheets ?? 0),
    held: sum((c) => c.sheets?.held ?? 0),
    unreleased: sum((c) => c.sheets?.unreleased ?? 0),
    panels: sum((c) => c.sheets?.panels ?? 0),
    fromLeftovers: sum((c) => c.sheets?.fromLeftovers ?? 0),
    left: told((c, name) => (c.sheets?.left ?? []).map((l) => ({ ...l, why: `${name}: ${l.why}` }))),
    notes: told((c, name) => (c.sheets?.notes ?? []).map((t) => `${name}: ${t}`)),
  } : undefined;
  if (Object.keys(packed).length) {
    packed["READ ME FIRST.txt"] = strToU8(`${[
      `CUTTING FILES OF ${colors.length} COLORS`,
      "Each color has a folder of its own. Panel numbers start again at P-1 for every color, so a number means nothing without its color: never put files, sheets or panels of two folders together.",
      "In each folder, read its READ ME FIRST before anyone cuts. The name of the color is in front of every DXF file.",
      ...colors.map(({ name }, i) => `${colorFolder(name)}: ${each[i].zip ? `${each[i].inFiles} of ${each[i].panels} panels have a file.` : "no cutting files."}`),
    ].join("\r\n\r\n")}\r\n`);
  }
  const all: JobCuts = {
    doc: each[0].doc,
    zip: Object.keys(packed).length ? zipSync(packed) : null,
    panels: sum((c) => c.panels),
    inFiles: sum((c) => c.inFiles),
    files: sum((c) => c.files),
    left: told((c, name) => c.left.map((l) => ({ ...l, why: `${name}: ${l.why}` }))),
    renamed: told((c, name) => c.renamed.map((r) => ({ from: `${name} ${r.from}`, to: r.to }))),
    // Numbers of two colors are alike, so they are looked up color by color (`each`).
    numbers: new Map(),
    check: told((c, name) => c.check.map((t) => `${name}: ${t}`)),
    pieces: told((c) => c.pieces),
    side: each[0].side,
    ...(sheets ? { sheets } : {}),
  };
  return { all, each };
}
