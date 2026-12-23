// Arrange ▸ 3D Wall. The layers of a wall, outside to inside, and the picture they make.
// Nothing changes on the drawing until OK, which is one undo step.
import { useMemo, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { materialById } from "../kernel/materials";
import { DEFAULT_SOLID_COLOR, type SolidsRecipe } from "../kernel/solidItems";
import { PERSPECTIVE_VIEWS, type ViewSpec } from "../kernel/solidViews";
import { formatLength } from "../kernel/units";
import { MAX_WALL_LAYERS, PART_DEFAULTS, type PartKind, WALL_PRESETS, type WallBuild, type WallPart, placeParts, readPart, readWall, sideOf, wallSolids, wallThickness } from "../kernel/wallBuild";
import { askConfirm, askText } from "../state/dialogs";
import { postNotice } from "../state/notices";
import { forgetWall, savedWalls, saveWall, wallByName } from "../state/savedWalls";
import { applySolidView } from "../state/solidViewEdit";
import type { FoundView } from "../state/solidViews";
import { useDocumentStore } from "../state/useDocumentStore";
import { LengthField } from "./LengthField";
import { LayerField, MaterialFields } from "./MaterialFields";
import { PREVIEW_WIDTH, SolidPreview, usePicture } from "./SolidPreview";
import { useEscape } from "./useEscape";

const KINDS: Record<PartKind, string> = {
  sheet: "Board, insulation or membrane",
  panels: "Panels with joints",
  ribs: "Ribbed metal",
  bars: "Studs, girts or channels",
  clips: "Clips",
  gap: "Air gap",
};
const SHAPES = { c: "C stud", z: "Z girt", hat: "Hat channel", angle: "Angle", channel: "U channel", tube: "Tube", flat: "Solid" };
const LABELS: Record<string, string> = {
  w: "Width",
  h: "Height",
  joint: "Joint",
  face: "Sheet",
  lip: "Folded edge",
  screws: "Screws every",
  pitch: "Rib spacing",
  spacing: "Spacing",
  size: "Face width",
  gauge: "Metal",
  offset: "First one at",
  rows: "Rows every",
};
/** Fields that work differently when left out, so they can be switched off. */
const OPTIONAL: Partial<Record<PartKind, { key: string; label: string; start: number }[]>> = {
  panels: [
    { key: "w", label: "Set width", start: 24 * 25.4 },
    { key: "h", label: "Set height", start: 24 * 25.4 },
    { key: "face", label: "Edges folded back", start: 4 },
    { key: "screws", label: "Screws", start: 16 * 25.4 },
  ],
};
const LENGTHS: Record<PartKind, string[]> = { sheet: [], panels: ["joint"], ribs: ["pitch"], bars: ["spacing", "size", "gauge", "offset"], clips: ["w", "h", "spacing", "rows"], gap: [] };

const IN = 25.4;
const STARTERS: Record<PartKind, WallPart> = {
  sheet: { kind: "sheet", name: "board", thickness: IN / 2, material: "sheathing" },
  panels: { kind: "panels", name: "panels", thickness: IN / 2, material: "painted-metal" },
  ribs: { kind: "ribs", name: "ribbed panel", thickness: 0.875 * IN, material: "painted-metal" },
  bars: { kind: "bars", name: "studs", thickness: 3.625 * IN, shape: "c", material: "brushed-metal" },
  clips: { kind: "clips", name: "clips", thickness: IN / 2, material: "brushed-metal" },
  gap: { kind: "gap", name: "air gap", thickness: IN },
};
const colorOf = (l: WallPart) => l.color ?? materialById(l.material)?.color ?? DEFAULT_SOLID_COLOR;

export function WallViewDialog({ view, onClose, onPieces }: { view: FoundView | null; onClose(): void; /** Opens the wall as loose pieces instead. */ onPieces(recipe: SolidsRecipe): void }) {
  useEscape(onClose);
  const units = useDocumentStore((s) => s.doc.units);
  const [wall, setWall] = useState<WallBuild>(() => view?.recipe.wall ?? WALL_PRESETS[0].wall);
  const [look, setLook] = useState<{ view: ViewSpec; edgeColor?: string }>(() => (view ? { view: view.recipe.view, edgeColor: view.recipe.edgeColor } : { view: { ...PERSPECTIVE_VIEWS["perspective-right"] } }));
  const [at, setAt] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(savedWalls);
  const [from, setFrom] = useState("");
  const [notes, setNotes] = useState(!view);

  const built = useMemo(() => {
    try {
      const { solids, from: owner } = wallSolids(wall, sideOf(look.view));
      const recipe: SolidsRecipe = { solids, view: look.view, ...(look.edgeColor ? { edgeColor: look.edgeColor } : {}), wall };
      return { recipe, owner };
    } catch (e) {
      return { problem: (e as Error).message, recipe: { solids: [], view: look.view, wall } as SolidsRecipe, owner: [] as number[] };
    }
  }, [wall, look]);
  const picture = usePicture(built.recipe);
  const error = built.problem ?? picture.error;
  const part = wall.layers[at] as WallPart | undefined;
  const place = placeParts(wall, sideOf(look.view))[at];

  const tryWall = (next: unknown) => {
    try {
      setWall(readWall(next));
      setProblem(null);
      return true;
    } catch (e) {
      setProblem((e as Error).message);
      return false;
    }
  };
  /** Changes the chosen layer, unless it would no longer make sense. undefined takes a field off. */
  const change = (fields: Record<string, unknown>) => {
    try {
      const next = readPart(Object.fromEntries(Object.entries({ ...part, ...fields }).filter(([, v]) => v !== undefined)));
      tryWall({ ...wall, layers: wall.layers.map((l, i) => (i === at ? next : l)) });
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  const move = (by: number) => {
    const layers = [...wall.layers];
    layers.splice(at + by, 0, ...layers.splice(at, 1));
    if (tryWall({ ...wall, layers })) setAt(at + by);
  };
  const ok = () => {
    const cam = viewportRef.current?.currentView();
    if (applySolidView(view, built.recipe, { x: cam?.cx ?? 0, y: cam?.cy ?? 0 }, notes)) onClose();
  };
  const start = (id: string) => {
    const w = wallByName(id);
    if (!w) return;
    setFrom(id);
    setWall(w.wall);
    setAt(0);
    setProblem(null);
  };
  const save = async () => {
    const name = (await askText("Save this wall as", saved.find((w) => w.id === from)?.name ?? ""))?.trim();
    if (!name) return;
    if (saved.some((w) => w.name === name) && !(await askConfirm(`Replace the saved wall "${name}"?`))) return;
    if (!saveWall(name, wall)) return postNotice("The wall couldn't be saved: there is no room left in this browser's storage.", "error");
    setSaved(savedWalls());
    setFrom(`saved:${name}`);
  };
  const forget = async () => {
    const w = saved.find((x) => x.id === from);
    if (!w || !(await askConfirm(`Delete the saved wall "${w.name}"? Walls already drawn stay as they are.`))) return;
    forgetWall(w.name);
    setSaved(savedWalls());
    setFrom("");
  };

  const fields = part as unknown as Record<string, number | undefined>;
  const fallback = part && (PART_DEFAULTS as Record<string, Record<string, number>>)[part.kind];
  const length = (k: string, value: number, onChange: (v: number) => void, label = LABELS[k]) => (
    <span key={k} className="flex items-center justify-between gap-1">
      {label}
      <span aria-label={label}>
        <LengthField width={78} value={value} onChange={onChange} />
      </span>
    </span>
  );

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="3D Wall" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex gap-4 p-4 text-[12px]">
          <div className="flex flex-col gap-2" style={{ width: PREVIEW_WIDTH }}>
            <b>{view ? "Change 3D Wall" : "New 3D Wall"}</b>
            <SolidPreview recipe={built.recipe} pic={picture.pic} error={error} chosen={(solid) => picture.pic !== undefined && built.owner[picture.pic.piece[solid]] === at} hint="Drag the picture to walk around it. The red outline is the chosen layer." onView={(v) => setLook((l) => ({ ...l, view: v }))} onEdge={(edgeColor) => setLook((l) => ({ ...l, edgeColor }))} />
            <div className="flex items-center justify-between gap-2">
              {length("width", wall.width, (width) => tryWall({ ...wall, width }), "Wall width")}
              {length("height", wall.height, (height) => tryWall({ ...wall, height }), "Wall height")}
            </div>
            <div className="flex items-center justify-between gap-2">
              {length("step", wall.step ?? Math.min(wall.width, wall.height) / 14, (step) => tryWall({ ...wall, step }), "Step back")}
              <span>Total thickness {formatLength(wallThickness(wall), units)}</span>
            </div>
            <label className="flex items-center gap-1">
              <input type="checkbox" aria-label="Callouts and dimensions" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
              {view ? "Add the callouts and dimensions it doesn't have yet" : "Add callouts and dimensions"}
            </label>
            <button className="mac-btn self-start" disabled={!!error} onClick={() => onPieces(built.recipe)}>
              Edit as Loose Pieces…
            </button>
          </div>

          <div className="flex w-[330px] flex-col gap-2">
            <div className="flex items-center gap-2">
              <select className="mac-field min-w-0 flex-1" aria-label="Start from" value={from} onChange={(e) => start(e.target.value)}>
                <option value="">Start from…</option>
                {WALL_PRESETS.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
                {saved.length > 0 && (
                  <optgroup label="Saved">
                    {saved.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <button className="mac-btn" onClick={() => void save()}>
                Save…
              </button>
              {from.startsWith("saved:") && (
                <button className="mac-btn" onClick={() => void forget()}>
                  Delete
                </button>
              )}
            </div>
            <div className="flex items-center justify-between">
              <b>Layers, outside to inside</b>
              <select
                className="mac-field w-[120px]"
                aria-label="Add a layer"
                value=""
                disabled={wall.layers.length >= MAX_WALL_LAYERS}
                onChange={(e) => {
                  const kind = e.target.value as PartKind;
                  if (!kind) return;
                  // Goes behind the chosen layer.
                  const layers = [...wall.layers];
                  layers.splice(at + 1, 0, STARTERS[kind]);
                  if (tryWall({ ...wall, layers })) setAt(at + 1);
                }}
              >
                <option value="">Add…</option>
                {(Object.keys(KINDS) as PartKind[]).map((k) => (
                  <option key={k} value={k}>
                    {KINDS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="h-[124px] overflow-auto border border-black" role="listbox" aria-label="Layers">
              {wall.layers.map((l, i) => (
                <button key={i} role="option" aria-selected={i === at} className="flex w-full items-center gap-2 px-2 py-[1px] text-left" style={{ ...(i === at ? { background: "#000", color: "#fff" } : {}), ...(l.within ? { paddingLeft: 24 } : {}) }} onClick={() => (setAt(i), setProblem(null))}>
                  <span className="inline-block h-[10px] w-[10px] border border-black" style={{ background: l.kind === "gap" ? "#fff" : colorOf(l) }} />
                  <span className="min-w-0 flex-1 truncate">{l.name ?? KINDS[l.kind]}</span>
                  <span>{l.within ? "" : formatLength(l.thickness!, units)}</span>
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <button className="mac-btn" aria-label="Move outwards" disabled={at === 0} onClick={() => move(-1)}>
                ▲
              </button>
              <button className="mac-btn" aria-label="Move inwards" disabled={at >= wall.layers.length - 1} onClick={() => move(1)}>
                ▼
              </button>
              <button
                className="mac-btn"
                disabled={wall.layers.length < 2}
                onClick={() => {
                  if (tryWall({ ...wall, layers: wall.layers.filter((_, i) => i !== at) })) setAt(Math.max(0, at - 1));
                }}
              >
                Remove Layer
              </button>
            </div>
            {part && (
              // A fresh set of fields for each layer, so half-typed text never lands on another one.
              <div key={at} className="flex flex-col gap-2">
                <div className="flex gap-2">
                  <input
                    className="mac-field min-w-0 flex-1"
                    aria-label="Name"
                    placeholder={KINDS[part.kind]}
                    defaultValue={part.name ?? ""}
                    onBlur={(e) => change({ name: e.target.value.trim() || undefined })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                  />
                  {part.kind !== "gap" && <input type="color" aria-label="Colour" value={colorOf(part)} onChange={(e) => change({ color: e.target.value })} />}
                </div>
                {part.kind !== "gap" && (
                  <textarea
                    className="mac-field h-[34px] resize-none"
                    aria-label="Callout"
                    title="What its callout says. {thickness} becomes the thickness of the layer."
                    placeholder={part.name ? `Callout: ${part.name.toUpperCase()}` : "Callout (give the layer a name first)"}
                    defaultValue={part.note ?? ""}
                    onBlur={(e) => change({ note: e.target.value.trim() || undefined })}
                  />
                )}
                {part.kind !== "gap" && <MaterialFields value={part} onChange={(f) => change({ ...f })} />}
                {at > 0 && part.kind !== "gap" && (
                  <label className="flex items-center gap-1">
                    <input type="checkbox" aria-label="Inside the layer before it" checked={!!part.within} onChange={(e) => change(e.target.checked ? { within: true, thickness: undefined } : { within: undefined, thickness: place.y1 - place.y0 })} />
                    Inside the layer before it, like girts in insulation
                  </label>
                )}
                {part.kind === "bars" && (
                  <div className="flex items-center justify-between gap-2">
                    <select className="mac-field w-[112px]" aria-label="Shape" value={part.shape ?? "c"} onChange={(e) => change({ shape: e.target.value })}>
                      {Object.entries(SHAPES).map(([k, name]) => (
                        <option key={k} value={k}>
                          {name}
                        </option>
                      ))}
                    </select>
                    <select className="mac-field w-[112px]" aria-label="Runs" value={part.runs ?? "up"} onChange={(e) => change({ runs: e.target.value })}>
                      <option value="up">Upright</option>
                      <option value="across">Level</option>
                    </select>
                  </div>
                )}
                {part.kind === "ribs" && (
                  <select className="mac-field w-[150px]" aria-label="Runs" value={part.runs ?? "across"} onChange={(e) => change({ runs: e.target.value })}>
                    <option value="across">Level ribs</option>
                    <option value="up">Upright ribs</option>
                  </select>
                )}
                <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                  {length("thickness", place.y1 - place.y0, (thickness) => change({ thickness }), "Thickness")}
                  {LENGTHS[part.kind].map((k) => length(k, fields[k] ?? fallback?.[k] ?? 0, (v) => change({ [k]: v })))}
                  {part.kind === "panels" && part.face !== undefined && length("lip", part.lip ?? Math.max(part.face * 2, (place.y1 - place.y0) / 2), (lip) => change({ lip }))}
                </div>
                {(OPTIONAL[part.kind] ?? []).map(({ key, label, start: value }) => (
                  <div key={key} className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1">
                      <input type="checkbox" aria-label={label} checked={fields[key] !== undefined} onChange={(e) => change({ [key]: e.target.checked ? value : undefined, ...(key === "face" && !e.target.checked ? { lip: undefined } : {}) })} />
                      {label}
                    </label>
                    {fields[key] !== undefined && length(key, fields[key]!, (v) => change({ [key]: v }))}
                  </div>
                ))}
                {part.kind === "sheet" && (
                  <label className="flex items-center gap-1">
                    <input type="checkbox" aria-label="Wavy top edge" checked={part.edge === "wavy"} onChange={(e) => change({ edge: e.target.checked ? "wavy" : undefined })} />
                    Wavy top edge
                  </label>
                )}
                {part.kind !== "gap" && (
                  <>
                    <div className="flex items-center justify-between">
                      Cut back from the edges of the wall
                      {part.cut && (
                        <button className="mac-btn" onClick={() => change({ cut: undefined })}>
                          Automatic
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                      {length("top", wall.height - place.z1, (v) => change({ cut: { ...part.cut, top: v } }), "Top")}
                      {length("bottom", place.z0, (v) => change({ cut: { ...part.cut, bottom: v } }), "Bottom")}
                      {length("left", place.x0, (v) => change({ cut: { ...part.cut, left: v } }), "Left")}
                      {length("right", wall.width - place.x1, (v) => change({ cut: { ...part.cut, right: v } }), "Right")}
                    </div>
                    <LayerField value={part.layer} onChange={(layer) => change({ layer })} />
                  </>
                )}
              </div>
            )}
            <p role="alert" className="min-h-[16px] text-[#b00018]">
              {problem}
            </p>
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
