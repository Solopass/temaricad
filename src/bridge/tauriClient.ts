// Window side of live mode in an installed (non-dev) Tauri build. The Rust side
// (src-tauri/src/bridge.rs) listens on loopback and forwards each request here as a
// `tcad:request` event; the answer goes back through the `tcad_respond` command.
// In dev the Vite bridge does this job instead (see client.ts).
import { handleRequest } from "./client";
import type { Envelope } from "../api/commands";
import type { BridgeRequest } from "./relay";

export async function startTauriBridge(): Promise<(() => void) | undefined> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  // Also the heartbeat: the listener counts this window as connected while hellos keep coming.
  const hello = () => invoke<boolean>("tcad_hello").catch(() => false);
  // The bridge is opt-in on the Rust side; when it is off there is nothing to listen to.
  // Listen first: requests that arrive right after the hello would otherwise time out.
  const un = await listen<BridgeRequest>("tcad:request", (ev) => {
    const req = ev.payload;
    let envelope: Envelope;
    try {
      envelope = handleRequest(req);
    } catch (e) {
      envelope = { ok: false, command: req.command ?? "batch", error: { code: "internal", message: `Unexpected error: ${(e as Error).message}` } };
    }
    // The backend can refuse during shutdown; nothing is left to do about it.
    invoke("tcad_respond", { id: req.id, envelope }).catch(() => {});
  });
  if (!(await hello())) {
    un();
    return undefined;
  }
  const timer = setInterval(() => void hello(), 5000);
  return () => {
    clearInterval(timer);
    un();
  };
}
