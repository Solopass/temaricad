// App-wide file housekeeping: window title, autosave + recovery, close
// protection, and the File shortcuts (Ctrl/⌘ N, O, S, Shift+S, P).
import { useEffect, useRef } from "react";
import { useDocumentStore } from "../state/useDocumentStore";
import { drawingPlace, forgetFileHandle, rememberPlace } from "../state/fileCommands";
import { parseDocument, serializeDocument } from "../io/nativeJson";
import { clearRecovery, readRecovery, writeRecovery } from "../io/recovery";
import { postNotice } from "../state/notices";
import { isTauri, setWindowTitle } from "../io/platform";
import { watchOpenedFiles } from "../agent/openedFiles";
import { askConfirm, showMessage } from "../state/dialogs";

const AUTOSAVE_MS = 30_000;

export function useAppLifecycle() {
  const recoveryChecked = useRef(false);
  // Autosave waits until the startup recovery question is answered, so it can't overwrite the copy being offered.
  const recoveryPending = useRef(true);
  // A Tauri quit prompt is up: further close requests wait for it instead of stacking dialogs.
  const closingRef = useRef(false);
  // Title: "Plan.tcad • — TemariCad" while unsaved.
  useEffect(() => {
    const update = () => {
      const s = useDocumentStore.getState();
      const layer = s.doc.layers.find((l) => l.id === s.doc.activeLayerId);
      void setWindowTitle(`${s.fileName} — ${layer?.name ?? "Layer"}${s.isDirty() ? " •" : ""} — TemariCad`);
    };
    update();
    return useDocumentStore.subscribe(update);
  }, []);

  // Offer to restore an autosaved drawing on start.
  useEffect(() => {
    // React StrictMode runs effects twice in dev; only queue one recovery dialog.
    if (recoveryChecked.current) return;
    recoveryChecked.current = true;
    void (async () => {
      try {
        const r = await readRecovery();
        if (!r) return;
        const when = new Date(r.savedAt).toLocaleString();
        if (await askConfirm(`A drawing that was not saved ("${r.fileName}", ${when}) was recovered. Restore it?`, "Restore")) {
          try {
            const { doc } = parseDocument(r.text);
            // A drawing opened or edited while the question was up (in the app or by tcad --live) gets its own say.
            const cur = useDocumentStore.getState();
            const replace =
              (cur.version === 0 && cur.loadSeq === 0) ||
              (await askConfirm(
                cur.isDirty() ? `"${cur.fileName}" has unsaved changes. Replace them with the recovered drawing?` : `"${cur.fileName}" is open. Replace it with the recovered drawing?`,
                "Restore",
              ));
            if (replace) {
              forgetFileHandle();
              useDocumentStore.getState().load(doc, { name: r.fileName, dirty: true });
              if (r.filePath) rememberPlace(r.filePath);
              // Keep the recovery copy until this drawing is saved.
              return;
            }
            // Kept the open drawing: the old recovery copy is discarded below so it isn't offered again.
          } catch (e) {
            await showMessage(`The recovered copy could not be read: ${(e as Error).message}`);
          }
        }
        await clearRecovery();
      } finally {
        recoveryPending.current = false;
        // Only now: opening a drawing clears the recovery copy, so that question comes first.
        void watchOpenedFiles();
      }
    })();
  }, []);

  // Autosave while there are unsaved changes.
  useEffect(() => {
    let last: unknown = Symbol("nothing autosaved yet");
    let warned = false;
    const t = setInterval(() => {
      if (recoveryPending.current) return;
      const s = useDocumentStore.getState();
      const version = s.version;
      if (!s.isDirty() || version === last) return;
      void writeRecovery({ savedAt: new Date().toISOString(), fileName: s.fileName, filePath: drawingPlace(), text: serializeDocument(s.doc) }).then((ok) => {
        if (ok) {
          warned = false;
          last = version;
        } else if (!warned) {
          warned = true;
          postNotice("This drawing is too large to keep a recovery copy in the browser. Save it to a file.", "error");
        }
      });
    }, AUTOSAVE_MS);
    return () => clearInterval(t);
  }, []);

  // Don't lose work on close.
  useEffect(() => {
    if (isTauri()) {
      let un: (() => void) | undefined;
      let active = true;
      void (async () => {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const off = await getCurrentWindow().onCloseRequested(async (ev) => {
          if (closingRef.current) {
            ev.preventDefault();
            return;
          }
          closingRef.current = true;
          let prevented = false;
          try {
            const s = useDocumentStore.getState();
            if (s.isDirty() && !(await askConfirm(`"${s.fileName}" has unsaved changes. Quit without saving?`, "Quit"))) {
              prevented = true;
              ev.preventDefault();
              return;
            }
            await clearRecovery();
          } catch (e) {
            prevented = true;
            throw e;
          } finally {
            // Quitting goes ahead: stay latched. Cancelled: allow the next close request.
            if (prevented) closingRef.current = false;
          }
        });
        if (active) un = off;
        else off();
      })();
      return () => {
        active = false;
        un?.();
      };
    }
    const before = (e: BeforeUnloadEvent) => {
      if (useDocumentStore.getState().isDirty()) e.preventDefault();
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, []);
}
