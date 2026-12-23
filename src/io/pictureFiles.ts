// Which picture files a drawing needs, and where to look for them.
import { type PictureEntity, baseName } from "../kernel/picture";
import type { CadDocument } from "../kernel/types";

export const PICTURE_TYPES = ["png", "jpg", "jpeg", "bmp", "gif", "webp"];

/** The files of the drawing's pictures, each once, on sheets and in blocks too. */
export function pictureFiles(doc: CadDocument): string[] {
  const all = [...doc.entities, ...doc.symbols.flatMap((s) => s.entities), ...(doc.layouts ?? []).flatMap((l) => l.entities ?? [])];
  return [...new Set(all.flatMap((e) => (e.kind === "polygon" && e.picture && !e.picture.note && !e.picture.off && e.picture.file ? [(e as PictureEntity).picture.file] : [])))];
}
export const missingPictures = (doc: CadDocument): string[] => pictureFiles(doc).filter((f) => !doc.pictures?.[f]);

const ROOTED = /^(?:[A-Za-z]:)?[\\/]/;
/** A name on another computer. Looking there would send this person's sign-in to whoever wrote the drawing. */
const REMOTE = /^(?:[\\/]{2}|[A-Za-z][A-Za-z0-9+.-]+:)/;

/** Where a picture may be: as the drawing says, from the drawing's folder, then by its name alone in that folder. */
export function picturePlaces(file: string, drawing: string): string[] {
  const at = Math.max(drawing.lastIndexOf("/"), drawing.lastIndexOf("\\"));
  const folder = at < 0 ? "" : drawing.slice(0, at + 1);
  const sep = folder.includes("\\") ? "\\" : "/";
  const local = sep === "/" ? file.replace(/\\/g, "/") : file;
  const beside = `${folder}${baseName(file)}`;
  if (REMOTE.test(file) || /^[A-Za-z]:(?![\\/])/.test(file)) return [beside];
  return [...new Set([ROOTED.test(file) ? local : `${folder}${local}`, beside])];
}

/** The picture a chosen file stands for: the one with its name. */
export const wantedBy = (name: string, files: string[]): string[] => files.filter((f) => baseName(f).toLowerCase() === name.toLowerCase());

/** "logo.png, map.jpg and 3 more" */
export function listFiles(files: string[]): string {
  const names = [...new Set(files.map(baseName))];
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
}
