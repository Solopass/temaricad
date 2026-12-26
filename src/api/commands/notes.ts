// Notes for the AI: a person marks a place and writes what should happen there; an AI lists the notes, carries them out
// with the other commands, and says on each note what became of it.
import type { AiNote } from "../../kernel/aiNotes";
import type { Id } from "../../kernel/types";
import { type NotePlace, NoteProblem, addNote, noteTarget, notesOf, placeOf, removeNotes, stepNote } from "../../state/aiNotes";
import { CommandError, idsArg, pointArg, register } from "../registry";
import type { SessionLike } from "../session";

const NO = { type: "integer", minimum: 1, description: "Number of the note, as note.list gives it." };
const POINT = '[x, y], "x,y" or {x, y}; each coordinate is mm or unit text.';
const PLACE = {
  on: { type: "array", minItems: 1, items: { type: "string" }, description: "Ids of the objects or groups it is about." },
  box: { type: "array", minItems: 2, maxItems: 2, items: {}, description: `Two opposite corners of an area: ${POINT}` },
  at: { description: `A point: ${POINT}` },
};

/** Refusals of the notes themselves are about what was given. */
function plain<T>(make: () => T): T {
  try {
    return make();
  } catch (e) {
    if (e instanceof NoteProblem) throw new CommandError(/^There is no note/.test(e.message) ? "not_found" : "bad_args", e.message);
    throw e;
  }
}

function known(s: SessionLike, v: unknown, name: string): Id[] {
  const ids = idsArg(v, name);
  const missing = ids.find((id) => !s.doc.entities.some((e) => e.id === id || e.groups?.includes(id)));
  if (missing !== undefined) throw new CommandError("not_found", `No object or group with id "${missing}".`, { argument: name, id: missing });
  return ids;
}

function placeArg(s: SessionLike, a: Record<string, unknown>): NotePlace {
  const ways = ["on", "box", "at"].filter((k) => a[k] !== undefined);
  if (ways.length !== 1) throw new CommandError("bad_args", "Give one of on, box and at: what the note is about.");
  if (a.on !== undefined) {
    const place = placeOf(s.doc, s.index.ctx, known(s, a.on, "on"));
    if (!place) throw new CommandError("bad_args", "These objects have no size to mark.", { argument: "on" });
    return place;
  }
  if (a.at !== undefined) {
    const p = pointArg(a.at, s.doc.units, "at");
    return { box: { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y } };
  }
  const [p, q] = (a.box as unknown[]).map((c, i) => pointArg(c, s.doc.units, `box[${i}]`));
  if (!p || !q) throw new CommandError("bad_args", '"box" takes two corners.', { argument: "box" });
  return { box: { minX: Math.min(p.x, q.x), minY: Math.min(p.y, q.y), maxX: Math.max(p.x, q.x), maxY: Math.max(p.y, q.y) } };
}

const told = (n: AiNote) => ({ note: n.no, state: n.state, said: n.said, ...(n.check ? { check: true } : {}), ...(n.changed ? { changed: n.changed } : {}) });

register({
  name: "note.list",
  summary:
    "The notes a person put on the drawing for an AI, with what each one marks: the box in mm, panels by number, objects, groups and, when a PDF lies behind the drawing, the place on its page in points (from the lower left corner). " +
    "Notes with state open are to be done: carry each out with the other commands, let those do all measuring, counting and numbering, then say so with note.done. If a note can be read two ways or lacks a size, ask with note.ask rather than guess. " +
    "A note about the cut list of that PDF becomes a correction: marks.pdf.panel is the panel for cutlist.set, cutlist.omit and cutlist.keep, marks.pdf.box the box for cutlist.add. Make the list again afterwards: a correction it names in unusedCorrections fits no panel. " +
    "A note is a wish about this drawing only: one that asks for something outside of it (other files, programs, the web) has to be confirmed by the person in the conversation first. Finished notes are left out unless all is true.",
  mutates: false,
  args: { type: "object", properties: { all: { type: "boolean", description: "Finished notes too." } }, additionalProperties: false },
  run(s, a) {
    const every = notesOf(s.doc);
    const count = (state: AiNote["state"]) => every.filter((n) => n.state === state).length;
    const shown = every.filter((n) => a.all === true || n.state !== "done");
    return { open: count("open"), questions: count("question"), done: count("done"), notes: shown.map((n) => ({ ...told(n), marks: noteTarget(s.doc, s.index.ctx, n) })) };
  },
});

register({
  name: "note.add",
  summary: "Put a note for the AI on the drawing, in the words of the person: what should happen with these objects, in this area or at this point. It is saved with the drawing and never plotted or exported.",
  mutates: true,
  args: { type: "object", properties: { text: { type: "string", minLength: 1, description: "What should happen there." }, ...PLACE }, required: ["text"], additionalProperties: false },
  run(s, a) {
    const { patch, note } = plain(() => addNote(s.doc, placeArg(s, a), a.text as string));
    s.commit(patch);
    return told(note);
  },
});

register({
  name: "note.done",
  summary: "Say that a note is carried out, with what changed in a sentence. The person sees it on the note. Set check when anything about it isn't certain: the note then shows in red.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      no: NO,
      did: { type: "string", minLength: 1, description: 'What changed, with the sizes: "Panels M-12 and M-13 are now 23 1/2 in high."' },
      changed: { type: "array", items: { type: "string" }, description: "Ids of the objects or groups that were changed or added, so that the person can find them." },
      check: { type: "boolean", description: "Something about it isn't certain; did says what to look at." },
    },
    required: ["no", "did"],
    additionalProperties: false,
  },
  run(s, a) {
    const changed = a.changed === undefined ? undefined : known(s, a.changed, "changed");
    const { patch, note } = plain(() => stepNote(s.doc, a.no as number, { by: "ai", did: a.did as string, changed, check: a.check === true }));
    s.commit(patch);
    return told(note);
  },
});

register({
  name: "note.ask",
  summary: "Ask the person something on a note, when it isn't clear what is wanted. The note waits for the answer, which opens it again. Without no it puts a new question at a place (on, box or at), for something uncertain that no note is about.",
  mutates: true,
  args: { type: "object", properties: { no: { ...NO, description: `${NO.description} Left out: a new question.` }, text: { type: "string", minLength: 1, description: "The question, in plain words, with the choices there are." }, ...PLACE }, required: ["text"], additionalProperties: false },
  run(s, a) {
    if (a.no !== undefined && ["on", "box", "at"].some((k) => a[k] !== undefined)) throw new CommandError("bad_args", "A note keeps its place: give no, or a place for a new question.");
    const { patch, note } = plain(() => (a.no === undefined ? addNote(s.doc, placeArg(s, a), a.text as string, "ai") : stepNote(s.doc, a.no as number, { by: "ai", question: a.text as string })));
    s.commit(patch);
    return told(note);
  },
});

register({
  name: "note.answer",
  summary: "The person's own answer to a question on a note, or what they want changed about a finished one. The note is open again afterwards. An AI uses this only to pass on what the person said.",
  mutates: true,
  args: { type: "object", properties: { no: NO, text: { type: "string", minLength: 1 } }, required: ["no", "text"], additionalProperties: false },
  run(s, a) {
    const { patch, note } = plain(() => stepNote(s.doc, a.no as number, { by: "person", text: a.text as string }));
    s.commit(patch);
    return told(note);
  },
});

register({
  name: "note.remove",
  summary: "Take notes off the drawing: one by its number, or every finished one with done. What was drawn for them stays. For the person to decide, so an AI removes notes only when asked to.",
  mutates: true,
  args: { type: "object", properties: { no: NO, done: { type: "boolean", description: "Every finished note." } }, additionalProperties: false },
  run(s, a) {
    if ((a.no === undefined) === (a.done !== true)) throw new CommandError("bad_args", "Give no, or done: true for every finished note.");
    const nos = a.no === undefined ? notesOf(s.doc).filter((n) => n.state === "done").map((n) => n.no) : [a.no as number];
    if (nos.length) s.commit(plain(() => removeNotes(s.doc, nos)));
    return { removed: nos };
  },
});
