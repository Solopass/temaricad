// `bun run sweep:window` drives the real app in a hidden Chrome: every menu item, dialog and tool, and
// prints only what looks wrong (errors, nothing happening, a dialog that can't be closed). No AI, a few
// minutes. It starts its own page server on port 5183 (or uses one already there) and its own Chrome
// profile, so no drawing of yours is touched.
//
//   bun run sweep:window              everything
//   bun run sweep:window menus        only the menu items and their dialogs (or: tools)
//   bun run sweep:window Arrange      only items or tools whose name contains this
//
// Set CHROME to the browser's path if it isn't found. A picture of each finding is saved and named.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const URL_ = "http://127.0.0.1:5183/";
const wanted = process.argv.slice(2);

const CHROMES = [
  process.env.CHROME,
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chromium-browser"),
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
const chromePath = CHROMES.find((p): p is string => !!p && existsSync(p));
if (!chromePath) {
  console.error("No Chrome or Edge found. Set CHROME to its path.");
  process.exit(2);
}

const sleep = (ms: number) => Bun.sleep(ms);
const dir = mkdtempSync(join(tmpdir(), "temari-window-"));
const serves = () => fetch(URL_).then((r) => r.ok, () => false);

const server = (await serves()) ? null : Bun.spawn([process.execPath, "x", "vite"], { cwd: ROOT, stdout: "ignore", stderr: "ignore" });
for (let i = 0; i < 100 && !(await serves()); i++) await sleep(200);

const chrome = Bun.spawn([chromePath, "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--window-size=1400,900", ...(process.platform === "linux" ? ["--no-sandbox"] : []), "about:blank"], { stdout: "ignore", stderr: "ignore" });
const stop = () => {
  chrome.kill();
  server?.kill();
};
process.on("exit", stop);

// ---------------------------------------------------------------- talking to Chrome

const portFile = join(dir, "profile", "DevToolsActivePort");
for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
const port = readFileSync(portFile, "utf8").split("\n")[0];
const target = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as any[]).find((t) => t.type === "page");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok) => socket.addEventListener("open", ok));

let next = 0;
const waiting = new Map<number, (m: any) => void>();
let errors: string[] = [];
let loaded: () => void = () => {};
socket.addEventListener("message", (e) => {
  const m = JSON.parse(String(e.data));
  if (m.id) return waiting.get(m.id)?.(m);
  if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description?.split("\n")[0] ?? m.params.exceptionDetails.text);
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a: any) => a.value ?? a.description ?? "").join(" ").slice(0, 200));
  if (m.method === "Page.loadEventFired") loaded();
  if (m.method === "Page.javascriptDialogOpening") void send("Page.handleJavaScriptDialog", { accept: true });
});
function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const id = ++next;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((ok, bad) => {
    const timer = setTimeout(() => bad(new Error(`the page stopped answering (${method})`)), 20_000);
    waiting.set(id, (m) => {
      clearTimeout(timer);
      waiting.delete(id);
      m.error ? bad(new Error(m.error.message)) : ok(m.result);
    });
  });
}

/** Run a function inside the page. */
async function page<T, A extends unknown[]>(fn: (...args: A) => T | Promise<T>, ...args: A): Promise<T> {
  const r = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value as T;
}

await send("Runtime.enable");
await send("Page.enable");
// No file windows and no real downloads: note what would have been written or asked for.
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `localStorage.clear(); window.__files = [];
  delete window.showSaveFilePicker; delete window.showOpenFilePicker;
  HTMLAnchorElement.prototype.click = function () { __files.push("download " + this.download); };
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () { if (this.type === "file") __files.push("open " + this.accept); else click.call(this); };
  window.open = () => { __files.push("window"); return null; }; window.print = () => __files.push("print");`,
});

async function mouse(x: number, y: number, type: "mouseMoved" | "mousePressed" | "mouseReleased", buttons = 0) {
  await send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: 1 });
}
async function click(x: number, y: number) {
  await mouse(x, y, "mouseMoved");
  await mouse(x, y, "mousePressed", 1);
  await mouse(x, y, "mouseReleased");
  await sleep(30);
}
async function key(k: string) {
  const code = { Escape: 27, Enter: 13 }[k] ?? 0;
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, windowsVirtualKeyCode: code, ...(k === "Enter" ? { text: "\r" } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, windowsVirtualKeyCode: code });
  await sleep(50);
}

/** The middle of the first element that matches, scrolled into view. */
const spot = (selector: string, text?: string) =>
  page(
    (selector: string, text: string | null) => {
      const el = [...document.querySelectorAll<HTMLElement>(selector)].find((e) => text === null || e.textContent!.replace("✓", "").trim().startsWith(text) || e.title.startsWith(text));
      if (!el) return null;
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.x + Math.min(r.width / 2, 40), y: r.y + r.height / 2 };
    },
    selector,
    text ?? null,
  );

// ---------------------------------------------------------------- the app's state

/** What can be seen or saved. If none of it changes, nothing happened. */
const state = () =>
  page(async () => {
    const { useDocumentStore } = await import("/src/state/useDocumentStore.ts" as string);
    const { useCursorStore } = await import("/src/state/useCursorStore.ts" as string);
    const s = useDocumentStore.getState();
    return {
      doc: JSON.stringify(s.doc),
      entities: s.doc.entities.length as number,
      selected: s.selection.size as number,
      view: JSON.stringify(useCursorStore.getState().view),
      html: document.body.innerHTML,
      files: (window as any).__files.join() as string,
      storage: JSON.stringify(localStorage),
      dialogs: document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length,
    };
  });

type Start = "empty" | "shapes" | "selected" | "panels" | "solid" | "sheet" | "tools" | "parts";

/** A new page holding a known drawing. */
async function open(start: Start) {
  const done = new Promise<void>((ok) => (loaded = ok));
  await send("Page.navigate", { url: URL_ });
  await done;
  errors = [];
  for (let i = 0; i < 100 && !(await page(() => !!document.querySelector("[data-menubar]"))); i++) await sleep(100);
  await page(async (start: string) => {
    const { useDocumentStore } = await import("/src/state/useDocumentStore.ts" as string);
    const { storeSession } = await import("/src/state/storeSession.ts" as string);
    const { execute } = await import("/src/api/commands/index.ts" as string);
    const run = (name: string, args: object) => {
      const r = execute(storeSession, name, args);
      if (!r.ok) throw new Error(`setup ${name}: ${r.error.message}`);
      return r.data;
    };
    // The welcome card would cover the drawing.
    [...document.querySelectorAll("button")].find((b) => /^(Start drawing|Got it|Close|OK)$/.test(b.textContent!.trim()))?.click();
    run("doc.set", { units: "mm" });
    if (start === "empty") return;
    run("draw.line", { id: "L1", from: [0, 0], to: [1000, 0] });
    run("draw.line", { id: "L2", from: [500, -300], to: [500, 300] });
    run("draw.line", { id: "L3", from: [1200, -300], to: [1200, 300] });
    run("draw.line", { id: "L4", from: [1000, 0], to: [1000, 400] });
    run("draw.rect", { id: "R1", from: [0, 500], to: [400, 800] });
    run("draw.circle", { id: "C1", center: [900, 700], r: 100 });
    run("draw.dim", { id: "D1", type: "horizontal", from: [0, 0], to: [1000, 0], offset: -200 });
    run("draw.text", { id: "T1", text: "Note", at: [0, 1400], height: 50 });
    let pick: string[] = ["L1", "R1", "C1"];
    if (start === "panels") {
      const p = run("draw.panels", { width: 3000, height: 2000, panelWidth: 1000, panelHeight: 1000, at: [0, 3000] });
      pick = p.created.slice(0, 1);
    }
    if (start === "solid") {
      const s = run("draw.solids", { at: [2000, 0], solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 400, d: 300, h: 200 }] });
      pick = s.created.slice(0, 1);
    }
    if (start === "sheet") {
      const l = run("layout.add", { name: "S1" });
      const { useLayoutStore } = await import("/src/state/layouts.ts" as string);
      useLayoutStore.getState().setActive(l.layout);
    }
    if (start === "parts") {
      // Something of each kind that has its own menu items: a dimension, a wall with a door, a symbol.
      run("draw.wall", { id: "W9", from: [0, -2000], to: [3000, -2000], thickness: 115 });
      run("wall.style", { ids: ["W9"], style: "stud" });
      run("opening.add", { wall: "W9", symbol: "builtin:door-single", at: 1500 });
      const placed = run("symbol.place", { symbol: "builtin:toilet", at: [2000, -1000] });
      pick = ["D1", "W9", ...useDocumentStore.getState().doc.entities.filter((e: any) => e.kind === "symbol").map((e: any) => e.id)];
      void placed;
    }
    if (start === "tools") {
      // A red dashed line to copy properties from, a closed room, two crossing walls and a 3D view.
      run("style", { ids: ["L2"], color: "#cc0000", dash: "dashed" });
      for (const [a, b] of [[[0, -2000], [2000, -2000]], [[2000, -2000], [2000, -1000]], [[2000, -1000], [0, -1000]], [[0, -1000], [0, -2000]]]) run("draw.wall", { from: a, to: b, thickness: 115 });
      run("draw.wall", { from: [2500, -1500], to: [3500, -1500], thickness: 115 });
      run("draw.wall", { from: [3000, -2000], to: [3000, -1540], thickness: 115 });
      // Two walls that cross.
      run("draw.wall", { from: [4000, -1500], to: [5000, -1500], thickness: 115 });
      run("draw.wall", { from: [4500, -2000], to: [4500, -1000], thickness: 115 });
      run("draw.solids", { at: [2000, 0], solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 400, d: 300, h: 200, name: "body" }] });
    }
    if (start === "selected" || start === "panels" || start === "solid" || start === "parts") useDocumentStore.getState().setSelection(pick);
  }, start);
  await sleep(150);
  await page(() => window.dispatchEvent(new Event("temaricad:fit")));
  await sleep(100);
}

// ---------------------------------------------------------------- findings

const found: string[] = [];
let tried = 0;
async function finding(sure: "high" | "medium" | "low", what: string, got: string, expected: string) {
  const picture = join(tmpdir(), `temari-window-${found.length + 1}.png`);
  try {
    writeFileSync(picture, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  } catch {
    /* the page is gone */
  }
  found.push(what);
  console.log(`[${sure}] ${what}\n    got: ${got}\n    expected: ${expected}\n    picture: ${picture}`);
}
async function noErrors(what: string) {
  if (errors.length) await finding("high", what, `error: ${[...new Set(errors)].slice(0, 2).join(" | ")}`, "no errors");
  errors = [];
}

// ---------------------------------------------------------------- menus and dialogs

async function openMenu(menu: string) {
  const at = await spot("[data-menubar] button[aria-haspopup]", menu);
  if (!at) return false;
  await click(at.x, at.y);
  return true;
}

const items = () => page(() => [...document.querySelectorAll<HTMLElement>("[data-menubar] .mac-menu-item")].map((e) => ({ label: e.querySelector("span")!.textContent!.replace("✓", "").trim(), disabled: e.getAttribute("aria-disabled") === "true" })));

async function choose(menu: string, label: string) {
  await openMenu(menu);
  const at = await spot("[data-menubar] .mac-menu-item", label);
  if (!at) return false;
  await click(at.x, at.y);
  await sleep(250);
  return true;
}

const PRIMARY = /^(OK|Create|Insert|Draw|Add|Apply|Done|Export|Plot|Save|Change|Update|Make)\b/;

/** Is there a dialog; close it by Escape; then open it again and press its main button. */
async function dialog(what: string, again: () => Promise<void>) {
  await key("Escape");
  if ((await state()).dialogs) await finding("medium", what, "Escape does not close the dialog", "it closes");
  await noErrors(`${what}, then Escape`);
  await again();
  const before = await state();
  if (!before.dialogs) return;
  const button = await page((pattern: string) => {
    const all = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [role="alertdialog"] button')];
    const b = all.find((x) => new RegExp(pattern).test(x.textContent!.trim()) && !x.disabled);
    if (!b) return null;
    b.scrollIntoView({ block: "nearest" });
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent!.trim() };
  }, PRIMARY.source);
  if (!button) return;
  await click(button.x, button.y);
  await sleep(300);
  const after = await state();
  await noErrors(`${what}, then "${button.text}"`);
  if (after.dialogs >= before.dialogs && after.html === before.html && after.files === before.files && after.doc === before.doc) await finding("low", `${what}, then "${button.text}"`, "nothing happens and the dialog says nothing", "it does its job or says why not");
}

/** Items that rightly leave no trace here: nothing to paste, the view already fits, the browser's own work. */
const QUIET = /^(Paste|Fit to Drawing|Fit Page|Previous View|Cut|Copy|Reset Palettes|Update Sheet References)$/;

async function menus() {
  await open("shapes");
  const titles = await page(() => [...document.querySelectorAll("[data-menubar] button[aria-haspopup]")].map((b) => b.textContent!.trim()));
  if (!titles.length) return finding("high", "the menu bar", "no menus", "menus");
  const starts: Start[] = ["shapes", "selected", "panels", "solid", "parts", "sheet", "empty"];
  for (const menu of titles) {
    // Which items each drawing enables.
    const enabled = new Map<string, Start[]>();
    for (const start of starts) {
      await open(start);
      await openMenu(menu);
      for (const i of await items()) {
        const list = enabled.get(i.label) ?? [];
        if (!i.disabled) list.push(start);
        enabled.set(i.label, list);
      }
    }
    for (const [label, on] of enabled) {
      const name = `${menu} > ${label}`;
      if (wanted.length && !wanted.some((w) => w === "menus" || name.includes(w))) continue;
      if (!on.length) {
        if (!/Can't|Undo Agent Run/.test(label)) await finding("low", name, "greyed out in every drawing tried", "a way to use it");
        continue;
      }
      // The first drawing that enables it, and the empty one, which must not break it.
      for (const start of [...new Set([on[0], ...(on.includes("empty") ? ["empty" as Start] : [])])]) {
        tried++;
        try {
          await open(start);
          const before = await state();
          await choose(menu, label);
          const after = await state();
          await noErrors(`${name} (${start} drawing)`);
          const same = after.doc === before.doc && after.view === before.view && after.files === before.files && after.storage === before.storage && after.selected === before.selected && after.html === before.html;
          if (same && start !== "empty" && !QUIET.test(label)) await finding("medium", `${name} (${start} drawing)`, "nothing happens", "something visible, or a message");
          if (after.dialogs > before.dialogs && start === on[0])
            await dialog(`${name} (${start} drawing)`, async () => {
              await open(start);
              await choose(menu, label);
            });
        } catch (e) {
          await finding("high", `${name} (${start} drawing)`, (e as Error).message.slice(0, 200), "it works");
        }
      }
    }
  }
}

// ---------------------------------------------------------------- tools

/** Screen places of drawing points. */
const screen = (points: number[][]) =>
  page(async (points: number[][]) => {
    const { useCursorStore } = await import("/src/state/useCursorStore.ts" as string);
    const { worldToScreen } = await import("/src/canvas/camera.ts" as string);
    const view = useCursorStore.getState().view;
    const canvas = [...document.querySelectorAll("canvas")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0].getBoundingClientRect();
    return points.map(([x, y]) => {
      const p = worldToScreen(view, { x, y });
      return { x: canvas.x + p.x, y: canvas.y + p.y };
    });
  }, points);

/** Where to click, when the default open space won't do. */
const PLACES: Record<string, number[][]> = {
  select: [[300, 0]],
  "select.polygon": [[-100, -100], [1100, -100], [1100, 100], [-100, 100]],
  "modify.move": [[0, 0], [100, 100]],
  "modify.copy": [[0, 0], [100, 100], [200, 200]],
  "modify.mirror": [[1600, 0], [1600, 500]],
  "modify.stretch": [[1100, 200], [1300, 400], [1200, 300], [1300, 350]],
  "lengthen": [[500, 290]],
  "lengthen.dynamic": [[500, 290], [500, 500]],
  "wall.opening": [[1000, -1000]],
  "cleanup.openT": [[3000, -1800], [2700, -1500]],
  "cleanup.break": [[4200, -1500], [4500, -1800]],
  "dimension.solid": [[2300, 275], [2300, -250]],
  "text.room": [[1000, -1500]],
  "match.selection": [[500, 200]],
  "match.pick": [[500, 200], [300, 0]],
  trim: [[800, 0]],
  extend: [[990, 0]],
  split: [[300, 0]],
  offset: [[300, 0], [300, 200]],
  fillet: [[800, 0], [1000, 200]],
  chamfer: [[800, 0], [1000, 200]],
  hatch: [[900, 700]],
  measure: [[0, 0], [1000, 0]],
  "guide.perpendicular": [[300, 0]],
  "guide.parallel": [[300, 0], [300, 200]],
  "circle.ttr": [[800, 0], [1000, 200], [900, 100]],
  "arc.tangent": [[1000, 400], [1300, 600]],
  "dimension.radius": [[1000, 700], [1200, 900]],
  "dimension.diameter": [[1000, 700], [1200, 900]],
  "dimension.centerMark": [[1000, 700]],
  "dimension.angular": [[1000, 0], [500, 0], [1000, 400]],
};
const OPEN_SPACE = [[1500, 900], [1900, 1200], [1900, 800], [1600, 1300]];

async function tools() {
  await open("shapes");
  const all = await page(async () => {
    const { TOOLS } = await import("/src/tools/defs.ts" as string);
    return TOOLS.map((t: any) => ({ id: t.id as string, label: t.label as string, methods: t.methods.map((m: any) => ({ id: m.id as string, label: m.label as string, points: m.points as number | "many", freehand: !!m.freehand })) }));
  });
  for (const tool of all)
    for (const [i, method] of tool.methods.entries()) {
      const name = `tool ${tool.label} > ${method.label}`;
      if (wanted.length && !wanted.some((w) => w === "tools" || name.includes(w))) continue;
      tried++;
      try {
        await open("tools");
        // Settings that change nothing as they come.
        await page(async () => {
          const { useToolStore } = await import("/src/state/useToolStore.ts" as string);
          const set = useToolStore.getState().setSetting;
          for (const [k, v] of Object.entries(useToolStore.getState().settings)) if (/^lengthen/i.test(k) && typeof v === "number") set(k, /percent/i.test(k) ? 150 : v + 100);
        });
        if (tool.id === "modify" || tool.id === "match")
          await page(async () => {
            const { useDocumentStore } = await import("/src/state/useDocumentStore.ts" as string);
            useDocumentStore.getState().setSelection(["L1", "L3", "R1"]);
          });
        const button = await spot("button[title]", tool.label);
        if (!button) {
          await finding("medium", name, "no button for it in the Tools palette", "a button");
          continue;
        }
        await click(button.x, button.y);
        if (i > 0) {
          const radio = await spot('[role="radiogroup"] [role="radio"]', method.label);
          if (!radio) {
            await finding("medium", name, "the method is not in the bar", "a button for it");
            continue;
          }
          await click(radio.x, radio.y);
        }
        const before = await state();
        const count = method.points === "many" || method.points === 0 ? 3 : method.points;
        const places = await screen(PLACES[`${tool.id}.${method.id}`] ?? PLACES[tool.id] ?? OPEN_SPACE.slice(0, count));
        if (method.freehand) {
          await mouse(places[0].x, places[0].y, "mouseMoved");
          await mouse(places[0].x, places[0].y, "mousePressed", 1);
          for (const p of places.slice(1)) await mouse(p.x, p.y, "mouseMoved", 1);
          await mouse(places.at(-1)!.x, places.at(-1)!.y, "mouseReleased");
        } else for (const p of places) await click(p.x, p.y);
        if (method.points === "many" || (tool.id === "select" && method.id !== "pick")) await key("Enter");
        // A box for words may have opened: fill it in and finish with Ctrl+Enter.
        if (await page(() => !!document.querySelector("textarea:focus, input[type=text]:focus"))) {
          await send("Input.insertText", { text: "abc" });
          for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
        }
        await sleep(150);
        const after = await state();
        await noErrors(name);
        const did = after.doc !== before.doc || after.dialogs > before.dialogs || (tool.id === "select" && after.selected > 0) || (tool.id === "measure" && after.html !== before.html);
        if (!did) await finding("medium", `${name}: ${places.length} clicks`, "nothing was drawn or changed", "the tool's job");
        await key("Escape");
        await key("Escape");
        await noErrors(`${name}, then Escape`);
      } catch (e) {
        await finding("high", name, (e as Error).message.slice(0, 200), "it works");
      }
    }
}

const only = wanted.length === 1 && (wanted[0] === "menus" || wanted[0] === "tools") ? wanted[0] : null;
try {
  if (only !== "tools") await menus();
  if (only !== "menus") await tools();
} finally {
  console.log(`\n${tried} things tried in the window: ${found.length ? `${found.length} findings` : "nothing found"}.`);
  stop();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(found.length ? 1 : 0);
