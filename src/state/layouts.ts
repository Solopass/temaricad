// Paper-space layouts: tabs, viewports, and the conversion between paper millimetres
// and model millimetres. Which tab is open is view state; the layouts themselves
// are part of the drawing and undo.
import { create } from "zustand";
import type { CadDocument, LayerOverride, Layout, PaperViewport } from "../kernel/types";
import { withLayerOverride } from "../kernel/viewportLayers";
import type { Vec2 } from "../kernel/vec";
import { entityBBox, unionBox } from "../kernel/prims";
import { newId, useDocumentStore } from "./useDocumentStore";
import { sheetRoom } from "./titleBlock";
import { activeScale, besidePage, normalizeSheet, paperMm } from "./sheetModel";

interface LayoutState {
  activeId: string | null;
  /** Viewport frame selected on the open layout. Not an undo step. */
  selectedVpId: string | null;
  setActive(id: string | null): void;
  setSelected(id: string | null): void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  activeId: null,
  selectedVpId: null,
  setActive: (activeId) => set({ activeId, selectedVpId: null }),
  setSelected: (selectedVpId) => set({ selectedVpId }),
}));

/** The layout tab that is open, or null while the drawing is in model space. */
export function activeLayout(doc: CadDocument): Layout | null {
  const id = useLayoutStore.getState().activeId;
  if (!id) return null;
  return doc.layouts?.find((l) => l.id === id) ?? null;
}

export function paperToModel(vp: PaperViewport, paper: Vec2): Vec2 {
  return {
    x: vp.cx + (paper.x - (vp.x + vp.w / 2)) * vp.scale,
    y: vp.cy + (paper.y - (vp.y + vp.h / 2)) * vp.scale,
  };
}

export function modelToPaper(vp: PaperViewport, model: Vec2): Vec2 {
  return {
    x: vp.x + vp.w / 2 + (model.x - vp.cx) / vp.scale,
    y: vp.y + vp.h / 2 + (model.y - vp.cy) / vp.scale,
  };
}

/** The topmost viewport that contains a paper-space point. */
export function viewportAt(layout: Layout, paper: Vec2): PaperViewport | null {
  for (let i = layout.viewports.length - 1; i >= 0; i--) {
    const vp = layout.viewports[i];
    if (paper.x >= vp.x && paper.x <= vp.x + vp.w && paper.y >= vp.y && paper.y <= vp.y + vp.h) return vp;
  }
  return null;
}

function contentCenter(doc: CadDocument): Vec2 {
  const ctx = useDocumentStore.getState().index.ctx;
  let box: ReturnType<typeof entityBBox> = null;
  // Same rule as the plot extent: skip guides, symbol-edit buffers and hidden, frozen or no-plot layers.
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  const beside = besidePage(doc);
  for (const e of doc.entities) {
    if (e.kind === "guide" || e.bufferOf || e.bufferInst || hidden.has(e.layerId) || beside(e)) continue;
    const b = entityBBox(e, ctx);
    if (b) box = box ? unionBox(box, b) : b;
  }
  if (box) return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const paper = paperMm(normalizeSheet(doc.sheet));
  const k = activeScale(doc);
  return { x: (paper.w * k) / 2, y: (paper.h * k) / 2 };
}

/** A sheet with a general view and a closer detail view, plus room for the title block. */
export function makeLayout(doc: CadDocument, name: string): Layout {
  const paper = paperMm(normalizeSheet(doc.sheet));
  const k = activeScale(doc);
  const c = contentCenter(doc);
  const room = sheetRoom(doc, paper);
  const detailW = 70;
  const mainW = Math.max(40, room.w - detailW - 6);
  return {
    id: newId(),
    name,
    viewports: [
      { id: newId(), x: room.x, y: room.y, w: mainW, h: room.h, cx: c.x, cy: c.y, scale: k },
      {
        id: newId(),
        x: room.x + room.w - detailW,
        y: room.y + Math.max(0, room.h - 55),
        w: detailW,
        h: Math.min(55, room.h),
        cx: c.x,
        cy: c.y,
        scale: Math.max(k / 4, 0.01),
      },
    ],
  };
}

function commitLayouts(label: string, before: Layout[] | undefined, after: Layout[] | undefined) {
  useDocumentStore.getState().commit({ label, ops: [{ op: "docProps", before: { layouts: before }, after: { layouts: after } }] });
}

export function addLayout(): Layout {
  const doc = useDocumentStore.getState().doc;
  const prev = doc.layouts;
  let n = (prev?.length ?? 0) + 1;
  while (prev?.some((x) => x.name === `Layout ${n}`)) n++;
  const layout = makeLayout(doc, `Layout ${n}`);
  commitLayouts("New Layout", prev, [...(prev ?? []), layout]);
  return layout;
}

/** `place`: where it goes among the sheets, from 1. */
export function updateLayout(next: Layout, place?: number) {
  const prev = useDocumentStore.getState().doc.layouts ?? [];
  const cur = prev.find((l) => l.id === next.id);
  // Nothing changed (e.g. OK in the Scales dialog untouched): no undo step, drawing stays clean.
  if (!cur) return;
  const rest = prev.filter((l) => l !== cur);
  const at = place === undefined ? prev.indexOf(cur) : Math.max(0, Math.min(place - 1, rest.length));
  const after = [...rest.slice(0, at), next, ...rest.slice(at)];
  if (JSON.stringify(prev) !== JSON.stringify(after)) commitLayouts("Change Layout", prev, after);
}

/** Freeze or recolour one layer in one viewport only (undefined clears it). One undo step. */
export function setViewportLayerOverride(layoutId: string, vpId: string, layerId: string, o: LayerOverride | undefined) {
  const prev = useDocumentStore.getState().doc.layouts ?? [];
  const layout = prev.find((l) => l.id === layoutId);
  const vp = layout?.viewports.find((v) => v.id === vpId);
  if (!layout || !vp) return;
  const overrides = withLayerOverride(vp, layerId, o);
  // Same overrides as now (e.g. resetting a layer with none): no undo step.
  if (JSON.stringify(vp.layerOverrides ?? {}) === JSON.stringify(overrides ?? {})) return;
  const next: PaperViewport = { ...vp };
  if (overrides) next.layerOverrides = overrides;
  else delete next.layerOverrides;
  commitLayouts("Viewport Layer", prev, prev.map((l) => (l.id === layoutId ? { ...l, viewports: l.viewports.map((v) => (v.id === vpId ? next : v)) } : l)));
}

export function removeLayout(id: string) {
  const prev = useDocumentStore.getState().doc.layouts ?? [];
  if (!prev.some((l) => l.id === id)) return;
  const next = prev.filter((l) => l.id !== id);
  commitLayouts("Delete Layout", prev, next.length ? next : undefined);
  if (useLayoutStore.getState().activeId === id) useLayoutStore.getState().setActive(null);
}
