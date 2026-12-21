// Coordinates HUD (bottom bar): live X, Y, ΔX, ΔY, Length, Angle.
// Tab jumps into the fields; typed values (any unit expression) lock that
// field, and Enter places the point for the active tool.
import { useEffect, useRef, useState } from "react";
import { formatAngle, formatLength, parseAngle, parseLength } from "../kernel/units";
import { type Vec2, angleOf, dist, fromAngle, add } from "../kernel/vec";
import { useCursorStore } from "../state/useCursorStore";
import { useDocumentStore } from "../state/useDocumentStore";
import { zoomAtPaperSize } from "../state/sheetModel";
import { useLayoutStore } from "../state/layouts";
import { viewportRef } from "../canvas/controller";

type Field = "x" | "y" | "dx" | "dy" | "len" | "ang";
const FIELDS: { id: Field; label: string; angle?: boolean }[] = [
  { id: "x", label: "X" },
  { id: "y", label: "Y" },
  { id: "dx", label: "ΔX" },
  { id: "dy", label: "ΔY" },
  { id: "len", label: "Length" },
  { id: "ang", label: "Angle", angle: true },
];

/** Resolve typed HUD fields to a point; blank fields are unset and only the active branch's fields are parsed. */
export function resolveTypedPoint(
  edits: Partial<Record<Field, string>>,
  units: Parameters<typeof parseLength>[1],
  base: Vec2,
  point: Vec2,
): Vec2 {
  const set = (f: Field) => edits[f] !== undefined && edits[f]!.trim() !== "";
  const num = (f: Field) => (set(f) ? (f === "ang" ? parseAngle(edits[f]!) : parseLength(edits[f]!, units)) : undefined);
  if (set("len") || set("ang")) {
    const len = num("len");
    const ang = num("ang");
    const L = len ?? dist(base, point);
    const A = ang ?? angleOf({ x: point.x - base.x, y: point.y - base.y });
    return add(base, fromAngle(A, L));
  }
  if (set("dx") || set("dy")) {
    const dx = num("dx");
    const dy = num("dy");
    return { x: base.x + (dx ?? point.x - base.x), y: base.y + (dy ?? point.y - base.y) };
  }
  return { x: num("x") ?? point.x, y: num("y") ?? point.y };
}

export function CoordinatesHUD({ keysOpen, onToggleKeys }: { keysOpen?: boolean; onToggleKeys?(): void }) {
  const point = useCursorStore((s) => s.point);
  const from = useCursorStore((s) => s.from);
  const snapLabel = useCursorStore((s) => s.snapLabel);
  const prompt = useCursorStore((s) => s.prompt);
  const units = useDocumentStore((s) => s.doc.units);
  const doc = useDocumentStore((s) => s.doc);
  const editing = doc.entities.some((e) => e.bufferOf);
  const view = useCursorStore((s) => s.view);
  const onLayout = useLayoutStore((s) => !!s.activeId);
  const zoomPct = Math.round((view.zoom / (onLayout ? 96 / 25.4 : zoomAtPaperSize(doc))) * 100);
  const [edits, setEdits] = useState<Partial<Record<Field, string>>>({});
  const [error, setError] = useState("");
  const refs = useRef<Partial<Record<Field, HTMLInputElement | null>>>({});

  const base = from ?? { x: 0, y: 0 };
  const live: Record<Field, string> = {
    x: formatLength(point.x, units),
    y: formatLength(point.y, units),
    dx: formatLength(point.x - base.x, units),
    dy: formatLength(point.y - base.y, units),
    len: formatLength(dist(base, point), units),
    ang: formatAngle(angleOf({ x: point.x - base.x, y: point.y - base.y }), 2),
  };

  // Tab from the drawing jumps into the HUD.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey || t?.isContentEditable || (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA"))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return;
      e.preventDefault();
      const f = useCursorStore.getState().from ? "len" : "x";
      refs.current[f]?.focus();
      refs.current[f]?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const submit = () => {
    try {
      const p = resolveTypedPoint(edits, units, base, point);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new Error("Invalid number");
      viewportRef.current?.typedPoint(p);
      setEdits({});
      setError("");
      // Stay in the HUD for the next point of a multi-point command.
      const f = viewportRef.current?.currentFrom() ? "len" : "x";
      requestAnimationFrame(() => {
        refs.current[f]?.focus();
        refs.current[f]?.select();
      });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="hud flex h-[26px] items-center gap-2 border-t border-black bg-white px-2">
      {FIELDS.map((f) => (
        <label key={f.id} className="inline-flex items-center gap-1">
          <span className="text-[11px]">{f.label}</span>
          <input
            ref={(el) => {
              refs.current[f.id] = el;
            }}
            aria-label={f.label}
            className={`mac-field font-mono text-[11px] ${edits[f.id] !== undefined ? "locked" : ""}`}
            style={{ width: f.angle ? 54 : 76 }}
            value={edits[f.id] ?? live[f.id]}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setEdits({ ...edits, [f.id]: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
              if (e.key === "Escape") {
                setEdits({});
                setError("");
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
        </label>
      ))}
      <span className="w-[38px] shrink-0 font-mono text-[10px] font-bold text-[#d6001c]">{snapLabel}</span>
      <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[11px]">
        <button className="mac-btn px-1 py-0 text-[10px] leading-[15px]" title="Zoom Out (Ctrl+-)" onClick={() => viewportRef.current?.zoomBy(1 / 1.25)}>
          −
        </button>
        <button
          className="px-1 font-mono text-[11px] hover:underline"
          title="Fit Page (Shift+F). 100% is true paper size."
          onClick={() => viewportRef.current?.fitSheet()}
        >
          {Number.isFinite(zoomPct) ? `${zoomPct}%` : ""}
        </button>
        <button className="mac-btn px-1 py-0 text-[10px] leading-[15px]" title="Zoom In (Ctrl++)" onClick={() => viewportRef.current?.zoomBy(1.25)}>
          +
        </button>
      </span>
      <span className="min-w-0 flex-1 truncate text-[11px]" style={{ color: error ? "#d6001c" : "#333" }} title={error || prompt}>
        {error || (editing ? "Editing symbol — changes update every copy. Alt+Shift+E finishes." : prompt)}
      </span>
      {onToggleKeys && (
        <button
          className="mac-btn shrink-0 px-1.5 py-0 text-[10px] leading-[16px]"
          style={keysOpen ? { background: "#000", color: "#fff" } : undefined}
          onClick={onToggleKeys}
          title="Toggle keyboard shortcuts (Ctrl+/)"
        >
          Keys
        </button>
      )}
    </div>
  );
}
