// Arrange ▸ Roof Plan. Asks for what a floor plan doesn't show and draws the roof over the walls, or changes the one that is there.
import { useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import type { RoofForm, RoofSide } from "../kernel/roof";
import { isImperial, sizeText } from "../kernel/panels";
import { parseLength } from "../kernel/units";
import { roofsOf, usualRoof } from "../state/roof";
import { selectedRects } from "../state/roofCommands";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

const FORMS: { id: RoofForm; name: string; tip: string }[] = [
  { id: "gable", name: "Gable", tip: "Two slopes with a ridge along the house. Wings run into it." },
  { id: "hip", name: "Hip", tip: "Slopes down to every side." },
  { id: "shed", name: "Shed", tip: "One single slope across the building." },
  { id: "flat", name: "Flat", tip: "No slope. Water still needs a way off, which the plan has to show." },
];
const SIZES = [
  ["plate", "Wall height", "From the floor to the top of the walls."],
  ["heel", "Roof above the wall", "From the top of the wall straight up to the top of the roof, at the outside of the wall."],
  ["eave", "Overhang at the low edges", "How far the roof goes past the wall where the water runs off."],
  ["rake", "Overhang at the gables", "How far it goes past the walls at the other ends."],
] as const;
type Size = (typeof SIZES)[number][0];

export function RoofDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const [porches] = useState(() => selectedRects(doc, useDocumentStore.getState().selection));
  const old = roofsOf(doc)[0]?.spec;
  const feet = isImperial(doc.units);
  const start = { ...usualRoof(doc.units), ...old };
  const show = (mm: number) => (feet ? sizeText(mm, doc.units) : String(+mm.toFixed(1)));
  const [form, setForm] = useState<RoofForm>(old?.form ?? "gable");
  const [slope, setSlope] = useState(String(+(feet ? start.slope * 12 : (Math.atan(start.slope) * 180) / Math.PI).toFixed(2)));
  const [ridge, setRidge] = useState<string>(old?.ridge ?? "");
  const [high, setHigh] = useState<RoofSide>(old?.high ?? "top");
  const [sizes, setSizes] = useState<Record<Size, string>>({ plate: show(start.plate), heel: show(start.heel), eave: show(start.eave), rake: show(start.rake) });
  const [fault, setFault] = useState("");
  const [shed, setShed] = useState(false);
  const length = (text: string) => {
    try {
      const mm = parseLength(text, feet ? doc.units : "mm");
      return Number.isFinite(mm) && mm >= 0 ? mm : null;
    } catch {
      return null;
    }
  };
  const steep = Number(slope);
  const badSlope = form !== "flat" && !(slope.trim() && steep > 0 && steep <= (feet ? 48 : 75));
  const wrong = badSlope || SIZES.some(([k]) => length(sizes[k]) === null);
  const ok = () => {
    const r = execute(storeSession, "draw.roof", {
      form,
      ...(form === "flat" ? {} : feet ? { rise: steep } : { degrees: steep }),
      ...(ridge && form === "gable" ? { ridge } : {}),
      ...(form === "shed" ? { high } : {}),
      ...Object.fromEntries(SIZES.map(([k]) => [k, length(sizes[k])])),
      ...(porches.length ? { extras: porches.map((b) => ({ from: [b.minX, b.minY], to: [b.maxX, b.maxY], form: shed ? "shed" : "gable" })) } : {}),
    });
    if (!r.ok) return setFault(r.error.message);
    if (!old) host().emit("fit");
    onClose();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Roof Plan" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[440px] flex-col gap-2 p-4 text-[12px]">
          <b>Roof Plan</b>
          <p>{old ? "Draws the roof plan again with these settings and the walls as they are now." : "Draws the roof over the walls of the floor plan, seen from above, at the right of the drawing."} Usual sizes are filled in: check them against what is to be built.</p>
          <div className="flex gap-4">
            {FORMS.map((f) => (
              <label key={f.id} className="flex items-center gap-1" title={f.tip}>
                <input type="radio" name="roof-form" checked={form === f.id} onChange={() => setForm(f.id)} />
                {f.name}
              </label>
            ))}
          </div>
          {form !== "flat" && (
            <label className="flex items-center gap-2" title={feet ? "How far the roof rises over 12 of the same measure." : "The angle of the roof."}>
              <span className="w-[170px]">Slope</span>
              <input className="mac-field" style={{ width: 60, borderColor: badSlope ? "#d6001c" : undefined }} aria-label="Slope" value={slope} onChange={(e) => setSlope(e.target.value)} />
              {feet ? "in 12" : "degrees"}
            </label>
          )}
          {form === "gable" && (
            <label className="flex items-center gap-2">
              <span className="w-[170px]">Ridge runs</span>
              <select className="mac-field" aria-label="Ridge runs" value={ridge} onChange={(e) => setRidge(e.target.value)}>
                {!old?.ridge && <option value="">along the longer side</option>}
                <option value="x">left to right</option>
                <option value="y">up and down the page</option>
              </select>
            </label>
          )}
          {form === "shed" && (
            <label className="flex items-center gap-2">
              <span className="w-[170px]">High side</span>
              <select className="mac-field" aria-label="High side" value={high} onChange={(e) => setHigh(e.target.value as RoofSide)}>
                <option value="top">Top (back)</option>
                <option value="bottom">Bottom (front)</option>
                <option value="left">Left</option>
                <option value="right">Right</option>
              </select>
            </label>
          )}
          {SIZES.map(([k, name, tip]) => (
            <label key={k} className="flex items-center gap-2" title={tip}>
              <span className="w-[170px]">{name}</span>
              <input className="mac-field" style={{ width: 100, borderColor: length(sizes[k]) === null ? "#d6001c" : undefined }} aria-label={name} value={sizes[k]} onChange={(e) => setSizes((s) => ({ ...s, [k]: e.target.value }))} />
              {feet ? "" : "mm"}
            </label>
          ))}
          {porches.length ? (
            <label className="flex items-center gap-2">
              <span className="w-[170px]">{porches.length === 1 ? "Over the selected rectangle" : `Over the ${porches.length} selected rectangles`}</span>
              <select className="mac-field" aria-label="Roof over the selected rectangles" value={shed ? "shed" : "gable"} onChange={(e) => setShed(e.target.value === "shed")}>
                <option value="gable">a small gable roof</option>
                <option value="shed">one slope away from the house</option>
              </select>
            </label>
          ) : (
            <p>{old?.extras?.length ? "The porch roof stays as it is." : "For a porch: draw a rectangle around its posts, touching the house, and select it before you open this window."}</p>
          )}
          {fault && <p role="alert" style={{ color: "#b00018" }}>{fault}</p>}
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={wrong} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
