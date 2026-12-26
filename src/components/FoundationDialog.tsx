// Arrange ▸ Foundation Plan. Draws the foundation below the house, or the plan that is there again.
import { useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import { isImperial, sizeText } from "../kernel/panels";
import { parseLength } from "../kernel/units";
import { foundationsOf, usualFoundation } from "../state/foundations";
import { wallCutsOf } from "../state/framedWalls";
import { roofsOf } from "../state/roof";
import { sectionsOf } from "../state/sections";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

export function FoundationDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const [old] = useState(() => foundationsOf(doc)[0]);
  const [roofs] = useState(() => roofsOf(doc));
  const feet = isImperial(doc.units);
  const show = (mm: number) => (feet ? sizeText(mm, doc.units) : String(+mm.toFixed(1)));
  // As deep as in the sections of this house.
  const [start] = useState(() => old?.recipe ?? [...wallCutsOf(doc), ...sectionsOf(doc)].map((x) => x.recipe).find((r) => r.footing > 0) ?? usualFoundation(doc.units));
  const [footing, setFooting] = useState(show(start.footing));
  const [notes, setNotes] = useState(old?.recipe.notes ?? true);
  const [fault, setFault] = useState("");
  const length = (text: string) => {
    try {
      const mm = parseLength(text, feet ? doc.units : "mm");
      return Number.isFinite(mm) && mm > 0 ? mm : null;
    } catch {
      return null;
    }
  };
  const ok = () => {
    const several = roofs.length > 1 ? { roof: roofs[0].carrier.groups?.at(-1) ?? roofs[0].carrier.id } : {};
    const r = execute(storeSession, "draw.foundation", { footing: length(footing), notes, ...several });
    if (!r.ok) return setFault(r.error.message);
    if (!old) host().emit("fit");
    onClose();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Foundation Plan" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[440px] flex-col gap-2 p-4 text-[12px]">
          <b>Foundation Plan</b>
          <p>
            {old
              ? "Draws the foundation plan that is there again, from the walls and porches as they are now."
              : "Draws the foundation of the house at the right of the drawing: footings, concrete walls, the slab with its joints, porches with their piers, sizes and notes. It is for a wood-framed house on a concrete slab, with usual sizes that an engineer or the building department has to confirm."}
          </p>
          {!roofs.length && <p>There is no roof plan yet. Porches come from it, so draw the roof first if the house has a porch.</p>}
          <label className="flex items-center gap-2" title="From the ground outside down to the underside of the footings. What is right depends on the frost where the house stands.">
            <span className="w-[170px]">Footings below the ground</span>
            <input className="mac-field" style={{ width: 100, borderColor: length(footing) === null ? "#d6001c" : undefined }} aria-label="Footings below the ground" value={footing} onChange={(e) => setFooting(e.target.value)} />
            {feet ? "" : "mm"}
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
            Notes about bolts, insulation, joints and soil
          </label>
          {fault && <p role="alert" style={{ color: "#b00018" }}>{fault}</p>}
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={length(footing) === null} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
