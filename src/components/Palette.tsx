// Floating palette window: striped title bar, close box, drag to move.
// Position is remembered per viewer (best effort).
import { type ReactNode, useEffect, useRef, useState } from "react";

interface Props {
  id: string;
  title: string;
  initial: { x: number; y: number };
  onClose?: () => void;
  children: ReactNode;
}

const key = (id: string) => `temaricad.palette.${id}`;

/** Keep a palette position inside a container of the given size. */
export function clampPalettePos(p: { x: number; y: number }, pw: number, ph: number, w: number, h: number) {
  return { x: Math.min(Math.max(0, p.x), Math.max(0, pw - w)), y: Math.min(Math.max(20, p.y), Math.max(20, ph - h)) };
}

export function loadPos(id: string, fallback: { x: number; y: number }) {
  try {
    const raw = localStorage.getItem(key(id));
    if (raw) {
      const v = JSON.parse(raw) as { x?: unknown; y?: unknown } | null;
      if (v && typeof v.x === "number" && typeof v.y === "number" && Number.isFinite(v.x) && Number.isFinite(v.y)) return { x: v.x, y: v.y };
    }
  } catch {
    /* storage unavailable */
  }
  return fallback;
}

export function Palette({ id, title, initial, onClose, children }: Props) {
  const [pos, setPos] = useState(() => loadPos(id, initial));
  const [shaded, setShaded] = useState(false);
  const drag = useRef<{ dx: number; dy: number; moved: boolean } | null>(null);
  const posRef = useRef(pos);
  posRef.current = pos;
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const el = useRef<HTMLDivElement>(null);

  /** `p` kept inside the palette's container, with `posRef` in step. */
  const clampToParent = (p: { x: number; y: number }) => {
    const node = el.current;
    const parent = node?.parentElement;
    const next = clampPalettePos(p, parent?.clientWidth ?? window.innerWidth, parent?.clientHeight ?? window.innerHeight, node?.offsetWidth ?? 100, node?.offsetHeight ?? 40);
    posRef.current = next;
    return next;
  };
  const clampRef = useRef(clampToParent);
  clampRef.current = clampToParent;

  useEffect(() => {
    const onReset = () => {
      setShaded(false);
      setPos(clampRef.current(initialRef.current));
      // Unshading can make the palette taller: clamp again once it has laid out.
      requestAnimationFrame(() => setPos((p) => clampRef.current(p)));
    };
    window.addEventListener("temaricad:reset-palettes", onReset);
    return () => window.removeEventListener("temaricad:reset-palettes", onReset);
  }, []);

  // Keep the palette inside its viewport container after window/panel resizes.
  useEffect(() => {
    const clamp = () => setPos((p) => clampRef.current(p));
    clamp();
    const ro = el.current?.parentElement ? new ResizeObserver(clamp) : null;
    if (el.current?.parentElement) ro?.observe(el.current.parentElement);
    window.addEventListener("resize", clamp);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", clamp);
    };
  }, []);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone, or capture is not supported */
    }
    drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    // Without capture the release can happen outside the title bar: stop at the first move with no button down.
    if (e.buttons === 0) return endDrag();
    const node = el.current;
    const parent = node?.parentElement;
    drag.current.moved = true;
    const next = clampPalettePos(
        { x: e.clientX - drag.current.dx, y: e.clientY - drag.current.dy },
        parent?.clientWidth ?? window.innerWidth,
        parent?.clientHeight ?? window.innerHeight,
        node?.offsetWidth ?? 100,
        node?.offsetHeight ?? 40,
    );
    posRef.current = next;
    setPos(next);
  };
  const endDrag = () => {
    const moved = drag.current?.moved;
    drag.current = null;
    if (!moved) return;
    try {
      localStorage.setItem(key(id), JSON.stringify(posRef.current));
    } catch {
      /* storage unavailable */
    }
  };

  return (
    <div ref={el} className="mac-frame absolute z-20" style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()}>
      <div
        className="mac-title"
        title="Drag to move, double-click to roll up"
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest("button")) setShaded((s) => !s);
        }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        {onClose && <button className="mac-close" aria-label={`Close ${title}`} onClick={onClose} />}
        <span>{title}</span>
        <button
          className="mac-close"
          style={{ left: "auto", right: 6 }}
          aria-label={shaded ? `Expand ${title}` : `Collapse ${title}`}
          title={shaded ? "Expand" : "Roll up (WindowShade)"}
          onClick={() => setShaded((s) => !s)}
        />
      </div>
      {!shaded && children}
    </div>
  );
}
