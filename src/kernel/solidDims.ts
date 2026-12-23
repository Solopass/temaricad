// Sizes in a 3D view: where a dimension and its extension lines go so that they lie along the picture's own
// directions, with the real size as its number.
import { type Box3, type Vec3 } from "./camera3d";
import { type SolidsRecipe, joinBoxes, viewSpace } from "./solidItems";
import type { SolidDim, SolidDimSide } from "./types";
import type { Vec2 } from "./vec";
import { placeParts, sideOf } from "./wallBuild";

type Space = ReturnType<typeof viewSpace>;

/** The room a view stands in, with the depth of each wall layer as its thickness says (screws and clips left out). */
export function dimSpace(recipe: SolidsRecipe): Space {
  const space = viewSpace(recipe);
  const { wall } = recipe;
  if (!wall) return space;
  const parts = new Map<string, Box3>();
  const boxes = placeParts(wall, sideOf(recipe.view)).map((p, i) => {
    const box: Box3 = { min: { x: p.x0, y: p.y0, z: p.z0 }, max: { x: p.x1, y: p.y1, z: p.z1 } };
    const name = wall.layers[i].name;
    if (name) parts.set(name, parts.has(name) ? joinBoxes(parts.get(name)!, box) : box);
    return box;
  });
  return { ...space, all: boxes.reduce(joinBoxes), parts };
}

export interface SolidDimPlace {
  points: [Vec2, Vec2];
  slant: [Vec2, Vec2];
  real: number;
}

/** Sides a size along each direction can stand on. */
export const DIM_SIDES: Record<SolidDim["along"], SolidDimSide[]> = { x: ["bottom", "top"], y: ["right", "left", "top", "bottom"], z: ["left", "right"] };

/** In the picture's own coordinates. Null when a named piece is not there. */
export function placeSolidDim({ cam, all, parts }: Space, d: Omit<SolidDim, "view">): SolidDimPlace | null {
  const a = d.from === undefined ? all : parts.get(d.from);
  const b = d.to === undefined ? a : parts.get(d.to);
  if (!a || !b) return null;
  const k = d.along;
  const first = a.min[k] <= b.min[k] ? a : b;
  const last = a.max[k] >= b.max[k] ? a : b;
  const upright = d.side === "top" || d.side === "bottom";
  const out = upright ? "z" : "x";
  if (out === k) return null;
  const far = d.side === "top" || d.side === "right";
  const edge = (box: Box3, axis: "x" | "z") => (far ? box.max[axis] : box.min[axis]);
  /** Where one end is measured: on the edge of its piece that faces the viewer. */
  const foot = (box: Box3, at: number): Vec3 => {
    const p: Vec3 = { x: cam.side < 0 ? box.min.x : box.max.x, y: box.min.y, z: box.min.z };
    p[out] = edge(box, out);
    p[k] = at;
    return p;
  };
  const line = edge(all, out) + (far ? d.off : -d.off);
  const feet = [foot(first, first.min[k]), foot(last, last.max[k])];
  const [p, q, s, t] = [...feet, ...feet.map((f) => ({ ...f, [out]: line }))].map((v) => cam.project(v));
  return { points: [p, q], slant: [s, t], real: last.max[k] - first.min[k] };
}

/** How far off the view a dimension line has to stand to pass through `to` (in the picture). */
export function offThrough(space: Space, d: Omit<SolidDim, "view" | "off">, to: Vec2): number | null {
  const middle = (off: number) => {
    const r = placeSolidDim(space, { ...d, off });
    return r && { r, x: (r.slant[0].x + r.slant[1].x) / 2, y: (r.slant[0].y + r.slant[1].y) / 2 };
  };
  const size = Math.max(...(["x", "y", "z"] as const).map((k) => space.all.max[k] - space.all.min[k]), 1);
  /** Signed distance from `to` to the dimension line. */
  const miss = (off: number) => {
    const m = middle(off);
    if (!m) return NaN;
    const [s, t] = m.r.slant;
    const len = Math.hypot(t.x - s.x, t.y - s.y);
    return len < 1e-9 ? NaN : ((t.x - s.x) * (to.y - s.y) - (t.y - s.y) * (to.x - s.x)) / len;
  };
  // Nearly a straight line, also in perspective, so a few steps are enough.
  let [u, v] = [0, size * 0.1];
  let [fu, fv] = [miss(u), miss(v)];
  for (let i = 0; i < 20 && Math.abs(fv) > 1e-6; i++) {
    if (!Number.isFinite(fv) || Math.abs(fv - fu) < 1e-12) return null;
    const next = Math.max(-size, Math.min(size * 4, v - (fv * (v - u)) / (fv - fu)));
    [u, fu, v, fv] = [v, fv, next, miss(next)];
  }
  return Math.abs(fv) < size * 1e-3 ? v : null;
}
