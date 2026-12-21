// The agent's status line: what it says, for how long, and the badge that shows it.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
installDom();
afterAll(uninstallDom);

const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { AGENT_TOOLS } = await import("../src/agent/toolDefs");
const { agentStatus, describeStep, elapsed } = await import("../src/agent/agentStatus");
const { EMPTY_RUN, timed, useAgentRun } = await import("../src/agent/agentRun");
const { useAgentBridge } = await import("../src/agent/bridgeClient");
const { AgentBridgePanel } = await import("../src/components/AgentBridgePanel");

const OFF = { enabled: false, status: "off" as const, steps: [], asking: false };
const ON = { ...OFF, enabled: true, status: "connected" as const };
const started = { ...EMPTY_RUN, phase: "working" as const, doing: "starting", startedAt: 0, doingAt: 0, heardAt: 0 };
type Timed = Parameters<typeof timed>[0];
const play = (events: [number, unknown][], from: Timed = started) => events.reduce((v, [t, e]) => timed(v, e, t), from);
const step = (over: object) => ({ id: "c1", text: "drawing 2 shapes", state: "ok" as const, error: "", at: 0, endedAt: 1000, ...over });

describe("status line", () => {
  test("every tool has its own words", () => {
    for (const t of AGENT_TOOLS) for (const args of [undefined, {}, { ids: 3, changes: [null], shapes: "x" }]) {
      const s = describeStep(t.name, args);
      expect(s).not.toContain("_");
      expect(s).not.toBe(t.name.replaceAll("_", " "));
      expect(s).not.toContain("undefined");
    }
    expect(describeStep("add_shapes", { shapes: [1, 2] })).toBe("drawing 2 shapes");
    expect(describeStep("set_style", { changes: [{ ids: ["a"] }, { ids: ["b", "c"] }] })).toBe("styling 3 objects");
    expect(describeStep("save_drawing", { path: "plate.tcad" })).toBe("saving plate.tcad");
    expect(describeStep("constructor")).toBe("constructor");
    expect(describeStep("new_tool")).toBe("new tool");
  });

  test("times", () => {
    expect([0, 59_999, 61_000, 3_720_000, -5].map(elapsed)).toEqual(["0s", "59s", "1m 1s", "1h 2m", "0s"]);
  });

  test("a slow first answer says the model may be loading; later waits don't", () => {
    const v = play([[1000, { type: "start" }], [1000, { type: "turn", n: 1, max: 40 }]]);
    expect(agentStatus(v, ON, 2000)).toMatchObject({ text: "waiting for the model", time: "", progress: "step 1 of 40" });
    expect(agentStatus(v, ON, 41_000)).toMatchObject({ text: "waiting for the model (it may still be loading)", time: "40s", tone: "waiting" });
    const later = play([[42_000, { type: "think", text: "Hm" }], [43_000, { type: "turn", n: 2, max: 40 }]], v);
    expect(agentStatus(later, ON, 60_000)).toMatchObject({ text: "waiting for the model", time: "17s" });
  });

  test("the program can say what it is busy with", () => {
    const v = play([[0, { type: "start" }], [500, { type: "status", text: "loading the model" }], [600, { type: "status" }]]);
    expect(agentStatus(v, ON, 4500)).toMatchObject({ text: "loading the model", time: "4s" });
  });

  test("thinking counts from its start, and says when it has gone quiet", () => {
    const v = play([[0, { type: "think", text: "a" }], [15_000, { type: "think", text: "b" }]]);
    expect(agentStatus(v, ON, 20_000)).toMatchObject({ text: "thinking", time: "20s", tone: "busy" });
    expect(agentStatus(v, ON, 45_000)).toMatchObject({ text: "thinking, but quiet", time: "30s" });
  });

  test("a step is described, and a question for the user comes first", () => {
    const v = play([[0, { type: "call", id: "a", tool: "add_walls", args: '{"walls":[1,2,3]}' }]]);
    expect(agentStatus(v, ON, 1000)?.text).toBe("drawing 3 walls");
    expect(agentStatus(v, { ...ON, asking: true }, 1000)).toMatchObject({ text: "waiting for you: Allow or Deny", tone: "attention" });
  });

  test("an agent from outside shows its last step", () => {
    const idle = { ...started, phase: "idle" as const };
    expect(agentStatus(idle, OFF, 0)).toBeNull();
    expect(agentStatus(idle, { ...ON, status: "waiting" }, 0)?.text).toBe("not connected yet");
    expect(agentStatus(idle, ON, 0)?.text).toBe("connected, no steps yet");
    expect(agentStatus(idle, { ...ON, steps: [step({})] }, 13_000)).toMatchObject({ text: "last step: drawing 2 shapes", time: "12s ago" });
    expect(agentStatus(idle, { ...ON, steps: [step({ state: "failed" })] }, 1000)).toMatchObject({ text: "last step failed: drawing 2 shapes", tone: "attention" });
    expect(agentStatus(idle, { ...ON, steps: [step({ state: "running" })] }, 5000)).toMatchObject({ text: "drawing 2 shapes", time: "5s" });
  });

  test("how a run ended", () => {
    const end = (...evs: object[]) => play([...evs, { type: "exit", code: 0 }].map((e) => [0, e])).outcome;
    expect(end({ type: "done", stopped: "done" })).toBe("finished");
    expect(end({ type: "done", stopped: "max_steps" })).toBe("ran out of steps");
    expect(end({ type: "error", text: "x" })).toBe("failed");
    expect(end({ type: "stopped" })).toBe("stopped");
    expect(end()).toBe("failed"); // died without a word
  });
});

describe("badge", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let host: HTMLElement;
  const RealWS = globalThis.WebSocket;
  let sock: { onopen?(): void; onmessage?(e: { data: string }): void; sent: any[] };
  beforeAll(() => {
    globalThis.WebSocket = class {
      static OPEN = 1;
      readyState = 1;
      sent: any[] = [];
      constructor() {
        sock = this as never;
      }
      send(s: string) {
        this.sent.push(JSON.parse(s));
      }
      close() {}
    } as never;
  });
  afterAll(() => {
    globalThis.WebSocket = RealWS;
  });
  afterEach(async () => {
    await act(async () => {
      useAgentBridge.getState().setEnabled(false);
      useAgentRun.setState({ ...EMPTY_RUN });
      root?.unmount();
    });
    host.remove();
  });
  const show = async (panelOpen = false) => {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(createElement(AgentBridgePanel, { panelOpen })));
  };
  const click = (label: string) =>
    act(async () => {
      const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.includes(label));
      if (!b) throw new Error(`no button ${label} in ${host.textContent}`);
      b.click();
    });

  test("real calls fill the list, the bridge's own follow-ups don't, and opening it doesn't turn the bridge off", async () => {
    await show();
    expect(host.textContent).toBe("");
    await act(async () => {
      useAgentBridge.getState().setEnabled(true);
      sock.onopen!();
    });
    expect(host.querySelector("button")!.textContent).toBe("Agent: connected, no steps yet");
    expect(host.querySelector("button [role=status]")).toBeNull(); // it would take the button's name away
    const call = (id: string, name: string, args: object) => sock.onmessage!({ data: JSON.stringify({ type: "call", id, name, args }) });
    await act(async () => {
      call("c1", "get_drawing_info", {});
      call("c2", "_mark_done", { token: "x" });
      call("c3", "add_shapes", { shapes: [] });
      await Bun.sleep(5);
    });
    expect(useAgentBridge.getState()).toMatchObject({ calls: 2 });
    expect(useAgentBridge.getState().steps.map((s) => s.state)).toEqual(["ok", "failed"]);
    expect(host.textContent).toContain("last step failed: drawing shapes");
    await click("Agent:");
    expect(useAgentBridge.getState().enabled).toBe(true);
    expect(host.querySelectorAll("li").length).toBe(2);
    expect(host.textContent).toContain("'shapes' must be an array");
    await click("Turn Off Bridge");
    expect(host.textContent).toBe("");
  });

  test("with the panel hidden the badge says how the run ended, until it is dismissed", async () => {
    await show();
    await act(async () => useAgentRun.setState({ outcome: "finished" }));
    expect(host.textContent).toContain("Agent: finished");
    await click("Agent:");
    await click("Dismiss");
    expect(host.textContent).toBe("");
  });

  test("with the panel open the end of a run leaves no badge", async () => {
    await show(true);
    await act(async () => useAgentRun.setState({ outcome: "finished" }));
    expect(host.textContent).toBe("");
    expect(useAgentRun.getState().outcome).toBe("");
  });
});
