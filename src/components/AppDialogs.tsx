// Text prompt, yes/no and message boxes, in the app's own style (see state/dialogs.ts).
import { useEffect, useRef, useState } from "react";
import { settle, useDialogStore, type DialogRequest } from "../state/dialogs";
import { DxfImportDialog } from "./DxfImportDialog";

/** Decide what a global key does in a dialog: "ok" for Enter (not on a focused button or in the prompt field), else null. */
export function shouldHandleDialogKey(key: string, kind: string, targetTag?: string): "ok" | null {
  if (key !== "Enter") return null;
  if (kind === "prompt") return null;
  if (targetTag === "BUTTON") return null;
  return "ok";
}

const DEFAULT_BTN = { boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" };

function Box({ req }: { req: Exclude<DialogRequest, { kind: "dxfUnits" }> }) {
  const [text, setText] = useState(req.kind === "prompt" ? req.initial : "");
  const cancel = () => settle(req.id, req.kind === "prompt" ? null : false);
  const ok = () => settle(req.id, req.kind === "prompt" ? text : true);

  // A click on the drawing that opens this box takes the focus back right after, so the field asks for it once more.
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => document.activeElement !== field.current && field.current?.focus());
    return () => clearTimeout(t);
  }, [req.id]);

  const careful = req.kind === "confirm" && !!req.careful;

  // Enter and Escape work even when no field has focus (confirm and message boxes).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shouldHandleDialogKey(e.key, req.kind, (e.target as HTMLElement | null)?.tagName) === "ok") {
        e.preventDefault();
        e.stopPropagation();
        if (careful) cancel();
        else ok();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req.id]);

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/10 pt-24" onPointerDown={cancel}>
      <div
        className="mac-frame p-[3px]"
        style={{ outline: "1px solid #000", outlineOffset: -4 }}
        role={req.kind === "message" ? "alertdialog" : "dialog"}
        aria-label={req.message}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="min-w-[300px] max-w-[420px] p-4">
          <p className="mb-3 whitespace-pre-wrap">{req.message}</p>
          {req.kind === "prompt" && (
            <input
              ref={field}
              autoFocus
              className="mac-field w-full"
              value={text}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") ok();
                if (e.key === "Escape") cancel();
              }}
            />
          )}
          <div className="mt-4 flex justify-end gap-3">
            {req.kind !== "message" && (
              <button className="mac-btn" style={careful ? DEFAULT_BTN : undefined} autoFocus={careful} onClick={cancel}>
                Cancel
              </button>
            )}
            <button className="mac-btn" style={careful ? undefined : DEFAULT_BTN} autoFocus={req.kind !== "prompt" && !careful} onClick={ok}>
              {req.kind === "confirm" ? req.okLabel : "OK"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AppDialogs() {
  const req = useDialogStore((s) => s.queue[0]);
  if (!req) return null;
  if (req.kind === "dxfUnits") return <DxfImportDialog key={req.id} req={req} />;
  return <Box key={req.id} req={req} />;
}
