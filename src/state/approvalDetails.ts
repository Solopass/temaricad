// How the panels attach, on the D sheets of the approval set (state/approvalSet). Nothing about a job's own system is known,
// so there is either what the user chose: the general details, marked as typical, or pages of their own PDF. Never a guess.
import { type Mark, buildDisplayList } from "../io/plot";
import { newDocument } from "../api/session";
import { type DetailKind, type PanelDetails, DETAIL_KINDS, detailDefaults, readDetails } from "../kernel/panelDetails";
import { sizeText } from "../kernel/panels";
import { type CutFold, SIDES, firstOf, secondOf } from "../kernel/cutFixes";
import type { Vec2 } from "../kernel/vec";
import type { SheetUnits } from "../kernel/sheetDims";
import { MM_PER } from "../kernel/units";
import { detailScale, detailShapes } from "./panelDetails";
import type { OpenPdf } from "./pdfFile";

/** The user's own pages, as they are kept with the job. */
export const DETAILS_FILE = "Attachment details.pdf";
export const MOST_PAGES = 8;
export const ATTACH = ["composite", "phenolic", "both"] as const;
export type Attach = (typeof ATTACH)[number];
/** Joints, bottom, top, corner and window. Inside corners, doors and the change of material are asked for by name. */
export const USUAL_KINDS: DetailKind[] = ["joint-across", "joint-up", "base", "top", "corner", "head", "sill", "jamb"];
export const systemsOf = (a: unknown): PanelDetails["system"][] => (a === "both" ? ["composite", "phenolic"] : a === "composite" || a === "phenolic" ? [a] : []);
export const kindsOf = (chosen: unknown): DetailKind[] => {
  const known = Array.isArray(chosen) ? DETAIL_KINDS.filter((k) => chosen.includes(k)) : [];
  return known.length ? known : USUAL_KINDS;
};

/** One page as a picture. */
export interface DetailPage {
  image: string;
  w: number;
  h: number;
  /** Which page of the PDF. */
  page: number;
}
/** Draws the chosen pages, or all of them, of the user's own PDF. */
export async function detailPages(open: Pick<OpenPdf, "pages" | "read">, chosen?: number[]): Promise<DetailPage[]> {
  const wanted = chosen?.length ? [...new Set(chosen)] : Array.from({ length: open.pages }, (_, k) => k + 1);
  const none = wanted.find((k) => !Number.isInteger(k) || k < 1 || k > open.pages);
  if (none !== undefined) throw new Error(`There is no page ${none} in the PDF of details: it has ${open.pages}.`);
  if (wanted.length > MOST_PAGES) throw new Error(`At most ${MOST_PAGES} pages of details go into a set, and ${wanted.length} were asked for. Say which pages.`);
  const out: DetailPage[] = [];
  for (const page of wanted) {
    const { image, w, h } = await open.read(page);
    out.push({ image, w, h, page });
  }
  return out;
}

/** The folded edge that most sides have, if the general details can draw it. */
function returnsOf(fold: CutFold | undefined): number[] | null {
  if (!fold) return null;
  const sides = SIDES.filter((s) => firstOf(fold, s) > 0);
  if (!sides.length) return null;
  const ways = sides.map((s) => [firstOf(fold, s), secondOf(fold, s)]);
  const [first, second] = [...ways].sort((a, b) => ways.filter((w) => `${w}` === `${b}`).length - ways.filter((w) => `${w}` === `${a}`).length)[0];
  if (first < 15 || first > 100 || (second && (second < 10 || second > 100))) return null;
  return second ? [first, second] : [first];
}

export interface TypicalSheet {
  marks: Mark[];
  system: PanelDetails["system"];
  /** The sizes on it that are nobody's, in words. */
  assumed: string;
}
/** Words are drawn this much larger than in a drawing, so that the smallest are 3 mm. The pictures stay at half size. */
const UP = 1.2;
const HALF_SIZE = 2;

const moved = (m: Mark, to: (p: Vec2) => Vec2): Mark => {
  switch (m.t) {
    case "stroke": return { ...m, pts: m.pts.map(to), pen: m.pen };
    case "fill": return { ...m, rings: m.rings.map((r) => r.map(to)) };
    case "image": return { ...m, at: [to(m.at[0]), to(m.at[1]), to(m.at[2])], rings: m.rings.map((r) => r.map(to)) };
    case "dot": return { ...m, p: to(m.p), r: m.r * UP };
    case "text": return { ...m, pos: to(m.pos), height: m.height * UP };
  }
};

/** The general details of one or both materials, as many sheets as they need, with what had to be taken as typical. */
export function typicalSheets(o: { attach: unknown; kinds?: unknown; units: SheetUnits; fold?: CutFold; room: { x0: number; y0: number; x1: number; y1: number } }): TypicalSheet[] {
  const units = o.units === "in" ? "architectural" : "mm";
  const { room } = o;
  const [W, H] = [room.x1 - room.x0, room.y1 - room.y0];
  const sheets: TypicalSheet[] = [];
  const say = (mm: number) => sizeText(mm, units) + (units === "mm" ? " MM" : "");
  for (const system of systemsOf(o.attach)) {
    const base = detailDefaults(system, units);
    const returns = system === "composite" ? returnsOf(o.fold) : null;
    // The change from composite to phenolic is drawn with the composite ones.
    const kinds = kindsOf(o.kinds).filter((k) => system === "composite" || k !== "transition");
    if (!kinds.length) continue;
    const spec = readDetails({ details: kinds, ...(returns ? { returns } : {}), scale: HALF_SIZE * UP }, base);
    const assumed = system === "composite"
      ? `Composite: ${say(spec.joint)} joint, ${+spec.panel.toFixed(1)} mm panel, ${say(spec.insulation)} insulation${returns ? "" : `, ${say(spec.returns[0] ?? MM_PER.in)} folded edge`}.`
      : `Phenolic: ${say(spec.joint)} joint, ${+spec.panel.toFixed(1)} mm board, ${say(spec.cavity)} air space, ${say(spec.insulation)} insulation.`;
    const draw = (details: DetailKind[], columns: number) => {
      let next = 0;
      const shapes = detailShapes({ units }, { ...spec, details, columns }, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, { newId: () => `d${next++}`, layerId: "layer-1", k: 1, groups: ["details"] });
      const doc = newDocument();
      const list = buildDisplayList({ ...doc, units, layers: doc.layers.map((l) => ({ ...l, scale: 1 })), entities: shapes }, {}, 0.02);
      return { list, w: (list.bbox!.maxX - list.bbox!.minX) * UP, h: (list.bbox!.maxY - list.bbox!.minY) * UP };
    };
    for (let from = 0; from < kinds.length;) {
      // As many on a sheet as fit at full size.
      let best: ReturnType<typeof draw> | null = null;
      let count = Math.min(8, kinds.length - from);
      for (; count > 0 && !best; count--) {
        for (const columns of [4, 3, 2, 1]) {
          const d = draw(kinds.slice(from, from + count), columns);
          if (d.w <= W && d.h <= H) { best = d; break; }
        }
        if (best) break;
      }
      // One alone that is too large is made smaller, and says so.
      const d = best ?? draw(kinds.slice(from, from + 1), 1);
      const k = Math.min(1, W / d.w, H / d.h);
      const { bbox } = d.list;
      const to = (p: Vec2): Vec2 => ({ x: room.x0 + (p.x - bbox!.minX) * UP * k, y: room.y1 - (bbox!.maxY - p.y) * UP * k });
      const scale = k < 0.999 ? "NOT TO SCALE" : `SCALE: ${detailScale(HALF_SIZE, { units })}`;
      const marks = d.list.marks.map((m) => {
        const out = moved(m, to);
        if (out.t !== "text") return out;
        return { ...out, height: out.height * k, str: out.str.startsWith("SCALE: ") ? scale : out.str };
      });
      sheets.push({ marks, system, assumed });
      from += best ? count : 1;
    }
  }
  return sheets;
}
