// The dimensions of panel layouts, details and flat patterns: their words, and how short ones stay readable.
import { dimStyleOf } from "../kernel/dimensions";
import { sizeText } from "../kernel/panels";
import { textWidth } from "../kernel/textMetrics";
import type { CadDocument, DimLook, DimensionEntity } from "../kernel/types";
import { formatDimension } from "../kernel/units";
import { type Vec2, dist } from "../kernel/vec";

type Doc = Pick<CadDocument, "units" | "standard" | "dimStyle">;

/**
 * The words of a dimension where the drawing's own way doesn't suit: finer fractions where a size needs them, and
 * bare millimetres, as metric drawings have them (a note says the unit). A chosen dimension style stays.
 */
export const fine = (doc: Doc, mm: number) => (doc.units === "mm" && !doc.dimStyle ? `${+mm.toFixed(2)}` : doc.units === "architectural" && [32, 64].some((d) => sizeText(mm, doc.units).endsWith(`/${d}"`)) ? formatDimension(mm, doc.units, { denominator: 64 }) : undefined);

/**
 * Dimensions side by side, where some are too short for their words or arrows. Slashes replace the arrows of the whole
 * run, as is usual then, and words that don't fit between their extension lines stand beyond them, side by side.
 * `out` points away from what is measured. `ends`: words that don't fit in the first or the last one stand past that
 * end of the run, away from what is there.
 */
export function readable(run: DimensionEntity[], doc: Doc, k: number, out: Vec2, ends: [boolean, boolean] = [false, false]): DimensionEntity[] {
  const st = dimStyleOf(doc);
  const parts = run.map((d) => {
    const [a, b] = d.points;
    const long = dist(a, b);
    const words = d.textOverride ?? formatDimension(d.real ?? long, doc.units, st.format);
    return { d, words, long: long / k, wide: textWidth(words, st.textHeight), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, along: long ? { x: (b.x - a.x) / long, y: (b.y - a.y) / long } : { x: 1, y: 0 } };
  });
  if (!parts.some((q) => q.long < 2.5 * st.arrowSize || q.wide > q.long - 1.5)) return run;
  const look: DimLook = { textHeight: st.textHeight, arrowSize: 0.8 * st.arrowSize, arrow: "tick", extGap: st.extGap, extBeyond: st.extBeyond, textGap: st.textGap, textPlacement: st.textPlacement, anglePrecision: st.anglePrecision, number: { form: "decimal", per: 1, decimals: 1 } };
  // Along the first dimension, from its start.
  const [o, u] = [parts[0].d.points[0], parts[0].along];
  const place = (q: Vec2) => ((q.x - o.x) * u.x + (q.y - o.y) * u.y) / k;
  // Between the ends of the run, where the lines of the next row pass.
  const end = parts.reduce((sum, q) => sum + q.long, 0);
  let last = ends[0] ? -Infinity : -0.5;
  return parts.map((q, i) => {
    const d: DimensionEntity = { ...q.d, textOverride: q.words, look };
    if (q.wide <= q.long - 1.5) return d;
    const at = place(q.mid);
    const past = parts.length < 2 ? null : ends[0] && i === 0 ? q.long - 1 - q.wide : ends[1] && i === parts.length - 1 ? end - q.long + 1 : null;
    const start = Math.max(past ?? Math.max(1, Math.min(at - q.wide / 2, end - 1 - q.wide)), last + 1.5);
    last = start + q.wide;
    // From where the words stand by themselves: just above the line, or left of an upright one.
    const own = Math.abs(u.x) > Math.abs(u.y) ? { x: 0, y: 1 } : { x: -1, y: 0 };
    const beside = st.textGap + st.textHeight / 2;
    const away = st.extBeyond + 0.8 + st.textHeight / 2;
    const by = start + q.wide / 2 - at;
    return { ...d, textShift: { x: (out.x * away - own.x * beside + u.x * by) * k, y: (out.y * away - own.y * beside + u.y * by) * k } };
  });
}
