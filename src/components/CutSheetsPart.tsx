// The lower part of the CNC window: the same parts laid out on sheets of material, with a picture of every sheet.
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { CutCheck } from "../io/cutShapes";
import { MAX_PIECES, MAX_SHEET, cutSheets, sheetPath, usualGap, usualMargin, usualSheet } from "../io/cutSheets";
import type { TurnChoice } from "../kernel/nest";
import type { Id } from "../kernel/types";
import { exportCutSheets } from "../state/fileCommands";
import { LengthField } from "./LengthField";

interface Sheet {
  size?: [number, number];
  gap?: number;
  margin?: number;
  turn: TurnChoice;
}
/** What was set last, until the program is closed: a shop has the same sheets every time. */
let last: Sheet = { turn: "half" };

export function CutSheetsPart({ r, cutter, plainNames, show }: { r: CutCheck; cutter: number; plainNames: boolean; show(ids: Id[], at?: { x: number; y: number }): void }) {
  const [on, setOn] = useState(false);
  const [set, setSet] = useState(last);
  const [copies, setCopies] = useState(1);
  const [page, setPage] = useState(0);
  useEffect(() => void (last = set), [set]);
  const [width, height] = set.size ?? usualSheet(r.unit);
  const gap = Math.max(set.gap ?? usualGap(r.unit, cutter), cutter);
  const margin = set.margin ?? usualMargin(r.unit, cutter);
  const asked = useMemo(() => (on ? { r, o: { width, height, gap, margin, turn: set.turn, copies } } : null), [on, r, width, height, gap, margin, set.turn, copies]);
  // The picture may come a moment later than what is typed.
  const now = useDeferredValue(asked);
  const s = useMemo(() => now && cutSheets(now.r, now.o), [now]);
  const at = Math.min(page, Math.max(0, (s?.sheets.length ?? 0) - 1));
  const change = (c: Partial<Sheet>) => setSet((v) => ({ ...v, ...c }));
  return (
    <div className="flex flex-col gap-1 border-t border-black pt-2">
      <label className="flex items-center gap-1" title="For a shop that lays parts out itself, or wants one part per file, leave this off.">
        <input type="checkbox" checked={on} onChange={() => setOn(!on)} />
        Fit the parts onto sheets of material
      </label>
      {on && (
        <>
          <div className="flex items-center gap-1 whitespace-nowrap" title="Left to right, then bottom to top, as the sheet lies on the machine.">
            <LengthField label="Sheet" value={width} min={10} max={MAX_SHEET} width={76} onChange={(v) => change({ size: [v, height] })} />
            <LengthField label="x" value={height} min={10} max={MAX_SHEET} width={76} onChange={(v) => change({ size: [width, v] })} />
            <button className="mac-btn px-1" title="Lay the sheet the other way" onClick={() => change({ size: [height, width] })}>
              Swap
            </button>
          </div>
          <div className="flex items-center justify-between gap-1 whitespace-nowrap">
            <span title="Room between two parts, never less than the cutter.">
              <LengthField label="Between parts" value={gap} min={cutter} max={1000} width={60} onChange={(v) => change({ gap: v })} />
            </span>
            <span title="Room left free along the edge of the sheet. Leave more where clamps hold it.">
              <LengthField label="Free edge" value={margin} min={0} max={1000} width={60} onChange={(v) => change({ margin: v })} />
            </span>
          </div>
          <div className="flex items-center justify-between gap-1 whitespace-nowrap">
            <label className="flex items-center gap-1">
              Turn parts
              <select className="mac-field" value={set.turn} onChange={(e) => change({ turn: e.target.value as TurnChoice })}>
                <option value="half">end for end (keeps the grain)</option>
                <option value="any">any quarter turn</option>
                <option value="none">not at all</option>
              </select>
            </label>
            <LengthField label="Copies" kind="count" value={copies} min={1} max={MAX_PIECES} width={40} onChange={setCopies} />
          </div>
          {s && (
            <div className="border border-black p-2" role="status" aria-label="Sheets">
              {s.problems.map((p, i) => (
                <div key={i} className="flex items-start gap-1" style={{ color: "#d6001c" }}>
                  <span className="flex-1">{p.message}</span>
                  {p.ids.length > 0 && (
                    <button className="mac-btn px-1" onClick={() => show(p.ids, p.at)}>
                      Show
                    </button>
                  )}
                </div>
              ))}
              {s.sheets.length > 0 && (
                <>
                  <b>
                    {s.parts} {s.parts === 1 ? "part" : "parts"} on {s.sheets.length} {s.sheets.length === 1 ? "sheet" : "sheets"}
                  </b>
                  , {Math.round(s.used * 100)}% of the material used.
                  {s.stray.length > 0 && (
                    <div className="flex items-start gap-1" style={{ color: "#d6001c" }}>
                      <span className="flex-1">Shapes that lie on no part are left out.</span>
                      <button className="mac-btn px-1" onClick={() => show(s.stray)}>
                        Show
                      </button>
                    </div>
                  )}
                  <svg viewBox={`0 0 ${s.width} ${s.height}`} className="my-1 w-full" style={{ height: s.width > s.height ? 160 : 260 }} role="img" aria-label={`Sheet ${at + 1}`}>
                    <rect width={s.width} height={s.height} fill="#f4ead7" stroke="#000" vectorEffect="non-scaling-stroke" />
                    <path d={sheetPath(s, at, "parts")} fill="#fff" fillRule="evenodd" stroke="#000" vectorEffect="non-scaling-stroke" />
                    <path d={sheetPath(s, at, "lines")} fill="none" stroke="#06c" vectorEffect="non-scaling-stroke" />
                  </svg>
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <button className="mac-btn px-1" aria-label="Previous sheet" disabled={at === 0} onClick={() => setPage(at - 1)}>
                        ◀
                      </button>
                      Sheet {at + 1} of {s.sheets.length}
                      <button className="mac-btn px-1" aria-label="Next sheet" disabled={at + 1 >= s.sheets.length} onClick={() => setPage(at + 1)}>
                        ▶
                      </button>
                    </span>
                    <button className="mac-btn" disabled={now !== asked} onClick={() => void exportCutSheets(now!.r, s, plainNames)}>
                      Export Sheets
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
