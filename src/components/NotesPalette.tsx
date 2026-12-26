// Window ▸ Notes for the AI: what was asked, what the AI did about it or wants to know, and a place to write.
// It stays open beside the drawing. The marks themselves are drawn by the canvas (canvas/controller).
import { useEffect, useRef, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { askAgentForNotes, useAgentQueue } from "../agent/agentQueue";
import { useAgentRun } from "../agent/agentRun";
import { type AiNote, MAX_NOTE_TEXT, noteColor, noteStateWords } from "../kernel/aiNotes";
import { notesOf, placeOfSelection, placedNotes, useNotesView } from "../state/aiNotes";
import { answerNote, dropNotes, noteOnSelection, saveNote } from "../state/noteCommands";
import { useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { Palette } from "./Palette";

/** Enter sends, Shift+Enter starts a new line. */
function Words({ label, button, focus, value, onChange, onSend, onEscape }: { label: string; button: string; focus?: unknown; value: string; onChange(v: string): void; onSend(): void; onEscape(): void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);
  return (
    <div className="flex items-end gap-1">
      <textarea
        ref={field}
        className="mac-field min-w-0 flex-1 resize-none"
        style={{ height: 48 }}
        aria-label={label}
        placeholder={label}
        maxLength={MAX_NOTE_TEXT}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onEscape();
          else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            if (value.trim()) onSend();
          } else return;
          e.preventDefault();
        }}
      />
      <button className="mac-btn" disabled={!value.trim()} onClick={onSend}>
        {button}
      </button>
    </div>
  );
}

export function NotesPalette({ onClose }: { onClose(): void }) {
  const doc = useDocumentStore((s) => s.doc);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  const selected = useDocumentStore((s) => s.selection.size);
  const { draft, picked, shown } = useNotesView();
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const seq = useRef(loadSeq);
  const notes = notesOf(doc);
  const open = notes.filter((n) => n.state === "open").length;
  const { problem, checkSetup } = useAgentRun();
  const waiting = useAgentQueue((s) => s.items.some((m) => m.notes));
  useEffect(() => void checkSetup(), [checkSetup]);
  const handOver = () => {
    window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "agent.open" }));
    askAgentForNotes();
  };
  const finished = notes.filter((n) => n.state === "done" && !n.check);

  // Another drawing: a place marked on the old one means nothing here.
  useEffect(() => {
    if (seq.current === loadSeq) return;
    seq.current = loadSeq;
    useNotesView.setState({ draft: null, picked: null });
    setText("");
  }, [loadSeq]);
  useEffect(() => {
    setAnswer("");
    list.current?.querySelector(`[data-note="${picked}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [picked]);

  const pick = (no: number | null) => useNotesView.setState({ picked: no });
  const show = (n: AiNote) => {
    const { doc: now, index } = useDocumentStore.getState();
    const at = placedNotes(now, index.ctx).find((p) => p.note.no === n.no);
    if (at) viewportRef.current?.showBox(at.box);
  };
  const showChanged = (n: AiNote) => {
    const { doc: now, index } = useDocumentStore.getState();
    const want = new Set(n.changed);
    const ids = now.entities.filter((e) => want.has(e.id) || e.groups?.some((g) => want.has(g))).map((e) => e.id);
    if (placeOfSelection(now, index.ctx, new Set(ids))) viewportRef.current?.showPlace(ids);
    else show(n);
  };
  const save = () => {
    if (!draft || !saveNote(draft, text)) return;
    setText("");
    useNotesView.setState({ draft: null });
  };
  const cancel = () => {
    setText("");
    useNotesView.setState({ draft: null });
  };

  return (
    <Palette id="notes" title="Notes for the AI" initial={{ x: 100, y: 60 }} onClose={onClose}>
      <div className="flex w-[320px] flex-col gap-1.5 p-2">
        {draft ? (
          <>
            <b>{draft.on ? "Note on what is marked with ?" : "Note on the place marked with ?"}</b>
            <Words label="What should happen here?" button="Add" focus={draft} value={text} onChange={setText} onSend={save} onEscape={cancel} />
          </>
        ) : (
          <div className="flex flex-wrap gap-1">
            <button className="mac-btn" title="Click a panel, an object or any point, then type (key 5)" onClick={() => useToolStore.getState().setMethod("note", "object")}>
              Click a Panel
            </button>
            <button className="mac-btn" title="Two corners around an area, then type" onClick={() => useToolStore.getState().setMethod("note", "area")}>
              Mark an Area
            </button>
            <button className="mac-btn" disabled={!selected} onClick={noteOnSelection}>
              On Selection
            </button>
          </div>
        )}
        <div ref={list} className="max-h-[300px] overflow-auto border border-black" role="list" aria-label="Notes">
          {!notes.length && <p className="p-2">No notes yet. Mark a place and write what should happen there, such as “make these 23 1/2 in high” or “skip this wall”. An AI reads the notes, does the work and answers here.</p>}
          {notes.map((n) => {
            const open = n.no === picked;
            const last = n.said.at(-1)!;
            return (
              <div key={n.no} role="listitem" data-note={n.no} className="border-b border-dotted border-black p-1 last:border-b-0" style={open ? { background: "#f3f3f3" } : undefined}>
                <button
                  className="flex w-full items-start gap-1.5 text-left"
                  aria-expanded={open}
                  onClick={() => {
                    pick(open ? null : n.no);
                    if (!open) show(n);
                  }}
                >
                  <span className="shrink-0 rounded-full px-1.5 font-bold text-white" style={{ background: noteColor(n) }}>
                    {n.no}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={open ? "whitespace-pre-wrap break-words" : "line-clamp-2 break-words"}>{n.said[0].text}</span>
                    <span className="block" style={{ color: noteColor(n) }}>
                      {noteStateWords(n)}
                      {!open && n.said.length > 1 && last.by === "ai" && `: ${last.text.length > 90 ? `${last.text.slice(0, 90)}…` : last.text}`}
                    </span>
                  </span>
                </button>
                {open && (
                  <div className="mt-1 flex flex-col gap-1 pl-6">
                    {n.said.slice(1).map((s, i) => (
                      <p key={i} className="whitespace-pre-wrap break-words">
                        <b>{s.by === "ai" ? "AI: " : "You: "}</b>
                        {s.text}
                      </p>
                    ))}
                    <Words
                      label={n.state === "question" ? "Your answer" : n.state === "done" ? "Not right? Say what to change" : "Add something"}
                      button="Send"
                      focus={n.state === "question"}
                      value={answer}
                      onChange={setAnswer}
                      onSend={() => answerNote(n.no, answer) && setAnswer("")}
                      onEscape={() => pick(null)}
                    />
                    <div className="flex gap-1">
                      <button className="mac-btn" onClick={() => show(n)}>
                        Show
                      </button>
                      {n.changed && (
                        <button className="mac-btn" onClick={() => showChanged(n)}>
                          Show What Changed
                        </button>
                      )}
                      <button className="mac-btn" title="What was drawn for it stays" onClick={() => dropNotes([n.no]) && pick(null)}>
                        Remove
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={shown} onChange={(e) => useNotesView.setState({ shown: e.target.checked })} />
            Show on drawing
          </label>
          <button className="mac-btn" disabled={!finished.length} title="Takes away the notes that are done. Those in red stay." onClick={() => dropNotes(finished.map((n) => n.no))}>
            Remove Finished
          </button>
        </div>
        <button className="mac-btn" disabled={!open || !!problem || waiting} title={problem ?? "The AI on this computer does the notes in orange, one by one, and answers here"} onClick={handOver}>
          {waiting ? "Waiting for the Agent" : `Let the Agent Do ${open === 1 ? "1 Open Note" : `${open || ""} Open Notes`.trim()}`}
        </button>
        <p className="text-[10px] leading-tight">Notes are saved with the drawing. They never print or export.</p>
      </div>
    </Palette>
  );
}
