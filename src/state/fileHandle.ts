// Tiny shared state tracking the open drawing's file handle (browser) and disk path (desktop).
// Kept separate from fileCommands.ts so startup hooks don't pull in DXF/PDF/Excel exporters.
import { useDocumentStore } from "./useDocumentStore";

const store = () => useDocumentStore.getState();

/** Browser: the open drawing's own file handle (null for new, imported or restored drawings). */
let docHandle: { handle: unknown; seq: number } | null = null;
/** The handle, only while the drawing it was opened for is still the one loaded. */
export const currentHandle = () => (docHandle && docHandle.seq === store().loadSeq ? docHandle.handle : null);
export const setDocHandle = (handle: unknown, seq = store().loadSeq) => {
  docHandle = handle ? { handle, seq } : null;
};
export const forgetFileHandle = () => {
  docHandle = null;
};

/**
 * Desktop: the file of a drawing that came in another way than File > Open (recovered, from the recent list, or saved
 * by an agent), so Save goes back there instead of making a second copy. `path` null: it has a file, but not known where.
 */
let place: { path: string | null; seq: number } | null = null;
export const rememberPlace = (path: string | null) => {
  place = { path, seq: store().loadSeq };
};
export const currentPlace = () => (place && place.seq === store().loadSeq ? place : null);
/** The file of the open drawing, if it has one. */
export const drawingPlace = (): string | null => store().filePath ?? currentPlace()?.path ?? null;
