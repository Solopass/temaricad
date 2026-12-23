// What a title block says, read from a file or from a command. Drawn by state/titleBlock.ts.
import type { TitleBlock } from "./types";

export const TITLE_TEXTS = ["title", "drawnBy", "date", "scale", "sheetNo"] as const;
/** Fields that only the side strip shows. */
export const STRIP_TEXTS = ["project", "address", "jobNo", "checkedBy", "status"] as const;
export const TITLE_FORMS = ["corner", "strip"] as const;
const MOST = 40;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A title block from outside. Anything that isn't as it should be is left out. */
export function readTitleBlock(raw: unknown): TitleBlock | undefined {
  if (!isObj(raw)) return undefined;
  const s = (o: Record<string, unknown>, k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const out: TitleBlock = { title: s(raw, "title"), drawnBy: s(raw, "drawnBy"), date: s(raw, "date"), scale: s(raw, "scale"), sheetNo: s(raw, "sheetNo") || "1" };
  if (raw.form === "strip") out.form = "strip";
  for (const k of STRIP_TEXTS) if (s(raw, k)) out[k] = s(raw, k);
  const list = (k: string) => (Array.isArray(raw[k]) ? (raw[k] as unknown[]).filter(isObj).slice(0, MOST) : []);
  const parties = list("parties").map((p) => ({ role: s(p, "role"), name: s(p, "name") })).filter((p) => p.role || p.name);
  const revisions = list("revisions").map((r) => ({ no: s(r, "no"), date: s(r, "date"), text: s(r, "text") })).filter((r) => r.no || r.date || r.text);
  if (parties.length) out.parties = parties;
  if (revisions.length) out.revisions = revisions;
  return out;
}

/** The lists as they are typed: one per line, "Architect: Name" and "1 | 2026-01-31 | Issued for review". */
export const partiesText = (t: TitleBlock) => (t.parties ?? []).map((p) => (p.role ? `${p.role}: ${p.name}` : p.name)).join("\n");
export const revisionsText = (t: TitleBlock) => (t.revisions ?? []).map((r) => `${r.no} | ${r.date} | ${r.text}`).join("\n");
const typed = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
export const partiesFrom = (text: string) =>
  typed(text).map((l) => {
    const at = l.indexOf(":");
    return at < 0 ? { role: "", name: l } : { role: l.slice(0, at).trim(), name: l.slice(at + 1).trim() };
  });
export const revisionsFrom = (text: string) =>
  typed(text).map((l) => {
    const [no = "", date = "", ...rest] = l.split("|").map((x) => x.trim());
    return { no, date, text: rest.join(" | ") };
  });
