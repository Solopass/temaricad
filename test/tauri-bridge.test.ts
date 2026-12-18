// Live mode for installed builds: how the CLI finds the app, and the window side of the Rust bridge.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeError, findBridge, installedBridgePath } from "../src/cli/live";
import { installDom, uninstallDom } from "./dom/setup";

describe("where an installed app keeps its bridge file", () => {
  test("per platform, matching Tauri's app local data folder", () => {
    // path.join writes this machine's separator.
    const installedPath = (...a: Parameters<typeof installedBridgePath>) => installedBridgePath(...a).replace(/\\/g, "/");
    expect(installedPath("darwin", {}, "/Users/jc")).toBe("/Users/jc/Library/Application Support/com.solopass.temaricad/tcad-bridge.json");
    expect(installedPath("linux", {}, "/home/jc")).toBe("/home/jc/.local/share/com.solopass.temaricad/tcad-bridge.json");
    expect(installedPath("linux", { XDG_DATA_HOME: "/data" }, "/home/jc")).toBe("/data/com.solopass.temaricad/tcad-bridge.json");
    expect(installedBridgePath("win32", { LOCALAPPDATA: "C:\\Users\\jc\\AppData\\Local" }, "C:\\Users\\jc")).toContain("com.solopass.temaricad");
  });
});

describe("findBridge", () => {
  const dir = mkdtempSync(join(tmpdir(), "tcad-find-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const info = (url: string) => JSON.stringify({ url, token: "t", pid: process.pid });

  test("falls back to the installed app's file when there is no dev server", () => {
    const cwd = join(dir, "a");
    mkdirSync(cwd, { recursive: true });
    const installed = join(dir, "app-data", "tcad-bridge.json");
    mkdirSync(join(dir, "app-data"));
    writeFileSync(installed, info("http://127.0.0.1:5555"));
    expect(findBridge(cwd, undefined, installed).url).toBe("http://127.0.0.1:5555");
  });

  test("a dev server's file wins over the installed app's", () => {
    const cwd = join(dir, "b");
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, ".tcad-bridge.json"), info("http://127.0.0.1:5183"));
    const installed = join(dir, "app-data", "tcad-bridge.json");
    expect(findBridge(cwd, undefined, installed).url).toBe("http://127.0.0.1:5183");
  });

  test("--bridge never falls back, and nothing found explains how to start one", () => {
    const cwd = join(dir, "c");
    mkdirSync(cwd, { recursive: true });
    const installed = join(dir, "app-data", "tcad-bridge.json");
    expect(() => findBridge(cwd, "missing.json", installed)).toThrow(BridgeError);
    expect(() => findBridge(cwd, undefined, join(dir, "nowhere.json"))).toThrow(/TCAD_BRIDGE=1/);
  });
});

describe("the window side", () => {
  installDom();
  afterAll(uninstallDom);
  afterEach(async () => (await import("@tauri-apps/api/mocks")).clearMocks());

  test("does nothing while the Rust bridge is off", async () => {
    const { mockIPC } = await import("@tauri-apps/api/mocks");
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return cmd === "tcad_hello" ? false : undefined;
    }, { shouldMockEvents: true });
    const { startTauriBridge } = await import("../src/bridge/tauriClient");
    expect(await startTauriBridge()).toBeUndefined();
    expect(calls.filter((c) => c.startsWith("tcad_"))).toEqual(["tcad_hello"]);
    // The listener it registered while asking is released again.
    expect(calls.filter((c) => c.endsWith("|unlisten")).length).toBe(calls.filter((c) => c.endsWith("|listen")).length);
  });

  test("listens before it says hello, so a request sent during the hello is answered", async () => {
    const { mockIPC } = await import("@tauri-apps/api/mocks");
    const { emit } = await import("@tauri-apps/api/event");
    const answered: string[] = [];
    mockIPC(async (cmd, args) => {
      if (cmd === "tcad_respond") answered.push((args as { id: string }).id);
      if (cmd !== "tcad_hello") return undefined;
      await emit("tcad:request", { id: "early", command: "no.such.command", args: {} });
      return true;
    }, { shouldMockEvents: true });
    const { startTauriBridge } = await import("../src/bridge/tauriClient");
    const stop = await startTauriBridge();
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toEqual(["early"]);
    stop!();
  });

  test("runs a request in the open drawing and answers through tcad_respond", async () => {
    const { mockIPC } = await import("@tauri-apps/api/mocks");
    const { emit } = await import("@tauri-apps/api/event");
    const { useDocumentStore, newDocument } = await import("../src/state/useDocumentStore");
    useDocumentStore.getState().load(newDocument());
    const answers: { id: string; envelope: { ok: boolean; command: string } }[] = [];
    mockIPC((cmd, args) => {
      if (cmd === "tcad_hello") return true;
      if (cmd === "tcad_respond") answers.push(args as never);
      return undefined;
    }, { shouldMockEvents: true });
    const { startTauriBridge } = await import("../src/bridge/tauriClient");
    const stop = await startTauriBridge();
    expect(stop).toBeInstanceOf(Function);

    const before = useDocumentStore.getState().doc.entities.length;
    await emit("tcad:request", { id: "r1", command: "draw.circle", args: { center: [0, 0], r: 500 } });
    await emit("tcad:request", { id: "r2", command: "no.such.command", args: {} });
    await new Promise((r) => setTimeout(r, 20));

    expect(useDocumentStore.getState().doc.entities.length).toBe(before + 1);
    expect(answers.map((a) => a.id)).toEqual(["r1", "r2"]);
    expect(answers[0].envelope.ok).toBe(true);
    expect(answers[1].envelope.ok).toBe(false);
    // Undoable in the window, like the dev bridge.
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.entities.length).toBe(before);
    stop!();
  });
});
