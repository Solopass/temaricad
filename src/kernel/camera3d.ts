// Where points in space land in a 3D view, and which of two is nearer.
import { type OrbitView, type SolidView, type ViewSpec } from "./solidViews";
import type { Vec2 } from "./vec";

/** x to the right, y away from the viewer, z up (mm). */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Camera {
  project(p: Vec3): Vec2;
  /** Larger is nearer. Over a flat face it changes linearly across the picture, in every kind of view. */
  depth(p: Vec3): number;
  /** Above zero when a face with outward direction `n` through `p` is turned towards the viewer. */
  facing(n: Vec3, p: Vec3): number;
  /** 1 when the viewer stands to the right of the solids, -1 to the left, 0 straight in front. */
  side: number;
}

export const dot3 = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

const C30 = Math.sqrt(3) / 2;
const HALF45 = Math.SQRT1_2 / 2;
/** Where one mm along x, y and z goes in the picture, and the direction towards the viewer. */
const FIXED: Record<SolidView, { x: Vec2; y: Vec2; eye: Vec3 }> = {
  "iso-right": { x: { x: C30, y: -0.5 }, y: { x: C30, y: 0.5 }, eye: { x: 1, y: -1, z: 1 } },
  "iso-left": { x: { x: C30, y: 0.5 }, y: { x: -C30, y: 0.5 }, eye: { x: -1, y: -1, z: 1 } },
  "front-right": { x: { x: 1, y: 0 }, y: { x: HALF45, y: HALF45 }, eye: { x: HALF45, y: -1, z: HALF45 } },
  "front-left": { x: { x: 1, y: 0 }, y: { x: -HALF45, y: HALF45 }, eye: { x: -HALF45, y: -1, z: HALF45 } },
};

function fixed(view: SolidView): Camera {
  const v = FIXED[view];
  return {
    project: (p) => ({ x: p.x * v.x.x + p.y * v.y.x, y: p.x * v.x.y + p.y * v.y.y + p.z }),
    depth: (p) => dot3(p, v.eye),
    facing: (n) => dot3(n, v.eye),
    side: Math.sign(v.eye.x),
  };
}

export interface Box3 {
  min: Vec3;
  max: Vec3;
}

function orbit(view: OrbitView, box: Box3): Camera {
  const [t, e] = [(view.turn * Math.PI) / 180, (view.tilt * Math.PI) / 180];
  /** Towards the viewer, to the viewer's right, and up. */
  const back: Vec3 = { x: Math.sin(t) * Math.cos(e), y: -Math.cos(t) * Math.cos(e), z: Math.sin(e) };
  const right: Vec3 = { x: Math.cos(t), y: Math.sin(t), z: 0 };
  const up: Vec3 = { x: -Math.sin(t) * Math.sin(e), y: Math.cos(t) * Math.sin(e), z: Math.cos(e) };
  const side = Math.abs(back.x) < 1e-6 ? 0 : Math.sign(back.x);
  if (!(view.perspective > 0)) return { project: (p) => ({ x: dot3(p, right), y: dot3(p, up) }), depth: (p) => dot3(p, back), facing: (n) => dot3(n, back), side };

  // The eye stands so far off that a ball around all solids fills the angle; it is always outside that
  // ball, so everything is in front of it. Sizes are true at the middle of the ball.
  const c: Vec3 = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
  const size = sub3(box.max, box.min);
  const far = Math.max(Math.hypot(size.x, size.y, size.z) / 2, 1e-3) / Math.sin((view.perspective * Math.PI) / 360);
  // Standing off to a side only adds distance. The picture stays flat on to `back`, as on a sheet with several pictures.
  const [sx, sy] = [(view.shiftX ?? 0) * far, (view.shiftY ?? 0) * far];
  const off = (k: "x" | "y" | "z") => c[k] + back[k] * far + right[k] * sx + up[k] * sy;
  const eye: Vec3 = { x: off("x"), y: off("y"), z: off("z") };
  const raw = (p: Vec3): Vec2 => {
    const d = sub3(p, eye);
    const k = -far / dot3(d, back);
    return { x: dot3(d, right) * k, y: dot3(d, up) * k };
  };
  // Measured from the front left bottom corner, so the picture stays put there when a size changes.
  const o = raw(box.min);
  return {
    project: (p) => {
      const q = raw(p);
      return { x: q.x - o.x, y: q.y - o.y };
    },
    // One over the distance is what changes linearly across a perspective picture. Scaled to mm near the middle.
    depth: (p) => (-far * far) / dot3(sub3(p, eye), back),
    facing: (n, p) => dot3(n, sub3(eye, p)) / far,
    side,
  };
}

export const cameraFor = (view: ViewSpec, box: Box3): Camera => (typeof view === "string" ? fixed(view) : orbit(view, box));
