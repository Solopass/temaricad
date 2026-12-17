// Merge a parsed DXF into an existing drawing as one undoable patch.
// Imported layers get a prefix, and every imported id is remapped so nothing collides with the drawing.
import { newId } from "../api/session";
import type { CadDocument, Entity, Id, Layer, SymbolDef } from "../kernel/types";
import type { Op, Patch } from "./ops";

export interface DxfMergeResult {
  patch: Patch;
  layers: number;
  symbols: number;
  entities: number;
}

/** `<prefix> / <name>`, kept unique among the drawing's layer names. */
function layerName(taken: Set<string>, prefix: string, name: string) {
  const base = prefix ? `${prefix} / ${name}` : name;
  let out = base;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${base} (${i})`;
  taken.add(out.toLowerCase());
  return out;
}

export function mergeDxfPatch(doc: CadDocument, imported: CadDocument, prefix: string): DxfMergeResult {
  const layerIds = new Map<Id, Id>();
  const symbolIds = new Map<Id, Id>();
  const taken = new Set(doc.layers.map((l) => l.name.toLowerCase()));
  const ops: Op[] = [];

  const layers: Layer[] = imported.layers.map((l) => {
    const id = newId("l");
    layerIds.set(l.id, id);
    return { ...l, id, name: layerName(taken, prefix, l.name) };
  });
  layers.forEach((after, i) => ops.push({ op: "layer", before: null, after, index: doc.layers.length + i }));
  const layerOf = (id: Id) => layerIds.get(id) ?? layers[0]?.id ?? doc.activeLayerId;

  for (const s of imported.symbols) symbolIds.set(s.id, newId("s"));
  const entity = (e: Entity): Entity => {
    const out = { ...e, id: newId(), layerId: layerOf(e.layerId) } as Entity;
    if (out.kind === "symbol") out.symbolId = symbolIds.get(out.symbolId) ?? out.symbolId;
    if (out.kind === "wall" && out.openings) out.openings = out.openings.map((o) => ({
        ...o,
        id: newId("op"),
        ...(o.symbolId ? { symbolId: symbolIds.get(o.symbolId) ?? o.symbolId } : {}),
      }));
    return out;
  };
  const symbols: SymbolDef[] = imported.symbols.map((s) => ({ ...s, id: symbolIds.get(s.id)!, entities: s.entities.map(entity) }));
  symbols.forEach((after, i) => ops.push({ op: "symbolDef", before: null, after, index: doc.symbols.length + i }));

  const entities = imported.entities.map(entity);
  entities.forEach((e, i) => ops.push({ op: "add", entity: e, index: doc.entities.length + i }));
  return { patch: { label: "Import DXF", ops }, layers: layers.length, symbols: symbols.length, entities: entities.length };
}
