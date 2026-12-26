// Notes that a person puts on a drawing for an AI to carry out: a place, what is wanted there, and what became of it.
// They are saved with the drawing but are no objects of it, so nothing that prints or exports can bring them along.
import type { BBox, Id } from "./types";

/** open: to be done. question: the AI needs an answer first. done: carried out, for the person to look at. */
export const NOTE_STATES = ["open", "question", "done"] as const;
export type NoteState = (typeof NOTE_STATES)[number];

export interface AiNote {
  /** What it is called on the drawing and in every answer. */
  no: number;
  state: NoteState;
  /** The place it marks, model mm. A point has no size. */
  box: BBox;
  /** Objects or groups it is about. The mark follows them; without them `box` says where they were last. */
  on?: Id[];
  /** What was said, in order. The first is what the note asks for. */
  said: { by: "person" | "ai"; text: string }[];
  /** Objects that were changed or added for it. */
  changed?: Id[];
  /** Done, but the AI isn't certain: the person should look. */
  check?: true;
}

export const MAX_NOTES = 500;
export const MAX_NOTE_TEXT = 2000;
const MAX_SAID = 100;
const MAX_IDS = 2000;

const readIds = (v: unknown): Id[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x !== ""))].slice(0, MAX_IDS) : []);

/** Saved notes, checked again. What is damaged is left out. */
export function readAiNotes(raw: unknown): AiNote[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AiNote[] = [];
  for (const v of raw.slice(0, MAX_NOTES) as (Partial<AiNote> | null)[]) {
    const b = v?.box;
    if (!v || typeof v !== "object" || !Number.isInteger(v.no) || v.no! < 1 || out.some((n) => n.no === v.no) || !b) continue;
    if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) || b.maxX < b.minX || b.maxY < b.minY) continue;
    const said = (Array.isArray(v.said) ? v.said : [])
      .filter((s) => s && typeof s.text === "string" && s.text.trim())
      .slice(0, MAX_SAID)
      .map((s) => ({ by: s.by === "ai" ? ("ai" as const) : ("person" as const), text: s.text.slice(0, MAX_NOTE_TEXT) }));
    if (!said.length) continue;
    const state = NOTE_STATES.includes(v.state as NoteState) ? v.state! : "open";
    const [on, changed] = [readIds(v.on), readIds(v.changed)];
    out.push({ no: v.no!, state, box: { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY }, ...(on.length ? { on } : {}), said, ...(changed.length ? { changed } : {}), ...(state === "done" && v.check === true ? { check: true as const } : {}) });
  }
  return out.length ? out : undefined;
}

/** Red asks for the person: a question, or something done that isn't certain. */
export const NOTE_COLORS = { open: "#d97706", question: "#dc2626", done: "#15803d" } as const;
export const noteColor = (n: Pick<AiNote, "state" | "check">): string => (n.check ? NOTE_COLORS.question : NOTE_COLORS[n.state]);
export const noteStateWords = (n: Pick<AiNote, "state" | "check">): string => (n.state === "open" ? "To do" : n.state === "question" ? "Question for you" : n.check ? "Done, please check" : "Done");
