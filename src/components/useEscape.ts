// Close a popup or modal on Escape. Capture phase, so it wins over global key handlers.
import { useEffect, useRef } from "react";
import { useDialogStore } from "../state/dialogs";

/**
 * `dialogId` is set only by a queued in-app dialog (AppDialogs) that uses this hook itself. While an in-app
 * confirm/prompt/alert is showing, Escape belongs to it alone, not also to the modal underneath it.
 */
export function useEscape(onClose: () => void, active = true, dialogId?: number): void {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const top = useDialogStore.getState().queue[0];
      if (top && top.id !== dialogId) return;
      e.stopPropagation();
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [active, dialogId]);
}
