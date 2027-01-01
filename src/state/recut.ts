// A panel of a saved job was damaged or cut wrong: its cutting file and label once more, and which piece left over it fits on.
//
// The job is counted again as it was saved, and nothing in it changes: a recut takes the place of a panel that is counted
// already. The file has to be the one that the first panel was cut by, so it is compared with the cutting files that were
// saved. What waits for an answer still waits here, and a file that is not what it was says so in its name.
import { roomOn } from "../kernel/cutFixes";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { type JobCuts, colorDrawing } from "../api/jobCuts";
import { LAYERS, NOTE_LAYER, cutDxf, fileSafe, layerLists, materialIn, workOf } from "../io/cutFiles";
import { parseDocument } from "../io/nativeJson";
import { type PlacedPart, type Rect, sheetDxf } from "../io/panelSheets";
import { pdfPrint } from "../io/pdfStamp";
import { lengthText } from "../kernel/readPanels";
import { stockSteps } from "../kernel/stockSheets";
import type { CutPiece, CutSize } from "./cutList";
import { usualGap } from "./cutStock";
import { SHEETS_FOLDER, type SheetPiece, spotOn } from "./fullSheets";
import { type AllCuts, DRAWING_FILE, type JobFile, type JobInput, CUTS_FILE, countJob, firstArg, isHoleJob } from "./jobFile";
import { type StateName, stateName } from "./openQuestions";
import { type JobDone, SUMMARY_FILE } from "./panelJob";
import { drawnParts, partFiles } from "./panelParts";
import { type Label, labelSheet, printLabels, wallsOf } from "./wallLists";

export interface RecutInput extends Pick<JobInput, "open" | "bytes" | "name" | "path" | "fixes" | "page" | "stop"> {
  /** The job as it was saved. */
  job: JobFile;
  /** "P-7 x 2, P-9", with several colors "Oak: P-7; Slate: P-1 x 2". */
  panels: string;
  /** Words of the name of the wall that the damaged ones are for. */
  wall?: string;
  /** Pieces that lie in the shop, "30x60; 24x48", in inches unless they say another unit. */
  pieces?: string;
  /** Cutting files.zip and Drawing.tcad of the job. */
  cutting?: Uint8Array;
  drawing?: Uint8Array;
  /** The drawings of a job with several colors, by name. */
  drawings?: Record<string, Uint8Array>;
  /** Today, 2026-12-29. */
  date: string;
}
export interface RecutPanel {
  color: string;
  panel: string;
  count: number;
  state: StateName;
  /** Numbers of the questions of the job that it waits for. */
  waits: number[];
  /** Why it must not be cut yet, in words that follow its number. */
  hold: string[];
  walls: string[];
  /** With folded edges, mm. */
  width: number;
  height: number;
  file: string;
}
/** A piece left over and what is cut from it. */
export interface RecutFrom {
  /** In words. */
  piece: string;
  size: string;
  panels: { panel: string; count: number }[];
  /** DXF showing the panel(s) laid out on this leftover piece. */
  file?: string;
}
export interface Recut {
  no: number;
  units: "in" | "mm";
  /** For the folder or the ZIP. */
  name: string;
  files: { name: string; data: Uint8Array | string }[];
  panels: RecutPanel[];
  from: RecutFrom[];
  /** Panels that fit on no piece that is known, and how many full sheets they take. */
  rest: { panel: string; count: number }[];
  sheets: number | null;
  notes: string[];
  text: string;
  /** With this recut noted in it. Nothing else is different. */
  job: JobFile;
}

const LABELS_FILE = "Recut labels.pdf";
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const uniq = <T,>(all: T[]) => [...new Set(all)];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Cut alike. The words in a file can differ: an older version wrote none, and a color can get its name later. */
const sameWork = (a: Uint8Array, b: Uint8Array) => workOf(strFromU8(a)) === workOf(strFromU8(b));
const base = (name: string) => name.split("/").pop()!;
const HOW = 'Say which panels to cut again, and how many of each: "P-7 x 2, P-9".';

/** Throws where it can't be read. */
export function recutArg(typed: string): { color?: string; panel: string; count: number }[] {
  const out = typed.split(";").map((s) => s.trim()).filter(Boolean).flatMap((part) => {
    // A color's name can have a colon in it, a panel number can't.
    const cut = part.lastIndexOf(":");
    const color = part.slice(0, Math.max(0, cut)).trim();
    return part.slice(cut + 1).split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
      const m = /^(.+?)\s*[x×]\s*(\d+)$/i.exec(s);
      const [panel, count] = m ? [m[1].trim(), Number(m[2])] : [s, 1];
      if (!panel || !(count >= 1) || /\s[x×]\s|\s[x×]$/i.test(panel)) throw new Error(`${HOW} "${s}" is not like that.`);
      return { ...(color ? { color } : {}), panel, count };
    });
  });
  if (!out.length) throw new Error(HOW);
  const twice = out.find((a, i) => out.some((b, k) => k < i && same(a.panel, b.panel) && same(a.color ?? "", b.color ?? "")));
  if (twice) throw new Error(`${twice.panel} is there twice. Give it once, with how many.`);
  return out;
}

type Listed = JobDone["lists"][number];
interface Picked {
  l: Listed;
  cuts: JobCuts;
  /** Of the cutting files. */
  mark: string;
  count: number;
  /** Any of these can be the damaged one. */
  among: CutPiece[];
  size: CutSize;
  piece: SheetPiece;
  walls: string[];
  state: StateName;
  waits: number[];
  hold: string[];
}

/** One recut. Undefined when `stop` said so; throws with what is wrong, and then nothing was made. */
export async function recutJob(i: RecutInput): Promise<Recut | undefined> {
  const { job } = i;
  if (isHoleJob(job)) return recutHoleJob(i);
  if (!job.last) throw new Error("This job has not run yet, so nothing was cut from it.");
  const asked = recutArg(i.panels);
  const own = i.pieces?.trim() ? firstArg(i.pieces, "pieces") : [];
  if (own.some((s) => s.some((v) => !(v > 0)))) throw new Error('"pieces" must be sizes above zero, like 30x60.');
  const counted = await countJob({ open: i.open, bytes: i.bytes, name: i.name, ...(i.path === undefined ? {} : { path: i.path }), old: job, ...(i.fixes ? { fixes: i.fixes } : {}), ...(i.page ? { page: i.page } : {}), ...(i.stop ? { stop: i.stop } : {}) });
  if (!counted) return undefined;
  const { done } = counted;
  const { lists } = done;
  const notes: string[] = [];
  let saved: Record<string, Uint8Array> | undefined;
  if (i.cutting) {
    try {
      saved = unzipSync(i.cutting);
    } catch (e) {
      throw new Error(`"${CUTS_FILE}" of this job can't be read: ${(e as Error).message}.`);
    }
  }
  /** By their names, as one file can be in the folders of two states. */
  const single = new Map(Object.entries(saved ?? {}).filter(([k]) => k.endsWith(".dxf") && !k.split("/").includes(SHEETS_FOLDER)).map(([k, v]) => [base(k), v]));
  /** The panels of the drawing of a color, when somebody changed it by hand. */
  const handOf = (name: string | null) => {
    const file = name === null ? DRAWING_FILE : colorDrawing(name);
    const bytes = name === null ? i.drawing : i.drawings?.[file];
    if (!bytes || pdfPrint(bytes) === (name === null ? job.last!.drawing : job.last!.drawings?.[file])) return null;
    let doc: ReturnType<typeof parseDocument>["doc"];
    try {
      doc = parseDocument(strFromU8(bytes)).doc;
    } catch (e) {
      throw new Error(`"${file}" of this job can't be read: ${(e as Error).message}.`);
    }
    return { file, set: partFiles(doc, drawnParts(doc)) };
  };
  // With several colors, the files of one are numbered after those of the others, so all are made again.
  let every: Promise<AllCuts> | undefined;
  const cutFor = async (l: Listed) => (job.cuts && lists.length > 1 ? (await (every ??= counted.cutAll())).each[lists.indexOf(l)]! : counted.cut(l));

  // ---- Which panels ----
  const cutsOf = new Map<Listed, JobCuts>();
  const picked: Picked[] = [];
  for (const { color, panel, count } of asked) {
    const those = color ? lists.filter((l) => [l.name, l.color].some((s) => same(s, color))) : lists;
    if (!those.length) throw new Error(`No color of this job is called "${color}". There are: ${lists.map((l) => l.name).join("; ")}.`);
    // P-7A in the cutting files is a P-7 of the list.
    const stem = panel.replace(/(\d)[A-Z]$/i, "$1");
    const near = those.filter((l) => l.list.sizes.some((s) => same(s.id, panel) || same(s.id, stem)));
    if (!near.length) throw new Error(`There is no panel ${panel} in this job${color ? ` in ${color}` : ""}.`);
    if (near.length > 1) throw new Error(`${panel} is a number of ${near.map((l) => l.name).join(" and ")}. Put the color before it, such as "${near[0].name}: ${panel}".`);
    const [l] = near;
    if (!cutsOf.has(l)) cutsOf.set(l, await cutFor(l));
    if (i.stop?.()) return undefined;
    const cuts = cutsOf.get(l)!;
    const markOf = (p: CutPiece) => cuts.numbers.get(p.key) ?? p.id;
    const walls = wallsOf(lists, (p) => (l.list.pieces.includes(p) ? markOf(p) : p.id)).map((w) => ({ name: w.name, pieces: w.rows.filter((r) => r.color === l.name).flatMap((r) => r.pieces) }));
    // Without cutting files, lists and labels of the job have the numbers of the list only.
    const called = (p: CutPiece) => same(markOf(p), panel) || (!job.cuts && same(p.id, panel));
    const on = walls.map((w) => ({ ...w, pieces: w.pieces.filter(called) })).filter((w) => w.pieces.length);
    if (!on.length) throw new Error(`There is no panel ${panel} in this job.`);
    const here = i.wall?.trim() ? on.filter((w) => w.name.toLowerCase().includes(i.wall!.trim().toLowerCase())) : on;
    if (!here.length) throw new Error(`${panel} is not on a wall called "${i.wall!.trim()}". It is on ${on.map((w) => w.name).join("; ")}.`);
    const among = here.flatMap((w) => w.pieces);
    const marks = uniq(among.map(markOf));
    if (marks.length > 1) throw new Error(`Not all panels with the number ${panel} are cut alike: ${marks.map((m) => `${among.filter((p) => markOf(p) === m).length} as ${m} (${uniq(here.filter((w) => w.pieces.some((p) => markOf(p) === m)).map((w) => w.name)).join("; ")})`).join(", ")}. Say on which wall the damaged one is. If they are on one wall, save the job with its cutting files first, which gives each kind a number of its own, and use that one.`);
    const [mark] = marks;
    if (count > among.length) throw new Error(`Only ${n(among.length, "panel")} ${among.length === 1 ? "has" : "have"} the number ${mark}${i.wall?.trim() ? ` on that wall` : " in this job"}, so ${count} can't be damaged.`);
    const none = cuts.left.find((q) => q.panels.some((s) => s === mark || s.startsWith(`${mark} (`)));
    const piece = cuts.pieces.find((q) => same(q.mark, mark));
    if (none || !piece) throw new Error(`There is no cutting file for ${mark}.${none ? ` ${none.why}` : ""}`);
    if (picked.some((q) => q.l === l && q.mark === mark)) throw new Error(`${mark} is there twice. Give it once, with how many.`);
    const states = among.map((p) => done.states.get(p.key));
    const hold = [...piece.hold];

    // ---- Is it still what was cut the first time? ----
    const dxf = strToU8(cutDxf(piece.part, l.list.units));
    const size = l.list.sizes.find((s) => s.id === among[0].id)!;
    const before = job.last.result.colors.find((c) => c.color === l.color)?.sizes.find((s) => s.id === size.id);
    if (!before || Math.abs(before.width - size.width) > 0.1 || Math.abs(before.height - size.height) > 0.1) hold.push(`its size is not the one of the last run${before ? `, ${lengthText(before.width, l.list.units)} x ${lengthText(before.height, l.list.units)}` : ""}, so run the job again and look at what changed`);
    else if (saved && job.cuts) {
      const was = [...single].find(([k]) => [materialIn(l.name), ""].some((m) => { const stem = `${m}${fileSafe(mark)}_${cuts.side}`; return k.startsWith(stem) && /^(?:_NO HOLES|_ONLY 1 HOLE)?(?:_\d+)?\.dxf$/.test(k.slice(stem.length)); }))?.[1];
      if (!was) hold.push(`it has no file in "${CUTS_FILE}" of this job to compare with, so compare it with a panel that is right`);
      else if (!sameWork(was, dxf)) hold.push(`its file is not the same as the one in "${CUTS_FILE}" of this job, so run the job again and look at what changed`);
    }
    const drawn = handOf(job.last.drawings ? l.name : null);
    const hand = drawn?.set.pieces.find((q) => same(q.mark, mark));
    if (drawn && (!hand || !sameWork(strToU8(cutDxf(hand.part, l.list.units)), dxf))) hold.push(`somebody changed ${drawn.file} by hand, and there it has another outline or other holes. If panels were cut by that drawing, use its file`);
    if (!saved || !job.cuts) notes.push(`This job has no cutting files to compare ${mark} with. Compare the new file with a panel that is right before you cut.`);
    const waits = uniq(states.flatMap((s) => s?.waits ?? [])).sort((a, b) => a - b);
    const names = states.map(stateName);
    // Nobody can tell which of them was damaged, so the most careful state counts.
    const state: StateName = hold.length || names.includes("waiting") ? "waiting" : names.includes("open") ? "open" : "released";
    if (waits.length && names.some((s) => s !== "waiting") && here.length > 1) notes.push(`Only ${names.filter((s) => s === "waiting").length} of the ${names.length} panels ${mark} wait for an answer. Nobody can tell from the number whether the damaged one is among them, so all are held here. Say on which wall it is, and it is only held if one there waits.`);
    for (const r of l.open.recalled) if (r.startsWith(`${size.id} `) || new RegExp(`\\b${size.id.replace(/[^\w]/g, "\\$&")} (?:was|were)\\b`).test(r)) notes.push(`STOP, a released panel has changed. ${r}`);
    picked.push({ l, cuts, mark, count, among, size, piece, walls: here.map((w) => w.name), state, waits, hold });
  }

  // ---- Which pieces left over they fit on ----
  const { units } = lists[0].list;
  const say = (mm: number) => lengthText(mm, units);
  const by = (a: number, b: number) => `${say(a)} x ${say(b)}`;
  const from: RecutFrom[] = [];
  const used: string[] = [];
  const rest: Recut["rest"] = [];
  let sheets: number | null = 0;
  const needs: string[] = [];
  const mine = own.map(([w, h], k) => ({ w, h, k }));
  const taken = new Set<number>();
  const fromFiles: { name: string; data: string }[] = [];
  let fromNo = 0;
  for (const [l, cuts] of cutsOf) {
    const those = picked.filter((p) => p.l === l);
    const { stock } = l.list;
    const gap = stock?.gap ?? usualGap(units);
    const about = lists.length > 1 ? `${l.name}: ` : "";
    if (stock?.gap === undefined) notes.push(`${about}Nobody has said how much room the cutter needs, so ${say(gap)} is assumed around each panel.`);
    /** A piece with nothing on it yet. `turned`: how a panel lies on it; null when both ways are fine. */
    type Bin = { key: string | null; words: string; w: number; h: number; turned: boolean | null; on: Rect[]; marks: string[]; placed: PlacedPart[]; mine?: number };
    const free: (Bin & { times: number })[] = [];
    let changed = 0;
    let held = 0;
    const was = (f: { name: string; key: string }) => saved?.[f.name] ?? saved?.[f.key];
    for (const f of cuts.sheets?.files ?? []) {
      if (f.held) held++;
      else if ((!was(f) || !sameWork(was(f)!, unpacked(cuts)[f.name]))) changed++;
      else if (stock!.turn || f.turned !== null) for (const r of f.over) {
        const key = `${f.key}@${r.x.toFixed(1)},${r.y.toFixed(1)}`;
        const gone = (job.recuts ?? []).flatMap((q) => q.from ?? []).filter((q) => q === key).length;
        if (f.times > gone) free.push({ key, words: `from "${base(f.name)}"`, w: r.w, h: r.h, turned: stock!.turn ? null : f.turned, on: [], marks: [], placed: [], times: f.times - gone });
      }
    }
    free.sort((a, b) => a.w * a.h - b.w * b.h);
    const bins: Bin[] = [];
    const place = (b: Bin, w: number, h: number) => spotOn(b, w, h, gap, b.turned === null ? [false, true] : [b.turned]);
    const all = those.flatMap((p) => Array.from({ length: p.count }, () => p)).sort((a, b) => b.piece.part.width * b.piece.part.height - a.piece.part.width * a.piece.part.height);
    const over: Picked[] = [];
    for (const p of all) {
      const { width: w, height: h } = p.piece.part;
      const put = (b: Bin) => { const spot = place(b, w, h); if (spot) { b.on.push(spot.rect); b.marks.push(p.mark); b.placed.push({ mark: p.mark, part: p.piece.part, x: spot.rect.x, y: spot.rect.y, turned: spot.turned, material: p.l.name }); } return !!spot; };
      if (bins.some(put)) continue;
      const lying = mine.filter((q) => !taken.has(q.k)).sort((a, b) => a.w * a.h - b.w * b.h).map((q): Bin => ({ key: null, words: "that you have", w: q.w, h: q.h, turned: stock?.turn ? null : false, on: [], marks: [], placed: [], mine: q.k })).find(put);
      if (lying) {
        taken.add(lying.mine!);
        bins.push(lying);
        continue;
      }
      const next = free.find((f) => f.times > 0 && place({ ...f, on: [] }, w, h));
      if (next) {
        next.times--;
        const { times: _t, ...bin } = next;
        const b: Bin = { ...bin, on: [], marks: [], placed: [] };
        put(b);
        bins.push(b);
      } else over.push(p);
    }
    const many = (marks: string[]) => uniq(marks).map((panel) => ({ panel, count: marks.filter((m) => m === panel).length }));
    for (const b of bins) {
      fromNo++;
      const inBin = b.marks.map((m) => those.find((p) => p.mark === m)!);
      const prefix = inBin.some((p) => p.state === "waiting") ? "DO NOT CUT YET - " : inBin.some((p) => p.state === "open") ? "NOT RELEASED - " : "";
      const file = `${prefix}${materialIn(l.name)}Leftover ${fromNo}_${those[0].cuts.side}.dxf`;
      fromFiles.push({ name: file, data: sheetDxf(b.placed, units) });
      // The way a panel lies has to stay readable, so sizes of the user's own pieces stay as they were typed.
      from.push({ piece: `${about}the piece ${b.words}`, size: b.key ? by(Math.max(b.w, b.h), Math.min(b.w, b.h)) : by(b.w, b.h), panels: many(b.marks), file });
      if (b.key) used.push(b.key);
    }
    rest.push(...many(over.map((p) => p.mark)));
    for (const p of those) needs.push(`${about}${p.mark} is ${by(p.piece.part.width, p.piece.part.height)} as it is cut and fits on any clean piece of at least ${by(p.piece.part.width + 2 * gap, p.piece.part.height + 2 * gap)}${stock?.turn ? ", turned or not" : ", width first, as the panel hangs"}.`);
    if (over.length) {
      if (!stock) sheets = null;
      else {
        const room = roomOn(stock);
        const steps = stockSteps(uniq(over).map((p) => ({ width: p.piece.part.width, height: p.piece.part.height, count: over.filter((q) => q === p).length })), { width: room.width, height: room.height, gap, margin: 0, lay: stock.turn ? "any" : "same", asGiven: true });
        let s = steps.next();
        while (!s.done) s = steps.next();
        sheets = s.value.tooLarge.length || sheets === null ? null : sheets + s.value.sheets;
      }
    }
    if (!stock) notes.push(`${about}Nobody has said how large the full sheets are, so the app doesn't know what is left over from them.`);
    else if (!cuts.sheets?.files.length || !saved) notes.push(`${about}The job has no cutting files for full sheets, so the app doesn't know what is left over from them.`);
    else {
      if (held) notes.push(`${about}${n(held, "file")} of full sheets must not be cut yet, so nothing left over from them is offered.`);
      if (changed) notes.push(`${about}${n(changed, "file")} of full sheets would not come out as in "${CUTS_FILE}" any more, so nothing left over from them is offered.`);
    }
  }

  // ---- Files ----
  const no = Math.max(0, ...(job.recuts ?? []).map((r) => r.no)) + 1;
  const files: Recut["files"] = [];
  const panels = picked.map((p): RecutPanel => {
    const file = `${p.state === "waiting" ? "DO NOT CUT YET - " : p.state === "open" ? "NOT RELEASED - " : ""}${materialIn(p.l.name)}${fileSafe(p.mark)} x ${p.count}_${p.cuts.side}.dxf`;
    files.push({ name: file, data: cutDxf(p.piece.part, units, [p.mark, p.l.name]) });
    return { color: p.l.name, panel: p.mark, count: p.count, state: p.state, waits: p.waits, hold: p.hold, walls: p.walls, width: p.piece.part.width, height: p.piece.part.height, file };
  });
  files.push(...fromFiles);
  for (const l of cutsOf.keys()) {
    const labels = picked.filter((p) => p.l === l).flatMap((p) => Array.from({ length: p.count }, (_, k): Label => ({ id: p.mark, piece: p.among[0], size: p.size, wall: p.walls.length > 2 ? "Wall: ________________" : p.walls.join(" or "), no: k + 1, of: p.count, state: p.state, waits: p.waits, says: `RECUT ${no}, ${k + 1} of ${p.count}: takes the place of a damaged one` })));
    files.push({ name: cutsOf.size > 1 ? `${fileSafe(l.name).slice(0, 60)} ${LABELS_FILE.toLowerCase()}` : LABELS_FILE, data: printLabels(labels, l, i.name, i.job.labelPreset).pdf });
  }
  const text = textOf();
  files.unshift({ name: SUMMARY_FILE, data: text });
  return {
    no, units,
    name: `Recut ${no} - ${fileSafe(picked.slice(0, 3).map((p) => `${p.mark} x ${p.count}`).join(", "))}${picked.length > 3 ? " and more" : ""}`,
    files, panels, from, rest, sheets, notes: uniq(notes), text,
    job: { ...job, recuts: [...(job.recuts ?? []), { no, date: i.date, panels: picked.map((p) => ({ color: p.l.color, panel: p.mark, count: p.count })), ...(used.length ? { from: used } : {}) }] },
  };

  function textOf(): string {
    const total = picked.reduce((s, p) => s + p.count, 0);
    const held = picked.filter((p) => p.state === "waiting");
    const open = picked.filter((p) => p.state === "open");
    const sides = uniq(picked.map((p) => p.cuts.side));
    const parts = picked.map((p) => p.piece.part);
    const layers = LAYERS.filter((_, k) => parts.some((p) => layerLists(p)[k].length));
    const turn = [...cutsOf.keys()].every((l) => l.list.stock?.turn);
    const list = (all: { panel: string; count: number }[]) => all.map((q) => `${q.panel} x ${q.count}`).join(", ");
    return `${[
      `${held.length ? (held.length === picked.length ? "DO NOT CUT YET. " : `DO NOT CUT ${held.map((p) => p.mark).join(", ")} YET. `) : ""}RECUT ${no}: ${n(total, "panel")} of ${i.name}, ${i.date}`,
      ...held.map((p) => `DO NOT CUT ${p.mark} YET: ${whyNot(p)}.`),
      ...(open.length ? [`NOT RELEASED: ${open.map((p) => p.mark).join(", ")}. ${open.length === 1 ? "It has" : "They have"} no open question, but nobody has released ${open.length === 1 ? "it" : "them"} for cutting.`] : []),
      `CUT AGAIN\r\n${picked.map((p) => `  ${p.mark} x ${p.count}: ${by(p.piece.part.width, p.piece.part.height)} as it is cut, face ${by(p.size.width, p.size.height)}. ${p.l.name}. For ${p.walls.join(" or ")}.`).join("\r\n")}`,
      `FROM WHICH PIECE\r\n${[
        ...from.map((f) => `  ${list(f.panels)}: ${f.piece}, ${f.size}.${f.file ? ` Layout: "${f.file}".` : ""}`),
        ...(rest.length ? [`  ${list(rest)}: ${from.length || own.length ? "no other" : "no"} piece left over that the app knows is large enough${sheets ? `, so ${sheets === 1 ? "it takes a new full sheet" : `it takes ${sheets} new full sheets`}` : ""}. Spare sheets are never in the number of sheets to buy.`] : []),
        ...needs.map((q) => `  ${q}`),
        ...(used.length ? ['  The app goes by its own layouts. Look whether that sheet is cut already, whether the piece was kept, and measure it. "Picture of the sheets.pdf" in the cutting files shows it in gray.'] : []),
        "  Use a sheet of the same delivery where you can: the color can differ a little from one delivery to the next.",
        ...(turn ? [] : ["  Lay the panel so that the arrows on its film point the same way as on the first one."]),
      ].join("\r\n")}`,
      ...(notes.length ? [`LOOK AT\r\n${uniq(notes).map((q) => `  - ${q}`).join("\r\n")}`] : []),
      `Every DXF is one panel at full size (1:1), with its lower left corner at 0,0. "x 2" in the name means: cut 2. One drawing unit is one ${units === "in" ? "inch" : "millimeter"}. ${sides[0] === "back" ? "The files show the BACK, as the sheet lies with its finished face down. They are already mirrored: do not mirror them again." : "The files show the FINISHED FACE. Mirror them if you cut with the finished face down."}`,
      `Layers:\r\n${[...layers, NOTE_LAYER].map((l) => `  ${l.name.padEnd(16)} ${l.name === "DRILL" ? "Holes, at the size drawn. Drill them first." : l.what}`).join("\r\n")}`,
      `Labels: print at actual size on ${labelSheet(units, i.job.labelPreset)}. They say RECUT. Mark the damaged panel, so that it isn't hung by mistake.`,
      "The job stays as it is: its numbers, its counts and the sheets to buy don't change.",
      "No professional has checked these files.",
    ].join("\r\n\r\n")}\r\n`;
  }
}
const opened = new WeakMap<JobCuts, Record<string, Uint8Array>>();
function unpacked(c: JobCuts) {
  let files = opened.get(c);
  if (!files) opened.set(c, (files = c.zip ? unzipSync(c.zip) : {}));
  return files;
}

/** In words that follow its number. */
const whyNot = (p: Pick<RecutPanel, "waits" | "hold">) => [...(p.waits.length ? [`it waits for no. ${p.waits.join(", ")} of the questions of the job`] : []), ...p.hold].join("; ") || "it waits for an answer";

/** All of a recut as one file. */
export const recutZip = (r: Recut): Uint8Array => zipSync(Object.fromEntries(r.files.map((f) => [f.name, typeof f.data === "string" ? strToU8(f.data) : f.data])));
/** What came out, in a few sentences. */
export function recutLines(r: Recut): string[] {
  const list = (all: { panel: string; count: number }[]) => all.map((q) => `${q.panel} x ${q.count}`).join(", ");
  return [
    ...r.panels.filter((p) => p.state !== "released").map((p) => (p.state === "waiting" ? `DO NOT CUT ${p.panel} yet: ${whyNot(p)}.` : `${p.panel} is not released.`)),
    ...r.from.map((f) => `${list(f.panels)}: fits on ${f.piece}, ${f.size}.`),
    ...(r.rest.length ? [`${list(r.rest)}: fits on no piece left over that the app knows${r.sheets ? `, so it takes ${n(r.sheets, "new full sheet")}` : ""}.`] : []),
    ...r.notes,
  ];
}

function recutHoleJob(i: RecutInput): Recut {
  const { job } = i;
  if (!job.last) throw new Error("This job has not run yet, so nothing was cut from it.");
  if (i.bytes.length && job.last.print && pdfPrint(i.bytes) !== job.last.print) {
    throw new Error(`This job is for another PDF, or for an older version of ${i.name}. Make a new job for this one, so that its numbers and files don't mix.`);
  }
  const asked = recutArg(i.panels);
  if (!i.cutting) throw new Error(`"${CUTS_FILE}" of this hole job is required to recut its panels.`);
  let saved: Record<string, Uint8Array>;
  try {
    saved = unzipSync(i.cutting);
  } catch (e) {
    throw new Error(`"${CUTS_FILE}" of this job can't be read: ${(e as Error).message}.`);
  }
  const dxfs = Object.entries(saved).filter(([k]) => k.endsWith(".dxf") && !k.split("/").includes(SHEETS_FOLDER));
  const no = Math.max(0, ...(job.recuts ?? []).map((r) => r.no)) + 1;
  const files: Recut["files"] = [];
  const panels: RecutPanel[] = [];
  const holePanels = job.last.holes?.panels ?? [];
  for (const a of asked) {
    const match = dxfs.find(([k]) => {
      const f = base(k).replace(/^(?:DO NOT CUT YET - |NOT RELEASED - )/i, "");
      const m = f.replace(/_(?:face|back)\.dxf$/i, "").replace(/\s+x\s+\d+$/i, "");
      return same(m, a.panel);
    });
    if (!match) throw new Error(`This hole job has no cutting file for panel ${a.panel}.`);
    const [fullPath, data] = match;
    const upper = fullPath.toUpperCase();
    const state: StateName = upper.includes("DO NOT CUT") ? "waiting" : upper.includes("NOT RELEASED") ? "open" : "released";
    const sideMatch = /_(back|face)\.dxf$/i.exec(base(fullPath));
    const side = sideMatch ? sideMatch[1].toLowerCase() : "face";
    const prefix = state === "waiting" ? "DO NOT CUT YET - " : state === "open" ? "NOT RELEASED - " : "";
    const file = `${prefix}${fileSafe(a.panel)} x ${a.count}_${side}.dxf`;
    files.push({ name: file, data: strFromU8(data) });
    const meta = holePanels.find((p) => same(p.mark, a.panel));
    panels.push({
      color: "holes",
      panel: meta?.mark ?? a.panel,
      count: a.count,
      state,
      waits: [],
      hold: state === "waiting" ? ["it was marked DO NOT CUT YET in the saved cutting files"] : [],
      walls: [],
      width: 0,
      height: 0,
      file,
    });
  }
  const units: "in" | "mm" = /['"]/.test(job.last.holes?.panels?.[0]?.size ?? "") ? "in" : "mm";
  const total = panels.reduce((s, p) => s + p.count, 0);
  const text = `${[
    `${panels.some((p) => p.state === "waiting") ? "DO NOT CUT YET. " : ""}RECUT ${no}: ${n(total, "panel")} of ${i.name}, ${i.date} (hole job)`,
    `CUT AGAIN\r\n${panels.map((p) => `  ${p.panel} x ${p.count}: ${p.file}`).join("\r\n")}`,
    "Copied directly from the saved cutting files of this hole job. The job stays as it is.",
    "No professional has checked these files.",
  ].join("\r\n\r\n")}\r\n`;
  files.unshift({ name: SUMMARY_FILE, data: text });
  return {
    no,
    units,
    name: `Recut ${no} - ${fileSafe(panels.slice(0, 3).map((p) => `${p.panel} x ${p.count}`).join(", "))}${panels.length > 3 ? " and more" : ""}`,
    files,
    panels,
    from: [],
    rest: panels.map((p) => ({ panel: p.panel, count: p.count })),
    sheets: null,
    notes: [],
    text,
    job: { ...job, recuts: [...(job.recuts ?? []), { no, date: i.date, panels: panels.map((p) => ({ color: p.color, panel: p.panel, count: p.count })) }] },
  };
}
