// `bun run sweep` tries the Agent Bridge tools, every `tcad` command and the files going out and in, with good
// and odd input, without a model, and prints only what looks wrong. It uses no AI and touches neither the
// open window nor the agent folder. The app's window has its own: `bun run sweep:window` (window.ts).
//
//   bun run sweep                 everything (a few minutes)
//   bun run sweep tcad            every `tcad` command (commands.ts), under a minute
//   bun run sweep files           DXF, SVG, PDF, PNG, Excel, cutting files, .tcad files (files.ts)
//   bun run sweep new             only the scripted checks of the wall, sheet and revision tools
//   bun run sweep add_table tcad:move   only these tools, commands or groups
//   bun run sweep --all           every failing call, not one per kind
//
// Exit code 1 when something was found. A finding is a lead, not a proven bug: read "expected".
import type { Failure } from "./world";
import { newTools } from "./new-tools";
import { commandGroups } from "./commands";
import { fileGroups } from "./files";
import { AGENT_TOOLS } from "../../src/agent/toolDefs";

const GROUP_TIME_MS = 180_000;
const groups = [...Object.keys(newTools), ...AGENT_TOOLS.map((t) => t.name), ...Object.keys(commandGroups), ...Object.keys(fileGroups)];

if (process.argv[2] === "--child") {
  const name = process.argv[3];
  const { cleanUp } = await import("./world");
  const { everyTool, knownFields } = await import("./every-tool");
  try {
    if (commandGroups[name]) await commandGroups[name]();
    else if (fileGroups[name]) await fileGroups[name]();
    else if (newTools[name]) await newTools[name]();
    else {
      await everyTool[name]();
      await knownFields(name);
    }
  } finally {
    cleanUp();
  }
  process.exit(0);
}

const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const picked = !wanted.length ? groups : wanted.flatMap((w) => (w === "new" ? Object.keys(newTools) : w === "tcad" ? Object.keys(commandGroups) : w === "files" ? Object.keys(fileGroups) : [w]));
const unknown = picked.filter((g) => !groups.includes(g));
if (unknown.length) {
  console.error(`Unknown: ${unknown.join(", ")}. Groups: tcad, files, new, ${[...Object.keys(newTools), ...Object.keys(fileGroups)].join(", ")}, a tool name or tcad:<command>.`);
  process.exit(2);
}

const failures: Failure[] = [];
let calls = 0;

async function runGroup(name: string) {
  const killers: string[] = [];
  const seen = new Set<string>();
  // A call that ends the process is noted and left out, and the group starts again.
  for (let attempt = 0; attempt < 4; attempt++) {
    const child = Bun.spawn([process.execPath, import.meta.path, "--child", name], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SWEEP_SKIP: JSON.stringify(killers) } });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill(9);
    }, GROUP_TIME_MS);
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const code = await child.exited;
    clearTimeout(timer);
    let last = "";
    for (const line of out.split("\n")) {
      if (line.startsWith("RUN ")) {
        last = line.slice(4);
        calls++;
      } else if (line.startsWith("FAIL ") && !seen.has(line)) {
        seen.add(line);
        failures.push(JSON.parse(line.slice(5)));
      }
    }
    if (!timedOut && code === 0) return;
    const how = timedOut ? `no end within ${GROUP_TIME_MS / 1000} s` : `the process died (${child.signalCode ?? `exit ${code}`}${child.signalCode === "SIGKILL" ? ", likely out of memory" : ""}) ${err.trim().split("\n").slice(-3).join(" | ").slice(0, 200)}`;
    failures.push({ tool: name, what: how, expected: "a refusal", sure: "high", call: last, setup: "" });
    if (!last || killers.includes(last)) return;
    killers.push(last);
  }
}

const queue = [...picked];
await Promise.all(Array.from({ length: Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1)) }, async () => {
  for (let g = queue.shift(); g; g = queue.shift()) await runGroup(g);
}));

// One line per kind: the same tool failing the same way with other numbers is one finding.
const kind = (f: Failure) => `${f.tool}|${f.what.replace(/…[^…]*… became …[^…]*…/g, "").replace(/"[^"]*"|'[^']*'|-?\d+(\.\d+)?(e\+?\d+)?/g, "#").slice(0, 90)}`;
const kinds = new Map<string, Failure[]>();
for (const f of failures) kinds.set(kind(f), [...(kinds.get(kind(f)) ?? []), f]);

const order = { high: 0, medium: 1, low: 2 };
const found = [...kinds.values()].sort((a, b) => order[a[0].sure] - order[b[0].sure] || a[0].tool.localeCompare(b[0].tool));
for (const same of found)
  for (const f of flags.includes("--all") ? same : [same[0]])
    console.log(`[${f.sure}] ${f.call || f.tool}${f.setup ? `  (on: ${f.setup})` : ""}\n    got: ${f.what}\n    expected: ${f.expected}${!flags.includes("--all") && same.length > 1 ? `  (+${same.length - 1} more like it)` : ""}`);
console.log(`\n${calls} calls in ${picked.length} groups: ${found.length ? `${found.length} kinds of finding` : "nothing found"}.`);
process.exit(found.length ? 1 : 0);
