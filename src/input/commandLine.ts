// What you can type in the command line: a command name, or a point.
// Points are absolute (`100,50`), relative (`@10,20`), or polar (`@50<45`).
import type { ToolId } from "../state/useToolStore";
import type { UnitSystem } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { add, fromAngle } from "../kernel/vec";
import { parseAngle, parseLength } from "../kernel/units";

export interface ToolCommand {
  type: "tool";
  tool: ToolId;
  method?: string;
}

export interface RunCommand {
  type: "run";
  id: string;
}

export type CommandAction = ToolCommand | RunCommand;

const ALIASES: Record<string, CommandAction> = {
  L: { type: "tool", tool: "line" },
  LINE: { type: "tool", tool: "line" },
  PL: { type: "tool", tool: "polygon" },
  POLYGON: { type: "tool", tool: "polygon" },
  C: { type: "tool", tool: "circle" },
  CIRCLE: { type: "tool", tool: "circle" },
  A: { type: "tool", tool: "arc" },
  ARC: { type: "tool", tool: "arc" },
  REC: { type: "tool", tool: "rect" },
  RECTANGLE: { type: "tool", tool: "rect" },
  EL: { type: "tool", tool: "ellipse" },
  ELLIPSE: { type: "tool", tool: "ellipse" },
  SPL: { type: "tool", tool: "spline" },
  SPLINE: { type: "tool", tool: "spline" },
  M: { type: "tool", tool: "modify", method: "move" },
  MOVE: { type: "tool", tool: "modify", method: "move" },
  CO: { type: "tool", tool: "modify", method: "copy" },
  CP: { type: "tool", tool: "modify", method: "copy" },
  COPY: { type: "tool", tool: "modify", method: "copy" },
  MI: { type: "tool", tool: "modify", method: "mirror" },
  MIRROR: { type: "tool", tool: "modify", method: "mirror" },
  S: { type: "tool", tool: "modify", method: "stretch" },
  STRETCH: { type: "tool", tool: "modify", method: "stretch" },
  TR: { type: "tool", tool: "trim" },
  TRIM: { type: "tool", tool: "trim" },
  EX: { type: "tool", tool: "extend" },
  EXTEND: { type: "tool", tool: "extend" },
  O: { type: "tool", tool: "offset" },
  OFFSET: { type: "tool", tool: "offset" },
  F: { type: "tool", tool: "fillet" },
  FILLET: { type: "tool", tool: "fillet" },
  CHA: { type: "tool", tool: "chamfer" },
  CHAMFER: { type: "tool", tool: "chamfer" },
  DIM: { type: "tool", tool: "dimension" },
  DIMENSION: { type: "tool", tool: "dimension" },
  H: { type: "tool", tool: "hatch" },
  HATCH: { type: "tool", tool: "hatch" },
  MT: { type: "tool", tool: "match" },
  MATCH: { type: "tool", tool: "match" },
  MEA: { type: "tool", tool: "measure" },
  MEASURE: { type: "tool", tool: "measure" },
  RO: { type: "run", id: "arrange.rotate" },
  ROTATE: { type: "run", id: "arrange.rotate" },
  SC: { type: "run", id: "arrange.scale" },
  SCALE: { type: "run", id: "arrange.scale" },
  J: { type: "run", id: "edit.join" },
  JOIN: { type: "run", id: "edit.join" },
  Z: { type: "run", id: "view.fit" },
  ZOOM: { type: "run", id: "view.fit" },
};

export function resolveCommand(text: string): CommandAction | null {
  const key = text.trim().toUpperCase().replace(/\s+/g, "");
  return ALIASES[key] ?? null;
}

function pair(text: string): [string, string] | null {
  const parts = text.split(",").map((s) => s.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return [parts[0], parts[1]];
}

/** A typed point, or null when the text is not a coordinate. Throws if it looks like one but the numbers are bad. */
export function parseCoord(text: string, units: UnitSystem, base: Vec2): Vec2 | null {
  const raw = text.trim();
  if (!raw) return null;
  const polar = /^@([^<]+)<(.+)$/.exec(raw);
  if (polar) {
    const dist = parseLength(polar[1], units);
    const ang = parseAngle(polar[2]);
    return add(base, fromAngle(ang, dist));
  }
  if (raw.startsWith("@")) {
    const xy = pair(raw.slice(1));
    if (!xy) return null;
    return { x: base.x + parseLength(xy[0], units), y: base.y + parseLength(xy[1], units) };
  }
  if (raw.includes(",")) {
    const xy = pair(raw);
    if (!xy) return null;
    return { x: parseLength(xy[0], units), y: parseLength(xy[1], units) };
  }
  return null;
}

export type CommandInput =
  | { type: "repeat" }
  | { type: "finish" }
  | { type: "point"; p: Vec2 }
  | { type: "action"; action: CommandAction }
  | { type: "unknown"; text: string };

/** What Enter should do with the command-line text. */
export function interpretInput(text: string, opts: { units: UnitSystem; base: Vec2; busy: boolean }): CommandInput {
  const raw = text.trim();
  if (!raw) return opts.busy ? { type: "finish" } : { type: "repeat" };
  if (raw.includes(",") || raw.startsWith("@")) {
    const p = parseCoord(raw, opts.units, opts.base);
    if (p) return { type: "point", p };
  }
  const action = resolveCommand(raw);
  if (action) return { type: "action", action };
  return { type: "unknown", text: raw };
}
