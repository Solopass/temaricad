// Dev-server side of live mode. Adds, on the loopback dev server only:
//   GET  /__tcad/status   → { apps: n }
//   POST /__tcad/exec     → run a command (or batch) in the open app window
// Both need `Authorization: Bearer <token>`. The token and URL are written to
// .tcad-bridge.json so `tcad --live` can find them. Window ↔ server traffic
// rides Vite's own websocket (custom events). `tauri dev` loads this same dev
// server, so the desktop app is covered too.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { Relay, type BridgeResponse } from "./relay";

export const BRIDGE_FILE = ".tcad-bridge.json";

export interface BridgeInfo {
  url: string;
  token: string;
  pid: number;
}

const MAX_BODY = 8 * 1024 * 1024;

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        if (size - c.length <= MAX_BODY) {
          reject(new BodyTooLarge());
          // Stop pulling the rest of an oversized upload into the event loop; the 413 still flushes on `res`.
          req.pause?.();
        }
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Constant-time string comparison (length is compared first, in UTF-8 bytes). */
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
};

export function tcadBridge(opts: { relay?: Relay } = {}): Plugin {
  const relay = opts.relay ?? new Relay();
  const token = randomBytes(24).toString("hex");
  let file = "";

  return {
    name: "tcad-bridge",
    apply: "serve",
    configureServer(server) {
      if (process.env.TCAD_BRIDGE === "0") return;
      const root = server.config.root;
      file = join(root, BRIDGE_FILE);

      // Window side. One close listener per socket, however many heartbeats arrive.
      const socketApps = new WeakMap<object, Set<string>>();
      server.ws.on("tcad:hello", (data: { app: string }, client) => {
        relay.hello(data.app, (req) => client.send("tcad:request", req));
        let apps = socketApps.get(client.socket);
        if (!apps) {
          const mine = new Set<string>();
          apps = mine;
          socketApps.set(client.socket, mine);
          client.socket.once("close", () => {
            for (const id of mine) relay.bye(id);
            mine.clear();
          });
        }
        apps.add(data.app);
      });
      server.ws.on("tcad:bye", (data: { app: string }) => relay.bye(data.app));
      server.ws.on("tcad:response", (data: BridgeResponse) => relay.respond(data));

      // CLI side.
      server.middlewares.use("/__tcad", async (req, res) => {
        const addr = server.httpServer?.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const host = (req.headers.host ?? "").toLowerCase();
        // Only the loopback names, so a web page cannot reach this through DNS rebinding.
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, { error: "forbidden host" });
        // Browsers always send Origin on cross-site requests; the CLI never does.
        if (req.headers.origin !== undefined) return send(res, 403, { error: "forbidden origin" });
        if (!safeEqual(req.headers.authorization ?? "", `Bearer ${token}`)) return send(res, 401, { error: "missing or wrong token" });
        const path = (req.url ?? "").split("?")[0];
        if (req.method === "GET" && path === "/status") return send(res, 200, { apps: relay.count() });
        if (req.method === "POST" && path === "/exec") {
          let body: { command?: unknown; args?: unknown; batch?: unknown };
          try {
            const parsed: unknown = JSON.parse(await readBody(req));
            if (!isObj(parsed)) return send(res, 400, { error: "body must be a JSON object" });
            body = parsed;
          } catch (err) {
            if (err instanceof BodyTooLarge) {
              res.setHeader("connection", "close");
              return send(res, 413, { error: "body too large" });
            }
            return send(res, 400, { error: "body must be JSON" });
          }
          if (body.batch !== undefined && !Array.isArray(body.batch)) return send(res, 400, { error: '"batch" must be an array' });
          const batch = Array.isArray(body.batch) ? (body.batch as { command: string; args?: Record<string, unknown> }[]) : undefined;
          if (batch && !batch.every((st) => isObj(st) && typeof st.command === "string" && (st.args === undefined || isObj(st.args)))) return send(res, 400, { error: 'every "batch" step must be {command: string, args?: object}' });
          if (!batch && typeof body.command !== "string") return send(res, 400, { error: 'give "command" or "batch"' });
          if (!batch && body.args !== undefined && !isObj(body.args)) return send(res, 400, { error: '"args" must be an object' });
          const env = await relay.exec(batch ? { batch } : { command: body.command as string, args: (body.args as Record<string, unknown>) ?? {} });
          return send(res, 200, env);
        }
        send(res, 404, { error: "not found" });
      });

      const write = () => {
        const addr = server.httpServer?.address();
        if (!addr || typeof addr === "string") return;
        const info: BridgeInfo = { url: `http://127.0.0.1:${addr.port}`, token, pid: process.pid };
        // Written whole to a private temp file and renamed in, so `tcad --live` never reads a half-written file.
        const tmp = `${file}.${process.pid}.tmp`;
        try {
          writeFileSync(tmp, JSON.stringify(info), { mode: 0o600 });
          // `mode` only applies when the file is created: tighten a stale temp file with looser permissions.
          try {
            chmodSync(tmp, 0o600);
          } catch {}
          renameSync(tmp, file);
        } catch (e) {
          rmSync(tmp, { force: true });
          throw e;
        }
      };
      if (server.httpServer?.listening) write();
      else server.httpServer?.once("listening", write);
      const cleanup = () => {
        try {
          const cur = JSON.parse(readFileSync(file, "utf8")) as { pid?: number };
          if (cur.pid === process.pid) rmSync(file, { force: true });
        } catch {
          /* already gone */
        }
      };
      server.httpServer?.once("close", cleanup);
      process.once("exit", cleanup);
    },
  };
}
