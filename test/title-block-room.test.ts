// The full title block takes room at the right of the sheet: what stands there moves clear of it, or words say so.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session, newDocument } from "../src/api/session";
import { entityBBox } from "../src/kernel/prims";
import { onSheet, onTitle } from "../src/state/fitSheet";
import { activeScale, besidePage, normalizeSheet, sheetBounds } from "../src/state/sheetModel";
import { sheetRoom } from "../src/state/titleBlock";
import { checkTitleBlockRoom } from "../src/state/titleBlockChange";

const WALL = { group: "p", width: "40'", height: "14'", panelWidth: "4'", panelHeight: "7'", name: "South", openings: [{ x: "6'", y: "3'", width: "5'", height: "4'", name: "W1" }] };
function start() {
  const s = new Session(newDocument());
  const run = (c: string, a: object = {}) => {
    const r = execute(s, c, a as Record<string, unknown>);
    if (!r.ok) throw new Error(`${c}: ${r.error?.message}`);
    return r.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const boxes = () => { const beside = besidePage(s.doc); return s.doc.entities.filter((e) => !beside(e)).map((e) => entityBBox(e, s.index.ctx)!); };
  const clear = () => onSheet(s.doc, boxes(), activeScale(s.doc));
  const covered = () => onTitle(s.doc, boxes(), activeScale(s.doc), normalizeSheet(s.doc.sheet));
  return { s, run, clear, covered };
}
const strip = { form: "strip", title: "Job" };

test("a wall and its table move clear of the full title block, in one step", () => {
  const { s, run, clear } = start();
  run("draw.panels", WALL);
  expect(clear()).toBe(true);
  const before = s.doc;
  const r = run("doc.titleBlock", strip);
  expect(clear()).toBe(true);
  expect(r.sheet).toBeTruthy();
  expect(r.warnings).toBeUndefined();
  // The layout is still one that can be changed, and its table still belongs to it.
  expect(run("panels.info", { id: "p" }).layout.name).toBe("South");
  run("undo");
  expect(s.doc.entities).toEqual(before.entities);
  expect(s.doc.sheet).toEqual(before.sheet);
  expect(s.doc.titleBlock).toEqual(before.titleBlock);
});

test("the sheets of its details go along", () => {
  const { s, run, clear } = start();
  run("draw.panels", WALL);
  run("draw.details", { layout: "p" });
  run("draw.flats", { layout: "p" });
  const n = s.doc.layouts!.length;
  expect(n).toBeGreaterThan(0);
  run("doc.titleBlock", strip);
  expect(clear()).toBe(true);
  const beside = besidePage(s.doc);
  const page = sheetBounds(s.doc);
  expect(s.doc.entities.some(beside)).toBe(true);
  for (const e of s.doc.entities) if (beside(e)) expect(entityBBox(e, s.index.ctx)!.minX).toBeGreaterThan(page.maxX);
  for (const l of s.doc.layouts!) {
    const room = sheetRoom(s.doc, l.paper!);
    expect(l.viewports[0].x + l.viewports[0].w).toBeLessThanOrEqual(room.x + room.w + 0.01);
  }
});

test("what can't be moved stays, with a warning", () => {
  const { s, run, covered } = start();
  run("draw.panels", WALL);
  s.load({ ...s.doc, entities: s.doc.entities.map((e, i) => (i ? e : { ...e, locked: true })) });
  const before = s.doc.entities;
  const r = run("doc.titleBlock", strip);
  expect(s.doc.entities).toEqual(before);
  expect(covered()).toBe(true);
  expect(r.warnings[0]).toContain("lies over part of the drawing");
});

test("a drawing out of its way, and other fields, change nothing else", () => {
  const { s, run } = start();
  run("doc.sheet", { paper: "archD", landscape: true });
  run("draw.line", { from: [1000, 20000], to: [5000, 20000] });
  const before = s.doc.entities;
  expect(run("doc.titleBlock", strip)).toEqual({ titleBlock: expect.anything() });
  run("doc.titleBlock", { date: "2026-12-24" });
  expect(s.doc.entities).toEqual(before);
});

test("checkTitleBlockRoom warns when shrinking paper or changing scale puts content under the strip title block", () => {
  const { s, run } = start();
  run("doc.sheet", { paper: "archD", landscape: true });
  run("doc.titleBlock", strip);
  const k = activeScale(s.doc);
  // 550–600 mm in paper coordinates lies clear of archD's right strip, but under archC's right strip.
  run("draw.line", { from: [550 * k, 100 * k], to: [600 * k, 100 * k] });
  expect(checkTitleBlockRoom(s.doc, s.index.ctx)).toBeUndefined();
  run("doc.sheet", { paper: "archC", landscape: true });
  expect(checkTitleBlockRoom(s.doc, s.index.ctx)).toContain("lies over part of the drawing");
});
