import { useEffect, useRef } from "react";
import { ViewportController, viewportRef } from "../canvas/controller";
import { useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { Ruler, RulerCorner } from "./Rulers";
import { InlineTextOverlay } from "./InlineTextOverlay";

export function Viewport() {
  const host = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLCanvasElement>(null);
  const stat = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = new ViewportController(host.current!, grid.current!, stat.current!, over.current!);
    viewportRef.current = c;
    // Dev hooks for console/automated checks (import() from the console can get a second module copy).
    if (import.meta.env.DEV) Object.assign(window, { __cad: c, __stores: { doc: useDocumentStore, tool: useToolStore } });
    return () => {
      if ((window as { __cad?: unknown }).__cad === c) delete (window as { __cad?: unknown }).__cad;
      c.dispose();
      viewportRef.current = null;
    };
  }, []);

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex shrink-0">
        <RulerCorner />
        <Ruler side="top" />
      </div>
      <div className="flex min-h-0 flex-1">
        <Ruler side="left" />
        <div ref={host} className="viewport relative min-w-0 flex-1 overflow-hidden">
          <canvas ref={grid} />
          <canvas ref={stat} />
          <canvas ref={over} className="overlay" />
          <InlineTextOverlay />
        </div>
      </div>
    </div>
  );
}
