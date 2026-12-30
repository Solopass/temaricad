// What the shop has already: pieces left over from earlier jobs, and the full sheets and pieces of this job that are cut. All
// go into the next Save Whole Job: released panels are cut from the pieces first, and what is cut is not laid out again.
import { leftoversArg } from "../state/jobFile";
import type { CutSheet } from "../state/fullSheets";

export function LeftoverPieces({ value, busy, onChange }: { value: string; busy: boolean; onChange(value: string): void }) {
  let wrong = "";
  try {
    leftoversArg(value);
  } catch (e) {
    wrong = (e as Error).message;
  }
  return (
    <label className="flex shrink-0 flex-col gap-1 border border-[#bbb] p-2">
      <b>Leftover pieces you have from earlier jobs</b>
      <input className="mac-field" aria-label="Leftover pieces" disabled={busy} value={value} placeholder="30x60; 24x48 x 3" onChange={(e) => onChange(e.target.value)} />
      <span className="text-[11px] text-[#444]">Can stay empty. Width x height in inches (the width as the panel hangs), and "x 3" for three alike. Only pieces of this color. Released panels are cut from them first, when you save the whole job. It needs the size of a full sheet. Keep a piece here after the shop has cut it, and mark it at Changes.</span>
      {wrong && <span className="text-[11px] text-[#b00018]">{wrong}</span>}
    </label>
  );
}

const onIt = (s: CutSheet) => s.panels.map((p) => `${p.mark}${p.count > 1 ? ` x ${p.count}` : ""}`).join(", ");

export function CutSheets({ last, cut, busy, onCut }: { /** The sheets of the last save that may be cut. */ last: CutSheet[]; /** Those marked as cut. */ cut: CutSheet[]; busy: boolean; onCut(cut: CutSheet[]): void }) {
  const earlier = cut.filter((c) => !last.some((s) => s.name === c.name));
  const mark = (sheet: CutSheet, times: number) => onCut([...cut.filter((c) => c.name !== sheet.name), ...(times ? [{ ...sheet, times }] : [])]);
  const row = (sheet: CutSheet, most: number, now: number) => (
    <li key={sheet.name} className="flex items-center gap-2">
      <select className="mac-field" aria-label={`${sheet.piece ? "Leftover piece" : "Sheet"} ${sheet.no}, how many are cut`} disabled={busy} value={now} onChange={(e) => mark(sheet, Number(e.target.value))}>
        {Array.from({ length: most + 1 }, (_, k) => <option key={k} value={k}>{k}</option>)}
      </select>
      <span className="min-w-0 truncate" title={`${sheet.name}\n${onIt(sheet)}`}>of {most} cut: <b>{sheet.piece ? sheet.name : `Sheet ${sheet.no}`}</b> with {onIt(sheet)}</span>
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
            {last.map((s) => row(s, s.times, cut.find((c) => c.name === s.name)?.times ?? 0))}
          </ul>
          {last.length > 1 && <button className="mac-btn mt-1 px-2" disabled={busy} onClick={() => onCut([...earlier, ...last])}>All of these are cut</button>}
        </>
      )}
    </div>
  );
}
