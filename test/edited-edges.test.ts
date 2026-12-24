// Odd values in imported dimension styles, and an emptied sheet number.
import { expect, test } from "bun:test";
import { dimLookFrom } from "../src/io/dxfDimStyle";
import { setTitleBlock } from "../src/state/titleBlockChange";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const look = (vars: [number, string][], blockName: (h: string) => string | undefined = () => undefined) =>
  dimLookFrom(new Map(vars), { mmPerUnit: 1, annotationScale: 1, blockName })!;

test("a negative dimension scale counts as none", () => {
  expect(look([[140, "2.5"], [40, "-1"]])).toEqual(look([[140, "2.5"], [40, "1"]]));
});

test("a negative factor for second units doesn't turn the number negative", () => {
  expect(look([[170, "1"], [143, "-25.4"]]).number?.alt?.per).toBeCloseTo(25.4);
});

test("an arrow block that is missing falls back to the one given by name", () => {
  expect(look([[342, "FF"], [5, "_OBLIQUE"]]).arrow).toBe("tick");
  expect(look([[342, "FF"], [5, "_OBLIQUE"]], () => "_DOT").arrow).toBe("dot");
});

test("an emptied sheet number is 1, and leaves no undo step when it already was", () => {
  const s = () => useDocumentStore.getState();
  const block = { title: "A", drawnBy: "", date: "", scale: "", sheetNo: "" };
  s().load(newDocument());
  setTitleBlock(block);
  expect(s().doc.titleBlock?.sheetNo).toBe("1");
  const { version } = s();
  setTitleBlock(block);
  expect(s().version).toBe(version);
});
