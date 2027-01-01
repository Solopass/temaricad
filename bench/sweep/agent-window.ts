// `bun run sweep:agent` holds whole chats with the Agent panel in the real app, in a hidden Chrome: typing, Allow and
// Deny, Stop, Undo Run, messages in line, New Chat. The AI is a stand-in (stand-in-agent.ts) that needs no model and
// no graphics card; its tool calls go through the real Agent Bridge and change the drawing. About a minute.
//
//   bun run sweep:agent            all chats
//   bun run sweep:agent stop       only chats whose name contains this
//
// The desktop side is a stand-in too (desktop.ts), so this says nothing about the installed app starting the
// program, the Windows webview, notifications, or how well a model does.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { servePages, startWindow } from "./chrome";
import { DESKTOP_PAGE, actAsDesktop } from "./desktop";

const wanted = process.argv.slice(2);
const sleep = (ms: number) => Bun.sleep(ms);

// All chats: in two windows side by side, which halves the wait. Each has its own Chrome, bridge port and files.
const LANES = 2;
const lane = process.env.SWEEP_LANE === undefined ? null : Number(process.env.SWEEP_LANE);
if (lane === null && !wanted.length) {
  const stop = await servePages();
  const both = Array.from({ length: LANES }, (_, i) => Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, SWEEP_LANE: String(i) }, stdout: "inherit", stderr: "inherit" }));
  const codes = await Promise.all(both.map((p) => p.exited));
  stop();
  process.exit(Math.max(...codes));
}

// A port of its own: the one of a TemariCad that is open on this computer stays free.
const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
const PORT = free.port!;
free.stop(true);

// Settings last from one page to the next only within a chat.
const win = await startWindow(`if (!sessionStorage.getItem("kept")) { localStorage.clear(); sessionStorage.setItem("kept", "1"); }
localStorage.setItem("temaricad.agentBridgePort", "${PORT}");
${DESKTOP_PAGE}`);
const { page, key, click, spot } = win;
const folder = join(win.dir, "agent folder");
mkdirSync(folder);
const bridgeEnv = { TEMARICAD_BRIDGE_PORT: String(PORT), TEMARICAD_AGENT_DIR: folder };
const setup = { agent: { command: process.execPath, args: [join(import.meta.dir, "stand-in-agent.ts")], env: { ...bridgeEnv, STAND_IN_MEMORY: join(win.dir, "memory.json") } } };
const desktop = await actAsDesktop(win, setup);

// ---------------------------------------------------------------- findings

const found: string[] = [];
let checks = 0;
let chat = "";
async function finding(what: string, got: unknown) {
  found.push(what);
  const picture = join(tmpdir(), `temari-agent-${lane ?? ""}${lane === null ? "" : "-"}${found.length}.png`);
  writeFileSync(picture, await win.picture().catch(() => new Uint8Array()));
  console.log(`[${chat}] ${what}\n    got: ${JSON.stringify(got)}\n    picture: ${picture}`);
}
/** `what` is what should be so. */
async function expect(what: string, ok: boolean, got: unknown = ok) {
  checks++;
  if (!ok) await finding(`expected: ${what}`, got);
}
const same = (what: string, got: unknown, want: unknown) => expect(what, JSON.stringify(got) === JSON.stringify(want), got);

// ---------------------------------------------------------------- the window

/** What a person sees, and the drawing. */
const look = () =>
  page(async () => {
    const { useDocumentStore } = await import("/src/state/useDocumentStore.ts" as string);
    const { useAgentRun } = await import("/src/agent/agentRun.ts" as string);
    const { useAgentBridge } = await import("/src/agent/bridgeClient.ts" as string);
    const s = useDocumentStore.getState();
    const text = (q: string) => [...document.querySelectorAll<HTMLElement>(q)].filter((e) => e.offsetParent !== null || e.getClientRects().length).map((e) => e.innerText.trim());
    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".agent-bar button")].find((b) => b.textContent!.trim().startsWith(label));
    const wall = s.doc.entities.find((e: any) => e.panels);
    return {
      phase: useAgentRun.getState().phase as string,
      bridge: useAgentBridge.getState().status as string,
      openings: Object.fromEntries((wall?.panels.openings ?? []).map((o: any) => [o.name, [o.x, o.y, o.width, o.height]])) as Record<string, number[]>,
      names: s.doc.entities.filter((e: any) => e.kind === "circle").map((e: any) => e.tags?.[0] ?? e.id) as string[],
      doc: JSON.stringify(s.doc),
      undo: s.undoStack.map((p: any) => p.label) as string[],
      redo: s.redoStack.length as number,
      file: s.fileName as string,
      dirty: s.isDirty() as boolean,
      tool: document.querySelector<HTMLElement>('[aria-pressed="true"][title]')?.title ?? "",
      asked: text(".agent-you"),
      answers: text(".agent-text"),
      notes: text(".agent-info, .agent-error"),
      thoughts: text(".agent-think"),
      steps: [...document.querySelectorAll(".agent-step summary")].map((e) => `${e.querySelector(".agent-tool")?.textContent ?? "Instructions"} ${e.querySelector(".agent-mark")?.textContent ?? ""}`.trim()),
      line: text(".agent-queue li span"),
      question: text('[role="alertdialog"] p')[0] ?? null,
      dialog: text('[role="dialog"] p').join("\n") || null,
      status: text(".agent-bar [role=status]")[0] ?? "",
      badge: text(".fixed button[aria-expanded]")[0] ?? "",
      box: document.querySelector<HTMLTextAreaElement>(".agent-input textarea")?.value ?? null,
      canUndoRun: button("Undo Run")?.disabled === false,
      canNewChat: button("New Chat")?.disabled === false,
      canStop: button("Stop")?.disabled === false,
      notices: text(".notice, [role=alert]"),
    };
  });
type Seen = Awaited<ReturnType<typeof look>>;

/** Wait until it looks like that; a finding when it never does. */
async function until(what: string, ok: (s: Seen) => boolean, ms = 15_000): Promise<Seen> {
  const end = Date.now() + ms;
  let s = await look();
  while (!ok(s) && Date.now() < end) {
    await sleep(40);
    s = await look();
  }
  checks++;
  if (!ok(s)) {
    await finding(`never happened: ${what}`, { ...s, doc: undefined });
    throw new Error("the chat can't go on");
  }
  return s;
}
const idle = () => until("the run ends", (s) => s.phase === "idle" && !s.line.length);

async function press(label: string, where = ".agent-panel button") {
  // A window loads its code when it is first opened.
  let at = await spot(where, label);
  for (let i = 0; i < 40 && !at; i++) {
    await sleep(50);
    at = await spot(where, label);
  }
  if (!at) {
    await finding(`expected: a button "${label}"`, null);
    throw new Error("the chat can't go on");
  }
  await click(at.x, at.y);
}
const type = (text: string) => win.send("Input.insertText", { text });
async function ask(text: string) {
  await press("", ".agent-input textarea");
  await type(text);
  await key("Enter");
}

/** Run a drawing command, as if the user had drawn that. */
const draw = (name: string, args: object) =>
  page(async (name: string, args: object) => {
    const { storeSession } = await import("/src/state/storeSession.ts" as string);
    const { execute } = await import("/src/api/commands/index.ts" as string);
    const r = execute(storeSession, name, args);
    if (!r.ok) throw new Error(`setup ${name}: ${r.error.message}`);
  }, name, args);

const WINDOW = [1500, 900, 1200, 1500];
const DOOR = [5000, 0, 1000, 2100];

/** A wall with panels, a window and a door, and the panel opened from the menu. */
async function start() {
  desktop.end();
  for (let i = 0; i < 100 && desktop.busy(); i++) await sleep(20);
  desktop.newPage();
  await page(() => sessionStorage.clear()).catch(() => {});
  await win.load();
  await page(() => [...document.querySelectorAll("button")].find((b) => /^(Start drawing|Got it|Close|OK)$/.test(b.textContent!.trim()))?.click());
  await draw("doc.set", { units: "mm" });
  const opening = (name: string, [x, y, width, height]: number[]) => ({ name, x, y, width, height });
  await draw("draw.panels", { name: "north", width: 8000, height: 4000, panelWidth: 1200, panelHeight: 2000, at: [0, 0], openings: [opening("W1", WINDOW), { ...opening("D1", DOOR), kind: "door" }] });
  await draw("draw.circle", { id: "mine", center: [-1000, -1000], r: 200 });
  await page(() => window.dispatchEvent(new Event("temaricad:fit")));
  await press("Window", "[data-menubar] button[aria-haspopup]");
  await press("Agent", "[data-menubar] .mac-menu-item");
  await until("the Agent panel opens", (s) => s.box !== null);
}

// ---------------------------------------------------------------- the chats

const CHATS: Record<string, () => Promise<void>> = {
  async "hand over the notes on the drawing"() {
    await draw("note.add", { text: "Move window W1 to the right by 600 mm", box: [[1500, 900], [2700, 2400]] });
    await draw("note.add", { text: "Make it nicer", at: [0, 0] });
    await press("Window", "[data-menubar] button[aria-haspopup]");
    await press("Notes for the AI", "[data-menubar] .mac-menu-item");
    await press("Let the Agent Do 2 Open Notes", "button.mac-btn");
    const s = await until("the notes are answered and the run ends", (s) => s.phase === "idle" && s.answers.length > 0);
    await same("what was asked, in short", s.asked, ["> Do the 2 open notes on the drawing"]);
    await same("the window stands 600 mm further right", s.openings.W1, [2100, 900, 1200, 1500]);
    const notes = JSON.parse(s.doc).aiNotes;
    await same("one done and sure, one asked about", notes.map((n: any) => [n.state, n.check ?? false, !!n.changed]), [["done", false, true], ["question", false, false]]);
    await expect("nothing is left to hand over", await page(() => [...document.querySelectorAll<HTMLButtonElement>("button")].some((b) => /Open Notes/.test(b.textContent!) && b.disabled)), null);
  },

  async "move a window, then go on talking"() {
    const before = await look();
    await same("nothing to undo, stop or start over yet", [before.canUndoRun, before.canNewChat, before.canStop], [false, false, false]);
    // The panel takes the keys when it opens: no click needed.
    await type("Move window W1 600 mm to the right");
    await key("Enter");
    const s = await idle();
    await same("the window stands 600 mm further right, the door where it was", s.openings, { W1: [2100, 900, 1200, 1500], D1: DOOR });
    await same("the steps in the log", s.steps, ["get_drawing_info ok", "edit_panels ok", "edit_panels ok", "view_drawing ok"]);
    await same("the answer in the log", s.answers, ["Moved W1 600 mm to the right."]);
    await same("its thinking in the log", s.thoughts, ["The user wants W1 further right. I read the openings first."]);
    await same("the bridge is off again", s.bridge, "off");
    await same("one undo step", s.undo.length, before.undo.length + 1);
    await expect("Undo Run and New Chat can be used, Stop can't", s.canUndoRun && s.canNewChat && !s.canStop, [s.canUndoRun, s.canNewChat, s.canStop]);
    await same("the box is empty again", s.box, "");
    await ask("Now make it 300 mm taller");
    const t = await idle();
    await same("it knows which window was meant", t.openings.W1, [2100, 900, 1200, 1800]);
    await same("the second run carries on the first", desktop.started.slice(-2).map((a) => a.resume), [false, true]);
    // Ctrl+Z in the drawing takes back one step of the agent's.
    await page(() => (document.activeElement as HTMLElement).blur());
    await key("z", 2);
    await same("Ctrl+Z takes back the last change", (await look()).openings.W1, [2100, 900, 1200, 1500]);
  },

  async "a second chat on the same drawing"() {
    await ask("Move window W1 600 mm to the right");
    await idle();
    await press("New Chat");
    const s = await look();
    await same("the log is empty, the drawing stays", [s.asked, s.steps, s.openings.W1[0]], [[], [], 2100]);
    await ask("What did I ask first?");
    await same("the new chat knows nothing of the old one", (await idle()).answers, ["You asked: What did I ask first?"]);
    await ask("Move window D1 500 mm to the right");
    const t = await idle();
    await same("both chats' changes are in the drawing", [t.openings.W1[0], t.openings.D1[0]], [2100, 5500]);
    await press("Undo Run");
    await press("Undo Run", '[role="dialog"] button');
    const u = await look();
    await same("Undo Run takes back the second chat only", [u.openings.W1[0], u.openings.D1[0]], [2100, 5000]);
    await expect("the first chat's run is next to undo", u.canUndoRun);
  },

  async "Allow and Deny"() {
    await ask("Delete mine");
    let s = await until("it asks", (x) => x.question !== null);
    await expect("the question says what goes", /delete 1 object .*circle/.test(s.question!), s.question);
    await same("the status says who is waited for", s.status, "waiting for you: Allow or Deny");
    // Keys must not reach the drawing under the question.
    await page(() => (document.activeElement as HTMLElement).blur());
    const { doc, tool } = s;
    await key("l");
    await key("z", 2);
    s = await look();
    await expect("keys don't act on the drawing under the question", s.doc === doc && s.tool === tool, [s.tool, tool]);
    await press("Deny", '[role="alertdialog"] button');
    s = await idle();
    await same("Deny keeps the circle", [s.names, s.steps, s.answers], [["mine"], ["delete_entities failed"], ["I left mine where it is."]]);
    await ask("Delete mine");
    await until("it asks again", (x) => x.question !== null);
    await key("Escape");
    s = await idle();
    await same("Escape means Deny", s.names, ["mine"]);
    await ask("Delete mine");
    await until("it asks a third time", (x) => x.question !== null);
    // Still typing in the panel when the question comes: Enter must not answer it.
    await key("Enter");
    await expect("Enter answers nothing", (await look()).question !== null);
    await press("Allow", '[role="alertdialog"] button');
    s = await idle();
    await same("Allow deletes it", [s.names, s.answers.at(-1)], [[], "Deleted mine."]);
    await press("Undo Run");
    await press("Undo Run", '[role="dialog"] button');
    await same("Undo Run brings it back", (await look()).names, ["mine"]);
  },

  async "stop while a question is open"() {
    // The question covers the Stop button for the mouse, but not for the keyboard.
    await ask("Delete mine");
    await until("it asks", (x) => x.question !== null);
    await page(() => [...document.querySelectorAll<HTMLButtonElement>(".agent-bar button")].find((b) => b.textContent === "Stop")!.click());
    const s = await idle();
    await same("nothing was deleted and the question is gone", [s.names, s.question], [["mine"], null]);
    // Stopping also answers the question with Deny, and a quick agent may finish on that before it hears the stop.
    await expect("it says how it ended", s.notes[0]?.startsWith("Stopped.") || s.answers[0] === "I left mine where it is.", [s.notes, s.answers]);
  },

  async "stop, undo the run, redo"() {
    const before = (await look()).doc;
    await ask("Draw 30 circles slowly");
    await until("three circles are there", (s) => s.names.length >= 4);
    await expect("Undo Run waits for the end of the run", !(await look()).canUndoRun);
    await press("Stop");
    let s = await idle();
    const drawn = s.names.length;
    await expect("what it drew stays, and no more comes", drawn >= 4 && drawn < 12, drawn);
    await expect("no step is left running", !s.steps.some((x) => x.endsWith("…")), s.steps);
    await sleep(700);
    await same("nothing is drawn after the end", (await look()).names.length, drawn);
    await press("Undo Run");
    s = await look();
    await expect("it asks first and counts the steps", !!s.dialog?.includes(`That is ${drawn - 1} steps.`), s.dialog);
    await key("Enter");
    await same("Enter cancels", (await look()).names.length, drawn);
    await press("Undo Run");
    await press("Undo Run", '[role="dialog"] button');
    s = await look();
    await expect("the drawing is as before the run", s.doc === before, s.names);
    await expect("nothing of the agent's is left to undo", !s.canUndoRun);
    await page(() => (document.activeElement as HTMLElement).blur());
    await key("y", 2);
    s = await look();
    await same("one Redo brings the whole run back", s.names.length, drawn);
    await expect("and it can be undone again", s.canUndoRun);
    await ask("Draw a circle called after");
    await expect("the agent works again after a stop", (await idle()).names.includes("after"));
  },

  async "stop while it thinks, and a program that won't stop"() {
    await ask("Think for a long time");
    await until("it thinks", (s) => s.status.startsWith("thinking"));
    await press("Stop");
    await idle();
    await ask("Ignore the stop button");
    await until("it talks", (s) => s.answers.length === 1);
    await press("Stop");
    await same("the button says so", (await look()).canStop, false);
    const s = await idle();
    await same("it was ended by force, and that is no error", [desktop.killed() > 0, s.notes.at(-1)], [true, "Stopped."]);
    await ask("Draw a circle called again");
    await expect("the next run finds the bridge's port free", (await idle()).names.includes("again"));
  },

  async "messages in line"() {
    await ask("Draw a circle called one");
    await ask("Draw a circle called two");
    await ask("Draw a circle called wrong");
    await ask("Draw a circle called three");
    let s = await look();
    await same("they wait in line", s.line, ["Next: Draw a circle called two", "Next: Draw a circle called wrong", "Next: Draw a circle called three"]);
    await press("", '[aria-label="Remove: Draw a circle called wrong"]');
    s = await until("all runs end", (x) => x.phase === "idle" && !x.line.length && x.names.length >= 4);
    await same("they ran in order, without the removed one", s.names, ["mine", "one", "two", "three"]);
    await ask("Think for a long time");
    await ask("Draw a circle called held");
    await until("it thinks", (x) => x.status.startsWith("thinking"));
    await press("Stop");
    s = await until("the run ends", (x) => x.phase === "idle");
    await sleep(300);
    s = await look();
    await same("after a stop the next message is held", [s.line, s.names.includes("held")], [["Next: Draw a circle called held"], false]);
    await press("Send next");
    await expect("Send next starts it", (await idle()).names.includes("held"));
  },

  async "your own changes while it works"() {
    await ask("Draw 4 circles slowly");
    await until("the first circle is there", (s) => s.names.includes("slow-0"));
    await draw("draw.circle", { id: "yours", center: [-2000, -2000], r: 100 });
    let s = await idle();
    await same("both are there", s.names.length, 6);
    await press("Undo Run");
    s = await look();
    await expect("it says your change would go too", !!s.dialog?.includes("That is 4 steps.") && s.dialog.includes("1 other change"), s.dialog);
    await key("Escape");
    await same("Escape keeps everything", (await look()).names.length, 6);
  },

  async "a new drawing while it works"() {
    await ask("Draw 8 circles slowly");
    await until("the first circle is there", (s) => s.names.includes("slow-0"));
    await press("File", "[data-menubar] button[aria-haspopup]");
    await press("New", "[data-menubar] .mac-menu-item");
    await until("it says why not now", (x) => /agent is drawing/i.test(x.notices.join()));
    let s = await idle();
    await same("the agent's circles are all in your drawing", s.names.length, 9);
    await press("File", "[data-menubar] button[aria-haspopup]");
    await press("New", "[data-menubar] .mac-menu-item");
    await until("afterwards it asks as always", (x) => !!x.dialog?.includes("unsaved changes"));
    await press("OK", '[role="dialog"] button');
    s = await look();
    await same("a new drawing, with nothing of the agent's to undo", [s.names, s.canUndoRun], [[], false]);
  },

  async "files and Allow save & delete"() {
    writeFileSync(join(folder, "yours.tcad"), "not the agent's");
    await ask("Save it as wall.tcad");
    let s = await idle();
    await same("a new file is saved without a question", [existsSync(join(folder, "wall.tcad")), s.file, s.dirty], [true, "wall.tcad", false]);
    await ask("Save it as yours.tcad");
    s = await until("it asks before it overwrites", (x) => x.question !== null);
    await press("Deny", '[role="alertdialog"] button');
    s = await idle();
    await same("Deny keeps the file", [await Bun.file(join(folder, "yours.tcad")).text(), s.file], ["not the agent's", "wall.tcad"]);
    await press("Settings");
    await press("Allow save & delete without asking", '[role="dialog"] label');
    await press("Done", '[role="dialog"] button');
    await draw("draw.circle", { id: "unsaved", center: [-2000, -2000], r: 100 });
    await ask("Delete mine");
    s = await idle();
    await same("with the setting on, it deletes without asking", s.names, ["unsaved"]);
    await expect("a copy was kept", readdirSync(join(folder, ".old")).length > 0);
    await ask("Save it as yours.tcad");
    s = await idle();
    await same("but it still can't take your file", [await Bun.file(join(folder, "yours.tcad")).text(), s.steps.at(-1)], ["not the agent's", "save_drawing failed"]);
    await ask("Start a new drawing");
    s = await idle();
    await expect("and it can't throw away unsaved work", Object.keys(s.openings).length === 2, s.answers.at(-1));
  },

  async "runs that end badly"() {
    await ask("Stop in the middle");
    let s = await idle();
    await same("a cut-off answer says so", s.notes, ["Its answer was cut off. Send another message to carry on."]);
    await ask("Crash");
    s = await idle();
    await expect("a crash is explained", /ended unexpectedly \(code 3\).*\n?[\s\S]*out of memory/.test(s.notes.at(-1)!), s.notes.at(-1));
    await same("the bridge is off again", s.bridge, "off");
    await ask(`Draw ${"x".repeat(33_000)}`);
    s = await idle();
    await same("a message that is too long is refused", s.notes.at(-1), "That message is too long for the agent.");
    await key("ArrowUp");
    await expect("Up brings the message back", ((await look()).box ?? "").length > 33_000);
    await page(() => document.querySelector<HTMLTextAreaElement>(".agent-input textarea")!.select());
    await type("Draw a circle called fine");
    await key("Enter");
    await expect("and the next run works", (await idle()).names.includes("fine"));
  },

  async "the panel hidden"() {
    await ask("Draw 3 circles slowly");
    await press("Hide");
    let s = await until("the badge says what it does", (x) => x.box === null && /^Agent: (drawing|waiting|reading)/.test(x.badge));
    s = await until("the badge says how it ended", (x) => x.badge.startsWith("Agent: finished"));
    await same("the run went on", s.names.length, 4);
    await press("", ".fixed button[aria-expanded]");
    await press("Show Agent", "button");
    s = await until("the panel is back, with its log", (x) => x.box !== null && x.answers.length === 1);
    await key("5", 1);
    await until("Alt+5 hides it", (x) => x.box === null);
    await key("5", 1);
    await until("Alt+5 shows it", (x) => x.box !== null);
    await ask("Delete mine");
    await until("it asks", (x) => x.question !== null);
    await press("Deny", '[role="alertdialog"] button');
    await idle();
  },

  async "instructions first"() {
    await press("Before it draws", ".agent-bar label");
    await ask("Draw a planned circle");
    await press("Let Local AI Write Them");
    for (let i = 0; i < 200 && !(await page(() => document.querySelector<HTMLTextAreaElement>('.agent-plan textarea[aria-label="Instructions"]')?.value)); i++) await sleep(50);
    const plan = await page(() => document.querySelector<HTMLTextAreaElement>('.agent-plan textarea[aria-label="Instructions"]')?.value);
    await same("the instructions, without the code fence", plan, "1. add_shapes: a circle named planned, center (0, -5000), r 200.");
    await same("nothing was drawn yet", (await look()).names, ["mine"]);
    await press("Start Agent");
    let s = await until("it draws from them", (x) => x.phase === "idle" && x.names.includes("planned"));
    await same("the writing run and the drawing run start fresh", desktop.started.slice(-2).map((a) => [a.mode, a.resume]), [["instructions", false], ["draw", false]]);
    s = await look();
    await same("Undo Run is there for it", s.canUndoRun, true);
  },

  async "a web AI's instructions, skipped and pasted"() {
    await press("Before it draws", ".agent-bar label");
    await ask("Draw a circle called skipped");
    await press("Skip Instructions");
    await expect("Skip starts right away", (await idle()).names.includes("skipped"));
    await ask("Draw a planned circle");
    await press("", '.agent-plan textarea[aria-label="Instructions"]');
    await page(() => {
      const data = new DataTransfer();
      data.setData("text", "```\n1. add_shapes: the planned circle.\n```");
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await press("Start Agent");
    const s = await until("it draws from them", (x) => x.phase === "idle" && x.names.includes("planned"));
    await same("the log starts with the task and the instructions", [s.asked.at(-1), s.steps.slice(-2), s.answers.at(-1)], ["> Draw a planned circle", ["Instructions", "add_shapes ok"], "Done with Draw a planned circle"]);
    await ask("Draw a circle called next");
    await press("Cancel");
    await same("Cancel leaves the card without a run", (await look()).phase, "idle");
  },

  async "drawing by hand meanwhile, and a sheet in front"() {
    await key("Escape"); // out of the box, so that keys go to the drawing
    await key("l");
    const at = await page(() => {
      const r = [...document.querySelectorAll("canvas")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0].getBoundingClientRect();
      return { x: r.x + r.width * 0.3, y: r.y + 40 };
    });
    const lines = () => page(async () => (await import("/src/state/useDocumentStore.ts" as string)).useDocumentStore.getState().doc.entities.filter((e: any) => e.kind === "line").length as number);
    const before = await lines();
    await ask("Draw 4 circles slowly");
    await until("the first circle is there", (s) => s.names.includes("slow-0"));
    await click(at.x, at.y);
    await until("the second circle is there", (s) => s.names.includes("slow-1"));
    await click(at.x + 120, at.y + 60);
    await idle();
    await same("a line begun between two of its steps gets finished", (await lines()) - before, 1);
    await page(() => (document.activeElement as HTMLElement).blur());
    await key("Escape");
    await key("Escape");
    await draw("layout.add", { name: "S1" });
    await page(async () => {
      const { useLayoutStore } = await import("/src/state/layouts.ts" as string);
      const { useDocumentStore } = await import("/src/state/useDocumentStore.ts" as string);
      useLayoutStore.getState().setActive(useDocumentStore.getState().doc.layouts[0].id);
    });
    await ask("Move window W1 600 mm to the right");
    const s = await idle();
    await same("it works with a sheet in front too", [s.openings.W1[0], s.steps.at(-1)], [2100, "view_drawing ok"]);
  },

  async "another window in front"() {
    await page(() => {
      document.hasFocus = () => false;
      (window as any).__told = [];
      (window as any).Notification = class { static permission = "granted"; constructor(title: string, o: { body: string }) { (window as any).__told.push([title, o.body]); } };
    });
    const told = () => page(() => (window as any).__told as string[][]);
    await ask("Draw a circle called far");
    await idle();
    await sleep(700);
    await same("a notification says it is finished", await told(), [["The agent is finished", "Draw a circle called far"]]);
    await ask("Delete mine");
    await until("it asks", (s) => s.question !== null);
    await sleep(100);
    await same("and that it needs you", (await told()).at(-1)?.[0], "The agent needs you: Allow or Deny");
    await press("Deny", '[role="alertdialog"] button');
    await idle();
  },

  async "a reload in the middle"() {
    await ask("Draw 30 circles slowly");
    await until("the first circle is there", (s) => s.names.includes("slow-0"));
    desktop.newPage();
    await win.load();
    for (let i = 0; i < 60 && desktop.busy(); i++) await sleep(50);
    await expect("the run that nobody sees any more is ended", !desktop.busy());
    await until("the panel is open again", (s) => s.box !== null);
    await ask("Draw a circle called fresh");
    const s = await idle();
    await same("a new run draws in the new page only", s.names, ["fresh"]);
  },

  async "another AI on the bridge"() {
    const other = Bun.spawn([process.execPath, join(import.meta.dir, "../../bridge/temaricad-mcp.ts")], { env: { ...process.env, ...bridgeEnv }, stdin: "pipe", stdout: "ignore", stderr: "ignore" });
    try {
      await press("Settings");
      await press("Let a connected AI use this drawing", '[role="dialog"] label');
      await press("Done", '[role="dialog"] button');
      await until("the other AI's bridge is linked", (s) => s.bridge === "connected");
      await ask("Draw a circle called own");
      const s = await idle();
      await same("the panel's agent gets the bridge", [s.names, s.steps], [["mine", "own"], ["add_shapes ok"]]);
      await until("the other AI's bridge comes back", (x) => x.bridge === "connected");
    } finally {
      other.kill();
    }
  },
};

const began = Date.now();
try {
  for (const [i, [name, run]] of Object.entries(CHATS).entries()) {
    if (lane !== null && i % LANES !== lane) continue;
    if (wanted.length && !wanted.some((w) => name.toLowerCase().includes(w.toLowerCase()))) continue;
    chat = name;
    const from = Date.now();
    try {
      await start();
      await run();
    } catch (e) {
      if ((e as Error).message !== "the chat can't go on") await finding("the chat broke off", (e as Error).message.slice(0, 300));
    }
    const errors = win.takeErrors();
    await expect("no errors in the page", !errors.length, [...new Set(errors)].slice(0, 3));
    if (process.env.VERBOSE) console.log(`${name}: ${((Date.now() - from) / 1000).toFixed(1)} s`);
  }
} finally {
  console.log(`\n${checks} things checked in the Agent panel in ${Math.round((Date.now() - began) / 1000)} s: ${found.length ? `${found.length} findings` : "nothing found"}.`);
  desktop.end();
  win.stop();
  await sleep(300);
  rmSync(win.dir, { recursive: true, force: true });
}
process.exit(found.length ? 1 : 0);
