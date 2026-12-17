// The command registry: every action defined once, with a name, a JSON Schema
// for its arguments and a handler that runs on a Session. Commands take
// explicit ids and coordinates, never "the current selection", and each
// mutating command is one patch, so one undo step. The in-app command line,
// the CLI and (later) a live bridge and MCP server all call `execute`.
import type { Entity, Id, Layer, UnitSystem } from "../kernel/types";
import { formatLength, parseAngle, parseLength } from "../kernel/units";
import type { Vec2 } from "../kernel/vec";
import type { SessionLike } from "./session";

export type JsonSchema = Record<string, unknown>;

export type ErrorCode = "bad_args" | "not_found" | "locked" | "no_result" | "unknown_command" | "no_app" | "timeout" | "batch_failed" | "internal";

export class CommandError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export interface Command {
  name: string;
  summary: string;
  /** JSON Schema of the argument object. */
  args: JsonSchema;
  mutates: boolean;
  run(session: SessionLike, args: Record<string, unknown>): unknown;
}

export interface Changed {
  added: number;
  removed: number;
  replaced: number;
}

export type Envelope =
  | { ok: true; command: string; data: unknown; changed: Changed; warnings: string[]; doc: { revision: number; path?: string; dryRun?: boolean } }
  | { ok: false; command: string; error: { code: ErrorCode; message: string; details?: unknown } };

const commands = new Map<string, Command>();

export function register(cmd: Command) {
  if (commands.has(cmd.name)) throw new Error(`command ${cmd.name} registered twice`);
  commands.set(cmd.name, cmd);
}

export const listCommands = (): Command[] => [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
export const getCommand = (name: string): Command | undefined => commands.get(name);

/** Every command with its schema, for `tcad schema` and for generating tool definitions. */
export function describeCommands() {
  return listCommands().map(({ name, summary, args, mutates }) => ({ name, summary, args, mutates }));
}

const emptyChange = (): Changed => ({ added: 0, removed: 0, replaced: 0 });

/** Run one command and wrap the outcome in the standard envelope. Never throws. */
export function execute(session: SessionLike, name: string, args: Record<string, unknown> = {}): Envelope {
  const cmd = commands.get(name);
  if (!cmd) return { ok: false, command: name, error: { code: "unknown_command", message: `No command named "${name}".` } };
  const before = new Set(session.state.undoStack);
  const beforeEntities = session.state.doc?.entities?.length ?? 0;
  try {
    checkArgs(cmd, args);
    const data = cmd.run(session, args);
    const changed = emptyChange();
    // A command that commits pushes exactly one patch (an undo step); count its ops.
    const top = session.state.undoStack.at(-1);
    if (name === "undo") {
      // The undone patch moved onto the redo stack; its inverse is what was applied.
      for (const o of session.state.redoStack.at(-1)?.ops ?? []) {
        if (o.op === "add") changed.removed++;
        else if (o.op === "remove") changed.added++;
        else if (o.op === "replace") changed.replaced++;
      }
    } else if (name === "import.dxf" && args.merge !== true) {
      changed.added = session.state.doc.entities.length;
      changed.removed = beforeEntities;
    } else if (top && !before.has(top)) {
      for (const o of top.ops) {
        if (o.op === "add") changed.added++;
        else if (o.op === "remove") changed.removed++;
        else if (o.op === "replace") changed.replaced++;
      }
    }
    return { ok: true, command: name, data, changed, warnings: [], doc: { revision: session.state.version } };
  } catch (e) {
    if (e instanceof CommandError) return { ok: false, command: name, error: { code: e.code, message: e.message, details: e.details } };
    return { ok: false, command: name, error: { code: "internal", message: `Unexpected error: ${e instanceof Error ? e.message : String(e)}` } };
  }
}

function typeOk(t: string, v: unknown): boolean {
  switch (t) {
    case "string": return typeof v === "string";
    case "boolean": return typeof v === "boolean";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "array": return Array.isArray(v);
    case "object": return !!v && typeof v === "object" && !Array.isArray(v);
    case "null": return v === null;
    default: return true;
  }
}

function checkValue(key: string, v: unknown, sch: unknown) {
  if (!sch || typeof sch !== "object") return;
  const { type, enum: en, minimum, maximum, exclusiveMinimum } = sch as { type?: unknown; enum?: unknown; minimum?: unknown; maximum?: unknown; exclusiveMinimum?: unknown };
  if (type !== undefined) {
    const types = Array.isArray(type) ? type : [type];
    if (!types.some((t) => typeof t === "string" && typeOk(t, v))) throw new CommandError("bad_args", `"${key}" must be of type ${types.join(" or ")}.`, { argument: key, expected: types });
  }
  if (Array.isArray(en) && !en.some((x) => x === v)) throw new CommandError("bad_args", `"${key}" must be one of ${en.map((x) => JSON.stringify(x)).join(", ")}.`, { argument: key, allowed: en });
  if (typeof v === "number") {
    if (typeof minimum === "number" && v < minimum) throw new CommandError("bad_args", `"${key}" must be at least ${minimum}.`, { argument: key });
    if (typeof exclusiveMinimum === "number" && !(v > exclusiveMinimum)) throw new CommandError("bad_args", `"${key}" must be greater than ${exclusiveMinimum}.`, { argument: key });
    if (typeof maximum === "number" && v > maximum) throw new CommandError("bad_args", `"${key}" must be at most ${maximum}.`, { argument: key });
  }
}

function checkArgs(cmd: Command, args: Record<string, unknown>) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new CommandError("bad_args", "Arguments must be an object.");
  const schema = cmd.args as { properties?: Record<string, unknown>; required?: string[] };
  for (const key of schema.required ?? []) {
    if (args[key] === undefined) throw new CommandError("bad_args", `Missing argument "${key}".`, { argument: key });
  }
  const known = schema.properties ?? {};
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(known, key)) throw new CommandError("bad_args", `Unknown argument "${key}".`, { argument: key, allowed: Object.keys(known) });
    if (args[key] !== undefined) checkValue(key, args[key], (known as Record<string, unknown>)[key]);
  }
}

// ---------------------------------------------------------------- argument parsing

/**
 * A length: a number, or text such as `12'-6"`, `3 m`, `24 + 3/16`. A bare number is
 * always millimetres, whatever the drawing displays, so `100,0` means the same
 * thing in every drawing. Write the unit to get anything else.
 */
export function lengthArg(v: unknown, _units: UnitSystem, name: string): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    try {
      const n = parseLength(v, "mm");
      if (Number.isFinite(n)) return n;
    } catch {
      /* fall through */
    }
  }
  throw new CommandError("bad_args", `"${name}" must be a length (mm number or unit text), got ${JSON.stringify(v)}.`, { argument: name });
}

/** A point: [x, y], "x,y" or {x, y}. */
export function pointArg(v: unknown, units: UnitSystem, name: string): Vec2 {
  let parts: unknown[] | null = null;
  if (Array.isArray(v) && v.length === 2) parts = v;
  else if (typeof v === "string" && v.split(",").length === 2) parts = v.split(",");
  else if (v && typeof v === "object" && "x" in v && "y" in v) parts = [(v as Vec2).x, (v as Vec2).y];
  if (!parts) throw new CommandError("bad_args", `"${name}" must be a point: [x, y], "x,y" or {x, y}.`, { argument: name });
  return { x: lengthArg(parts[0], units, name), y: lengthArg(parts[1], units, name) };
}

/** An angle in degrees (number or text such as "45°"); returned in radians. */
export function angleArg(v: unknown, name: string): number {
  if (typeof v === "number" && Number.isFinite(v)) return (v * Math.PI) / 180;
  if (typeof v === "string") {
    try {
      const a = parseAngle(v);
      if (Number.isFinite(a)) return a;
    } catch {
      /* fall through */
    }
  }
  throw new CommandError("bad_args", `"${name}" must be an angle in degrees.`, { argument: name });
}

export function idsArg(v: unknown, name: string): Id[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return [...new Set(v as Id[])];
  throw new CommandError("bad_args", `"${name}" must be an id or a list of ids.`, { argument: name });
}

/** Look up an entity by id or fail with not_found. */
export function entityById(session: SessionLike, id: Id): Entity {
  const e = session.doc.entities.find((x) => x.id === id);
  if (!e) throw new CommandError("not_found", `No entity with id "${id}".`, { id });
  return e;
}

/** Look up a layer by id or name, or fail with not_found. */
export function layerByRef(session: SessionLike, ref: unknown): Layer {
  const l = session.doc.layers.find((x) => x.id === ref || x.name === ref);
  if (!l) throw new CommandError("not_found", `No layer "${String(ref)}".`, { layer: ref });
  return l;
}

/** Throws a `locked` error when the layer is locked or frozen: nothing may be created, changed or moved there. */
export function assertLayerWritable(layer: Layer): void {
  if (layer.locked || layer.frozen) {
    throw new CommandError("locked", `Layer "${layer.name}" is ${layer.locked ? "locked" : "frozen"}.`, { layer: layer.id });
  }
}

/** Entities for these ids; refuses locked ones, which the UI never lets you edit either. */
/**
 * The symbol instance being edited in place is hidden behind its edit buffer, so no command may touch it
 * (the buffer entities themselves stay editable). Inlined rather than importing state/symbolEditOps, which would cycle.
 */
export function rejectEditingInstance(session: SessionLike, ents: readonly Entity[]): void {
  const editingId = session.doc.entities.find((x) => x.bufferOf && x.bufferInst)?.bufferInst;
  if (editingId !== undefined && ents.some((e) => e.id === editingId))
    throw new CommandError("locked", `Symbol instance "${editingId}" is being edited in place.`, { ids: [editingId] });
}

export function editableEntities(session: SessionLike, ids: unknown, name = "ids"): Entity[] {
  const ents = idsArg(ids, name).map((id) => entityById(session, id));
  rejectEditingInstance(session, ents);
  const layerBlocked = (e: Entity) => {
    const l = session.doc.layers.find((x) => x.id === e.layerId);
    return !!l && !!(l.locked || l.frozen);
  };
  const locked = ents.filter((e) => e.locked || layerBlocked(e));
  if (locked.length) throw new CommandError("locked", `Locked: ${locked.map((e) => e.id).join(", ")}.`, { ids: locked.map((e) => e.id) });
  return ents;
}

/** Millimetres plus the same length in the drawing's units. */
export const lengthOut = (mm: number, units: UnitSystem) => ({ mm, text: formatLength(mm, units) });
