// Arrange ▸ Outside Views. Draws the four sides of the building from the floor plan and the roof plan, or draws them again after a change.
import { useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import { patternById } from "../kernel/hatch";
import { isImperial, sizeText } from "../kernel/panels";
import { parseLength } from "../kernel/units";
import { COVERS, elevationsOf, usualLook } from "../state/elevations";
import { roofsOf } from "../state/roof";
import { openRoof } from "../state/roofCommands";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

const nameOf = (id: string) => (id === "none" ? "Nothing, plain white" : (patternById(id)?.label ?? id));

export function ElevationsDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const old = elevationsOf(doc)[0]?.recipe;
  const roofs = roofsOf(doc);
  const feet = isImperial(doc.units);
  const start = { ...usualLook(doc.units), ...old };
  const [siding, setSiding] = useState(old?.siding ?? "lap-siding");
  const [roofing, setRoofing] = useState(old?.roofing ?? "shingles");
  const [ground, setGround] = useState(feet ? sizeText(start.ground, doc.units) : String(+start.ground.toFixed(1)));
  const [fault, setFault] = useState("");
  const low = (() => {
    try {
      const mm = parseLength(ground, feet ? doc.units : "mm");
      return Number.isFinite(mm) && mm >= 0 ? mm : null;
    } catch {
      return null;
    }
  })();
  const ok = () => {
    if (!roofs.length) {
      onClose();
      return openRoof();
    }
    const several = roofs.length > 1 ? { roof: roofs[0].carrier.groups?.at(-1) ?? roofs[0].carrier.id } : {};
    const r = execute(storeSession, "draw.elevations", { siding, roofing, ground: low, ...several });
    if (!r.ok) return setFault(r.error.message);
    if (!old) host().emit("fit");
    onClose();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Outside Views" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[440px] flex-col gap-2 p-4 text-[12px]">
          <b>Outside Views</b>
          {roofs.length ? (
            <>
              <p>{old ? "Draws the outside views again with these settings and the building as it is now." : "Draws all four sides of the building at the right of the drawing, from the floor plan and the roof plan."} Doors and windows without a height get a usual one: set them in Door and Window Schedule.</p>
              {([["Walls", siding, setSiding], ["Roof", roofing, setRoofing]] as const).map(([name, value, set]) => (
                <label key={name} className="flex items-center gap-2">
                  <span className="w-[170px]">{name} covered with</span>
                  <select className="mac-field" aria-label={`${name} covered with`} value={value} onChange={(e) => set(e.target.value)}>
                    {COVERS.map((id) => (
                      <option key={id} value={id}>
                        {nameOf(id)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <label className="flex items-center gap-2" title="From the floor down to the ground outside.">
                <span className="w-[170px]">Ground below the floor</span>
                <input className="mac-field" style={{ width: 100, borderColor: low === null ? "#d6001c" : undefined }} aria-label="Ground below the floor" value={ground} onChange={(e) => setGround(e.target.value)} />
                {feet ? "" : "mm"}
              </label>
            </>
          ) : (
            <p>The outside views need a roof plan first. It holds the slope, the wall height and the porches.</p>
          )}
          {fault && <p role="alert" style={{ color: "#b00018" }}>{fault}</p>}
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={low === null} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              {roofs.length ? "OK" : "Roof Plan…"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
