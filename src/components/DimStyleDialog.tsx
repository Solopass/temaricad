// Layout ▸ Dimension Settings. Each change applies at once and is one undo step.
import { useState } from "react";
import { useEscape } from "./useEscape";
import { DIM_SETTING_RULES, STANDARDS, dimStyleOf } from "../kernel/dimensions";
import type { ArrowKind, DimSettings } from "../kernel/types";
import { formatLength } from "../kernel/units";
import { importedLooks } from "../state/dimSettings";
import { applyToImported, setDimStyle } from "../state/dimSettingsCommands";
import { useDocumentStore } from "../state/useDocumentStore";

const ARROW_LABELS: Record<ArrowKind, string> = { filled: "Filled arrow", open: "Open arrow", tick: "Slash", dot: "Dot" };

/** A paper size in mm; blank means the standard's. Applies on Enter or when the field loses focus. */
function SizeField({ label, field, usual }: { label: string; field: "textHeight" | "arrowSize"; usual: number }) {
  const value = useDocumentStore((s) => s.doc.dimStyle?.[field]);
  const shown = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    const v = Number(text);
    if (!text) setDimStyle({ [field]: null });
    else if (DIM_SETTING_RULES[field].ok(v)) setDimStyle({ [field]: v });
    setDraft(null); // a size that isn't allowed goes back to the last good one
  };
  return (
    <label className="flex items-center justify-between gap-2">
      {label}
      <input
        className="mac-field w-[160px]"
        aria-label={label}
        value={draft ?? shown}
        placeholder={`${usual} (standard)`}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
        onBlur={commit}
      />
    </label>
  );
}

export function DimStyleDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  const d: DimSettings = doc.dimStyle ?? {};
  const std = STANDARDS[doc.standard] ?? STANDARDS.ANSI;
  const fractions = doc.units === "architectural";
  const imported = importedLooks(doc).length;
  const pick = (v: string) => (v === "" ? null : Number(v));

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Dimension Settings" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div key={loadSeq} className="flex w-[350px] flex-col gap-2 p-4 text-[12px]">
          <b>Dimension Settings</b>
          {fractions ? (
            <label className="flex items-center justify-between gap-2">
              Nearest fraction
              <select className="mac-field w-[160px]" aria-label="Nearest fraction" value={d.fraction ?? ""} onChange={(e) => setDimStyle({ fraction: pick(e.target.value) })}>
                <option value="">1/16&quot; (usual)</option>
                {[1, 2, 4, 8, 16, 32, 64].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? 'Whole inches' : `1/${n}"`}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <>
              <label className="flex items-center justify-between gap-2">
                Decimals
                <select className="mac-field w-[160px]" aria-label="Decimals" value={d.decimals ?? ""} onChange={(e) => setDimStyle({ decimals: pick(e.target.value) })}>
                  <option value="">Usual for the units</option>
                  {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center justify-between gap-2">
                Show the unit
                <input type="checkbox" aria-label="Show the unit" checked={d.unitLabel !== false} onChange={(e) => setDimStyle({ unitLabel: e.target.checked ? null : false })} />
              </label>
            </>
          )}
          <SizeField label="Text height, paper mm" field="textHeight" usual={std.textHeight} />
          <SizeField label="Arrow size, paper mm" field="arrowSize" usual={std.arrowSize} />
          <label className="flex items-center justify-between gap-2">
            Arrows
            <select className="mac-field w-[160px]" aria-label="Arrows" value={d.arrow ?? ""} onChange={(e) => setDimStyle({ arrow: (e.target.value || null) as ArrowKind | null })}>
              <option value="">{ARROW_LABELS[std.arrow]} (standard)</option>
              {(Object.keys(ARROW_LABELS) as ArrowKind[]).map((a) => (
                <option key={a} value={a}>
                  {ARROW_LABELS[a]}
                </option>
              ))}
            </select>
          </label>
          <p className="text-[11px] text-[#444]">Lengths will read like {formatLength(2438.4, doc.units, dimStyleOf(doc).format)}.</p>
          {imported > 0 && (
            <div className="flex items-center justify-between gap-2 text-[11px] text-[#444]">
              <span>
                {imported} imported dimension{imported === 1 ? " keeps its" : "s keep their"} original look.
              </span>
              <button className="mac-btn" onClick={applyToImported}>
                Use These Settings
              </button>
            </div>
          )}
          <div className="mt-2 flex justify-between">
            <button className="mac-btn" disabled={!doc.dimStyle} onClick={() => setDimStyle({ decimals: null, fraction: null, unitLabel: null, textHeight: null, arrowSize: null, arrow: null })}>
              Use Standard
            </button>
            <button className="mac-btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
