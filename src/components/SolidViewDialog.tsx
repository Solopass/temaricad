// Arrange ▸ 3D View. The pieces on the right, the picture on the left: drag it to walk around.
// Nothing changes on the drawing until OK, which is one undo step.
import { SvgPaints } from "../io/svgPaint";
import { MATERIALS, materialById } from "../kernel/materials";
import { type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { DEFAULT_EDGE_COLOR, DEFAULT_SOLID_COLOR, OUTLINE_AXES, SOLID_FIELDS, type SolidItem, type SolidKind, type SolidPoint, type SolidsRecipe, pictureOf, readSolid } from "../kernel/solidItems";
import { MAX_PERSPECTIVE, type OrbitView, PERSPECTIVE_VIEWS, SOLID_VIEWS, type SolidView } from "../kernel/solidViews";
import { formatLength, parseLength } from "../kernel/units";
import { applySolidView, recipeProblem } from "../state/solidViewEdit";
import { type FoundView, pictureBox } from "../state/solidViews";
import { useDocumentStore } from "../state/useDocumentStore";
import { LengthField } from "./LengthField";
import { useEscape } from "./useEscape";

const VIEW_LABELS: Record<SolidView, string> = {
  "iso-right": "Isometric, right side",
  "iso-left": "Isometric, left side",
  "front-right": "Front and right side",
  "front-left": "Front and left side",
};
const KIND_LABELS: Record<SolidKind, string> = {
  box: "Box",
  cylinder: "Cylinder",
  profile: "Shape seen from the front",
  slab: "Shape seen from above",
  rail: "Shape seen from the side",
};
const FIELD_LABELS: Record<string, string> = { x: "Left (x)", y: "Front (y)", z: "Bottom (z)", w: "Width", d: "Depth", h: "Height", r: "Radius", length: "Length", board: "Board thickness" };
const W = 420;
const H = 340;

const colorOf = (s: SolidItem) => s.color ?? materialById(s.material)?.color ?? DEFAULT_SOLID_COLOR;

/** A new piece of this kind, about as big as what is there already. */
function starter(kind: SolidKind, inches: boolean): SolidItem {
  const u = inches ? 25.4 : 25;
  const n = (k: number) => k * u;
  const base = { kind, color: DEFAULT_SOLID_COLOR };
  if (kind === "box") return { ...base, x: 0, y: 0, z: 0, w: n(24), d: n(6), h: n(24) };
  if (kind === "cylinder") return { ...base, x: n(6), y: n(6), z: 0, r: n(3), length: n(24) };
  const [a, b] = OUTLINE_AXES[kind]!;
  const p = (x: number, y: number): SolidPoint => ({ [a]: n(x), [b]: n(y) });
  if (kind === "profile") return { ...base, points: [p(0, 0), p(24, 0), p(24, 12), p(0, 24)], y: 0, d: n(2) };
  if (kind === "slab") return { ...base, points: [p(0, 0), p(24, 0), p(24, 6), p(0, 12)], z: 0, h: n(2) };
  return { ...base, points: [p(0, 0), p(0, 3), p(0.25, 3), p(0.25, 0.25), p(6, 0.25), p(6, 0)], x: 0, w: n(24) };
}

/** An outline as text, a corner on each line: "x, z", or "x, z via x, z" for a side that bends through a point. */
export function outlineText(s: SolidItem, show: (v: number) => string): string {
  const [a, b] = OUTLINE_AXES[s.kind]!;
  return s.points!.map((p) => `${show(p[a]!)}, ${show(p[b]!)}${p.via ? ` via ${show(p.via[a]!)}, ${show(p.via[b]!)}` : ""}`).join("\n");
}
export function readOutline(kind: SolidKind, text: string, read: (v: string) => number): SolidPoint[] {
  const [a, b] = OUTLINE_AXES[kind]!;
  const pair = (t: string, n: number) => {
    const parts = t.split(",");
    if (parts.length !== 2) throw new Error(`Line ${n}: write two sizes with a comma between them.`);
    try {
      return { [a]: read(parts[0].trim()), [b]: read(parts[1].trim()) };
    } catch {
      throw new Error(`Line ${n}: "${t.trim()}" isn't two sizes.`);
    }
  };
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      const [corner, via, more] = l.split(/\s*\bvia\b\s*/i);
      if (more !== undefined) throw new Error(`Line ${i + 1}: only one "via" for each corner.`);
      return { ...pair(corner, i + 1), ...(via === undefined ? {} : { via: pair(via, i + 1) }) };
    });
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const around = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

export function SolidViewDialog({ view, onClose }: { view: FoundView | null; onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const units = doc.units;
  const inches = units === "architectural" || units === "engineering" || units === "inches" || units === "feet";
  const [recipe, setRecipe] = useState<SolidsRecipe>(() => view?.recipe ?? { solids: [starter("box", inches)], view: { ...PERSPECTIVE_VIEWS["perspective-right"] } });
  const [at, setAt] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [outline, setOutline] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; from: OrbitView } | null>(null);
  const item = recipe.solids[at] as SolidItem | undefined;
  const orbit = typeof recipe.view === "string" ? null : recipe.view;

  const { pic, box, error } = useMemo(() => {
    try {
      const wrong = recipeProblem(recipe);
      if (wrong) return { error: wrong };
      const p = pictureOf(recipe);
      return p.areas.length ? { pic: p, box: pictureBox(p) } : { error: "Nothing of these pieces can be seen." };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [recipe]);

  /** Changes the chosen piece, unless it would no longer make sense. undefined takes a field off. */
  const change = (fields: Partial<Record<keyof SolidItem, unknown>>) => {
    const next = Object.fromEntries(Object.entries({ ...item, ...fields }).filter(([, v]) => v !== undefined));
    try {
      const checked = readSolid(next);
      setRecipe((r) => ({ ...r, solids: r.solids.map((s, i) => (i === at ? checked : s)) }));
      setProblem(null);
      return true;
    } catch (e) {
      setProblem((e as Error).message);
      return false;
    }
  };
  const pick = (i: number) => {
    setAt(i);
    setProblem(null);
    setOutline(null);
  };
  const add = (s: SolidItem) => {
    setRecipe((r) => ({ ...r, solids: [...r.solids, s] }));
    pick(recipe.solids.length);
  };
  const setView = (v: SolidsRecipe["view"]) => setRecipe((r) => ({ ...r, view: v }));

  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    // Turning starts from a free viewpoint that looks about the same.
    const from = orbit ?? { turn: String(recipe.view).endsWith("left") ? -45 : 45, tilt: 35, perspective: 0 };
    drag.current = { x: e.clientX, y: e.clientY, from };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || (e.clientX === d.x && e.clientY === d.y)) return;
    // The solids follow the hand: dragging right turns them so more of the left side shows.
    setView({ ...d.from, turn: Math.round(around(d.from.turn - (e.clientX - d.x) / 3)), tilt: Math.round(clamp(d.from.tilt + (e.clientY - d.y) / 3, -90, 90)) });
  };
  const onUp = () => {
    drag.current = null;
  };

  const ok = () => {
    // Typed corners are taken over when their box loses focus; if they are still waiting, take them now and let the person look.
    if (outline !== null) return void saveOutline();
    const cam = viewportRef.current?.currentView();
    if (applySolidView(view, recipe, { x: cam?.cx ?? 0, y: cam?.cy ?? 0 })) onClose();
  };
  const saveOutline = () => {
    if (outline === null || !item?.points) return true;
    try {
      if (!change({ points: readOutline(item.kind, outline, (v) => parseLength(v, units)) })) return false;
      setOutline(null);
      return true;
    } catch (e) {
      setProblem((e as Error).message);
      return false;
    }
  };

  const size = box ? Math.max((box.maxX - box.minX) / (W - 24), (box.maxY - box.minY) / (H - 24)) : 1;
  const mid = box ? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 } : { x: 0, y: 0 };
  const onScreen = (p: { x: number; y: number }) => ({ x: (p.x - mid.x) / size + W / 2, y: H / 2 - (p.y - mid.y) / size });
  const paints = new SvgPaints(false, "view3d-");
  const looks = pic?.areas.map((r) => {
    const material = r.map && materialById(recipe.solids[pic.piece[r.solid]].material);
    return material ? paints.fill({ t: "tile", material, color: r.color, map: r.map! }, onScreen) : null;
  });
  const path = (r: { outer: { x: number; y: number }[]; holes: { x: number; y: number }[][] }) =>
    [r.outer, ...r.holes].map((ring) => `M${ring.map((p) => `${((p.x - mid.x) / size + W / 2).toFixed(2)} ${(H / 2 - (p.y - mid.y) / size).toFixed(2)}`).join("L")}Z`).join("");
  const label = (s: SolidItem) => s.name ?? KIND_LABELS[s.kind];
  const lengths = item ? [...SOLID_FIELDS[item.kind].need].filter((k) => k !== "points") : [];
  const [across, up] = item && OUTLINE_AXES[item.kind] ? OUTLINE_AXES[item.kind]! : ["x", "y"];

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-10" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="3D View" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex gap-4 p-4 text-[12px]">
          <div className="flex flex-col gap-2" style={{ width: W }}>
            <b>{view ? "Change 3D View" : "New 3D View"}</b>
            <svg
              width={W}
              height={H}
              aria-label="Preview"
              className="border border-black"
              style={{ background: "#fff", cursor: "grab", touchAction: "none" }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            >
              <defs dangerouslySetInnerHTML={{ __html: paints.defs.join("") }} />
              {pic?.areas.map((r, i) => <path key={i} d={path(r)} fill={r.color} fillRule="evenodd" stroke={r.color} strokeWidth={0.4} />)}
              {pic?.areas.map((r, i) => looks?.[i] && <path key={`m${i}`} d={path(r)} fill={looks[i]!} fillRule="evenodd" />)}
              {pic?.edges.map((r, i) => {
                const chosen = pic.piece[r.solid] === at;
                return <path key={`e${i}`} d={path(r)} fill="none" stroke={chosen ? "#d6001c" : (recipe.edgeColor ?? DEFAULT_EDGE_COLOR)} strokeWidth={chosen ? 1.4 : 0.8} />;
              })}
              {error && (
                <text x={W / 2} y={H / 2} textAnchor="middle" fontSize={12}>
                  {error}
                </text>
              )}
            </svg>
            <p className="text-[11px] text-[#444]">Drag the picture to walk around it. The red outline is the chosen piece.</p>
            <label className="flex items-center justify-between gap-2">
              Seen from
              <select className="mac-field w-[230px]" aria-label="Seen from" value={orbit ? "free" : String(recipe.view)} onChange={(e) => setView(e.target.value === "free" ? { ...PERSPECTIVE_VIEWS["perspective-right"] } : (e.target.value as SolidView))}>
                <option value="free">Any side, with perspective</option>
                {SOLID_VIEWS.map((v) => (
                  <option key={v} value={v}>
                    {VIEW_LABELS[v]}
                  </option>
                ))}
              </select>
            </label>
            {orbit && (
              <div className="flex items-center justify-between gap-2">
                <LengthField kind="number" label="Turn" width={44} min={-180} max={180} value={orbit.turn} onChange={(turn) => setView({ ...orbit, turn })} />
                <LengthField kind="number" label="Look down" width={44} min={-90} max={90} value={orbit.tilt} onChange={(tilt) => setView({ ...orbit, tilt })} />
                <label className="flex items-center gap-1">
                  Perspective
                  <input type="range" aria-label="Perspective" min={0} max={MAX_PERSPECTIVE} step={5} style={{ width: 100 }} value={orbit.perspective} onChange={(e) => setView({ ...orbit, perspective: Number(e.target.value) })} />
                </label>
              </div>
            )}
            <label className="flex items-center justify-between gap-2">
              Edge colour
              <input type="color" aria-label="Edge colour" value={recipe.edgeColor ?? DEFAULT_EDGE_COLOR} onChange={(e) => setRecipe((r) => ({ ...r, edgeColor: e.target.value }))} />
            </label>
          </div>

          <div className="flex w-[330px] flex-col gap-2">
            <div className="flex items-center justify-between">
              <b>Pieces</b>
              <select
                className="mac-field w-[190px]"
                aria-label="Add a piece"
                value=""
                onChange={(e) => {
                  if (e.target.value) add(starter(e.target.value as SolidKind, inches));
                }}
              >
                <option value="">Add…</option>
                {(Object.keys(KIND_LABELS) as SolidKind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="h-[120px] overflow-auto border border-black" role="listbox" aria-label="Pieces">
              {recipe.solids.map((s, i) => (
                <button key={i} role="option" aria-selected={i === at} className="flex w-full items-center gap-2 px-2 py-[1px] text-left" style={i === at ? { background: "#000", color: "#fff" } : undefined} onClick={() => pick(i)}>
                  <span className="inline-block h-[10px] w-[10px] border border-black" style={{ background: colorOf(s) }} />
                  <span className="min-w-0 flex-1 truncate">{label(s)}</span>
                  {(s.repeat?.count ?? 1) > 1 && <span>× {s.repeat!.count}</span>}
                </button>
              ))}
            </div>
            {item && (
              // A fresh set of fields for each piece, so half-typed text never lands on another one.
              <div key={at} className="flex flex-col gap-2">
                <div className="flex gap-2">
                  <input
                    className="mac-field min-w-0 flex-1"
                    aria-label="Name"
                    placeholder={`Name (${KIND_LABELS[item.kind].toLowerCase()})`}
                    defaultValue={item.name ?? ""}
                    onBlur={(e) => change({ name: e.target.value.trim() || undefined })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                  />
                  <input type="color" aria-label="Colour" value={colorOf(item)} onChange={(e) => change({ color: e.target.value })} />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1">
                    Material
                    {/* Another material starts in its own colour. */}
                    <select className="mac-field w-[112px]" aria-label="Material" value={item.material ?? ""} onChange={(e) => change({ material: e.target.value || undefined, color: undefined, ...(e.target.value ? {} : { grain: undefined }) })}>
                      <option value="">Plain colour</option>
                      {MATERIALS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {item.material && (
                    <label className="flex items-center gap-1">
                      Grain
                      <select className="mac-field w-[84px]" aria-label="Grain" value={item.grain ?? ""} onChange={(e) => change({ grain: e.target.value || undefined })}>
                        <option value="">Longest way</option>
                        <option value="x">To the right</option>
                        <option value="y">To the back</option>
                        <option value="z">Up</option>
                      </select>
                    </label>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                  {lengths.map((k) => (
                    <span key={k} className="flex items-center justify-between gap-1">
                      {FIELD_LABELS[k]}
                      <span aria-label={FIELD_LABELS[k]}>
                        <LengthField width={86} value={item[k as "x"]!} onChange={(v) => change({ [k]: v })} />
                      </span>
                    </span>
                  ))}
                  {item.kind === "cylinder" && (
                    <label className="flex items-center justify-between gap-1">
                      Runs
                      <select className="mac-field w-[86px]" aria-label="Runs" value={item.axis ?? "z"} onChange={(e) => change({ axis: e.target.value })}>
                        <option value="z">Up</option>
                        <option value="x">To the right</option>
                        <option value="y">To the back</option>
                      </select>
                    </label>
                  )}
                </div>
                {item.points && (
                  <label className="flex flex-col gap-1">
                    <span>
                      Corners, one on each line: {FIELD_LABELS[across].match(/\((.)\)/)?.[1]}, {FIELD_LABELS[up].match(/\((.)\)/)?.[1]}. For a bent side add <code>via</code> and a point it passes through.
                    </span>
                    <textarea
                      className="border border-black p-1 font-mono text-[11px] select-text"
                      aria-label="Corners"
                      rows={6}
                      value={outline ?? outlineText(item, (v) => formatLength(v, units))}
                      onChange={(e) => setOutline(e.target.value)}
                      onBlur={saveOutline}
                    />
                  </label>
                )}
                {(item.kind === "box" || item.kind === "profile") && (
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1">
                      <input type="checkbox" aria-label="Hollow" checked={item.board !== undefined} onChange={(e) => change(e.target.checked ? { board: inches ? 19.05 : 18 } : { board: undefined, back: undefined })} />
                      Hollow, open at the front
                    </label>
                    {item.board !== undefined && <LengthField width={70} value={item.board} onChange={(board) => change({ board })} />}
                  </div>
                )}
                {item.board !== undefined && (
                  <label className="flex items-center gap-1">
                    <input type="checkbox" aria-label="Back panel" checked={item.back !== undefined} onChange={(e) => change({ back: e.target.checked ? DEFAULT_SOLID_COLOR : undefined })} />
                    Back panel
                    {item.back !== undefined && <input type="color" aria-label="Back panel colour" value={item.back} onChange={(e) => change({ back: e.target.value })} />}
                  </label>
                )}
                <div className="flex items-center justify-between gap-1">
                  <LengthField kind="count" label="Repeat" width={34} min={1} max={200} value={item.repeat?.count ?? 1} onChange={(count) => change({ repeat: count > 1 ? { dx: item.repeat ? undefined : 16 * 25.4, ...item.repeat, count } : undefined })} />
                  {item.repeat && (["dx", "dy", "dz"] as const).map((k) => <LengthField key={k} label={{ dx: "right", dy: "back", dz: "up" }[k]} width={52} value={item.repeat![k] ?? 0} onChange={(v) => change({ repeat: { ...item.repeat!, [k]: v } })} />)}
                </div>
                <label className="flex items-center justify-between gap-2">
                  Layer
                  <select className="mac-field w-[200px]" aria-label="Layer" value={doc.layers.some((l) => l.id === item.layer) ? item.layer : ""} onChange={(e) => change({ layer: e.target.value || undefined })}>
                    <option value="">The view's own layer</option>
                    {doc.layers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex gap-2">
                  <button className="mac-btn" onClick={() => add({ ...item })}>
                    Duplicate Piece
                  </button>
                  <button
                    className="mac-btn"
                    disabled={recipe.solids.length < 2}
                    onClick={() => {
                      setRecipe((r) => ({ ...r, solids: r.solids.filter((_, i) => i !== at) }));
                      pick(Math.max(0, at - 1));
                    }}
                  >
                    Remove Piece
                  </button>
                </div>
              </div>
            )}
            <p role="alert" className="min-h-[16px] text-[#b00018]">
              {problem}
            </p>
            {view && <p className="text-[11px] text-[#444]">Colours you put on its shapes by hand are replaced.</p>}
            <div className="mt-auto flex justify-end gap-2">
              <button className="mac-btn" onClick={onClose}>
                Cancel
              </button>
              <button className="mac-btn" disabled={!!error} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
                OK
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
