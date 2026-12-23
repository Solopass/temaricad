// Drawing health: `audit` reports problems and unused things, `purge` cleans them up in one undo step.
import { BUILTIN_SYMBOLS } from "../../kernel/builtinSymbols";
import { entityBBox } from "../../kernel/prims";
import type { Entity, Id } from "../../kernel/types";
import { dist } from "../../kernel/vec";
import { dropLayerOverridesOp } from "../../state/layerDelete";
import { removePatch, type Op } from "../../state/ops";
import { sheetEntities } from "../../state/sheetModel";
import { CommandError, register } from "../registry";
import type { SessionLike } from "../session";

/** Symbol ids that an entity list points at: symbol instances and wall openings. */
function symbolRefs(ents: readonly Entity[]): Id[] {
  const out: Id[] = [];
  for (const e of ents) {
    if (e.kind === "symbol") out.push(e.symbolId);
    else if (e.kind === "wall") for (const o of e.openings ?? []) if (o.symbolId) out.push(o.symbolId);
  }
  return out;
}

/** Symbol definitions that nothing in the drawing reaches, directly or through another symbol. */
function unusedSymbolIds(s: SessionLike, exclude?: ReadonlySet<Id>): Id[] {
  const defs = new Map(s.doc.symbols.map((d) => [d.id, d]));
  const live = new Set<Id>();
  // In-place edit buffers mirror their definition, which the edited instance already reaches.
  const queue = symbolRefs([...s.doc.entities.filter((e) => !e.bufferOf && !exclude?.has(e.id)), ...sheetEntities(s.doc)]);
  while (queue.length) {
    const id = queue.pop() as Id;
    if (live.has(id)) continue;
    live.add(id);
    const d = defs.get(id);
    if (d) queue.push(...symbolRefs(d.entities));
  }
  return s.doc.symbols.filter((d) => !live.has(d.id)).map((d) => d.id);
}

const isZeroLength = (e: Entity) => (e.kind === "line" || e.kind === "wall") && dist(e.a, e.b) < 1e-6;

/** True when every number stored on the entity is finite (a NaN coordinate slips past box maths). */
function allFinite(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(allFinite);
  if (v && typeof v === "object") return Object.values(v).every(allFinite);
  return true;
}

function finiteBox(s: SessionLike, e: Entity): boolean {
  const b = entityBBox(e, s.index.ctx);
  return !!b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && allFinite(e);
}

register({
  name: "audit",
  summary: "Check the drawing for problems (zero-length lines, bad bounding boxes, broken dimension references, missing symbols) and list unused symbols and empty layers.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const d = s.doc;
    const ids = new Set(d.entities.map((e) => e.id));
    const known = new Set([...d.symbols.map((x) => x.id), ...BUILTIN_SYMBOLS.map((x) => x.id)]);
    // Temporary in-place symbol edit copies are checked through their definition, not as drawing entities.
    const ents = d.entities.filter((e) => !e.bufferOf);
    const zeroLengthLines = ents.filter(isZeroLength).map((e) => e.id);
    const invalidBBox = ents.filter((e) => (e.kind === "guide" ? !allFinite(e) || (!!e.dir && e.dir.x === 0 && e.dir.y === 0) : !finiteBox(s, e))).map((e) => e.id);
    const orphanedDimRefs = ents.filter((e) => e.kind === "dimension" && e.refs.some((r) => r && !ids.has(r.entityId))).map((e) => e.id);
    const missingSymbolDefs = ents.filter((e) => symbolRefs([e]).some((id) => !known.has(id))).map((e) => e.id);
    const used = new Set([...d.entities, ...sheetEntities(d)].map((e) => e.layerId));
    const emptyLayers = d.layers.filter((l) => l.id !== d.activeLayerId && !used.has(l.id)).map((l) => l.id);
    return {
      zeroLengthLines,
      invalidBBox,
      orphanedDimRefs,
      missingSymbolDefs,
      unusedSymbols: unusedSymbolIds(s),
      emptyLayers,
      ok: !zeroLengthLines.length && !invalidBBox.length && !orphanedDimRefs.length && !missingSymbolDefs.length,
    };
  },
});

function flag(a: Record<string, unknown>, key: string, dflt: boolean): boolean {
  const v = a[key];
  if (v === undefined) return dflt;
  if (typeof v !== "boolean") throw new CommandError("bad_args", `"${key}" must be true or false.`, { argument: key });
  return v;
}

register({
  name: "purge",
  summary: "Remove unused symbol definitions and empty layers (and optionally zero-length lines and walls) as one undo step. Never removes the active layer.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      symbols: { type: "boolean", description: "Remove unused symbol definitions. Default true." },
      layers: { type: "boolean", description: "Remove empty non-active layers. Default true." },
      zeroLength: { type: "boolean", description: "Remove zero-length lines and walls. Default false." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const wantSymbols = flag(a, "symbols", true);
    const wantLayers = flag(a, "layers", true);
    const wantZero = flag(a, "zeroLength", false);
    const d = s.doc;
    const blocked = new Set(d.layers.filter((l) => l.locked || l.frozen).map((l) => l.id));

    const removedEntities = wantZero ? d.entities.filter((e) => !e.bufferOf && isZeroLength(e) && !e.locked && !blocked.has(e.layerId)).map((e) => e.id) : [];
    const gone = new Set(removedEntities);
    const ops: Op[] = [...removePatch(d, "", removedEntities).ops];

    const removedLayers: Id[] = [];
    if (wantLayers) {
      const used = new Set([...d.entities.filter((e) => !gone.has(e.id)), ...sheetEntities(d)].map((e) => e.layerId));
      for (let i = d.layers.length - 1; i >= 0; i--) {
        const l = d.layers[i];
        if (l.id === d.activeLayerId || l.locked || l.frozen || used.has(l.id) || d.layers.length - removedLayers.length <= 1) continue;
        removedLayers.unshift(l.id);
        ops.push({ op: "layer", before: l, after: null, index: i });
      }
    }

    const dropOverrides = removedLayers.length ? dropLayerOverridesOp(d, new Set(removedLayers)) : null;
    if (dropOverrides) ops.push(dropOverrides);

    const removedSymbols: Id[] = [];
    if (wantSymbols) {
      const unused = new Set(unusedSymbolIds(s, gone));
      for (let i = d.symbols.length - 1; i >= 0; i--) {
        if (!unused.has(d.symbols[i].id)) continue;
        removedSymbols.unshift(d.symbols[i].id);
        ops.push({ op: "symbolDef", before: d.symbols[i], after: null, index: i });
      }
    }

    if (ops.length) s.commit({ label: "Purge", ops });
    return { removedSymbols, removedLayers, removedEntities };
  },
});
