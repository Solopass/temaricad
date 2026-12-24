// Edit ▸ Find and Replace. Looks through the whole drawing: the model, every sheet, tables, symbols and the title block.
// It stays open beside the drawing, so that what is found can be seen before it is replaced.
import { useEffect, useMemo, useRef, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { type Hit, findText, replaceText, skippedWords } from "../state/findText";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { Palette } from "./Palette";

/** What tells one place from another while other words change around it. */
const keyOf = (h: Hit) => `${h.sheet ?? ""}/${h.entity ?? ""}/${h.where}/${h.text}`;
const times = (n: number) => (n === 1 ? "1 time" : `${n} times`);

export function FindPalette({ asked, onClose }: { asked: number; onClose(): void }) {
  const doc = useDocumentStore((s) => s.doc);
  const [find, setFind] = useState("");
  const [by, setBy] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWords, setWholeWords] = useState(false);
  /** The place shown last, and how far down the list it is. */
  const [at, setAt] = useState<{ key: string; i: number } | null>(null);
  const [said, setSaid] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [asked]);

  const options = { matchCase, wholeWords };
  const hits = useMemo(() => findText(doc, find, { matchCase, wholeWords }), [doc, find, matchCase, wholeWords]);
  const count = hits.reduce((n, h) => n + h.count, 0);
  const found = at ? hits.findIndex((h) => keyOf(h) === at.key) : -1;
  const free = hits.filter((h) => !h.locked).length;

  const show = (h: Hit | undefined, i: number) => {
    if (!h) return setAt(null);
    setAt({ key: keyOf(h), i });
    if (h.entity || h.sheet) viewportRef.current?.showObject(h.entity, h.sheet);
  };
  /** One on, or back; around at the ends. When the last one is gone, the one that took its place. */
  const go = (step: 1 | -1) => {
    setSaid("");
    if (!hits.length) return show(undefined, 0);
    const i = found >= 0 ? found + step : at && step > 0 ? at.i : step > 0 ? 0 : hits.length - 1;
    const n = (i + hits.length) % hits.length;
    show(hits[n], n);
  };
  const replace = (only?: Hit) => {
    const { doc: now, commit } = useDocumentStore.getState();
    const r = replaceText(now, find, by, options, newId, only && [only]);
    if (r.patch.ops.length) commit(r.patch);
    if (!only) {
      setAt(null);
      setSaid(`Replaced ${times(r.count)}. ${skippedWords(r.skipped)}`);
      return;
    }
    if (!r.count) return setSaid(r.skipped.length ? skippedWords(r.skipped) : "Nothing was changed.");
    setSaid("");
    // On to the next place, past the new words when they hold the old ones too.
    const left = findText(useDocumentStore.getState().doc, find, options);
    const i = Math.max(0, found) + (left.length === hits.length ? 1 : 0);
    show(left[i] ?? left[0], left[i] ? i : 0);
  };

  const now = found >= 0 ? hits[found] : undefined;
  const status = said || (!find.trim() ? "Looks through the drawing, every sheet, tables, symbols and the title block." : !hits.length ? "Not found." : now ? `${found + 1} of ${hits.length} places: ${now.where}.${now.locked ? ` It is ${now.locked}.` : ""}` : `Found ${times(count)}${hits.length > 1 ? ` in ${hits.length} places` : ""}.`);
  const field = (label: string, value: string, set: (v: string) => void, enter: () => void, ref?: React.Ref<HTMLInputElement>) => (
    <label className="grid grid-cols-[64px_1fr] items-center gap-1">
      <span>{label}</span>
      <input
        ref={ref}
        className="mac-field w-full px-1"
        value={value}
        onChange={(e) => {
          set(e.target.value);
          setSaid("");
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          else if (e.key === "Enter" && !e.nativeEvent.isComposing) enter();
          else return;
          e.preventDefault();
        }}
      />
    </label>
  );
  return (
    <Palette id="find" title="Find and Replace" initial={{ x: Math.max(100, Math.round(window.innerWidth / 2) - 150), y: 40 }} onClose={onClose}>
      <div className="flex w-[300px] flex-col gap-1.5 p-2">
        {field("Find", find, setFind, () => go(1), input)}
        {field("Replace by", by, setBy, () => (now ? replace(now) : go(1)))}
        <div className="flex gap-3">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} />
            Match capitals
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={wholeWords} onChange={(e) => setWholeWords(e.target.checked)} />
            Whole words only
          </label>
        </div>
        <p className="min-h-[28px] text-[10px] leading-tight" role="status">
          {status}
        </p>
        <div className="flex justify-between">
          <span className="flex gap-1">
            <button className="mac-btn" disabled={!hits.length} onClick={() => go(-1)}>
              Previous
            </button>
            <button className="mac-btn" disabled={!hits.length} onClick={() => go(1)}>
              Next
            </button>
          </span>
          <span className="flex gap-1">
            <button className="mac-btn" disabled={!now || !!now.locked} onClick={() => replace(now)}>
              Replace
            </button>
            <button className="mac-btn" disabled={!free} onClick={() => replace()}>
              Replace All
            </button>
          </span>
        </div>
      </div>
    </Palette>
  );
}
