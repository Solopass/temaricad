// Arrange ▸ Panel Layout. A wall face divided into panels, with its windows and doors, and the list of panels.
// Nothing changes on the drawing until OK, which is one undo step.
import { useMemo, useState } from "react";
import { host } from "../api/host";
import { MATERIALS, materialById } from "../kernel/materials";
import { ENDS, type PanelCorner, type PanelLayout, type PanelOpening, type PanelSystem, flatText, isDoor, isImperial, layoutPanels, newLayoutSettings, readPanels, shapeText, sizeText, upTheFace, systemSettings } from "../kernel/panels";
import { sheetOrder } from "../kernel/panelOrder";
import { outlineOfTop, topOf } from "../kernel/panelShape";
import { textWidth } from "../kernel/textMetrics";
import { formatLength, parseLength } from "../kernel/units";
import type { Vec2 } from "../kernel/vec";
import { postNotice } from "../state/notices";
import { type FoundPanels, OFF_SHEET, panelTables, placePanels, redrawPanels, wallFromShapes } from "../state/panels";
import { canEditLayer } from "../state/selection";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { LengthField } from "./LengthField";
import { useEscape } from "./useEscape";

const FT = 304.8;
const WIDE = 520;
const TALL = 250;
const ACROSS: [PanelLayout["across"], string][] = [["left", "Full panels from the left"], ["right", "Full panels from the right"], ["center", "Centred, equal cut ends"], ["even", "All the same width"]];
const UP: [PanelLayout["up"], string][] = [["bottom", "Full panels from the bottom"], ["top", "Full panels from the top"], ["center", "Centred, equal cut ends"], ["even", "All the same height"]];

/** A new layout: the selected wall and its windows, or a wall to start from. */
function fresh(): { layout: PanelLayout; at: Vec2 | null; note: string | null } {
  const { doc, selection, index } = useDocumentStore.getState();
  const metric = !isImperial(doc.units);
  const start: PanelLayout = { width: metric ? 12000 : 40 * FT, height: metric ? 4000 : 14 * FT, panelWidth: metric ? 1200 : 4 * FT, panelHeight: metric ? 2400 : 8 * FT, openings: [], ...newLayoutSettings({}, doc.units) } as unknown as PanelLayout;
  const chosen = doc.entities.filter((e) => selection.has(e.id) && !["text", "dimension", "guide"].includes(e.kind));
  if (!chosen.length) return { layout: start, at: null, note: null };
  try {
    const { at, ...wall } = wallFromShapes(chosen, index.ctx);
    return { layout: { ...start, ...wall }, at, note: `Taken from the selection: ${wall.outline ? "a wall with its own outline and" : "a wall with"} ${wall.openings.length === 1 ? "1 opening" : `${wall.openings.length} openings`}.` };
  } catch (e) {
    return { layout: start, at: null, note: `The selection isn't used: ${(e as Error).message}` };
  }
}

export function PanelsDialog({ found, onClose }: { found: FoundPanels | null; onClose(): void }) {
  useEscape(onClose);
  const units = useDocumentStore((s) => s.doc.units);
  const [from] = useState(() => (found ? null : fresh()));
  const [layout, setLayout] = useState<PanelLayout>(() => found?.layout ?? from!.layout);
  const [table, setTable] = useState(() => !found || panelTables(useDocumentStore.getState().doc, found.carrier.groups!.at(-1)!).length > 0);
  // By field, so that a good value in one doesn't hide a bad one in another.
  const [bad, setBad] = useState<Record<string, string>>({});
  const mark = (field: string, words: string | null) => setBad((b) => (words ? { ...b, [field]: words } : Object.fromEntries(Object.entries(b).filter(([k]) => k !== field))));
  const read = useMemo(() => {
    try {
      const p = readPanels(layout);
      return { p, pic: layoutPanels(p, units) };
    } catch (e) {
      return { problem: (e as Error).message };
    }
  }, [layout, units]);
  /** From what the layout is by then, so that two changes in a row both count. */
  const change = (make: (l: PanelLayout) => Partial<PanelLayout>) => setLayout((l) => Object.fromEntries(Object.entries({ ...l, ...make(l) }).filter(([, v]) => v !== undefined)) as unknown as PanelLayout);
  const set = (fields: Partial<PanelLayout>) => change(() => fields);
  const opening = (i: number, fields: Partial<PanelOpening>) => change((l) => ({ openings: l.openings.map((o, j) => (j === i ? { ...o, ...fields } : o)) }));
  const offColumns = layout.across !== "left" || layout.around === "joints";
  const offRows = layout.up !== "bottom" || layout.around === "joints";
  const problem = Object.entries(bad).find(([k]) => !(k === "First columns" && offColumns) && !(k === "First rows" && offRows))?.[1] ?? read.problem;
  const order = useMemo(() => (read.p ? sheetOrder(read.p, read.pic) : null), [read]);

  const ok = () => {
    if (!read.p || problem) return;
    const { doc, commit, setSelection } = useDocumentStore.getState();
    try {
      if (found) {
        const { patch, shapes, off } = redrawPanels(doc, found, read.p, newId, table);
        commit(patch);
        if (off) postNotice(OFF_SHEET);
        setSelection(shapes.map((e) => e.id));
        return onClose();
      }
      const layer = doc.layers.find((l) => l.id === doc.activeLayerId);
      if (!layer || !canEditLayer(doc, layer.id)) return postNotice("The active layer is locked or frozen.", "error");
      const p = read.p.textHeight ? read.p : { ...read.p, textHeight: useToolStore.getState().settings.textHeight };
      const { index, selection } = useDocumentStore.getState();
      const made = placePanels(doc, index.ctx, p, from?.at ?? null, { newId, layerId: layer.id, k: layer.scale || 1, groups: [newId("g")] }, table, from?.at ? selection : new Set());
      commit(made.patch);
      if (made.sheet) postNotice(made.sheet);
      else if (made.off) postNotice(OFF_SHEET);
      host().emit(made.off ? "fit" : "fit-sheet");
      setSelection(made.shapes.map((e) => e.id));
      onClose();
    } catch (e) {
      postNotice((e as Error).message, "error");
    }
  };

  const list = (v: number[] | undefined) => (v ?? []).map((x) => formatLength(x, units)).join(", ");
  const length = (label: string, value: number, onChange: (v: number) => void, width = 84, field = label) => (
    <span className="flex items-center justify-between gap-1">
      {label}
      <span aria-label={label}>
        <LengthField width={width} value={value} onChange={onChange} onBad={(b) => mark(field, b ? `${field}: this isn't a length.` : null)} />
      </span>
    </span>
  );
  const choice = <T extends string>(label: string, value: T, from: [T, string][], onChange: (v: T) => void) => (
    <label className="flex items-center justify-between gap-1">
      {label}
      <select className="mac-field w-[172px]" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {from.map(([k, name]) => (
          <option key={k} value={k}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const sizes = (label: string, key: "columns" | "rows", hint: string, off: boolean) => (
    <label className="flex items-center justify-between gap-1">
      {label}
      <input
        // Another way of dividing drops the sizes, so the field must not go on showing them.
        key={off ? "off" : "on"}
        className="mac-field w-[172px]"
        aria-label={label}
        placeholder={hint}
        disabled={off}
        defaultValue={list(layout[key])}
        onBlur={(e) => {
          const words = e.target.value.split(",").filter((w) => w.trim());
          try {
            const list = words.map((w) => parseLength(w, units));
            mark(label, null);
            set({ [key]: list.length ? list : undefined });
          } catch {
            mark(label, `${label}: write sizes with commas between them.`);
          }
        }}
      />
    </label>
  );
  /** Names with places: "1: 2', 2: 26'". */
  const places = <T extends { name: string }>(label: string, hint: string, now: T[] | undefined, at: (v: T) => number, set: (v: { name: string; at: number }[]) => void) => (
    <label className="flex items-center justify-between gap-1">
      {label}
      <input
        className="mac-field w-[220px]"
        aria-label={label}
        placeholder={hint}
        defaultValue={(now ?? []).map((v) => `${v.name}: ${formatLength(at(v), units)}`).join(", ")}
        onBlur={(e) => {
          try {
            const list = e.target.value.split(",").filter((w) => w.trim()).map((w) => {
              const i = w.lastIndexOf(":");
              if (i < 1) throw new Error();
              return { name: w.slice(0, i).trim(), at: parseLength(w.slice(i + 1), units) };
            });
            mark(label, null);
            set(list);
          } catch {
            mark(label, `${label}: write a name, a colon and a distance, with commas between them, e.g. ${hint}`);
          }
        }}
      />
    </label>
  );
  const tick = (label: string, on: boolean, onChange: (v: boolean) => void) => (
    <label className="flex items-center gap-1">
      <input type="checkbox" aria-label={label} checked={on} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );

  const { p, pic } = read;
  // A top that slopes or steps over a level bottom can be typed; any other outline comes from the drawing.
  const top = layout.outline ? topOf(layout.outline) : [];
  const topWords = (top ?? []).map((q) => `${formatLength(q.x, units)}: ${formatLength(q.y, units)}`).join(", ");
  const scale = p ? Math.min((WIDE - 4) / p.width, (TALL - 4) / p.height) : 1;
  const color = layout.color ?? materialById(layout.material)?.color ?? "#ffffff";
  const ring = (r: Vec2[]) => `M${r.map((q) => `${(q.x * scale).toFixed(2)} ${((p!.height - q.y) * scale).toFixed(2)}`).join("L")}Z`;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Panel Layout" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex gap-4 p-4 text-[12px]">
          <div className="flex flex-col gap-2" style={{ width: WIDE }}>
            <b>{found ? "Change Panel Layout" : "New Panel Layout"}</b>
            <div className="flex gap-2">
              <input className="mac-field min-w-0 flex-1" aria-label={layout.face ? "Name of the soffit" : "Name of the wall"} placeholder={layout.face ? "Name of the soffit, e.g. Entry canopy" : "Name of the wall, e.g. North elevation"} value={layout.name ?? ""} onChange={(e) => set({ name: e.target.value || undefined })} />
              <input className="mac-field min-w-0 flex-1" aria-label="Finish" placeholder="Finish, e.g. M1 Alzinc Jade" value={layout.finish ?? ""} onChange={(e) => set({ finish: e.target.value || undefined })} />
            </div>
            <svg width={WIDE} height={TALL} viewBox={`-2 -2 ${WIDE} ${TALL}`} className="border border-black bg-white" aria-label="Preview">
              {p && pic && (
                <>
                  {p.outline ? <path d={ring(p.outline)} fill="#fff" stroke="#000" /> : <rect width={p.width * scale} height={p.height * scale} fill="#fff" stroke="#000" />}
                  {pic.panels.map((q, i) => {
                    const [w, h] = [(q.label.x1 - q.label.x0) * scale, (q.label.y1 - q.label.y0) * scale];
                    const size = Math.min(12, h / 1.4, (0.9 * w) / textWidth(q.mark, 1, true));
                    return (
                      <g key={i}>
                        <path d={[q.outer, ...q.holes].map(ring).join("")} fill={color} fillRule="evenodd" stroke="#000" strokeWidth={0.6} />
                        {size > 4 && (
                          <text x={((q.label.x0 + q.label.x1) / 2) * scale} y={(p.height - (q.label.y0 + q.label.y1) / 2) * scale + 0.36 * size} fontSize={size} textAnchor="middle" fontFamily="Helvetica, Arial, sans-serif">
                            {q.mark}
                          </text>
                        )}
                      </g>
                    );
                  })}
                  {ENDS.map((end) => {
                    const c = p.corners?.[end];
                    return c?.kind === "covered" ? <rect key={end} x={(end === "left" ? 0 : p.width - c.size) * scale} width={c.size * scale} height={p.height * scale} fill="#eee" stroke="#666" strokeDasharray="4 3" /> : null;
                  })}
                  {p.grids?.map((g) => <line key={`g${g.name}`} x1={g.x * scale} x2={g.x * scale} y1={0} y2={p.height * scale} stroke="#06c" strokeDasharray="8 2 2 2" />)}
                  {p.levels?.map((l) => <line key={`l${l.name}`} x1={0} x2={p.width * scale} y1={(p.height - upTheFace(p, l.y)) * scale} y2={(p.height - upTheFace(p, l.y)) * scale} stroke="#06c" strokeDasharray="8 2 2 2" />)}
                  {p.openings.map((o, i) => (
                    <rect key={i} x={o.x * scale} y={(p.height - o.y - o.height) * scale} width={o.width * scale} height={o.height * scale} fill="none" stroke="#000" strokeWidth={1.2} />
                  ))}
                </>
              )}
            </svg>
            {from?.note && <p className="text-[11px] text-[#444]">{from.note}</p>}
            <div className="h-[132px] overflow-auto border border-black p-1" aria-label="Panels">
              {pic && (
                <table className="w-full">
                  <thead>
                    <tr className="text-left">
                      <th>Panel</th>
                      <th>Count</th>
                      <th>Width</th>
                      <th>Height</th>
                      {layout.returns && <th>Flat</th>}
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {pic.types.slice(0, 200).map((t) => (
                      <tr key={t.mark}>
                        <td>{t.mark}</td>
                        <td>{t.count}</td>
                        <td>{sizeText(t.width, units)}</td>
                        <td>{sizeText(t.height, units)}</td>
                        {layout.returns && <td>{`${flatText(t.flat[0], units)} x ${flatText(t.flat[1], units)}`}</td>}
                        <td>{t.panel.shaped ? shapeText(t.panel, units) : t.cuts?.length === 0 ? "" : t.cuts ? "cut-out" : "see drawing"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {pic && <p>{`${pic.panels.length} panels, ${pic.types.length} different${order?.sheets.length ? `. Order ${order.sheets.length} ${order.sheets.length === 1 ? "sheet" : "sheets"}, ${Math.round(order.used * 100)}% used, plus spares` : ""}`}</p>}
            {pic?.warnings.map((w) => (
              <p key={w} className="text-[#8a4b00]">
                {w}
              </p>
            ))}
          </div>

          <div className="flex w-[330px] flex-col gap-2">
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              {layout.outline ? (
                <span className="col-span-2">{`${layout.face ? "Soffit" : "Wall"}: ${formatLength(p?.width ?? layout.width, units)} x ${formatLength(p?.height ?? layout.height, units)}, from its outline`}</span>
              ) : (
                <>
                  {length(layout.face ? "Soffit width" : "Wall width", layout.width, (width) => set({ width }), 84, "Wall width")}
                  {length(layout.face ? "Soffit depth" : "Wall height", layout.height, (height) => set({ height }), 84, "Wall height")}
                </>
              )}
              {length("Panel width", layout.panelWidth, (panelWidth) => set({ panelWidth }))}
              {length("Panel height", layout.panelHeight, (panelHeight) => set({ panelHeight }))}
              {length("Joint", layout.joint, (joint) => set({ joint }))}
              {length(layout.face ? "Soffit edge" : "Wall edge", layout.edge ?? 0, (edge) => set({ edge: edge || undefined }))}
              {length("At openings", layout.gap ?? layout.joint, (gap) => set({ gap: gap === layout.joint ? undefined : gap }))}
            </div>
            {choice("Panels on", layout.face ?? "wall", [["wall", "A wall"], ["soffit", "A soffit, under an overhang"]], (face) =>
              change((l) => ({
                face: face === "soffit" ? "soffit" : undefined,
                // A soffit has a joint along its sides, and no floors, sections or close-ups.
                edge: face === "soffit" ? (l.edge ?? l.joint) : l.edge === l.joint ? undefined : l.edge,
                ...(face === "soffit" ? { levels: undefined, tilt: l.tilt && l.tilt > 0 ? l.tilt : undefined } : {}),
              })),
            )}
            {top !== null && (
              <label className="flex items-center justify-between gap-1">
                {layout.face ? "Upper edge" : "Top of wall"}
                <input
                  key={topWords}
                  className="mac-field w-[220px]"
                  aria-label="Top of wall"
                  title="For a top that slopes or steps: places from the left end, each with its height"
                  placeholder={isImperial(units) ? "level, or 0: 10', 20': 16', 40': 10'" : "level, or 0: 3000, 6000: 5000, 12000: 3000"}
                  defaultValue={topWords}
                  onBlur={(e) => {
                    if (e.target.value === topWords) return mark("Top of wall", null);
                    try {
                      const points = e.target.value.split(",").filter((w) => w.trim()).map((w) => {
                        const [x, y, more] = w.split(":");
                        if (y === undefined || more !== undefined) throw new Error();
                        return { x: parseLength(x, units), y: parseLength(y, units) };
                      });
                      mark("Top of wall", points.length === 1 ? "Top of wall: give at least two places, from the left end to the right end." : null);
                      if (points.length !== 1) set({ outline: points.length ? outlineOfTop(points) : undefined });
                    } catch {
                      mark("Top of wall", `Top of wall: write a place and its height with a colon, and commas between them, e.g. ${isImperial(units) ? "0: 10', 20': 16', 40': 10'" : "0: 3000, 6000: 5000, 12000: 3000"}`);
                    }
                  }}
                />
              </label>
            )}
            {layout.outline && top === null && (
              <div className="flex items-center justify-between">
                Outline from the drawing
                <button className="mac-btn" onClick={() => set({ outline: undefined })}>
                  Make it a rectangle
                </button>
              </div>
            )}
            <label className="flex items-center justify-between gap-1">
              {layout.face ? "Slopes, degrees" : "Leans, degrees"}
              <input
                className="mac-field w-[84px]"
                aria-label="Degrees it leans"
                title={layout.face ? "How far the soffit is from level. Sizes are then along it." : "Positive: the top leans outwards. Sizes are then along the face."}
                defaultValue={layout.tilt ?? 0}
                onBlur={(e) => {
                  const v = Number(e.target.value.trim() || 0);
                  mark("Leans", Number.isFinite(v) ? null : "Leans: this isn't a number of degrees.");
                  if (Number.isFinite(v)) set({ tilt: v || undefined });
                }}
              />
            </label>
            {choice("Kind of panel", layout.system ?? "plain", [["composite", "Aluminum composite"], ["phenolic", "Phenolic boards"], ["plain", "Other: face sizes only"]] as [PanelSystem, string][], (system) => {
              const next = Object.fromEntries(Object.entries(systemSettings(system, units)).map(([k, v]) => [k, v ?? undefined]));
              setLayout((l) => Object.fromEntries(Object.entries({ ...l, ...next, gap: undefined, ...(system === "plain" ? { direction: undefined } : { direction: l.direction ?? "up" }) }).filter(([, v]) => v !== undefined)) as unknown as PanelLayout);
            })}
            {choice("Finish runs", layout.direction ?? "any", [["up", "Up"], ["across", "Across"], ["any", "Doesn't matter"]], (d) => set({ direction: d === "any" ? undefined : (d as "up") }))}
            {layout.system !== "plain" && layout.system && (
              <div key={layout.system} className="grid grid-cols-2 gap-x-3 gap-y-1">
                {layout.system === "composite" && length("Folded edge", layout.returns?.[0] ?? 0, (v) => change((l) => ({ returns: v > 0 ? [v, ...(l.returns?.slice(1) ?? [])] : undefined })))}
                {layout.system === "composite" && length("Second fold", layout.returns?.[1] ?? 0, (v) => change((l) => ({ returns: l.returns ? [l.returns[0], ...(v > 0 ? [v] : [])] : undefined })))}
                {length("Sheet width", layout.sheet?.[0] ?? 0, (v) => change((l) => ({ sheet: v > 0 ? [v, l.sheet?.[1] ?? v] : undefined })))}
                {length("Sheet length", layout.sheet?.[1] ?? 0, (v) => change((l) => ({ sheet: v > 0 ? [l.sheet?.[0] ?? v, v] : undefined })))}
              </div>
            )}
            {choice("Across", layout.across, ACROSS, (across) => set({ across, ...(across === "left" ? {} : { columns: undefined }) }))}
            {choice("Up", layout.up, UP, (up) => set({ up, ...(up === "bottom" ? {} : { rows: undefined }) }))}
            {choice("Around openings", layout.around, [["notch", "Cut panels to fit"], ["joints", "Joints along their sides"]], (around) => set({ around, ...(around === "notch" ? {} : { columns: undefined, rows: undefined }) }))}
            {sizes("First columns", "columns", "e.g. 2', 3'-6\"", offColumns)}
            {sizes("First rows", "rows", "from the bottom", offRows)}
            <div className="flex items-center justify-between">
              <b>{layout.face ? "Lights and other openings" : "Windows and doors"}</b>
              <button
                className="mac-btn"
                onClick={() => {
                  const last = layout.openings.at(-1);
                  const [width, height] = [Math.min(4 * FT, layout.width / 4), Math.min(4 * FT, layout.height / 3)];
                  const x = last ? last.x + last.width + 2 * FT : 2 * FT;
                  set({ openings: [...layout.openings, { x: Math.max(0, Math.min(x, layout.width - width)), y: Math.min(last?.y ?? 3 * FT, layout.height - height), width, height }] });
                }}
              >
                Add
              </button>
            </div>
            <div className="h-[132px] overflow-auto border border-black p-1" aria-label="Openings">
              {layout.openings.map((o, i) => (
                <div key={i} className="mb-1 flex flex-col gap-1 border-b border-[#bbb] pb-1">
                  <div className="flex gap-1">
                    {!layout.face && (
                      <select className="mac-field" aria-label={`Kind of opening ${i + 1}`} value={isDoor(o) ? "door" : "window"} onChange={(e) => opening(i, { kind: e.target.value as "door" })}>
                        <option value="window">Window</option>
                        <option value="door">Door</option>
                      </select>
                    )}
                    <input className="mac-field min-w-0 flex-1" aria-label={`Name of opening ${i + 1}`} placeholder={`Opening ${i + 1} (name)`} value={o.name ?? ""} onChange={(e) => opening(i, { name: e.target.value })} />
                    <button className="mac-btn px-1" aria-label={`Remove opening ${i + 1}`} onClick={() => change((l) => ({ openings: l.openings.filter((_, j) => j !== i) }))}>
                      ×
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                    {length("From left", o.x, (x) => opening(i, { x }), 74, `Opening ${i + 1}, from left`)}
                    {length("From bottom", o.y, (y) => opening(i, { y }), 74, `Opening ${i + 1}, from bottom`)}
                    {length("Width", o.width, (width) => opening(i, { width }), 74, `Opening ${i + 1}, width`)}
                    {length("Height", o.height, (height) => opening(i, { height }), 74, `Opening ${i + 1}, height`)}
                  </div>
                </div>
              ))}
            </div>
            {ENDS.map((end) => {
              const now = layout.corners?.[end];
              const put = (c: PanelCorner | undefined) =>
                change((l) => {
                  const { [end]: _old, ...other } = l.corners ?? {};
                  const next = { ...other, ...(c ? { [end]: c } : {}) };
                  return { corners: Object.keys(next).length ? next : undefined };
                });
              const usual = now && "size" in now ? now.size : isImperial(units) ? 152.4 : 150;
              return (
                <div key={end} className="flex flex-col gap-1">
                  {choice(end === "left" ? "Left end" : "Right end", now?.kind ?? "end", [["end", "Panels stop there"], ...(layout.face ? [] : [["wraps", "Folds around the corner"]]), ["covered", layout.face ? "Covered by the wall" : "Covered by next wall"], ["inside", "Inside corner"], ["meets", "Another kind of panel goes on"]] as ["end" | PanelCorner["kind"], string][], (kind) => put(kind === "end" ? undefined : kind === "inside" || kind === "meets" ? { kind } : { kind, size: usual }))}
                  {now && "size" in now && length(end === "left" ? "Around the left corner" : "Around the right corner", now.size, (size) => put({ kind: now.kind, size }))}
                </div>
              );
            })}
            {places("Gridlines", isImperial(units) ? "1: 2', 2: 26'" : "1: 600, 2: 8000", layout.grids, (g) => g.x, (v) => set({ grids: v.length ? v.map((g) => ({ name: g.name, x: g.at })) : undefined }))}
            {!layout.face && places("Floors", isImperial(units) ? "Level 1: 0, Level 2: 14'" : "Level 1: 0, Level 2: 4000", layout.levels, (l) => l.y, (v) => set({ levels: v.length ? v.map((l) => ({ name: l.name, y: l.at })) : undefined }))}
            {(!!layout.levels?.length || !!layout.face) && length(layout.face ? "Underside is at" : "Bottom of wall is at", layout.elevation ?? 0, (elevation) => set({ elevation: elevation || undefined }))}
            {choice("Numbers", layout.numbers, [["same", "Same panel, same number"], ["each", "Every panel its own"]], (numbers) => set({ numbers }))}
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1">
                Prefix
                <input className="mac-field w-[50px]" aria-label="Prefix" maxLength={20} value={layout.prefix ?? ""} onChange={(e) => set({ prefix: e.target.value || undefined })} />
              </label>
              <LengthField kind="count" label="First number" width={50} min={0} max={999999} value={layout.start ?? 1} onChange={(start) => set({ start })} />
            </div>
            <div className="flex items-center justify-between gap-2">
              <select className="mac-field w-[150px]" aria-label="Material" value={layout.material ?? ""} onChange={(e) => set({ material: e.target.value || undefined, color: undefined })}>
                <option value="">Plain colour</option>
                {MATERIALS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <input type="color" aria-label="Colour" value={color} onChange={(e) => set({ color: e.target.value })} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {tick("Title and notes", layout.notes !== false, (on) => set({ notes: on ? undefined : false }))}
              {tick("Measured on site", !!layout.verified, (on) => set({ verified: on || undefined }))}
              {tick("Table of panels", table, setTable)}
              {tick("Dimensions", layout.dims !== false, (on) => set({ dims: on ? undefined : false }))}
              {tick("Sizes on the panels", !!layout.sizes, (on) => set({ sizes: on || undefined }))}
            </div>
            <p role="alert" className="min-h-[16px] text-[#b00018]">
              {problem}
            </p>
            <div className="mt-auto flex justify-end gap-2">
              <button className="mac-btn" onClick={onClose}>
                Cancel
              </button>
              <button className="mac-btn" disabled={!!problem} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
                OK
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
