// The sheet, fitted into a canvas. The on-screen page and the Plot dialog both
// draw with drawGrid, drawEntities and drawTitleBlock, so the preview is the page.
import { useEffect, useRef } from "react";
import { dimStyleOf } from "../kernel/dimensions";
import { fitBox } from "../canvas/camera";
import { CLASSIC, drawEntities, drawGrid, drawTitleBlock } from "../canvas/render";
import { sheetBounds, sheetPages } from "../state/sheetModel";
import { scaleLinesAt } from "../state/scaleLines";
import type { PlottedAt } from "../state/titleBlock";
import { useDocumentStore } from "../state/useDocumentStore";

/** `plotOnly` leaves out what plotting omits: guides and layers marked not to plot. `at`: the scale it will be plotted at, for the title block. */
export function PagePreview({ height = 220, plotOnly = false, at }: { height?: number; plotOnly?: boolean; at?: PlottedAt }) {
  const doc = useDocumentStore((s) => s.doc);
  const version = useDocumentStore((s) => s.version);
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const width = canvas.clientWidth || 320;
    // Backing store in device pixels so the preview stays sharp on HiDPI screens; drawing stays in CSS pixels.
    const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cam = fitBox({ cx: 0, cy: 0, zoom: 1, width, height }, sheetBounds(doc), 10);
    const ds = useDocumentStore.getState();
    drawGrid(ctx, cam, CLASSIC, 25.4, false, sheetPages(doc));
    const layers = new Map(doc.layers.map((l) => [l.id, l]));
    const shown = doc.entities.filter((e) => !e.bufferOf && !(plotOnly && (e.kind === "guide" || layers.get(e.layerId)?.plot === false)));
    drawEntities(ctx, at ? scaleLinesAt(doc, shown, at) : shown, {
      cam,
      theme: CLASSIC,
      layers,
      symbols: ds.index.ctx ?? {},
      showWeights: false,
      dimStyle: dimStyleOf(doc),
      units: doc.units,
      hideLocks: true, // a page preview shows what prints: no editor padlocks
    });
    drawTitleBlock(ctx, cam, doc, undefined, at);
  }, [doc, version, height, plotOnly, at?.scale, at?.fit]);

  return <canvas ref={ref} className="block w-full border border-black bg-[#c0c0c0]" style={{ height }} aria-label="Page preview" />;
}
