import { expect, test } from "bun:test";
import { materialOf, sizeKilos, weightText } from "../src/kernel/panelWeight";

test("rough panel weights: by the material that a name says, or none", () => {
  expect(materialOf("ACM Basalt Gray")?.kgm2).toBeCloseTo(7.6);
  expect(materialOf("Titanium", "M3 ACM")?.kgm2).toBeCloseTo(7.6);
  expect(materialOf('FUNDERMAX COLOR P1,P2 : " TAURUS OAK "')?.kgm2).toBeCloseTo(13.5);
  expect(materialOf("Phenolic 8 mm")?.words).toBe("8 mm phenolic board");
  expect(materialOf("Basalt Gray", "Titanium")).toBeNull();
  // 4' x 8' of 4 mm composite, with folds that add a tenth to the cut size.
  const m = materialOf("ACM")!;
  const size = { face: 1219.2 * 2438.4, width: 1219.2, height: 2438.4, cutWidth: 1219.2 * 1.1, cutHeight: 2438.4 };
  expect(sizeKilos(size, m)).toBeCloseTo(7.6 * 1.2192 * 2.4384 * 1.1, 3);
  expect(weightText(sizeKilos(size, m), "in")).toBe("about 55 lb");
  expect(weightText(24.8, "mm")).toBe("about 25 kg");
});

test("sizeKilos returns 0 instead of NaN or Infinity for zero-area panels", () => {
  const m = materialOf("ACM")!;
  expect(sizeKilos({ face: 0, width: 0, height: 2000, cutWidth: 0, cutHeight: 2000 }, m)).toBe(0);
  expect(sizeKilos({ face: 1000, width: 1000, height: 0, cutWidth: 1000, cutHeight: 0 }, m)).toBe(0);
});
