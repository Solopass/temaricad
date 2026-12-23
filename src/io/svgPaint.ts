// Materials and fades as SVG fills. Each material and colour is stored once; every place it is used
// in points back to that one tile.
import { type Paint, grayOf, tint } from "../kernel/materials";
import { type Transform2D, asTransform, multiply } from "../kernel/transform";
import type { Vec2 } from "../kernel/vec";

/** Short, but with enough digits for small scales. */
export const digits = (v: number): string => (Math.abs(v) < 1e-9 ? "0" : String(Number(v.toPrecision(7))).includes("e") ? v.toFixed(9) : String(Number(v.toPrecision(7))));

/** Tiles smaller than this on paper (mm) are drawn as their plain colour: nobody could see the pattern. */
export const MIN_TILE = 1.5;
export const tileSize = (p: Extract<Paint, { t: "tile" }>, T: Transform2D): number => Math.min(p.material.w * Math.hypot(T.a, T.b), p.material.h * Math.hypot(T.c, T.d));

export class SvgPaints {
  readonly defs: string[] = [];
  private readonly ids = new Map<string, string>();
  constructor(
    private readonly gray = false,
    /** Start of every id. Give each picture on a web page its own. */
    private readonly prefix = "fill",
  ) {}

  plain(color: string): string {
    return this.gray ? grayOf(color) : color;
  }

  private once(key: string, make: (id: string) => string, name?: string): string {
    let id = this.ids.get(key);
    if (!id) {
      id = `${this.prefix}${name ?? this.ids.size}`;
      this.ids.set(key, id);
      this.defs.push(make(id));
    }
    return id;
  }

  /** The value for a `fill` attribute, or null when the plain colour is enough. `to` maps drawing points to SVG points. */
  fill(p: Paint, to: (p: Vec2) => Vec2): string | null {
    if (p.t === "fade") {
      const [a, b] = [to(p.from), to(p.to)];
      const [c0, c1] = p.colors.map((c) => this.plain(c));
      const ends = `x1="${digits(a.x)}" y1="${digits(a.y)}" x2="${digits(b.x)}" y2="${digits(b.y)}"`;
      return `url(#${this.once(`${ends}${c0}${c1}`, (id) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" ${ends}><stop offset="0" stop-color="${c0}"/><stop offset="1" stop-color="${c1}"/></linearGradient>`)})`;
    }
    const T = multiply(asTransform(to), p.map);
    if (tileSize(p, T) < MIN_TILE) return null;
    const m = p.material;
    const tile = this.once(`${m.id}${p.color}`, (id) => {
      const shapes = m.shapes().map((s) => {
        const d = s.pts.map((q, i) => `${i ? "L" : "M"}${digits(Number(q.x.toFixed(2)))} ${digits(Number(q.y.toFixed(2)))}`).join("");
        const c = this.plain(tint(p.color, s.shade));
        return s.width ? `<path d="${d}" fill="none" stroke="${c}" stroke-width="${digits(Number(s.width.toFixed(2)))}"/>` : `<path d="${d}Z" fill="${c}"/>`;
      });
      return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${m.w}" height="${m.h}">${shapes.join("")}</pattern>`;
    }, `-${m.id}-${p.color.slice(1)}`);
    const matrix = [T.a, T.b, T.c, T.d, T.e, T.f].map(digits).join(" ");
    return `url(#${this.once(`${tile} ${matrix}`, (id) => `<pattern id="${id}" xlink:href="#${tile}" patternTransform="matrix(${matrix})"/>`)})`;
  }
}
