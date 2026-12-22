// A TemariCad window without a window: the app's own drawing store and agent tools, connected to the
// real bridge (bridge/temaricad-mcp.ts) on its own port. The window the user has open is not involved.
import "../src/api/commands/png";
import { getCommand } from "../src/api/registry";
import { storeSession } from "../src/state/storeSession";
import { plotExtent } from "../src/api/commands/files";
import { AGENT_TOOLS } from "../src/agent/toolDefs";
import { AgentToolError, runAgentTool, type AgentHost } from "../src/agent/tools";

export const ORIGIN = "http://127.0.0.1:5183";

function png(width: number, layout?: string): Uint8Array {
  const r = getCommand("export.png")!.run(storeSession, { width, ...(layout ? { layout } : {}) }) as { base64: string };
  return new Uint8Array(Buffer.from(r.base64, "base64"));
}

export const host: AgentHost = {
  // Nobody is there to ask. Like "Allow save & delete" in the panel.
  unattended: true,
  confirm: async () => false,
  zoomFit: () => {},
  renderPng: async (maxPx, layout) => ({ png: png(maxPx, layout?.id), bbox: layout ? null : plotExtent(storeSession) }),
};

/** The drawing as a picture, or null when there is nothing to show. */
export function picture(layout?: string): Uint8Array | null {
  try {
    return png(1400, layout);
  } catch {
    return null;
  }
}

/** Answer the bridge's calls until closed. Retries until the bridge is up. */
export function openWindow(port: number): { close(): void } {
  let closed = false;
  let sock: WebSocket | null = null;
  const connect = () => {
    if (closed) return;
    // Bun's WebSocket takes headers; the DOM type doesn't know that.
    const ws = new (WebSocket as unknown as new (url: string, o: object) => WebSocket)(`ws://127.0.0.1:${port}/temaricad`, { headers: { Origin: ORIGIN } });
    sock = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", app: "temaricad", tools: AGENT_TOOLS.map((t) => t.name) }));
    ws.onerror = () => {};
    ws.onclose = () => void setTimeout(connect, 200);
    ws.onmessage = async (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type !== "call") return;
      let body: object;
      try {
        body = { ok: true, result: await runAgentTool(msg.name, msg.args, host) };
      } catch (e) {
        body = { ok: false, error: e instanceof AgentToolError ? e.message : `Internal error: ${(e as Error)?.message ?? e}` };
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "result", id: msg.id, ...body }));
    };
  };
  connect();
  return {
    close() {
      closed = true;
      sock?.close();
    },
  };
}
