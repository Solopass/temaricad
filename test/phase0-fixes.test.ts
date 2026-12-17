import { describe, expect, test } from "bun:test";
import { useDocumentStore } from "../src/state/useDocumentStore";
import { booleanSelection } from "../src/state/arrange";
import { type Entity } from "../src/kernel/types";

const rect = (id: string, x: number, layerId: string): Entity => ({ id, layerId, kind: "rect", center: { x, y: 0 }, width: 100, height: 100, rotation: 0, cornerRadius: 0 });

describe("Save View", () => {
  test("stores the view, replaces by name, deletes by id, and undoes", () => {
    const ds = useDocumentStore.getState();
    ds.load(ds.doc);
    ds.saveView({ id: "v1", name: "A", cx: 0, cy: 0, zoom: 1 });
    expect(useDocumentStore.getState().doc.views).toEqual([{ id: "v1", name: "A", cx: 0, cy: 0, zoom: 1 }]);
    useDocumentStore.getState().saveView({ id: "v2", name: "A", cx: 5, cy: 5, zoom: 2 });
    expect(useDocumentStore.getState().doc.views).toEqual([{ id: "v2", name: "A", cx: 5, cy: 5, zoom: 2 }]);
    useDocumentStore.getState().deleteView("v2");
    expect(useDocumentStore.getState().doc.views).toBeUndefined();
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.views?.length).toBe(1);
  });

  test("changing units keeps saved views", () => {
    const ds = useDocumentStore.getState();
    ds.load(ds.doc);
    ds.saveView({ id: "v1", name: "A", cx: 0, cy: 0, zoom: 1 });
    useDocumentStore.getState().setUnits(useDocumentStore.getState().doc.units === "mm" ? "m" : "mm");
    expect(useDocumentStore.getState().doc.views?.length).toBe(1);
  });
});

describe("empty boolean result", () => {
  test("intersect of non-overlapping shapes changes nothing", () => {
    const ds = useDocumentStore.getState();
    const doc = ds.doc;
    ds.load({ ...doc, entities: [rect("a", 0, doc.activeLayerId), rect("b", 300, doc.activeLayerId)] });
    ds.setSelection(["a", "b"]);
    expect(booleanSelection("intersect")).toBe(false);
    expect(useDocumentStore.getState().doc.entities.map((e) => e.id)).toEqual(["a", "b"]);
  });

  test("subtract of a fully covered shape changes nothing", () => {
    const ds = useDocumentStore.getState();
    const doc = ds.doc;
    const small: Entity = { ...rect("a", 0, doc.activeLayerId), width: 10, height: 10 } as Entity;
    ds.load({ ...doc, entities: [small, rect("b", 0, doc.activeLayerId)] });
    ds.setSelection(["a", "b"]);
    expect(booleanSelection("subtract")).toBe(false);
    expect(useDocumentStore.getState().doc.entities.length).toBe(2);
  });
});
