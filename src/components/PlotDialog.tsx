// Plot dialog: paper, orientation, scale, pen options → PDF or SVG.
import { useMemo, useRef, useState } from "react";
import { useEscape } from "./useEscape";
import { PAPER_SIZES } from "../io/plot";
import { SCALE_PRESETS, scaleLabel } from "../state/layers";
import { useDocumentStore } from "../state/useDocumentStore";
import { activeLayout } from "../state/layouts";
import { exportPdfFile, exportSvgFile, plotExtent, plotLayout } from "../state/fileCommands";
import { normalizeSheet, ownPage } from "../state/sheetModel";
import { plottedScale, sheetList } from "../state/titleBlock";
import { MAX_SHEETS } from "../io/pdfPlotter";
import { PagePreview } from "./PagePreview";
import { TitleFields } from "./TitleBlockDialog";
import { showMessage } from "../state/dialogs";

const KEY = "temaricad.plot.v1";

/** Only the known fields, each checked for type; anything else in storage is ignored. */
export function parseStoredPlot(raw: string | null): Partial<{ paper: string; landscape: boolean; fit: boolean; monochrome: boolean; penByColor: boolean }> {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "{}");
  } catch {
    return {};
  }
  if (!v || typeof v !== "object") return {};
  const r = v as Record<string, unknown>;
  const out: ReturnType<typeof parseStoredPlot> = {};
  if (typeof r.paper === "string" && PAPER_SIZES.some((p) => p.id === r.paper)) out.paper = r.paper;
  for (const k of ["landscape", "fit", "monochrome", "penByColor"] as const) if (typeof r[k] === "boolean") out[k] = r[k] as boolean;
  return out;
}

export function PlotDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const flushTitle = useRef<(() => void) | null>(null);
  const activeScale = useDocumentStore((s) => s.doc.layers.find((l) => l.id === s.doc.activeLayerId)?.scale ?? 1);
  const layoutName = useDocumentStore((s) => activeLayout(s.doc)?.name ?? "");
  // Sheet count depends on the drawing's extents, so recompute when it changes (tcad --live, autosave reload).
  const docVersion = useDocumentStore((s) => s.version);
  const [o, setO] = useState(() => {
    // The drawing's own page. Paper kept from another drawing would cut this one into tiles, and "fit" would take it off its scale.
    const { doc } = useDocumentStore.getState();
    const { paperId, landscape } = normalizeSheet(doc.sheet);
    const own = { paper: paperId, landscape };
    const onPage = !!ownPage(doc, plotExtent(), { paper: { id: paperId }, landscape, scale: activeScale });
    const def = { ...own, scale: activeScale, fit: false, monochrome: false, penByColor: false };
    try {
      const kept = parseStoredPlot(localStorage.getItem(KEY));
      return { ...def, ...kept, ...own, scale: activeScale, fit: !!kept.fit && !onPage };
    } catch {
      return def;
    }
  });
  const set = (p: Partial<typeof o>) => {
    const next = { ...o, ...p };
    setO(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  // A full title block chosen here may need larger paper: the plot goes along.
  const paperNow = useDocumentStore((s) => normalizeSheet(s.doc.sheet).paperId);
  const landscapeNow = useDocumentStore((s) => normalizeSheet(s.doc.sheet).landscape);
  const [seen, setSeen] = useState({ paperNow, landscapeNow });
  if (seen.paperNow !== paperNow || seen.landscapeNow !== landscapeNow) {
    setSeen({ paperNow, landscapeNow });
    setO({ ...o, paper: paperNow, landscape: landscapeNow });
  }
  const sheets = useDocumentStore((s) => (s.doc.layouts?.length ? sheetList(s.doc).length : 0));
  // From a layout the rest of its set usually goes along.
  const [all, setAll] = useState(!!layoutName && sheets > 1);
  const paper = PAPER_SIZES.find((p) => p.id === o.paper) ?? PAPER_SIZES[0];
  const opts = { ...o, paper };
  const info = useMemo(() => {
    // A layout plots as its own single sheet: the model-tiling layout is not used.
    if (layoutName) return { pages: 1, scale: o.scale, error: "" };
    try {
      const L = plotLayout(opts);
      const pages = L.cols * L.rows;
      return { pages, scale: L.scale, error: pages > MAX_SHEETS ? `This would need ${pages} sheets. Choose a smaller scale, a bigger sheet, or Fit to one sheet.` : "" };
    } catch (e) {
      return { pages: 0, scale: o.scale, error: (e as Error).message || "The plot layout could not be computed." };
    }
  }, [o.paper, o.landscape, o.scale, o.fit, layoutName, docVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const at = layoutName || info.error ? undefined : { scale: info.scale, fit: o.fit };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Plot" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[680px] gap-3 p-3">
          <div className="w-[320px] shrink-0">
            <PagePreview height={280} plotOnly at={at} />
          </div>
          <div className="flex w-[280px] shrink-0 flex-col gap-2">
          <b>Plot</b>
          {layoutName && <p className="text-[11px]">Plotting {layoutName} as one sheet. Each viewport keeps its own scale, and the title block is included. The picture on the left is the model sheet.</p>}
          <label className="flex items-center justify-between">
            Paper
            <select className="mac-field w-[200px]" disabled={!!layoutName} value={o.paper} onChange={(e) => set({ paper: e.target.value })}>
              {PAPER_SIZES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center justify-between">
            Orientation
            <select className="mac-field w-[200px]" disabled={!!layoutName} value={o.landscape ? "l" : "p"} onChange={(e) => set({ landscape: e.target.value === "l" })}>
              <option value="p">Portrait</option>
              <option value="l">Landscape</option>
            </select>
          </label>
          <label className="flex items-center justify-between">
            Scale
            <select
              className="mac-field w-[200px]"
              disabled={!!layoutName}
              value={o.fit ? "fit" : String(o.scale)}
              onChange={(e) => (e.target.value === "fit" ? set({ fit: true }) : set({ fit: false, scale: +e.target.value }))}
            >
              <option value="fit">Fit to one sheet</option>
              {!o.fit && !SCALE_PRESETS.some(([, v]) => v === o.scale) && <option value={String(o.scale)}>{scaleLabel(o.scale)}</option>}
              {SCALE_PRESETS.map(([label, v]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={o.monochrome} onChange={(e) => set({ monochrome: e.target.checked })} />
            Black and white
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={o.penByColor} onChange={(e) => set({ penByColor: e.target.checked })} />
            Pen widths by colour (black 0.35, blue 0.50, red 0.18 mm …)
          </label>
          {sheets > 1 && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
              All {sheets} sheets in one PDF
            </label>
          )}
          <b className="mt-1">Title block</b>
          <TitleFields compact flushRef={flushTitle} flushOnUnmount={false} />
          <p className="text-[11px] text-[#444]">
            {all
              ? `${sheets} sheets, each on its own paper`
              : layoutName
              ? "1 sheet"
              : info.error
                ? info.error
                : `${info.pages} sheet${info.pages === 1 ? "" : "s"}${o.fit ? ` at 1:${+info.scale.toFixed(2)}. The title block will say: ${plottedScale(useDocumentStore.getState().doc, at)}` : ""}${info.pages > 1 ? " (tiled, with sheet labels)" : ""}`}
          </p>
          <div className="mt-2 flex justify-end gap-3">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              className="mac-btn"
              disabled={!layoutName && !!info.error}
              onClick={async () => {
                flushTitle.current?.();
                onClose();
                try {
                  await exportSvgFile({ scale: o.fit ? info.scale : o.scale, fit: o.fit, monochrome: o.monochrome, penByColor: o.penByColor });
                } catch (e) {
                  await showMessage(`The SVG could not be saved: ${(e as Error).message}`);
                }
              }}
            >
              Save SVG…
            </button>
            <button
              className="mac-btn"
              style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }}
              disabled={!all && !layoutName && !!info.error}
              onClick={async () => {
                flushTitle.current?.();
                onClose();
                try {
                  await exportPdfFile(opts, all);
                } catch (e) {
                  void showMessage((e as Error).message);
                }
              }}
            >
              Save PDF…
            </button>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}
