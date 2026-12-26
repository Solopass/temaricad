// Arrange ▸ Outside Views, Building Section, Wall Section, Foundation Plan, Roof Framing Plan and Roof Plan: open their windows. That of the roof takes selected rectangles as the posts of porches.
import type { Rect } from "../kernel/roof";
import type { CadDocument, Id } from "../kernel/types";

export const openElevations = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "elevations.open" }));
export const openSection = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "section.open" }));
export const openWallSection = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "wallSection.open" }));
export const openFoundation = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "foundation.open" }));
export const openFraming = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "framing.open" }));
export const openRoof = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "roof.open" }));

/** Level rectangles among the selected objects, drawn as rectangles or as closed lines. */
export function selectedRects(doc: CadDocument, selection: ReadonlySet<Id>): Rect[] {
  return doc.entities.flatMap((e): Rect[] => {
    if (!selection.has(e.id)) return [];
    if (e.kind === "rect") {
      const turns = e.rotation / (Math.PI / 2);
      if (Math.abs(turns - Math.round(turns)) > 1e-6) return [];
      const [w, h] = Math.round(turns) % 2 ? [e.height, e.width] : [e.width, e.height];
      return [{ minX: e.center.x - w / 2, minY: e.center.y - h / 2, maxX: e.center.x + w / 2, maxY: e.center.y + h / 2 }];
    }
    if (e.kind !== "polyline" || !e.closed || e.points.length !== 4 || e.bulges?.some(Boolean) || e.roof) return [];
    const [xs, ys] = [e.points.map((p) => p.x), e.points.map((p) => p.y)];
    const r = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
    const corner = (p: { x: number; y: number }) => Math.min(p.x - r.minX, r.maxX - p.x) < 1 && Math.min(p.y - r.minY, r.maxY - p.y) < 1;
    return e.points.every(corner) ? [r] : [];
  });
}
