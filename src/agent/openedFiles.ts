// Drawings opened from outside the window, e.g. by double-clicking a .tcad file (see src-tauri/src/opened.rs).
import { isTauri, readPath } from "../io/platform";
import { askConfirm } from "../state/dialogs";
import { loadDrawing } from "../state/fileCommands";
import { postNotice } from "../state/notices";
import { useDocumentStore } from "../state/useDocumentStore";
import { useAgentRun } from "./agentRun";
import { useAgentBridge } from "./bridgeClient";

const store = () => useDocumentStore.getState();
const agentDrawing = () => useAgentRun.getState().phase !== "idle" || useAgentBridge.getState().steps.some((s) => s.state === "running");
const samePath = (a: string, b: string) => a.replaceAll("/", "\\").toLowerCase() === b.replaceAll("/", "\\").toLowerCase();

/** May the open drawing be replaced by `name`? Asks about unsaved changes, and again when they changed meanwhile. */
async function mayReplace(name: string): Promise<boolean> {
  for (;;) {
    if (agentDrawing()) {
      postNotice(`An agent is drawing, so "${name}" was not opened. Stop it or let it finish, then open the file again.`, "error");
      return false;
    }
    const { loadSeq, version, fileName } = store();
    if (!store().isDirty()) return true;
    const yes = await askConfirm(`"${fileName}" has unsaved changes. To keep them, press Cancel and save first. Discard them and open "${name}"?`, "Discard and Open", { careful: true });
    if (!yes) return false;
    if (store().loadSeq === loadSeq && store().version === version && !agentDrawing()) return true;
  }
}

export async function openFromDesktop(path: string): Promise<boolean> {
  const cur = store();
  if (cur.filePath && samePath(cur.filePath, path) && cur.isDirty()) {
    postNotice(`"${cur.fileName}" is already open, with unsaved changes.`);
    return false;
  }
  try {
    const f = await readPath(path);
    return await loadDrawing(f, () => mayReplace(f.name));
  } catch (e) {
    postNotice(`Could not open ${path}: ${(e as Error)?.message ?? String(e)}`, "error");
    return false;
  }
}

let queue: Promise<unknown> = Promise.resolve();

/** Open what the app was started with, and whatever is opened later. One at a time. */
export async function watchOpenedFiles(): Promise<void> {
  if (!isTauri()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const { listen } = await import("@tauri-apps/api/event");
    const take = () => {
      queue = queue
        .then(async () => {
          for (const path of await invoke<string[]>("take_opened_files")) await openFromDesktop(path);
        })
        .catch((e) => postNotice(`Could not open the file: ${String(e)}`, "error"));
    };
    await listen("tcad:opened", take);
    take();
  } catch (e) {
    postNotice(`Files can't be opened with a double-click: ${String(e)}`, "error");
  }
}
