// Arrange ▸ Table. Rows and columns of text; long text wraps by itself on the drawing.
// Nothing changes there until OK, which is one undo step.
import { useMemo, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { TABLE_LINES, layoutTable, readTable } from "../kernel/table";
import type { TableSpec } from "../kernel/types";
import { postNotice } from "../state/notices";
import { addPatch } from "../state/ops";
import { canEditLayer } from "../state/selection";
import { type FoundTable, redrawTable, tableShapes } from "../state/tables";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { useEscape } from "./useEscape";

const LINES: Record<TableSpec["lines"], string> = { none: "No lines (spec block)", rows: "A line under each row", grid: "All lines (table)" };
const STARTERS: [string, Omit<TableSpec, "height">][] = [
  ["Spec block", { lines: "none", widths: [30, 80], rows: [["PANEL TYPE:", ""], ["THICKNESS:", ""], ["SYSTEM:", ""], ["FINISH:", ""], ["COLOR:", ""], ["SUBSTRATE:", ""], ["LOCATION:", ""]] }],
  ["Numbered notes", { lines: "none", widths: [8, 100], rows: [["1.", ""], ["2.", ""], ["3.", ""]] }],
  ["Sheet index", { lines: "grid", header: true, title: "SHEET INDEX", widths: [20, 80], rows: [["SHEET", "TITLE"], ["A-1", ""], ["A-2", ""]] }],
];
const WIDE = 460;

export function TableDialog({ table, onClose }: { table: FoundTable | null; onClose(): void }) {
  useEscape(onClose);
  const [spec, setSpec] = useState<TableSpec>(() => table?.spec ?? { ...STARTERS[0][1], height: useToolStore.getState().settings.textHeight });
  /** Bumped when all rows are replaced, so half-typed cells never land in others. */
  const [round, setRound] = useState(0);
  const read = useMemo(() => {
    try {
      return { spec: readTable(spec) };
    } catch (e) {
      return { problem: (e as Error).message };
    }
  }, [spec]);
  const pic = useMemo(() => (read.spec ? layoutTable(read.spec) : null), [read]);
  const columns = spec.rows[0].length;
  /** Letters that fit across a cell, about: long text gets a taller one. */
  const perLine = Math.max(4, Math.floor(80 / columns) - 4);
  const cell = (r: number, c: number, text: string) => setSpec((t) => ({ ...t, rows: t.rows.map((row, i) => (i === r ? row.map((x, j) => (j === c ? text : x)) : row)) }));
  const reshape = (f: (t: TableSpec) => TableSpec) => (setSpec(f), setRound((n) => n + 1));

  /** Cells copied from a spreadsheet fill the table from here on. */
  const paste = (e: React.ClipboardEvent, r: number, c: number) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\t")) return;
    e.preventDefault();
    const block = text.replace(/\r?\n$/, "").split(/\r?\n/).map((l) => l.split("\t"));
    reshape((t) => {
      const wide = Math.max(t.rows[0].length, c + Math.max(...block.map((b) => b.length)));
      const rows = Array.from({ length: Math.max(t.rows.length, r + block.length) }, (_, i) => Array.from({ length: wide }, (_, j) => block[i - r]?.[j - c] ?? t.rows[i]?.[j] ?? ""));
      return { ...t, rows };
    });
  };
  const ok = () => {
    if (!read.spec) return;
    const { doc, commit, setSelection } = useDocumentStore.getState();
    if (table) {
      const { patch, shapes } = redrawTable(doc, table, read.spec, newId);
      commit(patch);
      setSelection(shapes.map((e) => e.id));
      return onClose();
    }
    const layer = doc.layers.find((l) => l.id === doc.activeLayerId);
    if (!layer || !canEditLayer(doc, layer.id)) return postNotice("The active layer is locked or frozen.", "error");
    const k = layer.scale || 1;
    const cam = viewportRef.current?.currentView();
    const size = layoutTable(read.spec);
    const color = useToolStore.getState().settings.color;
    const shapes = tableShapes(read.spec, { x: (cam?.cx ?? 0) - (size.width * k) / 2, y: (cam?.cy ?? 0) + (size.height * k) / 2 }, { newId, layerId: layer.id, k, groups: [newId("g")], ...(color ? { color } : {}) });
    commit(addPatch(doc, "Table", shapes));
    setSelection(shapes.map((e) => e.id));
    onClose();
  };
  const number = (label: string, value: number | undefined, onChange: (v: number | undefined) => void, placeholder = "") => (
    <input
      className="mac-field w-[52px]"
      aria-label={label}
      placeholder={placeholder}
      defaultValue={value ? String(Math.round(value * 100) / 100) : ""}
      onBlur={(e) => {
        const v = parseFloat(e.target.value);
        onChange(v > 0 ? v : undefined);
      }}
    />
  );

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Table" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[640px] flex-col gap-2 p-4 text-[12px]">
          <div className="flex items-center justify-between">
            <b>{table ? "Change Table" : "New Table"}</b>
            {!table && (
              <select className="mac-field w-[150px]" aria-label="Start from" value="" onChange={(e) => { const s = STARTERS[+e.target.value]; if (e.target.value) reshape((t) => ({ ...s[1], height: t.height })); }}>
                <option value="">Start from…</option>
                {STARTERS.map(([name], i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <input className="mac-field" aria-label="Title" placeholder="Title (optional)" value={spec.title ?? ""} onChange={(e) => setSpec((t) => ({ ...t, title: e.target.value || undefined }))} />
          <div className="max-h-[300px] overflow-auto border border-black p-1">
            <table key={round} className="w-full">
              <thead>
                <tr>
                  {spec.rows[0].map((_, c) => (
                    <th key={c} className="px-[2px] text-left font-normal">
                      <span className="flex items-center gap-1">
                        {number(`Width of column ${c + 1}`, spec.widths?.[c], (w) => setSpec((t) => ({ ...t, widths: t.rows[0].map((_, i) => (i === c ? (w ?? 0) : (t.widths?.[i] ?? 0))) })), "auto")}
                        mm
                        {columns > 1 && (
                          <button className="mac-btn px-1" aria-label={`Remove column ${c + 1}`} onClick={() => reshape((t) => ({ ...t, rows: t.rows.map((r) => r.filter((_, i) => i !== c)), ...(t.widths ? { widths: t.widths.filter((_, i) => i !== c) } : {}), ...(t.align ? { align: t.align.filter((_, i) => i !== c) } : {}) }))}>
                            ×
                          </button>
                        )}
                      </span>
                    </th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {spec.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((text, c) => (
                      <td key={c} className="p-[1px] align-top">
                        <textarea className="mac-field w-full resize-none" rows={Math.min(4, text.split("\n").reduce((n, l) => n + Math.ceil(Math.max(1, l.length) / perLine), 0))} style={{ fontWeight: spec.header && r === 0 ? 700 : 400 }} aria-label={`Row ${r + 1}, column ${c + 1}`} value={text} onChange={(e) => cell(r, c, e.target.value)} onPaste={(e) => paste(e, r, c)} />
                      </td>
                    ))}
                    <td className="w-[52px] whitespace-nowrap align-top">
                      <button className="mac-btn px-1" aria-label={`Add a row under row ${r + 1}`} onClick={() => reshape((t) => ({ ...t, rows: [...t.rows.slice(0, r + 1), t.rows[r].map(() => ""), ...t.rows.slice(r + 1)] }))}>
                        +
                      </button>
                      {spec.rows.length > 1 && (
                        <button className="mac-btn px-1" aria-label={`Remove row ${r + 1}`} onClick={() => reshape((t) => ({ ...t, rows: t.rows.filter((_, i) => i !== r) }))}>
                          ×
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <button className="mac-btn" onClick={() => reshape((t) => ({ ...t, rows: t.rows.map((r) => [...r, ""]) }))}>
              Add Column
            </button>
            <label className="flex items-center gap-1">
              Lines
              <select className="mac-field w-[150px]" aria-label="Lines" value={spec.lines} onChange={(e) => setSpec((t) => ({ ...t, lines: e.target.value as TableSpec["lines"] }))}>
                {TABLE_LINES.map((l) => (
                  <option key={l} value={l}>
                    {LINES[l]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              <input type="checkbox" aria-label="First row is a heading" checked={!!spec.header} onChange={(e) => setSpec((t) => ({ ...t, header: e.target.checked || undefined }))} />
              First row is a heading
            </label>
            <span className="flex items-center gap-1">
              Text height {number("Text height", spec.height, (height) => height && setSpec((t) => ({ ...t, height })))} mm
            </span>
          </div>
          <div className="h-[150px] overflow-auto border border-black bg-white p-2" aria-label="Preview">
            {pic && (
              <svg width={WIDE} height={(pic.height / Math.max(pic.width, 60)) * WIDE + 4} viewBox={`-1 -1 ${Math.max(pic.width, 60) + 2} ${pic.height + 2}`}>
                {pic.lines.map(([a, b], i) => (
                  <line key={i} x1={a.x} y1={-a.y} x2={b.x} y2={-b.y} stroke="#000" strokeWidth={0.18} />
                ))}
                {pic.texts.map((t, i) => (
                  <text key={i} fontFamily="Helvetica, Arial, sans-serif" fontSize={t.height} fontWeight={t.bold ? 700 : 400} textAnchor={t.align === "left" ? "start" : t.align === "center" ? "middle" : "end"}>
                    {t.text.split("\n").map((l, j) => (
                      <tspan key={j} x={t.at.x} y={-t.at.y + j * 1.35 * t.height}>
                        {l}
                      </tspan>
                    ))}
                  </text>
                ))}
              </svg>
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            <p role="alert" className="flex-1 text-[#b00018]">
              {read.problem ? "Type some words first." : ""}
            </p>
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={!read.spec} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
