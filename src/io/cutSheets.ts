// CNC parts laid out on sheets of material: a DXF for every sheet, with 0,0 at the corner of the sheet. Where the parts
// go is worked out in kernel/nest; what a part is comes from the check of the drawing (cutShapes).
import { strToU8, zipSync } from "fflate";
import type { CutPath } from "../kernel/cutPaths";
import { FLAT, type NestChoice, type NestPart, type Placed, nestParts, turned } from "../kernel/nest";
import { type Prim, type SegPrim, bulgeArc, primBBox, primPoint, unionBox } from "../kernel/prims";
import { interiorPoint, pointInRing } from "../kernel/regionOps";
import type { BBox, CadDocument, Id } from "../kernel/types";
import { MM_PER } from "../kernel/units";
import type { Vec2 } from "../kernel/vec";
import { type CutCheck, cutShapesDxf } from "./cutShapes";

export type SheetChoice = NestChoice;
/** The most parts, copies counted, that are laid out at once. */
export const MAX_PIECES = 500;
export const MAX_SHEET = 10_000;

/** Common sheets, mm, upright: the grain of plywood runs along the long side. */
export const usualSheet = (unit: "in" | "mm"): [number, number] => (unit === "in" ? [48 * MM_PER.in, 96 * MM_PER.in] : [1220, 2440]);
/** Room between parts: 1/2" for a router, or twice a wider cutter; 1/4" for a beam. */
export const usualGap = (unit: "in" | "mm", cutter: number) => (cutter > 0 ? Math.max(unit === "in" ? MM_PER.in / 2 : 12, 2 * cutter) : unit === "in" ? MM_PER.in / 4 : 6);
/** Room along the edge of the sheet: 1/2" for a router, 1/4" for a beam. */
export const usualMargin = (unit: "in" | "mm", cutter: number) => (unit === "in" ? MM_PER.in : 24) / (cutter > 0 ? 2 : 4);

export interface CutSheets extends NestChoice {
  unit: "in" | "mm";
  /** What is cut from each sheet, at its place on the sheet. */
  sheets: { paths: CutPath[]; parts: number; nested?: number }[];
  parts: number;
  /** Part of the material that ends up in parts, 0 to 1. */
  used: number;
  /** Why there are no sheets. */
  problems: { message: string; ids: Id[]; at?: Vec2 }[];
  /** Shapes that are left out, because they lie on no part. */
  stray: Id[];
}

const primsOfPath = (p: CutPath): Prim[] =>
  p.circle
    ? [{ t: "arc", c: p.circle.c, r: p.circle.r, start: 0, sweep: Math.PI * 2 }]
    : p.points.slice(0, p.closed ? undefined : -1).map((a, i): Prim => {
        const b = p.points[(i + 1) % p.points.length];
        return a.bulge ? bulgeArc(a, b, a.bulge) : { t: "seg", a, b };
      });
const boxOf = (p: CutPath): BBox => primsOfPath(p).map((x) => primBBox(x)!).reduce(unionBox);

/** Points along a path that are never further than FLAT off it. A closed one ends before its first point. */
function flatOf(p: CutPath): Vec2[] {
  const out: Vec2[] = [];
  const back = (i: number) => !p.circle && (p.points[i].bulge ?? 0) < 0;
  primsOfPath(p).forEach((x, i) => {
    if (x.t !== "arc") return void out.push((x as SegPrim).a);
    const n = Math.max(2, Math.ceil(x.sweep / (2 * Math.acos(Math.max(0, 1 - FLAT / Math.max(x.r, FLAT))))));
    for (let k = 0; k < n; k++) out.push(primPoint(x, x.start + (x.sweep * (back(i) ? n - k : k)) / n));
  });
  if (!p.closed) out.push(p.points[p.points.length - 1]);
  return out;
}

interface Whole extends NestPart {
  paths: CutPath[];
}

/** Every part with its holes and what else is cut in it. */
function partsOf(r: CutCheck): { parts: Whole[]; stray: Id[]; shared: CutPath[] } {
  const rings = r.paths.filter((p) => p.closed && !p.shallow).map((p) => ({ p, flat: flatOf(p), box: boxOf(p) }));
  const parts = rings.filter((x) => x.p.depth! % 2 === 0).map((x) => ({ ...x, holes: [] as Vec2[][], extra: [] as Vec2[][], paths: [x.p] }));
  // The part that lies deepest around a point.
  const at = (q: Vec2, depth = Infinity) =>
    parts
      .filter((x) => x.p.depth! < depth && q.x >= x.box.minX && q.x <= x.box.maxX && q.y >= x.box.minY && q.y <= x.box.maxY && pointInRing(q, x.flat))
      .sort((a, b) => b.p.depth! - a.p.depth!)[0];
  for (const h of rings) {
    if (h.p.depth! % 2 === 0) continue;
    const owner = at(interiorPoint(h.flat), h.p.depth!);
    owner?.holes.push(h.flat);
    owner?.paths.push(h.p);
  }
  const stray: Id[] = [];
  const shared: CutPath[] = [];
  for (const p of r.paths) {
    if (p.closed && !p.shallow) continue;
    const flat = flatOf(p);
    const line = p.closed ? [...flat, flat[0]] : flat;
    const looks = line.flatMap((a, i) => (i ? [0.02, 0.25, 0.5, 0.75, 0.98].map((f) => ({ x: line[i - 1].x + (a.x - line[i - 1].x) * f, y: line[i - 1].y + (a.y - line[i - 1].y) * f })) : []));
    if (p.closed) looks.push(interiorPoint(flat));
    const on = new Set(looks.map((q) => at(q)).filter((x) => x && !x.holes.some((h) => looks.every((q) => pointInRing(q, h)))));
    if (!on.size) stray.push(...p.ids);
    else if (on.size > 1) shared.push(p);
    else
      for (const x of on) {
        x!.extra.push(line);
        x!.paths.push(p);
      }
  }
  return { stray, shared, parts: parts.map((x) => ({ rings: [x.flat, ...x.holes], extra: x.extra, paths: x.paths, box: x.paths.map(boxOf).reduce(unionBox) })) };
}

const ringArea = (r: Vec2[]) => Math.abs(r.reduce((s, a, i) => s + a.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * a.y, 0)) / 2;

export function cutSheets(r: CutCheck, o: SheetChoice): CutSheets {
  const say = (mm: number) => (r.unit === "in" ? +(mm / MM_PER.in).toFixed(3) : +mm.toFixed(1));
  const none = (...problems: CutSheets["problems"]): CutSheets => ({ ...o, unit: r.unit, sheets: [], parts: 0, used: 0, problems, stray: [] });
  if (!r.paths.length) return none({ message: "There is nothing to cut in what you chose.", ids: [] });
  if (!r.ready) return none({ message: "The drawing is not ready to cut yet, so its parts can't be laid out. Put right what the list names first.", ids: [] });
  const { parts, stray, shared } = partsOf(r);
  if (shared.length) return none(...shared.map((p) => ({ message: "A groove or line that isn't cut through runs over more than one part. Draw it on each part by itself.", ids: p.ids, at: p.points[0] })));
  if (!parts.length) return none({ message: "There is no part with a closed outline that is cut through.", ids: [] });
  if (parts.length * o.copies > MAX_PIECES) return none({ message: `That makes ${parts.length * o.copies} parts. At most ${MAX_PIECES} can be laid out at once.`, ids: [] });
  if (o.width - 2 * o.margin < 1 || o.height - 2 * o.margin < 1) return none({ message: "The free edge leaves nothing of the sheet.", ids: [] });
  const nest = nestParts(parts, o);
  if (nest.tooLarge.length)
    return none(
      ...nest.tooLarge.map(({ part, turned: fits }) => {
        const { box, paths } = parts[part];
        return {
          message: `A part of ${say(box.maxX - box.minX)} x ${say(box.maxY - box.minY)} ${r.unit} doesn't fit on a sheet of ${say(o.width)} x ${say(o.height)} ${r.unit} with ${say(o.margin)} ${r.unit} free along the edge.${fits ? " It does fit when parts may be turned a quarter." : ""}`,
          ids: [...new Set(paths.flatMap((p) => p.ids))],
          at: { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 },
        };
      }),
    );
  const material = parts.map((p) => ringArea(p.rings[0]) - p.rings.slice(1).reduce((s, h) => s + ringArea(h), 0));
  return {
    ...o,
    unit: r.unit,
    problems: [],
    stray,
    parts: parts.length * o.copies,
    used: (material.reduce((s, a) => s + a, 0) * o.copies) / (nest.sheets.length * o.width * o.height),
    sheets: nest.sheets.map((placed) => {
      const res = laid(parts, placed);
      return { parts: placed.length, paths: res.paths, ...(res.nested ? { nested: res.nested } : {}) };
    }),
  };
}

function laid(parts: Whole[], placed: Placed[]): { paths: CutPath[]; nested: number } {
  const all = placed.map((at) => {
    const move = <P extends Vec2>(p: P): P => {
      const t = turned(p, at.turn);
      return { ...p, x: t.x + at.dx, y: t.y + at.dy };
    };
    const base = parts[at.part].paths[0].depth!;
    return parts[at.part].paths.map((p): CutPath => ({ ...p, points: p.points.map(move), ...(p.circle ? { circle: { c: move(p.circle.c), r: p.circle.r } } : {}), ...(p.depth === undefined ? {} : { depth: p.depth - base }) }));
  });
  // A part in the hole of another is cut before that hole, while everything still holds together.
  const outer = all.map(([p]) => ({ flat: flatOf(p), box: boxOf(p) }));
  let nested = 0;
  const paths = all.flatMap((paths, i) => {
    const q = interiorPoint(outer[i].flat);
    const [w, h] = [outer[i].box.maxX - outer[i].box.minX, outer[i].box.maxY - outer[i].box.minY];
    const around = outer.filter((x, k) => k !== i && x.box.maxX - x.box.minX > w && x.box.maxY - x.box.minY > h && pointInRing(q, x.flat)).length;
    if (around > 0) nested++;
    return paths.map((p) => (p.depth === undefined ? p : { ...p, depth: p.depth + 2 * around }));
  });
  return { paths, nested };
}

const sheetName = (s: CutSheets, i: number) => `Sheet ${i + 1} of ${s.sheets.length}`;

/** The parts of a sheet with their holes, or what else is cut in them, as the `d` of an SVG path, y down from the top of the sheet. */
export function sheetPath(s: CutSheets, i: number, what: "parts" | "lines"): string {
  const n = (v: number) => +v.toFixed(2);
  return s.sheets[i].paths.filter((p) => (p.closed && !p.shallow) === (what === "parts")).map((p) => `M${flatOf(p).map((q) => `${n(q.x)} ${n(s.height - q.y)}`).join("L")}${p.closed ? "Z" : ""}`).join("");
}

function picture(s: CutSheets): string {
  const text = Math.max(s.width, s.height) / 40;
  const step = s.width + text * 2;
  const total = [step * s.sheets.length - text * 2, s.height + text * 2];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-text} ${-text * 2} ${total[0] + text * 2} ${total[1] + text}" font-family="sans-serif" font-size="${text}"><rect x="${-text}" y="${-text * 2}" width="100%" height="100%" fill="#fff"/>${s.sheets
    .map((_, i) => `<g transform="translate(${step * i} 0)"><text y="${-text / 2}">${sheetName(s, i)}</text><rect width="${s.width}" height="${s.height}" fill="#f4ead7" stroke="#888" stroke-width="${text / 12}"/><path d="${sheetPath(s, i, "parts")}" fill="#fff" fill-rule="evenodd" stroke="#000" stroke-width="${text / 12}"/><path d="${sheetPath(s, i, "lines")}" fill="none" stroke="#06c" stroke-width="${text / 12}"/></g>`)
    .join("")}</svg>\n`;
}

/** A zip with a DXF for every sheet, a picture of them all and what the shop has to know. */
export function cutSheetFiles(doc: CadDocument, r: CutCheck, s: CutSheets, plainNames = false): { zip: Uint8Array; files: string[] } {
  const u = (mm: number) => `${s.unit === "in" ? +(mm / MM_PER.in).toFixed(4) : +mm.toFixed(2)}`;
  const zip: Record<string, Uint8Array> = {};
  const files = s.sheets.map((x, i) => {
    const name = `${sheetName(s, i)}.dxf`;
    zip[name] = strToU8(cutShapesDxf(doc, { ...r, paths: x.paths }, { keepPlace: true, plainNames }));
    return name;
  });
  zip["Picture of the sheets.svg"] = strToU8(picture(s));
  const deep = r.works.some((w) => w.kind !== "through");
  zip["READ ME FIRST.txt"] = strToU8(
    `${[
      `PARTS ON SHEETS: ${s.parts} ${s.parts === 1 ? "part" : "parts"} on ${s.sheets.length} ${s.sheets.length === 1 ? "sheet" : "sheets"} of ${u(s.width)} x ${u(s.height)} ${s.unit}`,
      `Every DXF is one sheet at full size (1:1). One drawing unit is one ${s.unit === "in" ? "inch" : "millimeter"}. 0,0 is the lower left corner of the SHEET, not of the parts. X runs along its ${u(s.width)} ${s.unit} side and Y along its ${u(s.height)} ${s.unit} side.`,
      "The outline of the sheet is not in the files, so that it isn't cut.",
      `At least ${u(s.gap)} ${s.unit} is free between two parts, and ${u(s.margin)} ${s.unit} along the edge of the sheet. Clamps and screws must stay clear of the parts.`,
      s.turn === "any" ? "Parts may be turned by a quarter, so the grain does not run the same way in all of them." : s.turn === "half" ? "Parts may be turned end for end, never by a quarter: the grain runs as in the drawing. Lay the sheets as the files show them." : "No part was turned. Lay the sheets as the files show them.",
      "The lines are the true edges of the parts. Set the cutter, the side of the line, the depths and the tabs in the machine's own program. Cut a part that lies in the hole of another one before that hole.",
      ...s.sheets.flatMap((sh, i) => (sh.nested ? [`Cut order check — ${sheetName(s, i)}: ${sh.nested} ${sh.nested === 1 ? "part lies" : "parts lie"} inside another part's hole. Cut nested inner parts before the hole and outer contour around them.`] : [])),
      ...(deep ? ["Not everything is cut through. See the layers of the files, and check every depth."] : []),
      "All parts must be of the same material and thickness.",
    ].join("\r\n\r\n")}\r\n`,
  );
  return { zip: zipSync(zip), files };
}
