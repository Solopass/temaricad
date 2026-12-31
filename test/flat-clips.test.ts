// Holes for mounting clips in the folded edges of panels that are drawn as they are cut.
import { expect, test } from "bun:test";
import { unzipSync, strFromU8 } from "fflate";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { clipSpots } from "../src/state/flatClips";
import { flatPieces } from "../src/state/flatPiece";
import { drawnParts, partFiles } from "../src/state/panelParts";
import { newDocument } from "../src/state/useDocumentStore";

const drawn = (args: object) => {
  const s = new Session({ ...newDocument(), units: "mm" });
  const r = execute(s, "draw.foldedPanel", { panel: "P-1", ...Object.fromEntries(Object.entries({ width: 1000, height: 600, ...args }).map(([k, v]) => [k, `${v}mm`])) });
  if (!r.ok) throw new Error(r.error.message);
  return s;
};
const rule = { d: 6, spacing: 400, corner: 50 };
const spotsOf = (args: object, how = rule) => clipSpots(flatPieces(drawn(args).doc)[0], how);
const rounded = (list: { x: number; y: number }[]) => list.map((p) => [Math.round(p.x), Math.round(p.y)]);

test("each folded side gets holes in the middle of its edge, from the corners and not too far apart", () => {
  const { spots, missed } = spotsOf({ fold: 30 });
  expect(missed).toBe(false);
  const all = rounded(spots);
  // The blank is 1060 x 660: folds at 30 and 1030, 30 and 630. The top and bottom edges stop 4 short of each corner.
  expect(all.filter(([x]) => x === 15)).toEqual([[15, 80], [15, 330], [15, 580]]);
  expect(all.filter(([x]) => x === 1045)).toHaveLength(3);
  expect(all.filter(([, y]) => y === 15).map(([x]) => x)).toEqual([84, 381, 679, 976]);
  expect(all.filter(([, y]) => y === 645)).toHaveLength(4);
  expect(all).toHaveLength(14);
});

test("with a second fold the holes stay in the edge next to the face, and what a fold takes off changes nothing", () => {
  const { spots } = spotsOf({ fold: 30, second: 20 });
  // Sheet edge, second fold at 20, face fold at 50.
  expect(rounded(spots).filter(([x]) => x === 35).length).toBeGreaterThan(1);
  expect(spotsOf({ fold: 30, bend: 2 }).spots).toHaveLength(14);
});

test("only sides that fold get holes, and an edge too narrow is said", () => {
  const one = spotsOf({ fold: 0, left: 30 });
  expect(one.spots).toHaveLength(3);
  expect(one.missed).toBe(false);
  const narrow = spotsOf({ fold: 6 });
  expect(narrow.spots).toHaveLength(0);
  expect(narrow.missed).toBe(true);
  expect(spotsOf({ fold: 0 })).toEqual({ spots: [], missed: false });
});

test("the cutting file has them on their own layer, and the notes say they are not engineered", () => {
  const s = drawn({ fold: 30 });
  const set = partFiles(s.doc, drawnParts(s.doc), { clips: rule });
  const zip = unzipSync(set.zip);
  const dxf = strFromU8(zip[set.files[0].name]);
  expect(dxf).toContain("CLIP_HOLE");
  expect(set.check.join("\n")).toContain("not an engineered fastening");
  const without = partFiles(s.doc, drawnParts(s.doc));
  expect(strFromU8(unzipSync(without.zip)[without.files[0].name])).not.toContain("CLIP_HOLE");
});
