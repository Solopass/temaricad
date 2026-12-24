// Attributes: pen weight, dash, colour and fill. With a selection they edit it;
// they always set the defaults for new objects.
import type { LineEnding, StyleRef } from "../kernel/types";
import { useEffect, useRef, useState } from "react";
import { PATTERNS, patternById } from "../kernel/hatch";
import { FADE, materialById } from "../kernel/materials";
import { DASH_PATTERNS } from "../canvas/render";
import { selectedOnSheet, useSheetSelection } from "../state/sheetText";
import { canSelect } from "../state/selection";
import { useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { COLORS, PEN_WEIGHTS, styleSelection } from "../state/attributes";
import { Palette } from "./Palette";

/** A colour box that changes the drawing once, when the picker closes, not at every shade on the way. */
function ColorField({ label, value, onChange }: { label: string; value: string; onChange(v: string): void }) {
  const [draft, setDraft] = useState(value);
  const box = useRef<HTMLInputElement>(null);
  const done = useRef(onChange);
  done.current = onChange;
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    // React's onChange is the browser's "input" event; the real "change" comes once, at the end.
    const el = box.current;
    const save = () => done.current(el!.value);
    el?.addEventListener("change", save);
    return () => el?.removeEventListener("change", save);
  }, []);
  return <input ref={box} type="color" aria-label={label} value={draft} onChange={(e) => setDraft(e.target.value)} />;
}

export function AttributesPalette({ onClose }: { onClose(): void }) {
  const settings = useToolStore((s) => s.settings);
  const set = useToolStore((s) => s.setSetting);
  // Show the first selected object's attributes when there is a selection.
  useSheetSelection((s) => s.ids);
  const first = useDocumentStore((s) => {
    const [word] = selectedOnSheet();
    if (word) return JSON.stringify({ style: word.style ?? {}, text: true, callout: !!word.callout });
    for (const e of s.doc.entities) if (s.selection.has(e.id) && canSelect(s.doc, e)) return JSON.stringify({ style: e.style ?? {}, text: e.kind === "text", callout: e.kind === "text" && !!e.callout });
    return null;
  });
  const kinds: { style: StyleRef; text: boolean; callout: boolean } | null = first ? JSON.parse(first) : null;
  const sel = kinds?.style ?? null;
  const pen = sel?.penWeight ?? settings.penWeight;
  const dash = sel ? (sel.dash || "solid") : settings.dash;
  const color = sel ? (sel.color ?? "") : settings.color;
  const fill = sel ? (sel.fill ?? "") : settings.fill;
  const fillScale = sel?.fillScale ?? 1;
  const startCap = sel ? (sel.startEnding ?? "") : settings.startEnding;
  const endCap = sel ? (sel.endEnding ?? "") : settings.endEnding;
  const caps: [string, string][] = [
    ["", "None"],
    ["arrow", "Arrow"],
    ["open", "Open"],
    ["tick", "Tick"],
    ["dot", "Dot"],
  ];

  const apply = (changes: Partial<StyleRef>, defaults: () => void) => {
    defaults();
    if (sel) styleSelection(changes);
  };

  return (
    <Palette id="attributes" title="Attributes" initial={{ x: Math.max(200, window.innerWidth - 196), y: 396 }} onClose={onClose}>
      <div className="flex w-[176px] flex-col gap-1 p-2">
        {sel && <p className="text-[10px] text-[#666]">Editing the selection</p>}
        <label className="flex items-center justify-between">
          Pen
          <select className="mac-field w-[100px]" value={String(pen)} onChange={(e) => apply({ penWeight: +e.target.value }, () => set("penWeight", +e.target.value))}>
            {!PEN_WEIGHTS.includes(pen) && <option value={String(pen)}>{pen.toFixed(2)} mm</option>}
            {PEN_WEIGHTS.map((w) => (
              <option key={w} value={w}>
                {w.toFixed(2)} mm
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center justify-between">
          Line
          <select className="mac-field w-[100px]" value={dash} onChange={(e) => apply({ dash: e.target.value === "solid" ? "" : e.target.value }, () => set("dash", e.target.value))}>
            {Object.keys(DASH_PATTERNS).map((d) => (
              <option key={d} value={d}>
                {d[0].toUpperCase() + d.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center justify-between">
          Colour
          <select className="mac-field w-[100px]" value={color} onChange={(e) => apply({ color: e.target.value }, () => set("color", e.target.value))}>
            {!COLORS.some(([v]) => v === color) && <option value={color}>{color}</option>}
            {COLORS.map(([v, name]) => (
              <option key={v} value={v}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center justify-between">
          Fill
          <select className="mac-field w-[100px]" value={fill} onChange={(e) => apply({ fill: e.target.value, fillColor: undefined, fillTo: undefined }, () => set("fill", e.target.value))}>
            <option value="">None</option>
            {[false, true].map((painted) => (
              <optgroup key={String(painted)} label={painted ? "Materials" : "Patterns"}>
                {PATTERNS.filter((p) => !!p.painted === painted).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {sel && (fill === "solid" || patternById(fill)?.painted) && (
          <span className="flex items-center justify-between">
            {fill === FADE ? "From, to" : "Fill colour"}
            <span className="flex gap-1">
              <ColorField label="Fill colour" value={sel.fillColor ?? materialById(fill)?.color ?? (sel.color || "#808080")} onChange={(fillColor) => styleSelection({ fillColor })} />
              {fill === FADE && <ColorField label="Fade to" value={sel.fillTo ?? "#ffffff"} onChange={(fillTo) => styleSelection({ fillTo })} />}
            </span>
          </span>
        )}
        {sel && patternById(fill)?.painted && !sel.fillMap && (
          <label className="flex items-center justify-between">
            Direction
            <select className="mac-field w-[100px]" value={String(sel.fillAngle ?? 0)} onChange={(e) => styleSelection({ fillAngle: +e.target.value || undefined })}>
              {[0, 45, 90, 135, 180, 270, ...([0, 45, 90, 135, 180, 270].includes(sel.fillAngle ?? 0) ? [] : [sel.fillAngle!])].map((a) => (
                <option key={a} value={a}>
                  {Math.round(a * 10) / 10}°
                </option>
              ))}
            </select>
          </label>
        )}
        {sel && fill && fill !== FADE && (
          <label className="flex items-center justify-between">
            Pattern size
            <select className="mac-field w-[100px]" value={String(fillScale)} onChange={(e) => styleSelection({ fillScale: +e.target.value === 1 ? undefined : +e.target.value })}>
              {[0.25, 0.5, 1, 2, 4, 8, ...([0.25, 0.5, 1, 2, 4, 8].includes(fillScale) ? [] : [fillScale])].map((k) => (
                <option key={k} value={k}>
                  × {k}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-center justify-between">
          Start
          <select className="mac-field w-[100px]" value={startCap} onChange={(e) => apply({ startEnding: (e.target.value || undefined) as LineEnding | undefined }, () => set("startEnding", (e.target.value || "") as "" | LineEnding))}>
            {caps.map(([v, name]) => (
              <option key={v} value={v}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center justify-between">
          End
          <select className="mac-field w-[100px]" value={endCap} onChange={(e) => apply({ endEnding: (e.target.value || undefined) as LineEnding | undefined }, () => set("endEnding", (e.target.value || "") as "" | LineEnding))}>
            {caps.map(([v, name]) => (
              <option key={v || "none"} value={v}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {sel && (startCap || endCap || kinds?.callout) && (
          <label className="flex items-center justify-between">
            Arrow size
            <select className="mac-field w-[100px]" value={String(sel.endingSize ?? 3.2)} onChange={(e) => styleSelection({ endingSize: +e.target.value === 3.2 ? undefined : +e.target.value })}>
              {[1, 1.5, 2, 2.5, 3.2, 4, 5, 8, ...([1, 1.5, 2, 2.5, 3.2, 4, 5, 8].includes(sel.endingSize ?? 3.2) ? [] : [sel.endingSize!])].map((k) => (
                <option key={k} value={k}>
                  {k} mm
                </option>
              ))}
            </select>
          </label>
        )}
        {kinds?.text && (
          <label className="flex items-center gap-1">
            <input type="checkbox" aria-label="Bold" checked={!!sel?.bold} onChange={(e) => styleSelection({ bold: e.target.checked || undefined })} />
            Bold text
          </label>
        )}
        <p className="text-[10px] leading-tight text-[#666]">Arrows sit on open lines, arcs and curves. Fills apply to closed shapes and walls.</p>
      </div>
    </Palette>
  );
}
