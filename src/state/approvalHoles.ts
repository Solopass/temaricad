// The approval set of a job that adds holes to panels (state/holeJob): a cover with a box for the approver and one for an
// engineer, the walls with the holes on them, the hole list, each panel with the distances of its holes, and the questions.
//
// As in the set for a cut list (state/approvalSet), nothing in it is made up, and the things that only the user should look
// at never go in. An approval is for exactly the holes that were sent: a moved hole needs approval again.
import type { Box } from "../kernel/colorFaces";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import { wrapText } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import { POINT_MM } from "../kernel/sheetPage";
import type { Mark } from "../io/plot";
import { type ApprovalAnswer, type ApprovalRecord, HOLES_SHAPE, type NowRow } from "./approval";
import { type DetailPage, typicalSheets } from "./approvalDetails";
import { BLUE, GRAY, INK, RED, SMALL, fill, line, paperOf, para, rect, roomOf, rowHeight, stroke, table, text, viewTitle, widthOf } from "./approvalPaper";
import { type ApprovalInfo, type ApprovalSet, type Draft, type Room, arrange, attachKey, attachNote, attachedSheets, bindSet, changeLines, clouds, coverSheet, forApprover, ownPages, questionSheets, setNumber, sheetsOf } from "./approvalSet";
import { DIMS, type Piece, SCALES, background, drawView, scaleFor, scaleWords, viewsOf } from "./approvalWalls";
import { type CutList, type CutPage, nameWalls } from "./cutList";
import { type JobItem, wordingOf } from "./panelJob";
import { type Wall, wallWords } from "./wallLists";

/** A hole of a panel: mm from its lower left corner, seen from the face. */
export interface Spot {
  x: number;
  y: number;
  d: number;
  fixed: boolean;
}
/** One panel of the page, as the set draws it. */
export interface DrawnPanel {
  id: string;
  /** Its number, or nothing. */
  mark: string;
  /** It gets holes in this job. */
  isNew: boolean;
  /** In points of the page. */
  ring: Vec2[];
  box: Box;
  holes: { at: Vec2; d: number; fixed: boolean }[];
  /** mm, along its own edges. */
  width: number;
  height: number;
  /** Its outline and holes from its lower left corner, mm. */
  outline: Vec2[];
  spots: Spot[];
  across: string;
  down: string;
  /** Holes across and up, of the pattern that was given to it. */
  grid: string;
}
/** What holeJob made of the page, for the set. */
export interface HoleSheet {
  page: number;
  /** Model mm per point of the page. */
  mm: number;
  panels: DrawnPanel[];
  /** Panels that were to get holes and have none, with why. */
  bare: { mark: string; width: number; height: number; why: string }[];
  /** Edge, distance, where it comes from. */
  distances: [string, string, string][];
}

/** Panels nearer to each other than this are one wall, mm. */
const NEAR = 1000;
const NEW_FILL = "#d6e6fb";
const SLIDING = "#d6001c";
const FIXED = "#0057d9";
const byMark = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;

export interface HoleWall {
  wall: Wall;
  panels: DrawnPanel[];
}
/** The walls that have panels with new holes, named by the elevation title below them. */
export function holeWalls(sheet: HoleSheet, page: Pick<CutPage, "sheet">): HoleWall[] {
  const reach = NEAR / sheet.mm / 2;
  const groups: { box: Box; panels: DrawnPanel[]; title?: string }[] = [];
  for (const p of sheet.panels) {
    let box: Box = { minX: p.box.minX - reach, minY: p.box.minY - reach, maxX: p.box.maxX + reach, maxY: p.box.maxY + reach };
    const panels = [p];
    for (let k = groups.length - 1; k >= 0; k--) {
      const g = groups[k];
      if (box.minX > g.box.maxX || box.maxX < g.box.minX || box.minY > g.box.maxY || box.maxY < g.box.minY) continue;
      box = { minX: Math.min(box.minX, g.box.minX), minY: Math.min(box.minY, g.box.minY), maxX: Math.max(box.maxX, g.box.maxX), maxY: Math.max(box.maxY, g.box.maxY) };
      panels.push(...g.panels);
      groups.splice(k, 1);
      k = groups.length;
    }
    groups.push({ box, panels });
  }
  const mine = groups.filter((g) => g.panels.some((p) => p.isNew)).sort((a, b) => b.box.maxY - a.box.maxY || a.box.minX - b.box.minX);
  // Titles go by the panels, not by the room around them.
  for (const g of mine) g.box = { minX: g.box.minX + reach, minY: g.box.minY + reach, maxX: g.box.maxX - reach, maxY: g.box.maxY - reach };
  nameWalls(mine, page);
  const walls = new Map<string, HoleWall>();
  let letter = 0;
  for (const g of mine) {
    const name = g.title ? wallWords(g.title) : mine.filter((q) => !q.title).length > 1 ? `Area ${String.fromCharCode(65 + letter++)} on page ${sheet.page}` : `Page ${sheet.page}`;
    const w = walls.get(name) ?? walls.set(name, { wall: { name, page: sheet.page, areas: [], panels: 0, face: 0, rows: [] }, panels: [] }).get(name)!;
    w.panels.push(...g.panels);
    w.wall.panels += g.panels.length;
  }
  return [...walls.values()];
}

/** The holes of a panel in words, to tell whether two are drilled alike. */
const shapeOf = (p: DrawnPanel) => `${HOLES_SHAPE}${p.spots.map((h) => `${Math.round(h.x)},${Math.round(h.y)},${Math.round(h.d * 10)},${h.fixed ? 1 : 0}`).sort().join(" ")}`;

/** One row for every number on every wall that gets holes, as approval goes by. */
export function holeRows(walls: HoleWall[]): NowRow[] {
  const rows = new Map<string, NowRow>();
  for (const { wall, panels } of walls) {
    for (const p of panels.filter((q) => q.isNew).sort((a, b) => byMark(a.mark, b.mark))) {
      const [width, height, shape] = [+p.width.toFixed(2), +p.height.toFixed(2), shapeOf(p)];
      const key = `${wall.name}\n${p.mark}\n${width}x${height}\n${shape}`;
      const row = rows.get(key) ?? rows.set(key, { sent: { color: "", wall: wall.name, panel: p.mark, count: 0, width, height, cutWidth: width, cutHeight: height, face: Math.round(width * height), fold: "", shape }, keys: [] }).get(key)!;
      row.sent.count++;
      row.keys.push(p.id);
    }
  }
  return [...rows.values()];
}

export interface HoleSetInput {
  pdf: string;
  sheet: HoleSheet;
  page: Pick<CutPage, "page" | "sheet">;
  units: SheetUnits;
  items: JobItem[];
  info: ApprovalInfo;
  date: string;
  sets?: ApprovalRecord[];
  answers?: ApprovalAnswer[];
  /** The pages of `info.own`, drawn. */
  own?: DetailPage[];
}

/** New panels that are alike: one number, size and holes. */
interface Kind {
  mark: string;
  p: DrawnPanel;
  count: number;
  walls: Map<string, number>;
}

export function holeApprovalSet(i: HoleSetInput): ApprovalSet {
  const { units, info, sheet } = i;
  const paper = paperOf(units);
  const room = roomOf(paper);
  const walls = holeWalls(sheet, i.page);
  const sent = holeRows(walls);
  const asks = i.items.filter(forApprover);
  const questions = asks.map(wordingOf);
  const own = ownPages(info, i.own);
  const attach = attachKey(info, own);
  const { no, date, earlier, base, fresh, changed, gone } = setNumber(i, sent, questions, attach);
  const say = (mm: number) => lengthText(mm, units);

  const kinds = new Map<string, Kind>();
  for (const { wall, panels } of walls) {
    for (const p of panels.filter((q) => q.isNew)) {
      const key = `${p.mark}\n${say(p.width)} x ${say(p.height)}\n${shapeOf(p)}`;
      const kind = kinds.get(key) ?? kinds.set(key, { mark: p.mark, p, count: 0, walls: new Map() }).get(key)!;
      kind.count++;
      kind.walls.set(wall.name, (kind.walls.get(wall.name) ?? 0) + 1);
    }
  }
  const all = [...kinds.values()].sort((a, b) => byMark(a.mark, b.mark));
  const total = all.reduce((s, k) => s + k.count, 0);
  const holes = all.reduce((s, k) => s + k.count * k.p.spots.length, 0);

  // ---- Walls ----
  const content = walls.map((w) => ({
    wall: w.wall,
    pieces: w.panels.map((p): Piece => ({ p: { key: p.id, ring: p.ring, box: p.box }, id: p.mark, width: p.width, height: p.height, fill: p.isNew ? NEW_FILL : "#ffffff", joint: 0 })),
  }));
  const scales = { scales: [{ page: sheet.page, scale: sheet.mm / POINT_MM }] } as unknown as Pick<CutList, "scales">;
  const basic = scaleFor(content.flatMap((w) => w.pieces), units);
  const laid = (scale: number) => arrange(viewsOf(content, units, [scales], { w: room.x1 - room.x0, h: room.y1 - room.y0 }, [], scale), room);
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
  const byId = new Map(sheet.panels.map((p) => [p.id, p]));
  const boxes = sheet.panels.map((p) => p.box);
  const drafts: Draft[] = [];
  for (let s = 0; s < sheetsOf(places); s++) {
    const here = places.filter((p) => p.sheet === s);
    const marks: Mark[] = [];
    for (const { view: v, x, y, no: viewNo } of here) {
      const flags = asks.flatMap((q) => q.places.filter((q2) => q2.page === v.page && q2.box.minX < v.box.maxX && q2.box.maxX > v.box.minX && q2.box.minY < v.box.maxY && q2.box.maxY > v.box.minY).slice(0, 1).map((q2) => ({ no: q.no, at: { x: Math.min(v.box.maxX, q2.box.maxX), y: Math.min(v.box.maxY, q2.box.maxY) } })));
      drawView(marks, v, x, y, background(i.page.sheet.shapes, v, boxes), units, sheet.mm, flags);
      for (const q of v.pieces) {
        const p = byId.get(q.p.key)!;
        for (const h of p.holes) marks.push({ t: "dot", p: { x: x + DIMS.left + (h.at.x - v.box.minX) * v.k, y: y + DIMS.bottom + (h.at.y - v.box.minY) * v.k }, r: Math.max(h.d / v.scale / 2, 0.55), color: !p.isNew ? GRAY : h.fixed ? FIXED : SLIDING });
      }
      clouds(marks, v, x, y, changed, no - 1);
      viewTitle(marks, x + 2, y, String(viewNo), v.name, `PAGE ${v.page} OF ${i.pdf}`, scaleWords(v.scale, units), Math.min(v.w - 6, 190));
    }
    marks.push(text("Blue panels get the holes of this set: red holes let the panel move, the blue one is fixed. Gray holes are on the drawings already.", room.x0, room.y0 - 4, SMALL, { color: GRAY }));
    const used = [...new Set(here.map((p) => scaleWords(p.view.scale, units)))];
    drafts.push({ number: `E-${s + 1}`, title: "HOLES ON THE WALLS", scale: used.length === 1 ? used[0] : "AS NOTED", marks });
  }

  drafts.push(...listSheets(sheet, all, say, room));
  drafts.push(...panelSheets(all, say, room));
  const typical = typicalSheets({ attach: info.attach, kinds: info.attachKinds, units, fold: undefined, room: { ...room, y0: room.y0 + 22, y1: room.y1 - 18 } });
  const first = drafts.filter((d) => d.number.startsWith("D-")).length + 1;
  const attached = attachedSheets(first, info, typical, own, room);
  drafts.find((d) => d.number === "D-1")?.marks.push(text(`HOW THE PANELS ARE ATTACHED: ${attached.said || "not given in this set. By others unless shown"}.`, room.x0, room.y0, 3.6, { bold: true, color: RED }), ...attachNote(info, room));
  drafts.push(...attached.drafts);
  drafts.push(...questionSheets(asks, i.pdf, room));

  // ---- The cover ----
  const cover: Draft = { number: "C-1", title: "COVER", scale: "NONE", marks: [] };
  const sheets = ["C-1", ...drafts.map((d) => d.number)];
  const since = base ? [...changeLines(base, [...fresh], gone, false), ...(base.details !== attach ? [`The attachment details are not the same as in set ${base.no}.`] : [])] : [];
  const sizes = new Map<string, number>();
  for (const k of all) for (const h of k.p.spots) {
    const key = `${h.fixed ? "Fixed: the panel is held here" : "Sliding: the panel can move"}\n${say(h.d)}`;
    sizes.set(key, (sizes.get(key) ?? 0) + k.count);
  }
  coverSheet(cover.marks, {
    info, pdf: i.pdf, subtitle: "HOLES IN PANELS, FOR APPROVAL", sheets: [{ number: "C-1", title: "Cover" }, ...drafts.map((d) => ({ number: d.number, title: d.title }))], since,
    facts: [["SENT TO", info.sentTo ?? ""], ["DATE", date], ["SET", String(no)], ["FROM THE DRAWINGS", i.pdf], ["PANELS WITH HOLES", String(total)], ["HOLES", String(holes)], ["OPEN QUESTIONS", String(asks.length)]],
    key: (marks, x, y) => {
      marks.push(text("HOLES", x, y - 7, 7, { bold: true }));
      return table(marks, x, y - 11, [200, 80, 50], [["KIND", "WIDTH OF THE HOLE", "NUMBER"], ...[...sizes].map(([k, count]) => [...k.split("\n"), String(count)])], { right: [2], row: 9.5, h: 4.8 });
    },
    notes: [
      "Drilling starts only after this set is approved in writing and an engineer has agreed to the holes.",
      "Only the holes of the blue panels are part of this set. Holes that the drawings already show are not changed.",
      `Panel sizes and places come from ${i.pdf}, dated as sent. Site conditions are to be confirmed by the approver.`,
      "Distances from the edges follow the panels that have holes on the drawings, or what was given.",
      "How far apart holes may stand, and the fasteners, depend on the wind and on what is behind the panels.",
      "Attachment and engineering are by others unless shown.",
      ...(info.attachmentDetails?.trim() ? [`How the panels are attached: ${info.attachmentDetails.trim()}`] : []),
    ],
    check: "Nothing is drilled until this is signed. Check where the holes stand, mark any change on the sheets, and tick one box.",
    signed: engineerBox,
  }, room);
  drafts.unshift(cover);

  const pdf = bindSet(drafts, info, paper, i.pdf, earlier, no, date);
  const record: ApprovalRecord = { no, date, file: i.pdf, sheets, panels: sent.map((r) => r.sent), questions, ...(attach ? { details: attach } : {}) };
  const message = [
    `Please find attached the hole layouts for approval: ${info.job || i.pdf} (${n(holes, "hole")} on ${n(total, "panel")}, set ${no}, ${date}).`,
    ...(base ? [`What changed since set ${base.no} is clouded on the walls and listed on the cover.`] : []),
    "Please check the hole positions, mark any change on the sheets, tick one box on the cover and sign it. An engineer also has to sign the box below it. Nothing is drilled until both are signed.",
    ...(asks.length ? [`There ${asks.length === 1 ? "is 1 open question" : `are ${asks.length} open questions`} on sheet Q-1. Please answer ${asks.length === 1 ? "it" : "them"} with your answer.`] : []),
    ...(typical.length ? ["The attachment details are typical ones, not yet those of a chosen system. Please confirm them, or say what is to be used."] : []),
    ...(info.company ? [`\n${info.company}${info.phone ? `\n${info.phone}` : ""}`] : []),
  ].join("\n\n").replace("\n\n\n", "\n\n");
  return { pdf, sheets, message, record };
}

/** The box for the engineer, below that of the approver. */
function engineerBox(marks: Mark[], x: number, y: number, wide: number): number {
  let at = para(marks, "AGREEMENT OF THE ENGINEER", x + 4, y - 6, 4.5, wide - 8, { bold: true });
  at = para(marks, "Hole positions, spacing and fasteners are checked and agreed. Nothing is drilled until this is signed too.", x + 4, at - 1, 3.2, wide - 8) - 3;
  for (const name of ["NAME", "FIRM", "SIGNATURE", "DATE"]) {
    marks.push(text(name, x + 4, at - 6, SMALL), line(x + 30, at - 7, x + wide - 4, at - 7, 0.25));
    at -= 12;
  }
  marks.push(stroke(rect(x, at - 3, wide, y - at + 3), 0.5));
  return at - 3;
}

/** The hole list, what stays without holes, and the distances from the edges. */
function listSheets(sheet: HoleSheet, all: Kind[], say: (mm: number) => string, room: Room): Draft[] {
  const drafts: Draft[] = [];
  let marks: Mark[] = [];
  let y = 0;
  const open = () => {
    marks = [];
    drafts.push({ number: `L-${drafts.length + 1}`, title: "HOLE LIST", scale: "NONE", marks });
    y = room.y1;
  };
  open();
  const block = (heading: string, widths: number[], head: string[], rows: string[][], right: number[] = []) => {
    if (!rows.length) return;
    let from = 0;
    while (from < rows.length) {
      if (y - (8 + rowHeight(head) + rowHeight(rows[from])) < room.y0) open();
      marks.push(text(from ? `${heading}, continued` : heading, room.x0, y - 5, 5, { bold: true }));
      y -= 8;
      let left = y - rowHeight(head);
      let to = from;
      while (to < rows.length && left - rowHeight(rows[to]) >= room.y0) left -= rowHeight(rows[to++]);
      y = table(marks, room.x0, y, widths, [head, ...rows.slice(from, to)], { right }) - 10;
      from = to;
      if (from < rows.length) open();
    }
  };
  const lines = (s: string, w: number) => wrapText(s, 3.2, w - 2).join("\n");
  const fixedAt = (p: DrawnPanel) => { const h = p.spots.find((q) => q.fixed); return h ? `${say(h.x)} from the left, ${say(p.height - h.y)} from the top` : "none"; };
  block("PANELS THAT GET HOLES, sizes of the face", [24, 12, 46, 20, 22, 128, 128, 80, 110], ["NUMBER", "QTY", "SIZE (W x H)", "HOLES", "GRID", "ACROSS, FROM THE LEFT EDGE", "DOWN, FROM THE TOP EDGE", "FIXED HOLE", "WALLS"],
    all.map((k) => [k.mark, String(k.count), `${say(k.p.width)} x ${say(k.p.height)}`, String(k.p.spots.length), k.p.grid, lines(k.p.across, 128), lines(k.p.down, 128), lines(fixedAt(k.p), 80), lines([...k.walls].map(([w, c]) => (k.walls.size > 1 || c !== k.count ? `${w} (${c})` : w)).join(", "), 110)]), [1, 3]);
  block("PANELS THAT STAY WITHOUT NEW HOLES", [24, 46, 300], ["NUMBER", "SIZE (W x H)", "WHY"], sheet.bare.map((b) => [b.mark, `${say(b.width)} x ${say(b.height)}`, lines(b.why, 300)]));
  block("DISTANCES FROM THE EDGES", [120, 40, 250], ["EDGE AT", "DISTANCE", "FROM"], sheet.distances.map((d) => [lines(d[0], 120), d[1], lines(d[2], 250)]));
  return drafts;
}

/** Each kind of panel once, with the distances of its holes. */
function panelSheets(all: Kind[], say: (mm: number) => string, room: Room): Draft[] {
  // Panels that are cut and drilled alike stand once, whatever their numbers.
  const alike = new Map<string, Kind[]>();
  for (const k of all) {
    const key = `${say(k.p.width)} ${say(k.p.height)} ${shapeOf(k.p)}`;
    (alike.get(key) ?? alike.set(key, []).get(key)!).push(k);
  }
  const [columns, rows] = [4, 3];
  const [cw, ch] = [(room.x1 - room.x0) / columns, (room.y1 - room.y0 - 8) / rows];
  const drafts: Draft[] = [];
  let at = 0;
  for (const kinds of alike.values()) {
    if (at % (columns * rows) === 0) drafts.push({ number: `D-${drafts.length + 1}`, title: "HOLE DISTANCES", scale: "NOT TO SCALE", marks: [] });
    const { marks } = drafts[drafts.length - 1];
    const cell = at % (columns * rows);
    const [x, top] = [room.x0 + (cell % columns) * cw, room.y1 - Math.floor(cell / columns) * ch];
    const p = kinds[0].p;
    const numbers = kinds.map((k) => k.mark).join(", ");
    const count = kinds.reduce((s, k) => s + k.count, 0);
    drawPanel(marks, x, top - ch + 24, cw - 8, ch - 30, p, say);
    viewTitle(marks, x, top - ch + 6, String(++at), numbers.length > 40 ? `${kinds[0].mark} and ${kinds.length - 1} more` : numbers, `${n(count, "panel")}, ${say(p.width)} x ${say(p.height)}${numbers.length > 40 ? ", see the list" : ""}`, "NOT TO SCALE", cw - 10);
  }
  if (drafts.length) drafts[0].marks.push(text("Each panel is seen from the face. Red: the panel can move. Blue: the fixed hole. Sizes run to the middle of a hole.", room.x0, room.y0 + 7, 3.4, { color: GRAY }));
  return drafts;
}

function drawPanel(marks: Mark[], x: number, y: number, w: number, h: number, p: DrawnPanel, say: (mm: number) => string) {
  const [left, above] = [22, 18];
  const k = Math.min((w - left - 4) / p.width, (h - above - 4) / p.height);
  const [ox, oy] = [x + left + (w - left - p.width * k) / 2, y + (h - above - p.height * k) / 2];
  const to = (q: Vec2): Vec2 => ({ x: ox + q.x * k, y: oy + q.y * k });
  marks.push(stroke(p.outline.map(to), 0.45, INK));
  for (const spot of p.spots) {
    const c = to(spot);
    marks.push(fill(Array.from({ length: 12 }, (_, j) => ({ x: c.x + 1.1 * Math.cos((j * Math.PI) / 6), y: c.y + 1.1 * Math.sin((j * Math.PI) / 6) })), spot.fixed ? FIXED : SLIDING));
  }
  const steps = (v: number[], size: number) => [0, ...v.sort((a, b) => a - b).filter((q, i) => !i || q - v[i - 1] > 1), size];
  // Across, above the panel. Words that don't fit between their lines stand a line higher, in turn.
  const xs = steps(p.spots.map((s) => s.x), p.width);
  const top = oy + p.height * k;
  let raised = false;
  marks.push(line(ox, top + 5, ox + p.width * k, top + 5, 0.18, BLUE));
  for (const [i, v] of xs.entries()) {
    marks.push(line(ox + v * k, top + 1, ox + v * k, top + 6.5, 0.13, BLUE));
    if (!i) continue;
    const str = say(v - xs[i - 1]);
    raised = widthOf(str, SMALL) > (v - xs[i - 1]) * k && !raised;
    marks.push(text(str, ox + ((v + xs[i - 1]) / 2) * k, top + (raised ? 11 : 6.5), SMALL, { align: "center", color: BLUE }));
  }
  // Down, from the top edge, left of the panel.
  const ys = steps(p.spots.map((s) => p.height - s.y), p.height);
  let out = false;
  marks.push(line(ox - 5, oy, ox - 5, top, 0.18, BLUE));
  for (const [i, v] of ys.entries()) {
    marks.push(line(ox - 6.5, top - v * k, ox - 1, top - v * k, 0.13, BLUE));
    if (!i) continue;
    const str = say(v - ys[i - 1]);
    out = widthOf(str, SMALL) > (v - ys[i - 1]) * k && !out;
    marks.push(text(str, ox - (out ? 11 : 6), top - ((v + ys[i - 1]) / 2) * k, SMALL, { align: "center", color: BLUE, turned: true }));
  }
}
