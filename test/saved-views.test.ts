import { beforeEach, describe, expect, test } from "bun:test";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { Entity, SavedView } from "../src/kernel/types";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const ds = () => useDocumentStore.getState();
const A: SavedView = { id: "v1", name: "Detail A", cx: 100, cy: 200, zoom: 2.5 };
const B: SavedView = { id: "v2", name: "Detail B", cx: -5, cy: 0, zoom: 1 };
const circle = (): Entity => ({ id: "c1", layerId: ds().doc.activeLayerId, kind: "circle", center: { x: 0, y: 0 }, r: 10 });

describe("saved views", () => {
  beforeEach(() => ds().load(newDocument()));

  test("save, undo, redo and delete a view", () => {
    ds().saveView(A);
    expect(ds().doc.views).toEqual([A]);
    ds().undo();
    expect(ds().doc.views ?? []).toEqual([]);
    ds().redo();
    expect(ds().doc.views).toEqual([A]);

    ds().saveView(B);
    ds().deleteView(A.id);
    expect(ds().doc.views).toEqual([B]);
    ds().undo();
    expect(ds().doc.views).toEqual([A, B]);
    ds().redo();
    expect(ds().doc.views).toEqual([B]);
  });

  test("saving under an existing name replaces that view; undo restores it", () => {
    ds().saveView(A);
    const again = { ...A, id: "v3", zoom: 4 };
    ds().saveView(again);
    expect(ds().doc.views).toEqual([again]);
    ds().undo();
    expect(ds().doc.views).toEqual([A]);
  });

  test("unrelated edits, and undoing them, keep the views", () => {
    ds().saveView(A);
    ds().commit({ label: "Add", ops: [{ op: "add", entity: circle(), index: 0 }] });
    ds().setUnits("mm");
    ds().setStandard("ISO");
    expect(ds().doc.views).toEqual([A]);
    ds().undo();
    ds().undo();
    ds().undo();
    expect(ds().doc.entities).toEqual([]);
    expect(ds().doc.views).toEqual([A]);
  });

  test("saving a view keeps the other document settings", () => {
    const titleBlock = { title: "Plan", drawnBy: "", date: "", scale: "", sheetNo: "1" };
    ds().load({ ...newDocument(), units: "mm", titleBlock });
    const { sheet } = ds().doc;
    ds().saveView(A);
    expect(ds().doc).toMatchObject({ units: "mm", titleBlock, sheet });
  });

  test("views survive saving and reopening a .tcad file, then further edits", () => {
    ds().saveView(A);
    ds().saveView(B);
    ds().load(parseDocument(serializeDocument(ds().doc)).doc);
    expect(ds().doc.views).toEqual([A, B]);
    ds().commit({ label: "Add", ops: [{ op: "add", entity: circle(), index: 0 }] });
    ds().deleteView(A.id);
    expect(parseDocument(serializeDocument(ds().doc)).doc.views).toEqual([B]);
    ds().deleteView(B.id);
    expect(parseDocument(serializeDocument(ds().doc)).doc.views ?? []).toEqual([]);
  });
});
