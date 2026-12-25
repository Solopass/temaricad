// Arrange ▸ Room in Inside Corners: finds the corners that a round cutter leaves round, and bites them out so that a
// square part goes in. It stands at the side and stays open; the list follows the drawing.
import { useEffect, useMemo, useState } from "react";
import { execute } from "../api/registry";
import { viewportRef } from "../canvas/controller";
import type { ReliefStyle } from "../kernel/cornerRelief";
import { USUAL_CUTTER } from "../kernel/cutPaths";
import { isImperial } from "../kernel/panels";
import type { Id } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { askedCorners, planRelief, planSquare } from "../state/cornerRelief";
import { postNotice } from "../state/notices";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { formatLength } from "../kernel/units";
import { LengthField } from "./LengthField";
import { useEscape } from "./useEscape";

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const keyOf = (p: Vec2) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
const MOST = 100;

export function CornersDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const selection = useDocumentStore((s) => s.selection);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  // What was selected when the window opened: showing a corner selects its shape.
  const [picked, setPicked] = useState<ReadonlySet<Id>>(() => new Set(selection));
  const [only, setOnly] = useState(picked.size > 0);
  const [cutter, setCutter] = useState(() => askedCorners.cutter || (isImperial(doc.units) ? 6.35 : USUAL_CUTTER));
  const [style, setStyle] = useState<ReliefStyle>("dogbone");
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setPicked(new Set(useDocumentStore.getState().selection));
    setOnly(useDocumentStore.getState().selection.size > 0);
    setOff(new Set());
  }, [loadSeq]);

  const where = useMemo(() => (only ? { ids: picked } : {}), [only, picked]);
  const plan = useMemo(() => planRelief(doc, useDocumentStore.getState().index.ctx, { ...where, cutter, style }), [doc, where, cutter, style]);
  const bitten = useMemo(() => planSquare(doc, where).count, [doc, where]);
  const on = plan.done.filter((c) => !off.has(keyOf(c.at)));
  const run = (args: object) => {
    const ids = only ? { ids: [...picked].filter((id) => doc.entities.some((e) => e.id === id)) } : {};
    const r = execute(storeSession, "corners.relieve", { ...ids, ...args });
    if (!r.ok) return postNotice(r.error.message, "error");
    const d = r.data as { corners?: number; square?: number; thin?: string[] };
    postNotice(d.square ? `${n(d.square, "corner")} square again.` : `${n(d.corners!, "corner")} with room for the cutter.${d.thin ? ` ${d.thin[0]}` : ""}`);
  };
  const say = (p: Vec2) => `${formatLength(p.x, doc.units)}, ${formatLength(p.y, doc.units)}`;
  const show = (ids: Id[], at: Vec2) => viewportRef.current?.showPlace(ids, at);
  return (
    <div className="fixed right-4 top-16 z-[60]">
      <div className="mac-frame p-[3px]" role="dialog" aria-label="Room in Inside Corners" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex max-h-[calc(100vh-96px)] w-[380px] flex-col gap-2 overflow-auto p-4 text-[12px] [&>*]:shrink-0">
          <b>Room in Inside Corners</b>
          <p>A round cutter leaves inside corners round, so a part with square corners doesn't go in. This cuts them out a little further. Use it only where parts fit into each other: it changes the shape.</p>
          <LengthField label="Cutter width" value={cutter} min={0.5} max={100} width={64} onChange={setCutter} />
          <div className="flex flex-col gap-1">
            <label className="flex items-start gap-1">
              <input type="radio" name="corner-style" checked={style === "dogbone"} onChange={() => setStyle("dogbone")} />
              <span>
                <b>Dogbone</b>: across the corner. Takes the least material.
              </span>
            </label>
            <label className="flex items-start gap-1">
              <input type="radio" name="corner-style" checked={style === "tbone"} onChange={() => setStyle("tbone")} />
              <span>
                <b>T-bone</b>: into the longer side only. The shoulder of the other part can hide it.
              </span>
            </label>
          </div>
          <div className="flex items-center gap-1">
            <label className="flex items-center gap-1">
              <input type="radio" name="corner-what" checked={!only} onChange={() => setOnly(false)} />
              All shapes
            </label>
            <label className="flex flex-1 items-center gap-1">
              <input type="radio" name="corner-what" checked={only} disabled={!picked.size} onChange={() => setOnly(true)} />
              Only {picked.size ? n(picked.size, "selected shape") : "selected shapes"}
            </label>
            <button className="mac-btn px-1" disabled={!selection.size} title="Take what is selected in the drawing now" onClick={() => { setPicked(new Set(selection)); setOnly(true); }}>
              Use Selection
            </button>
          </div>
          <div className="border border-black p-2" role="status">
            <b>{plan.done.length ? `${n(plan.done.length, "corner")} to cut out${on.length < plan.done.length ? `, ${on.length} ticked` : ""}` : "No inside corners to cut out"}</b>
            {plan.switched > 0 && <div>{plan.switched} of them as T-bones, because two dogbones don't fit there.</div>}
            {!plan.done.length && !plan.left.length && !bitten && <div>Those of holes, notches and pockets count, not the outside corners of a part. Hide the layer of lines that aren't cut, such as the edge of the sheet.</div>}
            {bitten > 0 && <div>{n(bitten, "corner")} cut out already.</div>}
          </div>
          {plan.done.length > 0 && (
            <ul className="flex max-h-[160px] flex-col gap-1 overflow-auto">
              {plan.done.slice(0, MOST).map((c) => (
                <li key={keyOf(c.at)} className="flex items-center gap-1">
                  <label className="flex flex-1 items-center gap-1">
                    <input
                      type="checkbox"
                      checked={!off.has(keyOf(c.at))}
                      onChange={(e) => {
                        const next = new Set(off);
                        if (e.target.checked) next.delete(keyOf(c.at));
                        else next.add(keyOf(c.at));
                        setOff(next);
                      }}
                    />
                    {say(c.at)}
                  </label>
                  <button className="mac-btn px-1" onClick={() => show(c.ids, c.at)}>
                    Show
                  </button>
                </li>
              ))}
              {plan.done.length > MOST && <li>And {plan.done.length - MOST} more.</li>}
            </ul>
          )}
          {plan.left.length > 0 && (
            <div>
              <b>Left as they are</b>
              <ul className="flex max-h-[120px] flex-col gap-1 overflow-auto">
                {plan.left.slice(0, MOST).map((c, i) => (
                  <li key={i} className="flex items-start gap-1">
                    <span className="flex-1">
                      {say(c.at)}: {c.why}.
                    </span>
                    <button className="mac-btn px-1" onClick={() => show(c.ids, c.at)}>
                      Show
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button className="mac-btn" onClick={onClose}>
              Close
            </button>
            <button className="mac-btn" disabled={!bitten} title="Takes the extra room out, also before you choose another cutter" onClick={() => run({ remove: true })}>
              Make Square Again
            </button>
            <button className="mac-btn" disabled={!on.length} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={() => run({ cutter, style, ...(on.length < plan.done.length ? { at: on.map((c) => c.at) } : {}) })}>
              Cut Out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
