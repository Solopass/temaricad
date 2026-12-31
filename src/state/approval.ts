// What was sent for approval, what came back, and which panels still wait for it.
//
// An approval is for exactly what was sent: color, wall, number, size, shape and folded edges, up to the count. A panel that
// differs in any of those needs approval again. Only a person records an answer: no tool of an AI does, as with release.
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import type { ApprovalInfo } from "./approvalSet";
import { type CutList, foldText } from "./cutList";
import type { Wall } from "./wallLists";

/** One number on one wall, as a set showed it. */
export interface SentPanel {
  color: string;
  wall: string;
  /** As printed on the set. */
  panel: string;
  /** Its number in the cut list, where cutting files printed another. */
  id?: string;
  count: number;
  width: number;
  height: number;
  cutWidth: number;
  cutHeight: number;
  face: number;
  fold: string;
  /** Notches and slants in words. */
  shape?: string;
}
export interface ApprovalRecord {
  no: number;
  date: string;
  file: string;
  sheets: string[];
  panels: SentPanel[];
  questions: string[];
  /** What the D sheets said about attaching, when anything. */
  details?: string;
}
export interface ApprovalChange {
  no: number;
  text: string;
  /** What it touches. Neither: everything the answer is about. */
  walls?: string[];
  panels?: string[];
  done?: true;
  /** The panels as they were when the change was said to be made: the approval covers those. */
  became?: SentPanel[];
}
export type ApprovalResult = "approved" | "changes" | "no";
export const RESULT_WORDS: Record<ApprovalResult, string> = { approved: "Approved", changes: "Approved with the changes marked", no: "Not approved" };
export interface ApprovalAnswer {
  set: number;
  date: string;
  by: string;
  result: ApprovalResult;
  /** Only these. Neither: the whole set. */
  walls?: string[];
  panels?: string[];
  changes?: ApprovalChange[];
  /** The signed copy, as it lies with the job. */
  file?: string;
}
export interface Approval {
  /** True: panels wait until they are approved. */
  needed?: boolean;
  info?: ApprovalInfo;
  sets?: ApprovalRecord[];
  answers?: ApprovalAnswer[];
}
export const SIGNED_FILE = /^Signed approval \d+\.(pdf|png|jpe?g)$/i;

/** Keys in one order, and nothing empty, so that two of them can be compared as text. */
export function tidy(a: Approval | null | undefined): Approval | undefined {
  if (!a) return undefined;
  return { ...(a.needed === undefined ? {} : { needed: a.needed }), ...(a.info ? { info: a.info } : {}), ...(a.sets?.length ? { sets: a.sets } : {}), ...(a.answers?.length ? { answers: a.answers } : {}) };
}
/** Whether a run makes the set: once it was asked for, not for a job that only waits for one. */
export const wantsSet = (a: Approval | undefined) => !!a && (a.needed === undefined || !!a.info || !!a.sets?.length);

export interface NowRow {
  sent: SentPanel;
  /** Of its pieces. */
  keys: string[];
}
/** The panels of a job as a set shows them, one row for every number on every wall. */
export function sentRows(walls: Wall[], colors: { name: string; list: CutList }[]): NowRow[] {
  return walls.flatMap((w) => w.rows.map((r): NowRow => {
    const list = colors.find((c) => c.name === r.color)!.list;
    const id = r.pieces[0].id;
    return {
      sent: { color: r.color, wall: w.name, panel: r.id, ...(id !== r.id ? { id } : {}), count: r.pieces.length, width: +r.size.width.toFixed(2), height: +r.size.height.toFixed(2), cutWidth: +r.size.cutWidth.toFixed(2), cutHeight: +r.size.cutHeight.toFixed(2), face: Math.round(r.size.face), fold: list.fold ? foldText(list.fold, list.units) : "not given", ...(r.size.words ? { shape: r.size.words } : {}) },
      keys: r.pieces.map((p) => p.key),
    };
  }));
}
const idOf = (p: SentPanel) => p.id ?? p.panel;
const spot = (p: SentPanel) => `${p.color}\n${p.wall}\n${idOf(p)}`;
/** Whether two are cut and hung alike, in the same place. */
export const sameSent = (a: SentPanel, b: SentPanel) => spot(a) === spot(b) && a.fold === b.fold && (a.shape ?? "") === (b.shape ?? "") && (["width", "height", "cutWidth", "cutHeight"] as const).every((k) => Math.abs(a[k] - b[k]) < 0.1) && Math.abs(a.face - b.face) < 600;

/** Which rows of `now` have panels that `base` doesn't, and how many. */
export function newIn(now: NowRow[], base: SentPanel[]): Map<NowRow, number> {
  const left = base.map((p) => ({ p, k: p.count }));
  const out = new Map<NowRow, number>();
  for (const row of now) {
    let need = row.keys.length;
    for (const q of left) {
      if (!need || !q.k || !sameSent(q.p, row.sent)) continue;
      const k = Math.min(need, q.k);
      need -= k;
      q.k -= k;
    }
    if (need) out.set(row, need);
  }
  return out;
}

/** How the shape of a panel starts where its holes are what was approved (state/approvalHoles). */
export const HOLES_SHAPE = "holes ";
const word = (s: string) => s.trim().toLowerCase();
const named = (list: string[] | undefined, ...names: string[]) => !!list?.some((s) => names.some((n) => word(n) === word(s)));
/** Whether a choice of walls and panels has this one. No choice has all. */
const chosen = (by: { walls?: string[]; panels?: string[] }, p: SentPanel) => (!by.walls?.length && !by.panels?.length) || named(by.walls, p.wall) || named(by.panels, p.panel, idOf(p));

export interface WallState {
  wall: string;
  panels: number;
  approved: number;
}
export interface ApprovalState {
  /** Keys of the pieces that are approved. */
  approved: Set<string>;
  /** What was approved and is different now. */
  stops: string[];
  /** The same record, with what each change that is made now became. */
  record: Approval;
  walls: WallState[];
}

/** Which panels the recorded answers cover, in the order they came. */
export function judge(a: Approval, now: NowRow[], units: SheetUnits): ApprovalState {
  const answers = structuredClone(a.answers ?? []);
  let grants: SentPanel[] = [];
  for (const answer of answers) {
    const set = a.sets?.find((s) => s.no === answer.set);
    if (!set) continue;
    const covered = set.panels.filter((p) => chosen(answer, p));
    // A newer answer goes before what was said earlier about the same.
    const about = (g: SentPanel) => (!answer.walls?.length && !answer.panels?.length) || named(answer.walls, g.wall) || covered.some((p) => spot(p) === spot(g));
    grants = grants.filter((g) => !about(g));
    if (answer.result === "no") continue;
    const changes = answer.result === "changes" ? (answer.changes ?? []) : [];
    grants.push(...covered.filter((p) => !changes.some((c) => chosen(c, p))));
    for (const c of changes) {
      if (!c.done) continue;
      if (!c.became) {
        const touched = covered.filter((p) => chosen(c, p));
        const walls = new Set(touched.map((p) => p.wall));
        const whole = !c.panels?.length;
        c.became = now.map((r) => r.sent).filter((p) => {
          if (!walls.has(p.wall) || !touched.some((t) => t.color === p.color)) return false;
          if (named(c.walls, p.wall) || (whole && !c.walls?.length) || named(c.panels, p.panel, idOf(p))) return true;
          // A changed size has a new number. It goes with this change unless another one on the wall is still open.
          return !set.panels.some((q) => sameSent(q, p)) && !changes.some((o) => !o.done && chosen(o, p));
        });
      }
      // What another change that is still open touches keeps waiting.
      grants.push(...c.became.filter((p) => !changes.some((o) => !o.done && chosen(o, p))));
    }
  }
  // The same panel approved twice counts once: the later answer took the earlier away above.
  const unused = grants.map((p) => ({ p, k: p.count }));
  const approved = new Set<string>();
  const got = new Map<NowRow, number>();
  for (const row of now) {
    let k = 0;
    for (const g of unused) {
      if (!g.k || k >= row.keys.length || !sameSent(g.p, row.sent)) continue;
      const take = Math.min(g.k, row.keys.length - k);
      g.k -= take;
      k += take;
    }
    for (const key of row.keys.slice(0, k)) approved.add(key);
    got.set(row, k);
  }
  const several = new Set(now.map((r) => r.sent.color)).size > 1;
  const called = (p: SentPanel) => `${p.panel} on ${p.wall}${several ? ` (${p.color})` : ""}`;
  const say = (p: SentPanel) => `${lengthText(p.width, units)} x ${lengthText(p.height, units)}`;
  const stops = new Set<string>();
  for (const g of unused) {
    if (!g.k) continue;
    const there = now.find((r) => spot(r.sent) === spot(g.p));
    if (!there) stops.add(`${called(g.p)} was approved as ${say(g.p)}, and it is not there any more.`);
    else if (!sameSent(g.p, there.sent)) stops.add(`${called(g.p)} was approved as ${say(g.p)}. Now it is ${say(there.sent)}${say(g.p) === say(there.sent) ? (there.sent.shape?.startsWith(HOLES_SHAPE) ? ", with other holes" : ", with other folded edges or another shape") : ""}, so it needs approval again.`);
    else stops.add(`${g.k} fewer of ${called(g.p)} than were approved are there now.`);
  }
  for (const [row, k] of got) if (k && k < row.keys.length) stops.add(`There are more of ${called(row.sent)} than were approved: ${row.keys.length - k} need approval.`);
  const walls = new Map<string, WallState>();
  for (const [row, k] of got) {
    const w = walls.get(row.sent.wall) ?? walls.set(row.sent.wall, { wall: row.sent.wall, panels: 0, approved: 0 }).get(row.sent.wall)!;
    w.panels += row.keys.length;
    w.approved += k;
  }
  return { approved, stops: [...stops], record: { ...a, ...(answers.length ? { answers } : {}) }, walls: [...walls.values()] };
}

/** The record with a set that was made: a new one is added, the same one stays. */
export function withSet(a: Approval | undefined, set: ApprovalRecord): Approval {
  const sets = a?.sets ?? [];
  return { ...a, sets: sets.some((s) => s.no === set.no) ? sets : [...sets, set] };
}

/** What a person types about an answer. */
export interface AnswerTyped {
  result: ApprovalResult;
  by: string;
  date: string;
  /** Default: the last set. */
  set?: number;
  walls?: string[];
  panels?: string[];
  changes?: { text: string; walls?: string[]; panels?: string[]; /** Walls and panel numbers not told apart yet. */ touches?: string[] }[];
  file?: string;
}
/** Adds an answer. Throws with what is wrong, and then nothing is recorded. */
export function recordAnswer(a: Approval | undefined, t: AnswerTyped): Approval {
  const sets = a?.sets ?? [];
  if (!sets.length) throw new Error("No approval set was made for this job yet, so there is nothing to answer. Make the set first.");
  const no = t.set ?? sets[sets.length - 1].no;
  const set = sets.find((s) => s.no === no);
  if (!set) throw new Error(`This job has no set ${no}. It has ${sets.map((s) => s.no).join(", ")}.`);
  if (!Object.keys(RESULT_WORDS).includes(t.result)) throw new Error('Say what the answer is: "approved", "changes" (approved with the changes marked) or "no".');
  if (!t.by.trim()) throw new Error("Say who answered.");
  if (!t.date.trim()) throw new Error("Say the date of the answer.");
  const walls = [...new Set(set.panels.map((p) => p.wall))];
  const wallNamed = (s: string) => walls.find((w) => word(w) === word(s));
  const panelNamed = (s: string) => set.panels.find((p) => word(p.panel) === word(s) || word(idOf(p)) === word(s))?.panel;
  const known = (all: string[] | undefined, find: (s: string) => string | undefined, what: string) => [...new Set((all ?? []).filter((s) => s.trim()).map((s) => {
    const found = find(s);
    if (!found) throw new Error(`Set ${no} has no ${what} "${s.trim()}".${what === "wall" ? ` Its walls: ${walls.join("; ")}.` : ""}`);
    return found;
  }))];
  const [onWalls, onPanels] = [known(t.walls, wallNamed, "wall"), known(t.panels, panelNamed, "panel")];
  let next = Math.max(0, ...(a?.answers ?? []).flatMap((q) => (q.changes ?? []).map((c) => c.no)));
  const changes = t.result !== "changes" ? [] : (t.changes ?? []).filter((c) => c.text.trim()).map((c): ApprovalChange => {
    const w = known(c.walls, wallNamed, "wall");
    const p = known(c.panels, panelNamed, "panel");
    for (const s of (c.touches ?? []).filter((q) => q.trim())) {
      if (wallNamed(s)) w.push(wallNamed(s)!);
      else p.push(...known([s], panelNamed, "wall or panel"));
    }
    const [uw, up] = [[...new Set(w)], [...new Set(p)]];
    return { no: ++next, text: c.text.trim(), ...(uw.length ? { walls: uw } : {}), ...(up.length ? { panels: up } : {}) };
  });
  if (t.result === "changes" && !changes.length) throw new Error("Approved with changes needs the changes: what is to change, and which walls or panels it touches.");
  const answer: ApprovalAnswer = { set: no, date: t.date.trim(), by: t.by.trim(), result: t.result, ...(onWalls.length ? { walls: onWalls } : {}), ...(onPanels.length ? { panels: onPanels } : {}), ...(changes.length ? { changes } : {}), ...(t.file ? { file: t.file } : {}) };
  return { ...a, needed: true, answers: [...(a?.answers ?? []), answer] };
}

/** A person says that changes are made. Throws where there is no such change. */
export function changesMade(a: Approval | undefined, nos: number[]): Approval {
  const answers = structuredClone(a?.answers ?? []);
  for (const no of nos) {
    const change = answers.flatMap((q) => q.changes ?? []).find((c) => c.no === no);
    if (!change) throw new Error(`No recorded answer has a change ${no}.`);
    change.done = true;
  }
  return { ...a, answers };
}
/** The changes that are not made yet, in words. */
export const changeWords = (c: ApprovalChange) => `${c.no}. ${c.text}${c.walls?.length || c.panels?.length ? ` (${[...(c.walls ?? []), ...(c.panels ?? [])].join(", ")})` : ""}`;

/** What the page to read first says about approval. */
export function approvalLines(s: ApprovalState, holes = false): string[] {
  const a = s.record;
  const out: string[] = [];
  const [all, got] = [s.walls.reduce((k, w) => k + w.panels, 0), s.walls.reduce((k, w) => k + w.approved, 0)];
  out.push(a.needed ? (got === all ? `All ${all} panels are approved.` : `${got} of ${all} panels are approved. The others wait: nothing of them is ${holes ? "drilled" : "cut"} before an approver's answer for them is recorded.`) : "This job waits for no approval.");
  for (const q of a.answers ?? []) {
    out.push(`Set ${q.set}, ${q.date}: ${RESULT_WORDS[q.result].toLowerCase()} by ${q.by}${q.walls?.length || q.panels?.length ? `, for ${[...(q.walls ?? []), ...(q.panels ?? [])].join(", ")}` : ""}.${q.file ? ` Signed copy: "${q.file}".` : ""}`);
    for (const c of q.changes ?? []) out.push(`  Change ${changeWords(c)}${c.done ? " Made." : " NOT MADE YET: what it touches waits."}`);
  }
  if (a.needed && got !== all && got) out.push(...s.walls.map((w) => `  ${w.wall}: ${w.approved} of ${w.panels} approved.`));
  out.push(...s.stops.map((t) => `STOP. ${t}`));
  if (got) out.push(holes ? "An engineer has to agree to the holes too, before anyone drills." : "Approval does not release a panel: compare each with the sheets and release it yourself.");
  return out;
}
