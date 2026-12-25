// Titles and marks from the Titles & Marks tool: after the clicks it asks for the words, then draws in one step.
import { execute } from "../api/registry";
import type { Vec2 } from "../kernel/vec";
import { askText } from "./dialogs";
import { postNotice } from "./notices";
import { storeSession } from "./storeSession";
import { useDocumentStore } from "./useDocumentStore";
import { type Look, sheetOfTitle, viewTitles } from "./viewMarks";

/** Which of the four ways a click lies from a point. */
export const lookTo = (from: Vec2, to: Vec2): Look => {
  const [x, y] = [to.x - from.x, to.y - from.y];
  return Math.abs(x) > Math.abs(y) ? (x > 0 ? "right" : "left") : y >= 0 ? "up" : "down";
};
/** The same for a cut line, which can only look to one of its sides. */
export function sideOf(from: Vec2, to: Vec2, p: Vec2): Look {
  const flat = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y);
  const cross = (to.x - from.x) * (p.y - from.y) - (to.y - from.y) * (p.x - from.x);
  if (flat) return cross * (to.x - from.x) >= 0 ? "up" : "down";
  return cross * (to.y - from.y) >= 0 ? "left" : "right";
}

export function draw(command: string, args: Record<string, unknown>) {
  const r = execute(storeSession, command, args);
  if (!r.ok) return postNotice(r.error.message, "error");
  const { note } = r.data as { note?: string };
  if (note) postNotice(note);
}
/** Asks, and draws unless it was cancelled or another drawing was opened meanwhile. */
async function ask(question: string, initial: string, then: (words: string) => void) {
  const seq = useDocumentStore.getState().loadSeq;
  const words = (await askText(question, initial))?.trim();
  if (words && useDocumentStore.getState().loadSeq === seq) then(words);
}

export const placeTitle = (at: Vec2) => ask("What does this view show?", "", (name) => draw("draw.viewTitle", { name, at }));

export function placeMark(args: Record<string, unknown>) {
  const { doc } = useDocumentStore.getState();
  const views = viewTitles(doc);
  const list = views.slice(0, 12).map((t) => `${t.name} (${t.number}${sheetOfTitle(doc, t) ? ` on ${sheetOfTitle(doc, t)}` : ""})`);
  const have = list.length ? ` There are: ${list.join(", ")}${views.length > list.length ? " and more" : ""}.` : " It may be a view you draw later.";
  return ask(`Name or number of the view this mark points to?${have}`, views.length === 1 ? views[0].name : "", (view) => draw("draw.mark", { ...args, view }));
}
