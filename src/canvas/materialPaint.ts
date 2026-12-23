// Materials and fades on the canvas.
import { type Material, type Paint, tint } from "../kernel/materials";
import { asTransform, multiply } from "../kernel/transform";
import type { Vec2 } from "../kernel/vec";

const MAX_KEPT = 80;
const tiles = new Map<string, HTMLCanvasElement | null>();

/** The tile drawn at `w` × `h` pixels. Null where there is no canvas to draw on. */
function tilePicture(m: Material, color: string, w: number, h: number): HTMLCanvasElement | null {
  const key = `${m.id}|${color}|${w}|${h}`;
  const had = tiles.get(key);
  if (had !== undefined) return had;
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  const ctx = el.getContext("2d");
  if (ctx) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
    ctx.scale(w / m.w, h / m.h);
    for (const s of m.shapes()) {
      ctx.beginPath();
      s.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      const c = tint(color, s.shade);
      if (s.width) {
        ctx.strokeStyle = c;
        ctx.lineWidth = s.width;
        ctx.stroke();
      } else {
        ctx.closePath();
        ctx.fillStyle = c;
        ctx.fill();
      }
    }
  }
  if (tiles.size >= MAX_KEPT) tiles.delete(tiles.keys().next().value!);
  tiles.set(key, ctx ? el : null);
  return ctx ? el : null;
}

/** The next power of two, so zooming redraws a tile only now and then. */
const pixels = (want: number) => 2 ** Math.min(11, Math.max(3, Math.ceil(Math.log2(want))));

/** A fill style for the paint, or null when the plain colour under it is all there is to see. */
export function canvasPaint(ctx: CanvasRenderingContext2D, p: Paint, to: (p: Vec2) => Vec2): CanvasPattern | CanvasGradient | null {
  if (p.t === "fade") {
    const [a, b] = [to(p.from), to(p.to)];
    const g = ctx.createLinearGradient?.(a.x, a.y, b.x, b.y);
    if (!g) return null;
    p.colors.forEach((c, i) => g.addColorStop(i, c));
    return g;
  }
  const m = p.material;
  const T = multiply(asTransform(to), p.map);
  const dpr = Math.abs(ctx.getTransform?.().a || 1);
  const [w, h] = [m.w * Math.hypot(T.a, T.b) * dpr, m.h * Math.hypot(T.c, T.d) * dpr];
  // Too small to make out.
  if (!(Math.min(w, h) >= 6)) return null;
  const [pw, ph] = [pixels(w), pixels(h)];
  const picture = tilePicture(m, p.color, pw, ph);
  const pattern = picture && ctx.createPattern(picture, "repeat");
  if (!pattern) return null;
  const [kx, ky] = [m.w / pw, m.h / ph];
  pattern.setTransform({ a: T.a * kx, b: T.b * kx, c: T.c * ky, d: T.d * ky, e: T.e, f: T.f });
  return pattern;
}
