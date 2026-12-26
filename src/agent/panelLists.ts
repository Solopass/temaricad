// Panels with numbers and holes, told in short: a sheet can have hundreds, and a local model has room for a few thousand words.
import { type HolePanel, type HoleProblem, findHoles, panelSize, panelsFor } from "../state/panelHoles";
import { rowText } from "../kernel/holePattern";
import { fail, round, store } from "./common";

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
/** Holes this near to one line stand in one row. */
const ROW = 3;

/** Equal lines told once, in their first order: "M-63 (5 of them): 73" x 24 1/4", 6 holes". */
export function togetherPanels(list: { mark: string | null; says: string }[]): string[] {
  const same = new Map<string, { mark: string | null; says: string; count: number }>();
  for (const p of list) {
    const key = JSON.stringify([p.mark, p.says]);
    const had = same.get(key);
    if (had) had.count++;
    else same.set(key, { ...p, count: 1 });
  }
  return [...same.values()].map((p) => `${p.mark ?? "no number"}${p.count > 1 ? ` (${p.count} of them)` : ""}: ${p.says}`);
}

/** Numbers in one line, each once. */
export const numbersOf = (marks: (string | null)[], most = 120): string => {
  const all = [...new Set(marks.filter((m) => m !== null))];
  return all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.join(", ");
};

/** Where the holes stand from edge to edge, one way: null when they stand in no rows. */
function rows(p: HolePanel, up: boolean, units: Parameters<typeof rowText>[2]): string | null {
  const [from, to] = up ? [p.box.minY, p.box.maxY] : [p.box.minX, p.box.maxX];
  // From the top down, as on the sheet.
  const at = p.holes.map((h) => (up ? to - h.c.y : h.c.x - from)).sort((a, b) => a - b);
  const lines = at.filter((v, i) => i === 0 || v - at[i - 1] > ROW);
  return lines.length && lines.length <= 12 ? rowText(lines, to - from, units) : null;
}

/** The panels with these numbers, or all of them in short. */
export function listPanels(arg: unknown) {
  const refs = typeof arg === "string" ? [arg] : arg;
  if (!Array.isArray(refs) || !refs.length || refs.some((r) => typeof r !== "string" || !r.trim())) return fail(`'panels' must be a list of panel numbers, such as ["M-12", "M-14"], or ["all"]`);
  const { doc, index } = store();
  const f = findHoles(doc, index.ctx);
  const marked = f.panels.filter((p) => p.mark);
  if (refs.length === 1 && /^all$/i.test(refs[0].trim()) && !marked.some((p) => /^all$/i.test(p.mark!))) {
    const list = togetherPanels(marked.map((p) => ({ mark: p.mark, says: `${panelSize(p, doc)}, ${n(p.holes.length, "hole")}` })));
    return { total: marked.length, panels: list.slice(0, 200), ...(list.length > 200 ? { more: list.length - 200 } : {}), withoutHoles: numbersOf(marked.filter((p) => !p.holes.length).map((p) => p.mark)) };
  }
  const r = panelsFor(doc, f, refs as string[], index.ctx);
  // Of several with one number every one is told: the user has to say which is meant.
  const found = [...new Set([...r.panels, ...r.double.flatMap((d) => d.panels)])];
  const shown = found.slice(0, 40);
  return {
    total: found.length,
    panels: shown.map((p) => {
      const fixed = p.holes.filter((h) => h.fixed).length;
      const [across, down] = [rows(p, false, doc.units), rows(p, true, doc.units)];
      return { panel: p.name, id: p.e.id, size: panelSize(p, doc), lowerLeftMm: { x: round(p.box.minX), y: round(p.box.minY) }, holes: p.holes.length, ...(p.holes.length ? { fixed, ...(across ? { across } : {}), ...(down ? { down } : {}) } : {}), ...(p.none ? { says: p.none.slice(0, 80) } : {}) };
    }),
    ...(found.length > shown.length ? { more: found.length - shown.length } : {}),
    ...(r.double.length ? { sameNumber: r.double.map((d) => `${d.ref} is on ${d.panels.length} panels of different sizes. Ask the user which one is meant, and leave it alone until then.`) } : {}),
    ...(r.missing.length ? { notInTheDrawing: r.missing, tellUser: "Tell the user which numbers are not in the drawing." } : {}),
  };
}

const MOST_PROBLEMS = 12;
type Told = { type: HoleProblem["type"]; message: string; ids: string[]; panel?: string };
/** Many problems of the holes by kind, each kind with its panels. Few stay as they are. */
export function problemsInShort(problems: Told[]): (Told | { type: string; count: number; panels: string; example: string })[] {
  const plain = (ps: Told[]) => ps.map((p) => ({ ...p, ids: p.ids.slice(0, 6) }));
  if (problems.length <= MOST_PROBLEMS) return plain(problems);
  const kinds = new Map<string, Told[]>();
  for (const p of problems) kinds.set(p.type, [...(kinds.get(p.type) ?? []), p]);
  const out: ReturnType<typeof problemsInShort> = [];
  for (const [type, ps] of kinds) {
    // Panels with one number and different sizes are told each: they are the ones to ask about.
    if (ps.length < 3 || type === "double-number") out.push(...plain(ps.slice(0, 20)));
    if (type === "double-number" ? ps.length > 20 : ps.length > 2) out.push({ type, count: ps.length, panels: numbersOf(ps.map((p) => p.panel ?? null)), example: ps[0].message });
  }
  return out;
}

/** The panels that can get holes, and why the others can't: one wrong number is no reason to leave the rest undone. */
export function clearTargets(refs: unknown): { to: unknown; leftOut: string[] } {
  if (!Array.isArray(refs) || refs.some((r) => typeof r !== "string")) return { to: refs, leftOut: [] };
  const { doc, index } = store();
  const f = findHoles(doc, index.ctx);
  const leftOut: string[] = [];
  const to = (refs as string[]).filter((ref) => {
    const r = panelsFor(doc, f, [ref], index.ctx);
    if (r.missing.length) leftOut.push(`${ref} is not in the drawing.`);
    for (const d of r.double) leftOut.push(`${ref} is on ${d.panels.length} panels of different sizes: ${d.panels.map((p) => `${panelSize(p, doc)} (${p.e.id})`).join(" and ")}. Nobody but the user can say which one is meant.`);
    return !r.missing.length && !r.double.length;
  });
  // With nothing left the command says what is wrong.
  return to.length ? { to, leftOut } : { to: refs, leftOut: [] };
}
