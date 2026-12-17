// Wall assembly styles: double-cavity, insulated and other layered walls.
import { WALL_STYLES, wallStyleRef } from "../../kernel/wallStyles";
import { patternById } from "../../kernel/hatch";
import type { Entity, UnitSystem, WallEntity, WallLayer } from "../../kernel/types";
import { replacePatch } from "../../state/ops";
import { CommandError, editableEntities, lengthArg, register } from "../registry";

const IDS = { description: "A wall id or a list of wall ids." };

register({
  name: "wall.styles",
  summary: "List the built-in wall assembly styles (id, name, layers, total thickness in mm).",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: () => ({ styles: WALL_STYLES.map((s) => ({ id: s.id, name: s.name, thickness: s.layers.reduce((t, l) => t + l.thickness, 0), layers: s.layers })) }),
});

function layersArg(v: unknown, u: UnitSystem): WallLayer[] {
  if (!Array.isArray(v) || !v.length) throw new CommandError("bad_args", '"layers" must be a non-empty list of {name, thickness, fill?}.', { argument: "layers" });
  return v.map((l, i) => {
    if (!l || typeof l !== "object") throw new CommandError("bad_args", `layers[${i}] must be an object.`, { argument: "layers" });
    const o = l as Record<string, unknown>;
    const thickness = lengthArg(o.thickness, u, `layers[${i}].thickness`);
    if (!(thickness > 0)) throw new CommandError("bad_args", `layers[${i}].thickness must be greater than zero.`, { argument: "layers" });
    if (o.fill !== undefined && (typeof o.fill !== "string" || !patternById(o.fill))) throw new CommandError("bad_args", `layers[${i}].fill is not a known hatch pattern.`, { argument: "layers" });
    return { name: typeof o.name === "string" && o.name ? o.name : `Layer ${i + 1}`, thickness, ...(o.fill ? { fill: o.fill as string } : {}) };
  });
}

register({
  name: "wall.style",
  summary:
    "Give walls a layered assembly (use `style` for a built-in id/name from wall.styles, or give custom `layers`, listed from the right-hand face to the left-hand one). The wall's thickness becomes the sum of the layers, and the layer boundaries and fills draw in render, plot and DXF export. `clear: true` removes the assembly and keeps the thickness.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      ids: IDS,
      style: { type: "string", description: "Built-in style id or name." },
      layers: { type: "array", items: { type: "object" }, description: "Custom layers: [{name, thickness, fill?}]." },
      name: { type: "string", description: "Name for a custom assembly." },
      clear: { type: "boolean" },
    },
    required: ["ids"],
    additionalProperties: false,
  },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    const bad = ents.find((e) => e.kind !== "wall");
    if (bad) throw new CommandError("bad_args", `"${bad.id}" is a ${bad.kind}, not a wall.`, { id: bad.id });
    const given = [a.style !== undefined, a.layers !== undefined, a.clear === true].filter(Boolean).length;
    if (given !== 1) throw new CommandError("bad_args", 'Give exactly one of "style", "layers" or "clear".');
    let assembly: WallEntity["assembly"];
    if (a.style !== undefined) {
      const p = typeof a.style === "string" ? wallStyleRef(a.style) : undefined;
      if (!p) throw new CommandError("not_found", `No wall style "${String(a.style)}". See wall.styles.`, { style: a.style });
      assembly = { name: p.name, layers: p.layers.map((l) => ({ ...l })) };
    } else if (a.layers !== undefined) {
      assembly = { name: typeof a.name === "string" && a.name ? a.name : "Custom", layers: layersArg(a.layers, s.doc.units) };
    }
    const thickness = assembly ? assembly.layers.reduce((t, l) => t + l.thickness, 0) : 0;
    const pairs = (ents as WallEntity[]).flatMap((w) => {
      const after: WallEntity = { ...w };
      if (assembly) {
        after.assembly = { name: assembly.name, layers: assembly.layers.map((l) => ({ ...l })) };
        after.thickness = thickness;
      } else delete after.assembly;
      // Walls that already have this assembly are left alone, so a repeat is not an empty undo step.
      return JSON.stringify(w.assembly ?? null) !== JSON.stringify(after.assembly ?? null) || w.thickness !== after.thickness ? [[w, after] as [Entity, Entity]] : [];
    });
    if (pairs.length) s.commit(replacePatch("Wall Style", pairs));
    return { changed: pairs.map(([e]) => e.id), ...(assembly ? { style: assembly.name, thickness } : {}) };
  },
});
