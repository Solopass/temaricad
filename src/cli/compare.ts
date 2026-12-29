// `tcad compare old new`: what changed between two versions of a PDF, a DXF or a .tcad drawing. The command line is not
// async, so for PDFs `run` starts this file as a program of its own (see pdfPage.ts):
//   bun compare.ts <JSON of PdfAsk>
// The last line it prints is JSON: a PdfAnswer.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { isPdf } from "../io/pdfPage";
import type { UnitSystem } from "../kernel/types";
import { type ComparedView, compareDrawings } from "../state/compareVersions";
import { type ComparedPages, compareFiles, markedDrawing, markedPdf, readDrawings } from "../state/compareFiles";
import { writeAtomic } from "./atomicWrite";
import { openHere } from "./openPdf";

export interface CompareAsk {
  old: string;
  now: string;
  /** Page of the old and the new PDF, from 1. Without them all pages are compared. */
  oldPage?: number;
  page?: number;
  scale?: number;
  /** Where to write the new version with its changes marked. */
  out?: string;
  units?: UnitSystem;
}

/** A change without what is only for drawing it. */
const plain = (v: ComparedView) => v.changes.map(({ no, text, panels, box }) => ({ no, text, ...(panels.length ? { panels } : {}), ...(box ? { box: Object.fromEntries(Object.entries(box).map(([k, n]) => [k, +n.toFixed(2)])) } : {}) }));

/** Throws with what is wrong. */
export function compareCommand(ask: CompareAsk): Record<string, unknown> {
  const read = (path: string) => {
    try {
      return new Uint8Array(readFileSync(path));
    } catch {
      throw new Error(`There is no file "${path}".`);
    }
  };
  const [a, b] = [read(ask.old), read(ask.now)];
  if (isPdf(a) !== isPdf(b)) throw new Error("One of the files is a PDF and the other is a drawing. Compare two PDFs, or two drawings (DXF or .tcad).");
  if (isPdf(a)) {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(ask)], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 30, windowsHide: true });
    const answer = JSON.parse(r.stdout?.toString().trim().split("\n").at(-1) || '{"problem":"The PDFs could not be compared."}') as { problem?: string } & Record<string, unknown>;
    if (answer.problem) throw new Error(answer.problem);
    return answer;
  }
  if (ask.page !== undefined || ask.oldPage !== undefined || ask.scale !== undefined) throw new Error("page, old-page and scale are for PDFs.");
  const { old, now, notes } = readDrawings({ name: ask.old, bytes: a }, { name: ask.now, bytes: b }, ask.units);
  const r = compareDrawings(old, now);
  if (ask.out) writeAtomic(ask.out, markedDrawing(r, basename(ask.now)));
  return { changes: r.views.reduce((n, v) => n + v.changes.length, 0), views: r.views.map((v) => ({ name: v.name, ...(v.unsure ? { unsure: true } : {}), changes: plain(v), notes: v.notes })), ...(notes.length ? { notes } : {}), ...(ask.out ? { file: ask.out } : {}) };
}

async function pdfs(ask: CompareAsk): Promise<Record<string, unknown>> {
  const [a, b] = [await openHere(ask.old), await openHere(ask.now)];
  const pages: ComparedPages[] = await compareFiles(a, b, { ...(ask.page !== undefined || ask.oldPage !== undefined ? { pages: [[ask.oldPage ?? ask.page!, ask.page ?? ask.oldPage!]] } : {}), ...(ask.scale ? { scale: ask.scale } : {}) });
  let marks: string[] = [];
  if (ask.out) {
    const made = markedPdf(new Uint8Array(readFileSync(ask.now)), pages);
    writeAtomic(ask.out, made.pdf);
    marks = made.notes;
  }
  return {
    changes: pages.reduce((n, p) => n + (p.view?.changes.length ?? 0), 0),
    pages: pages.map(({ old, now, view }) => ({ old, new: now, ...(view ? { ...(view.unsure ? { unsure: true } : {}), ...(view.scale ? { scale: view.scale } : {}), changes: plain(view), ...(view.panels.length ? { panels: view.panels } : {}), notes: view.notes } : { notes: [old === null ? "This page is new." : "This page is gone."] }) })),
    ...(marks.length ? { notes: marks } : {}),
    ...(ask.out ? { file: ask.out } : {}),
  };
}

if (import.meta.main) {
  let out: Record<string, unknown>;
  try {
    out = await pdfs(JSON.parse(process.argv[2]) as CompareAsk);
  } catch (e) {
    out = { problem: (e as Error).message };
  }
  process.stdout.write(`\n${JSON.stringify(out)}\n`, () => process.exit(0));
}
