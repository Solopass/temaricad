// What was measured on site, in the cut list window: type a length, see what it changes, and choose which panels take it up.
import { useEffect, useMemo, useState } from "react";
import type { SiteSize, SiteTaker } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import type { CutList } from "../state/cutList";
import { measurePdf } from "../state/siteFiles";
import { MEASURE_FILE, type NumberedSpan, type SiteResult, type SpanNumber, optionWords, resultWords, siteItems, siteName, sitesOf, spanWords } from "../state/siteSizes";

const wordOf = (who: SiteTaker | undefined) => (who === undefined ? "ask" : typeof who === "string" ? who : "panels");

export function SiteSizes({ lists, known, sites, panel, pdf, busy, onSites, onLook, onProblem, onSave }: {
  lists: CutList[];
  known: SpanNumber[];
  sites: SiteSize[];
  /** The panel that was clicked: only the lengths over it are offered. */
  panel: { key: string; id: string } | null;
  pdf: string;
  busy: boolean;
  onSites(all: SiteSize[]): boolean;
  /** The length that is chosen, to show on the page. */
  onLook(s: NumberedSpan | null, go?: boolean): void;
  onProblem(text: string): void;
  onSave(data: Uint8Array): void;
}) {
  const [no, setNo] = useState<number | null>(null);
  const [measured, setMeasured] = useState("");
  const [instead, setInstead] = useState("");
  const now = useMemo(() => sitesOf(lists, known, sites), [lists, known, sites]);
  const { units } = lists[0];
  const say = (mm: number) => lengthText(mm, units);
  const ids = useMemo(() => new Map(lists.flatMap((l) => l.pieces.map((p) => [p.key, p.id] as const))), [lists]);
  const call = (key: string) => ids.get(key) || "a panel";
  const offered = panel ? now.spans.filter((s) => s.rows.some((r) => r.keys.includes(panel.key))) : now.spans;
  const chosen = offered.find((s) => s.no === no) ?? null;
  useEffect(() => onLook(chosen), [chosen?.no, lists]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onLook(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Every change is worked out before it is kept, with the sizes of all panels it touches. */
  const keep = (typed: { measured?: string; take?: string }, from = sites): boolean => {
    try {
      return onSites(sitesOf(lists, known, from, typed, [...ids].map(([key, id]) => ({ key, id }))).sites);
    } catch (e) {
      onProblem((e as Error).message);
      return false;
    }
  };
  const add = () => {
    if (busy) return;
    if (!chosen) return onProblem("Choose first which length was measured. Click a panel on the page to see only those that go over it.");
    if (!measured.trim()) return onProblem("Type what was measured.");
    if (!keep({ measured: `${siteName(chosen.no)} = ${measured}${instead.trim() ? ` for ${instead}` : ""}` })) return;
    setMeasured("");
    setInstead("");
  };
  const take = (r: SiteResult, word: string) => {
    if (word === "panels") return;
    const { who: _w, moves: _m, ...rest } = r.site;
    keep({}, sites.map((s) => (s.no === r.site.no ? { ...rest, ...(word === "ask" ? {} : { who: word as SiteTaker }) } : s)));
  };
  // Those of another color are worked out in the list that has their panels.
  const mine = new Set(now.results.filter((r) => r.state !== "lost").map((r) => r.site.no));
  const plain = (all: SiteSize[]) => JSON.stringify(all.filter((s) => mine.has(s.no)));
  const old = plain(now.sites) !== plain(sites);
  const notes = siteItems(now, lists, call).filter((q) => !q.ask);
  return (
    <details className="shrink-0 border border-[#bbb] p-2" open={sites.length > 0 || undefined}>
      <summary className="cursor-pointer"><b>Measured on site{sites.length ? ` (${sites.length})` : ""}</b></summary>
      <div className="flex flex-col gap-1 pt-1" role="group" aria-label="Measured on site">
        <span className="text-[11px] text-[#444]">Real walls differ from drawings. Type what was measured, then choose which panels take up the difference. Nothing changes before you choose.</span>
        <form className="flex flex-wrap items-center gap-x-2 gap-y-1" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <select className="mac-field min-w-0 max-w-full" aria-label="Which length was measured" disabled={busy} value={chosen ? chosen.no : ""} onChange={(e) => { const s = offered.find((q) => q.no === Number(e.target.value)) ?? null; setNo(s?.no ?? null); if (s) onLook(s, true); }}>
            <option value="">{panel ? `Lengths over ${panel.id || "this panel"} (${offered.length})` : `Which length (${offered.length})`}</option>
            {offered.map((s) => <option key={s.no} value={s.no}>{siteName(s.no)}: {say(s.drawn)}, {spanWords(s, call)}, page {s.page}</option>)}
          </select>
          <label className="flex items-center gap-1">Measured <input className="mac-field w-[84px]" aria-label="Measured length" disabled={busy} value={measured} onChange={(e) => setMeasured(e.target.value)} /></label>
          <label className="flex items-center gap-1" title="Only when you measured between other points than the ends of the panels: what the drawing says between those two points">where the drawing says <input className="mac-field w-[84px]" aria-label="What the drawing says there" disabled={busy} value={instead} placeholder={chosen ? say(chosen.drawn) : ""} onChange={(e) => setInstead(e.target.value)} /></label>
          <button type="submit" className="mac-btn px-2" disabled={busy}>Add</button>
        </form>
        {old && <span className="flex items-center gap-2 text-[#b00020]" role="status">Panels were corrected since. <button className="mac-btn px-2" disabled={busy} onClick={() => onSites(now.sites)}>Work Out Again</button></span>}
        {now.results.length > 0 && (
          <ul className="flex max-h-[220px] flex-col gap-1 overflow-auto border border-[#bbb] p-1">
            {now.results.map((r) => {
              const words = wordOf(r.site.who);
              return (
                <li key={r.site.no} className="flex flex-col">
                  <span className="flex items-start justify-between gap-2">
                    {r.span ? <button className="text-left underline" onClick={() => { setNo(r.site.no); onLook(r.span!, true); }}><b>{siteName(r.site.no)}</b>, {spanWords(r.span, call)}</button> : <b>{siteName(r.site.no)}</b>}
                    <button className="underline" aria-label={`Take ${siteName(r.site.no)} back`} disabled={busy} onClick={() => keep({}, sites.filter((s) => s.no !== r.site.no))}>Remove</button>
                  </span>
                  <span>Measured {say(r.site.measured)}{r.span ? `, drawn ${say(r.site.instead ?? r.span.drawn)}` : ""}. <span style={r.state === "open" || r.state === "against" ? { color: "#b00020" } : undefined}>{r.state === "lost" ? "Not in this list" : r.state === "open" ? "Which panels take up the difference?" : `${resultWords(r, lists, call)[0].toUpperCase()}${resultWords(r, lists, call).slice(1)}.`}</span></span>
                  {r.span && r.state === "open" && r.suggest && <span>Suggested: {optionWords(r.suggest, r.span, lists, call)}.</span>}
                  {r.span && (r.options.length > 0 || r.site.who !== undefined) && (
                    <select className="mac-field max-w-full" aria-label={`Who takes up ${siteName(r.site.no)}`} disabled={busy} value={words} onChange={(e) => take(r, e.target.value)}>
                      <option value="ask">Not decided yet</option>
                      {typeof r.site.who === "object" && <option value="panels">{r.site.who.map(call).join(", ")}</option>}
                      {typeof r.site.who === "string" && !r.options.some((o) => o.who === r.site.who) && <option value={r.site.who}>{r.site.who}</option>}
                      {r.options.filter((o) => typeof o.who === "string").map((o) => <option key={String(o.who)} value={String(o.who)}>{optionWords(o, r.span!, lists, call)}{o === r.suggest && r.state === "open" ? " (suggested)" : ""}</option>)}
                    </select>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {notes.map((q, i) => <span key={i} className="text-[11px]">{q.text}</span>)}
        <span><button className="mac-btn px-2" disabled={busy || !now.spans.length} title={`${MEASURE_FILE}: every length with its number and room to write. Save Whole Job has it too, with the numbers marked on the sheets.`} onClick={() => onSave(measurePdf(now.spans, units, pdf, call))}>Save List to Measure{"\u2026"}</button></span>
      </div>
    </details>
  );
}
