// The questions of a job that was saved before, to tick when they have their answer, and what the last run changed.
import { useState } from "react";
import { needsAmount } from "../state/panelJob";
import type { JobInHand } from "../state/savedJob";

export function JobAnswers({ job, busy, hint, onTicked }: { job: JobInHand; busy: boolean; /** What to change in this window before ticking. */ hint: string; onTicked(ticked: string[]): void }) {
  const [copied, setCopied] = useState(false);
  const questions = [...new Set([...(job.file.answered ?? []), ...(job.file.last?.questions ?? [])])];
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
      {questions.length > 0 && (
        <>
          <span className="flex items-center justify-between gap-2">
            <b>Tick what the job giver has answered</b>
            {job.message && <button className="mac-btn px-2" title="The questions that are still open, as text for an e-mail" onClick={() => void copy()}>{copied ? "Copied" : "Copy Questions"}</button>}
          </span>
          <span className="text-[11px] text-[#444]">{hint}</span>
          <ul className="flex max-h-[150px] flex-col gap-1 overflow-auto border border-[#bbb] p-1">
            {questions.map((q) => (
              <li key={q}>
                <label className="flex items-start gap-1">
                  <input type="checkbox" className="mt-[2px]" disabled={busy || needsAmount(q)} checked={job.ticked.includes(q)} onChange={(e) => onTicked(e.target.checked ? [...job.ticked, q] : job.ticked.filter((x) => x !== q))} />
                  <span style={job.ticked.includes(q) ? { color: "#666" } : undefined}>{q}{needsAmount(q) && <i> Type the amount at "Trim each edge" above, press Set and save the job again. 0 means nothing is trimmed.</i>}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
