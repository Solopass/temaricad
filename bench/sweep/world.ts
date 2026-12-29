// The harness of `bun run sweep`: runs Agent Bridge tools the way the bridge does (routeCall, with the
// app's handlers behind it), no model and no window, and checks after every call what must always hold.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../../src/api/commands/png";
import { getCommand } from "../../src/api/registry";
import { storeSession } from "../../src/state/storeSession";
import { plotExtent } from "../../src/api/commands/files";
import { newDocument, useDocumentStore } from "../../src/state/useDocumentStore";
import { AgentToolError, runAgentTool, type AgentHost } from "../../src/agent/tools";
import { forgetAgentFiles } from "../../src/agent/fileTools";
import { routeCall } from "../../bridge/route";
import { ToolCallError } from "../../bridge/hub";
import { parseDocument, serializeDocument } from "../../src/io/nativeJson";
import { exportDxf } from "../../src/io/dxfCodec";
import type { CadDocument } from "../../src/kernel/types";

export const store = () => useDocumentStore.getState();
export const dir = mkdtempSync(join(tmpdir(), "temari-sweep-"));
export const cleanUp = () => rmSync(dir, { recursive: true, force: true });

const host: AgentHost = {
  unattended: true,
  confirm: async () => false,
  zoomFit: () => {},
  renderPng: async (width, layout) => {
    const r = getCommand("export.png")!.run(storeSession, { width, ...(layout ? { layout: layout.id } : {}) }) as { base64: string };
    return { png: new Uint8Array(Buffer.from(r.base64, "base64")), bbox: layout ? null : plotExtent(storeSession) };
  },
};

/** What the websocket does to a value. */
const wire = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

let raw: unknown; // the app's last answer, before JSON turns NaN into null
const hub = {
  call: async (name: string, args: unknown) => {
    raw = await runAgentTool(name, wire(args), host);
    return wire(raw);
  },
};

export interface Outcome {
  ok: boolean;
  data: any;
  error: string;
}

export type Sure = "high" | "medium" | "low";
export interface Failure {
  tool: string;
  what: string;
  expected: string;
  sure: Sure;
  call: string;
  setup: string;
}

export const send = (f: Failure) => console.log("FAIL " + JSON.stringify(f));
let setup = "";

export function start(doc: CadDocument = newDocument(), label = "empty drawing") {
  setup = label;
  store().load(structuredClone(doc));
  forgetAgentFiles();
}

const timeless = (s: string) => s.replace(/"savedAt":"[^"]*",?/, "");
export const snapshot = () => timeless(serializeDocument(store().doc));

export function report(tool: string, args: unknown, what: string, expected: string, sure: Sure) {
  // Long made-up names are cut short, so that findings stay readable and alike ones count as one.
  const short = (t: string) => t.replace(/x{20,}/g, "xxx…");
  const call = short(`${tool} ${JSON.stringify(args)}`);
  send({ tool, what: short(what).slice(0, 260), expected, sure, call: call.length > 300 ? call.slice(0, 300) + "…" : call, setup });
}

export function nonFinite(v: unknown, path: string, seen = new Set<unknown>()): string | null {
  if (typeof v === "number") return Number.isFinite(v) ? null : path;
  if (!v || typeof v !== "object" || seen.has(v)) return null;
  seen.add(v);
  for (const [k, x] of Object.entries(v)) {
    const hit = nonFinite(x, `${path}.${k}`, seen);
    if (hit) return hit;
  }
  return null;
}

const firstDifference = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `…${a.slice(Math.max(0, i - 60), i + 40)}… became …${b.slice(Math.max(0, i - 60), i + 40)}…`.replace(/\s+/g, " ");
};

const exportsChecked = new Set<string>();

/** After a change: it saves, reopens the same, exports, and one undo and redo are exact. */
export function checkChange(tool: string, args: unknown, before: string, after: string, steps: number) {
  const doc = store().doc;
  const bad = nonFinite(doc, "doc");
  if (bad) report(tool, args, `a number that is not finite in the drawing: ${bad}`, "only finite numbers", "high");
  try {
    // The order of fields may differ; their values may not.
    const again = timeless(serializeDocument(parseDocument(serializeDocument(doc)).doc));
    if (!Bun.deepEquals(JSON.parse(again), JSON.parse(after))) report(tool, args, `saving and reopening changes the drawing: ${firstDifference(after, again)}`, "the same drawing", "medium");
  } catch (e) {
    report(tool, args, `the saved drawing doesn't open: ${(e as Error).message}`, "it opens", "high");
  }
  // Exports are slow, so each different drawing is tried once.
  const key = String(Bun.hash(after));
  if (!exportsChecked.has(key)) {
    exportsChecked.add(key);
    if (doc.entities.length > 20000) report(tool, args, `the drawing now has ${doc.entities.length} objects`, "a refusal of a size this large", "medium");
    else
      try {
        exportDxf(doc, store().index.ctx ?? {});
        for (const l of doc.layouts ?? []) getCommand("export.pdf")!.run(storeSession, { layout: l.id });
      } catch (e) {
        report(tool, args, `export to DXF or PDF then fails: ${(e as Error).message}`, "it exports", "high");
      }
  }
  if (steps === 0) return void report(tool, args, "changed the drawing without an undo step", "one undo step", "medium");
  if (steps > 1) report(tool, args, `made ${steps} undo steps`, "one undo step per call", "medium");
  for (let i = 0; i < steps; i++) store().undo();
  const undone = snapshot();
  if (undone !== before) report(tool, args, `undo doesn't bring the drawing back: ${firstDifference(before, undone)}`, "the drawing as before the call", "medium");
  for (let i = 0; i < steps; i++) store().redo();
  const redone = snapshot();
  if (redone !== after) report(tool, args, `redo gives another drawing: ${firstDifference(after, redone)}`, "the drawing as after the call", "medium");
}

const LEAKS = /Unexpected error|\bundefined\b|\bNaN\b|\bInfinity\b|\[object |Cannot read|is not a function|is not iterable|Maximum call stack|\b(panels|draw|sheet|sheet\.text|underlay|revisions|sections|fixings|details|room|view|table|layout)\.(add|edit|delete|remove|set|info|list|cut|export|text|panels|sections|fixings|revision|details|flats)\b/;

/** Calls that ended an earlier try of this group (no memory, no end), so the rest can still run. */
export const skip = new Set<string>(JSON.parse(process.env.SWEEP_SKIP ?? "[]"));

/** One tool call as the bridge makes it, without any checks. A crash is thrown, a refusal is an answer. */
export async function plainCall(tool: string, args: unknown): Promise<Outcome> {
  try {
    return { ok: true, data: JSON.parse((await routeCall(hub, dir, tool, wire(args))).text), error: "" };
  } catch (e) {
    if (e instanceof ToolCallError || e instanceof AgentToolError) return { ok: false, data: null, error: e.message };
    throw e;
  }
}

/** One tool call with the standing checks. */
export async function call(tool: string, args: unknown = {}): Promise<Outcome> {
  const said = `${tool} ${JSON.stringify(args)}`.slice(0, 300);
  if (skip.has(said)) return { ok: false, data: null, error: "skipped: it stopped the run before" };
  console.log("RUN " + said);
  const before = snapshot();
  const depth = store().undoStack.length;
  const loads = store().doc;
  const t = performance.now();
  let out: Outcome;
  raw = undefined;
  try {
    const r = await routeCall(hub, dir, tool, wire(args));
    out = { ok: true, data: JSON.parse(r.text), error: "" };
  } catch (e) {
    const refusal = e instanceof ToolCallError || e instanceof AgentToolError;
    const message = (e as Error).message;
    out = { ok: false, data: null, error: message };
    if (!refusal) report(tool, args, `crashed: ${(e as Error).name}: ${message}`, "a refusal in plain words", "high");
  }
  const ms = performance.now() - t;
  if (ms > 5000) report(tool, args, `took ${Math.round(ms / 1000)} s`, "an answer or a refusal within seconds", "medium");
  const text = out.ok ? "" : out.error;
  if (LEAKS.test(text)) report(tool, args, `message has internal words: ${text}`, "plain words with tool names", "medium");
  if (out.ok) {
    const bad = nonFinite(raw, "result");
    if (bad) report(tool, args, `the answer has a number that is not finite: ${bad}`, "finite numbers", "high");
  }
  const after = snapshot();
  const replaced = ["new_drawing", "open_drawing", "undo", "run_cut_list_job", "run_hole_job", "carry_job"].includes(tool) || (store().undoStack.length === 0 && loads !== store().doc && depth > 0);
  if (after !== before && !replaced) {
    if (!out.ok) report(tool, args, `refused (${out.error.slice(0, 120)}) but the drawing changed: ${firstDifference(before, after)}`, "a refused call changes nothing", "high");
    else checkChange(tool, args, before, after, store().undoStack.length - depth);
  }
  return out;
}

/** Must work. */
export async function ok(tool: string, args: unknown = {}, sure: Sure = "medium"): Promise<any> {
  const r = await call(tool, args);
  if (!r.ok) report(tool, args, `refused: ${r.error}`, "it works", sure);
  return r.data;
}

/** Must be refused. */
export async function no(tool: string, args: unknown, why: string, sure: Sure = "medium"): Promise<void> {
  const r = await call(tool, args);
  if (r.ok) report(tool, args, `accepted: ${JSON.stringify(r.data).slice(0, 140)}`, `a refusal (${why})`, sure);
}

export function check(holds: boolean, tool: string, args: unknown, what: string, expected: string, sure: Sure = "medium") {
  if (!holds) report(tool, args, what, expected, sure);
}
