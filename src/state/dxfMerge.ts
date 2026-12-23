// Merge a parsed DXF into an existing drawing as one undoable patch.
// Imported layers get a prefix, and every imported id is remapped so nothing collides with the drawing.
import { relink } from "./viewNotes";
import { newId } from "../api/session";
import type { CadDocument, Entity, Id, Layer, SymbolDef } from "../kernel/types";
import type { Op, Patch } from "./ops";
import { BUILTIN_SYMBOLS } from "../kernel/builtinSymbols";
import { ensureSymbolOps } from "./symbols";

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
  const refsOf = (e: Entity): Id[] => (e.kind === "symbol" ? [e.symbolId] : e.kind === "wall" ? (e.openings ?? []).flatMap((o) => (o.symbolId ? [o.symbolId] : [])) : []);
  // Sheets stay behind, and so do the blocks that only they use.
  const wanted = new Set<Id>();
  const reach = (list: Entity[]): void => {
    for (const id of list.flatMap(refsOf)) {
      if (wanted.has(id)) continue;
      wanted.add(id);
      reach(imported.symbols.find((s) => s.id === id)?.entities ?? []);
    }
  };
  reach((imported.layouts ?? []).flatMap((l) => l.entities ?? []));
  const onSheets = new Set(wanted);
  wanted.clear();
  reach(imported.entities);
  const incoming = imported.symbols.filter((s) => wanted.has(s.id) || !onSheets.has(s.id));
  const taken = new Set(doc.layers.map((l) => l.name.toLowerCase()));
  const ops: Op[] = [];

  const layers: Layer[] = imported.layers.map((l) => {
    const id = newId("l");
    layerIds.set(l.id, id);
    return { ...l, id, name: layerName(taken, prefix, l.name) };
  });
  layers.forEach((after, i) => ops.push({ op: "layer", before: null, after, index: doc.layers.length + i }));
  const layerOf = (id: Id) => layerIds.get(id) ?? layers[0]?.id ?? doc.activeLayerId;

  for (const s of incoming) symbolIds.set(s.id, newId("s"));
  // Entity ids (dimension refs point at these) and group ids are remapped consistently across the whole import.
  const entityIds = new Map<Id, Id>();
  for (const e of imported.entities) entityIds.set(e.id, newId());
  const groupIds = new Map<Id, Id>();
  const groupOf = (g: Id) => {
    let id = groupIds.get(g);
    if (!id) groupIds.set(g, (id = newId("g")));
    return id;
  };
  const entity = (e: Entity, top = false): Entity => {
    const out = { ...e, id: (top && entityIds.get(e.id)) || newId(), layerId: layerOf(e.layerId) } as Entity;
    if (e.groups) out.groups = e.groups.map(groupOf);
    relink(out, groupOf);
    if (out.kind === "dimension") {
      out.refs = out.refs.map((r) => (r && entityIds.has(r.entityId) ? { ...r, entityId: entityIds.get(r.entityId)! } : null)) as typeof out.refs;
    }
    if (out.kind === "symbol") out.symbolId = symbolIds.get(out.symbolId) ?? out.symbolId;
    if (out.kind === "wall" && out.openings) out.openings = out.openings.map((o) => ({
        ...o,
        id: newId("op"),
        ...(o.symbolId ? { symbolId: symbolIds.get(o.symbolId) ?? o.symbolId } : {}),
      }));
    return out;
  };
  // Symbols are placed by name too (symbol.place, opening.add): keep imported names unique among the drawing's and the built-ins'.
  const takenSymbols = new Set([...doc.symbols, ...BUILTIN_SYMBOLS].map((s) => s.name.toLowerCase()));
  const symbolName = (name: string) => {
    let out = name;
    for (let i = 2; takenSymbols.has(out.toLowerCase()); i++) out = `${name} (${i})`;
    takenSymbols.add(out.toLowerCase());
    return out;
  };
  const symbols: SymbolDef[] = incoming.map((s) => ({ ...s, id: symbolIds.get(s.id)!, name: symbolName(s.name), entities: s.entities.map((e) => entity(e)) }));
  symbols.forEach((after, i) => ops.push({ op: "symbolDef", before: null, after, index: doc.symbols.length + i }));

  const entities = imported.entities.map((e) => entity(e, true));
  // Doors and windows written by name as built-ins ("builtin:...") become the drawing's own definitions,
  // as placing one in the app, pasting or draw.add does (DXF export and plotting read doc.symbols).
  const working = { ...doc, symbols: [...doc.symbols, ...symbols] };
  for (const id of [...entities, ...symbols.flatMap((x) => x.entities)].flatMap(refsOf))
    for (const o of ensureSymbolOps(working, id)) {
      const sd = o as Extract<Op, { op: "symbolDef" }>;
      ops.push({ ...sd, index: working.symbols.length });
      working.symbols.push(sd.after as SymbolDef);
    }
  entities.forEach((e, i) => ops.push({ op: "add", entity: e, index: doc.entities.length + i }));
  if (imported.pictures) ops.push({ op: "docProps", before: { pictures: doc.pictures }, after: { pictures: { ...imported.pictures, ...doc.pictures } } });
  return { patch: { label: "Import DXF", ops }, layers: layers.length, symbols: symbols.length, entities: entities.length };
}
