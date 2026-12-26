// Arrange ▸ Building Section. Cuts the house through and draws what the cut shows, or draws the sections that are there again.
import { useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import { isImperial, sizeText } from "../kernel/panels";
import { parseLength } from "../kernel/units";
import type { Look } from "../kernel/section";
import { roofsOf } from "../state/roof";
import { openRoof } from "../state/roofCommands";
import { sectionSet, sectionsOf, usualSection } from "../state/sections";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

const WAYS: [Look, string][] = [
  ["right", "to the right"],
  ["left", "to the left"],
  ["up", "up the page"],
  ["down", "down the page"],
];

export function SectionDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const [old] = useState(() => sectionsOf(doc));
  const [roof] = useState(() => roofsOf(doc)[0]);
  const [set] = useState(() => (roof ? sectionSet(doc, roof) : null));
  const feet = isImperial(doc.units);
  const start = { ...usualSection(doc.units), ...old[0]?.recipe };
  const show = (mm: number) => (feet ? sizeText(mm, doc.units) : String(+mm.toFixed(1)));
  const [again, setAgain] = useState(old.length > 0);
  const [look, setLook] = useState<Look>(set?.way ?? "right");
  const [place, setPlace] = useState("");
  const [open, setOpen] = useState(start.ceiling === "open");
  const [footing, setFooting] = useState(show(start.footing));
  const [fault, setFault] = useState("");
  const length = (text: string) => {
    try {
      const mm = parseLength(text, feet ? doc.units : "mm");
      return Number.isFinite(mm) && mm >= 0 ? mm : null;
    } catch {
      return null;
    }
  };
  const flat = look === "up" || look === "down";
  const wrong = !!roof && (length(footing) === null || (!again && !!place.trim() && length(place) === null));
  const ok = () => {
    if (!roof) {
      onClose();
      return openRoof();
    }
    // The place is measured from the edge of the house, which is easier to read off than coordinates.
    const edge = Math.min(...roof.spec.rings.flat().map((p) => (flat ? p.y : p.x)));
    const several = roofsOf(doc).length > 1 ? { roof: roof.carrier.groups?.at(-1) ?? roof.carrier.id } : {};
    const r = execute(storeSession, "draw.section", { ...(again ? {} : { look, ...(place.trim() ? { cut: edge + length(place)! } : {}) }), ceiling: open ? "open" : "flat", footing: length(footing), ...several });
    if (!r.ok) return setFault(r.error.message);
    if (!again) host().emit("fit");
    onClose();
  };
  const bad = (text: string) => ({ borderColor: text.trim() && length(text) === null ? "#d6001c" : undefined });
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Building Section" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[440px] flex-col gap-2 p-4 text-[12px]">
          <b>Building Section</b>
          {roof ? (
            <>
              <p>Cuts the house through from the footings to the roof and draws it at the right of the drawing, with its mark on the floor plan. The depth of the footings is a guess: what is right depends on the frost where the house stands.</p>
              {old.length > 0 && (
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-1">
                    <input type="radio" name="section-again" checked={again} onChange={() => setAgain(true)} />
                    {old.length === 1 ? "Draw the section that is there again" : `Draw the ${old.length} sections that are there again`}
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="radio" name="section-again" checked={!again} onChange={() => setAgain(false)} />
                    Add another section
                  </label>
                </div>
              )}
              {!again && (
                <>
                  <label className="flex items-center gap-2" title="Which way you look on the floor plan when you stand at the cut.">
                    <span className="w-[170px]">Look</span>
                    <select className="mac-field" aria-label="Look" value={look} onChange={(e) => setLook(e.target.value as Look)}>
                      {WAYS.map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-2" title="Leave it empty for a good place: through windows, near the middle, and not along a wall.">
                    <span className="w-[170px]">{flat ? "Cut above the foot of the house" : "Cut from its left side"}</span>
                    <input className="mac-field" style={{ width: 100, ...bad(place) }} aria-label="Place of the cut" placeholder="automatic" value={place} onChange={(e) => setPlace(e.target.value)} />
                    {feet ? "" : "mm"}
                  </label>
                </>
              )}
              <label className="flex items-center gap-2" title="From the ground outside down to the underside of the footings. 0 leaves the foundation out.">
                <span className="w-[170px]">Footings below the ground</span>
                <input className="mac-field" style={{ width: 100, ...bad(footing) }} aria-label="Footings below the ground" value={footing} onChange={(e) => setFooting(e.target.value)} />
                {feet ? "" : "mm"}
              </label>
              <label className="flex items-center gap-1" title="No level ceiling and no attic.">
                <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
                Rooms are open up to the roof
              </label>
            </>
          ) : (
            <p>A building section needs a roof plan first. It holds the slope, the wall height and the porches.</p>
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
