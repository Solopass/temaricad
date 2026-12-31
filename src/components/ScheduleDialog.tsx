// Arrange ▸ Door and Window Schedule. Lists the doors and windows as they will be numbered, with places for what a floor
// plan doesn't show. Nothing changes in the drawing until OK, which is one undo step.
import { useMemo, useState } from "react";
import { host } from "../api/host";
import { execute } from "../api/registry";
import { MARK_LENGTH, WORDS_LENGTH } from "../kernel/openingTags";
import { parseLength } from "../kernel/units";
import { type DoorNumbers, type OpeningKind, type ScheduleRow, openingSize, planOpenings, schedulesOf, usualHeights } from "../state/openingSchedule";
import { postNotice } from "../state/notices";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

type Field = "newMark" | "height" | "sill" | "type" | "roughOpening" | "hardware" | "remarks";
type Edits = Record<string, Partial<Record<Field, string>>>;
const NAMES: Record<Field, string> = { newMark: "Number", height: "Height", sill: "Sill height", type: "Type", roughOpening: "Rough opening", hardware: "Hardware", remarks: "Remarks" };

export function ScheduleDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  // The drawing as it was when this opened: the window lies over it, so it can't change by hand meanwhile.
  const [doc] = useState(() => useDocumentStore.getState().doc);
  const [doors, setDoors] = useState<DoorNumbers | undefined>();
  const [renumber, setRenumber] = useState(false);
  const [edits, setEdits] = useState<Edits>({});
  const plan = useMemo(() => planOpenings(doc, useDocumentStore.getState().index.ctx, { doors, renumber }), [doc, doors, renumber]);
  const usual = usualHeights(doc.units);
  const size = (mm: number | undefined) => openingSize(mm, doc.units);
  const key = (kind: OpeningKind, mark: string) => `${kind} ${mark}`;
  const was = (r: ScheduleRow, f: Field) => (f === "newMark" ? r.mark : f === "height" || f === "sill" ? size(r[f]) : r[f]);
  const value = (kind: OpeningKind, r: ScheduleRow, f: Field) => edits[key(kind, r.mark)]?.[f] ?? was(r, f);
  const put = (kind: OpeningKind, mark: string, f: Field, text: string) => setEdits((e) => ({ ...e, [key(kind, mark)]: { ...e[key(kind, mark)], [f]: text } }));
  const length = (text: string) => {
    const mm = parseLength(text, doc.units);
    if (!Number.isFinite(mm) || mm < 0) throw new Error("Not a size");
    return mm;
  };
  const bad = (f: Field, text: string) => {
    if (f === "newMark") return !text.trim();
    if ((f !== "height" && f !== "sill") || !text.trim()) return false;
    try {
      return length(text) === 0 && f === "height";
    } catch {
      return true;
    }
  };
  const all = [...plan.doors.map((r) => ({ kind: "door" as const, r })), ...plan.windows.map((r) => ({ kind: "window" as const, r }))];
  const wrong = all.some(({ kind, r }) => (Object.keys(NAMES) as Field[]).some((f) => bad(f, value(kind, r, f))));
  const empty = all.some(({ kind, r }) => !value(kind, r, "height").trim());
  const start = (f: () => void) => (setEdits({}), f());

  const fill = () =>
    setEdits((e) => {
      const next = { ...e };
      for (const { kind, r } of all) {
        if (value(kind, r, "height").trim()) continue;
        next[key(kind, r.mark)] = { ...next[key(kind, r.mark)], height: size(usual[kind]), ...(kind === "window" && !value(kind, r, "sill").trim() ? { sill: size(usual.sill) } : {}) };
      }
      return next;
    });
  const ok = () => {
    const set = all.flatMap(({ kind, r }) => {
      const e = edits[key(kind, r.mark)] ?? {};
      const changed = (Object.keys(e) as Field[]).filter((f) => e[f]!.trim() !== was(r, f));
      if (!changed.length) return [];
      return [{ mark: r.mark, ...Object.fromEntries(changed.map((f) => [f, f === "newMark" ? e[f]!.trim() : !e[f]!.trim() ? null : f === "height" || f === "sill" ? length(e[f]!) : e[f]!.trim()])) }];
    });
    const r = execute(storeSession, "draw.schedule", { ...(doors ? { doors } : {}), ...(renumber ? { renumber } : {}), ...(set.length ? { set } : {}) });
    if (!r.ok) return postNotice(r.error.message, "error");
    const { notes } = r.data as { notes?: string[] };
    if (notes?.length) postNotice(notes.join(" "));
    // The tables are new and may stand out of sight.
    if (!schedulesOf(doc).length) host().emit("fit");
    onClose();
  };
  const field = (kind: OpeningKind, r: ScheduleRow, f: Field, width: number) => (
    <td className="p-[1px]">
      <input
        className="mac-field"
        style={{ width, borderColor: bad(f, value(kind, r, f)) ? "#d6001c" : undefined }}
        maxLength={f === "newMark" ? MARK_LENGTH : WORDS_LENGTH}
        aria-label={`${NAMES[f]} of ${kind} ${r.mark}`}
        value={value(kind, r, f)}
        onChange={(e) => put(kind, r.mark, f, e.target.value)}
      />
    </td>
  );
  const list = (kind: OpeningKind, rows: ScheduleRow[]) => {
    const each = kind === "door" && plan.doorNumbers !== "type";
    return (
      <table className="w-full">
        <thead>
          <tr className="text-left">
            {["Number", each ? "Location" : "Quantity", "Width", "Height", ...(kind === "window" ? ["Sill height"] : ["Hand"]), "Type", "Rough opening", "Hardware", "Remarks"].map((h) => (
              <th key={h} className="px-[2px]">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.mark}>
              {field(kind, r, "newMark", 48)}
              <td className="px-[2px]">{each ? r.location : r.count}</td>
              <td className="whitespace-nowrap px-[2px]">{size(r.width)}</td>
              {field(kind, r, "height", 72)}
              {kind === "window" ? field(kind, r, "sill", 72) : <td className="px-[2px]">{r.hand}</td>}
              {field(kind, r, "type", 100)}
              {field(kind, r, "roughOpening", 90)}
              {field(kind, r, "hardware", 95)}
              {field(kind, r, "remarks", 130)}
            </tr>
          ))}
        </tbody>
      </table>
    );
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Door and Window Schedule" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[880px] max-w-[96vw] flex-col gap-2 p-4 text-[12px]">
          <b>Door and Window Schedule</b>
          {all.length ? (
            <>
              <p>Puts a number beside every door and window and draws the tables that list them. A floor plan doesn't show heights, so type them here. Changing the plan later? Open this again and press OK.</p>
              <div className="flex max-h-[calc(100vh-260px)] flex-col gap-3 overflow-auto border border-black p-2">
                {plan.doors.length > 0 && list("door", plan.doors)}
                {plan.windows.length > 0 && list("window", plan.windows)}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <button className="mac-btn" disabled={!empty} title={`Doors ${size(usual.door)} high. Windows ${size(usual.window)} high, starting ${size(usual.sill)} above the floor. Check them against what is really built or ordered.`} onClick={fill}>
                  Fill Empty Heights with Usual Ones
                </button>
                <label className="flex items-center gap-1" title="How doors are numbered on the plan and in the door schedule.">
                  Door numbers
                  <select className="mac-field" aria-label="Door numbers" value={plan.doorNumbers} onChange={(e) => start(() => setDoors(e.target.value as DoorNumbers))}>
                    <option value="each">Each door (1, 2, 3)</option>
                    <option value="type">Equal doors share a number</option>
                    <option value="room">By room (101A, 102A)</option>
                  </select>
                </label>
                <label className="flex items-center gap-1" title="Off: every door and window keeps the number it has. Start again only when nobody uses the numbers yet.">
                  <input type="checkbox" checked={renumber} onChange={(e) => start(() => setRenumber(e.target.checked))} />
                  Start the numbers again
                </label>
              </div>
            </>
          ) : (
            <p>There are no doors or windows in walls yet. Place them from the Symbols palette on a wall first.</p>
          )}
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={!all.length || wrong} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
