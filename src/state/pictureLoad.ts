// Finding the picture files a DXF names: next to the DXF when it is opened (desktop app), or among files the person picks.
import { isTauri } from "../io/platform";
import { listFiles, missingPictures, picturePlaces, wantedBy } from "../io/pictureFiles";
import type { CadDocument } from "../kernel/types";
import { postNotice } from "./notices";
import { readPicture } from "./picture";
import { useDocumentStore } from "./useDocumentStore";

export const FIND_PICTURES = "Find Missing Pictures…";

const plural = (n: number) => (n === 1 ? "1 picture" : `${n} pictures`);
/** What to tell the person about files that weren't found, or "". */
export const missingNote = (files: string[]): string => (files.length ? `${plural(files.length)} not found: ${listFiles(files)}. Each shows as a box. File > ${FIND_PICTURES} lets you pick ${files.length === 1 ? "it" : "them"}.` : "");

/** The drawing with the pictures that are where it says, or in the folder of the file it came from. */
export async function withPictures(doc: CadDocument, path: string | null): Promise<CadDocument> {
  const files = missingPictures(doc);
  if (!files.length || !path || !isTauri()) return doc;
  const { invoke } = await import("@tauri-apps/api/core");
  const found: Record<string, string> = { ...doc.pictures };
  await Promise.all(
    files.map(async (file) => {
      try {
        const bytes = await invoke<ArrayBuffer>("read_picture", { drawing: path, places: picturePlaces(file, path) });
        found[file] = (await readPicture(new Blob([bytes]))).image;
      } catch {
        // Not there, or not a picture: its box says so.
      }
    }),
  );
  return Object.keys(found).length ? { ...doc, pictures: found } : doc;
}

function choose(): Promise<File[]> {
  return new Promise((done) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = "image/*";
    input.addEventListener("change", () => done([...(input.files ?? [])]));
    input.addEventListener("cancel", () => done([]));
    input.click();
  });
}

/** File > Find Missing Pictures…: the person picks files, and each goes where the drawing wants one of its name. One undo step. */
export async function findPictures(pick: () => Promise<File[]> = choose) {
  const missing = missingPictures(useDocumentStore.getState().doc);
  if (!missing.length) return postNotice("No pictures are missing.", "info");
  const seq = useDocumentStore.getState().loadSeq;
  const picked = await pick();
  if (!picked.length) return;
  const found: Record<string, string> = {};
  const bad: string[] = [];
  for (const f of picked) {
    // With one picture to find and one picked, it is that one whatever its name.
    const files = missing.length === 1 && picked.length === 1 ? missing : wantedBy(f.name, missing);
    if (!files.length) continue;
    try {
      const { image } = await readPicture(f);
      for (const file of files) found[file] = image;
    } catch {
      bad.push(f.name);
    }
  }
  const s = useDocumentStore.getState();
  if (s.loadSeq !== seq) return; // another drawing was opened meanwhile
  const n = Object.keys(found).length;
  if (n) s.commit({ label: "Find Pictures", ops: [{ op: "docProps", before: { pictures: s.doc.pictures }, after: { pictures: { ...s.doc.pictures, ...found } } }] });
  const left = missing.filter((f) => !found[f]);
  const words = [n ? `Found ${plural(n)}.` : "", bad.length ? `Could not read ${listFiles(bad)}.` : "", left.length ? `Still missing: ${listFiles(left)}.` : ""].filter(Boolean).join(" ");
  postNotice(words, left.length || bad.length ? "error" : "info");
}
