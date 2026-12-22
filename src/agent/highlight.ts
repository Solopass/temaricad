// What the agent just added or changed, marked on the drawing for a few seconds.
import type { Id } from "../kernel/types";
import type { Patch } from "../state/ops";

const HOLD = 2500;
const FADE = 1000;
/** The fade is drawn in this many steps, so an idle canvas isn't redrawn for every frame. */
const LEVELS = 10;

let batches: { ids: Set<Id>; at: number }[] = [];

const stillness = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 1 while fresh, then down to 0. Without a fade for people who asked for less motion. */
function strength(at: number, now: number): number {
  const left = 1 - (now - at - HOLD) / FADE;
  return left >= 1 ? 1 : left <= 0 || stillness() ? 0 : Math.ceil(left * LEVELS) / LEVELS;
}

/** Mark the objects these steps added or changed. */
export function highlightSteps(steps: Patch[], now = performance.now()) {
  const ids = new Set(steps.flatMap((p) => p.ops.flatMap((o) => (o.op === "add" ? [o.entity.id] : o.op === "replace" ? [o.after.id] : []))));
  if (ids.size) batches.push({ ids, at: now });
}

/** The marked objects and how strongly to show each (0 to 1). */
export function highlighted(now = performance.now()): Map<Id, number> {
  const out = new Map<Id, number>();
  for (const b of batches) for (const id of b.ids) out.set(id, Math.max(out.get(id) ?? 0, strength(b.at, now)));
  return out;
}

/** Changes whenever the marks look different, and is empty when there are none. */
export function highlightFrame(now = performance.now()): string {
  if (!batches.length) return "";
  batches = batches.filter((b) => strength(b.at, now) > 0);
  return batches.map((b) => `${b.at}:${strength(b.at, now)}`).join();
}
