// The lines in a drawing that say its scale, such as SCALE: 1/4" = 1'-0" under a panel layout. They are true at the scale
// of their layer. In a plot or a window at another scale they say that one, like the title block does.
import type { CadDocument, Entity, Id, TextEntity } from "../kernel/types";
import { type PlottedAt, plottedWords } from "./titleBlock";
import { activeScale } from "./sheetModel";

/** Inches on paper for a foot: 1/4" = 1'-0", 1 1/2" = 1'-0", 1'-0" = 1'-0". */
const FEET = `((?:\\d+'-)?(?:\\d+\\s+)?\\d+(?:\\.\\d+|/\\d+)?)"\\s*=\\s*1'(?:-0")?`;
const RATIO = "1:(\\d+(?:\\.\\d+)?)(?: \\(full size\\))?";
/** After the word SCALE, or alone when it can only be a scale: a bare 1:12 is a slope. */
const LINE = new RegExp(`(\\bSCALE:?\\s*)(?:${RATIO}|${FEET})(?![\\d/])|^${FEET}$`, "i");

/** The scale in one match of LINE, model mm per paper mm. */
function named(m: RegExpExecArray): number {
  if (m[2]) return +m[2];
  const [, feet, whole, size, under] = /^(?:(\d+)'-)?(?:(\d+)\s+)?([\d.]+)(?:\/(\d+))?$/.exec(m[3] ?? m[4])!.map((v) => (v ? +v : 0));
  const inches = 12 * feet + whole + (under ? size / under : size);
  return inches > 0 ? 12 / inches : 0;
}

/** Groups that TemariCAD drew: `wall` is a panel layout, at the size of the model; `set` are enlarged details, sections and flat patterns. */
function madeGroups(entities: readonly Entity[]): Map<Id, "wall" | "set"> {
  const out = new Map<Id, "wall" | "set">();
  for (const e of entities) {
    const group = e.kind === "polyline" ? e.groups?.at(-1) : undefined;
    if (!group || e.kind !== "polyline") continue;
    if (e.panels) out.set(group, "wall");
    else if (e.panelDetails || e.panelFlats || e.panelView) out.set(group, "set");
  }
  return out;
}

/** These shapes with their scale lines as they are true at this scale. The same list when nothing has to change. */
export function scaleLinesAt<T extends readonly Entity[]>(doc: CadDocument, entities: T, at: PlottedAt): T {
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-3 * b;
  let made: Map<Id, "wall" | "set"> | undefined;
  let changed = false;
  const out = entities.map((e): Entity => {
    if (e.kind !== "text") return e;
    const m = LINE.exec(e.text);
    const says = m && named(m);
    if (!says) return e;
    made ??= madeGroups(entities);
    const kind = made.get(e.groups?.at(-1) ?? "");
    const layer = doc.layers.find((l) => l.id === e.layerId)?.scale || 1;
    // Typed by hand it counts when it names the drawing's scale. Another one is that of something enlarged, which can't be known.
    if (!kind && !same(says, layer) && !same(says, activeScale(doc))) return e;
    const real = kind === "set" ? (says * at.scale) / layer : at.scale;
    if (same(real, says)) return e;
    const words = plottedWords(doc, { ...at, scale: real });
    changed = true;
    const lead = words ? (m[1] ?? "") : "";
    return { ...e, text: e.text.slice(0, m.index) + lead + (words ?? "NOT TO SCALE") + e.text.slice(m.index + m[0].length) } satisfies TextEntity;
  });
  return changed ? (out as unknown as T) : entities;
}

export function withScaleLines(doc: CadDocument, at: PlottedAt): CadDocument {
  const entities = scaleLinesAt(doc, doc.entities, at);
  return entities === doc.entities ? doc : { ...doc, entities };
}
