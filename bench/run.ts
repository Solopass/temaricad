// Test drawings for the local agent: the same few requests every time, checked by the program, so a
// change to the model, the prompts or the tools shows up as better or worse.
//   bun run bench                    all of them, then a comparison with the last run
//   bun run bench plate edit         only these
//   bun run bench --think            let the model think first (slower)
//   bun run bench --minutes 5        give up on a request after this long (default 10)
//   bun run bench --note "new prompt"   a word on what changed, kept with the result
// It uses the agent program in ~/.temaricad/agent.json, like the Agent panel, but not the open window,
// the files in the agent folder or the panel's chat. Drawings and pictures go to bench/results.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { BRIDGE_PORT } from "../src/agent/toolDefs";
import { forgetAgentFiles } from "../src/agent/fileTools";
import { runAgentTool } from "../src/agent/tools";
import { serializeDocument } from "../src/io/nativeJson";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { REQUESTS, type BenchRequest, type Check } from "./requests";
import { host, openWindow, ORIGIN, picture } from "./window";

interface Row {
  id: string;
  passed: number;
  checks: Check[];
  seconds: number;
  steps: number;
  failedSteps: number;
  /** done, max_steps, length, error, or time (we gave up). */
  ended: string;
  answer: string;
}
interface Summary {
  when: string;
  note: string;
  model: string;
  think: boolean;
  rows: Row[];
}

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: { think: { type: "boolean", default: false }, minutes: { type: "string", default: "10" }, note: { type: "string", default: "" }, agent: { type: "string" }, out: { type: "string" }, force: { type: "boolean", default: false } },
});
const stop = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};
const unknown = positionals.filter((p) => !REQUESTS.some((r) => r.id === p));
if (unknown.length) stop(`No test drawing called ${unknown.join(", ")}. There are: ${REQUESTS.map((r) => r.id).join(", ")}.`);
const minutes = Number(opt.minutes);
if (!(minutes > 0)) stop("--minutes needs a number above 0.");
const chosen = positionals.length ? REQUESTS.filter((r) => positionals.includes(r.id)) : REQUESTS;

const configFile = opt.agent ?? join(homedir(), ".temaricad", "agent.json");
if (!existsSync(configFile)) stop(`No agent is set up: ${configFile} is missing.`);
const agent = JSON.parse(readFileSync(configFile, "utf8").replace(/^\ufeff/, "")) as { command: string; args?: string[]; env?: Record<string, string> };

// The local model answers one request at a time: a test would slow down, or be slowed by, the user's own run.
const busy = await Bun.connect({ hostname: "127.0.0.1", port: BRIDGE_PORT, socket: { data() {} } }).then((s) => (s.end(), true), () => false);
if (busy && !opt.force) stop("An agent is connected to TemariCAD right now. Run this when it has finished, or add --force.");

const results = resolve(opt.out ?? join(import.meta.dir, "results"));
const earlier = lastSummary();
const when = new Date().toISOString();
const dir = join(results, when.slice(0, 19).replace(/:/g, "-"));
const store = () => useDocumentStore.getState();
let model = "";

/** The newest finished result, for the comparison. */
function lastSummary(): Summary | null {
  if (!existsSync(results)) return null;
  const file = readdirSync(results).sort().reverse().map((d) => join(results, d, "summary.json")).find((f) => existsSync(f));
  return file ? JSON.parse(readFileSync(file, "utf8")) : null;
}

function freePort(): number {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = s;
  s.stop(true);
  return port!;
}

async function runOne(r: BenchRequest): Promise<Row> {
  const files = join(dir, r.id);
  mkdirSync(files, { recursive: true });
  store().load(newDocument());
  forgetAgentFiles();
  for (const [tool, args] of r.setup ?? []) await runAgentTool(tool, args, host);
  const before = structuredClone(store().doc);

  const port = freePort();
  const bridgeEnv = { TEMARICAD_BRIDGE_PORT: String(port), TEMARICAD_BRIDGE_ORIGINS: ORIGIN, TEMARICAD_AGENT_DIR: files };
  // For `nomore agent`, whose own server list would set the user's agent folder.
  const servers = join(dir, "mcp_servers.json");
  writeFileSync(servers, JSON.stringify({ temaricad: { command: process.execPath, args: [join(import.meta.dir, "..", "bridge", "temaricad-mcp.ts")], env: bridgeEnv } }));

  const started = performance.now();
  const proc = Bun.spawn([agent.command, ...(agent.args ?? [])], {
    env: { ...process.env, ...agent.env, ...bridgeEnv, NOMORE_MCP_SERVERS: servers, NOMORE_AGENT_SESSION: join(dir, `${r.id}.chat.json`) },
    stdin: "pipe",
    stdout: "pipe",
    stderr: Bun.file(join(dir, `${r.id}.log`)),
  });
  const win = openWindow(port);
  proc.stdin.write(JSON.stringify({ prompt: r.ask, think: opt.think, resume: false, mode: "draw" }) + "\n");
  proc.stdin.flush();

  let ended = "";
  let answer = "";
  let steps = 0;
  let failedSteps = 0;
  const log: string[] = [];
  const onLine = (line: string) => {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    // The words come again, whole, in `done`; think and text arrive a few letters at a time.
    if (ev.type !== "text" && ev.type !== "think") log.push(JSON.stringify({ at: Math.round((performance.now() - started) / 100) / 10, ...ev }));
    if (ev.type === "start") model = String(ev.model ?? "");
    if (ev.type === "status") console.log(`    ${ev.text}`);
    if (ev.type === "call") steps++;
    if (ev.type === "result" && ev.error) failedSteps++;
    if (ev.type === "done") ((ended ||= String(ev.stopped)), (answer = String(ev.text)));
    if (ev.type === "error") ((ended ||= "error"), (answer = String(ev.text)));
  };
  const giveUp = setTimeout(() => {
    ended = "time";
    proc.stdin.end(); // asks it to stop
    setTimeout(() => proc.kill(), 8000).unref();
  }, minutes * 60_000);

  let rest = "";
  const decoder = new TextDecoder();
  for await (const part of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
    const lines = (rest + decoder.decode(part, { stream: true })).split("\n");
    rest = lines.pop()!;
    lines.forEach(onLine);
  }
  await proc.exited;
  clearTimeout(giveUp);
  win.close();
  const seconds = Math.round((performance.now() - started) / 1000);

  const { doc } = store();
  writeFileSync(join(dir, `${r.id}.events.jsonl`), log.join("\n"));
  writeFileSync(join(dir, `${r.id}.tcad`), serializeDocument(doc));
  const layout = doc.layouts?.[0]?.id;
  for (const [name, png] of [[`${r.id}.png`, picture()], [`${r.id}-sheet.png`, layout ? picture(layout) : null]] as const) if (png) writeFileSync(join(dir, name), png);
  const checks = r.check(doc, before, readdirSync(files));
  return { id: r.id, passed: checks.filter(([, ok]) => ok).length, checks, seconds, steps, failedSteps, ended: ended || "error", answer: answer || (ended ? "" : `The agent program ended early; see ${r.id}.log`) };
}

mkdirSync(dir, { recursive: true });
const rows: Row[] = [];
for (const r of chosen) {
  console.log(`${r.id}: ${r.ask}`);
  const row = await runOne(r);
  rows.push(row);
  for (const [what, ok] of row.checks) console.log(`    ${ok ? "ok  " : "FAIL"} ${what}`);
  if (row.ended !== "done") console.log(`    ended: ${row.ended}${row.ended === "error" ? ` (${row.answer})` : ""}`);
  // Written after each one, so a run that is stopped half way still leaves a result.
  writeFileSync(join(dir, "summary.json"), JSON.stringify({ when, note: opt.note, model, think: opt.think, rows } satisfies Summary, null, 2));
}

const score = (r?: Row) => (r ? `${r.passed}/${r.checks.length}` : "-");
console.log(`\n${"drawing".padEnd(12)}${"checks".padEnd(8)}${"before".padEnd(8)}${"time".padEnd(8)}${"before".padEnd(8)}${"steps".padEnd(7)}failed steps`);
for (const r of rows) {
  const old = earlier?.rows.find((x) => x.id === r.id);
  console.log(`${r.id.padEnd(12)}${score(r).padEnd(8)}${score(old).padEnd(8)}${`${r.seconds}s`.padEnd(8)}${(old ? `${old.seconds}s` : "-").padEnd(8)}${String(r.steps).padEnd(7)}${r.failedSteps}`);
}
if (earlier) {
  const both = rows.flatMap((r) => earlier.rows.filter((x) => x.id === r.id).map((old) => [r, old] as const));
  // Only the checks both runs had: one added since then is neither better nor worse.
  const passed = (r: Row, other: Row) => r.checks.filter(([what, ok]) => ok && other.checks.some(([w]) => w === what)).length;
  const diff = both.reduce((n, [r, old]) => n + passed(r, old) - passed(old, r), 0);
  if (both.length) console.log(`\n${diff > 0 ? `Better: ${diff} more checks passed` : diff < 0 ? `Worse: ${-diff} fewer checks passed` : "Same number of checks passed"} than on ${earlier.when.slice(0, 16).replace("T", " ")} UTC${earlier.note ? ` (${earlier.note})` : ""}.`);
  if (earlier.model !== model || earlier.think !== opt.think) console.log(`Not the same setup: that was ${earlier.model}, thinking ${earlier.think ? "on" : "off"}; this is ${model}, thinking ${opt.think ? "on" : "off"}.`);
}
console.log(`\nDrawings and pictures: ${dir}`);
process.exit(0);
