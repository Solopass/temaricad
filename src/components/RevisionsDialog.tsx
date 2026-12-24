// Layout ▸ Revisions: the list in the title block, what shows of each one's marks, and starting the next one.
import { useState } from "react";
import type { RevisionShow } from "../state/revisionMarks";
import { revisionShow } from "../state/revisionMarks";
import { tryPatch } from "../state/revisionCommands";
import { type RevisionChange, changeRevision, nextRevision, removeRevision, revisionPlaces, revisionRows, startRevision, today } from "../state/revisions";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { useEscape } from "./useEscape";

const SHOWS: [RevisionShow, string][] = [
  ["cloud", "Clouds and triangles"],
  ["triangle", "Triangles only"],
  ["none", "Nothing"],
];

/** A field that changes the drawing once it is left. */
function Field({ label, value, width, onChange }: { label: string; value: string; width: string; onChange(v: string): boolean }) {
  return (
    <input
      key={value}
      className={`mac-field ${width}`}
      aria-label={label}
      defaultValue={value}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={(e) => {
        const v = e.currentTarget.value.trim();
        if (v !== value && !onChange(v)) e.currentTarget.value = value;
      }}
    />
  );
}

export function RevisionsDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const rows = revisionRows(doc);
  const next = nextRevision(doc);
  const [draft, setDraft] = useState<{ no?: string; date: string; text: string }>({ date: today(), text: "" });
  const change = (no: string, c: RevisionChange) => tryPatch(() => changeRevision(useDocumentStore.getState().doc, no, c, newId));
  const sheets = (no: string) => {
    const { marks, sheets: on } = revisionPlaces(doc, no);
    return !marks ? "No marks" : `${marks} on ${doc.layouts?.length && on.length ? on.join(", ") : "the drawing"}`;
  };
  const start = () => {
    const row = { no: (draft.no ?? next).trim(), date: draft.date.trim(), text: draft.text.trim() };
    if (!tryPatch(() => startRevision(useDocumentStore.getState().doc, row, newId))) return;
    // What comes next is drawing the clouds, by two corners as the window says.
    useToolStore.getState().setMethod("revision", "box");
    onClose();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-16" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Revisions" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[680px] flex-col gap-2 p-4 text-[12px]">
          <b>Revisions</b>
          {rows.length > 0 && (
            <div className="max-h-[260px] overflow-auto border border-black p-1">
              <table className="w-full">
                <thead>
                  <tr className="text-left">
                    {["No.", "Date", "What changed", "Marks", "Show", ""].map((h) => (
                      <th key={h} className="px-[2px] font-normal">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...rows].reverse().map((r, i) => (
                    <tr key={`${rows.length - i} ${r.no}`}>
                      <td><Field label={`Number of revision ${r.no}`} width="w-[36px]" value={r.no} onChange={(to) => change(r.no, { to })} /></td>
                      <td><Field label={`Date of revision ${r.no}`} width="w-[80px]" value={r.date} onChange={(date) => change(r.no, { date })} /></td>
                      <td><Field label={`Words of revision ${r.no}`} width="w-[210px]" value={r.text} onChange={(text) => change(r.no, { text })} /></td>
                      <td className="max-w-[110px] truncate px-1" title={sheets(r.no)}>{sheets(r.no)}</td>
                      <td>
                        <select className="mac-field w-[140px]" aria-label={`Show of revision ${r.no}`} disabled={!revisionShow(doc, r.no)} value={revisionShow(doc, r.no) ?? "cloud"} onChange={(e) => change(r.no, { show: e.target.value as RevisionShow })}>
                          {SHOWS.map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <button className="mac-btn px-1" aria-label={`Remove revision ${r.no}`} title="Remove it from the list, with its marks" onClick={() => tryPatch(() => removeRevision(useDocumentStore.getState().doc, r.no))}>
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex items-center gap-1">
            New:
            <input className="mac-field w-[36px]" aria-label="Number" value={draft.no ?? next} onChange={(e) => setDraft((d) => ({ ...d, no: e.target.value }))} />
            <input className="mac-field w-[80px]" aria-label="Date" value={draft.date} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} />
            <input className="mac-field flex-1" aria-label="What changed" placeholder="What changed, in a few words" autoFocus value={draft.text} onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))} onKeyDown={(e) => e.key === "Enter" && draft.text.trim() && start()} />
            <button className="mac-btn" disabled={!draft.text.trim()} onClick={start}>
              Start Revision
            </button>
          </div>
          <p>Starting a revision puts the clouds of the earlier ones away; their triangles stay. The Revision Cloud tool is then ready: click two corners around each change.</p>
          <div className="flex justify-end">
            <button className="mac-btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
