// The picture of a 3D view in a window, with the controls for where it is seen from. Drag it to walk around.
import { type PointerEvent as ReactPointerEvent, useDeferredValue, useMemo, useRef } from "react";
import { SvgPaints } from "../io/svgPaint";
import { materialById } from "../kernel/materials";
import { DEFAULT_EDGE_COLOR, type RecipePicture, type SolidsRecipe, pictureOf } from "../kernel/solidItems";
import { MAX_PERSPECTIVE, type OrbitView, PERSPECTIVE_VIEWS, SOLID_VIEWS, type SolidView, type ViewSpec } from "../kernel/solidViews";
import { recipeProblem } from "../state/solidViewEdit";
import { pictureBox } from "../state/solidViews";
import { LengthField } from "./LengthField";

const VIEW_LABELS: Record<SolidView, string> = {
  "iso-right": "Isometric, right side",
  "iso-left": "Isometric, left side",
  "front-right": "Front and right side",
  "front-left": "Front and left side",
};
export const PREVIEW_WIDTH = 420;
const W = PREVIEW_WIDTH;
const H = 340;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const around = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

export interface Picture {
  pic?: RecipePicture;
  error?: string;
}

/** The picture of a view, or why there is none. */
export function usePicture(current: SolidsRecipe): Picture {
  // A big view takes a moment: while it is dragged, frames the hand has already passed are skipped.
  const recipe = useDeferredValue(current);
  return useMemo<Picture>(() => {
    try {
      const wrong = recipeProblem(recipe);
      if (wrong) return { error: wrong };
      const p = pictureOf(recipe);
      return p.areas.length ? { pic: p } : { error: "Nothing of these pieces can be seen." };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [recipe]);
}

interface Props extends Picture {
  recipe: SolidsRecipe;
  /** Solids to outline in red. */
  chosen(solid: number): boolean;
  hint: string;
  onView(v: ViewSpec): void;
  onEdge(color: string): void;
}

export function SolidPreview({ recipe, pic, error, chosen, hint, onView, onEdge }: Props) {
  const drag = useRef<{ x: number; y: number; from: OrbitView } | null>(null);
  const orbit = typeof recipe.view === "string" ? null : recipe.view;
  const box = pic && pictureBox(pic);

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
    onView({ ...d.from, turn: Math.round(around(d.from.turn - (e.clientX - d.x) / 3)), tilt: Math.round(clamp(d.from.tilt + (e.clientY - d.y) / 3, -90, 90)) });
  };
  const onUp = () => {
    drag.current = null;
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

  return (
    <>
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
      {/* One element each, so a texture that is there already isn't read again for every frame. */}
        {paints.defs.map((d, i) => (
          <defs key={/^<pattern id="([^"]*)" patternUnits/.exec(d)?.[1] ?? i} dangerouslySetInnerHTML={{ __html: d }} />
        ))}
      {pic?.areas.map((r, i) => <path key={i} d={path(r)} fill={r.color} fillRule="evenodd" stroke={r.color} strokeWidth={0.4} />)}
      {pic?.areas.map((r, i) => looks?.[i] && <path key={`m${i}`} d={path(r)} fill={looks[i]!} fillRule="evenodd" />)}
      {pic?.edges.map((r, i) => {
        const red = chosen(r.solid);
        return <path key={`e${i}`} d={path(r)} fill="none" stroke={red ? "#d6001c" : (recipe.edgeColor ?? DEFAULT_EDGE_COLOR)} strokeWidth={red ? 1.4 : 0.8} />;
      })}
      {error && (
        <text x={W / 2} y={H / 2} textAnchor="middle" fontSize={12}>
          {error}
        </text>
      )}
    </svg>
    <p className="text-[11px] text-[#444]">{hint}</p>
    <label className="flex items-center justify-between gap-2">
      Seen from
      <select className="mac-field w-[230px]" aria-label="Seen from" value={orbit ? "free" : String(recipe.view)} onChange={(e) => onView(e.target.value === "free" ? { ...PERSPECTIVE_VIEWS["perspective-right"] } : (e.target.value as SolidView))}>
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
        <LengthField kind="number" label="Turn" width={44} min={-180} max={180} value={orbit.turn} onChange={(turn) => onView({ ...orbit, turn })} />
        <LengthField kind="number" label="Look down" width={44} min={-90} max={90} value={orbit.tilt} onChange={(tilt) => onView({ ...orbit, tilt })} />
        <label className="flex items-center gap-1">
          Perspective
          <input type="range" aria-label="Perspective" min={0} max={MAX_PERSPECTIVE} step={5} style={{ width: 100 }} value={orbit.perspective} onChange={(e) => onView({ ...orbit, perspective: Number(e.target.value) })} />
        </label>
      </div>
    )}
    <label className="flex items-center justify-between gap-2">
      Edge colour
      <input type="color" aria-label="Edge colour" value={recipe.edgeColor ?? DEFAULT_EDGE_COLOR} onChange={(e) => onEdge(e.target.value)} />
    </label>
    </>
  );
}
