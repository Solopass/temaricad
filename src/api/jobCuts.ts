// The counted panels of a job as a drawing, and a cutting file for every panel number. The drawing is made apart from any
// open one, with the same commands that a person would run one after the other: cutlist.draw, panels.number, panels.cut.
import type { CutExtra, CutFixes, CutFold, CutStock } from "../kernel/cutFixes";
import type { CadDocument } from "../kernel/types";
import { fromBase64 } from "../io/base64";
import type { CutList, CutPage } from "../state/cutList";
import { drawArgs } from "../state/cutPanels";
import type { OpenPdf } from "../state/pdfFile";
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
  check: string[];
}
export interface JobCutsOptions {
  /** The type and color, as the list calls it. */
  color: string;
  pages: CutPage[];
  pdf: CutFixes["pdf"];
  open: () => Promise<OpenPdf>;
  /** Corrections. They go into the drawing, so that a list counted with it is the same. */
  fixes?: CutFixes;
  fold?: CutFold;
  waste?: number;
  stock?: CutStock;
}

/** Throws with what is wrong. */
export async function jobCuts(list: CutList, o: JobCutsOptions): Promise<JobCuts> {
  const blank = newDocument();
  const given: CutExtra = { color: o.color, ...(o.fold ? { fold: o.fold } : {}), ...(o.waste === undefined ? {} : { waste: o.waste }), ...(o.stock ? { stock: o.stock } : {}) };
  const was = o.fixes ?? { pdf: o.pdf, panels: [], areas: [], sizes: [], added: [] };
  // What the job says goes before what an older drawing says about this color. What only the drawing knows, such as a bend, stays.
  const old = was.extras?.find((e) => e.color?.toLowerCase() === o.color.toLowerCase());
  const extras = o.fold || o.waste !== undefined || o.stock ? [...(was.extras ?? []).filter((e) => e !== old), { ...old, ...given }] : was.extras;
  const fixes: CutFixes = { ...was, pdf: o.pdf, ...(extras?.length ? { extras } : {}) };
  const any = fixes.panels.length || fixes.areas.length || fixes.sizes.length || fixes.added.length || extras?.length;
  const s = new Session({ ...blank, ...(list.units === "mm" ? { units: "mm" as const, standard: "ISO" as const } : {}), ...(any ? { cutFixes: [fixes] } : {}) });
  const run = <T>(name: string, args: Record<string, unknown>): T => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as T;
  };
  const drawn = run<{ panels: number; check?: string[] }>("cutlist.draw", await drawArgs(list, o.color, o.pages, o.pdf, o.open));
  const { changed } = run<{ changed: { from: string; to: string }[] }>("panels.number", {});
  const cut = execute(s, "panels.cut", {});
  const base = { doc: s.doc, panels: drawn.panels, renamed: changed.map(({ from, to }) => ({ from, to })) };
  if (!cut.ok) return { ...base, zip: null, inFiles: 0, files: 0, left: [], check: [...(drawn.check ?? []), cut.error.message] };
  const r = cut.data as { inFiles: number; files: unknown[]; left?: { panels: string[]; why: string }[]; check: string[]; base64: string };
  return { ...base, zip: fromBase64(r.base64), inFiles: r.inFiles, files: r.files.length, left: r.left ?? [], check: [...new Set([...(drawn.check ?? []), ...r.check])] };
}
