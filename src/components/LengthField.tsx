// Numeric field that accepts unit expressions (12'-4 3/8", 24 + 3/16, 1.5m)
// and shows its value in the drawing's units. Commits on Enter or blur.
import { useEffect, useRef, useState } from "react";
import { formatLength, parseAngle, parseLength, parseNumber } from "../kernel/units";
import { useDocumentStore } from "../state/useDocumentStore";

interface Props {
  value: number;
  onChange(v: number): void;
  kind?: "length" | "angle" | "count" | "number";
  width?: number;
  min?: number;
  max?: number;
  label?: string;
  /** Told when what is typed can't be read, and when that is over. */
  onBad?(bad: boolean): void;
}

export function LengthField({ value, onChange, kind = "length", width = 80, min, max, label, onBad }: Props) {
  const units = useDocumentStore((s) => s.doc.units);
  const show = (v: number) => (kind === "length" ? formatLength(v, units) : kind === "angle" ? `${+v.toFixed(4)}°` : kind === "number" ? String(+v.toFixed(4)) : String(v));
  const [text, setText] = useState(show(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(show(value));
    setBad(false);
  }, [value, units, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const tell = useRef(onBad);
  tell.current = onBad;
  useEffect(() => {
    if (!bad) return;
    tell.current?.(true);
    return () => tell.current?.(false);
  }, [bad]);

  const skipCommit = useRef(false);
  const commit = () => {
    if (skipCommit.current) return;
    try {
      let v = kind === "length" ? parseLength(text, units) : kind === "angle" ? (parseAngle(text) * 180) / Math.PI : kind === "number" ? parseNumber(text) : Math.round(parseNumber(text));
      // A huge angle passes the parser and overflows when it is converted.
      if (!Number.isFinite(v)) throw new Error("Invalid number");
      if (min !== undefined) v = Math.max(min, v);
      if (max !== undefined) v = Math.min(max, v);
      setBad(false);
      onChange(v);
      setText(show(v));
    } catch {
      setBad(true);
    }
  };

  /** Only for the blur of this moment: it doesn't come when the window isn't the front one, and the next typed value must still count. */
  const leave = (field: HTMLInputElement) => {
    skipCommit.current = true;
    field.blur();
    skipCommit.current = false;
  };

  return (
    <label className="inline-flex items-center gap-1">
      {label && <span>{label}</span>}
      <input
        className="mac-field"
        style={{ width, borderColor: bad ? "#d6001c" : undefined }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit();
            // Already committed: the blur that follows must not call onChange a second time.
            leave(e.target as HTMLInputElement);
          }
          if (e.key === "Escape") {
            setText(show(value));
            setBad(false);
            leave(e.target as HTMLInputElement);
          }
        }}
      />
    </label>
  );
}
