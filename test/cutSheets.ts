// An invented wall of oak panels with two gray ones above, and a color key.
import { Sheet } from "./sheets";

export const OAK = "0.55 0.35 0.2";
export const GRAY = "0.6 0.64 0.68";
export const inch = (mm: number) => +(mm / 25.4).toFixed(2);

/** Three rows of four panels 48" x 24" and a cut one, 1/2" joints. The one at the top right of the whole ones is notched. */
export function cutSheet(scale = 48): Sheet {
  const s = new Sheet(scale);
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 5; col++) {
      const [x, y, w] = [col * 48.5, row * 24.5, col === 4 ? 30 : 48];
      if (row === 2 && col === 3) s.fill([[x, y], [x + 48, y], [x + 48, y + 16], [x + 38, y + 16], [x + 38, y + 24], [x, y + 24]], OAK);
      else s.board(x, y, w, 24, OAK);
      if (row === 0) s.dim(x, x + w, -14, `${w}"`);
      if (col === 0) s.dim(y, y + 24, -14, '24"', true);
    }
  s.board(0, 100, 60, 36, GRAY).board(60.5, 100, 60, 36, GRAY).dim(0, 60, 148, '60"').dim(60.5, 120.5, 148, '60"').dim(100, 136, -14, '36"', true);
  for (const [i, [rgb, name]] of ([[OAK, "PANEL COLOR A: OAK"], [GRAY, "PANEL COLOR B: SLATE GRAY"]] as const).entries()) s.board(700, 400 - i * 20, 20, 12, rgb).text([726 + (name.length * 0.3 * 7 * scale) / 72, 406 - i * 20], name);
  return s.text([200, -40], `SCALE: 1/4" = 1'-0"`);
}
