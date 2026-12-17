// Top and left rulers in the drawing's units. 100% zoom is handled in the HUD;
// these just read the camera the viewport publishes when the view moves.
import { useEffect, useRef } from "react";
import type { UnitSystem } from "../kernel/types";
import { displayGridStep } from "../canvas/render";
import type { ViewSnap } from "../state/useCursorStore";
import { useCursorStore } from "../state/useCursorStore";
import { useDocumentStore } from "../state/useDocumentStore";
import { useLayoutStore } from "../state/layouts";
import { useToolStore } from "../state/useToolStore";

/** Decimal places needed to tell ticks `step` apart (step is in the displayed unit). */
function decimalsFor(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  for (let n = 0; n < 6; n++) {
    const k = step * 10 ** n;
    if (Math.abs(k - Math.round(k)) < 1e-6 * Math.max(1, k)) return n;
  }
  return 6;
}

/** `step` is the tick spacing in mm; precision follows it so close-zoom ticks never repeat a label. */
export function tickLabel(mm: number, units: UnitSystem, step = 0): string {
  if (Math.abs(mm) < 1e-6) return "0";
  const sign = mm < 0 ? "-" : "";
  const a = Math.abs(mm);
  const fmt = (v: number, unitStep: number, floor: number) => {
    const n = Math.max(floor, decimalsFor(unitStep));
    return String(Number(v.toFixed(n)));
  };
  if (units === "architectural" || units === "inches") {
    const inches = a / 25.4;
    if (units === "architectural" && inches >= 12 && step >= 25.4 * 12 * 0.01) {
      const feet = Math.round((inches / 12) * 100) / 100;
      return `${sign}${feet}'`;
    }
    return `${sign}${fmt(inches, step / 25.4, 2)}"`;
  }
  if (units === "engineering" || units === "feet") {
    return `${sign}${fmt(a / 304.8, step / 304.8, 2)}'`;
  }
  if (units === "mm") return `${sign}${fmt(a, step, 0)}`;
  if (units === "cm") return `${sign}${fmt(a / 10, step / 10, a >= 100 ? 0 : 1)}`;
  return `${sign}${fmt(a / 1000, step / 1000, a >= 10000 ? 0 : 2)}`;
}

/** Ruler setup: paper layouts read in paper mm with a 10 mm base step; the model uses doc units and the grid. */
export function rulerSetup(paper: boolean, units: UnitSystem, grid: number): { units: UnitSystem; grid: number } {
  return paper ? { units: "mm", grid: 10 } : { units, grid };
}

export function paint(canvas: HTMLCanvasElement, view: ViewSnap, units: UnitSystem, grid: number, side: "top" | "left") {
  if (![view.cx, view.cy, view.zoom, view.width, view.height].every(Number.isFinite) || !(view.zoom > 0) || !(view.width > 0) || !(view.height > 0)) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w < 2 || h < 2) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#000";
  ctx.lineWidth = 1;
  ctx.font = "9px Geneva, sans-serif";
  const { step, major } = displayGridStep(grid > 0 ? grid : 25.4, view.zoom, side === "top" ? 56 : 36);
  const sx = (x: number) => ((x - view.cx) * view.zoom + view.width / 2) * (w / view.width);
  const sy = (y: number) => ((view.height / 2 - (y - view.cy) * view.zoom) * h) / view.height;
  const lo = side === "top" ? view.cx - view.width / 2 / view.zoom : view.cy - view.height / 2 / view.zoom;
  const hi = side === "top" ? view.cx + view.width / 2 / view.zoom : view.cy + view.height / 2 / view.zoom;
  const start = Math.floor(lo / step) * step;
  let lastLabel = -1e9;
  ctx.beginPath();
  for (let v = start, n = 0; v <= hi + step && n < 2000; n++) {
    const cur = v;
    const next = v + step;
    if (next <= v) break;
    v = next;
    const p = side === "top" ? sx(cur) : sy(cur);
    if (p < -20 || p > (side === "top" ? w : h) + 20) continue;
    const isMajor = Math.abs(cur / major - Math.round(cur / major)) < 1e-3 || Math.abs(cur) < step * 0.25;
    const len = isMajor ? (side === "top" ? 12 : 14) : 6;
    if (side === "top") {
      ctx.moveTo(Math.round(p) + 0.5, h);
      ctx.lineTo(Math.round(p) + 0.5, h - len);
    } else {
      ctx.moveTo(w, Math.round(p) + 0.5);
      ctx.lineTo(w - len, Math.round(p) + 0.5);
    }
    const minGap = side === "top" ? 42 : 32;
    if (side === "top" ? p - lastLabel < minGap : Math.abs(p - lastLabel) < minGap) continue;
    lastLabel = p;
    const label = tickLabel(cur, units, step);
    if (side === "top") ctx.fillText(label, p + 2, 9);
    else {
      ctx.save();
      ctx.translate(11, p - 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(label, 0, 0);
      ctx.restore();
    }
  }
  ctx.stroke();
}

export function RulerCorner() {
  return <div className="h-[22px] w-[32px] shrink-0 border-r border-b border-black bg-white" />;
}

export function Ruler({ side }: { side: "top" | "left" }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const view = useCursorStore((s) => s.view);
  const units = useDocumentStore((s) => s.doc.units);
  const modelGrid = useToolStore((s) => s.settings.gridSpacing);
  const paper = useLayoutStore((s) => !!s.activeId);
  const { units: rUnits, grid } = rulerSetup(paper, units, modelGrid);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const draw = () => paint(c, view, rUnits, grid, side);
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [view, rUnits, grid, side]);
  return (
    <canvas
      ref={ref}
      aria-hidden
      className={side === "top" ? "h-[22px] min-w-0 flex-1 border-b border-black bg-white" : "h-full w-[32px] shrink-0 border-r border-black bg-white"}
    />
  );
}
