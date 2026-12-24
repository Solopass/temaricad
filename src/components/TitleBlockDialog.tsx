// Edit the title-block fields. The sheet and the Plot dialog share them.
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useEscape } from "./useEscape";
import type { TitleBlock } from "../kernel/types";
import { STRIP_TEXTS, TITLE_TEXTS, partiesFrom, partiesText, readTitleBlock, revisionsFrom, revisionsText } from "../kernel/titleBlock";
import { drawingTitle, titleBlockOf } from "../state/titleBlock";
import { setTitleBlock } from "../state/titleBlockChange";
import { useDocumentStore } from "../state/useDocumentStore";

type Field = (typeof TITLE_TEXTS)[number] | "form" | (typeof STRIP_TEXTS)[number] | "parties" | "revisions";
/** Every field as it is typed. */
type Draft = Record<Field, string>;

const FIELDS: [Field, string][] = [
  ["title", "Title"],
  ["drawnBy", "Drawn by"],
  ["date", "Date"],
  ["scale", "Scale"],
  ["sheetNo", "Sheet no."],
  ["form", "Block"],
  ["project", "Project"],
  ["address", "Address"],
  ["jobNo", "Job no."],
  ["checkedBy", "Checked by"],
  ["status", "Status"],
  ["parties", "Companies"],
  ["revisions", "Revisions"],
];
const ON_STRIP = new Set<Field>([...STRIP_TEXTS, "parties", "revisions"]);
const LISTS: Partial<Record<Field, string>> = { parties: "Architect: Name", revisions: "1 | 2026-01-31 | For review" };

const toDraft = (t: TitleBlock): Draft => ({
  ...(Object.fromEntries([...TITLE_TEXTS, ...STRIP_TEXTS].map((k) => [k, t[k] ?? ""])) as Omit<Draft, "form" | "parties" | "revisions">),
  form: t.form ?? "corner",
  parties: partiesText(t),
  revisions: revisionsText(t),
});
const toTitle = (d: Draft): TitleBlock => readTitleBlock({ ...d, parties: partiesFrom(d.parties), revisions: revisionsFrom(d.revisions) })!;

/** What the document stores for a field: a blank sheet number is "1". */
const norm = (k: Field, v: string) => (k === "sheetNo" ? v || "1" : LISTS[k] ? toDraft(toTitle({ ...toDraft({ title: "", drawnBy: "", date: "", scale: "", sheetNo: "1" }), [k]: v }))[k] : v);
const stored = () => toDraft(titleBlockOf(useDocumentStore.getState().doc));

export function TitleFields({ compact = false, flushRef, flushOnUnmount = true }: { compact?: boolean; flushRef?: MutableRefObject<(() => void) | null>; flushOnUnmount?: boolean }) {
  const doc = useDocumentStore((s) => s.doc);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  const current = toDraft(titleBlockOf(doc));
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
    setDraft({ ...current, ...Object.fromEntries(FIELDS.filter(([k]) => draft[k] !== base[k]).map(([k]) => [k, draft[k]])) });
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
    const store = stored();
    // Skip fields a blur already committed (the store matches the draft).
    const changed = FIELDS.filter(([k]) => norm(k, d[k]) !== c[k] && norm(k, d[k]) !== store[k]);
    if (!changed.length) return;
    setTitleBlock(toTitle({ ...store, ...Object.fromEntries(changed.map(([k]) => [k, norm(k, d[k])])) }));
    // Committed: a later flush (unmount) must not commit these again.
    latest.current = { draft: d, current: { ...c, ...Object.fromEntries(changed.map(([k]) => [k, norm(k, d[k])])) } };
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
  const commit = (field: Field, raw: string) => {
    if (useDocumentStore.getState().loadSeq !== seqRef.current) return;
    const store = stored();
    const val = norm(field, raw);
    // The document normalizes a blank sheet number, so keep the draft equal to what it stores.
    setDraft((d) => ({ ...d, [field]: val }));
    latest.current = { draft: { ...latest.current.draft, [field]: val }, current: { ...latest.current.current, [field]: val } };
    if (store[field] === val) return;
    setTitleBlock(toTitle({ ...store, [field]: val }));
  };
  const wide = compact ? "w-[150px]" : "w-[220px]";
  return (
    <div className="flex flex-col gap-1">
      {FIELDS.filter(([k]) => draft.form === "strip" || !ON_STRIP.has(k)).map(([k, label]) => {
        const edit = {
          value: draft[k],
          onChange: (e: { target: { value: string } }) => {
            const v = e.target.value;
            setDraft((d) => ({ ...d, [k]: v }));
          },
          onBlur: (e: { currentTarget: { value: string } }) => commit(k, e.currentTarget.value),
        };
        return (
          <label key={k} className={`flex justify-between gap-2 text-[12px] ${LISTS[k] ? "items-start" : "items-center"}`}>
            {k === "sheetNo" && doc.layouts?.length ? "First sheet no." : label}
            {k === "form" ? (
              <select className={`mac-field ${wide}`} value={draft.form} onChange={(e) => commit("form", e.target.value)}>
                <option value="corner">Small, in the corner</option>
                <option value="strip">Full, down the side</option>
              </select>
            ) : LISTS[k] ? (
              <textarea className={`mac-field ${wide}`} rows={3} placeholder={LISTS[k]} title="One on each line" {...edit} />
            ) : (
              <input
                className={`mac-field ${wide}`}
                placeholder={k === "scale" ? "automatic" : k === "title" ? drawingTitle(doc) || "Untitled" : k === "status" ? "Not for construction" : ""}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commit(k, e.currentTarget.value);
                }}
                {...edit}
              />
            )}
          </label>
        );
      })}
    </div>
  );
}

export function TitleBlockDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-20" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Title Block" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex w-[340px] flex-col gap-2 p-4">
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
