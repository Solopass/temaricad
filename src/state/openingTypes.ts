// Drawings of the window types, and of the door types when wanted: every kind once as it looks from outside, with its
// letter or numbers, its size and how it opens. The kinds are those of the schedules (state/openingSchedule).
import { type ElevationOpening, box, openingPieces } from "../kernel/elevation";
import { isImperial } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import type { Rect } from "../kernel/roof";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import type { CadDocument, Entity, Id, PolylineEntity, StyleRef } from "../kernel/types";
import { formatLength } from "../kernel/units";
import { type Vec2, add, dot, scale, sub } from "../kernel/vec";
import { PLAIN } from "./elevations";
import { type OpeningKind, type ScheduledOpening, planOpenings, usualHeights } from "./openingSchedule";
import { type PlanAt, TEXT, fingerprint, planPen } from "./planViews";

export const TYPES = "opening types";

export interface TypesLook {
  /** Doors too. */
  doors: boolean;
  notes: boolean;
}
/** `title` is a group, `made` a fingerprint of the kinds, `foot` where the title goes. */
export type TypesRecipe = TypesLook & { origin: Vec2; foot: Vec2; shapes: number; made: string; title?: string };

export interface FoundTypes {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: TypesRecipe;
  by: Vec2;
}
export function typesOf(doc: Pick<CadDocument, "entities">): FoundTypes[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.openingTypes || e.bufferOf) return [];
    const group = e.groups?.at(-1);
    const { origin } = e.openingTypes;
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], recipe: e.openingTypes, by: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

export interface OpeningKindDrawn {
  kind: OpeningKind;
  marks: string[];
  count: number;
  width: number;
  height?: number;
  sill?: number;
  type: string;
  remarks: string;
  /** Hinges at the right, seen from outside; null when some have them at the left and some at the right. */
  hingeRight: boolean | null;
}

/** Where the hinges are for somebody outside, or on the side that an inside door is pushed from. */
function hingeRight(s: ScheduledOpening): boolean {
  if (s.kind === "door") return s.hand.startsWith("RH");
  const [inwards, side] = [scale(s.across, -(s.outside || 1)), s.o.hingeFlip ? s.along : scale(s.along, -1)];
  return dot(side, { x: inwards.y, y: -inwards.x }) > 0;
}

export interface TypesSet {
  kinds: OpeningKindDrawn[];
  /** Some have no letter or number on the plan yet. */
  unmarked: boolean;
  made: string;
}
export function typesSet(doc: CadDocument, ctx: PrimContext | undefined, look: Pick<TypesLook, "doors">): TypesSet {
  const plan = planOpenings(doc, ctx);
  const kinds: OpeningKindDrawn[] = [];
  const hinges = new Map<OpeningKindDrawn, Set<boolean>>();
  const key = new Map<string, OpeningKindDrawn>();
  const wanted = plan.list.filter((s) => s.kind === "window" || look.doors);
  for (const s of wanted) {
    const o = plan.now.get(s)!;
    const type = (o.type ?? s.type).toUpperCase();
    // Windows of one kind share a letter. Doors have a number each, so equal ones are put together here.
    const id = s.kind === "window" ? `window ${o.mark}` : JSON.stringify(["door", Math.round(o.width), Math.round(o.height ?? 0), type, o.remarks ?? ""]);
    let k = key.get(id);
    if (!k) {
      k = { kind: s.kind, marks: [], count: 0, width: o.width, ...(o.height === undefined ? {} : { height: o.height }), ...(s.kind === "window" && o.sill !== undefined ? { sill: o.sill } : {}), type, remarks: (o.remarks ?? "").toUpperCase(), hingeRight: false };
      key.set(id, k);
      kinds.push(k);
      hinges.set(k, new Set());
    }
    if (!k.marks.includes(o.mark!)) k.marks.push(o.mark!);
    k.count++;
    hinges.get(k)!.add(hingeRight(s));
  }
  for (const k of kinds) {
    k.marks.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const seen = hinges.get(k)!;
    k.hingeRight = seen.size > 1 ? null : seen.has(true);
  }
  kinds.sort((a, b) => Number(a.kind === "door") - Number(b.kind === "door") || a.marks[0].length - b.marks[0].length || a.marks[0].localeCompare(b.marks[0], "en", { numeric: true }));
  return { kinds, unmarked: wanted.some((s) => !s.o.mark), made: fingerprint(kinds) };
}

/** Drawings of kinds that have changed, for check. */
export function typesProblems(doc: CadDocument, ctx?: PrimContext): { ids: Id[]; message: string }[] {
  const ids = typesOf(doc).filter((t) => typesSet(doc, ctx, t.recipe).made !== t.recipe.made).map((t) => t.carrier.id);
  return ids.length ? [{ ids, message: "Windows or doors have changed since the drawings of their types were made. Call draw.openingTypes again, which keeps their place." }] : [];
}

/** Paper mm: a row of drawings at most, between two of them, from a drawing to its size, its letter and its words, and between rows. */
const WIDE = 300;
const APART = 12;
const SIZE_AT = 1;
const TAG_AT = 17;
const TAG_R = 4;
const WORDS_AT = 26;
const WORDS = 42;
const ROW_GAP = 12;
const TITLE = 12;
const NEXT = 14;

export interface MadeTypes {
  shapes: Entity[];
  group: Id;
  carrier: PolylineEntity;
  box: Rect;
  title: Vec2;
}
export function typesShapes(doc: CadDocument, set: TypesSet, look: TypesLook, o: PlanAt): MadeTypes {
  const pen = planPen(o, TYPES);
  const { k } = pen;
  const { units } = doc;
  const imperial = isImperial(units);
  const usual = usualHeights(units);
  const size = (mm: number) => (imperial ? formatLength(mm, units) : `${Math.round(mm)} MM`);
  let carrier: PolylineEntity | undefined;
  let dashes = false;

  const cells = set.kinds.map((x) => {
    const height = x.height ?? usual[x.kind];
    const words = [
      ...wrapText(x.type || (x.kind === "window" ? "TYPE NOT GIVEN" : ""), TEXT, WORDS),
      ...(x.height === undefined ? ["HEIGHT NOT GIVEN"] : []),
      ...(x.kind === "window" && x.sill !== undefined ? wrapText(`SILL ${size(x.sill)} ABOVE FLOOR`, TEXT, WORDS) : []),
      `${x.count} ${x.count === 1 ? "PLACE" : "PLACES"}`,
      ...(x.kind === "window" && x.hingeRight === null && /CASEMENT/.test(x.type) && x.width <= 1.1 * height ? wrapText("HINGED LEFT AND RIGHT, SEE OUTSIDE VIEWS", TEXT, WORDS) : []),
      ...wrapText(x.remarks, TEXT, WORDS),
    ].filter(Boolean);
    const tag = x.marks.join(", ");
    const tagged = x.kind === "window" || x.marks.length === 1;
    // The size at the left takes some room too.
    const own = Math.max(x.width / k, ...words.map((w) => textWidth(w, TEXT)), textWidth(tag, 3) + (tagged ? 0 : 14));
    return { x, height, words, tag, tagged, wide: (own + (x.height === undefined ? 0 : 11)) * k, shift: (x.height === undefined ? 0 : 11) * k };
  });
  // Rows from the top down; doors begin a new one.
  const rows: (typeof cells)[] = [];
  let used = 0;
  cells.forEach((c, i) => {
    if (!i || used + c.wide > WIDE * k || c.x.kind !== cells[i - 1].x.kind) {
      rows.push([]);
      used = 0;
    }
    rows.at(-1)!.push(c);
    used += c.wide + APART * k;
  });
  const below = (row: typeof cells) => (WORDS_AT + Math.max(...row.map((c) => c.words.length)) * TEXT * LINE_HEIGHT) * k;
  let foot = 0;
  let right = 0;
  rows.forEach((row, n) => {
    // The first row stands on zero, the next ones below it.
    if (n) foot -= Math.max(...row.map((c) => c.height)) + ROW_GAP * k;
    let left = 0;
    for (const c of row) {
      const { x } = c;
      const mid = left + c.shift + (c.wide - c.shift) / 2;
      const opening: ElevationOpening = { kind: x.kind, type: x.type, mid: { x: 0, y: 0 }, along: { x: 1, y: 0 }, width: x.width, height: c.height, sill: 0, deep: 0, hinge: 1 };
      const at = (p: Vec2): Vec2 => ({ x: p.x, y: p.y + foot });
      const pieces = openingPieces(opening, mid, 0, x.hingeRight === true);
      // The outline is heavy. A pair of doors has none of its own around both.
      const full = (ring: Vec2[]) => Math.min(...ring.map((p) => p.x)) <= mid - x.width / 2 + 1 && Math.max(...ring.map((p) => p.x)) >= mid + x.width / 2 - 1;
      if (!full(pieces[0].ring)) pieces.unshift({ role: "trim", ring: box(mid - x.width / 2, 0, mid + x.width / 2, c.height) });
      pieces.forEach((p, i) => {
        dashes ||= p.role === "dash";
        const style = (PLAIN as Record<string, StyleRef>)[p.role] ?? {};
        const line = pen.line(p.ring.map(at), i ? style : { ...style, penWeight: 0.5 }, !p.open);
        carrier ??= line;
      });
      pen.string("bottom", [mid - x.width / 2, mid + x.width / 2], foot - SIZE_AT * k, 1);
      if (x.height !== undefined) pen.string("left", [foot, foot + c.height], mid - x.width / 2 - SIZE_AT * k, 1);
      const tag = { x: mid, y: foot - TAG_AT * k };
      if (x.kind === "window") {
        const r = Math.max(TAG_R, textWidth(c.tag, 3) / 2 + 1.6) * k;
        pen.line(Array.from({ length: 6 }, (_, i) => add(tag, { x: r * Math.cos((i * Math.PI) / 3), y: r * Math.sin((i * Math.PI) / 3) })), { penWeight: 0.25 }, true);
      } else if (c.tagged) pen.circle(tag, Math.max(TAG_R, textWidth(c.tag, 3) / 2 + 1) * k, { penWeight: 0.25 });
      pen.text(c.tagged ? c.tag : `DOORS ${c.tag}`, { x: tag.x, y: tag.y - 0.36 * 3 * k }, { align: "center", height: 3 });
      c.words.forEach((w, i) => pen.text(w, { x: mid, y: foot - (WORDS_AT + i * TEXT * LINE_HEIGHT) * k }, { align: "center" }));
      left += c.wide + APART * k;
      right = Math.max(right, left - APART * k);
    }
    foot -= below(row);
  });

  const title = { x: 0, y: foot - TITLE * k };
  let low = title.y - NEXT * k;
  if (look.notes)
    low -= pen.notes(set.kinds.some((x) => x.kind === "door") ? "DOOR AND WINDOW NOTES" : "WINDOW NOTES", [
      `SEEN FROM OUTSIDE${set.kinds.some((x) => x.kind === "door") ? ", DOORS INSIDE THE HOUSE FROM THE SIDE THEY ARE PUSHED. HANDS OF DOORS AS IN THE DOOR SCHEDULE" : ""}.`,
      ...(dashes ? ["DASHED LINES MEET AT THE SIDE WITH THE HINGES."] : []),
      `SIZES ARE THOSE OF THE OPENINGS ON THE FLOOR PLAN. THE MAKER OF THE WINDOWS${set.kinds.some((x) => x.kind === "door") ? " AND DOORS" : ""} GIVES THE ROUGH OPENINGS.`,
      "THE BUILDING DEPARTMENT SAYS WHERE SAFETY GLASS IS NEEDED, AND WHICH BEDROOM WINDOWS HAVE TO SERVE AS A WAY OUT.",
    ], 0, low, 150);

  const top = Math.max(...rows[0].map((c) => c.height));
  carrier!.openingTypes = { doors: look.doors, notes: look.notes, origin: sub(carrier!.points[0], o.by), foot: title, shapes: pen.shapes.length, made: set.made };
  return {
    shapes: pen.shapes, group: pen.group, carrier: carrier!,
    title: add(title, o.by),
    box: { minX: o.by.x, minY: low + o.by.y, maxX: Math.max(right, look.notes ? 150 * k : 0) + o.by.x, maxY: top + o.by.y },
  };
}

/** Saved settings of the drawings, or null when they are damaged. */
export function readTypes(raw: unknown): TypesRecipe | null {
  const r = raw as TypesRecipe | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!r || typeof r !== "object" || typeof r.doors !== "boolean" || typeof r.notes !== "boolean" || !num(r.shapes) || typeof r.made !== "string" || ![r.origin, r.foot].every((p) => p && num(p.x) && num(p.y))) return null;
  const { doors, notes, origin, foot, shapes, made, title } = r;
  return { doors, notes, origin: { x: origin.x, y: origin.y }, foot: { x: foot.x, y: foot.y }, shapes, made, ...(typeof title === "string" ? { title } : {}) };
}
