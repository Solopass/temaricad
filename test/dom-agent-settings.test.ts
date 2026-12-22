// Agent Settings: one window for the agent's options, opened from the panel's bar.
import { afterAll, afterEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
installDom();
afterAll(uninstallDom);

const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { useAgentRun } = await import("../src/agent/agentRun");
const { AgentPanel } = await import("../src/components/AgentPanel");
const { AgentSettingsDialog } = await import("../src/components/AgentSettingsDialog");

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const show = async (el: ReturnType<typeof createElement>) => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(el));
};
afterEach(async () => {
  await act(async () => {
    root.unmount();
    useAgentRun.getState().setAuto(false);
    useAgentRun.getState().setThink(true);
  });
  host.remove();
});
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
const box = (label: string) => [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(label))!.querySelector("input")!;

test("the options apply at once and Done closes", async () => {
  let closed = 0;
  await show(createElement(AgentSettingsDialog, { onClose: () => closed++ }));
  expect(host.textContent).toContain("desktop app"); // why no agent can start here
  await act(async () => box("Think").click());
  await act(async () => box("Allow save").click());
  expect(useAgentRun.getState()).toMatchObject({ think: false, auto: true });
  await act(async () => button("Done")!.click());
  expect(closed).toBe(1);
});

test("the panel opens the settings, and says when the agent may save and delete", async () => {
  await show(createElement(AgentPanel, { onClose() {} }));
  const asked: unknown[] = [];
  const on = (e: Event) => asked.push((e as CustomEvent).detail);
  window.addEventListener("temaricad:command", on);
  expect(button("May save")).toBeUndefined();
  await act(async () => useAgentRun.getState().setAuto(true));
  await act(async () => button("May save")!.click());
  await act(async () => button("Settings")!.click());
  window.removeEventListener("temaricad:command", on);
  expect(asked).toEqual(["agent.settings", "agent.settings"]);
});
