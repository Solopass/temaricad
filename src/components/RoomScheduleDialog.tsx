// Arrange ▸ Room Finish Schedule. Lists the named rooms with places for what a floor plan doesn't show. Nothing changes
// in the drawing until OK, which is one undo step.
import { useMemo, useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import { WORDS_LENGTH } from "../kernel/openingTags";
import { ROOM_NUMBER_LENGTH, usualFinish } from "../kernel/roomFinish";
import { parseLength } from "../kernel/units";
import { openingSize } from "../state/openingSchedule";
import { postNotice } from "../state/notices";
import { type RoomRow, planRooms, roomSchedulesOf } from "../state/roomSchedule";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

type Field = "number" | "floor" | "base" | "walls" | "ceiling" | "height" | "remarks";
const FIELDS: [Field, string, number][] = [
  ["number", "Number", 48],
  ["floor", "Floor", 90],
  ["base", "Base", 115],
  ["walls", "Walls", 172],
  ["ceiling", "Ceiling", 172],
  ["height", "Ceiling height", 64],
  ["remarks", "Remarks", 150],
];

export function RoomScheduleDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  // The drawing as it was when this opened: the window lies over it, so it can't change by hand meanwhile.
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const [numbers, setNumbers] = useState<boolean | undefined>();
  const [edits, setEdits] = useState<Record<string, Partial<Record<Field, string>>>>({});
  const plan = useMemo(() => planRooms(doc, useDocumentStore.getState().index.ctx, { numbers }), [doc, numbers]);
  const was = (r: RoomRow, f: Field) => (f === "height" ? openingSize(r.height, doc.units) : r[f]);
  const value = (r: RoomRow, f: Field) => edits[r.tag.id]?.[f] ?? was(r, f);
  const put = (r: RoomRow, f: Field, text: string) => setEdits((e) => ({ ...e, [r.tag.id]: { ...e[r.tag.id], [f]: text } }));
  const bad = (f: Field, text: string) => {
    if (f === "number") return !text.trim();
    if (f !== "height" || !text.trim()) return false;
    try {
      return !(parseLength(text, doc.units) > 0);
    } catch {
      return true;
    }
  };
  const fields = FIELDS.filter(([f]) => f !== "number" || plan.numbered);
  const wrong = plan.rows.some((r) => fields.some(([f]) => bad(f, value(r, f))));
  const FILLED = ["floor", "base", "walls", "ceiling"] as const;
  const empty = plan.rows.some((r) => FILLED.some((f) => !value(r, f).trim()));
  const fill = () =>
    setEdits((e) => {
      const next = { ...e };
      for (const r of plan.rows) {
        const usual = usualFinish(r.name);
        const more = Object.fromEntries([...FILLED, "remarks" as const].filter((f) => !value(r, f).trim() && usual[f] && (f !== "remarks" || FILLED.some((x) => !value(r, x).trim()))).map((f) => [f, usual[f]!]));
        next[r.tag.id] = { ...next[r.tag.id], ...more };
      }
      return next;
    });
  const ok = () => {
    const set = plan.rows.flatMap((r) => {
      const e = edits[r.tag.id] ?? {};
      const changed = fields.map(([f]) => f).filter((f) => e[f] !== undefined && e[f]!.trim() !== was(r, f));
      if (!changed.length) return [];
      return [{ room: r.tag.id, ...Object.fromEntries(changed.map((f) => [f, f === "number" ? e[f]!.trim() : !e[f]!.trim() ? null : f === "height" ? parseLength(e[f]!, doc.units) : e[f]!.trim()])) }];
    });
    const r = execute(storeSession, "draw.roomSchedule", { ...(numbers === undefined ? {} : { numbers }), ...(set.length ? { set } : {}) });
    if (!r.ok) return postNotice(r.error.message, "error");
    const { notes } = r.data as { notes?: string[] };
    if (notes?.length) postNotice(notes.join(" "));
    // The table is new and may stand out of sight.
    if (!roomSchedulesOf(doc).length) host().emit("fit");
    onClose();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Room Finish Schedule" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[1010px] max-w-[calc(100vw-24px)] flex-col gap-2 p-4 text-[12px]">
          <b>Room Finish Schedule</b>
          {plan.rows.length ? (
            <>
              <p>Draws a table of the rooms with what covers their floors, walls and ceilings. A floor plan doesn't show that, so type it here. Changing the plan later? Open this again and press OK.</p>
              <div className="max-h-[calc(100vh-240px)] overflow-auto border border-black p-2">
                <table className="w-full">
                  <thead>
                    <tr className="text-left">
                      <th className="px-[2px]">Room</th>
                      {fields.map(([f, name]) => (
                        <th key={f} className="px-[2px]">
                          {name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {plan.rows.map((r) => (
                      <tr key={r.tag.id}>
                        <td className="px-[2px]">{r.name}</td>
                        {fields.map(([f, name, width]) => (
                          <td key={f} className="p-[1px]">
                            <input
                              className="mac-field"
                              style={{ width, borderColor: bad(f, value(r, f)) ? "#d6001c" : undefined }}
                              maxLength={f === "number" ? ROOM_NUMBER_LENGTH : WORDS_LENGTH}
                              aria-label={`${name} of ${r.name}`}
                              value={value(r, f)}
                              onChange={(e) => put(r, f, e.target.value)}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <button className="mac-btn" disabled={!empty} title="By the name of the room: tile in bathrooms, carpet in bedrooms. A proposal to change as you like." onClick={fill}>
                  Fill Empty Places with Usual Finishes
                </button>
                <label className="flex items-center gap-1" title="101, 102 and on, under the names on the plan and in the table.">
                  <input type="checkbox" checked={plan.numbered} onChange={(e) => setNumbers(e.target.checked)} />
                  Number the rooms
                </label>
              </div>
            </>
          ) : (
            <p>No room between walls has a name yet. Name the rooms first, with the Room Tag tool.</p>
          )}
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={!plan.rows.length || wrong} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
