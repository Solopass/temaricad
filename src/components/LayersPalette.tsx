// Layers palette: visibility, lock, colour, name, drawing scale, active layer.
import { useRef, useState } from "react";
import { useDocumentStore } from "../state/useDocumentStore";
import { setViewportLayerOverride, useLayoutStore } from "../state/layouts";
import { SCALE_PRESETS, addLayer, deleteLayer, moveLayer, moveSelectionToLayer, scaleLabel, setActiveLayer, updateLayer } from "../state/layers";
import { COLORS } from "../state/attributes";
import { parseNumber } from "../kernel/units";
import { Palette } from "./Palette";
import { postNotice } from "../state/notices";
import { askConfirm, askText } from "../state/dialogs";

/** Lineweight input: blank clears, a positive number is clamped to 0.05 mm, anything else is "invalid". */
export function parseLineweight(text: string): number | undefined | "invalid" {
  const v = text.trim();
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(0.05, n) : "invalid";
}

/** With a layout open and a viewport selected: freeze or recolour layers in that viewport only. */
function ViewportOverrides() {
  const layers = useDocumentStore((s) => s.doc.layers);
  const layoutId = useLayoutStore((s) => s.activeId);
  const vpId = useLayoutStore((s) => s.selectedVpId);
  const vp = useDocumentStore((s) => s.doc.layouts?.find((l) => l.id === layoutId)?.viewports.find((v) => v.id === vpId));
  if (!layoutId || !vp) return null;
  return (
    <div className="border-t border-black p-1 text-[10px]">
      <div className="font-bold">Layers in the selected viewport</div>
      <div className="max-h-[110px] overflow-y-auto">
        {[...layers].reverse().map((l) => {
          const o = vp.layerOverrides?.[l.id];
          return (
            <div key={l.id} className="grid grid-cols-[16px_1fr_22px] items-center gap-x-1">
              <input type="checkbox" title="Freeze in this viewport only" checked={!!o?.frozen} onChange={(e) => setViewportLayerOverride(layoutId, vp.id, l.id, { ...o, frozen: e.target.checked })} />
              <span className="truncate">{l.name}</span>
              <select
                title="Colour in this viewport only"
                className="w-[18px] appearance-none border border-black"
                style={{ background: o?.color ?? l.color ?? "#000", color: "transparent" }}
                value={o?.color ?? ""}
                onChange={(e) => setViewportLayerOverride(layoutId, vp.id, l.id, { ...o, color: e.target.value || undefined })}
              >
                <option value="" style={{ color: "#000", background: "#fff" }}>
                  Layer colour
                </option>
                {o?.color && !COLORS.some(([v]) => v === o.color) && (
                  <option value={o.color} style={{ color: "#000", background: "#fff" }}>
                    {o.color}
                  </option>
                )}
                {COLORS.filter(([v]) => v).map(([v, name]) => (
                  <option key={v} value={v} style={{ color: "#000", background: "#fff" }}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function LayersPalette({ onClose }: { onClose(): void }) {
  const layers = useDocumentStore((s) => s.doc.layers);
  const active = useDocumentStore((s) => s.doc.activeLayerId);
  const hasSelection = useDocumentStore((s) => s.selection.size > 0);
  const counts = useDocumentStore((s) => {
    const m = new Map<string, number>();
    for (const e of s.doc.entities) m.set(e.layerId, (m.get(e.layerId) ?? 0) + 1);
    return JSON.stringify([...m]);
  });
  const count = new Map<string, number>(JSON.parse(counts));
  const [editing, setEditing] = useState<string | null>(null);
  const skipRename = useRef(false);

  return (
    <Palette id="layers" title="Layers" initial={{ x: Math.max(8, window.innerWidth - 560), y: 24 }} onClose={onClose}>
      <div className="w-[400px]">
        <div className="grid grid-cols-[16px_16px_16px_16px_16px_36px_44px_1fr_88px] items-center gap-x-1 border-b border-black px-1 py-[1px] text-[10px] font-bold">
          <span title="Visible">👁</span>
          <span title="Locked">🔒</span>
          <span title="Frozen — hidden, and not editable">❄</span>
          <span title="Plot">P</span>
          <span title="Colour">■</span>
          <span title="Lineweight">W</span>
          <span title="Linetype">—</span>
          <span>Name</span>
          <span>Scale</span>
        </div>
        <div className="max-h-[240px] overflow-y-auto">
          {[...layers].reverse().map((l) => (
            <div
              key={l.id}
              className="grid grid-cols-[16px_16px_16px_16px_16px_36px_44px_1fr_88px] items-center gap-x-1 px-1 py-[1px]"
              style={{ background: l.id === active ? "#000" : undefined, color: l.id === active ? "#fff" : undefined }}
              onClick={() => setActiveLayer(l.id)}
            >
              <input type="checkbox" title="Visible" checked={l.visible} onClick={(e) => e.stopPropagation()} onChange={(e) => updateLayer(l.id, { visible: e.target.checked }, l.visible ? "Hide Layer" : "Show Layer")} />
              <input type="checkbox" title="Locked" checked={l.locked} onClick={(e) => e.stopPropagation()} onChange={(e) => updateLayer(l.id, { locked: e.target.checked }, l.locked ? "Unlock Layer" : "Lock Layer")} />
              <input type="checkbox" title="Frozen" checked={!!l.frozen} onClick={(e) => e.stopPropagation()} onChange={(e) => updateLayer(l.id, { frozen: e.target.checked || undefined }, e.target.checked ? "Freeze Layer" : "Thaw Layer")} />
              <input type="checkbox" title="Plot" checked={l.plot !== false} onClick={(e) => e.stopPropagation()} onChange={(e) => updateLayer(l.id, { plot: e.target.checked ? undefined : false }, e.target.checked ? "Plot Layer" : "Don't Plot Layer")} />
              <select
                title="Colour"
                className="w-[18px] appearance-none border border-black"
                style={{ background: l.color || "#000", color: "transparent" }}
                value={l.color ?? ""}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => updateLayer(l.id, { color: e.target.value || undefined }, "Layer Colour")}
              >
                {l.color && !COLORS.some(([v]) => v === l.color) && (
                  <option value={l.color} style={{ color: "#000", background: "#fff" }}>
                    {l.color}
                  </option>
                )}
                {COLORS.map(([v, name]) => (
                  <option key={v} value={v} style={{ color: "#000", background: "#fff" }}>
                    {v ? name : "Black (default)"}
                  </option>
                ))}
              </select>
              <input
                key={`${l.id}:${l.lineWeight ?? ""}`}
                title="Lineweight, paper mm. Objects with their own pen keep it."
                className="mac-field w-[36px] text-[10px] text-black"
                defaultValue={l.lineWeight ?? ""}
                placeholder="—"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                onBlur={(e) => {
                  const r = parseLineweight(e.target.value);
                  if (r === "invalid") {
                    e.target.value = l.lineWeight !== undefined ? String(l.lineWeight) : "";
                    return;
                  }
                  e.target.value = r !== undefined ? String(r) : "";
                  updateLayer(l.id, { lineWeight: r }, "Layer Lineweight");
                }}
              />
              <select
                title="Linetype. Objects with their own pattern keep it."
                className="mac-field w-[44px] text-[10px] text-black"
                value={l.dash ?? ""}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => updateLayer(l.id, { dash: e.target.value || undefined }, "Layer Linetype")}
              >
                <option value="">Solid</option>
                <option value="dashed">Dash</option>
                <option value="hidden">Hidden</option>
                <option value="center">Center</option>
                <option value="dotted">Dot</option>
                <option value="dashdot">Dash dot</option>
              </select>
              {editing === l.id ? (
                <input
                  autoFocus
                  className="mac-field text-black"
                  defaultValue={l.name}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => {
                    setEditing(null);
                    // Escape cancelled the rename: the blur from unmounting must not commit it.
                    if (skipRename.current) {
                      skipRename.current = false;
                      return;
                    }
                    const name = e.target.value.trim();
                    if (!name || name === l.name) return;
                    // Same rule as layer.set: names are unique.
                    if (layers.some((o) => o.id !== l.id && o.name === name)) postNotice(`A layer named "${name}" already exists.`);
                    else updateLayer(l.id, { name }, "Rename Layer");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") {
                      skipRename.current = true;
                      setEditing(null);
                    }
                  }}
                />
              ) : (
                <span className="truncate" onDoubleClick={() => {
                    skipRename.current = false;
                    setEditing(l.id);
                  }} title="Double-click to rename">
                  {l.name} <span className="text-[10px] opacity-60">({count.get(l.id) ?? 0})</span>
                </span>
              )}
              <select
                className="mac-field w-[88px] text-[10px] text-black"
                value={String(l.scale)}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const applyScale = (n: number) => {
                    const doc = useDocumentStore.getState().doc;
                    const cur = doc.layers.find((x) => x.id === l.id);
                    if (!cur || !(n > 0) || n === cur.scale) return;
                    const hasScaled = doc.entities.some(
                      (en) => !en.bufferOf && en.layerId === cur.id && ((en.kind === "polyline" && en.panels) || (en.kind === "text" && en.table)),
                    );
                    updateLayer(cur.id, { scale: n }, "Layer Scale");
                    if (hasScaled) {
                      postNotice(`Layer "${cur.name}" has a panel layout or table laid out for 1:${+cur.scale.toFixed(4)}; its text may overlap at 1:${+n.toFixed(4)} until redrawn.`);
                    }
                  };
                  if (e.target.value === "custom") {
                    const seq = useDocumentStore.getState().loadSeq;
                    void askText("Drawing scale as 1:N — enter N", String(l.scale)).then((t) => {
                      if (!t || useDocumentStore.getState().loadSeq !== seq) return;
                      try {
                        applyScale(parseNumber(t));
                      } catch {
                        /* not a number: leave the scale alone */
                      }
                    });
                    return;
                  }
                  applyScale(Number(e.target.value));
                }}
              >
                {SCALE_PRESETS.map(([label, v]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
                {!SCALE_PRESETS.some(([, v]) => v === l.scale) && <option value={String(l.scale)}>{scaleLabel(l.scale)}</option>}
                <option value="custom">Custom…</option>
              </select>
            </div>
          ))}
        </div>
        <ViewportOverrides />
        <div className="flex flex-wrap gap-1 border-t border-black p-1">
          <button className="mac-btn" onClick={() => addLayer()}>
            New
          </button>
          <button
            className="mac-btn"
            disabled={layers.length <= 1}
            onClick={() => {
              const l = layers.find((x) => x.id === active);
              const n = count.get(active) ?? 0;
              if (!l) return;
              if (n === 0) deleteLayer(active);
              else {
                const seq = useDocumentStore.getState().loadSeq;
                void askConfirm(`Delete "${l.name}" and the ${n} object(s) on it?`, "Delete").then((yes) => yes && useDocumentStore.getState().loadSeq === seq && deleteLayer(active));
              }
            }}
          >
            Delete
          </button>
          <button className="mac-btn" title="Move the active layer up" onClick={() => moveLayer(active, 1)}>
            ▲
          </button>
          <button className="mac-btn" title="Move the active layer down" onClick={() => moveLayer(active, -1)}>
            ▼
          </button>
          <button className="mac-btn" disabled={!hasSelection} onClick={() => moveSelectionToLayer(active)}>
            Move Selection Here
          </button>
        </div>
      </div>
    </Palette>
  );
}
