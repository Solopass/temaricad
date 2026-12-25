// `bun run replay` plays logged calls again. The ids of the log are gone by then, so they have to follow the new answers.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CASES } from "../bench/replay/cases";
import { readLog, withIds } from "../bench/replay/log";

const call = (id: string, tool: string, args: unknown) => JSON.stringify({ type: "call", id, tool, args: JSON.stringify(args) });
const result = (id: string, answer: unknown, error = false) => JSON.stringify({ type: "result", id, text: error ? answer : JSON.stringify(answer), error });

describe("the log of a test run", () => {
  const steps = readLog([
    JSON.stringify({ type: "start" }),
    call("a", "add_shapes", { shapes: [] }), result("a", { added: [{ id: "emy2mu5ib1ve3t", kind: "polyline" }] }),
    call("b", "delete_entities", { ids: ["emy2mu5ib1ve3t", "window"] }), result("b", "No entity", true),
    "", "{cut off",
  ].join("\n"));

  test("an id becomes the place it came from, a name stays", () => {
    expect(steps).toEqual([{ tool: "add_shapes", args: { shapes: [] } }, { tool: "delete_entities", args: { ids: ["@0.added.0.id", "window"] }, refused: true }]);
  });

  test("today's id takes its place, and without one the call can't be made", () => {
    expect(withIds(steps[1].args, [{ added: [{ id: "enew" }] }])).toEqual({ ids: ["enew", "window"] });
    expect(withIds(steps[1].args, [undefined])).toBeNull();
  });
});

test("every case has its calls, and no calls are left over", () => {
  const dir = join(import.meta.dir, "../bench/replay/cases");
  for (const c of CASES) expect(existsSync(join(dir, `${c.name}.json`)), c.name).toBe(true);
  expect(readdirSync(dir)).toHaveLength(CASES.length);
  expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
});
