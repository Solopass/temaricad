// Arrange ▸ Folded Panel Drawing: the shop drawing of one panel as it is cut (draw.foldedPanel), from sizes that are typed in
// or from a panel on the drawing. The picture beside the fields is what will be drawn. What is left empty is not guessed: it
// stands in red on the drawing.
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { execute } from "../api/commands";
import { Session } from "../api/session";
import { viewportRef } from "../canvas/controller";
import { CLASSIC, drawEntities } from "../canvas/render";
import { MAX_FOLD, SECOND, SIDES } from "../kernel/cutFixes";
import { dimStyleOf } from "../kernel/dimensions";
import { fixingDefaults } from "../kernel/fixings";
import { isImperial, sizeText } from "../kernel/panels";
import { entityBBox } from "../kernel/prims";
import type { CadDocument, Entity, Id } from "../kernel/types";
import type { Side } from "../io/cutFiles";
import { MM_PER } from "../kernel/units";
import { exportCuttingFiles } from "../state/fileCommands";
import { flatPieces } from "../state/flatPiece";
import { postNotice } from "../state/notices";
import { MAX_HOLE } from "../state/panelHoles";
import { drawnParts } from "../state/panelParts";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { SizeField, badSize } from "./SizeField";
import { useEscape } from "./useEscape";

type Size = number | null;
type Sides = Partial<Record<(typeof SIDES)[number], number>>;
interface Notch { at: string; width: Size; height: Size; from: Size }
interface Opening { x: Size; y: Size; width: Size; height: Size }
interface Hole { x: Size; y: Size; d: Size; fixed: boolean }
const PLACES: [string, string][] = [["top-left", "Corner, top left"], ["top-right", "Corner, top right"], ["bottom-left", "Corner, bottom left"], ["bottom-right", "Corner, bottom right"], ["left", "Left side"], ["right", "Right side"], ["top", "Top side"], ["bottom", "Bottom side"]];
const plain = (mark: string) => mark.toUpperCase().replace(/[\s.-]/g, "");
const mm = (v: number) => (v ? `${+v.toFixed(3)}mm` : 0);
const [W, H] = [520, 440];

/** What a command says about its arguments, in the words of this window. */
const inWords = (s: string) =>
  s.replace(/^"second(?:Left|Right|Top|Bottom)?" needs .*/, "An edge that folds a second time folds a first time too: type what each of them adds up to the second fold.").replace(/"(notches|openings|holes)\[(\d+)\](?:\.(\w+))?"/g, (_, k: string, i: string, f?: string) => `${{ notches: "Notch", openings: "Window", holes: "Hole" }[k]} ${Number(i) + 1}${f ? ` (${{ from: "how far", d: "width", at: "where" }[f] ?? f})` : ""}`).replace(/"(\w+)" must/g, (_, k: string) => `${k[0].toUpperCase()}${k.slice(1)} must`);

interface Drawn { doc: CadDocument; ids: Id[]; session: Session; missing: string[]; flat: string; warnings: string[] }

export function FoldedPanelDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const units = isImperial(doc.units) ? "in" : "mm";
  const [marks, flats] = useMemo(() => {
    const { ctx } = useDocumentStore.getState().index;
    return [drawnParts(doc, ctx).groups.map((g) => g.mark), new Set(flatPieces(doc, ctx).flatMap((f) => (f.mark ? [plain(f.mark)] : [])))];
  }, [doc]);
  const [source, setSource] = useState<"typed" | "drawing">("typed");
  const [mark, setMark] = useState("");
  const [count, setCount] = useState("");
  const [width, setWidth] = useState<Size>(null);
  const [height, setHeight] = useState<Size>(null);
  const [fold, setFold] = useState<Size>(null);
  const [sides, setSides] = useState<Sides>({});
  const [second, setSecond] = useState<Size>(null);
  const [seconds, setSeconds] = useState<Sides>({});
  const [notches, setNotches] = useState<Notch[]>([]);
  const [openings, setOpenings] = useState<Opening[]>([]);
  const [holes, setHoles] = useState<Hole[]>([]);
  const [notchFold, setNotchFold] = useState<Size>(null);
  const [bend, setBend] = useState<Size>(null);
  const [clearance, setClearance] = useState<Size>(null);
  const [cutSide, setCutSide] = useState<"auto" | Side>("auto");
  const [cornerHole, setCornerHole] = useState<Size>(null);
  const [clipHole, setClipHole] = useState<Size>(null);
  const [clipSpacing, setClipSpacing] = useState<Size>(null);
  const [clipCorner, setClipCorner] = useState<Size>(null);
  const clipDefaults = { spacing: fixingDefaults(doc.units).spacing, corner: units === "in" ? 2 * MM_PER.in : 50 };
  const [problem, setProblem] = useState("");
  const typed = source === "typed";
  const again = !!mark.trim() && flats.has(plain(mark));

  /** The arguments of draw.foldedPanel, or what is still missing. */
  const asked = useMemo((): { args: Record<string, unknown> } | { wait: string } => {
    const args: Record<string, unknown> = {};
    if (mark.trim()) args.panel = mark.trim();
    if (typed) {
      if (width === null || height === null) return { wait: "Type the width and the height of the visible face." };
      Object.assign(args, { width: mm(width), height: mm(height) });
      const cut = notches.findIndex((q) => q.width === null || q.height === null);
      if (cut >= 0) return { wait: `Type both sizes of notch ${cut + 1}.` };
      const gap = openings.findIndex((q) => [q.x, q.y, q.width, q.height].some((v) => v === null));
      if (gap >= 0) return { wait: `Type all four sizes of window ${gap + 1}.` };
      if (notches.length) args.notches = notches.map((q) => ({ at: q.at, width: mm(q.width!), height: mm(q.height!), ...(q.at.includes("-") ? {} : { from: q.from === null ? "middle" : mm(q.from) }) }));
      if (openings.length) args.openings = openings.map((q) => ({ x: mm(q.x!), y: mm(q.y!), width: mm(q.width!), height: mm(q.height!) }));
    } else if (!mark) return { wait: "Choose a panel of the drawing." };
    const hole = holes.findIndex((q) => q.x === null || q.y === null || q.d === null);
    if (hole >= 0) return { wait: `Type all three sizes of hole ${hole + 1}.` };
    if (holes.length) args.holes = holes.map((q) => ({ x: mm(q.x!), y: mm(q.y!), d: mm(q.d!), ...(q.fixed ? { fixed: true } : {}) }));
    if (count.trim()) {
      const k = Number(count);
      if (!Number.isInteger(k) || k < 1 || k > 100_000) return { wait: "How many to cut must be a whole number, like 4." };
      args.quantity = k;
    }
    if (fold !== null) args.fold = mm(fold);
    for (const k of SIDES) if (sides[k] !== undefined) args[k] = mm(sides[k]!);
    if (second !== null) args.second = mm(second);
    for (const k of SIDES) if (seconds[k] !== undefined) args[SECOND[k]] = mm(seconds[k]!);
    if (notchFold !== null) args.notchFold = mm(notchFold);
    if (bend !== null) args.bend = mm(bend);
    if (clearance !== null) args.clearance = mm(clearance);
    return { args };
  }, [typed, mark, count, width, height, fold, sides, second, seconds, notches, openings, holes, notchFold, bend, clearance]);

  // On a large drawing the picture takes a moment, and typing must not wait for it.
  const shown = useDeferredValue(asked);
  /** The same command on a drawing of its own, for the picture. */
  const drawn = useMemo((): Drawn | { why: string } => {
    if ("wait" in shown) return { why: shown.wait };
    const s = new Session(typed ? { ...doc, entities: [], symbols: [], underlay: undefined, layers: doc.layers.map((l) => ({ ...l, locked: false })) } : doc);
    const r = execute(s, "draw.foldedPanel", { ...shown.args, ...(typed ? {} : { replace: true }) });
    if (!r.ok) return { why: inWords(r.error.message) };
    const d = r.data as { created: Id[]; notGiven?: string[]; flat: { text: string }; warnings?: string[] };
    return { doc: s.doc, session: s, ids: d.created, missing: d.notGiven ?? [], flat: d.flat.text, warnings: d.warnings ?? [] };
  }, [shown, typed, doc]);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const sharp = window.devicePixelRatio || 1;
    canvas.current!.width = W * sharp;
    canvas.current!.height = H * sharp;
    ctx.scale(sharp, sharp);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
    if ("why" in drawn) return;
    const some = new Set(drawn.ids);
    const symbols = drawn.session.index.ctx ?? {};
    const shapes = drawn.doc.entities.filter((e: Entity) => some.has(e.id));
    const boxes = shapes.flatMap((e) => entityBBox(e, symbols) ?? []);
    if (!boxes.length) return;
    const [x0, y0, x1, y1] = [Math.min(...boxes.map((b) => b.minX)), Math.min(...boxes.map((b) => b.minY)), Math.max(...boxes.map((b) => b.maxX)), Math.max(...boxes.map((b) => b.maxY))];
    drawEntities(ctx, shapes, { cam: { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, zoom: Math.min(W / (x1 - x0), H / (y1 - y0)) * 0.95, width: W, height: H }, theme: CLASSIC, layers: new Map(drawn.doc.layers.map((l) => [l.id, l])), symbols, showWeights: true, dimStyle: dimStyleOf(drawn.doc), units: drawn.doc.units, hideLocks: true });
  }, [drawn]);

  const draw = (files: boolean) => {
    if ("wait" in asked) return;
    const wrong = badSize();
    if (wrong) return setProblem(wrong);
    setProblem("");
    const r = execute(storeSession, "draw.foldedPanel", { ...asked.args, ...(again ? { replace: true } : {}) });
    if (!r.ok) return setProblem(inWords(r.error.message));
    const d = r.data as { created: Id[]; notGiven?: string[] };
    onClose();
    viewportRef.current?.showPlace(d.created);
    if (files) return void exportCuttingFiles({ ...(cutSide === "auto" ? {} : { side: cutSide }), ...(cornerHole !== null ? { hole: cornerHole } : {}), ...(clipHole !== null ? { clips: { d: clipHole, spacing: clipSpacing ?? clipDefaults.spacing, corner: clipCorner ?? clipDefaults.corner } } : {}) });
    postNotice(`The drawing is made.${d.notGiven?.length ? ` Nobody gave: ${d.notGiven.join(", ")}. It stands in red on the drawing.` : ""} File \u25b8 Export Panel Cutting Files makes the file for the shop.`);
  };
  const size = (label: string, value: Size, onChange: (v: Size) => void, more: Partial<Parameters<typeof SizeField>[0]> = {}) => <SizeField label={label} value={value} units={units} onChange={onChange} width={60} {...more} />;
  /** A list of cut-outs, a row each. */
  const rows = <T,>(list: T[], set: (l: T[]) => void, one: string, cells: (q: T, put: (p: Partial<T>) => void, i: number) => React.ReactNode, fresh: T, hint: string) => (
    <div className="flex flex-col gap-1">
      {list.map((q, i) => (
        <span key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <b className="w-[54px]">{one} {i + 1}</b>
          {cells(q, (p) => set(list.map((x, k) => (k === i ? { ...x, ...p } : x))), i)}
          <button className="mac-btn px-1" aria-label={`Remove ${one.toLowerCase()} ${i + 1}`} onClick={() => set(list.filter((_, k) => k !== i))}>{"\u00d7"}</button>
        </span>
      ))}
      <span className="flex items-center gap-2"><button className="mac-btn px-2" onClick={() => set([...list, fresh])}>Add a {one}</button>{list.length > 0 && <span className="text-[11px] text-[#444]">{hint}</span>}</span>
    </div>
  );
  const why = "why" in drawn ? drawn.why : "";
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Folded Panel Drawing" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]">
          <b>Folded Panel Drawing</b>
          <p className="max-w-[960px]">The drawing that a shop cuts one panel from: the flat piece with its corners cut out, the lines to fold along, and all sizes. Leave empty what nobody told you. It is not guessed, and stands in red on the drawing.</p>
          <div className="flex gap-3">
            <div className="flex w-[430px] flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0" style={{ maxHeight: Math.max(H + 40, window.innerHeight - 220) }}>
              {marks.length > 0 && (
                <span className="flex items-center gap-3">
                  <label className="flex items-center gap-1"><input type="radio" name="panel-source" checked={typed} onChange={() => { setSource("typed"); setMark(""); }} />Type its size</label>
                  <label className="flex items-center gap-1"><input type="radio" name="panel-source" aria-label="A panel on the drawing" checked={!typed} onChange={() => { setSource("drawing"); setMark(marks[0]); }} />A panel on the drawing</label>
                  {!typed && <select className="mac-field" aria-label="Panel" value={mark} onChange={(e) => setMark(e.target.value)}>{marks.map((m) => <option key={m}>{m}</option>)}</select>}
                </span>
              )}
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {typed && <label className="flex items-center gap-1">Panel number <input className="mac-field w-[70px]" aria-label="Panel number" value={mark} placeholder="P-3" maxLength={40} onChange={(e) => setMark(e.target.value)} /></label>}
                <label className="flex items-center gap-1" title={typed ? undefined : "Empty: as many as are on the drawing"}>How many to cut <input className="mac-field w-[50px]" aria-label="How many to cut" value={count} placeholder={typed ? "" : "all"} onChange={(e) => setCount(e.target.value)} /></label>
              </span>
              {typed && (
                <div className="flex flex-col gap-1">
                  <b>Visible face, without the folded edges</b>
                  <span className="flex gap-3">{size("Width", width, setWidth, { needed: true, min: 1 })}{size("Height", height, setHeight, { needed: true, min: 1 })}</span>
                </div>
              )}
              <div className="flex flex-col gap-1">
                <b>Folded edges: what each one adds</b>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {size("Every side", fold, setFold, { max: MAX_FOLD, width: 44, empty: typed ? "" : "as known", hint: "0 when the edges don't fold back" })}
                  {SIDES.map((k) => <span key={k}>{size(k[0].toUpperCase() + k.slice(1), sides[k] ?? null, (v) => { const { [k]: _old, ...rest } = sides; setSides(v === null ? rest : { ...rest, [k]: v }); }, { max: MAX_FOLD, width: 38 })}</span>)}
                </span>
                <span className="text-[11px] text-[#444]">A single side goes before "every side". Type 0 where nothing folds.</span>
                <span>If they fold a second time, inward behind the face, what that adds:</span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {size("Second fold", second, setSecond, { max: MAX_FOLD, width: 44, empty: typed ? "none" : "as known", hint: "On every side that folds" })}
                  {SIDES.map((k) => <span key={k}>{size(k[0].toUpperCase() + k.slice(1), seconds[k] ?? null, (v) => { const { [k]: _old, ...rest } = seconds; setSeconds(v === null ? rest : { ...rest, [k]: v }); }, { max: MAX_FOLD, width: 38, name: `Second fold ${k}` })}</span>)}
                </span>
              </div>
              {typed && rows<Notch>(notches, setNotches, "Notch", (q, put, i) => (
                <>
                  <select className="mac-field" aria-label={`Where notch ${i + 1} is`} value={q.at} onChange={(e) => put({ at: e.target.value })}>{PLACES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                  {size(`Notch ${i + 1} width`, q.width, (v) => put({ width: v }), { bare: true, empty: "width", needed: true })}{"\u00d7"}
                  {size(`Notch ${i + 1} height`, q.height, (v) => put({ height: v }), { bare: true, empty: "height", needed: true })}
                  {!q.at.includes("-") && size(q.at === "top" || q.at === "bottom" ? "from left edge" : "from bottom edge", q.from, (v) => put({ from: v }), { empty: "middle" })}
                </>
              ), { at: "top-right", width: null, height: null, from: null }, "A piece cut out of a corner or a side of the face.")}
              {typed && rows<Opening>(openings, setOpenings, "Window", (q, put, i) => (
                <>
                  {size(`Window ${i + 1} width`, q.width, (v) => put({ width: v }), { bare: true, empty: "width", needed: true })}{"\u00d7"}
                  {size(`Window ${i + 1} height`, q.height, (v) => put({ height: v }), { bare: true, empty: "height", needed: true })}
                  {size("from left", q.x, (v) => put({ x: v }), { needed: true, width: 52 })}
                  {size("from bottom", q.y, (v) => put({ y: v }), { needed: true, width: 52 })}
                </>
              ), { x: null, y: null, width: null, height: null }, "From the edges of the visible face.")}
              {rows<Hole>(holes, setHoles, "Hole", (q, put, i) => (
                <>
                  {size("from left", q.x, (v) => put({ x: v }), { needed: true, width: 52 })}
                  {size("from bottom", q.y, (v) => put({ y: v }), { needed: true, width: 52 })}
                  {size("width", q.d, (v) => put({ d: v }), { needed: true, width: 52, min: 1, max: MAX_HOLE })}
                  <label className="flex items-center gap-1" title="The one hole that holds the panel in place"><input type="checkbox" aria-label={`Hole ${i + 1} is fixed`} checked={q.fixed} onChange={(e) => put({ fixed: e.target.checked })} />fixed</label>
                </>
              ), { x: null, y: null, d: null, fixed: false }, "To the middle of the hole, from the edges of the visible face.")}
              <details>
                <summary className="cursor-pointer">What the shop may tell you</summary>
                <span className="flex flex-col items-start gap-1 pt-1">
                  {(notches.length > 0 || openings.length > 0 || !typed) && size("Folded edge inside notches and windows", notchFold, setNotchFold, { max: MAX_FOLD })}
                  {size("What one fold takes off", bend, setBend, { max: 50, hint: "Moves the fold lines inside by half of it" })}
                  {size("Gap of the folded edges at the corners", clearance, setClearance, { max: 50, empty: units === "in" ? '5/32"' : "4 mm", hint: "0: plain square corners" })}
                  <label className="flex items-center gap-1">
                    Cut from side
                    <select className="mac-field" aria-label="Cut from side" value={cutSide} onChange={(e) => setCutSide(e.target.value as "auto" | Side)}>
                      <option value="auto">Automatic (back if folded)</option>
                      <option value="back">Back</option>
                      <option value="face">Finished face</option>
                    </select>
                  </label>
                  {size("Inside-corner hole diameter", cornerHole, setCornerHole, { max: 50, min: 0.5, empty: units === "in" ? '1/4"' : "6 mm", hint: "Drilled in inside corners when cutting files are exported" })}
                  {size("Clip hole diameter", clipHole, setClipHole, { max: 50, min: 0.5, empty: "none", hint: "Holes for mounting clips in the folded edges, in the cutting file" })}
                  {clipHole !== null && (
                    <>
                      {size("Clip holes at most this far apart", clipSpacing, setClipSpacing, { min: 25, max: 3000, empty: sizeText(clipDefaults.spacing, doc.units) })}
                      {size("Clip holes from each end of an edge", clipCorner, setClipCorner, { min: 5, max: 1000, empty: sizeText(clipDefaults.corner, doc.units) })}
                      <span className="text-[11px] text-[#444]">A starting rule, not an engineered fastening: an engineer has to agree before anyone drills.</span>
                    </>
                  )}
                </span>
              </details>
            </div>
            <div className="flex w-[520px] flex-col gap-1">
              <canvas ref={canvas} aria-label="What will be drawn" className="border border-black" style={{ width: W, height: H }} />
              <span role="status">
                {why ? <b>{why}</b> : "flat" in drawn && <>Flat piece: <b>{drawn.flat}</b>.{drawn.missing.length > 0 && <span style={{ color: "#d6001c" }}> Not given: {drawn.missing.join(", ")}.</span>}{drawn.warnings.map((q, i) => <span key={i} style={{ color: "#d6001c" }}> {q}</span>)}</>}
              </span>
              {again && <span>The drawing of {mark.trim()} that is there now is replaced.</span>}
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            {problem && <p role="alert" className="flex-1 text-[#b00018]">{problem}</p>}
            <button className="mac-btn" onClick={onClose}>Cancel</button>
            <button className="mac-btn" disabled={!!why} title="Draws it and makes the ZIP for the shop, with every numbered panel of the drawing" onClick={() => draw(true)}>Draw and Make Cutting Files</button>
            <button className="mac-btn" disabled={!!why} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={() => draw(false)}>{again ? "Draw Anew" : "Draw"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
