// Asked when a DXF doesn't say what its units are: pick them, and the drawing scale, before it loads.
import { useState } from "react";
import { settle, type DialogRequest, type DxfUnitChoice } from "../state/dialogs";
import { useEscape } from "./useEscape";

const UNITS: { id: DxfUnitChoice["units"]; label: string }[] = [
  { id: "mm", label: "Millimetres" },
  { id: "cm", label: "Centimetres" },
  { id: "m", label: "Metres" },
  { id: "inches", label: "Inches" },
  { id: "feet", label: "Feet" },
  { id: "architectural", label: "Architectural (inches)" },
  { id: "engineering", label: "Engineering (feet)" },
];

export function DxfImportDialog({ req }: { req: Extract<DialogRequest, { kind: "dxfUnits" }> }) {
  const [units, setUnits] = useState<DxfUnitChoice["units"]>(req.initial);
  const [scale, setScale] = useState("1");
  const [error, setError] = useState("");
  const cancel = () => settle(req.id, null);
  useEscape(cancel, true, req.id);

  const ok = () => {
    const k = Number(scale.trim().replace(/^1\s*:\s*/, ""));
    if (!Number.isFinite(k) || k <= 0) {
      setError("The scale must be a number above zero, like 1 or 50 (for 1:50).");
      return;
    }
    settle(req.id, { units, scale: k });
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/10 pt-24" onPointerDown={cancel}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="DXF units" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="min-w-[300px] max-w-[420px] p-4">
          <b className="mb-2 block">What units is “{req.fileName}” drawn in?</b>
          <p className="mb-3 text-[11px] text-[#444]">The file doesn't say. Pick the units its numbers mean; the drawing scale sizes text and dimensions.</p>
          <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
            <label htmlFor="dxf-units" className="text-right">
              Units
            </label>
            <select id="dxf-units" autoFocus className="mac-field" value={units} onChange={(e) => setUnits(e.target.value as DxfUnitChoice["units"])}>
              {UNITS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}
                </option>
              ))}
            </select>
            <label htmlFor="dxf-scale" className="text-right">
              Scale 1 :
            </label>
            <input
              id="dxf-scale"
              className="mac-field"
              value={scale}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setScale(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") ok();
              }}
            />
          </div>
          {error && <p className="mt-2 text-[#d6001c]">{error}</p>}
          <div className="mt-4 flex justify-end gap-3">
            <button className="mac-btn" onClick={cancel}>
              Cancel
            </button>
            <button className="mac-btn" style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              Import
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
