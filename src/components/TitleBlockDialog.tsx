// Edit the five title-block fields. The sheet and the Plot dialog share them.
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useEscape } from "./useEscape";
import type { TitleBlock } from "../kernel/types";
import { setTitleBlock, titleBlockOf } from "../state/titleBlock";
import { useDocumentStore } from "../state/useDocumentStore";

const FIELDS: [keyof TitleBlock, string][] = [
  ["title", "Title"],
  ["drawnBy", "Drawn by"],
  ["date", "Date"],
  ["scale", "Scale"],
  ["sheetNo", "Sheet no."],
];

/** What the document stores for a field: a blank sheet number is "1". */
const norm = (k: keyof TitleBlock, v: string) => (k === "sheetNo" ? v || "1" : v);

export function TitleFields({ compact = false, flushRef, flushOnUnmount = true }: { compact?: boolean; flushRef?: MutableRefObject<(() => void) | null>; flushOnUnmount?: boolean }) {
  const doc = useDocumentStore((s) => s.doc);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  const current = titleBlockOf(doc);
  const [draft, setDraft] = useState(current);
  const [key, setKey] = useState(JSON.stringify(current));
  const [base, setBase] = useState(current);
  const [seenSeq, setSeenSeq] = useState(loadSeq);
  // The drawing these fields were typed against; a flush after a reload must not write into another drawing.
  const seqRef = useRef(loadSeq);
  const latest = useRef({ draft, current });
  const live = JSON.stringify(current);
  if (loadSeq !== seenSeq) {
    // A different drawing was loaded: drop the old drawing's unsaved edits instead of merging them in.
    setSeenSeq(loadSeq);
    setKey(live);
    setBase(current);
    setDraft(current);
  } else if (live !== key) {
    setKey(live);
    setBase(current);
    // Keep fields the user is still typing in; take the store's value for the rest.
    setDraft({ ...current, ...Object.fromEntries(FIELDS.filter(([k]) => draft[k] !== base[k]).map(([k]) => [k, draft[k]])) } as TitleBlock);
  }
  // Refs track the committed render (never written during render). Flush reads them for
  // edits that never got a blur (backdrop click, Enter, dialog unmount).
  useEffect(() => {
    if (loadSeq !== seenSeq) return;
    seqRef.current = loadSeq;
    latest.current = { draft, current };
  });
  const flush = () => {
    if (useDocumentStore.getState().loadSeq !== seqRef.current) return;
    const { draft: d, current: c } = latest.current;
    const store = titleBlockOf(useDocumentStore.getState().doc);
    // Skip fields a blur already committed (the store matches the draft).
    const changed = FIELDS.filter(([k]) => norm(k, d[k]) !== c[k] && norm(k, d[k]) !== store[k]);
    if (!changed.length) return;
    setTitleBlock({ ...store, ...Object.fromEntries(changed.map(([k]) => [k, norm(k, d[k])])) } as TitleBlock);
    // Committed: a later flush (unmount) must not commit these again.
    latest.current = { draft: d, current: { ...c, ...Object.fromEntries(changed.map(([k]) => [k, norm(k, d[k])])) } as TitleBlock };
  };
  const flushNow = useRef(flush);
  useEffect(() => {
    flushNow.current = flush;
  });
  useEffect(() => {
    const run = () => flushNow.current();
    if (flushRef) flushRef.current = run;
    return () => {
      if (flushOnUnmount) run();
      if (flushRef && flushRef.current === run) flushRef.current = null;
    };
  }, [flushRef, flushOnUnmount]);
  /** Commit one field against the live store, leaving other fields' unsaved edits (and live updates) alone. */
  const commit = (field: keyof TitleBlock, raw: string) => {
    if (useDocumentStore.getState().loadSeq !== seqRef.current) return;
    const store = titleBlockOf(useDocumentStore.getState().doc);
    const val = norm(field, raw);
    // The document normalizes a blank sheet number, so keep the draft equal to what it stores.
    setDraft((d) => ({ ...d, [field]: val }));
    latest.current = { draft: { ...latest.current.draft, [field]: val }, current: { ...latest.current.current, [field]: val } };
    if (store[field] === val) return;
    setTitleBlock({ ...store, [field]: val });
  };
  return (
    <div className="flex flex-col gap-1">
      {FIELDS.map(([k, label]) => (
        <label key={k} className="flex items-center justify-between gap-2 text-[12px]">
          {k === "sheetNo" && doc.layouts?.length ? "First sheet no." : label}
          <input
            className={compact ? "mac-field w-[150px]" : "mac-field w-[160px]"}
            value={draft[k]}
            placeholder={k === "scale" ? "automatic" : k === "title" ? "Untitled" : ""}
            onChange={(e) => {
              const v = e.target.value;
              setDraft((d) => ({ ...d, [k]: v }));
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit(k, e.currentTarget.value);
            }}
            onBlur={(e) => commit(k, e.currentTarget.value)}
          />
        </label>
      ))}
    </div>
  );
}

export function TitleBlockDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Title Block" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[300px] flex-col gap-2 p-4">
          <b>Title Block</b>
          <TitleFields />
          <div className="mt-2 flex justify-end">
            <button className="mac-btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
