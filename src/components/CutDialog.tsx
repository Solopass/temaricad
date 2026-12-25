// File ▸ Export for CNC Cutting: what goes into the file, whether it is ready to cut, and saving it. It stands at the
// side and stays open while the drawing is put right; the list follows every change.
import { useMemo, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { checkCut } from "../io/cutShapes";
import { MAX_GAP, USUAL_CUTTER } from "../kernel/cutPaths";
import { isImperial } from "../kernel/panels";
import type { Id, LayerCut } from "../kernel/types";
import { openCorners } from "../state/cornerRelief";
import { exportCutShapes } from "../state/fileCommands";
import { updateLayer } from "../state/layers";
import { useDocumentStore } from "../state/useDocumentStore";
import { CutSheetsPart } from "./CutSheetsPart";
import { LengthField } from "./LengthField";
import { useEscape } from "./useEscape";

export function CutDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const selection = useDocumentStore((s) => s.selection);
  // The shapes that were selected when the window opened: showing a fault selects others.
  const [picked, setPicked] = useState<ReadonlySet<Id>>(() => new Set(selection));
  const [only, setOnly] = useState(picked.size > 0);
  /** Layers the person ticked or unticked; the others are in when they show and plot. */
  const [set, setSet] = useState<Record<Id, boolean>>({});
  const [unit, setUnit] = useState<"in" | "mm">(() => (isImperial(doc.units) ? "in" : "mm"));
  const [gap, setGap] = useState(0);
  const [plainNames, setPlainNames] = useState(false);
  const [cutter, setCutter] = useState(() => (isImperial(doc.units) ? 6.35 : USUAL_CUTTER));
  const layers = useMemo(() => {
    const used = new Set(doc.entities.filter((e) => !e.bufferOf && e.kind !== "text" && e.kind !== "dimension" && e.kind !== "guide").map((e) => e.layerId));
    return doc.layers.filter((l) => used.has(l.id)).map((l) => ({ id: l.id, name: l.name, cut: l.cut, on: set[l.id] ?? (l.visible && !l.frozen && l.plot !== false) }));
  }, [doc, set]);
  const r = useMemo(() => {
    const choice = only ? { ids: picked } : { layers: new Set(layers.filter((l) => l.on).map((l) => l.id)) };
    return checkCut(doc, useDocumentStore.getState().index.ctx, { ...choice, unit, gap, cutter });
  }, [doc, only, picked, layers, unit, gap, cutter]);
  const setWork = (id: Id, kind: LayerCut["kind"] | "", depth?: number) => updateLayer(id, { cut: kind ? { kind, ...(depth && kind !== "through" ? { depth } : {}) } : undefined }, "Change Layer Work");
  const todo = r.problems.filter((p) => !p.fixed);
  const shallow = r.paths.filter((p) => p.shallow).length;
  const done = r.problems.filter((p) => p.fixed);
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  const show = (ids: Id[], at?: { x: number; y: number }) => viewportRef.current?.showPlace(ids, at);
  return (
    <div className="fixed right-4 top-16 z-[60]">
      <div className="mac-frame p-[3px]" role="dialog" aria-label="Export for CNC Cutting" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex max-h-[calc(100vh-96px)] w-[380px] flex-col gap-2 overflow-auto p-4 text-[12px]">
          <b>Export for CNC Cutting</b>
          <p>A DXF with only the shapes to cut, at full size. Texts and dimensions stay out.</p>
          <label className="flex items-center gap-1">
            <input type="radio" name="cut-what" checked={!only} onChange={() => setOnly(false)} />
            Everything on these layers:
          </label>
          <div className={`shrink-0 ml-5 max-h-[110px] overflow-auto border border-black p-1 `}>
            {!layers.length && "There are no shapes in this drawing."}
            {layers.map((l) => (
              <div key={l.id} className="flex items-center gap-1">
                <label className="flex min-w-0 flex-1 items-center gap-1">
                  <input type="checkbox" checked={l.on} disabled={only} onChange={() => setSet((s) => ({ ...s, [l.id]: !l.on }))} />
                  <span className="truncate" title={l.name}>
                    {l.name}
                  </span>
                </label>
                <select className="mac-field" aria-label={`Work on ${l.name}`} title="What the machine does with this layer. Not set counts as cut through." value={l.cut?.kind ?? ""} onChange={(e) => setWork(l.id, e.target.value as LayerCut["kind"] | "", l.cut?.depth)}>
                  <option value="">not set</option>
                  <option value="through">cut through</option>
                  <option value="pocket">pocket</option>
                  <option value="engrave">engrave</option>
                  <option value="drill">drill</option>
                </select>
                {l.cut && l.cut.kind !== "through" && (
                  <span title={`How deep, from the top of the material.${l.cut.kind === "drill" ? " 0: all the way through." : ""}`}>
                    <LengthField label="Depth" value={l.cut.depth ?? 0} min={0} max={1000} width={56} onChange={(v) => setWork(l.id, l.cut!.kind, v)} />
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <label className="flex flex-1 items-center gap-1">
              <input type="radio" name="cut-what" checked={only} disabled={!picked.size && !selection.size} onChange={() => { if (!picked.size) setPicked(new Set(selection)); setOnly(true); }} />
              Only the {picked.size ? n(picked.size, "selected shape") : "selected shapes"}
            </label>
            <button className="mac-btn px-1" disabled={!selection.size} title="Take what is selected in the drawing now" onClick={() => { setPicked(new Set(selection)); setOnly(true); }}>
              Use Selection
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 whitespace-nowrap">
            <label className="flex items-center gap-1">
              Units
              <select className="mac-field" value={unit} onChange={(e) => setUnit(e.target.value as "in" | "mm")}>
                <option value="in">inches</option>
                <option value="mm">mm</option>
              </select>
            </label>
            <span className="flex items-center gap-1" title={`Line ends this near to each other are joined. At most ${MAX_GAP} mm.`}>
              <LengthField label="Close gaps up to" value={gap} min={0} max={MAX_GAP} width={64} onChange={setGap} />
            </span>
          </div>
          <div className="whitespace-nowrap" title="Slots, corners and the room between parts are checked for a cutter this wide. 0 for a laser or another beam.">
            <LengthField label="Cutter width" value={cutter} min={0} max={100} width={64} onChange={setCutter} />
          </div>
          {r.works.some((w) => w.kind !== "through") && (
            <label className="flex items-center gap-1" title="Many shops and CNC programs read the depth from the layer name, such as Shelf_pocket_0.375in. Untick it to keep your own names.">
              <input type="checkbox" checked={!plainNames} onChange={(e) => setPlainNames(!e.target.checked)} />
              Put work and depth in the layer names
            </label>
          )}
          <div className="border border-black p-2" role="status">
            <b style={{ color: r.ready ? "#00642d" : "#d6001c" }}>{r.ready ? "Ready to cut" : r.paths.length ? `Not ready yet: ${n(todo.length, "thing")} to look at` : "Nothing to cut"}</b>
            {r.paths.length > 0 && (
              <div>
                {n(r.parts, "part")}, {n(r.holes, "hole")}
                {shallow > 0 && `, ${n(shallow, "shape")} not cut through`}
                {r.open > 0 && `, ${n(r.open, "open line")}`}. Overall {r.width} x {r.height} {r.unit}{r.area > 0 && `, area ${r.size2} ${r.unit === "in" ? "sq in" : "mm²"}`}.
              </div>
            )}
          </div>
          {todo.length > 0 && (
            <ul className="shrink-0 flex max-h-[200px] flex-col gap-1 overflow-auto">
              {todo.slice(0, 50).map((p, i) => (
                <li key={i} className="flex items-start gap-1">
                  <span className="flex-1">{p.message}</span>
                  {p.ids.length > 0 && (
                    <button className="mac-btn px-1" onClick={() => show(p.ids, p.at)}>
                      Show
                    </button>
                  )}
                </li>
              ))}
              {todo.length > 50 && <li>And {todo.length - 50} more.</li>}
            </ul>
          )}
          {r.notes.length > 0 && (
            <div>
              <b>Is this meant?</b>
              <ul className="shrink-0 flex max-h-[180px] flex-col gap-1 overflow-auto">
                {r.notes.slice(0, 50).map((p, i) => (
                  <li key={i} className="flex items-start gap-1">
                    <span className="flex-1">{p.message}</span>
                    {p.type === "corner" && (
                      <button className="mac-btn px-1" title="Cuts the corners out a little further, where another part has to fit in" onClick={() => openCorners(cutter)}>
                        Make Room…
                      </button>
                    )}
                    <button className="mac-btn px-1" onClick={() => show(p.ids, p.at)}>
                      Show
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {done.length > 0 && (
            <div className="text-[11px] text-[#444]">
              <b>Done for you in the file</b>
              {done.map((p, i) => (
                <div key={i}>{p.message}</div>
              ))}
            </div>
          )}
          <CutSheetsPart r={r} cutter={cutter} plainNames={plainNames} show={show} />
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Close
            </button>
            <button className="mac-btn" disabled={!r.paths.length} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={() => void exportCutShapes(r, plainNames)}>
              {r.ready || !r.paths.length ? "Export DXF" : "Export Anyway"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
