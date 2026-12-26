// holes.copy and holes.check: the hole pattern of a panel on panels of other sizes, and what is wrong with the holes
// that are there (kernel/holePattern, state/panelHoles).
import { EDGES, LEAST_EDGE, type Edge } from "../../kernel/holePattern";
import { MAX_HOLE, type HolePanel, checkHoles, copyHoles, findHoles, panelSize, panelsFor } from "../../state/panelHoles";
import { CommandError, assertLayerWritable, lengthArg, register } from "../registry";
import type { SessionLike } from "../session";
import { newId } from "../session";

const r2 = (v: number) => Math.round(v * 100) / 100;
const MOST = 40;
const MOST_PROBLEMS = 200;

function lengthIn(s: SessionLike, v: unknown, name: string, lo: number, hi: number): number | undefined {
  if (v === undefined) return undefined;
  const n = lengthArg(v, s.doc.units, name);
  if (!(n >= lo && n <= hi)) throw new CommandError("bad_args", `"${name}" must be from ${lo} to ${hi} mm.`, { argument: name });
  return n;
}
const refs = (v: unknown, name: string): string[] => {
  const list = typeof v === "string" ? [v] : v;
  if (!Array.isArray(list) || !list.length || list.some((x) => typeof x !== "string" || !x.trim())) throw new CommandError("bad_args", `"${name}" must be a list of panel numbers, names or ids.`, { argument: name });
  return list as string[];
};
const found = (s: SessionLike, fixed: unknown) => findHoles(s.doc, s.index.ctx, lengthIn(s, fixed, "fixed", 0.5, MAX_HOLE));

export function panelArgs(s: SessionLike, f: ReturnType<typeof found>, v: unknown, name: string): HolePanel[] {
  const r = panelsFor(s.doc, f, refs(v, name), s.index.ctx);
  if (r.double.length) {
    const [d] = r.double;
    throw new CommandError("bad_args", `${d.panels.length} panels are marked ${d.ref}: ${d.panels.map((p) => `${p.e.id} (${panelSize(p, s.doc)}, lower left corner at ${r2(p.box.minX)}, ${r2(p.box.minY)})`).join(" and ")}. Give the id of the one you mean.`, { argument: name });
  }
  if (r.missing.length) throw new CommandError("not_found", `No panel for ${r.missing.slice(0, 10).map((x) => JSON.stringify(x)).join(", ")}. A panel is a closed shape with its number written on it; give the number, or the id or name of the shape.`, { argument: name });
  return r.panels;
}

const PANELS = { type: "array", items: { type: "string" }, minItems: 1 };
const FIXED = { description: "Width of the fixed holes, a number in mm or a text with a unit. Default: the holes on a layer with \"fixed\" in its name, else the smaller of the sizes in the drawing." };

register({
  name: "holes.copy",
  summary:
    "Give panels the hole pattern of another panel, also when their sizes differ. Panels are closed shapes, holes are circles in them. The distances to the edges stay the same, rows and columns are spread evenly between them, and larger panels get more, so that holes don't stand farther apart than on the source, across and up each by itself. One hole of each panel is the fixed one. Give several panels in `from` when edges differ, such as one at the bottom of the wall and one under a window: each new panel takes the distances of the one with the same neighbours. `how` says how it worked; `doubts` lists every guess, with the panels and holes it is about, and must be shown to the person before anyone drills. Those holes are also named \"check this hole\".",
  mutates: true,
  args: {
    type: "object",
    properties: {
      from: { ...PANELS, description: "The panels that have their holes, by number (M-12), name or id." },
      to: { ...PANELS, description: "The panels that get them, by number, name or id." },
      edges: { type: "object", properties: Object.fromEntries(EDGES.map((e) => [e, { description: `To the ${e} edge.` }])), additionalProperties: false, description: "Other distances from the middle of the holes to the edges for these panels, each a number in mm or a text with a unit. Default: as on the source." },
      spacing: { description: "Most from one hole to the next, a number in mm or a text with a unit. It counts across and up. Default: the most there is on the source, each way by itself." },
      fixed: FIXED,
      replace: { type: "boolean", description: "Replace the holes a panel has. Default: panels with holes are left alone." },
    },
    required: ["from", "to"],
    additionalProperties: false,
  },
  run(s, a) {
    const f = found(s, a.fixed);
    // Of equal panels with one number, those that have holes show the pattern.
    const named = panelArgs(s, f, a.from, "from");
    const from = named.filter((p) => p.holes.length || !p.mark || !named.some((q) => q.mark === p.mark && q.holes.length));
    const to = panelArgs(s, f, a.to, "to");
    const bare = from.filter((p) => !p.holes.length);
    if (bare.length) throw new CommandError("bad_args", `${bare.map((p) => p.name).join(", ")} ${bare.length === 1 ? "has" : "have"} no holes to copy. Holes are circles up to ${MAX_HOLE} mm wide, not symbols, inside the outline of the panel.`, { argument: "from" });
    if (!from.some((p) => p.holes.length > 1)) throw new CommandError("bad_args", "One hole is not a pattern. Give a panel with at least two holes.", { argument: "from" });
    const given = (a.edges ?? {}) as Record<string, unknown>;
    const edges = Object.fromEntries(EDGES.flatMap((e) => (given[e] === undefined ? [] : [[e, lengthIn(s, given[e], `edges.${e}`, 1, 1000)!]]))) as Partial<Record<Edge, number>>;
    const plan = copyHoles(s.doc, f, from, to, { edges, spacing: lengthIn(s, a.spacing, "spacing", 50, 3000), replace: a.replace === true }, newId);
    const why = plan.skipped.map((x) => `${x.panel.name}: ${x.why}`);
    if (!plan.done.length) throw new CommandError("no_result", `No panel got holes. ${why.join(". ")}.${plan.skipped.some((x) => x.why.endsWith("already")) ? " Set replace to true to replace the holes that are there." : ""}`);
    for (const id of new Set(from.flatMap((p) => p.holes.flatMap((h) => h.circles.map((c) => c.layerId))))) assertLayerWritable(s.doc.layers.find((l) => l.id === id)!);
    s.commit({ label: "Copy Holes", ops: plan.ops });
    return {
      created: plan.done.reduce((n, d) => n + d.holes.length, 0),
      ...(plan.removed ? { removed: plan.removed } : {}),
      panels: plan.done.map((d) => ({ panel: d.panel.name, id: d.panel.e.id, size: panelSize(d.panel, s.doc), columns: d.columns, rows: d.rows, holes: d.holes.length, across: d.across, down: d.down, ...(d.holes.some((h) => h.fixed) ? { fixedAt: d.holes.filter((h) => h.fixed).map((h) => ({ x: r2(h.at.x), y: r2(h.at.y) }))[0] } : {}) })),
      ...(why.length ? { skipped: why } : {}),
      how: plan.how,
      doubts: plan.doubts.map((d) => ({ panels: d.panels, message: d.text, ...(d.holes.length ? { holes: d.holes.slice(0, MOST) } : {}) })),
    };
  },
});

register({
  name: "holes.check",
  summary:
    `Look at the holes of all panels in the drawing for what a shop would ask about: a panel number used twice, panels with no fixed hole or more than one, holes nearer than ${LEAST_EDGE} mm to an edge (Trespa's least) or over it, and holes on top of each other. With the thickness of the panels also holes too far from an edge or from each other, by Trespa's table. \`notes\` say what may be meant and what couldn't be checked, such as panels without holes. ok is true when there are no problems; it doesn't mean that an engineer agrees.`,
  mutates: false,
  args: {
    type: "object",
    properties: {
      panels: { ...PANELS, description: "Only these panels, by number, name or id. Default: all of them." },
      edge: { description: `Least from the middle of a hole to an edge, a number in mm or a text with a unit. Default ${LEAST_EDGE} mm.` },
      thickness: { description: "Thickness of the panels, a number in mm or a text with a unit." },
      fixed: FIXED,
    },
    additionalProperties: false,
  },
  run(s, a) {
    const f = found(s, a.fixed);
    const r = checkHoles(s.doc, f, { edge: lengthIn(s, a.edge, "edge", 1, 500), thickness: lengthIn(s, a.thickness, "thickness", 1, 100) }, a.panels === undefined ? undefined : panelArgs(s, f, a.panels, "panels"));
    return {
      ok: !r.problems.length,
      panels: r.panels,
      holes: r.holes,
      fixed: r.fixed,
      problems: r.problems.slice(0, MOST_PROBLEMS).map((p) => ({ type: p.type, panel: p.panel, message: p.message, ids: p.ids.slice(0, MOST), ...(p.at ? { at: { x: r2(p.at.x), y: r2(p.at.y) } } : {}) })),
      ...(r.problems.length > MOST_PROBLEMS ? { moreProblems: r.problems.length - MOST_PROBLEMS } : {}),
      notes: r.notes.map((n) => ({ message: n.message, ...(n.ids.length ? { ids: n.ids.slice(0, MOST) } : {}) })),
      ...(r.holes ? {} : { hint: `No holes were found. Holes are circles up to ${MAX_HOLE} mm wide inside a closed shape; explode symbols first.` }),
    };
  },
});
