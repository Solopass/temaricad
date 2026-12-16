// Move, resize, add, and delete paper-space viewports. Pure, so the pointer
// code and the tests share one set of rules.
import type { Layout, PaperViewport } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { newId } from "./useDocumentStore";

export type ViewportGrip = "move" | "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

const BAND = 3;
const MIN = 8;

export interface FrameHit {
  id: string;
  grip: ViewportGrip;
}

function onFrame(vp: PaperViewport, p: Vec2): boolean {
  const insideOuter = p.x >= vp.x - BAND && p.x <= vp.x + vp.w + BAND && p.y >= vp.y - BAND && p.y <= vp.y + vp.h + BAND;
  const deep = p.x > vp.x + BAND && p.x < vp.x + vp.w - BAND && p.y > vp.y + BAND && p.y < vp.y + vp.h - BAND;
  return insideOuter && !deep;
}

function gripAt(vp: PaperViewport, p: Vec2): ViewportGrip {
  const near = (a: number, b: number) => Math.abs(a - b) <= BAND + 1;
  const left = near(p.x, vp.x);
  const right = near(p.x, vp.x + vp.w);
  const bottom = near(p.y, vp.y);
  const top = near(p.y, vp.y + vp.h);
  if (left && bottom) return "sw";
  if (right && bottom) return "se";
  if (left && top) return "nw";
  if (right && top) return "ne";
  if (bottom && near(p.x, vp.x + vp.w / 2)) return "s";
  if (top && near(p.x, vp.x + vp.w / 2)) return "n";
  if (left && near(p.y, vp.y + vp.h / 2)) return "w";
  if (right && near(p.y, vp.y + vp.h / 2)) return "e";
  return "move";
}

/** Topmost viewport whose border (not its interior) is under the paper point. */
export function hitViewportFrame(layout: Layout, paper: Vec2): FrameHit | null {
  for (let i = layout.viewports.length - 1; i >= 0; i--) {
    const vp = layout.viewports[i];
    if (onFrame(vp, paper)) return { id: vp.id, grip: gripAt(vp, paper) };
  }
  return null;
}

function clampSize(x: number, y: number, w: number, h: number, west: boolean, south: boolean): Pick<PaperViewport, "x" | "y" | "w" | "h"> {
  if (w < MIN) {
    if (west) x -= MIN - w;
    w = MIN;
  }
  if (h < MIN) {
    if (south) y -= MIN - h;
    h = MIN;
  }
  return { x, y, w, h };
}

/** `from` is the paper point where the drag started; `vp` is the viewport at that moment. */
export function dragViewport(vp: PaperViewport, grip: ViewportGrip, from: Vec2, to: Vec2): PaperViewport {
  if (vp.locked) return vp;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (grip === "move") return { ...vp, x: vp.x + dx, y: vp.y + dy };
  let { x, y, w, h } = vp;
  const west = grip === "w" || grip === "nw" || grip === "sw";
  const east = grip === "e" || grip === "ne" || grip === "se";
  const south = grip === "s" || grip === "sw" || grip === "se";
  const north = grip === "n" || grip === "nw" || grip === "ne";
  if (west) {
    x += dx;
    w -= dx;
  }
  if (east) w += dx;
  if (south) {
    y += dy;
    h -= dy;
  }
  if (north) h += dy;
  return { ...vp, ...clampSize(x, y, w, h, west, south) };
}

/** Another window on the same model centre, offset so it doesn't sit on the last one. */
export function addViewport(layout: Layout, paper: { w: number; h: number }): Layout {
  const last = layout.viewports[layout.viewports.length - 1];
  const w = 60;
  const h = 45;
  const x = Math.max(8, Math.min(paper.w - w - 8, (last?.x ?? 12) + 14));
  const y = Math.max(8, Math.min(paper.h - h - 8, (last?.y ?? 36) + 14));
  const vp: PaperViewport = {
    id: newId(),
    x,
    y,
    w,
    h,
    cx: last?.cx ?? 0,
    cy: last?.cy ?? 0,
    scale: last?.scale ?? 1,
  };
  return { ...layout, viewports: [...layout.viewports, vp] };
}

/** Drop one viewport. The last remaining window stays. */
export function deleteViewport(layout: Layout, id: string): Layout | null {
  const vp = layout.viewports.find((v) => v.id === id);
  if (!vp || vp.locked || layout.viewports.length < 2) return null;
  return { ...layout, viewports: layout.viewports.filter((v) => v.id !== id) };
}

export function setViewportLock(layout: Layout, id: string, locked: boolean): Layout {
  return { ...layout, viewports: layout.viewports.map((v) => (v.id === id ? { ...v, locked: locked || undefined } : v)) };
}

export function setViewportScale(layout: Layout, id: string, scale: number): Layout {
  if (!Number.isFinite(scale) || scale <= 0) return layout;
  const next = Math.max(1e-3, scale);
  return { ...layout, viewports: layout.viewports.map((v) => (v.id === id ? { ...v, scale: next } : v)) };
}
