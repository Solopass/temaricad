// Floating on-canvas text editor triggered by the Text tool or double-clicking text.
// Enter commits, Shift+Enter inserts a newline, Escape cancels. In a paragraph Enter is a new line, and
// Ctrl+Enter or a click elsewhere commits.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface EditReq {
  x: number;
  y: number;
  initial: string;
  fontSizePx: number;
  /** A paragraph: the lines break at this width, and Enter starts a new one. */
  widthPx?: number;
  onCommit(text: string): void;
}

/** Keep the editor inside its container so editing near an edge isn't clipped. */
export function clampOverlay(x: number, y: number, parent: { clientWidth: number; clientHeight: number } | null | undefined, w = 160, h = 40): { left: number; top: number } {
  const maxL = parent && parent.clientWidth > 0 ? parent.clientWidth - w - 4 : Infinity;
  const maxT = parent && parent.clientHeight > 0 ? parent.clientHeight - h - 4 : Infinity;
  return { left: Math.max(4, Math.min(x, maxL)), top: Math.max(4, Math.min(y, maxT)) };
}

export function InlineTextOverlay() {
  const [req, setReq] = useState<EditReq | null>(null);
  const [val, setVal] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  // The open edit session. A new request commits the previous one first, and a late blur or key event
  // from an old session (matched by seq) can never close the new one.
  const sessionRef = useRef<{ seq: number; req: EditReq; val: string; done: boolean } | null>(null);
  const seqRef = useRef(0);
  const [seq, setSeq] = useState(0);
  // The container is only known once the textarea is mounted: clamp in a layout effect so the first painted frame is already inside it.
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!req) {
      setBox(null);
      return;
    }
    const t = ref.current;
    setBox(clampOverlay(req.x, req.y - req.fontSizePx * 0.9, t?.offsetParent ?? t?.parentElement, req.widthPx ? req.widthPx + 14 : undefined));
  }, [req]);
  // A paragraph grows with its words.
  useLayoutEffect(() => {
    const t = ref.current;
    if (!req?.widthPx || !t) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight + 2}px`;
  }, [req, val]);

  useEffect(() => {
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<EditReq>).detail;
      const prev = sessionRef.current;
      if (prev && !prev.done) {
        prev.done = true;
        const text = prev.val.trimEnd();
        if (text.trim()) prev.req.onCommit(text);
      }
      const next = ++seqRef.current;
      sessionRef.current = { seq: next, req: detail, val: detail.initial, done: false };
      setSeq(next);
      setReq(detail);
      setVal(detail.initial);
      requestAnimationFrame(() => {
        if (sessionRef.current?.seq !== next) return;
        ref.current?.focus();
        ref.current?.select();
      });
    };
    window.addEventListener("temaricad:text-edit", onReq);
    return () => window.removeEventListener("temaricad:text-edit", onReq);
  }, []);

  if (!req) return null;

  const finish = (commit: boolean, forSeq: number) => {
    const sess = sessionRef.current;
    if (!sess || sess.seq !== forSeq || sess.done) return;
    sess.done = true;
    const text = sess.val.trimEnd();
    const cb = sess.req.onCommit;
    setReq(null);
    if (commit && text.trim()) cb(text);
  };

  return (
    <textarea
      ref={ref}
      value={val}
      rows={Math.max(1, val.split("\n").length)}
      wrap={req.widthPx ? "soft" : undefined}
      placeholder={req.widthPx ? "Type a paragraph, then click away or press Ctrl+Enter…" : "Type text (Shift+Enter for new line)…"}
      className="mac-field absolute z-30 max-w-full min-w-[160px] resize border border-black bg-white/95 px-1.5 py-0.5 font-sans leading-[1.35] shadow-[2px_2px_0_#000]"
      style={{
        ...(box ?? clampOverlay(req.x, req.y - req.fontSizePx * 0.9, null)),
        fontSize: req.fontSizePx,
        // Room for the padding and the border.
        ...(req.widthPx ? { width: req.widthPx + 14 } : {}),
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => {
        if (sessionRef.current) sessionRef.current.val = e.target.value;
        setVal(e.target.value);
      }}
      onBlur={() => finish(true, seq)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          finish(false, seq);
        } else if (e.key === "Enter" && (req.widthPx ? e.ctrlKey || e.metaKey : !e.shiftKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(true, seq);
        }
      }}
    />
  );
}
