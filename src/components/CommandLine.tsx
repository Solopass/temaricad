// Command line: type LINE, MOVE, or a point. Enter and Space do the same thing.
// Up and down walk back through what you typed.
import { useRef, useState } from "react";
import { useCursorStore } from "../state/useCursorStore";
import { useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { viewportRef } from "../canvas/controller";
import { runCommand } from "../input/runCommand";
import { interpretInput, resolveCommand, type CommandAction } from "../input/commandLine";
import { execute, getCommand } from "../api/commands";
import { parseCall, rawArgs } from "../api/lineSyntax";
import { storeSession } from "../state/storeSession";
import { postNotice } from "../state/notices";

/** Arguments that take an id/tag or a list of them, as in the CLI (src/cli/run.ts): `ids=123` is the id "123", not a number. */
const STRING_OR_LIST_FLAGS = new Set(["ids", "cutters", "boundaries", "attach", "tag", "tags"]);

interface RegistryProbe {
  get: (name: string) => { args?: unknown } | undefined;
  isAlias: (name: string) => boolean;
}

const defaultProbe: RegistryProbe = {
  get: (n) => getCommand(n) as { args?: unknown } | undefined,
  isAlias: (n) => !!resolveCommand(n),
};

function schemaInfo(cmd: { args?: unknown }): { accepts: boolean; required: boolean } {
  const a = (cmd.args ?? {}) as { properties?: Record<string, unknown>; required?: unknown[] };
  return { accepts: Object.keys(a.properties ?? {}).length > 0, required: (a.required?.length ?? 0) > 0 };
}

/** The text typed after `key=` (so `id=007` stays "007" instead of the number 7). */
/** Should this typed line go to the registry rather than the interactive command line? */
export function shouldRunRegistryLine(line: string, probe: RegistryProbe = defaultProbe): boolean {
  const t = line.trim();
  if (!t) return false;
  const first = t.split(/\s+/)[0];
  if (first.includes(".") || /\S=/.test(t.slice(first.length))) return true;
  const cmd = probe.get(first);
  if (!cmd || probe.isAlias(first)) return false;
  return !schemaInfo(cmd).required;
}

/** Should Space submit the line (as Enter does)? Not while typing arguments to a registry command. */
export function shouldSubmitOnSpace(text: string, probe: RegistryProbe = defaultProbe): boolean {
  if (/[.=]/.test(text)) return false;
  const first = text.trim().split(/\s+/)[0];
  if (first && /^[a-z][\w-]*$/i.test(first)) {
    const cmd = probe.get(first);
    if (cmd && !probe.isAlias(first) && schemaInfo(cmd).accepts) return false;
  }
  // Only a bare command word (or an empty line, for repeat) submits; coordinates and unit
  // expressions such as `12'-4 3/8",0` or `3 m, 2 m` contain spaces and must stay typeable.
  const t = text.trim();
  return t === "" || resolveCommand(t) !== null;
}

export function CommandLine() {
  const prompt = useCursorStore((s) => s.prompt);
  const units = useDocumentStore((s) => s.doc.units);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const hist = useRef<string[]>([]);
  const at = useRef(-1);
  const last = useRef<CommandAction | null>(null);

  const apply = (action: CommandAction) => {
    last.current = action;
    const v = viewportRef.current;
    if (action.type === "tool") {
      const tools = useToolStore.getState();
      if (action.method) tools.setMethod(action.tool, action.method);
      else tools.setTool(action.tool);
      return;
    }
    runCommand(action.id, {
      zoomBy: (f) => v?.zoomBy(f),
      zoomFit: () => v?.zoomFit(),
      zoomSelection: () => v?.zoomSelection(),
      zoomWindow: () => v?.startZoomWindow(),
      previousView: () => v?.previousView(),
      fitSheet: () => v?.fitSheet(),
      cancelTool: () => v?.cancelCurrentTool(),
    });
  };

  /** `name key=value ...` calls into the command registry (the same commands the CLI uses). */
  const runRegistryLine = (line: string): boolean => {
    if (!shouldRunRegistryLine(line)) return false;
    const call = parseCall(line, (n) => !!getCommand(n));
    // `draw.circle ...` is explicitly a registry call: say what is wrong rather than reading it as a point.
    const explicit = /^[a-z][\w-]*\.[\w.-]*$/i.test(line.trim().split(/\s+/)[0]);
    if (!call || !getCommand(call.name)) {
      if (!explicit) return false;
      setError(call ? `Unknown command “${call.name}”.` : `Could not read “${line.trim()}”. Use name key=value ...`);
      return true;
    }
    const props = (getCommand(call.name)?.args as { properties?: Record<string, { type?: unknown }> } | undefined)?.properties ?? {};
    const args = { ...call.args };
    const raw = rawArgs(line);
    for (const [k, v] of Object.entries(args)) {
      if (STRING_OR_LIST_FLAGS.has(k)) {
        const ok = typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"));
        const next = ok ? v : (raw[k] ?? String(v));
        // `tags` is an array in the schema, so a single `tags=wall` becomes ["wall"].
        args[k] = k === "tags" && typeof next === "string" ? [next] : next;
        continue;
      }
      // A string-typed property (also a nullable one, like style's color) keeps what was typed, even when it reads as a number or boolean.
      const t = props[k]?.type;
      const takesString = t === "string" || (Array.isArray(t) && t.includes("string"));
      // A typed null only clears a property that accepts null; elsewhere it is the text "null".
      const allowsNull = Array.isArray(t) && t.includes("null");
      if (takesString && typeof v !== "string" && !(v === null && allowsNull)) args[k] = raw[k] ?? String(v);
    }
    const res = execute(storeSession, call.name, args);
    if (!res.ok) {
      setError(res.error.message);
      return true;
    }
    const created = (res.data as { created?: string[] } | null)?.created;
    postNotice(created?.length ? `${call.name}: ${created.join(", ")}` : `${call.name}: done`);
    setError("");
    return true;
  };

  const submit = (raw: string) => {
    const base = viewportRef.current?.currentFrom() ?? { x: 0, y: 0 };
    const busy = viewportRef.current?.toolBusy() ?? false;
    const trimmed = raw.trim();
    if (trimmed) hist.current = [trimmed, ...hist.current.filter((h) => h !== trimmed)].slice(0, 40);
    at.current = -1;
    setText("");
    // Registry calls first, so `draw.circle center=100,50 r=24` is not read as a point.
    if (trimmed && runRegistryLine(trimmed)) return;
    let result: ReturnType<typeof interpretInput>;
    try {
      result = interpretInput(raw, { units, base, busy });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    if (result.type === "finish") viewportRef.current?.finishCommand();
    else if (result.type === "repeat") {
      if (last.current) apply(last.current);
    } else if (result.type === "point") viewportRef.current?.typedPoint(result.p);
    else if (result.type === "action") apply(result.action);
    else {
      setError(`Unknown command “${result.text}”. Try LINE, MOVE, COPY, TRIM.`);
      return;
    }
    setError("");
  };

  return (
    <form
      className="flex h-[22px] items-center gap-2 border-t border-black bg-white px-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit(text);
      }}
    >
      <span className="max-w-[40%] truncate text-[11px] text-[#333]" title={error || prompt}>
        {error || prompt || "Command"}
      </span>
      <input
        aria-label="Command line"
        className="mac-field min-w-0 flex-1 font-mono text-[11px]"
        style={{ color: error ? "#9b1c1c" : undefined }}
        value={text}
        placeholder="LINE, MOVE, 100,50, @10,0, @50<45"
        onChange={(e) => {
          setText(e.target.value);
          setError("");
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            if (text) {
              setText("");
              setError("");
            } else viewportRef.current?.cancelCurrentTool();
            return;
          }
          if (e.key === " " && shouldSubmitOnSpace(text) && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            submit(text);
            return;
          }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const dir = e.key === "ArrowUp" ? 1 : -1;
            const next = Math.max(-1, Math.min(hist.current.length - 1, at.current + dir));
            at.current = next;
            setText(next < 0 ? "" : hist.current[next]);
          }
        }}
      />
    </form>
  );
}
