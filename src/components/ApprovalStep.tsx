// The Approval step of the Panel Job window: what the cover says, what to look at first, and the button that makes the set to
// send out (state/approvalSet). Company details are remembered on this computer for the next job.
import { useState } from "react";
import { openFile } from "../io/platform";
import { type Attach, MOST_PAGES, kindsOf } from "../state/approvalDetails";
import { DETAIL_KINDS, DETAIL_TITLES } from "../kernel/panelDetails";
import { type ApprovalInfo, MOST_LOGO, forApprover } from "../state/approvalSet";
import { type JobItem, wordingOf } from "../state/panelJob";

const KEY = "temaricad:approvalCompany";
const OWN = ["company", "address", "phone", "logo", "drawnBy"] as const;

/** What was typed for an earlier job about the company itself. */
export function rememberedCompany(): ApprovalInfo {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(OWN.flatMap((k) => (typeof kept[k] === "string" ? [[k, kept[k]]] : [])));
  } catch {
    return {};
  }
}
export function rememberCompany(info: ApprovalInfo) {
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(OWN.flatMap((k) => (info[k] ? [[k, info[k]]] : [])))));
  } catch {
    // Without storage it is typed again.
  }
}
/** Only what was filled in. */
export const filledIn = (info: ApprovalInfo): ApprovalInfo => Object.fromEntries(Object.entries(info).filter(([, v]) => (typeof v === "string" ? v.trim() : v !== undefined)));
/** "1, 3" as page numbers; undefined for all. */
const pagesTyped = (t: string) => {
  const k = t.split(/[\s,]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return k.length ? k : undefined;
};

type Typed = "company" | "address" | "phone" | "job" | "jobAddress" | "sentTo" | "ref" | "drawnBy" | "material" | "thickness";
const FIELDS: [Typed, string, string][] = [
  ["company", "Your company", "Printed on every sheet"],
  ["address", "Your address", ""],
  ["phone", "Your phone", ""],
  ["job", "Job", "Its name or the customer"],
  ["jobAddress", "Job address", ""],
  ["sentTo", "Sent to", "Who is to approve it"],
  ["ref", "Ref. no.", ""],
  ["drawnBy", "Drawn by", ""],
  ["material", "Material", "Such as ACM or phenolic"],
  ["thickness", "Thickness", "Such as 4 mm"],
];

export function ApprovalStep({ info, onInfo, items, busy, message, onMake, onOwn, onProblem }: { info: ApprovalInfo; onInfo(next: ApprovalInfo): void; /** Null until the questions are looked up. */ items: JobItem[] | null; busy: boolean; /** To send with the PDF, once one is made. */ message: string; onMake(): void; /** The user's own PDF of details, or null to take it off. */ onOwn(file: { name: string; bytes: Uint8Array } | null): void; onProblem(text: string): void }) {
  const [copied, setCopied] = useState(false);
  const chooseLogo = async () => {
    try {
      const f = await openFile([{ name: "Picture", extensions: ["png", "jpg", "jpeg"] }]);
      if (!f) return;
      if (f.bytes.length > MOST_LOGO) return onProblem(`The logo has to be smaller than ${MOST_LOGO / 1024} KB.`);
      const bytes = new Uint8Array(f.bytes);
      const type = bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
        ? "png"
        : bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
          ? "jpeg"
          : null;
      if (!type) return onProblem("The logo has to be a PNG or a JPEG picture.");
      let binary = "";
      for (let k = 0; k < bytes.length; k += 0x8000) binary += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
      onInfo({ ...info, logo: `data:image/${type};base64,${btoa(binary)}` });
    } catch (e) {
      onProblem((e as Error).message);
    }
  };
  const chooseOwn = async () => {
    try {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (f) onOwn({ name: f.name, bytes: new Uint8Array(f.bytes) });
    } catch (e) {
      onProblem((e as Error).message);
    }
  };
  const kinds = kindsOf(info.attachKinds);
  const open = items?.filter((q) => !q.ask && !q.approval && q.holds.length) ?? [];
  const asks = items?.filter(forApprover) ?? [];
  const own = items?.filter((q) => q.ask && !forApprover(q)) ?? [];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      onProblem("The message could not be copied. Select it and copy it by hand.");
    }
  };
  return (
    <div className="flex shrink-0 flex-col gap-2" role="group" aria-label="Approval set">
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
        {FIELDS.map(([k, label, hint]) => (
          <label key={k} className="contents">
            <span>{label}</span>
            <input className="mac-field min-w-0" aria-label={label} value={info[k] ?? ""} placeholder={hint} onChange={(e) => onInfo({ ...info, [k]: e.target.value })} />
          </label>
        ))}
      </div>
      <span className="flex items-center gap-2">
        <button type="button" className="mac-btn px-2" disabled={busy} onClick={() => void chooseLogo()}>{info.logo ? "Change Logo\u2026" : "Add Logo\u2026"}</button>
        {info.logo && <><img src={info.logo} alt="Your logo" style={{ maxHeight: 28, maxWidth: 120 }} /><button type="button" className="mac-btn px-2" onClick={() => onInfo({ ...info, logo: undefined })}>Remove</button></>}
      </span>
      <div className="flex flex-col gap-1" role="group" aria-label="How the panels attach">
        <b>How the panels attach</b>
        <label className="flex items-center gap-2">General details
          <select className="mac-field" aria-label="General attachment details" value={info.attach ?? ""} onChange={(e) => onInfo({ ...info, attach: (e.target.value || undefined) as Attach | undefined })}>
            <option value="">None</option>
            <option value="composite">Composite panels</option>
            <option value="phenolic">Phenolic panels</option>
            <option value="both">Both</option>
          </select>
        </label>
        <label className="flex items-center gap-2">Note
          <input className="mac-field min-w-0 flex-1" aria-label="Note on how the panels attach" value={info.attachmentDetails ?? ""} maxLength={160} placeholder="such as: on aluminum rails, by others" onChange={(e) => onInfo({ ...info, attachmentDetails: e.target.value })} />
        </label>
        {info.attach && (
          <>
            <span className="text-[11px] text-[#444]">They are marked "Typical, to be confirmed": they are not your system, and no engineer has checked them.</span>
            <div className="grid grid-cols-2 gap-x-2">
              {DETAIL_KINDS.map((k) => (
                <label key={k} className="flex items-center gap-1">
                  <input type="checkbox" checked={kinds.includes(k)} disabled={kinds.length === 1 && kinds[0] === k} onChange={(e) => onInfo({ ...info, attachKinds: DETAIL_KINDS.filter((q) => (q === k ? e.target.checked : kinds.includes(q))) })} />
                  {DETAIL_TITLES[k].charAt(0) + DETAIL_TITLES[k].slice(1).toLowerCase()}
                </label>
              ))}
            </div>
          </>
        )}
        <span className="flex flex-wrap items-center gap-2">
          <button type="button" className="mac-btn px-2" disabled={busy} title="Pages of your own standard details, from a PDF" onClick={() => void chooseOwn()}>{info.own ? "Change Your Details\u2026" : "Add Your Own Details\u2026"}</button>
          {info.own && (
            <>
              <span>{info.own.name}</span>
              <label className="flex items-center gap-1">Pages
                <input key={info.own.name} className="mac-field w-20" aria-label="Pages of your details" placeholder="All" defaultValue={info.own.pages?.join(", ") ?? ""} onChange={(e) => onInfo({ ...info, own: { name: info.own!.name, ...(pagesTyped(e.target.value) ? { pages: pagesTyped(e.target.value) } : {}) } })} />
              </label>
              <button type="button" className="mac-btn px-2" onClick={() => onOwn(null)}>Remove</button>
            </>
          )}
        </span>
        {info.own && <span className="text-[11px] text-[#444]">Each page gets a sheet of its own, as a picture, up to {MOST_PAGES}.</span>}
      </div>
      {open.length > 0 && (
        <div className="border border-[#b00018] p-1">
          <b>Look at these first. They do not go into the set.</b>
          <ul>{open.map((q) => <li key={q.no}>{q.no}. {wordingOf(q)}</li>)}</ul>
        </div>
      )}
      {items && <span className="text-[11px] text-[#444]">{asks.length ? `${asks.length} open ${asks.length === 1 ? "question goes" : "questions go"} on the last sheet for the approver to answer.` : "No open question goes into the set."}{own.length ? ` ${own.length} about your own cutting ${own.length === 1 ? "stays" : "stay"} with you: no. ${own.map((q) => q.no).join(", ")}.` : ""}</span>}
      <span><button type="button" className="mac-btn px-2" disabled={busy} title="A cover to sign, the walls, the panel list, the folded edges and the open questions in one PDF" onClick={onMake}><b>Make Approval Set{"\u2026"}</b></button></span>
      {message && (
        <div className="flex flex-col gap-1">
          <b>To send with it</b>
          <textarea className="mac-field resize-none" style={{ height: 110 }} readOnly aria-label="Message to send with the set" value={message} />
          <span><button type="button" className="mac-btn px-2" onClick={() => void copy()}>{copied ? "Copied" : "Copy Message"}</button></span>
        </div>
      )}
    </div>
  );
}
