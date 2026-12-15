import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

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
