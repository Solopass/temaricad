// The Agent panel's log: events from the agent program become lines.
import { describe, expect, test } from "bun:test";
import { useAgentBridge } from "../src/agent/bridgeClient";
import { EMPTY_RUN, applyEvent, describeArgs, useAgentRun, type Entry, type RunView } from "../src/agent/agentRun";

const run = (events: unknown[], from: RunView = EMPTY_RUN) => events.reduce<RunView>((v, e) => applyEvent(v, e), from);
const kinds = (v: RunView) => v.entries.map((e) => e.kind);
const textOf = (e: Entry | undefined) => (e && e.kind !== "step" ? e.text : null);

describe("agent panel log", () => {
  test("a whole run: thinking, a step, the check and the cleaned-up answer", () => {
    const v = run([
      { type: "start", model: "m", resumed: false },
      { type: "turn", n: 1, max: 40 },
      { type: "think", text: "Holes " },
      { type: "think", text: "at 12" },
      { type: "preparing", tool: "add_shapes" },
      { type: "call", id: "a", tool: "add_shapes", args: "{}" },
      { type: "result", id: "a", tool: "add_shapes", text: "ok", error: false },
      { type: "text", text: "Drew it." },
      { type: "check" },
      { type: "text", text: "All done. ![x](y)" },
      { type: "done", text: "All done.", stopped: "done" },
    ]);
    expect(kinds(v)).toEqual(["think", "step", "text", "info", "text"]);
    expect(textOf(v.entries[0])).toBe("Holes at 12");
    expect(v.entries[1]).toMatchObject({ state: "ok", result: "ok" });
    expect(textOf(v.entries[4])).toBe("All done.");
    expect(v).toMatchObject({ canResume: true, turn: 1, maxTurns: 40, ended: true });
    const end = run([{ type: "exit", code: 0, log: "noise" }], v);
    expect(end.phase).toBe("idle");
    expect(end.entries.length).toBe(5);
  });

  test("two calls with the same id each get their own result", () => {
    const call = { type: "call", id: "a", tool: "t", args: "{}" };
    const v = run([call, { type: "result", id: "a", text: "1", error: false }, call, { type: "result", id: "a", text: "2", error: true }]);
    expect(v.entries.map((e) => e.kind === "step" && [e.result, e.state])).toEqual([["1", "ok"], ["2", "failed"]]);
  });

  test("stopping ends open steps, and late events don't hide that it is stopping", () => {
    let v = run([{ type: "start" }, { type: "call", id: "a", tool: "t", args: "{}" }]);
    v = run([{ type: "turn", n: 2, max: 40 }], { ...v, phase: "stopping" });
    expect(v.phase).toBe("stopping");
    const said = run([{ type: "stopped" }, { type: "exit", code: 0 }], v);
    expect(said.entries[0]).toMatchObject({ state: "stopped" });
    expect(kinds(said)).toEqual(["step", "info"]);
    expect(kinds(run([{ type: "exit", code: 1, log: "killed" }], v))).toEqual(["step", "info"]); // forced: not an error
  });

  test("a program that dies says so, with its last output", () => {
    const v = run([{ type: "exit", code: 3, log: "No module named x" }]);
    expect(v).toMatchObject({ phase: "idle", canResume: false });
    expect(textOf(v.entries[0])).toBe("The agent program ended unexpectedly (code 3).\nNo module named x");
    expect(kinds(run([{ type: "error", text: "No AI" }, { type: "exit", code: 2, log: "trace" }]))).toEqual(["error"]);
  });

  test("odd events are ignored", () => {
    expect(run([{ type: "new-thing" }, { type: "result", id: "zz" }, null, { type: "text", text: "\n" }]).entries).toEqual([]);
  });

  test("the log stays bounded", () => {
    expect(run(Array.from({ length: 700 }, () => ({ type: "check" }))).entries.length).toBe(600);
  });

  test("steps are described in a few words", () => {
    expect(describeArgs('{"shapes":[1,2],"path":"a.tcad","scale":2}')).toBe("2 shapes, a.tcad, scale 2");
    expect(describeArgs('{"shapes":[1]}')).toBe("1 shape");
    expect(describeArgs('{"sh')).toBe("");
    expect(describeArgs(JSON.stringify({ text: "x".repeat(200) })).length).toBe(90);
  });
});

test("only the panel's own runs work without asking, and the checkbox counts mid-run", () => {
  const unattended = () => useAgentBridge.getState().unattendedRun === "t1";
  useAgentRun.getState().setAuto(true);
  expect(unattended()).toBe(false); // no run: another program on the bridge still has to ask
  useAgentRun.setState({ phase: "working", runToken: "t1" });
  expect(unattended()).toBe(true);
  useAgentRun.getState().setAuto(false);
  expect(unattended()).toBe(false);
  useAgentRun.getState().setAuto(true);
  useAgentRun.setState({ phase: "idle" });
  expect(unattended()).toBe(false);
  useAgentRun.getState().setAuto(false);
});
