// Arrange ▸ Roof Framing Plan. Draws the framing of the roof, or the plan that is there again.
import { useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import { isImperial, sizeText } from "../kernel/panels";
import type { Frame } from "../kernel/framing";
import { parseLength } from "../kernel/units";
import { wallCutsOf } from "../state/framedWalls";
import { framingsOf, usualSpacing } from "../state/framings";
import { roofsOf } from "../state/roof";
import { openRoof } from "../state/roofCommands";
import { sectionsOf } from "../state/sections";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

const FRAMES: [Frame, string][] = [
  ["trusses", "Trusses, made in a shop"],
  ["rafters", "Rafters, cut on site"],
];

export function FramingDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const [old] = useState(() => framingsOf(doc)[0]);
  const [roofs] = useState(() => roofsOf(doc));
  const roof = roofs[0];
  const gable = roof?.spec.form === "gable";
  const feet = isImperial(doc.units);
  // Rooms open to the roof have no trusses across them.
  const [frame, setFrame] = useState<Frame>(() => old?.recipe.frame ?? ([...wallCutsOf(doc), ...sectionsOf(doc)].some((x) => x.recipe.ceiling === "open") ? "rafters" : "trusses"));
  const [spacing, setSpacing] = useState(() => {
    const mm = old?.recipe.spacing ?? usualSpacing(doc.units);
    return feet ? sizeText(mm, doc.units) : String(+mm.toFixed(1));
  });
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
  const wrong = !!roof && length(spacing) === null;
  const ok = () => {
    if (!roof) {
      onClose();
      return openRoof();
    }
    const several = roofs.length > 1 ? { roof: roof.carrier.groups?.at(-1) ?? roof.carrier.id } : {};
    const r = execute(storeSession, "draw.framing", { ...(gable ? { frame } : {}), spacing: length(spacing), notes, ...several });
    if (!r.ok) return setFault(r.error.message);
    if (!old) host().emit("fit");
    onClose();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Roof Framing Plan" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[440px] flex-col gap-2 p-4 text-[12px]">
          <b>Roof Framing Plan</b>
          {roof ? (
            <>
              <p>
                {old
                  ? "Draws the roof framing plan that is there again, from the walls, openings and roof as they are now."
                  : "Draws how the roof is built at the right of the drawing: the framing over the walls, porch beams, and a header over every door and window, with a table of their sizes. The sizes are usual ones for a small wood-framed house. An engineer or the building department has to confirm them."}
              </p>
              {gable ? (
                <div className="flex flex-col gap-1">
                  {FRAMES.map(([id, name]) => (
                    <label key={id} className="flex items-center gap-1">
                      <input type="radio" name="framing-frame" checked={frame === id} onChange={() => setFrame(id)} />
                      {name}
                    </label>
                  ))}
                </div>
              ) : (
                <p>{roof.spec.form === "flat" ? "A flat roof gets joists." : roof.spec.form === "shed" ? "A shed roof is shown with rafters." : "A hip roof is shown with rafters."}</p>
              )}
              <label className="flex items-center gap-2" title="From the middle of one to the middle of the next.">
                <span className="w-[170px]">Distance between them</span>
                <input className="mac-field" style={{ width: 100, borderColor: wrong ? "#d6001c" : undefined }} aria-label="Distance between them" value={spacing} onChange={(e) => setSpacing(e.target.value)} />
                {feet ? "" : "mm"}
              </label>
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
                Notes about ties, sheathing and headers
              </label>
            </>
          ) : (
            <p>A roof framing plan needs a roof plan first. It holds the shape, the slope and the porches.</p>
          )}
          {fault && <p role="alert" style={{ color: "#b00018" }}>{fault}</p>}
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={wrong} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              {roof ? "OK" : "Roof Plan…"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
