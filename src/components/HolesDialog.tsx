// Arrange ▸ Panel Holes: copies the hole pattern of some panels to others, says what it wasn't sure of, dimensions the
// holes from the edges, and checks the holes of all panels. It stands at the side and stays open, and the lists follow every change of the drawing.
import { useEffect, useMemo, useState } from "react";
import { execute } from "../api/registry";
import { viewportRef } from "../canvas/controller";
import { EDGES, type Edge, farthestApart } from "../kernel/holePattern";
import { sizeText } from "../kernel/panels";
import type { Id } from "../kernel/types";
import { type HoleDoubt, type HolePanel, checkHoles, copyHoles, findHoles, panelsFor } from "../state/panelHoles";
import { panelsToDimension } from "../state/holeDims";
import { postNotice } from "../state/notices";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { LengthField } from "./LengthField";
import { useEscape } from "./useEscape";

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const named = (ps: { name: string }[]) => (ps.length > 10 ? `${ps.slice(0, 10).map((p) => p.name).join(", ")} and ${ps.length - 10} more` : ps.map((p) => p.name).join(", "));

export function HolesDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const selection = useDocumentStore((s) => s.selection);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  const [from, setFrom] = useState<Id[]>([]);
  const [to, setTo] = useState<Id[]>([]);
  const [own, setOwn] = useState(false);
  const [edges, setEdges] = useState<Record<Edge, number>>({ left: 50, right: 50, top: 50, bottom: 50 });
  const [spacing, setSpacing] = useState(0);
  const [replace, setReplace] = useState(false);
  const [fixed, setFixed] = useState(0);
  const [thickness, setThickness] = useState(0);
  const [each, setEach] = useState(false);
  const [measured, setMeasured] = useState<{ made: number; panels: number; crowded: { panel: string; ids: Id[] }[]; notes: string[] } | null>(null);
  /** What the last copy wasn't sure of. It stays until the next one. */
  const [last, setLast] = useState<{ holes: number; panels: number; doubts: HoleDoubt[] } | null>(null);
  // Another drawing: these panels are gone.
  useEffect(() => {
    setFrom([]);
    setTo([]);
    setLast(null);
    setMeasured(null);
  }, [loadSeq]);

  const found = useMemo(() => findHoles(doc, useDocumentStore.getState().index.ctx, fixed || undefined), [doc, fixed]);
  const pick = (ids: Id[]) => found.panels.filter((p) => ids.includes(p.e.id));
  const sources = pick(from).filter((p) => p.holes.length);
  const targets = pick(to);
  /** Panels among what is selected: their outlines, or what is on them. */
  const chosen = (holes: boolean): HolePanel[] => {
    const ps = panelsFor(doc, found, [...selection], useDocumentStore.getState().index.ctx).panels;
    return holes ? ps.filter((p) => p.holes.length) : ps;
  };
  const take = (set: (ids: Id[]) => void, holes: boolean) => {
    const ps = chosen(holes);
    if (!ps.length) return postNotice(holes ? "Select one or more panels that have holes. Holes are circles inside a closed outline." : "Select the panels that get the holes. A panel is a closed outline.", "error");
    set(ps.map((p) => p.e.id));
    setLast(null);
  };
  const ready = sources.some((p) => p.holes.length > 1) && targets.length > 0;
  const options = { ...(own ? { edges } : {}), ...(spacing ? { spacing } : {}), replace, ...(fixed ? { fixed } : {}) };
  const plan = useMemo(() => (ready ? copyHoles(doc, found, sources, targets, options, () => "preview") : null), [doc, found, from, to, own, edges, spacing, replace]); // eslint-disable-line react-hooks/exhaustive-deps
  const check = useMemo(() => checkHoles(doc, found, thickness ? { thickness } : {}), [doc, found, thickness]);
  const usual = useMemo(() => (sources.length ? farthestApart(sources.map((p) => ({ name: p.name, rings: p.rings, width: 0, height: 0, beside: { left: false, right: false, top: false, bottom: false }, holes: p.holes.map((h) => ({ at: h.c, fixed: h.fixed })) }))) : null), [found, from]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = () => {
    if (!plan) return;
    const r = execute(storeSession, "holes.copy", { from: sources.map((p) => p.e.id), to: targets.map((p) => p.e.id), ...options });
    if (!r.ok) return postNotice(r.error.message, "error");
    const d = r.data as { created: number; panels: unknown[]; doubts: { panels: string[]; message: string; holes?: Id[] }[] };
    setLast({ holes: d.created, panels: d.panels.length, doubts: d.doubts.map((x) => ({ panels: x.panels, text: x.message, holes: x.holes ?? [] })) });
    setTo([]);
  };
  const picked = chosen(true);
  const toMeasure = picked.length ? picked : panelsToDimension(found);
  const measure = () => {
    const r = execute(storeSession, "draw.holeDims", { panels: toMeasure.map((p) => p.e.id), each });
    if (!r.ok) return postNotice(r.error.message, "error");
    const d = r.data as { created: Id[]; panels: string[]; crowded?: { panel: string; ids: Id[] }[]; notes: string[] };
    // The crowded ones are listed with a button instead.
    setMeasured({ made: d.created.length, panels: d.panels.length, crowded: d.crowded ?? [], notes: d.notes.filter((x) => !x.includes("no free place")) });
  };
  const show = (ids: Id[], at?: { x: number; y: number }) => viewportRef.current?.showPlace(ids, at);
  const idsOf = (d: HoleDoubt) => (d.holes.some((id) => id !== "preview") ? d.holes : found.panels.filter((p) => d.panels.includes(p.name)).map((p) => p.e.id));
  const doubtList = (list: HoleDoubt[]) => (
    <ul className="flex flex-col gap-1">
      {list.map((d, i) => (
        <li key={i} className="flex items-start gap-1">
          <span className="flex-1">
            <b>{named(d.panels.map((name) => ({ name })))}:</b> {d.text}
          </span>
          <button className="mac-btn px-1" onClick={() => show(idsOf(d))}>
            Show
          </button>
        </li>
      ))}
    </ul>
  );
  const row = (label: string, ps: HolePanel[], press: () => void, empty: string) => (
    <div className="flex items-start gap-1">
      <b className="w-[36px]">{label}</b>
      <span className="flex-1">{ps.length ? named(ps) : empty}</span>
      <button className="mac-btn px-1" aria-label={`${label}: use selection`} disabled={!selection.size} title="Take the panels that are selected in the drawing now" onClick={press}>
        Use Selection
      </button>
    </div>
  );
  return (
    <div className="fixed right-4 top-16 z-[60]">
      <div className="mac-frame p-[3px]" role="dialog" aria-label="Panel Holes" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex max-h-[calc(100vh-96px)] w-[400px] flex-col gap-2 overflow-auto p-4 text-[12px] [&>*]:shrink-0">
          <b>Panel Holes</b>
          <p>Gives panels the hole pattern of others, also when their sizes differ. Select panels in the drawing, then press the button.</p>
          {row("From", sources, () => take(setFrom, true), "panels that have their holes")}
          {row("To", targets, () => take(setTo, false), "panels that get them")}
          <label className="flex items-center gap-1" title="For panels at a window or at the foot of the wall, where the distance is often another one.">
            <input type="checkbox" checked={own} onChange={(e) => setOwn(e.target.checked)} />
            Other distances to the edges
          </label>
          {own && (
            <div className="ml-5 grid grid-cols-2 gap-1">
              {EDGES.map((e) => (
                <LengthField key={e} label={e[0].toUpperCase() + e.slice(1)} value={edges[e]} min={1} max={1000} width={72} onChange={(v) => setEdges((s) => ({ ...s, [e]: v }))} />
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span title="Counts across and up. 0: as far as on the panels the holes come from, each way by itself.">
              <LengthField label="Most between holes" value={spacing} min={0} max={3000} width={72} onChange={(v) => setSpacing(v && Math.max(50, v))} />
            </span>
            {!spacing && usual && <span className="text-[var(--text-dim)]">{`0: ${sizeText(usual.across.most, doc.units)} across, ${sizeText(usual.up.most, doc.units)} up`}</span>}
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              Replace holes that are there
            </label>
          </div>
          {plan && (
            <div className="border border-black p-2" role="status">
              {plan.done.length > 0 && (
                <ul className="max-h-[120px] overflow-auto">
                  {plan.done.map((d) => (
                    <li key={d.panel.e.id}>
                      <b>{d.panel.name}</b>: {n(d.holes.length, "hole")}, {n(d.columns, "column")} and {n(d.rows, "row")}
                    </li>
                  ))}
                </ul>
              )}
              {plan.skipped.map((x) => (
                <div key={x.panel.e.id}>
                  <b>{x.panel.name}</b> gets none: {x.why}.
                </div>
              ))}
            </div>
          )}
          {plan && plan.doubts.length > 0 && (
            <div>
              <b style={{ color: "#d6001c" }}>Not sure about</b>
              {doubtList(plan.doubts)}
            </div>
          )}
          <div className="flex justify-end">
            <button className="mac-btn" disabled={!plan?.done.length} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={copy}>
              Copy Holes
            </button>
          </div>
          {last && (
            <div className="border border-black p-2" role="status">
              <b>
                {n(last.holes, "hole")} drawn on {n(last.panels, "panel")}.
              </b>
              {last.doubts.length > 0 && (
                <>
                  <div style={{ color: "#d6001c" }}>Look at these before anyone drills:</div>
                  {doubtList(last.doubts)}
                </>
              )}
            </div>
          )}
          <hr className="border-black" />
          <b>Dimensions</b>
          <p>Measures from the edges of the panels to the holes and from hole to hole. Press again after a change to replace them.</p>
          <div>{toMeasure.length ? `${picked.length ? "Selected" : "Nothing selected, so"}: ${named(toMeasure)}` : "No panel has holes yet."}</div>
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1" title="Otherwise panels in line with the same places share one row of dimensions.">
              <input type="checkbox" checked={each} onChange={(e) => setEach(e.target.checked)} />
              All of them on every panel
            </label>
            <button className="mac-btn" disabled={!toMeasure.length} onClick={measure}>
              Dimension Holes
            </button>
          </div>
          {measured && (
            <div className="border border-black p-2" role="status">
              <b>
                {n(measured.made, "dimension")} on {n(measured.panels, "panel")}.
              </b>
              {measured.crowded.length > 0 && (
                <ul className="flex flex-col gap-1">
                  {measured.crowded.map((x, i) => (
                    <li key={i} className="flex items-start gap-1">
                      <span className="flex-1">
                        <b>{x.panel}:</b> no free place, so a number or line lies over something. Drag it away.
                      </span>
                      <button className="mac-btn px-1" onClick={() => show(x.ids)}>
                        Show
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {measured.notes.map((x) => (
                <div key={x}>{x}</div>
              ))}
            </div>
          )}
          <hr className="border-black" />
          <b>Check of all panels</b>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span title="With it, holes too far from the edges or from each other are found too. 0: not known.">
              <LengthField label="Panel thickness" value={thickness} min={0} max={100} width={64} onChange={setThickness} />
            </span>
            <span title="0: told by their layer, or by their size.">
              <LengthField label="Fixed holes are" value={fixed} min={0} max={30} width={64} onChange={setFixed} />
            </span>
          </div>
          <div>
            {check.holes ? (
              <b style={{ color: check.problems.length ? "#d6001c" : "#00642d" }}>{check.problems.length ? `${n(check.problems.length, "thing")} to look at` : "Nothing wrong found"}</b>
            ) : (
              <b>No holes found</b>
            )}
            <div>
              {n(check.panels, "panel")}, {n(check.holes, "hole")}
              {found.fixedBy ? `, ${check.fixed} of them fixed` : ""}.
            </div>
          </div>
          {check.problems.length + check.notes.length > 0 && (
            <ul className="flex flex-col gap-1">
              {[...check.problems, ...check.notes.map((x) => ({ ...x, at: undefined }))].slice(0, 100).map((p, i) => (
                <li key={i} className="flex items-start gap-1">
                  <span className={`flex-1 ${i < check.problems.length ? "" : "text-[#444]"}`}>{p.message}</span>
                  {p.ids.length > 0 && (
                    <button className="mac-btn px-1" onClick={() => show(p.ids, p.at)}>
                      Show
                    </button>
                  )}
                </li>
              ))}
              {check.problems.length + check.notes.length > 100 && <li>And {check.problems.length + check.notes.length - 100} more.</li>}
            </ul>
          )}
          <p className="text-[11px] text-[#444]">An engineer has to agree with the holes before anyone drills.</p>
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
