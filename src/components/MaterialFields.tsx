// Fields the 3D View and 3D Wall windows share: material with its grain, and the layer of the drawing.
import { MATERIALS } from "../kernel/materials";
import { useDocumentStore } from "../state/useDocumentStore";

interface Look {
  material?: string;
  grain?: "x" | "y" | "z";
}

export function MaterialFields({ value, onChange }: { value: Look; onChange(fields: Look & { color?: string }): void }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <label className="flex items-center gap-1">
        Material
        {/* Another material starts in its own colour. */}
        <select className="mac-field w-[112px]" aria-label="Material" value={value.material ?? ""} onChange={(e) => onChange({ material: e.target.value || undefined, color: undefined, ...(e.target.value ? {} : { grain: undefined }) })}>
          <option value="">Plain colour</option>
          {MATERIALS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      {value.material && (
        <label className="flex items-center gap-1">
          Grain
          <select className="mac-field w-[84px]" aria-label="Grain" value={value.grain ?? ""} onChange={(e) => onChange({ grain: (e.target.value || undefined) as Look["grain"] })}>
            <option value="">Longest way</option>
            <option value="x">To the right</option>
            <option value="y">To the back</option>
            <option value="z">Up</option>
          </select>
        </label>
      )}
    </div>
  );
}

export function LayerField({ value, onChange }: { value?: string; onChange(layer: string | undefined): void }) {
  const layers = useDocumentStore((s) => s.doc.layers);
  return (
    <label className="flex items-center justify-between gap-2">
      Layer
      <select className="mac-field w-[200px]" aria-label="Layer" value={layers.some((l) => l.id === value) ? value : ""} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">The view's own layer</option>
        {layers.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  );
}
