// Notifications about the agent: when they come, what they say, and when they stay away.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
installDom();
afterAll(uninstallDom);

const { EMPTY_RUN, useAgentRun } = await import("../src/agent/agentRun");
const { useAgentPlan } = await import("../src/agent/agentPlan");
const { useAgentQueue } = await import("../src/agent/agentQueue");
const { useAgentBridge } = await import("../src/agent/bridgeClient");
const { startAgentNotifications, useAgentNotify } = await import("../src/agent/agentNotify");

let shown: [string, string][] = [];
let focused = false;
let stop = () => {};
const RealNotification = globalThis.Notification;
beforeEach(() => {
  shown = [];
  focused = false;
  document.hasFocus = () => focused;
  globalThis.Notification = class {
    static permission = "granted";
    constructor(title: string, o: { body: string }) {
      shown.push([title, o.body]);
    }
  } as never;
  stop = startAgentNotifications();
});
afterEach(() => {
  stop();
  globalThis.Notification = RealNotification;
  useAgentNotify.getState().setOn(true);
  useAgentQueue.setState({ items: [] });
  useAgentPlan.setState({ plan: null });
  useAgentBridge.setState({ confirm: null });
  useAgentRun.setState({ ...EMPTY_RUN });
});

const begin = () => useAgentRun.setState({ ...EMPTY_RUN, phase: "working", entries: [{ id: 1, kind: "you", text: "a plate" }] });
const end = async (outcome: string) => {
  useAgentRun.setState({ phase: "idle", outcome });
  await Bun.sleep(560);
};
const ask = () => useAgentBridge.setState({ confirm: { id: "1", message: "The agent wants to delete 2 objects.", resolve() {} } });

test("says how a run ended, also when the panel has cleared that already", async () => {
  begin();
  useAgentRun.setState({ phase: "idle", outcome: "finished" });
  useAgentRun.setState({ outcome: "" });
  await Bun.sleep(560);
  expect(shown).toEqual([["The agent is finished", "a plate"]]);
  begin();
  useAgentQueue.setState({ items: [{ id: 1, text: "doors" }] });
  await end("ran out of steps");
  expect(shown[1]).toEqual(["The agent stopped: ran out of steps", "a plate (1 more waiting)"]);
});

test("a question for the user comes at once", async () => {
  ask();
  await Bun.sleep(5);
  expect(shown).toEqual([["The agent needs you: Allow or Deny", "The agent wants to delete 2 objects."]]);
});

test("quiet when the app is in front, switched off, stopped by the user, or already on the next message", async () => {
  focused = true;
  ask();
  focused = false;
  useAgentNotify.getState().setOn(false);
  useAgentBridge.setState({ confirm: null });
  ask();
  useAgentNotify.getState().setOn(true);
  begin();
  useAgentRun.setState({ phase: "stopping" });
  await end("stopped");
  begin();
  useAgentRun.setState({ phase: "idle", outcome: "finished" });
  begin();
  await Bun.sleep(560);
  expect(shown).toEqual([]);
});

test("instructions waiting to be checked are announced as that", async () => {
  begin();
  useAgentPlan.getState().show({ task: "a plate", text: "1. Draw it", from: "local" });
  await end("finished");
  expect(shown).toEqual([["Instructions are ready to check", "a plate"]]);
});
