// Instructions first: an AI writes the steps, the user checks them, the local agent draws them.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
installDom();
afterAll(uninstallDom);

const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { EMPTY_RUN, useAgentRun, writtenPlan } = await import("../src/agent/agentRun");
const { describeDrawing, offerInstructions, useAgentPlan } = await import("../src/agent/agentPlan");
const { WRITING_RULES, cleanInstructions, fitsRequest, runPrompt } = await import("../src/agent/instructions");
const { useAgentBridge } = await import("../src/agent/bridgeClient");
const { runAgentTool } = await import("../src/agent/tools");
const { execute } = await import("../src/api/commands");
const { setHost } = await import("../src/api/host");
const { storeSession } = await import("../src/state/storeSession");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { AgentPanel } = await import("../src/components/AgentPanel");

// A stand-in for the desktop side: remembers what was started and lets a test send events back.
let started: Record<string, any>[] = [];
let refuse: string | null = null;
let emit: (ev: object) => void = () => {};
const RealWS = globalThis.WebSocket;
beforeEach(() => {
  started = [];
  refuse = null;
  useDocumentStore.getState().load(newDocument());
  globalThis.WebSocket = class { static OPEN = 1; readyState = 0; close() {} } as never;
  const callbacks = new Map<number, (m: unknown) => void>();
  (window as any).__TAURI_INTERNALS__ = {
    transformCallback: (cb: (m: unknown) => void) => (callbacks.set(callbacks.size + 1, cb), callbacks.size),
    invoke: async (cmd: string, args: any) => {
      if (cmd === "agent_problem") return null;
      if (cmd !== "agent_start") return;
      if (refuse) throw refuse;
      started.push(args);
      let index = 0;
      emit = (ev) => callbacks.get(args.onEvent.id)!({ message: JSON.stringify(ev), index: index++ });
    },
  };
});

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;
afterEach(async () => {
  await act(async () => {
    root?.unmount();
    useAgentPlan.getState().close();
    useAgentPlan.getState().setOn(false);
    useAgentPlan.getState().setWriter("web");
    useAgentRun.setState({ ...EMPTY_RUN, writing: false, problem: null });
    useAgentBridge.getState().setEnabled(false);
  });
  root = null;
  host?.remove();
  delete (window as any).__TAURI_INTERNALS__;
  globalThis.WebSocket = RealWS;
});
const show = async () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(AgentPanel, { onClose() {} })));
};
const click = (label: string) =>
  act(async () => {
    const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
    if (!b || b.disabled) throw new Error(`can't press ${label}`);
    b.click();
    await Bun.sleep(5);
  });
const type = (label: string, value: string) =>
  act(async () => {
    const el = host.querySelector(`[aria-label="${label}"]:is(input, textarea)`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const say = (...evs: object[]) =>
  act(async () => {
    for (const e of evs) emit(e);
    await Bun.sleep(1);
  });

describe("the panel", () => {
  test("web AI: the request opens a card, and only Start runs the agent, with the checked text", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (copied = t) } });
    useAgentPlan.getState().setOn(true);
    await show();
    await type("Message to the agent", "a garden shed");
    await click("Next");
    expect(started).toEqual([]);
    await click("Copy Prompt");
    expect(copied).toContain("a garden shed");
    expect(copied).toContain("millimetres");
    expect(copied).toContain("It is empty.");
    await type("Instructions", "1. Draw a wall.");
    await click("Start Agent");
    expect(started.length).toBe(1);
    expect(started[0]).toMatchObject({ mode: "draw", resume: false });
    expect(started[0].prompt).toBe(runPrompt("a garden shed", "1. Draw a wall."));
    expect(useAgentPlan.getState().plan).toBeNull();
    expect(host.querySelector(".agent-you")!.textContent).toBe("> a garden shed"); // not the whole prompt
    expect(useAgentRun.getState().entries.map((e) => e.kind)).toEqual(["you", "plan"]);
    // The next plain message carries on that conversation.
    await say({ type: "start" }, { type: "done", text: "Drawn." }, { type: "exit", code: 0 });
    await act(async () => void (await useAgentRun.getState().send("make it red")));
    expect(started[1]).toMatchObject({ prompt: "make it red", resume: true, mode: "draw" });
  });

  test("instructions survive a run that could not start", async () => {
    refuse = "The agent is already working.";
    await show();
    await act(async () => useAgentPlan.getState().show({ task: "x", from: "web", text: "1. y" }));
    await click("Start Agent");
    expect(useAgentPlan.getState().plan?.text).toBe("1. y");
    expect(useAgentRun.getState().phase).toBe("idle");
  });

  test("local model: it writes without drawing, and its text waits for a check", async () => {
    useAgentPlan.getState().setOn(true);
    useAgentPlan.getState().setWriter("local");
    await show();
    await type("Message to the agent", "a bracket");
    await click("Next");
    expect(started[0]).toMatchObject({ mode: "instructions", resume: false });
    expect(started[0].prompt).toStartWith("Do not draw or change anything now.");
    expect(useAgentBridge.getState().planningRun).toBe(started[0].run);
    await say({ type: "start" }, { type: "text", text: "1. Draw a 40 x 20 rectangle.\n2. Add a hole." }, { type: "check" }, { type: "text", text: "Done." }, { type: "done", text: "Done.", stopped: "done" }, { type: "exit", code: 0 });
    expect(useAgentPlan.getState().plan).toMatchObject({ task: "a bracket", from: "local", text: "1. Draw a 40 x 20 rectangle.\n2. Add a hole." });
    expect(useAgentRun.getState()).toMatchObject({ canResume: false, writing: false });
    expect(useAgentBridge.getState().planningRun).toBeNull();
    await click("Start Agent");
    expect(started[1]).toMatchObject({ mode: "draw", resume: false });
  });

  test("stopping the writing opens no card", async () => {
    await show();
    await act(async () => useAgentRun.getState().writePlan("a bracket"));
    await say({ type: "text", text: "1. Half a st" }, { type: "stopped" }, { type: "exit", code: 0 });
    expect(useAgentPlan.getState().plan).toBeNull();
    expect(useAgentRun.getState()).toMatchObject({ phase: "idle", outcome: "stopped", writing: false, canResume: false });
  });

  test("a model that writes nothing counts as failed, never as finished for a moment", async () => {
    await show();
    await act(async () => useAgentRun.getState().writePlan("a bracket"));
    const idle: string[] = [];
    const stop = useAgentRun.subscribe((s) => void (s.phase === "idle" && idle.push(s.outcome)));
    await say({ type: "start" }, { type: "done", text: "", stopped: "done" }, { type: "exit", code: 0 });
    stop();
    expect(new Set(idle)).toEqual(new Set(["failed"]));
    expect(useAgentPlan.getState().plan).toBeNull();
    expect(useAgentRun.getState().entries.at(-1)).toMatchObject({ kind: "error", text: expect.stringContaining("didn't write any instructions") });
  });

  test("a drawing that can't be read is reported, and nothing starts", async () => {
    const { doc } = useDocumentStore.getState();
    const broken = new Proxy(doc, { get: () => { throw new Error("bad drawing"); } });
    await show();
    await act(async () => useAgentPlan.getState().show({ task: "a shed", from: "web" }));
    await act(async () => {
      useDocumentStore.setState({ doc: broken });
      await useAgentRun.getState().writePlan("a shed");
    });
    await click("Copy Prompt");
    expect(started).toEqual([]);
    expect(useAgentRun.getState()).toMatchObject({ phase: "idle", outcome: "failed" });
    expect(useAgentRun.getState().entries.at(-1)).toMatchObject({ kind: "error", text: "Couldn't read the open drawing: bad drawing" });
    expect([...host.querySelectorAll("p")].map((p) => p.textContent)).toContain("Couldn't read the open drawing: bad drawing");
    useDocumentStore.setState({ doc });
  });
});

describe("a connected AI", () => {
  test("its instructions wait for the user, and never replace the user's own", () => {
    expect(offerInstructions(" a gate ", "```text\n1. Line.\n```")).toMatchObject({ shown: true });
    expect(useAgentPlan.getState().plan).toEqual({ task: "a gate", text: "1. Line.", from: "connected", edited: false });
    offerInstructions("a gate", "1. Better."); // its own, untouched: it may improve them
    useAgentPlan.getState().edit({ text: "1. Mine." });
    expect(() => offerInstructions("a gate", "1. Again.")).toThrow("still checking");
    expect(useAgentPlan.getState().plan?.text).toBe("1. Mine.");
    expect(started).toEqual([]);
  });

  test("they fill a card that waits for a paste, and keep the user's task", () => {
    useAgentPlan.getState().show({ task: "my shed", from: "web" });
    offerInstructions("some shed", "1. Wall.");
    expect(useAgentPlan.getState().plan).toMatchObject({ task: "my shed", text: "1. Wall." });
  });

  test("bad ones are refused with a reason", () => {
    expect(() => offerInstructions("", "x")).toThrow("'task'");
    expect(() => offerInstructions("x", 5)).toThrow("'instructions'");
    expect(() => offerInstructions("x", "é".repeat(20_000))).toThrow("too long");
  });

  test("both MCP servers can send them; the agent the panel started can't", async () => {
    const quiet = { confirm: async () => false, zoomFit() {} };
    const args = { task: "a gate", instructions: "1. Line." };
    await expect(runAgentTool("send_instructions", args, quiet)).rejects.toThrow("You are the agent that draws");
    expect(await runAgentTool("send_instructions", args, { ...quiet, offerInstructions })).toMatchObject({ shown: true });
    expect(execute(storeSession, "agent.instructions", args)).toMatchObject({ ok: false, error: { code: "no_app" } });
    const undo = setHost({ offerInstructions });
    try {
      expect(execute(storeSession, "agent.instructions", args)).toMatchObject({ ok: true, data: { shown: true } });
    } finally {
      undo();
    }
  });
});

test("a run asks an AI linked from outside to step aside", async () => {
  const sent: string[] = [];
  let sock: any;
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      sock = this;
    }
    send(m: string) {
      sent.push(JSON.parse(m).type);
    }
    close() {}
  } as never;
  useAgentBridge.getState().setEnabled(true);
  sock.onopen();
  await useAgentRun.getState().send("draw");
  expect(sent).toEqual(["hello", "yield"]);
});

test("while instructions are written, only tools that change nothing work", async () => {
  const host = { confirm: async () => true, zoomFit() {}, readOnly: true };
  await runAgentTool("get_drawing_info", {}, host);
  for (const name of ["add_shapes", "new_drawing", "undo", "save_drawing"]) await expect(runAgentTool(name, {}, host)).rejects.toThrow("Only write the instructions");
});

test("the drawing's description stays short and says what it leaves out", async () => {
  const quiet = { confirm: async () => false, zoomFit() {} };
  const shapes = Array.from({ length: 100 }, (_, i) => ({ kind: "line", a: { x: i, y: 0 }, b: { x: i, y: 1234.5 } }));
  await runAgentTool("add_shapes", { shapes }, quiet);
  const text = await describeDrawing();
  expect(text.length).toBeLessThan(10_000);
  expect(text).toContain("1234.5");
  expect(text).toMatch(/\(\d+ more not listed\)/);
});

test("the writing rules name real tools, dashes and fills, and say what can't be filled", async () => {
  const { AGENT_TOOLS, DASHES, FILLS, UNIT_NAMES } = await import("../src/agent/toolDefs");
  const names = new Set(AGENT_TOOLS.map((t) => t.name));
  const said = WRITING_RULES.match(/\b[a-z]+_[a-z_]+\b/g)!;
  expect(said.length).toBeGreaterThan(8);
  for (const n of said) expect(names).toContain(n);
  for (const w of [...DASHES, ...FILLS, ...UNIT_NAMES]) expect(WRITING_RULES).toContain(w);
  expect(WRITING_RULES).toContain("Lines and arcs can't be filled");
});

test("text helpers", () => {
  expect(cleanInstructions("```\r\n1. a\r\n2. b\r\n```")).toBe("1. a\n2. b");
  expect(cleanInstructions("Intro\n```\nx\n```")).toBe("Intro\n```\nx\n```");
  expect([fitsRequest("a"), fitsRequest("\n".repeat(16_000))]).toEqual([true, false]);
  expect(writtenPlan([{ id: 1, kind: "think", text: "very long thoughts" }, { id: 2, kind: "text", text: "1. a" }])).toBe("1. a");
});
