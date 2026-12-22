import { expect, test } from "bun:test";
import { highlightFrame, highlightSteps, highlighted } from "../src/agent/highlight";
import type { Entity } from "../src/kernel/types";

const line = (id: string) => ({ kind: "line", id, layerId: "l", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } }) as Entity;

test("added and changed objects are marked, then fade, and the canvas is only redrawn when that shows", () => {
  highlightSteps([{ label: "Agent: x", ops: [{ op: "add", entity: line("a"), index: 0 }, { op: "replace", before: line("b"), after: line("b") }, { op: "remove", entity: line("c"), index: 0 }] }], 0);
  expect([...highlighted(100)]).toEqual([["a", 1], ["b", 1]]);
  expect(highlightFrame(100)).toBe(highlightFrame(2400));
  // A newer step keeps its object marked while the older ones fade.
  highlightSteps([{ label: "Agent: y", ops: [{ op: "replace", before: line("a"), after: line("a") }] }], 2000);
  const mid = highlighted(3000);
  expect(mid.get("a")).toBe(1);
  expect(mid.get("b")).toBeCloseTo(0.5);
  expect(highlightFrame(3000)).not.toBe("");
  expect(highlightFrame(6000)).toBe("");
  expect(highlighted(6000).size).toBe(0);
});

test("a step that changes no objects marks nothing", () => {
  highlightSteps([{ label: "Agent: set layer", ops: [{ op: "activeLayer", before: "a", after: "b" }] }], 0);
  expect(highlightFrame(1)).toBe("");
});
