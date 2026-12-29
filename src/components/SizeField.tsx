// A length that may be left empty, which is not the same as zero. Shows what was typed as it is: other length fields round to
// what the drawing shows, which turns 7/32" into 1/4".
import { useEffect, useRef, useState } from "react";
import { lengthText } from "../kernel/readPanels";
import { parseLength } from "../kernel/units";

/** What to say when a field of the open window holds something that is no length. The cursor goes there. */
export function badSize(): string | null {
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input[aria-invalid="true"]');
  field?.focus();
  return field ? `"${field.value}" is not a length that fits here. Type it like ${field.dataset.like}, or empty the field.` : null;
}

interface Props {
  label: string;
  /** mm. Null: not given. */
  value: number | null;
  units: "in" | "mm";
  onChange(mm: number | null): void;
  /** What stands in the field while it is empty. */
  empty?: string;
  /** Red while it is empty. */
  needed?: boolean;
  min?: number;
  max?: number;
  width?: number;
  hint?: string;
  /** Only the field, for a table that names it elsewhere. */
  bare?: boolean;
  /** For who can't see the field, where the label alone stands beside several. */
  name?: string;
}
export function SizeField({ label, value, units, onChange, empty = "", needed, min = 0, max = 30_000, width = 64, hint, bare, name }: Props) {
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const lastSent = useRef<number | null>(value);
  useEffect(() => {
    if (value !== lastSent.current) {
      setText(null);
      setBad(false);
      lastSent.current = value;
    }
  }, [value]);
  const emit = (v: number | null) => {
    lastSent.current = v;
    onChange(v);
  };
  /** Counts while it is typed, so that a button need not be pressed twice. */
  const type = (now: string) => {
    setText(now);
    setBad(false);
    if (!now.trim()) return emit(null);
    const v = read(now);
    if (v !== null) emit(v);
  };
  const read = (t: string): number | null => {
    try {
      const v = parseLength(t, units === "in" ? "inches" : "mm");
      return v >= min && v <= max ? v : null;
    } catch {
      return null;
    }
  };
  const leave = () => {
    if (text === null) return;
    if (text.trim() && read(text) === null) {
      // It must not look as if the length before still counted.
      emit(null);
      return setBad(true);
    }
    setText(null);
  };
  const like = units === "in" ? '2 1/2"' : "60";
  return (
    <label className="inline-flex items-center gap-1" title={bad ? `Type a length like ${like}${max < 30_000 ? `, at most ${lengthText(max, units)}` : ""}.` : hint}>
      {!bare && label}
      <input className="mac-field" style={{ width, borderColor: bad || (needed && value === null) ? "#d6001c" : undefined }} aria-label={name ?? label} aria-invalid={bad} data-like={like} value={text ?? (value === null ? "" : lengthText(value, units))} placeholder={empty} onChange={(e) => type(e.target.value)} onBlur={leave} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); leave(); } }} />
    </label>
  );
}
