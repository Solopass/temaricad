// Tabs along the bottom of the drawing: Model, then one tab per paper layout.
import { useEffect, useState } from "react";
import type { Id, Layout } from "../kernel/types";
import { useDocumentStore } from "../state/useDocumentStore";
import { addLayout, removeLayout, updateLayout, useLayoutStore } from "../state/layouts";
import { addViewport, deleteViewport } from "../state/viewportEdit";
import { layoutPaper } from "../state/sheetModel";
import { sheetNumber } from "../state/titleBlock";
import { askText } from "../state/dialogs";
import { postNotice } from "../state/notices";
import { useEscape } from "./useEscape";

/** A viewport scale must be a finite number above zero; anything else keeps the old value. */
export function parseViewportScale(text: string, fallback: number): number {
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function LayoutTabs() {
  const layouts = useDocumentStore((s) => s.doc.layouts);
  const doc = useDocumentStore((s) => s.doc);
  const activeId = useLayoutStore((s) => s.activeId);
  const selectedVpId = useLayoutStore((s) => s.selectedVpId);
  const setActive = useLayoutStore((s) => s.setActive);
  const setSelected = useLayoutStore((s) => s.setSelected);
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [scalesFor, setScalesFor] = useState<string | null>(null);
  useEffect(() => {
    if (activeId && !layouts?.some((l) => l.id === activeId)) setActive(null);
  }, [activeId, layouts, setActive]);
  const list = layouts ?? [];
  const active = list.find((l) => l.id === activeId) ?? null;
  const selectedVp = active?.viewports.find((v) => v.id === selectedVpId);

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
            const seq = useDocumentStore.getState().loadSeq;
            void askText("Layout name", l.name).then((raw) => {
              if (useDocumentStore.getState().loadSeq !== seq) return;
              const name = raw?.trim();
              const cur = useDocumentStore.getState().doc.layouts?.find((x) => x.id === l.id);
              if (!name || !cur || name === cur.name) return;
              if (useDocumentStore.getState().doc.layouts?.some((x) => x.id !== cur.id && x.name === name)) {
                postNotice(`A layout named "${name}" already exists.`);
                return;
              }
              updateLayout({ ...cur, name });
            });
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
          <button
            className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]"
            title="Add a viewport"
            onClick={() => {
              const next = addViewport(active, layoutPaper(doc, active));
              updateLayout(next);
              setSelected(next.viewports[next.viewports.length - 1].id);
            }}
          >
            Add view
          </button>
          <button
            className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]"
            title="Delete the selected viewport"
            disabled={!selectedVp || selectedVp.locked || active.viewports.length < 2}
            onClick={() => {
              if (!selectedVpId) return;
              const next = deleteViewport(active, selectedVpId);
              if (!next) return;
              updateLayout(next);
              setSelected(null);
            }}
          >
            Delete view
          </button>
          <button className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]" title="Title, number and place of this sheet" onClick={() => setSheetFor(active.id)}>
            Sheet
          </button>
          <button className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]" onClick={() => setScalesFor(active.id)}>
            Scales
          </button>
          <button className="mac-btn px-1.5 py-0 text-[11px] leading-[16px]" onClick={() => removeLayout(active.id)}>
            Delete layout
          </button>
        </>
      )}
      {sheetFor && active && active.id === sheetFor && <SheetWords layout={active} place={list.indexOf(active) + 1} count={list.length} counted={sheetNumber(doc, { ...active, number: undefined })} onClose={() => setSheetFor(null)} />}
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

/** What a sheet is called in its title block, and its place in the set. */
function SheetWords({ layout, place, count, counted, onClose }: { layout: Layout; place: number; count: number; counted: string; onClose(): void }) {
  useEscape(onClose);
  const [title, setTitle] = useState(layout.title ?? "");
  const [number, setNumber] = useState(layout.number ?? "");
  const [at, setAt] = useState(place);
  const ok = () => {
    const { title: _t, number: _n, ...rest } = layout;
    updateLayout({ ...rest, ...(title.trim() ? { title: title.trim() } : {}), ...(number.trim() ? { number: number.trim() } : {}) }, at);
    onClose();
  };
  const row = "flex items-center justify-between gap-2 text-[12px]";
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-24" onPointerDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Sheet" className="mac-frame flex w-[340px] flex-col gap-2 p-3" onPointerDown={(e) => e.stopPropagation()}>
        <b>Sheet</b>
        <label className={row}>
          Title
          <input className="mac-field w-[220px]" value={title} placeholder={layout.name} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className={row}>
          Number
          <input className="mac-field w-[220px]" value={number} placeholder={counted} onChange={(e) => setNumber(e.target.value)} />
        </label>
        <label className={row}>
          Place in the set
          <select className="mac-field w-[220px]" value={at} onChange={(e) => setAt(+e.target.value)}>
            {Array.from({ length: count }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1} of {count}
              </option>
            ))}
          </select>
        </label>
        <div className="flex justify-end gap-2">
          <button className="mac-btn px-3" onClick={onClose}>
            Cancel
          </button>
          <button className="mac-btn px-3" onClick={ok}>
            OK
          </button>
        </div>
      </div>
    </div>
  );
}

/** Each viewport's scale, as model millimetres per paper millimetre. */
function ViewportScales({ layout, onClose }: { layout: Layout; onClose(): void }) {
  useEscape(onClose);
  // Keyed by viewport id: a viewport added or deleted while this is open must not shift anyone else's edit.
  const [scales, setScales] = useState<Record<Id, string>>(() => Object.fromEntries(layout.viewports.map((v) => [v.id, String(v.scale)])));
  const [locks, setLocks] = useState<Record<Id, boolean>>(() => Object.fromEntries(layout.viewports.map((v) => [v.id, !!v.locked])));
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-24" onPointerDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Viewports" className="mac-frame flex w-[320px] flex-col gap-2 p-3" onPointerDown={(e) => e.stopPropagation()}>
        <b>Viewports</b>
        <p className="text-[11px]">Scale is model millimetres per paper millimetre. A locked viewport cannot be moved or resized. Drag a border to move it, or a corner to resize it.</p>
        {layout.viewports.map((vp, i) => (
          <div key={vp.id} className="flex items-center justify-between gap-2 text-[12px]">
            <span>Viewport {i + 1}</span>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={locks[vp.id] ?? !!vp.locked} onChange={(e) => setLocks({ ...locks, [vp.id]: e.target.checked })} />
              Lock
            </label>
            <input className="mac-field w-[72px]" value={scales[vp.id] ?? String(vp.scale)} onChange={(e) => setScales({ ...scales, [vp.id]: e.target.value })} />
          </div>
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
                viewports: layout.viewports.map((vp) => ({
                  ...vp,
                  scale: parseViewportScale(scales[vp.id] ?? String(vp.scale), vp.scale),
                  locked: (locks[vp.id] ?? !!vp.locked) || undefined,
                })),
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
