// Under the Approval step: what came back from the approver, which walls are free by it, and the changes that are not made
// yet. Only a person records an answer: no tool of an AI does.
import { useState } from "react";
import { openFile } from "../io/platform";
import { type Approval, type ApprovalResult, type ApprovalState, type AnswerTyped, RESULT_WORDS, changeWords, recordAnswer, changesMade } from "../state/approval";
import { today } from "../state/savedJob";

export interface SignedCopy {
  name: string;
  data: Uint8Array;
}
export function ApprovalAnswers({ approval, status, busy, onApproval, onSigned, onProblem }: { approval: Approval | undefined; /** Null until the job is worked out. */ status: ApprovalState | null; busy: boolean; onApproval(next: Approval): void; onSigned(copy: SignedCopy): void; onProblem(text: string): void }) {
  const [set, setSet] = useState<number>();
  const [result, setResult] = useState<ApprovalResult | "">("");
  const [by, setBy] = useState("");
  const [date, setDate] = useState(today);
  const [walls, setWalls] = useState<string[]>([]);
  const [panels, setPanels] = useState("");
  const [changes, setChanges] = useState([{ text: "", touches: "" }]);
  const [signed, setSigned] = useState<{ ext: string; data: Uint8Array; from: string } | null>(null);
  const sets = approval?.sets ?? [];
  const chosen = sets.find((s) => s.no === set) ?? sets[sets.length - 1];
  const wallsOfSet = [...new Set(chosen?.panels.map((p) => p.wall) ?? [])];
  const list = (s: string) => s.split(",").map((v) => v.trim()).filter(Boolean);
  const open = (approval?.answers ?? []).flatMap((a) => a.changes ?? []).filter((c) => !c.done);
  const choose = async () => {
    try {
      const f = await openFile([{ name: "Signed copy", extensions: ["pdf", "png", "jpg", "jpeg"] }]);
      if (!f) return;
      const ext = /\.(pdf|png|jpe?g)$/i.exec(f.name)?.[1].toLowerCase();
      if (!ext) return onProblem("The signed copy has to be a PDF or a picture.");
      setSigned({ ext, data: new Uint8Array(f.bytes), from: f.name });
    } catch (e) {
      onProblem((e as Error).message);
    }
  };
  const record = () => {
    try {
      if (!result) throw new Error("Choose what the answer is.");
      const file = signed ? `Signed approval ${(approval?.answers?.length ?? 0) + 1}.${signed.ext}` : undefined;
      const typed: AnswerTyped = { set: chosen.no, result, by, date, walls, panels: list(panels), changes: changes.map((c) => ({ text: c.text, touches: list(c.touches) })), ...(file ? { file } : {}) };
      const next = recordAnswer(approval, typed);
      if (signed) onSigned({ name: file!, data: signed.data });
      onApproval(next);
      setResult(""); setWalls([]); setPanels(""); setChanges([{ text: "", touches: "" }]); setSigned(null);
    } catch (e) {
      onProblem((e as Error).message);
    }
  };
  const needed = !!approval?.needed;
  return (
    <div className="flex shrink-0 flex-col gap-2" role="group" aria-label="Approval answers">
      <label className="flex items-start gap-1" title="With this on, nothing can be released or cut before an approver's answer is recorded here">
        <input type="checkbox" className="mt-[3px]" aria-label="Panels wait for approval" disabled={busy} checked={needed} onChange={(e) => onApproval({ ...approval, needed: e.target.checked })} />
        Panels wait until they are approved. Clear this if the job needs no approval.
      </label>
      {status && needed && (
        <div role="status" aria-label="Approved panels">
          <ul>{status.walls.map((w) => <li key={w.wall}>{w.wall}: <b>{w.approved}</b> of {w.panels} approved</li>)}</ul>
        </div>
      )}
      {status && status.stops.length > 0 && <div role="alert" className="border border-[#b00018] p-1 text-[#b00018]"><b>STOP</b><ul>{status.stops.map((t) => <li key={t}>{t}</li>)}</ul></div>}
      {(approval?.answers?.length ?? 0) > 0 && (
        <div>
          <b>Answers</b>
          <ul>{approval!.answers!.map((a, i) => (
            <li key={i}>Set {a.set}, {a.date}: {RESULT_WORDS[a.result].toLowerCase()} by {a.by}{a.walls || a.panels ? ` (${[...(a.walls ?? []), ...(a.panels ?? [])].join(", ")})` : ""}{a.file ? `, signed copy kept` : ""}
              <ul className="pl-3">{(a.changes ?? []).map((c) => <li key={c.no}>{changeWords(c)} {c.done ? <i>Made.</i> : <button type="button" className="mac-btn px-2" disabled={busy} aria-label={`Change ${c.no} made`} onClick={() => onApproval(changesMade(approval, [c.no]))}>Change Made</button>}</li>)}</ul>
            </li>
          ))}</ul>
          {open.length > 0 && <span className="text-[11px] text-[#444]">Change the panels first (Panels step), then press Change Made. What a change touches waits until then.</span>}
        </div>
      )}
      {!sets.length ? <span className="text-[11px] text-[#444]">When the set comes back, record the answer here. Make the set first.</span> : (
        <details className="border border-[#bbb] p-2">
          <summary className="cursor-pointer"><b>Record their answer</b></summary>
          <div className="flex flex-col gap-1 pt-1">
            <label className="flex items-center gap-1">To set <select className="mac-field" aria-label="Answer to set" value={chosen.no} onChange={(e) => { setSet(Number(e.target.value)); setWalls([]); }}>{sets.map((s) => <option key={s.no} value={s.no}>{s.no}, {s.date}</option>)}</select></label>
            {(Object.keys(RESULT_WORDS) as ApprovalResult[]).map((r) => <label key={r} className="flex items-center gap-1"><input type="radio" name="approvalResult" checked={result === r} onChange={() => setResult(r)} />{RESULT_WORDS[r]}</label>)}
            <label className="flex items-center gap-1">Who answered <input className="mac-field min-w-0" aria-label="Who answered" value={by} onChange={(e) => setBy(e.target.value)} /></label>
            <label className="flex items-center gap-1">Date <input className="mac-field" aria-label="Date of the answer" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            {wallsOfSet.length > 1 && <fieldset><legend>Only these walls (none ticked: all)</legend>{wallsOfSet.map((w) => <label key={w} className="mr-2 inline-flex items-center gap-1"><input type="checkbox" checked={walls.includes(w)} onChange={(e) => setWalls(e.target.checked ? [...walls, w] : walls.filter((q) => q !== w))} />{w}</label>)}</fieldset>}
            <label className="flex items-center gap-1">Only these panels <input className="mac-field min-w-0" aria-label="Only these panels" placeholder="none typed: all" value={panels} onChange={(e) => setPanels(e.target.value)} /></label>
            {result === "changes" && (
              <div className="flex flex-col gap-1">
                <b>The changes they marked</b>
                {changes.map((c, i) => (
                  <span key={i} className="flex gap-1">
                    <input className="mac-field min-w-0 flex-[2]" aria-label={`Change ${i + 1}: what`} placeholder="What is to change" value={c.text} onChange={(e) => setChanges(changes.map((q, k) => (k === i ? { ...q, text: e.target.value } : q)))} />
                    <input className="mac-field min-w-0 flex-1" aria-label={`Change ${i + 1}: walls or panels`} placeholder="P-7, North" value={c.touches} onChange={(e) => setChanges(changes.map((q, k) => (k === i ? { ...q, touches: e.target.value } : q)))} />
                  </span>
                ))}
                <span><button type="button" className="mac-btn px-2" onClick={() => setChanges([...changes, { text: "", touches: "" }])}>Another Change</button></span>
              </div>
            )}
            <span className="flex items-center gap-2"><button type="button" className="mac-btn px-2" disabled={busy} onClick={() => void choose()}>Add Signed Copy{"\u2026"}</button>{signed && <span>{signed.from}</span>}</span>
            <span><button type="button" className="mac-btn px-2" disabled={busy || !result || !by.trim() || !date.trim()} onClick={record}><b>Record Answer</b></button></span>
          </div>
        </details>
      )}
    </div>
  );
}
