// The approval set: one PDF that goes out before anything is cut, for somebody to sign or send back with corrections.
// Cover, walls, panel list, the folded edges and the open questions, drawn from a counted job (state/panelJob).
//
// Nothing in it is made up: what nobody gave says "not given", and what was not measured says so. The things that only the
// user should look at never go in.
import { plotSheets } from "../io/pdfPlotter";
import { flattenOutline } from "../kernel/outline";
import { arcFor, cloudAlong, triangleAt } from "../kernel/revisionCloud";
import { pdfBytes } from "../io/pdfWriter";
import { pdfPrint } from "../io/pdfStamp";
import type { Mark } from "../io/plot";
import { inWeight, materialOf, sizeKilos, weightUnit } from "../kernel/panelWeight";
import { foldedPattern } from "../kernel/flatPattern";
import { type CutFold, SIDES, firstOf, secondOf } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import type { Box } from "../kernel/colorFaces";
import { wrapText } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import { BLUE, GRAY, INK, RED, SMALL, type Strip, fill, fit, frame, line, para, paperOf, rect, roomOf, rowHeight, sheetOf, signatureBox, stroke, table, text, viewTitle, widthOf } from "./approvalPaper";
import { type ApprovalAnswer, type ApprovalRecord, type NowRow, newIn, sameSent, sentRows } from "./approval";
import { type Attach, type DetailPage, kindsOf, systemsOf, typicalSheets } from "./approvalDetails";
import { DIMS, SCALES, type View, background, drawView, mmPerPoint, scaleFor, scaleWords, viewsOf, wallPieces } from "./approvalWalls";
import { type CutList, type CutPage, type CutPiece, type CutSize, areaText, foldText } from "./cutList";
import { NO_MATERIAL } from "./cutListFiles";
import { type JobItem, wordingOf } from "./panelJob";
import { type NumberOf, wallsOf } from "./wallLists";

export type { ApprovalRecord, SentPanel } from "./approval";
export const APPROVAL_FILE = "Approval set.pdf";
export const APPROVAL_MESSAGE = "Approval message.txt";
/** A logo is kept in job.json, so it has to be small. */
export const MOST_LOGO = 300 * 1024;

/** What the user says about himself and the job, for the cover. All of it may be missing. */
export interface ApprovalInfo {
  company?: string;
  address?: string;
  phone?: string;
  /** A PNG or JPEG data URL. */
  logo?: string;
  job?: string;
  jobAddress?: string;
  sentTo?: string;
  ref?: string;
  drawnBy?: string;
  material?: string;
  thickness?: string;
  /** General attachment details to add, marked as typical. Missing: none. */
  attach?: Attach;
  /** Which of them. Missing: joints, bottom, top, corner and window. */
  attachKinds?: string[];
  /** Pages of the user's own PDF of details: its name, and which pages (all when missing). The PDF is kept with the job. */
  own?: { name: string; pages?: number[] };
  /** A note in the user's own words on how the panels are attached. */
  attachmentDetails?: string;
}

/** One type and color with the color it is painted in on the sheets, "#rrggbb". */
export interface ApprovalColor {
  name: string;
  list: CutList;
  paint: string;
}
export interface ApprovalInput {
  pdf: string;
  colors: ApprovalColor[];
  pages: Pick<CutPage, "page" | "sheet">[];
  items: JobItem[];
  info: ApprovalInfo;
  date: string;
  /** The sets made before, and the answers to them. */
  sets?: ApprovalRecord[];
  answers?: ApprovalAnswer[];
  /** Where something was measured on site, by page. */
  measured?: { page: number; box: Box }[];
  numberOf?: NumberOf;
  /** The pages of `info.own`, drawn. */
  own?: DetailPage[];
}
export interface ApprovalSet {
  pdf: Uint8Array;
  sheets: string[];
  message: string;
  record: ApprovalRecord;
}

/** Questions about the shop's own buying and cutting: the approver can't answer them, so they stay out of the set. */
const SHOP = /trimmed off each edge of a full sheet|waste or spare panels|profiles that we buy|does one fold take off|What size are the full sheets/;
export const forApprover = (q: Pick<JobItem, "ask" | "text">) => q.ask && !SHOP.test(q.text);

interface Row {
  color: string;
  id: string;
  size: CutSize;
  count: number;
  face: number;
  pieces: CutPiece[];
  walls: Map<string, number>;
}
export interface Draft {
  number: string;
  title: string;
  scale: string;
  marks: Mark[];
}

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const byMark = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

export function approvalSet(i: ApprovalInput): ApprovalSet {
  const { units } = i.colors[0].list;
  const paper = paperOf(units);
  const room = roomOf(paper);
  const info = i.info;
  const lists = i.colors.map((c) => c.list);
  const walls = wallsOf(i.colors, i.numberOf);
  const sent = sentRows(walls, i.colors);
  const asks = i.items.filter(forApprover);
  const questions = asks.map(wordingOf);
  const own = ownPages(info, i.own);
  const attach = attachKey(info, own);
  const { no, date, earlier, base, fresh, changed, gone } = setNumber(i, sent, questions, attach);
  const changedNumbers = new Set([...fresh.keys()].map((r) => `${r.sent.color}\n${r.sent.id ?? r.sent.panel}`));
  const material = (c: ApprovalColor) => materialOf([info.material, info.thickness].filter(Boolean).join(" "), c.name, c.list.said);

  // ---- Every panel number, by color, as they are on the walls ----
  const rows = new Map<string, Row>();
  for (const w of walls) {
    for (const r of w.rows) {
      const key = `${r.color}\n${r.id}`;
      const row = rows.get(key) ?? rows.set(key, { color: r.color, id: r.id, size: r.size, count: 0, face: 0, pieces: [], walls: new Map() }).get(key)!;
      row.count += r.pieces.length;
      row.face += r.pieces.reduce((s, p) => s + p.face, 0);
      row.pieces.push(...r.pieces);
      row.walls.set(w.name, (row.walls.get(w.name) ?? 0) + r.pieces.length);
    }
  }
  const all = [...rows.values()].sort((a, b) => i.colors.findIndex((c) => c.name === a.color) - i.colors.findIndex((c) => c.name === b.color) || byMark(a.id, b.id));
  const total = all.reduce((s, r) => s + r.count, 0);

  // ---- Walls ----
  const painted = i.colors.map((c) => ({ name: c.name, list: c.list, fill: c.paint }));
  const content = walls.map((wall) => ({ wall, pieces: wallPieces(wall, painted) }));
  const basic = scaleFor(content.flatMap((w) => w.pieces), units);
  const laid = (scale: number) => arrange(viewsOf(content, units, lists, { w: room.x1 - room.x0, h: room.y1 - room.y0 }, i.measured ?? [], scale), room);
  // As large as it goes without another sheet.
  let places = laid(basic);
  for (const s of SCALES[units].filter((s) => s < basic && s >= (units === "in" ? 48 : 50))) {
    const larger = laid(s);
    if (sheetsOf(larger) > sheetsOf(places)) break;
    places = larger;
  }
  for (const [k, p] of places.entries()) {
    const next = places[k + 1];
    if (!next || next.view.wall !== p.view.wall || next.view.group !== p.view.group) continue;
    p.view.right = `${next.no} ON SHEET E-${next.sheet + 1}`;
    next.view.left = `${p.no} ON SHEET E-${p.sheet + 1}`;
  }
  const boxes = new Map<number, Box[]>();
  for (const c of i.colors) for (const p of c.list.pieces) if (!p.out) (boxes.get(p.page) ?? boxes.set(p.page, []).get(p.page)!).push(p.box);
  const drafts: Draft[] = [];
  for (let s = 0; s < sheetsOf(places); s++) {
    const here = places.filter((p) => p.sheet === s);
    const marks: Mark[] = [];
    for (const p of here) {
      const v = p.view;
      const page = i.pages.find((q) => q.page === v.page)!;
      const flags = asks.flatMap((q) => q.places.filter((q2) => q2.page === v.page && q2.box.minX < v.box.maxX && q2.box.maxX > v.box.minX && q2.box.minY < v.box.maxY && q2.box.maxY > v.box.minY).slice(0, 1).map((q2) => ({ no: q.no, at: { x: Math.min(v.box.maxX, q2.box.maxX), y: Math.min(v.box.maxY, q2.box.maxY) } })));
      drawView(marks, v, p.x, p.y, background(page.sheet.shapes, v, boxes.get(v.page) ?? []), units, mmPerPoint(lists[0], v.page), flags);
      clouds(marks, v, p.x, p.y, changed, no - 1);
      viewTitle(marks, p.x + 2, p.y, String(p.no), v.name, `PAGE ${v.page} OF ${i.pdf}`, scaleWords(v.scale, units), Math.min(v.w - 6, 190));
    }
    const scales = [...new Set(here.map((p) => scaleWords(p.view.scale, units)))];
    drafts.push({ number: `E-${s + 1}`, title: "WALL ELEVATIONS", scale: scales.length === 1 ? scales[0] : "AS NOTED", marks });
  }

  drafts.push(...listSheets(i, all, material, room, units, changedNumbers, base?.no));
  const typical = typicalSheets({ attach: info.attach, kinds: info.attachKinds, units, fold: i.colors.find((c) => c.list.fold)?.list.fold ?? undefined, room: { ...room, y0: room.y0 + 22, y1: room.y1 - 18 } });
  drafts.push(...detailSheets(i, all, room, units, typical, own));
  drafts.push(...questionSheets(asks, i.pdf, room));

  // ---- The cover, which names all sheets ----
  const cover: Draft = { number: "C-1", title: "COVER", scale: "NONE", marks: [] };
  const sheets = ["C-1", ...drafts.map((d) => d.number)];
  const listed = [{ number: "C-1", title: "Cover" }, ...drafts.map((d) => ({ number: d.number, title: d.title }))];
  const since = base ? [...changeLines(base, [...fresh], gone, i.colors.length > 1), ...(base.details !== attach ? [`The attachment details are not the same as in set ${base.no}.`] : [])] : [];
  coverSheet(cover.marks, {
    info, pdf: i.pdf, subtitle: "PANEL DRAWINGS FOR APPROVAL", sheets: listed, since,
    facts: [["SENT TO", info.sentTo ?? ""], ["DATE", date], ["SET", String(no)], ["FROM THE DRAWINGS", i.pdf], ["PANELS", String(total)], ["OPEN QUESTIONS", String(asks.length)]],
    key: (m, x, y) => colorKey(m, x, y, i, all, material, units),
    notes: [
      "Fabrication starts only after this set is approved in writing.",
      "Sizes are the visible face unless they are marked as cut sizes.",
      `Sizes come from ${i.pdf}, dated as sent. Site conditions are to be confirmed by the approver.`,
      "Joints are as drawn. Colors are to be confirmed against a sample.",
      "Weights are estimates for handling, of the panel only.",
      "Attachment and engineering are by others unless shown.",
      ...(i.info.attachmentDetails?.trim() ? [`How the panels are attached: ${i.info.attachmentDetails.trim()}`] : []),
    ],
  }, room);
  drafts.unshift(cover);

  const pdf = bindSet(drafts, info, paper, i.pdf, earlier, no, date);

  const record: ApprovalRecord = { no, date, file: i.pdf, sheets, panels: sent.map((r) => r.sent), questions, ...(attach ? { details: attach } : {}) };
  const message = [
    `Please find attached the panel drawings for approval: ${info.job || i.pdf} (${n(total, "panel")}, set ${no}, ${date}).`,
    ...(base ? [`What changed since set ${base.no} is clouded on the walls and listed on the cover.`] : []),
    "Please check the sizes, colors and counts, mark any change on the sheets, tick one box on the cover and sign it. Nothing is made until it is signed.",
    ...(asks.length ? [`There ${asks.length === 1 ? "is 1 open question" : `are ${asks.length} open questions`} on sheet Q-1. Please answer ${asks.length === 1 ? "it" : "them"} with your answer.`] : []),
    ...(typical.length ? ["The attachment details are typical ones, not yet those of a chosen system. Please confirm them, or say what is to be used."] : []),
    ...(info.company ? [`\n${info.company}${info.phone ? `\n${info.phone}` : ""}`] : []),
  ].join("\n\n").replace("\n\n\n", "\n\n");
  return { pdf, sheets, message, record };
}

/** The pages of the user's own details that the set is to have. Throws where they are not with the job. */
export function ownPages(info: ApprovalInfo, pages: DetailPage[] | undefined): DetailPage[] {
  if (info.own && !pages?.length) throw new Error(`The set is to have pages of "${info.own.name}", and that PDF is not with the job. Add it again, or take it off.`);
  return info.own ? pages! : [];
}
/** What the D sheets say about attaching. Another choice makes another set. */
export const attachKey = (info: ApprovalInfo, own: DetailPage[]) => [
  ...(systemsOf(info.attach).length ? [`typical ${info.attach}: ${kindsOf(info.attachKinds).join(" ")}`] : []),
  ...(own.length ? [`own pages ${own.map((p) => p.page).join(" ")}: ${pdfPrint(new TextEncoder().encode(own.map((p) => p.image).join("")))}`] : []),
  ...(info.attachmentDetails?.trim() ? [`note: ${info.attachmentDetails.trim()}`] : []),
].join("; ") || undefined;

/** Which set this is, and what changed since the one that the approver saw. */
export function setNumber(i: { pdf: string; date: string; sets?: ApprovalRecord[]; answers?: ApprovalAnswer[] }, sent: NowRow[], questions: string[], attach: string | undefined) {
  // The same panels and questions are the same set, with its number and date. Anything else is the next one.
  const before = i.sets ?? [];
  const last = before[before.length - 1];
  const panels = sent.map((r) => r.sent);
  const again = !!last && last.details === attach && last.file === i.pdf && JSON.stringify(last.questions) === JSON.stringify(questions) && last.panels.length === panels.length && panels.every((p, k) => sameSent(p, last.panels[k]) && p.panel === last.panels[k].panel && p.count === last.panels[k].count);
  const no = again ? last.no : (last?.no ?? 0) + 1;
  const date = again ? last.date : i.date;
  // Changes are shown against what the approver saw last: the latest set that has an answer, else the one before.
  const earlier = before.filter((q) => q.no < no);
  const base = [...earlier].reverse().find((q) => i.answers?.some((a) => a.set === q.no)) ?? earlier[earlier.length - 1];
  const fresh = base ? newIn(sent, base.panels) : new Map<NowRow, number>();
  const changed = new Set([...fresh].flatMap(([row, k]) => row.keys.slice(row.keys.length - k)));
  const gone = base ? base.panels.filter((p) => !panels.some((q) => q.color === p.color && q.wall === p.wall && (q.id ?? q.panel) === (p.id ?? p.panel))) : [];
  return { no, date, earlier, base, fresh, changed, gone };
}

/** The sheets with their frames as one PDF. */
export function bindSet(drafts: Draft[], info: ApprovalInfo, paper: ReturnType<typeof paperOf>, pdfName: string, earlier: ApprovalRecord[], no: number, date: string): Uint8Array {
  const strip = (d: Draft): Strip => ({
    ...(info.company ? { company: info.company } : {}), ...(info.address ? { address: info.address } : {}), ...(info.phone ? { phone: info.phone } : {}), ...(info.logo ? { logo: info.logo } : {}),
    log: [...earlier.map((q) => ({ rev: String(q.no - 1), date: q.date, what: "FOR APPROVAL" })), { rev: String(no - 1), date, what: "FOR APPROVAL" }],
    title: d.title, job: info.job || pdfName.replace(/\.pdf$/i, ""), ...(info.jobAddress ? { jobAddress: info.jobAddress } : {}), ...(info.drawnBy ? { drawnBy: info.drawnBy } : {}), ...(info.ref ? { ref: info.ref } : {}),
    scale: d.scale, date, number: d.number, revision: String(no - 1),
  });
  return pdfBytes(plotSheets(drafts.map((d) => sheetOf(paper, [...d.marks, ...frame(paper, strip(d))])), { paper: { id: "set", label: "set", w: paper.w, h: paper.h }, landscape: false, scale: 1, title: `${info.job || pdfName} approval set`, compress: true }).pdf);
}

/** What the cover of a later set says is different, wall by wall. */
export function changeLines(base: ApprovalRecord, fresh: [NowRow, number][], gone: ApprovalRecord["panels"], several: boolean): string[] {
  const walls = new Map<string, { fresh: string[]; gone: string[] }>();
  const at = (w: string) => walls.get(w) ?? walls.set(w, { fresh: [], gone: [] }).get(w)!;
  const called = (color: string, id: string) => (several ? `${id} (${color})` : id);
  for (const [r, k] of fresh) at(r.sent.wall).fresh.push(`${called(r.sent.color, r.sent.panel)}${k > 1 ? ` x ${k}` : ""}`);
  for (const p of gone) at(p.wall).gone.push(called(p.color, p.panel));
  if (!walls.size) return [`No panel changed since set ${base.no} of ${base.date}.`];
  return [`Since set ${base.no} of ${base.date}:`, ...[...walls].map(([w, c]) => `${w}: ${[...(c.fresh.length ? [`new or changed ${c.fresh.join(", ")}`] : []), ...(c.gone.length ? [`no longer there ${c.gone.join(", ")}`] : [])].join("; ")}.`)];
}

/** A cloud around each group of changed panels of a view, with the number of the revision in a triangle. */
export function clouds(marks: Mark[], v: View, x: number, y: number, changed: Set<string>, rev: number) {
  const to = (p: Vec2): Vec2 => ({ x: x + DIMS.left + (p.x - v.box.minX) * v.k, y: y + DIMS.bottom + (p.y - v.box.minY) * v.k });
  const groups: Box[] = [];
  for (const q of v.pieces) {
    if (!changed.has(q.p.key)) continue;
    const [lo, hi] = [to({ x: q.p.box.minX, y: q.p.box.minY }), to({ x: q.p.box.maxX, y: q.p.box.maxY })];
    let box: Box = { minX: lo.x - 2, minY: lo.y - 2, maxX: hi.x + 2, maxY: hi.y + 2 };
    for (let k = groups.length - 1; k >= 0; k--) {
      const g = groups[k];
      if (box.minX > g.maxX || box.maxX < g.minX || box.minY > g.maxY || box.maxY < g.minY) continue;
      box = { minX: Math.min(box.minX, g.minX), minY: Math.min(box.minY, g.minY), maxX: Math.max(box.maxX, g.maxX), maxY: Math.max(box.maxY, g.maxY) };
      groups.splice(k, 1);
      k = groups.length;
    }
    groups.push(box);
  }
  for (const g of groups) {
    const ring = [{ x: g.minX, y: g.minY }, { x: g.maxX, y: g.minY }, { x: g.maxX, y: g.maxY }, { x: g.minX, y: g.maxY }];
    const cloud = cloudAlong(ring, arcFor(g.maxX - g.minX, g.maxY - g.minY));
    if (cloud) marks.push(stroke(flattenOutline(cloud), 0.5, RED));
    const t = triangleAt({ x: g.maxX + 4, y: g.maxY }, String(rev), 0.8);
    marks.push(stroke(t.points, 0.4, RED), text(String(rev), t.text.x, t.text.y, t.textHeight, { bold: true, align: "center", color: RED }));
  }
}

const BIG = { row: 9.5, h: 4.8 };
export type Room = ReturnType<typeof roomOf>;
export interface Spot { view: View; sheet: number; x: number; y: number; no: number }
/** Where each view goes: in rows from the top, a new sheet when no more fits. */
export function arrange(views: View[], room: Room): Spot[] {
  const places: Spot[] = [];
  let [sheet, x, top, high, on] = [0, room.x0, room.y1, 0, 0];
  for (const view of views) {
    if (x + view.w > room.x1 && x > room.x0) [x, top, high] = [room.x0, top - high - 6, 0];
    if (top - view.h < room.y0 && on) [sheet, x, top, high, on] = [sheet + 1, room.x0, room.y1, 0, 0];
    places.push({ view, sheet, x, y: top - view.h, no: ++on });
    x += view.w + 8;
    high = Math.max(high, view.h);
  }
  return places;
}
export const sheetsOf = (places: Spot[]) => (places.length ? places[places.length - 1].sheet + 1 : 0);
type MaterialOf = (c: ApprovalColor) => ReturnType<typeof materialOf>;

export interface Cover {
  info: ApprovalInfo;
  /** The job's name where none was typed. */
  pdf: string;
  subtitle: string;
  facts: [string, string][];
  sheets: { number: string; title: string }[];
  /** The key below the list of sheets: what the colors or holes are. Gives back where it ends. */
  key(marks: Mark[], x: number, y: number): number;
  notes: string[];
  /** What the approver is to check, where it is not panels to make. */
  check?: string;
  since: string[];
  /** Boxes to sign below the approver's. Gives back where they end. */
  signed?(marks: Mark[], x: number, y: number, w: number): number;
}
export function coverSheet(marks: Mark[], c: Cover, room: Room) {
  const { info } = c;
  const wide = room.x1 - room.x0;
  const signW = 230;
  const left = wide - signW - 20;
  let y = room.y1 - 8;
  if (info.company) y = para(marks, info.company, room.x0, y, 12, left, { bold: true }) - 6;
  y = para(marks, info.job || c.pdf.replace(/\.pdf$/i, ""), room.x0, y, 22, left, { bold: true });
  if (info.jobAddress) y = para(marks, info.jobAddress, room.x0, y, 9, left);
  y -= 4;
  y = para(marks, c.subtitle, room.x0, y, 11, left, { bold: true }) - 4;
  for (const [name, v] of c.facts) {
    marks.push(text(name, room.x0, y - 6, 5, { bold: true }), text(fit(v, 5.5, left - 90).str, room.x0 + 85, y - 6, 5.5));
    if (!v) marks.push(line(room.x0 + 85, y - 7, room.x0 + 230, y - 7, 0.25));
    y -= 11;
  }
  y -= 6;
  marks.push(text("SHEETS", room.x0, y - 7, 7, { bold: true }));
  y = table(marks, room.x0, y - 11, [45, 180], [["SHEET", "WHAT IS ON IT"], ...c.sheets.map((s) => [s.number, s.title])], BIG);
  y = c.key(marks, room.x0, y - 10) - 10;
  marks.push(text("GENERAL NOTES", room.x0, y - 7, 7, { bold: true }));
  y -= 11;
  c.notes.forEach((t, k) => { y = para(marks, `${k + 1}. ${t}`, room.x0, y, 5, left); });
  let under = signatureBox(marks, room.x1 - signW, room.y1, signW, c.check) - 6;
  if (c.signed) under = c.signed(marks, room.x1 - signW, under, signW) - 6;
  if (c.since.length) {
    marks.push(text("WHAT CHANGED", room.x1 - signW, under - 7, 7, { bold: true, color: RED }));
    under -= 11;
    for (const [k, line_] of c.since.entries()) {
      if (under - 24 < room.y0) { para(marks, `And ${c.since.length - k} more walls. The clouds on the walls show them.`, room.x1 - signW, under, 4, signW); break; }
      under = para(marks, line_, room.x1 - signW, under, 4, signW) - 1;
    }
  }
}

/** The key of the colors, with their material, number of panels and area. */
function colorKey(marks: Mark[], x: number, y: number, i: ApprovalInput, all: Row[], material: MaterialOf, units: SheetUnits): number {
  marks.push(text("COLORS", x, y - 7, 7, { bold: true }));
  const keyRows = i.colors.map((c) => {
    const mine = all.filter((r) => r.color === c.name);
    const m = material(c);
    return [`        ${c.name}`, m ? m.words : "not given", String(mine.reduce((s, r) => s + r.count, 0)), areaText(mine.reduce((s, r) => s + r.face, 0), units)];
  });
  const widths = [165, 190, 40, 60];
  let ky = y - 11 - rowHeight(["COLOR"], BIG.row, BIG.h);
  const end = table(marks, x, y - 11, widths, [["COLOR", "MATERIAL AND THICKNESS", "PANELS", "AREA"], ...keyRows], { right: [2, 3], ...BIG });
  for (const [k, c] of i.colors.entries()) {
    const h = rowHeight(keyRows[k], BIG.row, BIG.h);
    ky -= h;
    marks.push(fill(rect(x + 1, ky + (h - 6) / 2, 9, 6), c.paint), stroke(rect(x + 1, ky + (h - 6) / 2, 9, 6), 0.2));
  }
  return end;
}

function listSheets(i: ApprovalInput, all: Row[], material: MaterialOf, room: Room, units: SheetUnits, changed: Set<string>, since?: number): Draft[] {
  const say = (mm: number) => lengthText(mm, units);
  const size = (w: number, h: number) => `${say(w)} x ${say(h)}`;
  const several = i.colors.length > 1;
  const weighed = i.colors.some((c) => material(c));
  const unit = weightUnit(units);
  const head = ["NUMBER", "QTY", "FACE (W x H)", "CUT (W x H)", "AREA, ALL", "SHAPE", "WALLS", ...(weighed ? ["EST. WEIGHT,\nPANEL ONLY, EACH"] : [])];
  const widths = [24, 12, 46, 46, 30, 54, 98, ...(weighed ? [36] : [])];
  const tableW = widths.reduce((a, b) => a + b, 0);
  const drafts: Draft[] = [];
  let marks: Mark[] = [];
  let y = 0;
  // Two tables side by side where a sheet is wide enough.
  const columns = Math.max(1, Math.floor((room.x1 - room.x0 + 14) / (tableW + 14)));
  let col = 0;
  let x = room.x0;
  const open = () => {
    if (marks.length && col + 1 < columns) col++;
    else {
      col = 0;
      marks = [];
      drafts.push({ number: `L-${drafts.length + 1}`, title: "PANEL LIST", scale: "NONE", marks });
    }
    x = room.x0 + col * (tableW + 14);
    y = room.y1;
  };
  open();
  for (const c of i.colors) {
    const mine = all.filter((r) => r.color === c.name);
    const m = material(c);
    const heading = `${c.name}${m ? `, ${m.words}` : ""}${c.list.fold ? `, folded edges ${foldText(c.list.fold, c.list.units)}` : ", folded edges not given"}`;
    const rowsOf = mine.map((r) => {
      const walls = [...r.walls].map(([w, k]) => (r.walls.size > 1 || k !== r.count ? `${w} (${k})` : w)).join(", ");
      return [`${r.id}${changed.has(`${r.color}\n${r.pieces[0].id}`) ? " *" : ""}`, String(r.count), size(r.size.width, r.size.height), c.list.fold ? size(r.size.cutWidth, r.size.cutHeight) : "not given", areaText(r.face, units), r.size.words ? wrapText(r.size.words, 3.2, 52).join("\n") : "rectangle", wrapText(walls, 3.2, 96).join("\n"), ...(weighed ? [m ? `${+inWeight(sizeKilos(r.size, m), units).toFixed(1)} ${unit}` : "-"] : [])];
    });
    const count = mine.reduce((s, r) => s + r.count, 0);
    const sum = ["TOTAL", String(count), "", "", areaText(mine.reduce((s, r) => s + r.face, 0), units), "", "", ...(weighed ? [m ? `${Math.round(inWeight(mine.reduce((s, r) => s + sizeKilos(r.size, m) * r.count, 0), units)).toLocaleString("en-US")} ${unit} all` : "-"] : [])];
    let from = 0;
    while (from < rowsOf.length || from === 0) {
      const need = 8 + rowHeight(head) + (from < rowsOf.length ? rowHeight(rowsOf[from]) + 8 : 20);
      if (y < room.y1 && y - need < room.y0) open();
      marks.push(text(fit(from ? `${heading}, continued` : heading, 5, tableW, true).str, x, y - 5, 5, { bold: true }));
      y -= 8;
      let left = y - rowHeight(head);
      let to = from;
      while (to < rowsOf.length && left - rowHeight(rowsOf[to]) >= room.y0 + 8) left -= rowHeight(rowsOf[to++]);
      if (to === from && from < rowsOf.length) to = from + 1;
      const last = to >= rowsOf.length;
      y = table(marks, x, y, widths, [head, ...rowsOf.slice(from, to), ...(last ? [sum] : [])], { right: [1, 4], bold: last ? [to - from + 1] : [] }) - 8;
      from = to;
      if (last) break;
      open();
    }
  }
  if (changed.size) y = para(marks, `* new, or on another wall or changed since set ${since}.`, x, y, 3.4, tableW, { color: RED }) - 2;
  if (!weighed) {
    y = para(marks, NO_MATERIAL, x, y, 3.4, tableW);
  }
  // Panels that aren't plain rectangles: each outline once, with the length of every side.
  const odd = all.filter((r) => !r.size.rect);
  if (odd.length) {
    const [cw, ch] = [114, 84];
    if (y - ch - 24 < room.y0) open();
    y = para(marks, "PANELS THAT ARE NOT PLAIN RECTANGLES, seen from the face. Sizes of outlines are as drawn.", x, y - 2, 4.5, tableW, { bold: true }) - 2;
    let at = x;
    for (const r of odd) {
      if (at + cw > room.x1) [at, y] = [x, y - ch - 4];
      if (y - ch < room.y0) { open(); at = x; y -= 4; }
      outline(marks, at, y - ch, cw, ch, r, several, (mm) => say(units === "in" ? Math.round(mm / 3.175) * 3.175 : Math.round(mm)));
      at += cw + 4;
    }
  }
  return drafts;
}

function outline(marks: Mark[], x: number, y: number, w: number, h: number, r: Row, several: boolean, say: (mm: number) => string) {
  const pts = r.pieces[0].shape;
  if (!pts.length) return;
  const [mx, my] = [Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y))];
  if (!(mx > 0 && my > 0)) return;
  const k = Math.min((w - 24) / mx, (h - 24) / my);
  const to = (p: Vec2): Vec2 => ({ x: x + (w - mx * k) / 2 + p.x * k, y: y + 10 + p.y * k });
  marks.push(stroke(pts.map(to), 0.35), text(`${r.id}${several ? ` ${r.color}` : ""}, ${n(r.count, "panel")}`, x + w / 2, y, 3.4, { bold: true, align: "center" }));
  // Which way round the outline runs tells the outer side of each edge, also in notches.
  const around = Math.sign(pts.reduce((s, p, j) => s + p.x * pts[(j + 1) % pts.length].y - pts[(j + 1) % pts.length].x * p.y, 0)) || 1;
  pts.forEach((a, j) => {
    const b = pts[(j + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len * k < widthOf(say(len), SMALL) * 0.7) return;
    const c = to({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const out = { x: c.x + ((b.y - a.y) / len) * around * 3.5, y: c.y - ((b.x - a.x) / len) * around * 3.5 };
    const turned = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
    marks.push(text(say(len), out.x + (turned ? 1.1 : 0), out.y - (turned ? 0 : 1.1), SMALL, { align: "center", turned, color: BLUE }));
  });
}

/** A cut through one folded edge: the face, what folds back, and what folds a second time behind it. */
function edgeSection(marks: Mark[], x: number, y: number, fold: CutFold, side: (typeof SIDES)[number], say: (mm: number) => string) {
  const [first, second] = [firstOf(fold, side), secondOf(fold, side)];
  const face = Math.max(first, second) * 3;
  const k = 90 / Math.max(face, first);
  const a = { x: x + 4, y: y + 54 };
  const b = { x: a.x + face * k, y: a.y };
  const c = { x: b.x, y: b.y - first * k };
  const pts = [a, b, c, ...(second ? [{ x: c.x - second * k, y: c.y }] : [])];
  marks.push({ t: "stroke", pts, closed: false, pen: 1, color: INK });
  marks.push(text("FACE", (a.x + b.x) / 2, a.y + 2, SMALL, { align: "center" }), text(say(first), b.x + 2, (b.y + c.y) / 2 - 1, SMALL, { color: BLUE }));
  if (second) marks.push(text(say(second), c.x - (second * k) / 2, c.y - 5, SMALL, { align: "center", color: BLUE }));
}

function detailSheets(i: ApprovalInput, all: Row[], room: Room, units: SheetUnits, typical: ReturnType<typeof typicalSheets>, own: DetailPage[]): Draft[] {
  const say = (mm: number) => lengthText(mm, units);
  const marks: Mark[] = [];
  const drafts: Draft[] = [{ number: "D-1", title: "DETAILS", scale: "AS NOTED", marks }];
  const wide = (room.x1 - room.x0) / Math.max(1, Math.min(i.colors.length, 3));
  let view = 0;
  i.colors.slice(0, 3).forEach((c, col) => {
    const x = room.x0 + col * wide;
    const fold = c.list.fold;
    let y = room.y1;
    marks.push(text(fit(c.name, 5, wide - 6, true).str, x, y - 5, 5, { bold: true }));
    y -= 14;
    if (!fold) {
      y = para(marks, "FOLDED EDGES: NOT GIVEN. They are not drawn. Please say whether the edges fold back, and how much.", x, y, 4, wide - 8, { bold: true, color: RED });
    } else if (SIDES.every((s) => !fold[s])) {
      y = para(marks, "NO FOLDED EDGES, as given.", x, y, 4, wide - 8, { bold: true });
    } else {
      // Each way of folding once, with the sides that have it.
      const ways = new Map<string, (typeof SIDES)[number][]>();
      for (const s of SIDES) if (fold[s]) (ways.get(`${firstOf(fold, s)}/${secondOf(fold, s)}`) ?? ways.set(`${firstOf(fold, s)}/${secondOf(fold, s)}`, []).get(`${firstOf(fold, s)}/${secondOf(fold, s)}`)!).push(s);
      for (const sides of ways.values()) {
        edgeSection(marks, x, y - 62, fold, sides[0], say);
        viewTitle(marks, x, y - 82, String(++view), "Folded edge", `${sides.join(", ")} of the panel`, "NOT TO SCALE", Math.min(wide - 6, 150));
        y -= 90;
      }
    }
    const typical = all.filter((r) => r.color === c.name && r.size.rect).sort((a, b) => b.count - a.count)[0];
    if (typical) {
      const { width, height } = typical.size;
      const flat = foldedPattern([[{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]], { left: 0, right: 0, top: 0, bottom: 0, ...fold }, 0, {});
      const { box } = flat;
      const [W, H] = [box.x1 - box.x0, box.y1 - box.y0];
      const scale = Math.min((wide - 34) / W, 120 / H);
      const top = y - 8;
      const to = (p: Vec2): Vec2 => ({ x: x + 18 + (p.x - box.x0) * scale, y: top - H * scale + (p.y - box.y0) * scale });
      marks.push(stroke(flat.outer.map(to), 0.5));
      for (const f of flat.folds) {
        const [a, b] = [to(f.a), to(f.b)];
        marks.push({ t: "stroke", pts: [a, b], closed: false, pen: 0.3, color: BLUE, dash: [3, 1.5] });
      }
      for (const r of flat.reliefs) {
        const c0 = to(r);
        marks.push(stroke(Array.from({ length: 16 }, (_, j) => ({ x: c0.x + 1.2 * Math.cos((j * Math.PI) / 8), y: c0.y + 1.2 * Math.sin((j * Math.PI) / 8) })), 0.25, "#2f7d32"));
      }
      const low = top - H * scale;
      marks.push(text(`${fold ? "Cut" : "Face"} ${say(typical.size.cutWidth || W)}`, x + 18 + (W * scale) / 2, low - 5, SMALL, { align: "center", color: BLUE }));
      marks.push(text(`${fold ? "Cut" : "Face"} ${say(typical.size.cutHeight || H)}`, x + 14, low + (H * scale) / 2, SMALL, { align: "center", color: BLUE, turned: true }));
      marks.push(text(`Face ${say(width)} x ${say(height)}`, x + 18 + (W * scale) / 2, low + (H * scale) / 2, 3.4, { align: "center" }));
      y = low - 10;
      viewTitle(marks, x, y - 18, String(++view), `Panel ${typical.id} unfolded`, "the most common panel", "NOT TO SCALE", Math.min(wide - 6, 150));
      y -= 28;
      if (fold && SIDES.some((s) => fold[s])) {
        // The lower left corner, close up.
        const reach = Math.max(...SIDES.map((s) => fold[s])) * 2.5;
        const corner: Box = { minX: box.x0, minY: box.y0, maxX: box.x0 + reach, maxY: box.y0 + reach };
        const ck = 100 / reach;
        const cy = y - 106;
        const at = (p: Vec2): Vec2 => ({ x: x + 6 + (p.x - corner.minX) * ck, y: cy + (p.y - corner.minY) * ck });
        const clip = (a: Vec2, b: Vec2): [Vec2, Vec2] | null => {
          let [t0, t1] = [0, 1];
          const [dx, dy] = [b.x - a.x, b.y - a.y];
          for (const [p, q] of [[-dx, a.x - corner.minX], [dx, corner.maxX - a.x], [-dy, a.y - corner.minY], [dy, corner.maxY - a.y]]) {
            if (p === 0) { if (q < 0) return null; continue; }
            if (p < 0) t0 = Math.max(t0, q / p);
            else t1 = Math.min(t1, q / p);
          }
          return t0 > t1 ? null : [{ x: a.x + dx * t0, y: a.y + dy * t0 }, { x: a.x + dx * t1, y: a.y + dy * t1 }];
        };
        flat.outer.forEach((a, j) => {
          const s = clip(a, flat.outer[(j + 1) % flat.outer.length]);
          if (s) marks.push(line(at(s[0]).x, at(s[0]).y, at(s[1]).x, at(s[1]).y, 0.6));
        });
        for (const f of flat.folds) {
          const s = clip(f.a, f.b);
          if (s) marks.push({ t: "stroke", pts: [at(s[0]), at(s[1])], closed: false, pen: 0.35, color: BLUE, dash: [3, 1.5] });
        }
        viewTitle(marks, x, cy - 20, String(++view), "Corner, unfolded", "solid: cut; dashed: fold", "NOT TO SCALE", Math.min(wide - 6, 150));
      }
    }
  });
  const attached = attachedSheets(drafts.length + 1, i.info, typical, own, room);
  marks.push(text(`HOW THE PANELS ARE ATTACHED: ${attached.said || "not given in this set. By others unless shown"}.`, room.x0, room.y0, 3.6, { bold: true, color: RED }));
  marks.push(...attachNote(i.info, room));
  if (i.colors.length > 3) marks.push(text(`Details of the other colors follow the same folds as listed on the panel list.`, room.x0, room.y0 + 7, 3.4, { color: GRAY }));
  drafts.push(...attached.drafts);
  return drafts;
}

/** The user's note on attaching, below the line that says how the panels are attached. */
export function attachNote(info: ApprovalInfo, room: Room): Mark[] {
  const note = info.attachmentDetails?.trim();
  return note ? [text(fit(`ON ATTACHING: ${note}`, 3.4, room.x1 - room.x0).str, room.x0, room.y0 - 5, 3.4)] : [];
}

/** The sheets about attaching, from D-`from` on, and what the first D sheet says about them. */
export function attachedSheets(from: number, info: ApprovalInfo, typical: ReturnType<typeof typicalSheets>, own: DetailPage[], room: Room): { said: string; drafts: Draft[] } {
  const drafts: Draft[] = [];
  const said = [
    ...(typical.length ? [`typical details on ${typical.map((_, k) => `D-${from + k}`).join(", ")}, to be confirmed`] : []),
    ...(own.length ? [`as given on ${own.map((_, k) => `D-${from + typical.length + k}`).join(", ")}`] : []),
    ...(info.attachmentDetails?.trim() ? ["as noted below"] : []),
  ].join("; ");
  for (const t of typical) {
    const m: Mark[] = [...t.marks];
    para(m, `TYPICAL, TO BE CONFIRMED: ${t.system.toUpperCase()} PANELS`, room.x0, room.y1, 8, room.x1 - room.x0, { bold: true, color: RED });
    para(m, `These are general details, not those of a chosen product, and no engineer has checked them. Sizes on them are typical, not measured from this job. ${t.assumed}`, room.x0, room.y0 + 16, 3.6, room.x1 - room.x0, { color: RED });
    drafts.push({ number: `D-${from + drafts.length}`, title: "TYPICAL DETAILS", scale: "AS NOTED", marks: m });
  }
  for (const p of own) {
    const m: Mark[] = [];
    const k = Math.min((room.x1 - room.x0) / p.w, (room.y1 - room.y0 - 12) / p.h);
    const [w, h] = [p.w * k, p.h * k];
    const [x, y] = [room.x0 + (room.x1 - room.x0 - w) / 2, room.y0 + 10];
    m.push({ t: "image", href: p.image, at: [{ x, y }, { x: x + w, y }, { x, y: y + h }], rings: [rect(x, y, w, h)], opacity: 1 }, stroke(rect(x, y, w, h), 0.25));
    m.push(text(fit(`ATTACHMENT DETAILS AS GIVEN: ${info.own!.name}, page ${p.page}`, 4.5, room.x1 - room.x0, true).str, room.x0, room.y0, 4.5, { bold: true }));
    drafts.push({ number: `D-${from + drafts.length}`, title: "ATTACHMENT DETAILS", scale: "NOT TO SCALE", marks: m });
  }
  return { said, drafts };
}

export function questionSheets(asks: JobItem[], pdf: string, room: Room): Draft[] {
  const drafts: Draft[] = [];
  let marks: Mark[] = [];
  let y = 0;
  const wide = room.x1 - room.x0;
  const open = () => {
    marks = [];
    drafts.push({ number: `Q-${drafts.length + 1}`, title: "TO CONFIRM", scale: "NONE", marks });
    y = para(marks, "TO CONFIRM", room.x0, room.y1, 8, wide, { bold: true }) - 2;
    y = para(marks, `Please answer each on its line. Numbers are the same as the flags on the walls. Pages are those of ${pdf}.`, room.x0, y, 5, wide) - 6;
  };
  open();
  if (!asks.length) para(marks, "Nothing is open.", room.x0, y, 5, wide);
  for (const q of asks) {
    const pages = [...new Set(q.places.map((p) => p.page))];
    const words = `${q.no}.  ${wordingOf(q)}${pages.length ? `  (page ${pages.join(", ")})` : ""}`;
    const tall = wrapText(words, 5, 620).length * 7.5 + 16;
    if (y - tall < room.y0) open();
    y = para(marks, words, room.x0, y, 5, 620) - 10;
    marks.push(text("Answer:", room.x0 + 8, y, 3.6), line(room.x0 + 30, y - 0.5, room.x0 + 620, y - 0.5, 0.2));
    y -= 9;
  }
  return drafts;
}
