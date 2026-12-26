// What symbols are made of, without the open drawing: finding one, copying a built-in one in, and taking one apart.
// Files that the store itself needs use this one, so it must not import the store.
import { mapCallout } from "../kernel/callout";
import type { CadDocument, Entity, Id, SymbolDef } from "../kernel/types";
import { holeRings, symbolTransform, toPrims, flattenPrim, type PrimContext } from "../kernel/prims";
import { similarityOf, transformEntity, uprightText } from "../kernel/edit";
import { apply, multiply, type Transform2D } from "../kernel/transform";
import { type Vec2, dist, normAngle } from "../kernel/vec";
import { BUILTIN_SYMBOLS } from "../kernel/builtinSymbols";
import type { Op } from "./ops";

/** A symbol by id: from the drawing, else the built-in set. */
export function findSymbol(doc: Pick<CadDocument, "symbols">, id: Id): SymbolDef | undefined {
  return doc.symbols.find((s) => s.id === id) ?? BUILTIN_SYMBOLS.find((s) => s.id === id);
}

/** Ops that copy a built-in (and anything it nests) into the drawing if it is not there yet. */
export function ensureSymbolOps(doc: CadDocument, id: Id): Op[] {
  const ops: Op[] = [];
  const have = new Set(doc.symbols.map((s) => s.id));
  const visit = (sid: Id) => {
    if (have.has(sid)) return;
    const def = BUILTIN_SYMBOLS.find((s) => s.id === sid);
    if (!def) return;
    have.add(sid);
    for (const c of def.entities) if (c.kind === "symbol") visit(c.symbolId);
    ops.push({ op: "symbolDef", before: null, after: def, index: doc.symbols.length + ops.length });
  };
  visit(id);
  return ops;
}

/**
 * A child entity under a possibly non-uniform placement transform (one level of
 * explode). Nested symbols stay symbols under similarity transforms and are
 * exploded recursively otherwise.
 */
export function explodeChild(
  child: Entity,
  T: Transform2D,
  sx: number,
  sy: number,
  rot: number,
  idFn: () => Id,
  layerId: Id,
  depth = 0,
  /** The drawing to read nested symbols and geometry context from. Without it only the built-in symbols are known. */
  env?: { doc: CadDocument; ctx?: PrimContext },
): Entity[] {
  const ctxOf = (): PrimContext => env?.ctx ?? { symbols: new Map([...BUILTIN_SYMBOLS, ...(env?.doc.symbols ?? [])].map((s) => [s.id, s])) };
  let isSim = true;
  try {
    similarityOf(T);
  } catch {
    isSim = false;
  }
  if (isSim) return [{ ...transformEntity(child, T), id: idFn(), layerId }];
  // Nested instances expand into their children, which take their own ids: don't spend one on the instance itself.
  if (child.kind === "symbol") {
    const def = findSymbol(env?.doc ?? { symbols: [] }, child.symbolId);
    if (!def || depth > 8) return [];
    const inner = multiply(T, symbolTransform(def.origin, child.position, child.rotation, child.scaleX, child.scaleY));
    const parts = def.entities.flatMap((c) => explodeChild(c, inner, sx * child.scaleX, sy * child.scaleY, rot + child.rotation, idFn, layerId, depth + 1, env));
    // The instance's own colour, tags and groups carry onto what it expands into.
    const color = child.style?.color;
    const tags = child.tags?.length ? child.tags : undefined;
    const groups = child.groups?.length ? child.groups : undefined;
    if (!color && !tags && !groups) return parts;
    return parts.map((e) => {
      const out = { ...e } as Entity;
      if (color && !e.style?.color) out.style = { ...e.style, color };
      if (tags) out.tags = [...new Set([...(e.tags ?? []), ...tags])];
      if (groups) out.groups = [...groups, ...(e.groups ?? []).filter((g) => !groups.includes(g))];
      return out;
    });
  }
  const id = idFn();
  const m = (p: Vec2) => apply(T, p);
  // Rebuilt entities (curves remapped to ellipses, flattened polylines) keep the child's style, tags and groups.
  const meta = {
    ...(child.style ? { style: child.style } : {}),
    ...(child.tags?.length ? { tags: child.tags } : {}),
    ...(child.groups?.length ? { groups: child.groups } : {}),
  };
  switch (child.kind) {
    case "wall": {
      // Bands keep their width as the geometric mean of the two scales.
      const k = Math.sqrt(Math.abs(sx * sy));
      const mirror = sx * sy < 0;
      const justify = mirror ? (child.justify === "left" ? "right" : child.justify === "right" ? "left" : child.justify) : child.justify;
      const na = m(child.a);
      const nb = m(child.b);
      const oldLen = dist(child.a, child.b);
      const newLen = dist(na, nb);
      // Openings sit by distance along the wall, so they follow the wall's length change.
      const ratio = oldLen > 1e-9 && newLen > 1e-9 ? newLen / oldLen : 0;
      const openings =
        child.openings?.length && ratio > 0
          ? child.openings.map((o) => ({ ...o, at: o.at * ratio, width: o.width * ratio, ...(o.height ? { height: o.height * ratio } : {}), ...(o.sill ? { sill: o.sill * ratio } : {}), ...(mirror ? { swingFlip: !o.swingFlip } : {}) }))
          : undefined;
      const { openings: _drop, ...wallRest } = child;
      return [
        {
          ...wallRest,
          id,
          layerId,
          a: na,
          b: nb,
          thickness: child.thickness * k,
          justify,
          ...(child.assembly
            ? { assembly: { ...child.assembly, layers: (mirror ? [...child.assembly.layers].reverse() : child.assembly.layers).map((l) => ({ ...l, thickness: l.thickness * k })) } }
            : {}),
          ...(openings ? { openings } : {}),
        },
      ];
    }
    case "doubleLine": {
      const justify = sx * sy < 0 ? (child.justify === "left" ? "right" : child.justify === "right" ? "left" : child.justify) : child.justify;
      return [{ ...child, id, layerId, a: m(child.a), b: m(child.b), width: child.width * Math.sqrt(Math.abs(sx * sy)), ...(justify !== undefined ? { justify } : {}) }];
    }
    case "text": {
      const dir = { x: Math.cos(child.rotation), y: Math.sin(child.rotation) };
      const md = { x: T.a * dir.x + T.c * dir.y, y: T.b * dir.x + T.d * dir.y };
      const up = sx * sy < 0 ? uprightText(Math.atan2(md.y, md.x), child.align) : { rotation: Math.atan2(md.y, md.x), align: child.align };
      return [{ ...child, id, layerId, position: m(child.position), rotation: up.rotation, align: up.align, height: child.height * Math.sqrt(Math.abs(sx * sy)), ...(child.wrap ? { wrap: child.wrap * Math.sqrt(Math.abs(sx * sy)) } : {}), ...(child.room ? { room: { ...child.room, seed: m(child.room.seed) } } : {}), ...mapCallout(child, m) }];
    }
    case "line":
      return [{ ...child, id, layerId, a: m(child.a), b: m(child.b) }];
    case "polygon":
    case "spline":
      return [{ ...child, id, layerId, points: child.points.map(m) }];
    case "polyline":
      if (!child.bulges?.some((b) => b !== 0)) return [{ ...child, id, layerId, points: child.points.map(m), ...(child.holes ? { holes: holeRings(child, 0.05).map((h) => h.map(m)), holeBulges: undefined } : {}) }];
      break;
    case "circle":
    case "ellipse": {
      // An affine map takes a full ellipse to an ellipse: take the SVD of (linear part · axes).
      if (child.kind === "ellipse" && (child.start !== undefined || child.end !== undefined)) break;
      const crx = child.kind === "circle" ? child.r : child.rx;
      const cry = child.kind === "circle" ? child.r : child.ry;
      const crot = child.kind === "circle" ? 0 : child.rotation;
      const c = Math.cos(crot);
      const s = Math.sin(crot);
      const m11 = T.a * c * crx + T.c * s * crx;
      const m21 = T.b * c * crx + T.d * s * crx;
      const m12 = -T.a * s * cry + T.c * c * cry;
      const m22 = -T.b * s * cry + T.d * c * cry;
      const E = (m11 + m22) / 2;
      const F = (m11 - m22) / 2;
      const G = (m21 + m12) / 2;
      const H = (m21 - m12) / 2;
      const Q = Math.hypot(E, H);
      const R = Math.hypot(F, G);
      const rx = Q + R;
      const ry = Math.abs(Q - R);
      if (!(rx > 1e-12) || !(ry > 1e-12)) break;
      const phi = (Math.atan2(H, E) + Math.atan2(G, F)) / 2;
      if (Math.abs(rx - ry) <= 1e-9 * rx) return [{ id, layerId, ...meta, kind: "circle", center: m(child.center), r: rx }];
      return [{ id, layerId, ...meta, kind: "ellipse", center: m(child.center), rx, ry, rotation: phi }];
    }
    case "arc": {
      const sxT = Math.hypot(T.a, T.b);
      const syT = Math.hypot(T.c, T.d);
      // Scale-relative tolerance: rounding in the dot product grows with the column lengths.
      if (Math.abs(T.a * T.c + T.b * T.d) > 1e-9 * sxT * syT) break; // sheared: flatten below
      // Read the ellipse straight off T's orthogonal columns: scalar sx/sy/rot don't commute across nested symbols.
      const rx = child.r * sxT;
      const ry = child.r * syT;
      if (!(rx > 1e-12) || !(ry > 1e-12)) break;
      const phi = Math.atan2(T.b, T.a);
      const det = T.a * T.d - T.b * T.c;
      // A mirror reverses the arc's direction.
      const [s, e] = det >= 0 ? [child.start, child.end] : [-child.end, -child.start];
      return [{ id, layerId, ...meta, kind: "ellipse", center: m(child.center), rx, ry, rotation: phi, start: normAngle(s), end: normAngle(e) }];
    }
  }
  // Anything else (ellipses, bulged polylines, rects...): each primitive as a mapped polyline.
  const out: Entity[] = [];
  for (const p of toPrims(child, ctxOf())) {
    const pts: Vec2[] = [];
    for (const q of flattenPrim(p, 1).pts) {
      const mq = m(q);
      if (!pts.length || dist(pts[pts.length - 1], mq) > 1e-9) pts.push(mq);
    }
    if (pts.length < 2) continue;
    const closed = pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-6;
    out.push({ id: out.length ? idFn() : id, layerId, ...meta, kind: "polyline", points: closed ? pts.slice(0, -1) : pts, closed });
  }
  return out;
}
