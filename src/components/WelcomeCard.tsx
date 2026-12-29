// A first-run hint on an empty drawing. It stays out of the way of the tools
// and does not come back after it is dismissed.
import { useState } from "react";
import { useDocumentStore } from "../state/useDocumentStore";

const KEY = "temaricad.welcome.dismissed";

function dismissed(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return true;
  }
}

export function WelcomeCard() {
  const empty = useDocumentStore((s) => s.doc.entities.length === 0 && !s.doc.entities.some((e) => e.bufferOf));
  const [gone, setGone] = useState(dismissed);
  if (gone || !empty) return null;
  const hide = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* keep it hidden for this visit */
    }
    setGone(true);
  };
  return (
    <aside className="pointer-events-auto absolute bottom-3 left-3 z-[30] w-[280px] max-w-[calc(100%-24px)] border border-black bg-white p-3 shadow-[2px_2px_0_#000]">
      <b className="block text-[13px]">Start a drawing</b>
      <p className="mt-1 text-[12px] leading-snug">
        L draws a line, W a wall, M a dimension. F1 opens the guide. Ctrl+/ (⌘/ on a Mac) lists every shortcut.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="mac-btn" title="From the PDF of a panel sheet to the cut list and the cutting files" onClick={() => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "panelJob.open" }))}>
          Start a panel job
        </button>
        <button className="mac-btn" onClick={() => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "guide.open" }))}>
          Open the guide
        </button>
        <button className="mac-btn" onClick={() => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "file.template" }))}>
          Templates
        </button>
        <button className="mac-btn" onClick={hide}>
          Don’t show again
        </button>
      </div>
    </aside>
  );
}
