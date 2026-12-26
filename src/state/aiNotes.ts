// Notes for the AI on the open drawing: adding and answering them, and what each one points at.
// The kernel type is in kernel/aiNotes; the commands (api/commands/notes), the window and the agent's tools all use these.
import { create } from "zustand";
import { type AiNote, MAX_NOTES, MAX_NOTE_TEXT } from "../kernel/aiNotes";
import { type PrimContext, entityBBox } from "../kernel/prims";
import type { BBox, CadDocument, Entity, Id } from "../kernel/types";
import { printedAt, underlayBox } from "../kernel/underlay";
import { unpackLines } from "../kernel/underlayLines";
import type { Vec2 } from "../kernel/vec";
import type { Patch } from "./ops";
import { type HolePanel, findHoles } from "./panelHoles";

/** Where a note goes. */
export interface NotePlace {
  box: BBox;
  on?: Id[];
}

/** What the window shows: a place that still needs its words, the note picked, and whether the marks show at all. */
export const useNotesView = create<{ draft: NotePlace | null; picked: number | null; shown: boolean }>(() => ({ draft: null, picked: null, shown: true }));
export const openNotes = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "notes.open" }));
export function startNote(place: NotePlace) {
  useNotesView.setState({ draft: place, picked: null, shown: true });
  openNotes();
}

export const notesOf = (doc: CadDocument): AiNote[] => doc.aiNotes ?? [];

export class NoteProblem extends Error {}

const words = (text: string): string => {
  const t = text.trim();
  if (!t) throw new NoteProblem("Write what the note should say.");
  if (t.length > MAX_NOTE_TEXT) throw new NoteProblem(`A note can have up to ${MAX_NOTE_TEXT} characters; this one has ${t.length}.`);
  return t;
};

function put(doc: CadDocument, label: string, next: AiNote[]): Patch {
  return { label, ops: [{ op: "docProps", before: { aiNotes: doc.aiNotes }, after: { aiNotes: next.length ? next : undefined } }] };
}

export function noteNo(doc: CadDocument, no: number): AiNote {
  const n = notesOf(doc).find((x) => x.no === no);
  if (!n) throw new NoteProblem(`There is no note ${no}. ${notesOf(doc).length ? `There are ${notesOf(doc).map((x) => x.no).join(", ")}.` : "The drawing has no notes."}`);
  return n;
}

/** A new note. One from the AI is a question. */
export function addNote(doc: CadDocument, place: NotePlace, text: string, by: "person" | "ai" = "person"): { patch: Patch; note: AiNote } {
  const all = notesOf(doc);
  if (all.length >= MAX_NOTES) throw new NoteProblem(`A drawing can have up to ${MAX_NOTES} notes. Remove the finished ones first.`);
  const note: AiNote = { no: Math.max(0, ...all.map((n) => n.no)) + 1, state: by === "ai" ? "question" : "open", box: place.box, ...(place.on?.length ? { on: place.on } : {}), said: [{ by, text: words(text) }] };
  return { patch: put(doc, "Add Note", [...all, note]), note };
}

/** What the next word on a note makes of it. The person's answer opens it again. */
export type NoteStep = { by: "person"; text: string } | { by: "ai"; question: string } | { by: "ai"; did: string; changed?: Id[]; check?: boolean };

export function stepNote(doc: CadDocument, no: number, step: NoteStep): { patch: Patch; note: AiNote } {
  const old = noteNo(doc, no);
  const { changed: _c, check: _k, ...rest } = old;
  const say = (text: string) => ({ ...rest, said: [...old.said, { by: step.by, text: words(text) }] });
  let note: AiNote;
  if (step.by === "person") note = { ...say(step.text), state: "open" };
  else if ("question" in step) note = { ...say(step.question), state: "question" };
  else note = { ...say(step.did), state: "done", ...(step.changed?.length ? { changed: step.changed } : {}), ...(step.check ? { check: true as const } : {}) };
  return { patch: put(doc, step.by === "person" ? "Answer Note" : "question" in step ? "Ask on Note" : "Finish Note", notesOf(doc).map((n) => (n === old ? note : n))), note };
}

export function removeNotes(doc: CadDocument, nos: number[]): Patch {
  const gone = new Set(nos.map((no) => noteNo(doc, no).no));
  return put(doc, gone.size === 1 ? "Remove Note" : "Remove Notes", notesOf(doc).filter((n) => !gone.has(n.no)));
}

// ---------------------------------------------------------------- places

const union = (all: BBox[]): BBox | null => (all.length ? { minX: Math.min(...all.map((b) => b.minX)), minY: Math.min(...all.map((b) => b.minY)), maxX: Math.max(...all.map((b) => b.maxX)), maxY: Math.max(...all.map((b) => b.maxY)) } : null);
const holds = (a: BBox, b: BBox, slack = 0) => b.minX >= a.minX - slack && b.maxX <= a.maxX + slack && b.minY >= a.minY - slack && b.maxY <= a.maxY + slack;
const meets = (a: BBox, b: BBox) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
const middle = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/** The objects a list of ids and groups stands for. */
const objectsOf = (doc: CadDocument, on: Id[]): Entity[] => {
  const want = new Set(on);
  return doc.entities.filter((e) => !e.bufferOf && (want.has(e.id) || e.groups?.some((g) => want.has(g))));
};

/** Null when none of them is there, or has a size. */
export function placeOf(doc: CadDocument, ctx: PrimContext | undefined, on: Id[]): NotePlace | null {
  const box = union(objectsOf(doc, on).flatMap((e) => (e.kind === "guide" ? [] : (entityBBox(e, ctx) ?? []))));
  return box && { box, on };
}

/** Where a note is now: around what it is about, or where that was. */
const noteBox = (doc: CadDocument, ctx: PrimContext | undefined, n: AiNote): BBox => (n.on && placeOf(doc, ctx, n.on)?.box) || n.box;

const boxesIn = new WeakMap<CadDocument, { note: AiNote; box: BBox }[]>();
/** All notes with their places, for drawing them. They are drawn with every move of the mouse, so they are worked out once. */
export function placedNotes(doc: CadDocument, ctx: PrimContext | undefined): { note: AiNote; box: BBox }[] {
  if (!doc.aiNotes) return [];
  const had = boxesIn.get(doc);
  if (had) return had;
  const placed = doc.aiNotes.map((note) => ({ note, box: noteBox(doc, ctx, note) }));
  boxesIn.set(doc, placed);
  return placed;
}

/** What is selected, with whole groups by the name of the group, so that a note outlives a redrawn group. */
export function placeOfSelection(doc: CadDocument, ctx: PrimContext | undefined, selection: ReadonlySet<Id>): NotePlace | null {
  const on = new Set<Id>();
  const whole = new Map<Id, boolean>();
  for (const e of doc.entities) {
    const g = e.groups?.[0];
    if (g) whole.set(g, (whole.get(g) ?? true) && selection.has(e.id));
  }
  for (const e of doc.entities) if (selection.has(e.id)) on.add(e.groups?.[0] && whole.get(e.groups[0]) ? e.groups[0] : e.id);
  return placeOf(doc, ctx, [...on]);
}

/** Finding panels looks at the whole drawing, and the mouse asks many times a second. */
const panelsIn = new WeakMap<Entity[], HolePanel[]>();
function panels(doc: CadDocument, ctx?: PrimContext): HolePanel[] {
  const had = panelsIn.get(doc.entities);
  if (had) return had;
  const found = findHoles(doc, ctx).panels;
  panelsIn.set(doc.entities, found);
  return found;
}
const size = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
const holdsPoint = (b: BBox, p: Vec2) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;

/** The closed shape around a point, such as a panel of a layout. Its group would be the whole wall. */
export function shapeAt(doc: CadDocument, ctx: PrimContext | undefined, p: Vec2): NotePlace | null {
  const inside = panels(doc, ctx).filter((s) => holdsPoint(s.box, p)).sort((a, b) => Number(!a.mark) - Number(!b.mark) || size(a.box) - size(b.box));
  return inside.length ? { box: inside[0].box, on: [inside[0].e.id] } : null;
}

// ---------------------------------------------------------------- what a note points at

const MOST_OBJECTS = 40;
const MOST_WORDS = 60;
const mm = (v: number) => Math.round(v * 100) / 100;
export const cornersOfBox = (b: BBox): [number, number, number, number] => [mm(b.minX), mm(b.minY), mm(b.maxX), mm(b.maxY)];

/** What a group was drawn as, for those that a command draws again. */
function kindOfGroup(members: Entity[]): string | undefined {
  for (const e of members) {
    if (e.kind === "text" && e.table) return "table";
    if (e.kind !== "polyline") continue;
    if (e.panels) return "panel layout";
    if (e.panelDetails) return "panel details";
    if (e.panelFlats) return "flat patterns";
    if (e.panelView) return e.panelView.kind === "sections" ? "wall sections" : "fastening layout";
    if (e.view3d) return "3D view";
  }
  return undefined;
}

export interface NoteTarget {
  /** Lower left and upper right corner, mm. */
  box: [number, number, number, number];
  /** What it was about isn't in the drawing any more, or was drawn anew. The box says where it was. */
  gone?: true;
  /** Numbered panels it marks, or the one it stands on. */
  panels: { number: string; id: Id; width: number; height: number; group?: Id }[];
  /** Parts drawn by a command, to be changed with the command that drew them. */
  groups: { id: Id; is?: string }[];
  objects: { id: Id; kind: string; name?: string; text?: string }[];
  moreObjects?: number;
  /** Where that is on the PDF page behind the drawing: points from the lower left corner of the page as it is shown. */
  pdf?: { file?: string; path?: string; page?: number;
    /** The middle of the mark as "page:x,y": what the cut list commands take for the panel there. */
    panel?: string; box: [number, number, number, number]; words?: string[] };
}

export function noteTarget(doc: CadDocument, ctx: PrimContext | undefined, n: AiNote): NoteTarget {
  const own = n.on ? objectsOf(doc, n.on) : [];
  const box = noteBox(doc, ctx, n);
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const near = doc.entities.flatMap((e) => {
    if (e.bufferOf || e.kind === "guide" || !shown.has(e.layerId)) return [];
    const b = entityBBox(e, ctx);
    return b && meets(b, box) ? [{ e, b }] : [];
  });
  // What lies inside the mark is what was meant. When nothing does, it is what the mark lies on.
  const slack = 1e-6 * (1 + Math.abs(box.maxX) + Math.abs(box.maxY));
  const inside = near.filter(({ b }) => holds(box, b, slack)).map(({ e }) => e);
  const objects = own.length ? own : inside.length ? inside : near.map(({ e }) => e);

  const all = panels(doc, ctx).filter((p) => p.mark);
  const ids = new Set(own.map((e) => e.id));
  const at = middle(box);
  const inMark = all.filter((p) => ids.has(p.e.id) || holdsPoint(box, middle(p.box)));
  const marked = inMark.length ? inMark : all.filter((p) => holdsPoint(p.box, at)).sort((a, b) => size(a.box) - size(b.box)).slice(0, 1);

  const groupIds = [...new Set(objects.flatMap((e) => e.groups?.slice(-1) ?? []))].slice(0, 20);
  const listed = objects.slice(0, MOST_OBJECTS);
  const u = doc.underlay;
  let pdf: NoteTarget["pdf"];
  if (u?.paper && meets(underlayBox(u), box)) {
    const [corner, k] = [underlayBox(u), (printedAt(u)! * 25.4) / 72];
    const pts: BBox = { minX: (box.minX - corner.minX) / k, minY: (box.minY - corner.minY) / k, maxX: (box.maxX - corner.minX) / k, maxY: (box.maxY - corner.minY) / k };
    const said = u.words && u.wordTexts
      ? unpackLines(u.words).flatMap(({ pts: [a, b] }, i) => {
          const p = { x: corner.minX + ((a.x + b.x) / 2) * u.size, y: corner.maxY - ((a.y + b.y) / 2) * u.size };
          const text = u.wordTexts![i]?.trim();
          return text && holdsPoint(box, p) ? [text] : [];
        })
      : [];
    pdf = { ...(u.pdf ? { file: u.pdf.name, ...(u.pdf.path ? { path: u.pdf.path } : {}), page: u.pdf.page, panel: `${u.pdf.page}:${Math.round(middle(pts).x)},${Math.round(middle(pts).y)}` } : {}), box: cornersOfBox(pts), ...(said.length ? { words: said.slice(0, MOST_WORDS) } : {}) };
  }
  return {
    box: cornersOfBox(box),
    ...(n.on && !own.length ? { gone: true as const } : {}),
    panels: marked.slice(0, MOST_OBJECTS).map((p) => ({ number: p.mark!, id: p.e.id, width: mm(p.box.maxX - p.box.minX), height: mm(p.box.maxY - p.box.minY), ...(p.e.groups?.length ? { group: p.e.groups.at(-1)! } : {}) })),
    groups: groupIds.map((id) => {
      const is = kindOfGroup(doc.entities.filter((e) => e.groups?.at(-1) === id));
      return { id, ...(is ? { is } : {}) };
    }),
    objects: listed.map((e) => ({ id: e.id, kind: e.kind, ...(e.tags?.length ? { name: e.tags[0] } : {}), ...(e.kind === "text" ? { text: e.text.slice(0, 200) } : {}) })),
    ...(objects.length > listed.length ? { moreObjects: objects.length - listed.length } : {}),
    ...(pdf ? { pdf } : {}),
  };
}
