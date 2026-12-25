// What the desktop app's Rust side does for the page, for a page in a plain browser: starting and stopping the agent
// program (src-tauri/src/agent.rs, same order and same rules) and harmless answers to the rest. Not the real thing:
// `cargo test` and the installed app cover that.
import type { startWindow } from "./chrome";

const STOP_GRACE = 8000;
const STDERR_LINES = 15;

/** Runs in the page first, so the app takes the browser for its desktop window. */
export const DESKTOP_PAGE = `(() => {
  const callbacks = new Map(); let next = 1;
  const answers = new Map(); let calls = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(fn, once) { const id = next++; callbacks.set(id, (v) => { if (once) callbacks.delete(id); return fn(v); }); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    runCallback(id, v) { callbacks.get(id)?.(v); },
    invoke(cmd, args) { return new Promise((ok, bad) => { const id = ++calls; answers.set(id, [ok, bad]); window.__desktop(JSON.stringify({ id, cmd, args: args instanceof Uint8Array ? null : args })); }); },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__answer = (id, ok, v) => { const a = answers.get(id); answers.delete(id); a?.[ok ? 0 : 1](v); };
})();`;

interface Setup {
  command: string;
  args: string[];
  env: Record<string, string>;
}
type Win = Awaited<ReturnType<typeof startWindow>>;

export async function actAsDesktop(win: Win, setup: { agent: Setup | null }) {
  let running: { proc: Bun.Subprocess<"pipe", "pipe", "pipe">; stopping: boolean } | null = null;
  /** Commands the page used, and notifications it sent. */
  const used: { cmd: string; args: any }[] = [];
  const started: any[] = [];
  let killed = 0;
  let pageNo = 0;

  const kill = (pid: number) => {
    killed++;
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(pid)]);
    else process.kill(-pid, "SIGKILL");
  };

  function start(a: any) {
    if (running) throw "The agent is already working.";
    if (!setup.agent) throw "No agent is set up yet.";
    const request = JSON.stringify({ prompt: a.prompt, think: a.think, resume: a.resume, mode: a.mode });
    if (Buffer.byteLength(request) > 32_000) throw "That message is too long for the agent.";
    started.push(a);
    const env: Record<string, string | undefined> = { ...process.env, TEMARICAD_BRIDGE_ORIGINS: "http://127.0.0.1:5183", ...setup.agent.env, TEMARICAD_RUN: a.run };
    if (a.toolGroups?.trim()) env.TEMARICAD_TOOL_GROUPS ??= a.toolGroups;
    const proc = Bun.spawn([setup.agent.command, ...setup.agent.args], { env, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: process.platform !== "win32" });
    proc.stdin.write(`${request}\n`);
    proc.stdin.flush();
    const me = { proc, stopping: false };
    running = me;
    const channel = Number(String(a.onEvent).replace("__CHANNEL__:", ""));
    const here = pageNo;
    let index = 0;
    // A page that was reloaded is gone, and its channel with it.
    const tell = (message: string) => here === pageNo && win.page((id: number, m: object) => (window as any).__TAURI_INTERNALS__.runCallback(id, m), channel, { index: index++, message }).catch(() => {});
    const err = new Response(proc.stderr).text();
    void (async () => {
      let rest = "";
      const words = new TextDecoder();
      for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
        rest += words.decode(chunk, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop()!;
        for (const l of lines) await tell(l.trimEnd());
      }
      const code = await proc.exited;
      if (running === me) running = null;
      await tell(JSON.stringify({ type: "exit", code: proc.signalCode ? null : code, log: (await err).trimEnd().split("\n").slice(-STDERR_LINES).join("\n") }));
    })();
  }

  function stop() {
    const me = running;
    if (!me || me.stopping) return;
    me.stopping = true;
    me.proc.stdin.end();
    setTimeout(() => running === me && kill(me.proc.pid), STOP_GRACE);
  }

  function answer(cmd: string, a: any): unknown {
    if (cmd === "agent_problem") return setup.agent ? null : "No agent is set up yet.";
    if (cmd === "agent_start") return start(a);
    if (cmd === "agent_stop") return stop();
    if (cmd === "take_opened_files") return [];
    if (cmd === "tcad_hello") return false;
    if (cmd === "plugin:event|listen") return 1;
    if (cmd === "plugin:fs|exists") return false;
    if (cmd === "plugin:path|resolve_directory") return "/stand-in";
    if (cmd === "plugin:path|join") return a.paths.join("/");
    if (cmd === "plugin:notification|is_permission_granted") return true;
    return null;
  }

  await win.bind("__desktop", (payload) => {
    const { id, cmd, args } = JSON.parse(payload);
    used.push({ cmd, args });
    let ok = true;
    let v: unknown;
    try {
      v = answer(cmd, args) ?? null;
    } catch (e) {
      ok = false;
      v = String(e);
    }
    void win.page((id: number, ok: boolean, v: unknown) => (window as any).__answer(id, ok, v), id, ok, v).catch(() => {});
  });

  return {
    used,
    started,
    killed: () => killed,
    busy: () => running !== null,
    /** Call before the page is loaded again. */
    newPage: () => void pageNo++,
    end: () => {
      if (running) kill(running.proc.pid);
    },
  };
}
