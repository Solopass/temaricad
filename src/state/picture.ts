// The picture behind the drawing: opening its window and reading a picture file.
import { imageSize } from "../kernel/underlay";

/** Shows the window for the picture behind the drawing; with a 3D view selected, it can be matched to the picture. */
export function openPicture() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "picture.open" }));
}

/** Longest side kept, so that a photo doesn't make the drawing file huge. */
const LONGEST = 2400;

const dataUrl = (file: Blob) =>
  new Promise<string>((done, bad) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result));
    r.onerror = () => bad(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });

/** A chosen file as a PNG or JPEG of a sensible size. Throws with what is wrong. */
export async function readPicture(file: Blob): Promise<{ image: string; w: number; h: number }> {
  const url = await dataUrl(file);
  const size = imageSize(url);
  if (size && Math.max(size.w, size.h) <= LONGEST && file.size < 1_500_000) return { image: url, ...size };
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {
    throw new Error("That is not a picture this program can read. Use a PNG or JPEG.");
  });
  const k = Math.min(1, LONGEST / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [Math.round(img.naturalWidth * k), Math.round(img.naturalHeight * k)];
  const ctx = canvas.getContext("2d")!;
  // JPEG has no see-through parts: they become white paper.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { image: canvas.toDataURL("image/jpeg", 0.88), w: canvas.width, h: canvas.height };
}
