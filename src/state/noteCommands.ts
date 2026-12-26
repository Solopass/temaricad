// Notes for the AI from the menus and the window, on the open drawing.
import type { Patch } from "./ops";
import { type NotePlace, addNote, placeOfSelection, removeNotes, startNote, stepNote } from "./aiNotes";
import { postNotice } from "./notices";
import { useDocumentStore } from "./useDocumentStore";

/** Commits what `make` gives, or says why it can't be done. */
function tryNote(make: () => Patch): boolean {
  try {
    useDocumentStore.getState().commit(make());
    return true;
  } catch (e) {
    postNotice((e as Error).message, "error");
    return false;
  }
}

/** Asks for the words of a note about what is selected. */
export function noteOnSelection() {
  const { doc, index, selection } = useDocumentStore.getState();
  const place = placeOfSelection(doc, index.ctx, selection);
  if (place) startNote(place);
  else postNotice("Select what the note is about first.");
}

const doc = () => useDocumentStore.getState().doc;
export const saveNote = (place: NotePlace, text: string) => tryNote(() => addNote(doc(), place, text).patch);
export const answerNote = (no: number, text: string) => tryNote(() => stepNote(doc(), no, { by: "person", text }).patch);
export const dropNotes = (nos: number[]) => tryNote(() => removeNotes(doc(), nos));
