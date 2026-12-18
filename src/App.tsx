import { useEffect, useState } from "react";
import { MenuBar } from "./components/MenuBar";
import { AgentBridgePanel } from "./components/AgentBridgePanel";
import { AgentPanel } from "./components/AgentPanel";
import { MethodsBar } from "./components/MethodsBar";
import { Viewport } from "./components/Viewport";
import { ToolsPalette } from "./components/ToolsPalette";
import { ModifiersPalette } from "./components/ModifiersPalette";
import { LayersPalette } from "./components/LayersPalette";
import { AttributesPalette } from "./components/AttributesPalette";
import { SymbolsPalette } from "./components/SymbolsPalette";
import { CoordinatesHUD } from "./components/CoordinatesHUD";
import { ShortcutBar } from "./components/ShortcutBar";
import { ContextMenu } from "./components/ContextMenu";
import { useAppLifecycle } from "./components/useAppLifecycle";

export type PaletteId = "modifiers" | "layers" | "attributes" | "symbols";
export type PaletteState = Record<PaletteId, boolean>;

const KEY = "temaricad.palettes.v1";
const KEYS_OPEN = "temaricad.shortcuts.open";
function loadOpen(): PaletteState {
  const def: PaletteState = { modifiers: true, layers: true, attributes: true, symbols: false };
  try {
    return { ...def, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return def;
  }
}

const AGENT_OPEN = "temaricad.agentPanel.open";

function loadFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export default function App() {
  useAppLifecycle();
  const [open, setOpenState] = useState<PaletteState>(loadOpen);
  const [keysOpen, setKeysOpen] = useState(() => loadFlag(KEYS_OPEN));
  const [agentOpen, setAgentOpen] = useState(() => loadFlag(AGENT_OPEN));
  const saveFlag = (key: string, v: boolean) => {
    try {
      localStorage.setItem(key, v ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  };
  const setKeys = (v: boolean) => {
    setKeysOpen(v);
    saveFlag(KEYS_OPEN, v);
  };
  const setAgent = (v: boolean) => {
    setAgentOpen(v);
    saveFlag(AGENT_OPEN, v);
  };
  useEffect(() => {
    const onCmd = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id === "window.shortcuts") setKeys(!keysOpen);
      if (id === "window.agent") setAgent(!agentOpen);
      const palettes: Record<string, PaletteId> = {
        "window.modifiers": "modifiers",
        "window.layers": "layers",
        "window.attributes": "attributes",
        "window.symbols": "symbols",
      };
      const pid = palettes[id];
      if (pid) setOpen(pid, !open[pid]);
    };
    window.addEventListener("temaricad:command", onCmd);
    return () => window.removeEventListener("temaricad:command", onCmd);
  }, [keysOpen, agentOpen, open]);
  const setOpen = (id: PaletteId, v: boolean) =>
    setOpenState((s) => {
      const next = { ...s, [id]: v };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  return (
    <div className="flex h-full flex-col">
      <MenuBar palettes={open} setPalette={setOpen} keysOpen={keysOpen} agentOpen={agentOpen} />
      <MethodsBar />
      <div className="relative min-h-0 flex-1">
        <Viewport />
        <ToolsPalette />
        {open.modifiers && <ModifiersPalette onClose={() => setOpen("modifiers", false)} />}
        {open.layers && <LayersPalette onClose={() => setOpen("layers", false)} />}
        {open.attributes && <AttributesPalette onClose={() => setOpen("attributes", false)} />}
        {open.symbols && <SymbolsPalette onClose={() => setOpen("symbols", false)} />}
      </div>
      {agentOpen && <AgentPanel onClose={() => setAgent(false)} />}
      {keysOpen && <ShortcutBar onClose={() => setKeys(false)} />}
      <CoordinatesHUD keysOpen={keysOpen} onToggleKeys={() => setKeys(!keysOpen)} />
      <ContextMenu />
      <AgentBridgePanel />
    </div>
  );
}
