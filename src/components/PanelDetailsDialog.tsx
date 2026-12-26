// Arrange ▸ Panel Details. Close-up sections of how the panels attach, for the selected layout or by themselves.
// Nothing changes on the drawing until OK, which is one undo step.
import { useMemo, useState } from "react";
import { host } from "../api/host";
import { DETAIL_KINDS, DETAIL_TITLES, type DetailKind, type PanelDetails, detailDefaults, detailLetter, drawDetail, readDetails } from "../kernel/panelDetails";
import { postNotice } from "../state/notices";
import { LOOKS } from "../state/looks";
import { type FoundDetails, detailScale, detailsOfLayout, placeDetails, redrawDetails } from "../state/panelDetails";
import { type FoundPanels, redrawPanels } from "../state/panels";
import { canEditLayer } from "../state/selection";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { LengthField } from "./LengthField";
import { useEscape } from "./useEscape";

const WIDE = 330;
const TALL = 330;

function Preview({ p, kind }: { p: PanelDetails; kind: DetailKind }) {
  const units = useDocumentStore((s) => s.doc.units);
  const { box, pieces } = drawDetail(p, kind, units);
  const s = Math.min((WIDE - 16) / (box.x1 - box.x0), (TALL - 16) / (box.y1 - box.y0));
  const x = (v: number) => WIDE / 2 + (v - (box.x0 + box.x1) / 2) * s;
  const y = (v: number) => TALL / 2 - (v - (box.y0 + box.y1) / 2) * s;
  return (
    <svg width={WIDE} height={TALL} className="border border-black bg-white" aria-label="Preview">
      {pieces.map((q, i) => {
        const look = LOOKS[q.look];
        const fill = !q.closed || !look.fill ? "none" : q.look === "panel" && p.color ? p.color : (look.fillColor ?? "#d8d8d8");
        const line = { fill, stroke: look.color ?? "#000", strokeWidth: (look.penWeight ?? 0.25) * 3, ...(look.dash ? { strokeDasharray: look.dash === "dotted" ? "2 3" : "5 3" } : {}) };
        if (q.r) return <circle key={i} cx={x(q.pts[0].x)} cy={y(q.pts[0].y)} r={q.r * s} {...line} />;
        return <path key={i} d={`M${q.pts.map((v) => `${x(v.x).toFixed(2)} ${y(v.y).toFixed(2)}`).join("L")}${q.closed ? "Z" : ""}`} {...line} />;
      })}
    </svg>
  );
}

export function PanelDetailsDialog({ found, layout, onClose }: { found: FoundDetails | null; layout: FoundPanels | null; onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const of = layout?.carrier.groups!.at(-1);
  const [spec, setSpec] = useState<PanelDetails>(() => found?.spec ?? (layout && detailsOfLayout(layout.layout, of!, doc.units)) ?? detailDefaults("composite", doc.units));
  const [columns, setColumns] = useState(false);
  const [marks, setMarks] = useState(true);
  const [shown, setShown] = useState<DetailKind>(() => spec.details[0]);
  // A set that belongs to a layout takes these from it.
  const follows = !!layout || !!(found?.spec.layout && doc.entities.some((e) => e.groups?.includes(found.spec.layout!)));
  const read = useMemo(() => {
    try {
      return { p: readDetails(spec, detailDefaults(spec.system, doc.units)) };
    } catch (e) {
      return { problem: (e as Error).message };
    }
  }, [spec, doc.units]);
  const set = (fields: Partial<PanelDetails>) => setSpec((s) => ({ ...s, ...fields }));

  const ok = () => {
    if (!read.p || !spec.details.length) return;
    const { doc, index, commit, setSelection } = useDocumentStore.getState();
    try {
      if (found) {
        commit(redrawDetails(doc, found, read.p, newId).patch);
        // The handles of so many small parts would hide the picture.
        setSelection([]);
        return onClose();
      }
      const layer = doc.layers.find((l) => l.id === doc.activeLayerId);
      if (!layer || !canEditLayer(doc, layer.id)) return postNotice("The active layer is locked or frozen.", "error");
      const before = layout && marks ? redrawPanels(doc, layout, { ...layout.layout, marks: read.p.details.map(detailLetter).join("") }, newId).patch.ops : [];
      const made = placeDetails(doc, index.ctx, read.p, null, { newId, layerId: layer.id, k: layer.scale || 1, groups: [newId("g")] }, columns, before);
      commit(made.patch);
      setSelection([]);
      if (made.sheet) postNotice(made.sheet);
      host().emit("fit");
      onClose();
    } catch (e) {
      postNotice((e as Error).message, "error");
    }
  };

  const length = (label: string, value: number, onChange: (v: number) => void, off = false) => (
    <span className="flex items-center justify-between gap-1" style={off ? { opacity: 0.5, pointerEvents: "none" } : undefined}>
      {label}
      <span aria-label={label}>
        <LengthField width={84} value={value} onChange={onChange} />
      </span>
    </span>
  );
  const choice = <T extends string>(label: string, value: T, from: [T, string][], onChange: (v: T) => void, off = false) => (
    <label className="flex items-center justify-between gap-1">
      {label}
      <select className="mac-field w-[190px]" aria-label={label} value={value} disabled={off} onChange={(e) => onChange(e.target.value as T)}>
        {from.map(([k, name]) => (
          <option key={k} value={k}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const composite = spec.system === "composite";
  const problem = spec.details.length ? read.problem : "Choose at least one detail.";

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-10" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Panel Details" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex gap-4 p-4 text-[12px]">
          <div className="flex flex-col gap-2" style={{ width: WIDE }}>
            <b>{found ? "Change Panel Details" : "New Panel Details"}</b>
            {read.p && <Preview p={read.p} kind={shown} />}
            <p className="text-[11px] text-[#444]">
              These show the general arrangement. The panel maker’s own parts replace the ones drawn, and the project engineer decides everything marked with a star.
            </p>
          </div>
          <div className="flex w-[320px] flex-col gap-2">
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              {DETAIL_KINDS.map((k) => (
                <label key={k} className="flex items-center gap-1 whitespace-nowrap">
                  <input
                    type="checkbox"
                    aria-label={DETAIL_TITLES[k]}
                    checked={spec.details.includes(k)}
                    onChange={(e) => {
                      setShown(k);
                      set({ details: DETAIL_KINDS.filter((x) => (x === k ? e.target.checked : spec.details.includes(x))) });
                    }}
                  />
                  {`${detailLetter(k)}  ${DETAIL_TITLES[k][0]}${DETAIL_TITLES[k].slice(1).toLowerCase()}`}
                </label>
              ))}
            </div>
            {choice("Show here", shown, DETAIL_KINDS.map((k) => [k, `${detailLetter(k)}  ${DETAIL_TITLES[k][0]}${DETAIL_TITLES[k].slice(1).toLowerCase()}`]), setShown)}
            <input className="mac-field" aria-label="Name of the wall" placeholder="Name of the wall, e.g. North elevation" value={spec.name ?? ""} onChange={(e) => set({ name: e.target.value || undefined })} />
            {follows && <p className="text-[11px] text-[#444]">The kind of panel, the joint and the folds follow the panel layout.</p>}
            {choice("Kind of panel", spec.system, [["composite", "Aluminum composite"], ["phenolic", "Phenolic boards"]], (system) => {
              const { joint, returns, panel } = detailDefaults(system, doc.units);
              set({ system, joint, returns, panel });
            }, follows)}
            {composite && choice("Joints", spec.fill, [["strip", "Filler strip, drained"], ["sealant", "Sealed"]], (fill) => set({ fill }))}
            {choice("Framing", spec.framing, [["steel", "Steel studs"], ["wood", "Wood"]], (framing) => set({ framing }))}
            {choice("Scale", String(spec.scale), [...new Set([1, 2, 4, 8, spec.scale])].sort((a, b) => a - b).map((v) => [String(v), detailScale(v, doc)]), (v) => set({ scale: Number(v) }))}
            <div key={spec.system} className="grid grid-cols-2 gap-x-3 gap-y-1">
              {length("Joint", spec.joint, (joint) => set({ joint }), follows)}
              {length("Panel", spec.panel, (panel) => set({ panel }))}
              {composite && length("Folded edge", spec.returns[0] ?? 0, (v) => set({ returns: [v, ...spec.returns.slice(1)] }), follows)}
              {composite && length("Second fold", spec.returns[1] ?? 0, (v) => set({ returns: [spec.returns[0], ...(v > 0 ? [v] : [])] }), follows)}
              {!composite && length("Air space", spec.cavity, (cavity) => set({ cavity }))}
              {length("Insulation", spec.insulation, (insulation) => set({ insulation }))}
              {length("Sheathing", spec.sheathing, (sheathing) => set({ sheathing }))}
              <LengthField kind="count" label="Side by side" width={84} min={1} max={8} value={spec.columns} onChange={(n) => {
                setColumns(true);
                set({ columns: n });
              }} />
            </div>
            {layout && (
              <label className="flex items-center gap-1">
                <input type="checkbox" aria-label="Letters on the layout" checked={marks} onChange={(e) => setMarks(e.target.checked)} />
                Letters on the layout show where each detail is
              </label>
            )}
            <p role="alert" className="min-h-[16px] text-[#b00018]">
              {problem}
            </p>
            <div className="mt-auto flex justify-end gap-2">
              <button className="mac-btn" onClick={onClose}>
                Cancel
              </button>
              <button className="mac-btn" disabled={!!problem} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
                OK
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
