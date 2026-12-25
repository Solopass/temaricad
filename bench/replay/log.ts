// Reads the log of a test run (events.jsonl) into steps that can be played again. The ids of that night mean nothing
// today, so an id in a call is written as the place it came from: "@3.added.0.id" is what step 3 now gives there.
export interface Step {
  tool: string;
  args: unknown;
  /** The call was refused in the log, too. */
  refused?: true;
}

const REF = /^@(\d+)\.(.+)$/;

/** Every text in an answer, with its place. */
function* texts(v: unknown, path = ""): Generator<[string, string]> {
  if (typeof v === "string") yield [path, v];
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) yield* texts(x, path ? `${path}.${k}` : k);
}

const swap = (v: unknown, to: (s: string) => unknown): unknown =>
  typeof v === "string" ? to(v) : Array.isArray(v) ? v.map((x) => swap(x, to)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, to)])) : v;

const parsed = (s: unknown): unknown => {
  if (typeof s !== "string") return s;
  try { return JSON.parse(s); } catch { return undefined; }
};

/** TemariCad's own ids: "e", "l", "g"… and letters and digits. A name such as "window" or "W1" stays a name. */
const isId = (s: string) => /^[a-z]{1,4}[a-z0-9]{9,16}$/.test(s) && /\d/.test(s);

export function readLog(jsonl: string): Step[] {
  const steps: Step[] = [], from = new Map<string, string>(), open = new Map<string, number>();
  for (const line of jsonl.split("\n")) {
    const ev = parsed(line.trim() || "null") as { type?: string; id?: string; tool?: string; args?: unknown; text?: string; error?: boolean } | null | undefined;
    if (ev?.type === "call" && ev.tool) {
      open.set(String(ev.id), steps.length);
      steps.push({ tool: ev.tool, args: swap(parsed(ev.args) ?? {}, (s) => from.get(s) ?? s) });
    } else if (ev?.type === "result") {
      const n = open.get(String(ev.id));
      if (n === undefined) continue;
      if (ev.error) steps[n].refused = true;
      else for (const [path, s] of texts(parsed(ev.text))) if (isId(s) && !from.has(s)) from.set(s, `@${n}.${path}`);
    }
  }
  return steps;
}

/** The arguments with today's ids, or null when a step they build on gave none (it was refused). */
export function withIds(args: unknown, answers: unknown[]): unknown {
  let missing = false;
  const out = swap(args, (s) => {
    const m = REF.exec(s);
    if (!m) return s;
    const now = m[2].split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], answers[Number(m[1])]);
    if (typeof now !== "string") missing = true;
    return now;
  });
  return missing ? null : out;
}
