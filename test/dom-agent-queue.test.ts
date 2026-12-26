// Messages lined up while the agent works: when they start, when they are held, and the panel's list.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
installDom();
afterAll(uninstallDom);

const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { EMPTY_RUN, useAgentRun } = await import("../src/agent/agentRun");
const { useAgentPlan } = await import("../src/agent/agentPlan");
const { useAgentQueue } = await import("../src/agent/agentQueue");
const { useAgentBridge } = await import("../src/agent/bridgeClient");
const { askAgentForNotes } = await import("../src/agent/agentQueue");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { addNote, stepNote } = await import("../src/state/aiNotes");
const { AgentPanel } = await import("../src/components/AgentPanel");

// A stand-in for the desktop side: remembers what was started and lets a test send events back.
let started: string[] = [];
let emit: (ev: object) => void = () => {};
const RealWS = globalThis.WebSocket;
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

beforeEach(async () => {
  started = [];
  globalThis.WebSocket = class { static OPEN = 1; readyState = 0; close() {} } as never;
  const callbacks = new Map<number, (m: unknown) => void>();
  (window as any).__TAURI_INTERNALS__ = {
    transformCallback: (cb: (m: unknown) => void) => (callbacks.set(callbacks.size + 1, cb), callbacks.size),
    invoke: async (cmd: string, args: any) => {
      if (cmd === "agent_problem") return null;
      if (cmd !== "agent_start") return;
      started.push(args.prompt);
      let index = 0;
      emit = (ev) => callbacks.get(args.onEvent.id)!({ message: JSON.stringify(ev), index: index++ });
    },
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(AgentPanel, { onClose() {} })));
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    useAgentQueue.setState({ items: [] });
    useAgentPlan.getState().close();
    useAgentPlan.getState().setOn(false);
    useAgentRun.setState({ ...EMPTY_RUN, writing: false, problem: null });
    useAgentBridge.getState().setEnabled(false);
  });
  host.remove();
  delete (window as any).__TAURI_INTERNALS__;
  globalThis.WebSocket = RealWS;
});

const box = () => host.querySelector("textarea") as HTMLTextAreaElement;
const press = (key: string) =>
  act(async () => {
    box().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await Bun.sleep(5);
  });
const ask = async (text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Enter");
};
const click = (label: string) =>
  act(async () => {
    ([...host.querySelectorAll("button")].find((b) => b.textContent === label || b.getAttribute("aria-label") === label) as HTMLElement).click();
    await Bun.sleep(5);
  });
const say = (...evs: object[]) =>
  act(async () => {
    for (const e of evs) emit(e);
    await Bun.sleep(5);
  });
const finish = () => say({ type: "done", text: "ok", stopped: "done" }, { type: "exit", code: 0 });
const waiting = () => useAgentQueue.getState().items.map((m) => m.text);

describe("message queue", () => {
  test("messages sent while it works start one by one, each after the last has finished", async () => {
    await ask("walls");
    await ask("doors");
    await ask("windows");
    expect(started).toEqual(["walls"]);
    expect(host.textContent).toContain("Next: doors");
    expect(host.textContent).not.toContain("On hold");
    await finish();
    expect(started).toEqual(["walls", "doors"]);
    await finish();
    expect(started).toEqual(["walls", "doors", "windows"]);
    await finish();
    expect(started.length).toBe(3);
    expect(host.querySelector(".agent-queue")).toBeNull();
  });

  test.each([
    ["stopped", [{ type: "stopped" }, { type: "exit", code: 0 }]],
    ["failed", [{ type: "error", text: "no" }, { type: "exit", code: 1 }]],
    ["died", [{ type: "exit", code: 3 }]],
    ["out of steps", [{ type: "done", text: "", stopped: "max_steps" }, { type: "exit", code: 0 }]],
  ])("held when the run before it was %s, until the user sends it", async (_how, evs) => {
    await ask("walls");
    await ask("doors");
    await say(...evs);
    expect(started).toEqual(["walls"]);
    expect(host.textContent).toContain("On hold");
    await click("Send next");
    expect(started).toEqual(["walls", "doors"]);
  });

  test("Stop pressed just as the run finishes still holds the rest", async () => {
    await ask("walls");
    await ask("doors");
    await click("Stop");
    await finish();
    expect(started).toEqual(["walls"]);
  });

  test("a waiting message can be removed, or taken back into the box", async () => {
    await ask("walls");
    await ask("doors");
    await ask("windows");
    await click("Remove: doors");
    expect(waiting()).toEqual(["windows"]);
    await press("ArrowUp");
    expect(waiting()).toEqual([]);
    expect(box().value).toBe("windows");
  });

  test("with the status badge beside the open panel, a run still counts as finished until its program ends", async () => {
    const { AgentBridgePanel } = await import("../src/components/AgentBridgePanel");
    const badge = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => badge.render(createElement(AgentBridgePanel, { panelOpen: true })));
    await ask("walls");
    await ask("doors");
    // The program closes its bridge after saying it is done, so its end comes a moment later.
    await act(async () => emit({ type: "done", text: "", stopped: "done" }));
    await act(async () => emit({ type: "exit", code: 0 }));
    expect(started).toEqual(["walls", "doors"]);
    await act(async () => badge.unmount());
  });

  test("with instructions first, its card opens and the rest wait behind it", async () => {
    await ask("walls");
    await act(async () => useAgentPlan.getState().setOn(true));
    await ask("doors");
    await ask("windows");
    await finish();
    expect(started).toEqual(["walls"]);
    expect(useAgentPlan.getState().plan?.task).toBe("doors");
    expect(waiting()).toEqual(["windows"]);
  });
});

describe("the notes on the drawing", () => {
  const S = () => useDocumentStore.getState();
  const note = (text: string) => S().commit(addNote(S().doc, { box: { minX: 0, minY: 0, maxX: 1, maxY: 1 } }, text).patch);
  const hand = () =>
    act(async () => {
      askAgentForNotes();
      await Bun.sleep(5);
    });

  test("are handed over as they are, without instructions first, and once", async () => {
    S().load(newDocument());
    await hand();
    expect(started).toEqual([]);
    note("make this higher");
    note("skip this");
    S().commit(stepNote(S().doc, 2, { by: "ai", question: "All of it?" }).patch);
    useAgentPlan.getState().setOn(true);
    await hand();
    expect(started).toHaveLength(1);
    expect(started[0]).toContain("Do the open note.");
    expect(started[0]).toContain("answer_note");
    // Working: they wait in line, once.
    await hand();
    await hand();
    expect(useAgentQueue.getState().items).toMatchObject([{ text: "Do the open note on the drawing", notes: true }]);
    // Done before their turn came: nothing is left to start.
    S().commit(stepNote(S().doc, 1, { by: "ai", did: "Higher." }).patch);
    await act(async () => {
      emit({ type: "done" });
      emit({ type: "exit", code: 0 });
      await Bun.sleep(5);
    });
    expect(useAgentRun.getState().phase).toBe("idle");
    expect(useAgentQueue.getState().items).toEqual([]);
    expect(started).toHaveLength(1);
  });
});
