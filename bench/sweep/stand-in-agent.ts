// Stands in for the local AI program in `bun run sweep:agent`: same input, same events and the real Agent Bridge,
// but no model. What it does for each request is written down here. The app starts it like the real one: a line
// of JSON comes in, events go out one per line, and a closed input means stop.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

type Args = Record<string, unknown>;
interface Request {
  prompt: string;
  think: boolean;
  resume: boolean;
  mode: string;
}

const emit = (e: object) => process.stdout.write(`${JSON.stringify(e)}\n`);
const MEMORY = process.env.STAND_IN_MEMORY!;

let feed: (line: string) => void = () => {};
const line = new Promise<string>((ok) => (feed = ok));
let deaf = false;
let text = "";
process.stdin.on("data", (d) => {
  text += d;
  if (text.includes("\n")) feed(text.slice(0, text.indexOf("\n")));
});
process.stdin.on("end", () => {
  if (deaf) return;
  emit({ type: "stopped" });
  // The bridge goes with us: its input closes too.
  setTimeout(() => process.exit(0), 50);
});

const req = JSON.parse(await line) as Request;
emit({ type: "status", text: "starting the bridge" });
const client = new Client({ name: "stand-in", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dir, "../../bridge/temaricad-mcp.ts")], env: process.env as Record<string, string>, stderr: "inherit" }));
const offered = new Set((await client.listTools()).tools.map((t) => t.name));

// The conversation so far: every request, like a model that remembers what was said.
const said: string[] = req.resume && existsSync(MEMORY) ? JSON.parse(readFileSync(MEMORY, "utf8")) : [];
said.push(req.prompt);
writeFileSync(MEMORY, JSON.stringify(said));

emit({ type: "start", model: "stand-in", resumed: req.resume });
let turns = 0;
let calls = 0;
const turn = () => emit({ type: "turn", n: ++turns, max: 40 });
async function think(words: string) {
  if (!req.think) return;
  for (const w of words.split(/(?<= )/)) {
    emit({ type: "think", text: w });
    await Bun.sleep(5);
  }
}
async function say(words: string) {
  for (const w of words.split(/(?<= )/)) emit({ type: "text", text: w });
}
async function call(tool: string, args: Args = {}): Promise<{ ok: boolean; text: string; data: any }> {
  turn();
  // A model can only use what it was given: this catches a request whose tools were left out.
  if (!offered.has(tool)) throw new Error(`The tool ${tool} was not offered for this request.`);
  const id = `call-${++calls}`;
  emit({ type: "preparing", tool });
  emit({ type: "call", id, tool, args: JSON.stringify(args) });
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 180_000 });
  const words = (r.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("");
  emit({ type: "result", id, tool, text: words, error: !!r.isError });
  let data: unknown = null;
  try {
    data = JSON.parse(words);
  } catch {
    /* an error in words */
  }
  return { ok: !r.isError, text: words, data };
}
let stopped = "done";

/** Change one window of the wall, the way a model has to: read all openings, give all of them back. */
async function changeWindow(name: string, change: (o: any) => object) {
  const wall = (await call("get_drawing_info")).data.sets[0].name as string;
  const { openings } = (await call("edit_panels", { name: wall })).data;
  return call("edit_panels", { name: wall, openings: openings.map((o: any) => (o.name === name ? { ...o, ...change(o) } : o)) });
}

const forever = () => new Promise<never>(() => {});

const REQUESTS: [RegExp, (m: RegExpMatchArray) => Promise<unknown>][] = [
  [/^Move window (\w+) (\d+) mm to the right/, async (m) => {
    await think(`The user wants ${m[1]} further right. I read the openings first.`);
    await changeWindow(m[1], (o) => ({ x: o.x + Number(m[2]) }));
    await call("view_drawing");
    await say(`Moved ${m[1]} ${m[2]} mm to the right.`);
  }],
  [/^Now make it (\d+) mm taller/, async (m) => {
    // Only the conversation says what "it" is.
    const before = said.slice(0, -1).reverse().map((s) => /window (\w+)/.exec(s)?.[1]).find(Boolean);
    if (!before) return say("What should be taller? I don't know what you mean.");
    await changeWindow(before, (o) => ({ height: o.height + Number(m[1]) }));
    await say(`Made ${before} ${m[1]} mm taller.`);
  }],
  [/^The user put notes on the open drawing/, async () => {
    const { notes } = (await call("list_notes")).data;
    for (const n of notes) {
      const name = /window (\w+)/.exec(n.said[0].text)?.[1];
      if (name) await changeWindow(name, (o) => ({ x: o.x + 600 }));
      await call("answer_note", { note: n.note, ...(name ? { did: `Moved ${name} 600 mm to the right.` } : { question: "Which one?" }) });
    }
    await say("The notes are done.");
  }],
  [/^What did I ask first/, () => say(`You asked: ${said[0]}`)],
  [/^Delete (\w+)/, async (m) => {
    const r = await call("delete_entities", { ids: [m[1]] });
    await say(r.ok ? `Deleted ${m[1]}.` : `I left ${m[1]} where it is.`);
  }],
  [/^Draw (\d+) circles slowly/, async (m) => {
    for (let i = 0; i < Number(m[1]); i++) {
      await call("add_shapes", { shapes: [{ kind: "circle", center: { x: i * 300, y: -3000 }, r: 100, name: `slow-${i}` }] });
      await Bun.sleep(400);
    }
    await say("All circles are there.");
  }],
  [/^Draw a circle called (\w+)( at once)?/, async (m) => {
    await call("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: -4000 }, r: 150, name: m[1] }] });
    await Bun.sleep(m[2] ? 0 : 300);
    await say(`Drew ${m[1]}.`);
  }],
  [/^Think for a long time/, async () => {
    await think("Let me think about this. ");
    await forever();
  }],
  [/^Ignore the stop button/, async () => {
    deaf = true;
    await say("I don't listen.");
    await forever();
  }],
  [/^Save it as (\S+)/, async (m) => {
    const r = await call("save_drawing", { path: m[1] });
    await say(r.ok ? `Saved ${m[1]}.` : "Not saved.");
  }],
  [/^Start a new drawing/, async () => {
    const r = await call("new_drawing", { type: "part", units: "mm" });
    await say(r.ok ? "Started a new drawing." : "Kept your drawing.");
  }],
  [/^Stop in the middle/, async () => {
    await say("I will now draw the");
    stopped = "length";
  }],
  [/^Crash/, async () => {
    process.stdout.write("Traceback: this line is not an event\n");
    console.error("out of memory (stand-in)");
    process.exit(3);
  }],
];

try {
  if (req.mode === "instructions") {
    const tried = await call("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 10 }] });
    if (tried.ok) throw new Error("Drawing was allowed while only instructions were asked for.");
    await say("```\n1. add_shapes: a circle named planned, center (0, -5000), r 200.\n```");
  } else if (/Follow these instructions/.test(req.prompt)) {
    await call("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: -5000 }, r: 200, name: "planned" }] });
    await say(`Done with ${req.prompt.split("\n")[0]}`);
  } else {
    const found = REQUESTS.flatMap(([re, run]) => { const m = re.exec(req.prompt); return m ? [() => run(m)] : []; })[0];
    if (!found) throw new Error(`The stand-in has no answer for: ${req.prompt}`);
    await found();
  }
  emit({ type: "done", text: "", stopped });
} catch (e) {
  emit({ type: "error", text: (e as Error).message });
}
await client.close();
process.exit(0);
