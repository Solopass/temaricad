import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { setHost } from "./api/host";
import { askConfirm, askText } from "./state/dialogs";

// The window's own prompt and confirm do not exist in the macOS webview: use the app's dialogs.
setHost({ prompt: (message, initial) => askText(message, initial ?? ""), confirm: (message) => askConfirm(message) });

// Live mode: let `tcad --live` drive this window. Dev server only.
if (import.meta.hot) {
  const hot = import.meta.hot;
  void import("./bridge/client").then((m) => m.startBridgeClient(hot));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
