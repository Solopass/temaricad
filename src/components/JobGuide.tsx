// The parts of the Panel Job window that the cut list window doesn't have: the row of steps, where a job starts, its questions,
// and releasing panels. CutListDialog puts them around the page and the list.
import { useState } from "react";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import { type CutRow, STEPS, type StepId, type StepNow, unsettled } from "../state/jobSteps";
import type { Place } from "../state/firstCheck";
import type { JobKindName } from "../state/savedJob";
import { NOT_RIGHT, STATES, stateName } from "../state/openQuestions";
import { type JobItem, amountStep, questionsOf, wordingOf } from "../state/panelJob";

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const GREEN = "#007a33";

/** All steps in a row, each with a check mark or what is open. */
export function JobSteps({ steps, step, onStep }: { steps: StepNow[]; step: StepId; onStep(to: StepId): void }) {
  return (
    <nav aria-label="Steps of this job" className="flex gap-1">
      {steps.map((s, i) => (
        <button key={s.id} type="button" className="mac-btn min-w-0 flex-1 text-left" style={{ padding: "3px 8px" }} aria-pressed={s.id === step} aria-current={s.id === step ? "step" : undefined} disabled={!s.ready} title={s.open} onClick={() => onStep(s.id)}>
          <b className="block truncate">{i + 1}. {s.name}{s.state === "done" && <span aria-label="done" style={{ color: s.id === step ? undefined : GREEN }}> {"\u2713"}</span>}</b>
          <span className="block truncate text-[11px]">{s.open ?? (s.state === "done" ? "done" : "when something changes")}</span>
        </button>
      ))}
    </nav>
  );
}
export const stepTodo = (step: StepId, steps = STEPS) => steps.find((s) => s.id === step)!.todo;

/** At the start of a job: which of the three kinds it is. */
export function JobKind({ kind: now, busy, onKind }: { kind: JobKindName; busy: boolean; onKind(to: JobKindName): void }) {
  const kind = (mine: JobKindName, name: string, what: string) => (
    <label className="flex items-start gap-1">
      <input type="radio" name="job-kind" className="mt-[3px]" aria-label={name} disabled={busy} checked={now === mine} onChange={() => onKind(mine)} />
      <span><b>{name}.</b> {what}</span>
    </label>
  );
  return (
    <fieldset className="flex shrink-0 flex-col gap-1 border border-[#bbb] p-2">
      <b>What is this job?</b>
      {kind("list", "Cut panels", "Counts the panels on the sheets and makes the cut list and the cutting files.")}
      {kind("holes", "Add holes to panels", "For a sheet where some panels show their holes and others have none yet.")}
      {kind("trim", "Estimate folded trim", "For cornices, fascias and soffits: from lengths and a profile to panels, sheets and joints.")}
    </fieldset>
  );
}

/** Every question of the job, to go to its place, to settle, and to send to somebody else. */
export function JobQuestions({ items, settled, ticked, pdf, busy, onTicked, onSame, onShow, onStep, onOnce, steps = STEPS, what = "list", noHolds = false }: { items: JobItem[]; /** Answered before, so the last look did not bring them. */ settled: string[]; ticked: string[]; pdf: string; busy: boolean; onTicked(all: string[]): void; /** Leaves the second drawing of something out. */ onSame(leave: string[], color: string): void; onShow(p: Place): void; onStep(to: StepId): void; /** For a job with holes: the numbers that count once. */ onOnce?(once: string[]): void; steps?: typeof STEPS; what?: "list" | "holes" | "estimate"; /** An estimate has no panels that could wait. */ noHolds?: boolean }) {
  const [at, setAt] = useState<{ no: number; place: number } | null>(null);
  const [copied, setCopied] = useState("");
  // The wait for approval has its own step.
  const shown = items.filter((q) => !q.approval);
  const left = unsettled(shown, ticked);
  const message = questionsOf(left, pdf);
  const tick = (text: string, on: boolean) => onTicked(on ? [...ticked, text] : ticked.filter((t) => t !== text));
  const show = (q: JobItem) => {
    const place = at?.no === q.no ? (at.place + 1) % q.places.length : 0;
    setAt({ no: q.no, place });
    onShow(q.places[place]);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(message);
    } catch {
      setCopied("");
    }
  };
  const row = (q: JobItem) => {
    const text = wordingOf(q);
    const step = (q as { step?: StepId }).step ?? amountStep(q.text);
    const done = ticked.includes(text);
    const holds = new Set(q.holds).size;
    return (
      <li key={q.no} className="flex flex-col gap-1 border-b border-[#ddd] py-1" style={done ? { color: "#666" } : undefined}>
        <span><b>{q.no}.</b> {text}{!noHolds && <i> {holds ? `Holds ${n(holds, "panel")}.` : "Holds no panel."}</i>}</span>
        <span className="flex flex-wrap items-center gap-2">
          {q.same && "leave" in q.same && !done ? (
            <>
              <button className="mac-btn px-2" disabled={busy} title="The second place is left out of the list. Click a panel there to count it again." onClick={() => onSame((q.same as { leave: string[] }).leave, (q.same as { color: string }).color)}>Same: Count Once</button>
              <button className="mac-btn px-2" disabled={busy} title="Both stay in the list" onClick={() => tick(text, true)}>Different: Keep Both</button>
            </>
          ) : q.same && "once" in q.same && onOnce && !done ? (
            <>
              <button className="mac-btn px-2" disabled={busy} title="The second drawing gets no holes of its own" onClick={() => onOnce((q.same as { once: string[] }).once)}>Same: Count Once</button>
              <button className="mac-btn px-2" disabled={busy} title="Both get holes" onClick={() => tick(text, true)}>Different: Keep Both</button>
            </>
          ) : step ? (
            <button className="mac-btn px-2" disabled={busy} onClick={() => onStep(step)}>Fill It In: {steps.find((s) => s.id === step)?.name}</button>
          ) : (
            <label className="flex items-center gap-1"><input type="checkbox" disabled={busy} checked={done} aria-label={`${q.ask ? "Answered" : "Looked at"}: ${q.no}`} onChange={(e) => tick(text, e.target.checked)} />{q.ask ? "Answered" : "I looked"}, and the {what} {what === "holes" ? "are" : "is"} right</label>
          )}
          {q.places.length > 0 && <button className="mac-btn px-2" onClick={() => show(q)}>Show{q.places.length > 1 ? ` ${at?.no === q.no ? at.place + 1 : 1} of ${q.places.length}` : ""}</button>}
        </span>
      </li>
    );
  };
  const group = (title: string, all: JobItem[]) => all.length > 0 && <div><b>{title}</b><ul>{all.map(row)}</ul></div>;
  // Things to know that hold nothing would only stand in the way of what does.
  const [asks, looks, know] = [shown.filter((q) => q.ask), shown.filter((q) => !q.ask && (noHolds || q.holds.length)), shown.filter((q) => !noHolds && !q.ask && !q.holds.length)];
  const old = settled.filter((t) => ticked.includes(t));
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Questions of this job">
      <span className="flex items-center justify-between gap-2">
        <b role="status">{left.some((q) => q.ask || noHolds || q.holds.length) ? `${n(left.filter((q) => q.ask).length, "question")} open, ${n(left.filter((q) => !q.ask && (noHolds || q.holds.length)).length, "thing")} to look at` : "Nothing is open."}</b>
        {message && <button className="mac-btn px-2" title="The open questions as text, for whoever knows the answer" onClick={() => void copy()}>{copied === message ? "Copied" : "Copy Questions"}</button>}
      </span>
      {group("To answer", asks)}
      {group("To look at yourself", looks)}
      {know.length > 0 && <details><summary className="cursor-pointer"><b>Good to know ({know.length})</b></summary><ul>{know.map((q) => <li key={q.no} className="py-1">{wordingOf(q)}{q.places.length > 0 && <button className="mac-btn ml-1 px-2" onClick={() => show(q)}>Show</button>}</li>)}</ul></details>}
      {old.length > 0 && <div><b>Settled before</b><ul>{old.map((t) => <li key={t}><label className="flex items-start gap-1 text-[#666]"><input type="checkbox" className="mt-[2px]" checked disabled={busy} onChange={() => tick(t, false)} />{t}</label></li>)}</ul></div>}
    </div>
  );
}

/** How many panels are in each state. The page shows them in the same colors. */
export function StateLegend({ rows }: { rows: CutRow[] }) {
  const of = { released: rows.reduce((s, r) => s + r.released, 0), open: rows.reduce((s, r) => s + r.free - r.released, 0), waiting: rows.reduce((s, r) => s + r.count - r.free, 0) };
  return (
    <div className="flex shrink-0 flex-wrap gap-x-3" aria-label="Panels of this job">
      {STATES.map(({ name, words, color }) => <span key={name}><span aria-hidden style={{ color }}>{"\u25a0"}</span> {words}: <b>{of[name]}</b></span>)}
    </div>
  );
}
export const statePaint = (s: Parameters<typeof stateName>[0]) => STATES.find((q) => q.name === stateName(s))!.color;

const waitsFor = (waits: number[], approval?: number) => {
  const others = waits.filter((k) => k !== approval);
  return [...(others.length ? [`no. ${others.join(", ")}`] : []), ...(others.length < waits.length ? ["approval"] : [])].join(" and ");
};
/** Every number of the list with a button to release it. Only a person presses it: no command does the same. */
export function ReleasePanels({ approvalNo, rows, units, busy, picked, onRelease, onBack, onShow }: { /** The number under which panels wait for approval. */ approvalNo?: number; rows: CutRow[]; units: SheetUnits; busy: boolean; picked: ReadonlySet<string>; onRelease(keys: string[]): void; onBack(keys: string[]): void; onShow(row: CutRow): void }) {
  const several = new Set(rows.map((r) => r.color)).size > 1;
  const free = rows.filter((r) => r.free > r.released);
  const out = rows.filter((r) => r.released);
  return (
    <div className="flex flex-col gap-1" role="group" aria-label="Release panels">
      <p className="text-[11px] text-[#444]">{NOT_RIGHT} Panels that you don't release stay marked in the files.</p>
      <div className="max-h-[260px] overflow-auto border border-[#bbb]">
        <table className="w-full text-left [&_td]:px-1 [&_th]:px-1">
          <thead><tr><th>Panel</th><th>Face</th><th className="text-right">Count</th><th>State</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-[#ddd]">
                <td><button className="underline" title="Show it on the page" onClick={() => onShow(r)}><b>{r.id}</b></button>{several ? ` ${r.name}` : ""}</td>
                <td>{lengthText(r.width, units)} x {lengthText(r.height, units)}</td>
                <td className="text-right">{r.count}</td>
                <td>{[...(r.released ? [`${r.released} released`] : []), ...(r.free > r.released ? [`${r.free - r.released} to compare`] : []), ...(r.count > r.free ? [`${r.count - r.free} ${r.count - r.free === 1 ? "waits" : "wait"} for ${waitsFor(r.waits, approvalNo)}`] : [])].join(", ")}</td>
                <td className="whitespace-nowrap text-right">
                  {r.free > r.released && <button className="mac-btn px-2" aria-label={`Release ${r.id}`} disabled={busy} onClick={() => onRelease([r.key])}>Release</button>}
                  {r.released > 0 && <button className="mac-btn px-2" aria-label={`Take ${r.id} back`} disabled={busy} onClick={() => onBack([r.key])}>Take Back</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="flex flex-wrap gap-2">
        {free.length > 1 && <button className="mac-btn px-2" disabled={busy} title="Only after you have compared each of them with the sheets" onClick={() => onRelease(free.map((r) => r.key))}>I Compared Them All: Release {n(free.reduce((s, r) => s + r.free - r.released, 0), "Panel")}</button>}
        {out.length > 1 && <button className="mac-btn px-2" disabled={busy} onClick={() => onBack(out.map((r) => r.key))}>Take All Back</button>}
        {picked.size > 0 && <span className="text-[11px] text-[#444]">Counts once the job is saved.</span>}
      </span>
    </div>
  );
}
