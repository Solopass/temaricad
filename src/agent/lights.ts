// Lights, grilles and other small holes in the underside of a canopy: each is cut into one whole panel. A joint through a
// light, or strips of panel beside it, is what comes out when they are treated like the windows of a wall.
import { type PanelLayout, type PanelOpening, layoutPanels } from "../kernel/panels";
import type { UnitSystem } from "../kernel/types";
import { formatLength } from "../kernel/units";
import type { Args } from "./common";

/** Panel left beside a hole, at least, mm. */
const RIM = 25;
const UNDERSIDE = /\b(canopy|soffit|underside|under side|overhang|ceiling)\b/i;

const fits = (o: { width?: unknown; height?: unknown }, w: unknown, h: unknown) => typeof o?.width === "number" && typeof o?.height === "number" && typeof w === "number" && typeof h === "number" && o.width + 2 * RIM <= w && o.height + 2 * RIM <= h;

/** What a model leaves out or gets wrong for an underside: that it is one, and that lights are cut into whole panels. */
export function underside(a: Args, was: PanelLayout | undefined, notes: string[]): Args {
  let out = a;
  if (!was && a.face === undefined && a.outline === undefined && UNDERSIDE.test(`${String(a.title ?? "")} ${String(a.name ?? "")}`)) {
    out = { ...out, face: "soffit" };
    notes.push("Drawn as an underside (face: soffit), going by its name. For the front of a wall give face: wall.");
  }
  const soffit = (out.face ?? was?.face) === "soffit";
  const holes = Array.isArray(out.openings) ? (out.openings as PanelOpening[]) : [];
  if (soffit && holes.length && holes.every((o) => fits(o, out.panelWidth ?? was?.panelWidth, out.panelHeight ?? was?.panelHeight)) && (out.around ?? was?.around) !== "notch") {
    if (out.around === "joints") notes.push("The holes were cut into whole panels: with around \"joints\" the panels beside them would be narrow strips.");
    out = { ...out, around: "notch" };
  }
  return out;
}

/** Holes of an underside that a joint runs through, moved to the middle of the nearest panel. Null when all stand well. */
export function offJoints(p: PanelLayout, units: UnitSystem): { openings: PanelOpening[]; moved: string[] } | null {
  if (p.face !== "soffit" || !p.openings.length) return null;
  const { panels } = layoutPanels({ ...p, openings: [] }, units);
  const inside = (o: PanelOpening, q: { x: number; y: number; width: number; height: number }) => o.x >= q.x + RIM - 0.5 && o.y >= q.y + RIM - 0.5 && o.x + o.width <= q.x + q.width - RIM + 0.5 && o.y + o.height <= q.y + q.height - RIM + 0.5;
  const moved: string[] = [];
  const openings = p.openings.map((o, i) => {
    if (panels.some((q) => inside(o, q))) return o;
    const [cx, cy] = [o.x + o.width / 2, o.y + o.height / 2];
    // Halfway between two panels: the outer one, so that two lights stay the same distance from the middle; and for all the lower one.
    const far = (q: { x: number; y: number; width: number; height: number }) => {
      const [x, y] = [q.x + q.width / 2, q.y + q.height / 2];
      return Math.hypot(x - cx, y - cy) - 1e-3 * Math.abs(x - p.width / 2) + 1e-4 * y;
    };
    const best = panels.filter((q) => fits(o, q.width, q.height)).sort((a, b) => far(a) - far(b))[0];
    if (!best) return o;
    const next = { ...o, x: best.x + (best.width - o.width) / 2, y: best.y + (best.height - o.height) / 2 };
    moved.push(`${o.name || `hole ${i + 1}`} at x ${formatLength(next.x, units)}, y ${formatLength(next.y, units)}`);
    return next;
  });
  return moved.length ? { openings, moved } : null;
}

/** Were the places of the holes left to the app, with words such as "middle"? */
export const byWords = (raw: unknown) => Array.isArray(raw) && raw.some((o) => [(o as Args)?.x, (o as Args)?.y].some((v) => !!v && typeof v === "object"));
