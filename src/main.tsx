import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { startAgentNotifications } from "./agent/agentNotify";
import { offerInstructions } from "./agent/agentPlan";
import { setHost } from "./api/host";
import { isTauri } from "./io/platform";
import { askConfirm, askText } from "./state/dialogs";

// The window's own prompt and confirm do not exist in the macOS webview: use the app's dialogs.
setHost({ prompt: (message, initial) => askText(message, initial ?? ""), confirm: (message) => askConfirm(message), offerInstructions });

startAgentNotifications();

// Live mode: let `tcad --live` drive this window. Through the dev server's bridge in dev,
// through the Rust listener in an installed Tauri build (when the person has turned it on).
if (import.meta.hot) {
  const hot = import.meta.hot;
  void import("./bridge/client").then((m) => m.startBridgeClient(hot));
} else if (isTauri()) {
  void import("./bridge/tauriClient").then((m) => m.startTauriBridge());
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
