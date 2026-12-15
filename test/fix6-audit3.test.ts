import { describe, expect, test } from "bun:test";
import { newDocument, NEVER_SAVED, UNDO_LIMIT, commitPatch, initialSessionState, isDirtyState, undoPatch } from "../src/api/session";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { importLibraryOps } from "../src/state/symbols";
import { rememberRecent } from "../src/state/recentFiles";
import { formatLength, parseLength } from "../src/kernel/units";
import { splitAt, trimAt } from "../src/kernel/booleanOps";
import { addPatch } from "../src/state/ops";
import { useDocumentStore } from "../src/state/useDocumentStore";
import { ParseError } from "../src/kernel/units";
import { clearRecovery, readRecovery, writeRecovery } from "../src/io/recovery";

const line = (id: string) => ({ id, layerId: "layer-1", kind: "line" as const, a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });

describe("audit 3 fixes", () => {
  test("capped undo stack keeps the drawing dirty after undoing back", () => {
    let s = initialSessionState();
    for (let i = 0; i < UNDO_LIMIT + 3; i++) s = { ...s, ...commitPatch(s, addPatch(s.doc, "x", [line(`l${i}`)])) } as typeof s;
    expect(s.savedTop).toBe(NEVER_SAVED);
    while (s.undoStack.length) s = { ...s, ...undoPatch(s) } as typeof s;
    expect(isDirtyState(s)).toBe(true);
  });

  test("markSaved with an earlier top leaves later edits dirty", () => {
    const st = useDocumentStore.getState();
    st.load(newDocument());
    const top = useDocumentStore.getState().undoStack.at(-1) ?? null;
    useDocumentStore.getState().commit(addPatch(useDocumentStore.getState().doc, "a", [line("m1")]));
    useDocumentStore.getState().markSaved({ name: "x.tcad" }, top);
    expect(useDocumentStore.getState().isDirty()).toBe(true);
    useDocumentStore.getState().markSaved({ name: "x.tcad" });
    expect(useDocumentStore.getState().isDirty()).toBe(false);
  });

  test("load drops duplicate ids and non-string textOverride", () => {
    const doc = newDocument();
    doc.entities = [line("a"), line("a")];
    doc.layers = [...doc.layers, { ...doc.layers[0] }];
    const r = parseDocument(serializeDocument(doc));
    expect(r.doc.entities.length).toBe(1);
    expect(r.doc.layers.length).toBe(1);
    expect(r.warnings.length).toBe(2);
    const raw = JSON.parse(serializeDocument(newDocument()));
    raw.document.entities = [{ id: "d", layerId: "layer-1", kind: "dimension", dimType: "aligned", refs: [], points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], linePoint: { x: 0, y: 1 }, textOverride: 5 }];
    const d = parseDocument(JSON.stringify(raw)).doc.entities[0] as { textOverride?: unknown };
    expect(d.textOverride).toBeUndefined();
  });

  test(".tcsym import validates entities, origin and name", () => {
    const sym = (o: object) => JSON.stringify({ format: "tcsym", symbols: [{ id: "s", name: "S", origin: { x: 0, y: 0 }, entities: [], ...o }] });
    expect(() => importLibraryOps(newDocument(), sym({}))).not.toThrow();
    expect(() => importLibraryOps(newDocument(), sym({ name: "" }))).toThrow();
    expect(() => importLibraryOps(newDocument(), sym({ origin: { x: "a", y: 0 } }))).toThrow();
    expect(() => importLibraryOps(newDocument(), sym({ entities: [{ id: "q", kind: "circle" }] }))).toThrow();
  });

  test("trim/split refuse polylines with holes", () => {
    const sq = (o: number, k: number) => [{ x: o, y: o }, { x: o + k, y: o }, { x: o + k, y: o + k }, { x: o, y: o + k }];
    const poly = { id: "p", layerId: "layer-1", kind: "polyline" as const, closed: true, points: sq(0, 10), holes: [sq(2, 3)] };
    expect(splitAt(poly, { x: 5, y: 0 }, () => "n")).toBeNull();
    expect(trimAt(poly, { x: 5, y: 0 }, [line("c")], () => "n")).toBeNull();
  });

  test("recent files: an oversize save still evicts the stale copy", () => {
    const old = { name: "a.tcad", savedAt: "t", text: "{}" };
    const out = rememberRecent([old], { name: "a.tcad", savedAt: "t2", text: "x".repeat(500_000) });
    expect(out.length).toBe(0);
  });

  test("clearRecovery is ordered after a pending write", async () => {
    const p = writeRecovery({ savedAt: "t", fileName: "f", text: "{}" });
    const c = clearRecovery();
    await Promise.all([p, c]);
    expect(await readRecovery()).toBeNull();
  });

  test("units: no negative zero, deep nesting is a ParseError", () => {
    expect(formatLength(-0.0001, "mm")).toBe("0.00 mm");
    expect(formatLength(-5, "mm")).toBe("-5.00 mm");
    let err: unknown;
    try {
      parseLength("(".repeat(50000) + "1" + ")".repeat(50000), "mm");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ParseError);
  });
});
