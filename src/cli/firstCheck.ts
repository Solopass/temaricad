// `tcad firstcheck sheets.pdf --asked "..."`: what to know and what to ask before a job on a sheet set starts.
// The command line is not async, so `run` starts this file as a program of its own (see pdfPage.ts):
//   bun firstCheck.ts <JSON of CheckAsk>
// The last line it prints is JSON: the answer, or { problem }.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { type CutPage, readCutPage } from "../state/cutList";
import { CHECK_WARNING, USUAL_QUESTIONS, firstCheck, questionsText } from "../state/firstCheck";
import { firstCheckPdf } from "../state/firstCheckFiles";
import { writeAtomic } from "./atomicWrite";
import { openHere } from "./openPdf";

export interface CheckAsk {
  pdf: string;
  /** What whoever gave the job wrote. */
  asked?: string;
  /** From 1. Default: all. */
  pages?: number[];
  /** Also ask what no sheet says. */
  usual?: boolean;
  /** Where to write the PDF with the places marked. */
  out?: string;
}

/** Throws with what is wrong. */
export function firstCheckCommand(ask: CheckAsk): Record<string, unknown> {
  try {
    readFileSync(ask.pdf);
  } catch {
    throw new Error(`There is no file "${ask.pdf}".`);
  }
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(ask)], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28, windowsHide: true });
  const answer = JSON.parse(r.stdout?.toString().trim().split("\n").at(-1) || '{"problem":"The PDF could not be read."}') as { problem?: string } & Record<string, unknown>;
  if (answer.problem) throw new Error(answer.problem);
  return answer;
}

async function make(ask: CheckAsk): Promise<Record<string, unknown>> {
  const pdf = await openHere(ask.pdf);
  const wanted = [...new Set(ask.pages ?? Array.from({ length: pdf.pages }, (_, i) => i + 1))].sort((a, b) => a - b);
  const none = wanted.find((k) => k > pdf.pages);
  if (none) throw new Error(`There is no page ${none}: the PDF has ${pdf.pages}.`);
  const pages: CutPage[] = [];
  for (const k of wanted) pages.push(await readCutPage(pdf, k));
  const r = firstCheck(pages, ask.asked, pdf.pages);
  const notes: string[] = [];
  if (ask.out) {
    const made = firstCheckPdf(new Uint8Array(readFileSync(ask.pdf)), r.findings);
    writeAtomic(ask.out, made.pdf);
    notes.push(...made.notes);
  }
  return {
    pages: r.pages.map((p) => ({ page: p.page, sheet: p.sheet, scaleWritten: p.named, scaleTrue: p.scale === null ? null : +p.scale.toFixed(2), sizes: p.sizes })),
    findings: r.findings.map((f) => ({ no: f.no, kind: f.kind, text: f.text, ...(f.ask ? { ask: f.ask } : {}), places: f.places.map((p) => ({ page: p.page, box: [p.box.minX, p.box.minY, p.box.maxX, p.box.maxY].map((v) => +v.toFixed(1)) })) })),
    message: questionsText(r.findings, basename(ask.pdf), ask.usual ? USUAL_QUESTIONS : []),
    notes: [CHECK_WARNING, ...notes],
    ...(ask.out ? { marked: ask.out } : {}),
  };
}

if (import.meta.main) {
  let out: Record<string, unknown>;
  try {
    out = await make(JSON.parse(process.argv[2]) as CheckAsk);
  } catch (e) {
    out = { problem: (e as Error).message };
  }
  process.stdout.write(`\n${JSON.stringify(out)}\n`, () => process.exit(0));
}
