// The app in a hidden Chrome, for the scripts that click through it (window.ts, agent-window.ts). It starts its
// own page server on port 5183 (or uses one already there) and its own Chrome profile.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
export const PAGE = "http://127.0.0.1:5183/";

const CHROMES = [
  process.env.CHROME,
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chromium-browser"),
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

const sleep = (ms: number) => Bun.sleep(ms);
const serves = () => fetch(PAGE).then((r) => r.ok, () => false);

/** Serve the app's pages, unless something already does. Returns how to end that. */
export async function servePages(): Promise<() => void> {
  if (await serves()) return () => {};
  // In this process, so it can't outlive it: on Windows, ending a "bun x vite" left the server it had started running.
  const { createServer } = await import("vite");
  const server = await createServer({ root: ROOT, configFile: join(ROOT, "vite.config.ts"), logLevel: "silent" });
  await server.listen();
  return () => void server.close();
}

/** `before` runs in every new page ahead of the app's own code. */
export async function startWindow(before: string) {
  const chromePath = CHROMES.find((p): p is string => !!p && existsSync(p));
  if (!chromePath) {
    console.error("No Chrome or Edge found. Set CHROME to its path.");
    process.exit(2);
  }
  const dir = mkdtempSync(join(tmpdir(), "temari-window-"));
  const stopPages = await servePages();

  const chrome = Bun.spawn([chromePath, "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--window-size=1400,900", ...(process.platform === "linux" ? ["--no-sandbox"] : []), "about:blank"], { stdout: "ignore", stderr: "ignore" });
  const stop = () => {
    chrome.kill();
    stopPages();
  };
  process.on("exit", stop);

  const portFile = join(dir, "profile", "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  const target = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as any[]).find((t) => t.type === "page");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok) => socket.addEventListener("open", ok));

  let next = 0;
  const waiting = new Map<number, (m: any) => void>();
  const bindings = new Map<string, (payload: string) => void>();
  let errors: string[] = [];
  let loaded: () => void = () => {};
  socket.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) return waiting.get(m.id)?.(m);
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description?.split("\n")[0] ?? m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a: any) => a.value ?? a.description ?? "").join(" ").slice(0, 200));
    if (m.method === "Runtime.bindingCalled") bindings.get(m.params.name)?.(m.params.payload);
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

  /** A function the page can call with one text. */
  async function bind(name: string, fn: (payload: string) => void) {
    bindings.set(name, fn);
    await send("Runtime.addBinding", { name });
  }

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: before });

  async function mouse(x: number, y: number, type: "mouseMoved" | "mousePressed" | "mouseReleased", buttons = 0) {
    await send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: 1 });
  }
  async function click(x: number, y: number) {
    await mouse(x, y, "mouseMoved");
    await mouse(x, y, "mousePressed", 1);
    await mouse(x, y, "mouseReleased");
    await sleep(30);
  }
  /** `modifiers`: 1 Alt, 2 Ctrl, 8 Shift. */
  async function key(k: string, modifiers = 0) {
    const code = { Escape: 27, Enter: 13, ArrowUp: 38 }[k] ?? (/^[a-z0-9]$/i.test(k) ? k.toUpperCase().charCodeAt(0) : 0);
    const physical = /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : /^\d$/.test(k) ? `Digit${k}` : k;
    const text = k === "Enter" ? "\r" : k.length === 1 && !(modifiers & 3) ? k : undefined;
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: physical, windowsVirtualKeyCode: code, modifiers, ...(text ? { text } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: physical, windowsVirtualKeyCode: code, modifiers });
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

  /** Open the app in a fresh page and wait until it is up. */
  async function load() {
    const done = new Promise<void>((ok) => (loaded = ok));
    await send("Page.navigate", { url: PAGE });
    await done;
    errors = [];
    for (let i = 0; i < 100 && !(await page(() => !!document.querySelector("[data-menubar]"))); i++) await sleep(100);
  }

  /** Errors since the last time this was asked. */
  function takeErrors(): string[] {
    const e = errors;
    errors = [];
    return e;
  }

  const picture = async () => Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64");

  return { send, page, bind, mouse, click, key, spot, load, takeErrors, picture, stop, dir };
}
