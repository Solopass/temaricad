// Tabs along the bottom of the drawing: Model, then one tab per paper layout.
import { useEffect, useState } from "react";
import type { Layout } from "../kernel/types";
import { useDocumentStore } from "../state/useDocumentStore";
import { addLayout, removeLayout, updateLayout, useLayoutStore } from "../state/layouts";

export function LayoutTabs() {
  const layouts = useDocumentStore((s) => s.doc.layouts);
  const activeId = useLayoutStore((s) => s.activeId);
  const setActive = useLayoutStore((s) => s.setActive);
  const [scalesFor, setScalesFor] = useState<string | null>(null);
  useEffect(() => {
    if (activeId && !layouts?.some((l) => l.id === activeId)) setActive(null);
  }, [activeId, layouts, setActive]);
  const list = layouts ?? [];
  const active = list.find((l) => l.id === activeId) ?? null;

  return (
    <div className="flex h-[22px] items-center gap-1 border-t border-black bg-[#ddd] px-1">
      <Tab on={activeId === null} onClick={() => setActive(null)}>
        Model
      </Tab>
      {list.map((l) => (
        <Tab
          key={l.id}
          on={l.id === activeId}
          onClick={() => setActive(l.id)}
          onDoubleClick={() => {
            const name = window.prompt("Layout name", l.name);
            if (name && name !== l.name) updateLayout({ ...l, name });
          }}
        >
          {l.name}
        </Tab>
      ))}
      <button className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]" title="New layout" onClick={() => setActive(addLayout().id)}>
        +
      </button>
      {active && (
        <>
          <button className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]" onClick={() => setScalesFor(active.id)}>
            Scales
          </button>
          <button className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]" onClick={() => removeLayout(active.id)}>
            Delete
          </button>
        </>
      )}
      {scalesFor && active && active.id === scalesFor && <ViewportScales layout={active} onClose={() => setScalesFor(null)} />}
    </div>
  );
}

function Tab({ on, children, onClick, onDoubleClick }: { on: boolean; children: string; onClick(): void; onDoubleClick?(): void }) {
  return (
    <button
      className="h-[18px] border border-black px-2 text-[11px]"
      style={{ background: on ? "#fff" : "#ddd", fontWeight: on ? 700 : 400 }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      {children}
    </button>
  );
}

/** Each viewport's scale, as model millimetres per paper millimetre. */
function ViewportScales({ layout, onClose }: { layout: Layout; onClose(): void }) {
  const [scales, setScales] = useState(layout.viewports.map((v) => String(v.scale)));
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-24" onPointerDown={onClose}>
      <div className="mac-frame flex w-[280px] flex-col gap-2 p-3" onPointerDown={(e) => e.stopPropagation()}>
        <b>Viewport scales</b>
        <p className="text-[11px]">Model millimetres per paper millimetre. A smaller number looks closer.</p>
        {layout.viewports.map((vp, i) => (
          <label key={vp.id} className="flex items-center justify-between text-[12px]">
            Viewport {i + 1}
            <input
              className="mac-field w-[90px]"
              value={scales[i]}
              onChange={(e) => setScales(scales.map((s, j) => (j === i ? e.target.value : s)))}
            />
          </label>
        ))}
        <div className="flex justify-end gap-2">
          <button className="mac-btn px-3" onClick={onClose}>
            Cancel
          </button>
          <button
            className="mac-btn px-3"
            onClick={() => {
              updateLayout({
                ...layout,
                viewports: layout.viewports.map((vp, i) => ({ ...vp, scale: Math.max(1e-3, Number(scales[i]) || vp.scale) })),
              });
              onClose();
            }}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
