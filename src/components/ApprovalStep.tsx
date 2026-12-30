// The Approval step of the Panel Job window: what the cover says, what to look at first, and the button that makes the set to
// send out (state/approvalSet). Company details are remembered on this computer for the next job.
import { useState } from "react";
import { openFile } from "../io/platform";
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
export const filledIn = (info: ApprovalInfo): ApprovalInfo => Object.fromEntries(Object.entries(info).filter(([, v]) => typeof v === "string" && v.trim()));

const FIELDS: [keyof ApprovalInfo, string, string][] = [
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

export function ApprovalStep({ info, onInfo, items, busy, message, onMake, onProblem }: { info: ApprovalInfo; onInfo(next: ApprovalInfo): void; /** Null until the questions are looked up. */ items: JobItem[] | null; busy: boolean; /** To send with the PDF, once one is made. */ message: string; onMake(): void; onProblem(text: string): void }) {
  const [copied, setCopied] = useState(false);
  const chooseLogo = async () => {
    try {
      const f = await openFile([{ name: "Picture", extensions: ["png", "jpg", "jpeg"] }]);
      if (!f) return;
      if (f.bytes.length > MOST_LOGO) return onProblem(`The logo has to be smaller than ${MOST_LOGO / 1024} KB.`);
      const bytes = new Uint8Array(f.bytes);
      const type = bytes[0] === 0x89 ? "png" : bytes[0] === 0xff ? "jpeg" : null;
      if (!type) return onProblem("The logo has to be a PNG or a JPEG picture.");
      let binary = "";
      for (let k = 0; k < bytes.length; k += 0x8000) binary += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
      onInfo({ ...info, logo: `data:image/${type};base64,${btoa(binary)}` });
    } catch (e) {
      onProblem((e as Error).message);
    }
  };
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
