// draw.holeDims: dimensions from the edges of panels to their holes (kernel/holeDims, state/holeDims).
import { HOLE_DIMS, holeDims, panelsToDimension } from "../../state/holeDims";
import { MAX_HOLE, findHoles } from "../../state/panelHoles";
import { CommandError, assertLayerWritable, layerByRef, register } from "../registry";
import { newId } from "../session";
import { panelArgs } from "./holes";

const ANGLED = (names: string[]) => `No dimensions on ${names.slice(0, 20).join(", ")}: ${names.length === 1 ? "it stands" : "they stand"} at an angle. Dimension ${names.length === 1 ? "it" : "them"} by hand with aligned dimensions.`;
const MOST = 40;

register({
  name: "draw.holeDims",
  summary:
    `Dimension the holes of panels the way shop drawings do: strings from one edge to the first hole, from hole to hole and to the other edge, across and up. Panels in line with the same places share one string; holes at a notch get one of their own. Every string goes where it can be read, beside the panels or on them, clear of holes, numbers and what a PDF behind the drawing shows there. Lengths are inches with fractions, with three decimals where no fraction is exact, or mm. The dimensions are called "${HOLE_DIMS}"; calling it again after a change replaces them. \`crowded\` lists panels where a number lies over something: move it by hand.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      panels: { type: "array", items: { type: "string" }, minItems: 1, description: "The panels, by number (M-12), name or id. Default: panels with holes that were not read from the PDF behind the drawing; when there are none, all panels with holes." },
      each: { type: "boolean", description: "true: all dimensions on every panel, also where panels in line have the same ones." },
      whole: { type: "boolean", description: "The whole width and height of the panels too. Default: only for panels that were not read from a PDF, which shows them already." },
      layer: { type: "string", description: 'Layer id or name. Default: "Hole dimensions", which is made when it is missing.' },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const layer = a.layer === undefined ? undefined : layerByRef(s, a.layer);
    if (layer) assertLayerWritable(layer);
    const f = findHoles(s.doc, s.index.ctx);
    const asked = a.panels === undefined ? panelsToDimension(f) : panelArgs(s, f, a.panels, "panels");
    const panels = asked.filter((p) => p.holes.length);
    const bare = asked.filter((p) => !p.holes.length).map((p) => p.name);
    if (!panels.length) throw new CommandError("no_result", `${bare.length ? `No holes on ${bare.slice(0, 10).join(", ")}` : "No panel with holes was found"}. Holes are circles up to ${MAX_HOLE} mm wide inside a closed shape.`);
    const r = holeDims(s.doc, s.index.ctx, f, panels, { layer, each: a.each === true, whole: a.whole as boolean | undefined }, newId);
    if (!r.made.length) throw new CommandError("no_result", r.known ? "All these holes are dimensioned already." : r.angled.length ? ANGLED(r.angled.map((p) => p.name)) : "There is no room for the dimensions.");
    s.commit({ label: "Dimension Holes", ops: r.ops });
    const noWords = s.doc.underlay?.paper && !s.doc.underlay.words;
    return {
      created: r.made.map((d) => d.id),
      name: HOLE_DIMS,
      layer: s.doc.layers.find((l) => l.id === r.layer)!.name,
      panels: r.panels.map((p) => p.name),
      strings: r.strings,
      ...(r.replaced ? { replaced: r.replaced } : {}),
      ...(r.shared.length ? { shared: r.shared.map((ps) => ps.map((p) => p.name)) } : {}),
      ...(r.known ? { alreadyThere: r.known } : {}),
      ...(r.crowded.length ? { crowded: r.crowded.slice(0, MOST).map((c) => ({ panel: c.panel.name, ids: c.ids })) } : {}),
      notes: [
        ...(bare.length ? [`No holes on ${bare.slice(0, 20).join(", ")}.`] : []),
        ...(r.angled.length ? [ANGLED(r.angled.map((p) => p.name))] : []),
        ...(r.crowded.length ? [`On ${r.crowded.map((c) => c.panel.name).slice(0, 20).join(", ")} there was no free place, so a number or line lies over something. Move it by hand.`] : []),
        ...(noWords ? ["The words on the PDF behind the drawing are not known, so dimensions may lie over them. Read the panels from the PDF again to have them kept clear."] : []),
      ],
    };
  },
});
