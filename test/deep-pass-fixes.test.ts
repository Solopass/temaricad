import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { withDependents } from "../src/state/dependents";
import { newDocument as blankDoc } from "../src/state/useDocumentStore";
import type { DimensionEntity, Entity } from "../src/kernel/types";
import { translation } from "../src/kernel/transform";

const code = (e: ReturnType<typeof execute>) => (e.ok ? "ok" : e.error.code);

describe("draw.add reference validation", () => {
  const fresh = () => new Session(newDocument());
  test("rejects a dimension ref to an unknown entity", () => {
    const s = fresh();
    const dim = { kind: "dimension", dimKind: "linear", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], refs: [null, { entityId: "ghost", handle: "a" }], linePoint: { x: 0, y: 5 } };
    expect(code(execute(s, "draw.add", { entity: dim }))).toBe("bad_args");
  });
  test("rejects an unknown symbol and an unknown wall-opening symbol", () => {
    const s = fresh();
    const sym = { kind: "symbol", symbolId: "nope", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 };
    expect(code(execute(s, "draw.add", { entity: sym }))).toBe("bad_args");
    const wall = { kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: 10, openings: [{ id: "o", at: 50, width: 10, symbolId: "nope" }] };
    expect(code(execute(s, "draw.add", { entity: wall }))).toBe("bad_args");
  });
  test("drops an empty groups list", () => {
    const s = fresh();
    const r = execute(s, "draw.add", { entity: { kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, groups: [] } });
    expect(r.ok).toBe(true);
    expect(s.doc.entities.every((e) => e.groups === undefined)).toBe(true);
  });
});

describe("withDependents single-ref transform", () => {
  test("a dimension attached by one ref follows the transform with its dimension line", () => {
    const doc = blankDoc();
    const line: Entity = { id: "l", layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
    const dim = { id: "d", layerId: "layer-1", kind: "dimension", dimKind: "linear", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], refs: [null, { entityId: "l", handle: "b" }], linePoint: { x: 0, y: 5 } } as unknown as DimensionEntity;
    const d2 = { ...doc, entities: [line, dim] };
    const t = translation(0, 100);
    const after: Entity = { ...line, a: { x: 0, y: 100 }, b: { x: 10, y: 100 } };
    const p = withDependents(d2, { label: "Move", ops: [{ op: "replace", before: line, after, transform: t }] } as never);
    const rep = p.ops.find((o) => o.op === "replace" && o.after.id === "d") as { after: DimensionEntity } | undefined;
    expect(rep?.after.linePoint).toEqual({ x: 0, y: 105 });
  });
});
