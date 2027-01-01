// The steps of the Panel Job window: which one is done, which comes next, and what is still open in each. A step is never a
// gate: what somebody doesn't know yet becomes a question, and the panels that hang on it wait.
import type { JobDone, JobItem } from "./panelJob";
import { wordingOf } from "./panelJob";
import { type PanelState, statesOf } from "./openQuestions";

export type StepId = "pdf" | "color" | "panels" | "folds" | "holes" | "profile" | "lengths" | "sheets" | "questions" | "approval" | "files" | "changes";
export const STEPS: { id: StepId; name: string; todo: string }[] = [
  { id: "pdf", name: "PDF", todo: "Choose the PDF with the panel sheets, or go on with a job that you saved." },
  { id: "color", name: "Color", todo: "Paste the instructions, if there are any, then choose the panel type and color of this job." },
  { id: "panels", name: "Panels", todo: "Compare the panels with the sheet. Click one to correct its size or to leave it out." },
  { id: "folds", name: "Folds and sheets", todo: "Type what you know. Leave empty what you don't know: it becomes a question, and panels wait for it." },
  { id: "questions", name: "Questions", todo: "Settle what the app can't know. If an answer changes a panel, click that panel on the page and correct it first. Then tick the question." },
  { id: "approval", name: "Approval", todo: "Make one PDF to send out before anything is cut, for somebody to sign. Leave empty what you don't want on it." },
  { id: "files", name: "Files", todo: "Release the panels that you have compared with the sheets, then save everything for the shop." },
  { id: "changes", name: "Changes", todo: "For later: sizes measured on site, changed sheets, or a damaged panel." },
];

/** What the window knows about the job by now. */
export interface JobNow {
  /** A PDF is open. */
  file: boolean;
  /** How many panels are counted. */
  panels: number;
  /** How many of them were not read for sure. */
  unsure: number;
  /** Which of these were given. Nothing is assumed: 0 is given, empty is not. */
  fold: boolean;
  sheet: boolean;
  margin: boolean;
  /** Edges fold and cutting files are wanted, so what a fold takes off matters. */
  needsBend: boolean;
  bend: boolean;
  /** Questions and things to look at that are not settled. Null: not looked up since the last change. */
  left: number | null;
  /** A set to approve was made. */
  approval?: boolean;
  /** The job is saved as it is now. */
  saved: boolean;
}
export interface StepNow {
  id: StepId;
  name: string;
  state: "done" | "open" | "later";
  /** What is open, in a few words. */
  open?: string;
  /** It can be shown by now. */
  ready: boolean;
}
export function stepsNow(j: JobNow): StepNow[] {
  const missing = [...(j.fold ? [] : ["folded edges"]), ...(j.needsBend && !j.bend ? ["what a fold takes off"] : []), ...(j.sheet ? (j.margin ? [] : ["trimmed edge"]) : ["full sheet"])];
  const open: Record<Exclude<StepId, "holes" | "profile" | "lengths" | "sheets">, string | null> = {
    pdf: j.file ? null : "no PDF yet",
    color: j.panels ? null : "no panels counted yet",
    panels: !j.panels ? "" : j.unsure ? `${j.unsure} not sure` : null,
    folds: !j.panels ? "" : missing.length ? `not given: ${missing.join(", ")}` : null,
    questions: !j.panels ? "" : j.left === null ? "not looked up yet" : j.left ? `${j.left} open` : null,
    approval: !j.panels ? "" : j.approval ? null : "no set made yet",
    files: !j.panels ? "" : j.saved ? null : "not saved yet",
    changes: "",
  };
  return STEPS.map(({ id, name }) => stepOf(id, name, open[id as keyof typeof open], id === "pdf" || (id === "color" ? j.file : j.panels > 0)));
}
const stepOf = (id: StepId, name: string, open: string | null, ready: boolean): StepNow => ({ id, name, state: open === null ? "done" : id === "changes" ? "later" : "open", ...(open ? { open } : {}), ready });

/** The steps of the same window for a job that adds holes to panels. */
export const HOLE_STEPS: typeof STEPS = [
  { id: "pdf", name: "PDF", todo: "Choose the PDF with the panel sheet, or go on with a job that you saved." },
  { id: "panels", name: "Panels", todo: "Paste the instructions, if there are any, then check which panels get holes." },
  { id: "holes", name: "Holes", todo: "Type what you know. Leave empty what you don't know: it becomes a question." },
  { id: "questions", name: "Questions", todo: "Settle what the app can't know. Where an answer changes a distance or a panel, change it at Holes or Panels first. Then tick the question." },
  { id: "approval", name: "Approval", todo: "Make one PDF to send out before anything is drilled, for somebody to sign. Leave empty what you don't want on it." },
  { id: "files", name: "Files", todo: "Look at the holes on the sheet, then save everything for the shop." },
  { id: "changes", name: "Changes", todo: "For later: changed sheets." },
];
/** What the window knows about a job with holes by now. */
export interface HoleNow {
  file: boolean;
  /** The page is read. */
  read: boolean;
  /** How many panels get holes. */
  chosen: number;
  /** What was not given that the holes or their files hang on. */
  missing: string[];
  /** Questions and things to look at that are not settled. Null: the holes are not placed since the last change. */
  left: number | null;
  approval: boolean;
  saved: boolean;
}
export function holeStepsNow(j: HoleNow): StepNow[] {
  const ready = j.read && j.chosen > 0;
  const open: Partial<Record<StepId, string | null>> = {
    pdf: j.file ? null : "no PDF yet",
    panels: !j.read ? "" : j.chosen ? null : "none chosen",
    holes: !ready ? "" : j.missing.length ? `not given: ${j.missing.join(", ")}` : null,
    questions: !ready ? "" : j.left === null ? "not looked up yet" : j.left ? `${j.left} open` : null,
    approval: !ready ? "" : j.approval ? null : "no set made yet",
    files: !ready ? "" : j.saved ? null : "not saved yet",
    changes: "",
  };
  return HOLE_STEPS.map(({ id, name }) => stepOf(id, name, open[id]!, id === "pdf" || (id === "panels" ? j.read : ready)));
}

/** What is not settled yet: `ticked` has the wordings of what is. */
export const unsettled = (items: JobItem[], ticked: string[]) => items.filter((q) => !ticked.includes(wordingOf(q)));

/** One number of the list, with what may be cut of it. */
export interface CutRow {
  /** By which the window remembers it. */
  key: string;
  color: string;
  name: string;
  id: string;
  width: number;
  height: number;
  count: number;
  /** Panels without an open question, and how many of them a person released. */
  free: number;
  released: number;
  /** What the others wait for. */
  waits: number[];
}
export const rowKey = (color: string, id: string) => `${color}\n${id}`;
/**
 * The panels of a job after some more questions were settled in the window, before the next run says the same. `kept` says
 * whether an earlier release still stands, and `picked` has the numbers that a person releases with the next run.
 */
export function rowsNow(done: Pick<JobDone, "items" | "lists">, ticked: string[], picked: ReadonlySet<string>, kept: (color: string, id: string) => boolean): { rows: CutRow[]; states: Map<string, PanelState> } {
  const states = statesOf(unsettled(done.items, ticked), done.lists.flatMap(({ list }) => list.pieces.flatMap((p) => (p.out ? [] : [p.key]))));
  const rows = done.lists.flatMap(({ color, name, list, open }) =>
    list.sizes.map((s, i): CutRow => {
      const mine = list.pieces.filter((p) => !p.out && p.id === s.id).map((p) => states.get(p.key)!);
      const free = mine.filter((q) => !q.waits.length);
      const key = rowKey(color, s.id);
      const released = picked.has(key) ? free.length : kept(color, s.id) ? Math.min(open.sizes[i].released, free.length) : 0;
      for (const q of free.slice(0, released)) q.released = true;
      return { key, color, name, id: s.id, width: s.width, height: s.height, count: mine.length, free: free.length, released, waits: [...new Set(mine.flatMap((q) => q.waits))].sort((a, b) => a - b) };
    }),
  );
  return { rows, states };
}
/** The picked numbers as `release` reads them. A number that waits again is not among them. */
export function releaseText(rows: CutRow[], picked: ReadonlySet<string>): string {
  const several = new Set(rows.map((r) => r.color)).size > 1;
  const by = new Map<string, string[]>();
  for (const r of rows) if (picked.has(r.key) && r.free) by.set(r.color, [...(by.get(r.color) ?? []), r.id]);
  return [...by].map(([color, ids]) => `${several ? `${color}: ` : ""}${ids.join(", ")}`).join("; ");
}

/** The steps of the same window for an estimate of folded trim. */
export const TRIM_STEPS: typeof STEPS = [
  { id: "profile", name: "Profile", todo: "Draw each kind of trim in numbers: its pieces from top to bottom, and how much of each is seen." },
  { id: "lengths", name: "Lengths", todo: "Type every length of roof edge, or measure it on the drawings, and say how it ends on the left and on the right." },
  { id: "sheets", name: "Sheets", todo: "Type what you know. Leave empty what you don't know: it becomes a question." },
  { id: "questions", name: "Questions", todo: "Settle what the app can't know. Where an answer changes a size, type it in first. Then tick the question." },
  { id: "files", name: "Files", todo: "Look at the numbers, then save the job." },
];
/** What the window knows about an estimate by now. */
export interface TrimNow {
  /** How many panels are counted. */
  panels: number;
  /** A profile has pieces with their sizes. */
  profile: boolean;
  /** Rows that can't be counted. */
  problems: number;
  /** What was not given that the sheet count hangs on. */
  missing: string[];
  left: number;
  saved: boolean;
}
export function trimStepsNow(j: TrimNow): StepNow[] {
  const ready = j.panels > 0;
  const open: Partial<Record<StepId, string | null>> = {
    profile: j.profile ? null : "no profile yet",
    lengths: j.problems ? `${j.problems} not right` : ready ? null : "no lengths yet",
    sheets: !ready ? "" : j.missing.length ? `not given: ${j.missing.join(", ")}` : null,
    questions: !ready ? "" : j.left ? `${j.left} open` : null,
    files: !ready ? "" : j.saved ? null : "not saved yet",
  };
  return TRIM_STEPS.map(({ id, name }) => stepOf(id, name, open[id]!, id === "profile" || id === "lengths" || ready));
}
