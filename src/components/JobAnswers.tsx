// The questions of a job that was saved before, to tick when they have their answer, and what the last run changed.
import { useState } from "react";
import { openOf } from "../state/jobFile";
import { STATES } from "../state/openQuestions";
import { amountAt } from "../state/panelJob";
import type { JobInHand } from "../state/savedJob";

export function JobAnswers({ job, busy, hint, onTicked, onSame, onRelease }: { job: JobInHand; busy: boolean; /** What to change in this window before ticking. */ hint: string; onTicked(ticked: string[]): void; onSame(nos: number[]): void; /** Only where panels can be released. */ onRelease?(typed: string): void }) {
  const [copied, setCopied] = useState(false);
  const open = openOf(job.file.last);
  const answered = (job.file.answered ?? []).filter((text) => !open.some((q) => q.text === text));
  const questions: { text: string; no?: number; ask?: boolean; holds?: number; same?: true }[] = [...open, ...answered.map((text) => ({ text }))];
  const colors = job.file.last?.result.colors ?? [];
  // Jobs of older versions don't say which panels wait.
  const known = colors.length > 0 && colors.every((c) => c.waiting !== undefined);
  const count = (k: "open" | "waiting" | "released") => colors.reduce((s, c) => s + (c[k] ?? 0), 0);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(job.message);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-col gap-1" role="group" aria-label="Questions of this job">
      {job.changes && (
        <div className="border border-black p-1" role="status">
          <b>{job.changes.length ? "Changed since the last run" : "Nothing changed since the last run."}</b>
          <ul className="max-h-[90px] overflow-auto">{job.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </div>
      )}
      {known && (
        <div className="flex flex-wrap gap-x-3" aria-label="Panels of this job" role="status">
          {STATES.map(({ name, words, color }) => <span key={name}><span aria-hidden style={{ color }}>{"\u25a0"}</span> {words}: <b>{count(name)}</b></span>)}
        </div>
      )}
      {questions.length > 0 && (
        <>
          <span className="flex items-center justify-between gap-2">
            <b>Tick what has its answer</b>
            {job.message && <button className="mac-btn px-2" title="The questions that are still open, as text for an e-mail" onClick={() => void copy()}>{copied ? "Copied" : "Copy Questions"}</button>}
          </span>
          <span className="text-[11px] text-[#444]">{hint}</span>
          <ul className="flex max-h-[150px] flex-col gap-1 overflow-auto border border-[#bbb] p-1">
            {questions.map((q) => (
              <li key={q.text}>
                <label className="flex items-start gap-1">
                  <input type="checkbox" className="mt-[2px]" disabled={busy || !!amountAt(q.text)} checked={job.ticked.includes(q.text)} onChange={(e) => onTicked(e.target.checked ? [...job.ticked, q.text] : job.ticked.filter((x) => x !== q.text))} />
                  <span style={job.ticked.includes(q.text) ? { color: "#666" } : undefined}>
                    {q.no !== undefined && `${q.no}. `}{q.ask === false && "To look at yourself: "}{q.text}
                    {amountAt(q.text) && <i> {amountAt(q.text)}</i>}
                    {q.holds !== undefined && <i> {q.holds ? `Holds ${q.holds} panel${q.holds === 1 ? "" : "s"}.` : "Holds no panel."}</i>}
                  </span>
                </label>
                {q.same && q.no !== undefined && (
                  <label className="flex items-center gap-1 pl-4">
                    <input type="checkbox" disabled={busy} aria-label={`Same: ${q.no}`} checked={job.same.includes(q.no)} onChange={(e) => onSame(e.target.checked ? [...job.same, q.no!] : job.same.filter((k) => k !== q.no))} />
                    They are the same: count them once
                  </label>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {onRelease && known && (count("open") > 0 || count("released") > 0) && (
        <label className="flex flex-col" title="Numbers of the list, all of them, or none to take everything back. Only panels without an open question can be released.">
          <span>Release for cutting, once you have compared them with the sheets:</span>
          <input className="mac-field" aria-label="Panels to release" disabled={busy} value={job.release} placeholder={colors.length > 1 ? `${colors[0].name}: P-1, P-7` : "P-1, P-7 or all"} onChange={(e) => onRelease(e.target.value)} />
        </label>
      )}
    </div>
  );
}
