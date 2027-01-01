// What the shop has already: pieces left over from earlier jobs, and the full sheets and pieces of this job that are cut. All
// go into the next Save Whole Job: released panels are cut from the pieces first, and what is cut is not laid out again.
import { useState } from "react";
import { isTauri, openFile, readChosen } from "../io/platform";
import { leftoversArg, readJobZip } from "../state/jobFile";
import type { CutSheet, Leftover } from "../state/fullSheets";

export function LeftoverPieces({ value, busy, several = false, priorCount = 0, onChange, onLoadPrior, onClearPrior }: { value: string; busy: boolean; /** The job has several colors: a typed piece doesn't say which it is of. */ several?: boolean; priorCount?: number; onChange(value: string): void; onLoadPrior?(pieces: Leftover[], from: string): void; onClearPrior?(): void }) {
  const [loadError, setLoadError] = useState("");
  let wrong = "";
  try {
    leftoversArg(value);
  } catch (e) {
    wrong = (e as Error).message;
  }
  const readZip = (bytes: Uint8Array, name: string) => {
    if (!onLoadPrior) return;
    setLoadError("");
    try {
      const saved = readJobZip(bytes, name);
      const pieces = saved.job.last?.leftovers ?? [];
      if (!pieces.length) {
        setLoadError(`"${name}" has no leftover pieces from its last run.`);
        return;
      }
      onLoadPrior(pieces, name);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  };
  const loadFromJob = async () => {
    if (!onLoadPrior) return;
    setLoadError("");
    try {
      const f = await openFile([{ name: "Saved job", extensions: ["zip"] }]);
      if (f) readZip(new Uint8Array(f.bytes), f.name);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  };
  return (
    <div className="flex shrink-0 flex-col gap-1 border border-[#bbb] p-2" role="group" aria-label="Leftover pieces from earlier jobs">
      {several && !value.trim() ? <b>Leftover pieces you have from earlier jobs</b> : (
        <label className="flex flex-col gap-1">
          <b>Leftover pieces you have from earlier jobs</b>
          <input className="mac-field" aria-label="Leftover pieces" disabled={busy} value={value} placeholder="30x60; 24x48 x 3" onChange={(e) => onChange(e.target.value)} />
        </label>
      )}
      {onLoadPrior && (
        <span className="flex flex-wrap items-center gap-2 text-[11px]">
          <label className="mac-btn cursor-pointer px-2" onClick={(e) => { if (isTauri()) { e.preventDefault(); if (!busy) void loadFromJob(); } }}>
            Load from Saved Job{"\u2026"}
            <input type="file" accept=".zip" aria-label="Load leftovers from saved job ZIP" disabled={busy} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void readChosen(f).then((b) => readZip(b, f.name)).catch((x: Error) => setLoadError(x.message)); e.target.value = ""; }} />
          </label>
          {priorCount > 0 && (
            <>
              <span>{priorCount} carried from earlier job{priorCount === 1 ? "" : "s"}.</span>
              {onClearPrior && <button type="button" className="underline" disabled={busy} onClick={onClearPrior}>Clear</button>}
            </>
          )}
        </span>
      )}
      {several ? <span className="text-[11px] text-[#444]">Can stay empty. With several colors, load the pieces from a saved job, which knows the color of each.{value.trim() ? " Take out what is typed above." : ""}</span> : <span className="text-[11px] text-[#444]">Can stay empty. Width x height in inches (the width as the panel hangs), and "x 3" for three alike. Only pieces of this color. Released panels are cut from them first, when you save the whole job. It needs the size of a full sheet. Keep a piece here after the shop has cut it, and mark it at Changes.</span>}
      {wrong && <span className="text-[11px] text-[#b00018]">{wrong}</span>}
      {loadError && <span className="text-[11px] text-[#b00018]">{loadError}</span>}
    </div>
  );
}

const onIt = (s: CutSheet) => s.panels.map((p) => `${p.mark}${p.count > 1 ? ` x ${p.count}` : ""}`).join(", ");

export function CutSheets({ last, cut, busy, several = false, onCut }: { /** The sheets of the last save that may be cut. */ last: CutSheet[]; /** Those marked as cut. */ cut: CutSheet[]; busy: boolean; /** Of several colors: each line says which it is. */ several?: boolean; onCut(cut: CutSheet[]): void }) {
  const earlier = cut.filter((c) => !last.some((s) => s.name === c.name));
  const mark = (sheet: CutSheet, times: number) => onCut([...cut.filter((c) => c.name !== sheet.name), ...(times ? [{ ...sheet, times }] : [])]);
  const row = (sheet: CutSheet, most: number, now: number) => (
    <li key={sheet.name} className="flex items-center gap-2">
      <select className="mac-field" aria-label={`${sheet.piece ? "Leftover piece" : "Sheet"} ${sheet.no}, how many are cut`} disabled={busy} value={now} onChange={(e) => mark(sheet, Number(e.target.value))}>
        {Array.from({ length: most + 1 }, (_, k) => <option key={k} value={k}>{k}</option>)}
      </select>
      <span className="min-w-0 truncate" title={`${sheet.name}\n${onIt(sheet)}`}>of {most} cut: <b>{sheet.piece ? sheet.name : `Sheet ${sheet.no}`}</b>{several && sheet.color && !sheet.piece ? ` (${sheet.color})` : ""} with {onIt(sheet)}</span>
    </li>
  );
  return (
    <div className="shrink-0 border border-[#bbb] p-2" aria-label="Sheets already cut">
      <b>Full sheets and leftover pieces already cut</b>
      {!last.length && !earlier.length ? (
        <p>After Save Whole Job with cutting files, the full sheets and leftover pieces that may be cut are listed here. Mark those the shop has cut, so their panels are not laid out again.</p>
      ) : (
        <>
          <p className="text-[11px] text-[#444]">Mark what the shop has cut, by the numbers of the last saved files. Then save the whole job again: the new files leave those panels out.</p>
          <ul className="flex max-h-[130px] flex-col gap-1 overflow-auto">
            {earlier.map((c) => row(c, c.times, c.times))}
            {last.map((s) => {
              const now = cut.find((c) => c.name === s.name)?.times ?? 0;
              return row(s, Math.max(s.times, now), now);
            })}
          </ul>
          {last.length > 1 && <button className="mac-btn mt-1 px-2" disabled={busy} onClick={() => onCut([...earlier, ...last])}>All of these are cut</button>}
        </>
      )}
    </div>
  );
}
