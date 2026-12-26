// Arrange ▸ Wall Section. Cuts one outside wall of the house from the footing to the roof, with details, or draws the ones that are there again.
import { useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import { isImperial, sizeText } from "../kernel/panels";
import { ROOF_SIDES, type RoofSide } from "../kernel/roof";
import { parseLength } from "../kernel/units";
import { usualWallCut, wallCutSet, wallCutsOf } from "../state/framedWalls";
import { roofsOf } from "../state/roof";
import { openRoof } from "../state/roofCommands";
import { sectionsOf } from "../state/sections";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

const NAMES: Record<RoofSide, string> = { bottom: "at the foot of the page", right: "at the right", top: "at the top of the page", left: "at the left" };

export function WallSectionDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const [old] = useState(() => wallCutsOf(doc));
  const [roof] = useState(() => roofsOf(doc)[0]);
  const [set] = useState(() => (roof ? wallCutSet(doc, roof) : null));
  // Only walls that carry the roof can be cut this way.
  const [sides] = useState(() => ROOF_SIDES.filter((s) => set && typeof set.best(s) !== "string"));
  const [first] = useState(() => set?.best());
  const feet = isImperial(doc.units);
  const start = { ...usualWallCut(doc.units), ...sectionsOf(doc)[0]?.recipe, ...old[0]?.recipe };
  const show = (mm: number) => (feet ? sizeText(mm, doc.units) : String(+mm.toFixed(1)));
  const [again, setAgain] = useState(old.length > 0);
  const [side, setSide] = useState<RoofSide>(first && typeof first !== "string" ? first.side : "bottom");
  const [place, setPlace] = useState("");
  const [footing, setFooting] = useState(show(start.footing || usualWallCut(doc.units).footing));
  const [details, setDetails] = useState(true);
  const [fault, setFault] = useState("");
  const length = (text: string) => {
    try {
      const mm = parseLength(text, feet ? doc.units : "mm");
      return Number.isFinite(mm) && mm >= 0 ? mm : null;
    } catch {
      return null;
    }
  };
  const level = side === "bottom" || side === "top";
  const wrong = !!roof && (length(footing) === null || (!again && !!place.trim() && length(place) === null));
  const ok = () => {
    if (!roof) {
      onClose();
      return openRoof();
    }
    const edge = Math.min(...roof.spec.rings.flat().map((p) => (level ? p.x : p.y)));
    const several = roofsOf(doc).length > 1 ? { roof: roof.carrier.groups?.at(-1) ?? roof.carrier.id } : {};
    const r = execute(storeSession, "draw.wallSection", { ...(again ? {} : { side, details, ...(place.trim() ? { cut: edge + length(place)! } : {}) }), footing: length(footing), ...several });
    if (!r.ok) return setFault(r.error.message);
    if (!again) host().emit("fit");
    onClose();
  };
  const bad = (text: string) => ({ borderColor: text.trim() && length(text) === null ? "#d6001c" : undefined });
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Wall Section" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[460px] flex-col gap-2 p-4 text-[12px]">
          <b>Wall Section</b>
          {roof ? (
            <>
              <p>Cuts one outside wall of a wood-framed house from the footing to the roof, at a large scale and with every layer named. Sizes that aren't on the plans are usual ones: an engineer or the building department has to confirm them.</p>
              {old.length > 0 && (
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-1">
                    <input type="radio" name="wall-again" checked={again} onChange={() => setAgain(true)} />
                    Draw what is there again
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="radio" name="wall-again" checked={!again} onChange={() => setAgain(false)} />
                    Cut another wall
                  </label>
                </div>
              )}
              {!again && (
                <>
                  <label className="flex items-center gap-2" title="Only walls that carry the roof are listed, not the ones under a gable.">
                    <span className="w-[190px]">Wall</span>
                    <select className="mac-field" aria-label="Wall" value={side} onChange={(e) => setSide(e.target.value as RoofSide)}>
                      {sides.map((s) => (
                        <option key={s} value={s}>
                          {NAMES[s]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-2" title="Leave it empty to cut through a window near the middle.">
                    <span className="w-[190px]">{level ? "Cut from the left end of the house" : "Cut above the foot of the house"}</span>
                    <input className="mac-field" style={{ width: 100, ...bad(place) }} aria-label="Place of the cut" placeholder="automatic" value={place} onChange={(e) => setPlace(e.target.value)} />
                    {feet ? "" : "mm"}
                  </label>
                  <label className="flex items-center gap-1" title="Slab edge and eave, and the sill and head of the window where the cut goes through one.">
                    <input type="checkbox" checked={details} onChange={(e) => setDetails(e.target.checked)} />
                    Draw the details too, twice as large
                  </label>
                </>
              )}
              <label className="flex items-center gap-2" title="From the ground outside down to the underside of the footing. What is right depends on the frost where the house stands.">
                <span className="w-[190px]">Footing below the ground</span>
                <input className="mac-field" style={{ width: 100, ...bad(footing) }} aria-label="Footing below the ground" value={footing} onChange={(e) => setFooting(e.target.value)} />
                {feet ? "" : "mm"}
              </label>
            </>
          ) : (
            <p>A wall section needs a roof plan first. It holds the slope and the wall height.</p>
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
