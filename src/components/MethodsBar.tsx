// Context bar under the menus: the active tool's Methods plus the settings
// that Method uses (width, sides, radius, angle).
import { useEffect } from "react";
import { toolDef } from "../tools/defs";
import { useToolStore } from "../state/useToolStore";
import { LengthField } from "./LengthField";
import { useDocumentStore } from "../state/useDocumentStore";
import { BUILTIN_SYMBOLS } from "../kernel/builtinSymbols";
import { ToolIcon } from "./Icons";

function Choice({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange(v: string): void }) {
  return (
    <label className="inline-flex items-center gap-1">
      {label}
      <select className="mac-field" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function symbolChoices(): [string, string][] {
  const own = useDocumentStore.getState().doc.symbols;
  const seen = new Set(own.map((s) => s.id));
  return [...own, ...BUILTIN_SYMBOLS.filter((b) => !seen.has(b.id))].map((s) => [s.id, s.name]);
}

/** The symbol to show: the setting, or the first available one when it names a deleted symbol. */
export function effectiveSymbolId(id: string, choices: [string, string][]): string {
  return choices.some(([v]) => v === id) ? id : (choices[0]?.[0] ?? id);
}

export function MethodsBar() {
  useDocumentStore((s) => s.doc.symbols); // re-render when symbols change
  const tool = useToolStore((s) => s.tool);
  const method = useToolStore((s) => s.methods[s.tool]);
  const settings = useToolStore((s) => s.settings);
  const setMethod = useToolStore((s) => s.setMethod);
  const set = useToolStore((s) => s.setSetting);
  const def = toolDef(tool);
  const symbolId = effectiveSymbolId(settings.symbolId, symbolChoices());
  useEffect(() => {
    if (symbolId !== settings.symbolId) set("symbolId", symbolId);
  }, [symbolId, settings.symbolId, set]);

  return (
    <div className="flex h-[28px] items-center gap-2 border-b border-black bg-white px-2">
      <ToolIcon id={tool} />
      <b className="mr-1">{def.label}</b>
      <div className="flex" role="radiogroup" aria-label="Method">
        {def.methods.map((m, i) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={m.id === method}
            className="border border-black px-2 py-[1px]"
            style={{
              marginLeft: i ? -1 : 0,
              background: m.id === method ? "#000" : "#fff",
              color: m.id === method ? "#fff" : "#000",
              borderRadius: def.methods.length === 1 ? 4 : i === 0 ? "4px 0 0 4px" : i === def.methods.length - 1 ? "0 4px 4px 0" : 0,
            }}
            onClick={() => setMethod(tool, m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div className="ml-2 flex items-center gap-3">
        {tool === "select" && (
          <Choice
            label="Filter"
            value={settings.selectFilter || "all"}
            options={[
              ["all", "All objects"],
              ["line", "Lines"],
              ["doubleLine", "Double Lines"],
              ["arc", "Arcs"],
              ["circle", "Circles"],
              ["ellipse", "Ellipses"],
              ["rect", "Rectangles"],
              ["polygon", "Polygons"],
              ["polyline", "Polylines"],
              ["spline", "Curves"],
              ["text", "Text"],
              ["dimension", "Dimensions"],
              ["wall", "Walls"],
              ["symbol", "Symbols"],
              ["guide", "Guides"],
            ]}
            onChange={(v) => set("selectFilter", v)}
          />
        )}
        {tool === "doubleLine" && (
          <>
            <LengthField label="Width" value={settings.doubleLineWidth} min={0.001} onChange={(v) => set("doubleLineWidth", v)} />
            <label className="inline-flex items-center gap-1">
              <input type="checkbox" checked={settings.doubleLineCaps} onChange={(e) => set("doubleLineCaps", e.target.checked)} />
              End caps
            </label>
          </>
        )}
        {tool === "rect" && <LengthField label="Corner radius" value={settings.cornerRadius} min={0} onChange={(v) => set("cornerRadius", v)} />}
        {tool === "polygon" && <LengthField label="Sides" kind="count" width={40} value={settings.polygonSides} min={3} max={64} onChange={(v) => set("polygonSides", v)} />}
        {((tool === "arc" && method === "startEndRadius") || (tool === "circle" && method === "ttr")) && (
          <LengthField label="Radius" value={settings.arcRadius} min={0.001} onChange={(v) => set("arcRadius", v)} />
        )}
        {tool === "guide" && method === "angled" && <LengthField label="Angle" kind="angle" width={60} value={settings.guideAngle} onChange={(v) => set("guideAngle", v)} />}
        {tool === "wall" && method !== "opening" && (
          <>
            <LengthField label="Thickness" value={settings.wallThickness} min={0.001} onChange={(v) => set("wallThickness", v)} />
            <Choice
              label="Draw along"
              value={settings.wallJustify}
              options={[
                ["center", "Center"],
                ["left", "Left face"],
                ["right", "Right face"],
              ]}
              onChange={(v) => set("wallJustify", v as "center" | "left" | "right")}
            />
          </>
        )}
        {tool === "wall" && method === "opening" && <LengthField label="Opening width" value={settings.openingWidth} min={0.001} onChange={(v) => set("openingWidth", v)} />}
        {tool === "offset" && (
          <LengthField label="Distance (0 = through point)" value={settings.offsetDistance} min={0} onChange={(v) => set("offsetDistance", v)} />
        )}
        {(tool === "fillet" || tool === "chamfer") && (
          <Choice
            label="Trim"
            value={settings.trimMode}
            options={[
              ["both", "Both"],
              ["first", "First only"],
              ["none", "No trim"],
            ]}
            onChange={(v) => set("trimMode", v as "both" | "first" | "none")}
          />
        )}
        {tool === "text" && (
          <>
            <LengthField label="Height (paper)" width={60} value={settings.textHeight} min={0.1} onChange={(v) => set("textHeight", v)} />
            <Choice
              label="Align"
              value={settings.textAlign}
              options={[
                ["left", "Left"],
                ["center", "Center"],
                ["right", "Right"],
              ]}
              onChange={(v) => set("textAlign", v as "left" | "center" | "right")}
            />
            <LengthField label="Angle" kind="angle" width={60} value={settings.textRotation} onChange={(v) => set("textRotation", v)} />
          </>
        )}
        {tool === "symbol" && (
          <>
            <Choice
              label="Symbol"
              value={symbolId}
              options={[...symbolChoices()]}
              onChange={(v) => set("symbolId", v)}
            />
            <LengthField label="Scale" kind="number" width={40} value={settings.symbolScale} min={0.01} onChange={(v) => set("symbolScale", v)} />
            <LengthField label="Rotation" kind="angle" width={60} value={settings.symbolRotation} onChange={(v) => set("symbolRotation", v)} />
          </>
        )}
        {tool === "fillet" && <LengthField label="Radius" value={settings.filletRadius} min={0} onChange={(v) => set("filletRadius", v)} />}
        {tool === "lengthen" && method === "delta" && <LengthField label="Delta" value={settings.lengthenDelta} onChange={(v) => set("lengthenDelta", v)} />}
        {tool === "lengthen" && method === "percent" && <LengthField label="Percent" kind="number" width={56} value={settings.lengthenPercent} min={1} onChange={(v) => set("lengthenPercent", v)} />}
        {tool === "lengthen" && method === "total" && <LengthField label="Total" value={settings.lengthenTotal} min={0.1} onChange={(v) => set("lengthenTotal", v)} />}
        {tool === "match" &&
          (
            [
              ["matchPen", "Pen"],
              ["matchColor", "Colour"],
              ["matchDash", "Pattern"],
              ["matchEndings", "Endings"],
              ["matchFill", "Fill"],
              ["matchLayer", "Layer"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="inline-flex items-center gap-1">
              <input type="checkbox" checked={settings[key] !== false} onChange={(e) => set(key, e.target.checked)} />
              {label}
            </label>
          ))}
        {tool === "chamfer" && (
          <>
            <LengthField label="Distance 1" value={settings.chamferD1} min={0} onChange={(v) => set("chamferD1", v)} />
            <label className="inline-flex items-center gap-1">
              <input type="checkbox" checked={settings.chamferByAngle} onChange={(e) => set("chamferByAngle", e.target.checked)} />
              By angle
            </label>
            {settings.chamferByAngle ? (
              <LengthField key="chamfer-angle" label="Angle" kind="angle" width={60} value={settings.chamferAngle} min={0.1} max={89.9} onChange={(v) => set("chamferAngle", v)} />
            ) : (
              <LengthField key="chamfer-d2" label="Distance 2" value={settings.chamferD2} min={0} onChange={(v) => set("chamferD2", v)} />
            )}
          </>
        )}
      </div>
    </div>
  );
}
