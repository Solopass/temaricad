// A button that asks for a PDF: the file window of the system in the app, that of the browser elsewhere.
import { isTauri, openFile, readChosen } from "../io/platform";

export function PdfButton({ label, name, busy, title, onFile, onProblem }: { label: string; /** What it is called for a screen reader. */ name: string; busy: boolean; title?: string; onFile(f: { name: string; path: string | null; bytes: Uint8Array }): void; onProblem(text: string): void }) {
  const pick = async () => {
    try {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (f) onFile({ name: f.name, path: f.path, bytes: new Uint8Array(f.bytes) });
    } catch (e) {
      onProblem((e as Error).message);
    }
  };
  return (
    <label className="mac-btn shrink-0 cursor-pointer" title={title} aria-disabled={busy} style={busy ? { opacity: 0.5 } : undefined} onClick={(e) => { if (isTauri()) { e.preventDefault(); if (!busy) void pick(); } }}>
      {label}{"\u2026"}
      <input type="file" accept=".pdf" aria-label={name} disabled={busy} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void readChosen(f).then((b) => onFile({ name: f.name, path: null, bytes: b })).catch((x: Error) => onProblem(x.message)); e.target.value = ""; }} />
    </label>
  );
}
