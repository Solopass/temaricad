// The in-app dialog queue that replaces window.prompt / confirm / alert.
import { beforeEach, describe, expect, test } from "bun:test";
import { askConfirm, askText, settle, showMessage, useDialogStore } from "../src/state/dialogs";
import { setHost } from "../src/api/host";
import { confirmDiscard } from "../src/state/fileCommands";
import { editDimensionText } from "../src/state/dimEdit";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { execute } from "../src/api/commands";
import { storeSession } from "../src/state/storeSession";

const queue = () => useDialogStore.getState().queue;
beforeEach(() => useDialogStore.setState({ queue: [] }));

describe("dialog queue", () => {
  test("a prompt resolves with the typed text, or null when cancelled", async () => {
    const a = askText("Name?", "x");
    expect(queue()[0]).toMatchObject({ kind: "prompt", message: "Name?", initial: "x" });
    settle(queue()[0].id, "Door");
    expect(await a).toBe("Door");
    const b = askText("Name?");
    settle(queue()[0].id, null);
    expect(await b).toBeNull();
    expect(queue().length).toBe(0);
  });

  test("a confirm resolves true only when accepted", async () => {
    const a = askConfirm("Sure?");
    settle(queue()[0].id, true);
    expect(await a).toBe(true);
    const b = askConfirm("Sure?");
    settle(queue()[0].id, false);
    expect(await b).toBe(false);
  });

  test("a message resolves when closed, and requests are answered oldest first", async () => {
    const order: string[] = [];
    const m = showMessage("Done").then(() => order.push("message"));
    const c = askConfirm("Again?").then(() => order.push("confirm"));
    expect(queue().map((q) => q.kind)).toEqual(["message", "confirm"]);
    settle(queue()[0].id);
    await m;
    settle(queue()[0].id, true);
    await c;
    expect(order).toEqual(["message", "confirm"]);
  });

  test("settling an unknown id does nothing", () => {
    void askText("?");
    settle(9999, "x");
    expect(queue().length).toBe(1);
  });
});

describe("state code waits for the dialog", () => {
  test("Discard-changes confirm and dimension-text prompt go through the host", async () => {
    const restore = setHost({ prompt: (m, i) => askText(m, i ?? ""), confirm: (m) => askConfirm(m) });
    try {
      useDocumentStore.getState().load(newDocument());
      execute(storeSession, "draw.line", { from: [0, 0], to: [1, 1] });
      const p = confirmDiscard("start a new drawing");
      expect(queue()[0]).toMatchObject({ kind: "confirm" });
      expect(queue()[0].message).toContain("unsaved changes");
      settle(queue()[0].id, false);
      expect(await p).toBe(false);
      const q = confirmDiscard("continue");
      settle(queue()[0].id, true);
      expect(await q).toBe(true);
    } finally {
      restore();
    }
  });

  test("the dimension prompt shows the dialog and applies the typed text", async () => {
    const restore = setHost({ prompt: (m, i) => askText(m, i ?? ""), confirm: (m) => askConfirm(m) });
    try {
      useDocumentStore.getState().load(newDocument());
      const r = execute(storeSession, "draw.dim", { type: "horizontal", from: [0, 0], to: [100, 0], offset: 10, id: "d1" });
      expect(r.ok).toBe(true);
      useDocumentStore.getState().setSelection(["d1"]);
      const p = editDimensionText();
      expect(queue()[0]).toMatchObject({ kind: "prompt", initial: "" });
      settle(queue()[0].id, "ROOM A");
      await p;
      const d = useDocumentStore.getState().doc.entities.find((e) => e.id === "d1") as { textOverride?: string };
      expect(d.textOverride).toBe("ROOM A");
    } finally {
      restore();
    }
  });
});
