// Layers and document settings.
import { STRIP_TEXTS, TITLE_FORMS, TITLE_TEXTS, readTitleBlock } from "../../kernel/titleBlock";
import { LAYER_WORK, type Layer, type LayerCut } from "../../kernel/types";
import { DIM_SETTING_KEYS, DIM_SETTING_RULES, STANDARDS, dimStyleOf } from "../../kernel/dimensions";
import { formatLength } from "../../kernel/units";
import { type DimChanges, dimStyleOp, dropLooksOps, importedLooks } from "../../state/dimSettings";
import { BUILTIN_SYMBOLS } from "../../kernel/builtinSymbols";
import { titleBlockOf } from "../../state/titleBlock";
import { changeTitleBlock } from "../../state/titleBlockChange";
import { layerDeleteOps } from "../../state/layerDelete";
import { CommandError, layerByRef, lengthArg, register } from "../registry";
import { newId } from "../session";

const layerOut = (l: Layer) => ({ id: l.id, name: l.name, visible: l.visible, locked: l.locked, frozen: !!l.frozen, scale: l.scale, color: l.color, dash: l.dash, ...(l.cut ? { work: l.cut.kind, ...(l.cut.depth ? { depth: l.cut.depth } : {}) } : {}) });

register({
  name: "layer.list",
  summary: "All layers, bottom to top, with the active one marked.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => ({ active: s.doc.activeLayerId, layers: s.doc.layers.map(layerOut) }),
});

const LAYER_PROPS = {
  name: { type: "string" },
  visible: { type: "boolean" },
  locked: { type: "boolean" },
  frozen: { type: "boolean" },
  scale: { type: "number", exclusiveMinimum: 0, description: "Model mm per paper mm (48 = 1/4\" = 1'-0\")." },
  color: { type: "string" },
  dash: { type: "string" },
  work: { enum: [...LAYER_WORK, "none"], description: "What a CNC machine does with this layer: through (cut out), pocket (clear the inside to a depth), engrave (follow the line) or drill. none: not said, which counts as cut through." },
  depth: { description: "How deep, from the top of the material, for pocket, engrave and drill: a number in mm or a text with a unit. 0 takes it off; a drill layer without one goes through." },
};
/** The deepest that makes sense, mm. */
const MAX_DEPTH = 1000;

/** The CNC work after a change of `work`, `depth` or both. */
function workOf(a: Record<string, unknown>, units: Parameters<typeof lengthArg>[1], old?: LayerCut): LayerCut | undefined {
  const kind = (a.work ?? old?.kind) as LayerCut["kind"] | "none" | undefined;
  const depth = a.depth === undefined ? old?.depth : Math.round(lengthArg(a.depth, units, "depth") * 1e6) / 1e6;
  if (depth !== undefined && !(depth >= 0 && depth <= MAX_DEPTH)) throw new CommandError("bad_args", `"depth" must be from 0 to ${MAX_DEPTH} mm.`, { argument: "depth" });
  if (a.depth !== undefined && depth && (!kind || kind === "none" || kind === "through")) throw new CommandError("bad_args", "A depth goes with work pocket, engrave or drill. What is cut through needs none.", { argument: "depth" });
  if (!kind || kind === "none") return undefined;
  return { kind, ...(depth && kind !== "through" ? { depth } : {}) };
}

/** Type-check the optional layer properties shared by layer.add and layer.set. */
function checkLayerProps(a: Record<string, unknown>) {
  const bad = (k: string, what: string) => new CommandError("bad_args", `"${k}" must be ${what}.`, { argument: k });
  if (a.name !== undefined && (typeof a.name !== "string" || !a.name.trim())) throw bad("name", "a non-empty string");
  for (const k of ["visible", "locked", "frozen"]) if (a[k] !== undefined && typeof a[k] !== "boolean") throw bad(k, "a boolean");
  if (a.scale !== undefined && (typeof a.scale !== "number" || !Number.isFinite(a.scale) || !(a.scale > 0))) throw bad("scale", "a finite number greater than zero");
  for (const k of ["color", "dash"]) if (a[k] !== undefined && typeof a[k] !== "string") throw bad(k, "a string");
}

register({
  name: "layer.add",
  summary: "Add a layer and make it the active layer.",
  mutates: true,
  args: { type: "object", properties: { id: { type: "string" }, ...LAYER_PROPS }, additionalProperties: false },
  run(s, a) {
    const { doc } = s;
    if (a.id !== undefined && (typeof a.id !== "string" || !a.id)) throw new CommandError("bad_args", '"id" must be a non-empty string.', { argument: "id" });
    checkLayerProps(a);
    let name = typeof a.name === "string" ? a.name.trim() : "";
    if (typeof a.name !== "string") {
      let n = doc.layers.length + 1;
      while (doc.layers.some((x) => x.name === `Layer ${n}`)) n++;
      name = `Layer ${n}`;
    }
    if (doc.layers.some((l) => l.name === name)) throw new CommandError("bad_args", `A layer named "${name}" already exists.`, { name });
    const id = typeof a.id === "string" ? a.id : newId("layer");
    if (doc.layers.some((l) => l.id === id)) throw new CommandError("bad_args", `A layer with id "${id}" already exists.`, { id });
    const active = doc.layers.find((l) => l.id === doc.activeLayerId);
    const scale = a.scale === undefined ? (active?.scale ?? 48) : (a.scale as number);
    const cut = workOf(a, doc.units);
    const layer: Layer = { id, name, visible: a.visible !== false, locked: a.locked === true, scale, ...(a.frozen ? { frozen: true } : {}), ...(typeof a.color === "string" && a.color ? { color: a.color } : {}), ...(typeof a.dash === "string" && a.dash ? { dash: a.dash } : {}), ...(cut ? { cut } : {}) };
    s.commit({
      label: "New Layer",
      ops: [
        { op: "layer", before: null, after: layer, index: doc.layers.length },
        { op: "activeLayer", before: doc.activeLayerId, after: id },
      ],
    });
    return { created: [id] };
  },
});

register({
  name: "layer.set",
  summary: "Change a layer's properties.",
  mutates: true,
  args: { type: "object", properties: { layer: { type: "string", description: "Layer id or name." }, ...LAYER_PROPS }, required: ["layer"], additionalProperties: false },
  run(s, a) {
    const before = layerByRef(s, a.layer);
    const { layer: _ref, work, depth, ...changes } = a;
    if (!Object.keys(changes).length && work === undefined && depth === undefined) throw new CommandError("bad_args", "Give at least one property to change.");
    checkLayerProps(changes);
    if (typeof changes.name === "string") changes.name = changes.name.trim();
    if (typeof changes.name === "string" && s.doc.layers.some((l) => l.id !== before.id && l.name === changes.name)) throw new CommandError("bad_args", `A layer named "${changes.name}" already exists.`, { name: changes.name });
    const after = { ...before, ...changes } as Layer;
    for (const k of ["color", "dash"] as const) if (changes[k] === "") delete after[k];
    if (work !== undefined || depth !== undefined) {
      const cut = workOf(a, s.doc.units, before.cut);
      if (cut) after.cut = cut;
      else delete after.cut;
    }
    // Not frozen is stored as no flag (as layer.add and the Layers palette do), so frozen:false on a thawed layer changes nothing.
    if (changes.frozen === false) delete after.frozen;
    if (JSON.stringify(before) !== JSON.stringify(after)) s.commit({ label: "Change Layer", ops: [{ op: "layer", before, after, index: s.doc.layers.findIndex((l) => l.id === before.id) }] });
    const warnings: string[] = [];
    if (after.scale !== before.scale) {
      const hasScaled = s.doc.entities.some((e) => !e.bufferOf && e.layerId === before.id && ((e.kind === "polyline" && e.panels) || (e.kind === "text" && e.table)));
      if (hasScaled) warnings.push(`Layer "${after.name}" contains a panel layout or table laid out for 1:${+before.scale.toFixed(4)}; its text may overlap at 1:${+after.scale.toFixed(4)} until redrawn.`);
    }
    return { layer: layerOut(after), ...(warnings.length ? { warnings } : {}) };
  },
});

register({
  name: "layer.active",
  summary: "Make a layer the one new objects land on.",
  mutates: true,
  args: { type: "object", properties: { layer: { type: "string" } }, required: ["layer"], additionalProperties: false },
  run(s, a) {
    const l = layerByRef(s, a.layer);
    if (s.doc.activeLayerId !== l.id) s.commit({ label: "Set Active Layer", ops: [{ op: "activeLayer", before: s.doc.activeLayerId, after: l.id }] });
    return { active: l.id };
  },
});

register({
  name: "layer.delete",
  summary: "Delete a layer and everything on it. The last layer cannot be deleted.",
  mutates: true,
  args: { type: "object", properties: { layer: { type: "string" } }, required: ["layer"], additionalProperties: false },
  run(s, a) {
    const l = layerByRef(s, a.layer);
    if (s.doc.layers.length <= 1) throw new CommandError("bad_args", "The last layer cannot be deleted.");
    const plan = layerDeleteOps(s.doc, l.id);
    if ("error" in plan) throw new CommandError("locked", plan.error);
    s.commit({ label: "Delete Layer", ops: plan.ops });
    const doomed = plan.ops.flatMap((o) => (o.op === "remove" ? [o.entity.id] : []));
    return { removed: doomed };
  },
});

register({
  name: "doc.set",
  summary: "Change the drawing's display units or drafting standard.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      units: { enum: ["architectural", "engineering", "inches", "feet", "mm", "cm", "m"] },
      standard: { type: "string", description: "Drafting standard, e.g. ANSI." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    if (a.units === undefined && a.standard === undefined) throw new CommandError("bad_args", "Give units, standard or both.");
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    if (a.units !== undefined) {
      if (!["architectural", "engineering", "inches", "feet", "mm", "cm", "m"].includes(String(a.units))) throw new CommandError("bad_args", `Unknown units "${String(a.units)}".`, { argument: "units" });
      if (a.units !== s.doc.units) {
        before.units = s.doc.units;
        after.units = a.units;
      }
    }
    if (a.standard !== undefined && !Object.hasOwn(STANDARDS, String(a.standard))) throw new CommandError("bad_args", `Unknown standard "${String(a.standard)}". Choose one of: ${Object.keys(STANDARDS).join(", ")}.`, { argument: "standard" });
    if (a.standard !== undefined && a.standard !== s.doc.standard) {
      before.standard = s.doc.standard;
      after.standard = a.standard;
    }
    if (Object.keys(after).length) s.commit({ label: "Change Document", ops: [{ op: "docProps", before, after }] });
    return { units: s.doc.units, standard: s.doc.standard };
  },
});

register({
  name: "doc.dimStyle",
  summary: "Change how the drawing's dimensions look (imported ones keep their file's look unless includeImported is true): decimals, unit label, text height, arrows. Only the settings you give change; null puts one back to the drafting standard's, and reset: true puts them all back. With no arguments, returns the current settings.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      decimals: { type: ["integer", "null"], description: "Decimal places, 0 to 8, for decimal units (mm, cm, m, inches, feet, engineering)." },
      fraction: { type: ["integer", "null"], description: "Smallest fraction of an inch for architectural units: 16 means 1/16\". One of 1, 2, 4, 8, 16, 32, 64." },
      unitLabel: { type: ["boolean", "null"], description: "false leaves the unit off decimal lengths: 8000 instead of 8000 mm." },
      textHeight: { type: ["number", "null"], description: "Text height in paper mm (multiplied by the layer's scale)." },
      arrowSize: { type: ["number", "null"], description: "Arrow length in paper mm." },
      arrow: { type: ["string", "null"], description: "filled, open, tick (a slash) or dot." },
      includeImported: { type: "boolean", description: "Make dimensions imported from other programs' DXF files follow these settings too." },
      reset: { type: "boolean", description: "Go back to the drafting standard's look before applying the other settings." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const changes: Record<string, unknown> = a.reset === true ? Object.fromEntries(DIM_SETTING_KEYS.map((k) => [k, null])) : {};
    for (const k of DIM_SETTING_KEYS) {
      if (a[k] === undefined) continue;
      if (a[k] !== null && !DIM_SETTING_RULES[k].ok(a[k])) throw new CommandError("bad_args", `"${k}" must be ${DIM_SETTING_RULES[k].want}.`, { argument: k });
      changes[k] = a[k];
    }
    const op = dimStyleOp(s.doc, changes as DimChanges);
    const ops = [...(op ? [op] : []), ...(a.includeImported === true ? dropLooksOps(s.doc) : [])];
    if (ops.length) s.commit({ label: "Dimension Settings", ops });
    const imported = importedLooks(s.doc).length;
    const st = dimStyleOf(s.doc);
    return { dimStyle: s.doc.dimStyle ?? {}, ...(imported ? { importedKeepingTheirLook: imported } : {}), textHeight: st.textHeight, arrowSize: st.arrowSize, arrow: st.arrow, example: formatLength(2438.4, s.doc.units, st.format) };
  },
});

register({
  name: "symbol.list",
  summary: "Symbols you can place: the drawing's own, then the built-ins (swing, sliding, pocket, bifold and garage doors, window, north arrow, section mark, plumbing, kitchen, bed and electrical fixtures) marked builtin. `opening` is the wall opening width in mm.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => ({
    symbols: [
      ...s.doc.symbols.map((d) => ({ id: d.id, name: d.name, entities: d.entities.length, ...(d.opening ? { opening: d.opening.width } : {}) })),
      // Built-ins can be placed by id or name without being in the drawing yet.
      ...BUILTIN_SYMBOLS.filter((b) => !s.doc.symbols.some((d) => d.id === b.id)).map((d) => ({ id: d.id, name: d.name, entities: d.entities.length, builtin: true, ...(d.opening ? { opening: d.opening.width } : {}) })),
    ],
  }),
});

register({
  name: "doc.titleBlock",
  summary: "Set the fields of the title block drawn on every sheet and in PDF/SVG exports (only the fields you give change). With no fields, returns the current block.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      title: { type: "string" },
      drawnBy: { type: "string" },
      date: { type: "string" },
      scale: { type: "string", description: "Blank shows the layout's scale (its largest viewport's), or the active layer's in model space." },
      sheetNo: { type: "string" },
      form: { enum: [...TITLE_FORMS], description: "strip: a full title block down the right side with a frame around the sheet, room for a review stamp, and the fields below. A drawing in its way is moved clear of it, on larger paper when needed. corner (default): the small block. Paper lower than 270 mm keeps the small one." },
      project: { type: "string" },
      address: { type: "string" },
      jobNo: { type: "string" },
      checkedBy: { type: "string" },
      status: { type: "string", description: "What the set may be used for, e.g. \"NOT FOR CONSTRUCTION\"." },
      parties: { type: "array", items: { type: "object", properties: { role: { type: "string" }, name: { type: "string" } }, required: ["role", "name"], additionalProperties: false }, description: "Architect, contractor, panel maker and so on, from the top." },
      revisions: { type: "array", items: { type: "object", properties: { no: { type: "string" }, date: { type: "string" }, text: { type: "string" } }, required: ["no", "date", "text"], additionalProperties: false }, description: "Oldest first." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const cur = titleBlockOf(s.doc);
    let next = { ...cur };
    let given = 0;
    for (const k of [...TITLE_TEXTS, ...STRIP_TEXTS]) {
      if (a[k] === undefined) continue;
      if (typeof a[k] !== "string") throw new CommandError("bad_args", `"${k}" must be a string.`, { argument: k });
      next[k] = a[k] as string;
      given++;
    }
    // Blank sheet number reads back as "1" everywhere else (titleBlockOf, dialog, native JSON).
    next.sheetNo = next.sheetNo || "1";
    for (const k of ["form", "parties", "revisions"] as const) {
      if (a[k] === undefined) continue;
      if (k === "form" ? !TITLE_FORMS.includes(a[k] as "strip") : !Array.isArray(a[k])) throw new CommandError("bad_args", k === "form" ? '"form" must be corner or strip.' : `"${k}" must be a list.`, { argument: k });
      if (k !== "form")
        for (const [i, row] of (a[k] as unknown[]).entries())
          for (const f of k === "parties" ? ["role", "name"] : ["no", "date", "text"])
            if (typeof (row as Record<string, unknown> | null)?.[f] !== "string") throw new CommandError("bad_args", `"${k}[${i}].${f}" must be text.`, { argument: k });
      next = { ...next, [k]: a[k] };
      given++;
    }
    next = readTitleBlock(next)!;
    if (!given || JSON.stringify(next) === JSON.stringify(cur)) return { titleBlock: given ? next : cur };
    const { patch, sheet, covers } = changeTitleBlock(s.doc, s.index.ctx, next);
    s.commit(patch);
    return { titleBlock: next, ...(sheet ? { sheet } : {}), ...(covers ? { warnings: [covers] } : {}) };
  },
});
