// A panel of a saved job was damaged or cut wrong: its number goes in, and a ZIP with its cutting file and label comes out.
import { useState } from "react";
import { type Recut, recutLines } from "../state/recut";

export function RecutPanels({ busy, several, onRecut }: { busy: boolean; /** The job has several colors, which each have a P-1. */ several: boolean; /** Null: nothing was saved. */ onRecut(ask: { panels: string; wall: string; pieces: string }): Promise<Recut | null> }) {
  const [typed, setTyped] = useState({ panels: "", wall: "", pieces: "" });
  const [made, setMade] = useState<Recut | null>(null);
  const go = async () => {
    setMade(null);
    const r = await onRecut(typed);
    if (!r) return;
    setMade(r);
    setTyped({ panels: "", wall: "", pieces: "" });
  };
  const field = (key: keyof typeof typed, words: string, hint: string, title: string) => (
    <label className="flex flex-col" title={title}>
      <span>{words}</span>
      <input className="mac-field" aria-label={words} disabled={busy} value={typed[key]} placeholder={hint} onChange={(e) => setTyped({ ...typed, [key]: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && typed.panels.trim()) void go(); }} />
    </label>
  );
  return (
    <details className="border border-[#bbb] p-1">
      <summary className="cursor-pointer"><b>Cut a damaged panel again</b></summary>
      <div className="flex flex-col gap-1 pt-1">
        <span className="text-[11px] text-[#444]">Makes a cutting file and a label for just these panels, by the job as it was last saved. Its numbers, counts and sheets to buy stay the same.</span>
        {field("panels", "Damaged panels and how many", several ? "Oak: P-7 x 2" : "P-7 x 2, P-9", "Numbers as on the labels. Without a number behind it, one is cut.")}
        {field("wall", "Wall, if you know it", "as on the label", "Only needed when panels with this number hang on several walls. It then stands on the new label.")}
        {field("pieces", "Leftover pieces you have", "30x60; 24x48", "Width x height in inches, the width as the panel hangs. Left empty, the app looks at what its own sheet layouts leave over.")}
        <span><button className="mac-btn px-2" disabled={busy || !typed.panels.trim()} onClick={() => void go()}>Save Recut{"\u2026"}</button></span>
        {made && (
          <div className="border border-black p-1" role="status">
            <b>Recut {made.no} is saved.</b>
            <ul className="max-h-[110px] overflow-auto">{recutLines(made).map((t) => <li key={t}>{t}</li>)}</ul>
            <span className="text-[11px] text-[#444]">Save the whole job again, so that it remembers which leftover pieces are used.</span>
          </div>
        )}
      </div>
    </details>
  );
}
