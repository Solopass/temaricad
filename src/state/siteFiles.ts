// On paper: what to measure on site, as a list to write on and as the sheets with the same numbers. And in the spreadsheet of a
// job: what was measured, and every panel that has another size because of it.
import { openPage } from "../io/pdfStamp";
import { plotOver } from "../io/pdfPlotter";
import type { Mark } from "../io/plot";
import type { Cell, Sheet } from "../io/xlsx";
import type { Box } from "../kernel/colorFaces";
import { samePanel } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import { POINT_MM } from "../kernel/sheetPage";
import { textWidth } from "../kernel/textMetrics";
import type { CutList, CutNumber } from "./cutList";
import { mm, plate, words } from "./cutListFiles";
import { MEASURE_FILE, type NumberedSpan, type SiteSettled, resultWords, siteName, spanWords } from "./siteSizes";
import { sizeBefore, spanPoint } from "./siteSpans";
import { blank, listPaper, wallWords } from "./wallLists";

export const MEASURE_MARKED = "What to measure marked.pdf";
export const SITE_TAB = "Measured on site";

/** The nearest size a tape shows. */
const taped = (v: number, units: SheetUnits) => lengthText(units === "in" ? Math.round(v / (25.4 / 16)) * (25.4 / 16) : Math.round(v), units);

/** The sizes written on the sheet and its lines tell two different things here, so only the wall can say. */
const doubtful = (s: NumberedSpan) => Math.abs(s.drawn - s.lines) > 6.4;
/** The fewest lengths that go over every panel, the longest first: they say most for the least climbing. And the doubtful ones. */
export function mainSpans(spans: NumberedSpan[]): Set<NumberedSpan> {
  const out = new Set(spans.filter(doubtful));
  const known = { width: new Set<string>(), height: new Set<string>() };
  for (const s of [...spans].filter((q) => !q.opening).sort((a, b) => b.drawn - a.drawn || a.no - b.no)) {
    const fresh = s.rows.flatMap((r) => r.keys).filter((k) => !known[s.side].has(k));
    if (fresh.length) out.add(s);
    for (const k of fresh) known[s.side].add(k);
  }
  return out;
}

/** What a length is, short enough for a column. */
function shortWords(s: NumberedSpan, units: SheetUnits, call: (key: string) => string): string {
  const keys = s.rows[0].keys;
  const lines = doubtful(s) ? `, by its lines ${taped(s.lines, units)}` : "";
  const ends = keys.length === 1 ? call(keys[0]) : `${call(keys[0])} to ${call(keys.at(-1)!)}`;
  if (s.opening) return `Opening, ${ends}${lines}`;
  const rows = s.rows.length > 1 ? `, ${s.rows.length} ${s.side === "width" ? "rows" : "columns"}` : "";
  return `${keys.length} ${keys.length === 1 ? "panel" : "panels"}, ${ends}${rows}${lines}`;
}
/** The list to write on. */
export function measurePdf(spans: NumberedSpan[], units: SheetUnits, pdf: string, call: (key: string) => string): Uint8Array {
  const { room, page, skip, fits, put, row, done } = listPaper(units, `${pdf} what to measure`);
  const main = mainSpans(spans);
  const place = (s: NumberedSpan) => `${s.wall ? wallWords(s.wall) : "A wall without a title"}, page ${s.page}`;
  const over = "How to measure";
  page(over);
  put(`${pdf}: what to measure on site`, 5.5, true);
  skip(1);
  put("Real walls are never quite what is drawn, and a panel that is cut too large can't be hung. So the walls are measured before panels are cut.", 3.6);
  skip(2);
  for (const t of [
    `The numbers are on "${MEASURE_MARKED}" too, where each one is a line on the elevation. Start with the ones marked FIRST: together they go over every panel, and over places where the written sizes and the lines of the sheet differ. The others say where along the wall the difference is.`,
    "Measure from where the first panel begins to where the last one ends. That is not always the end of the wall: leave out what the drawing leaves free there, such as a trim or a joint.",
`If you can only measure between two other points, write down what the drawing says for those two points as well. Type both, such as S-3 = ${units === "in" ? `40' 3 1/4" for 40' 2 1/2"` : "12280 for 12262"}.`,
    "Measure in three places: a width low, in the middle and high; a height left, in the middle and right. Write all three down. If they differ, the smallest is the one that panels have to fit into, and for an opening that panels go around, such as a window, it is the largest. Write it under Use. Ask when they differ by more than " + (units === "in" ? '1/4"' : "6 mm") + ".",
    "Also check with a level or the two diagonals whether the ends are plumb. This list knows only lengths.",
    "Write down the date and who measured.",
  ].entries()) {
    put(`${t[0] + 1}. ${t[1]}`, 3.4);
    skip(1.2);
  }
  skip(2);
  put("Date: ______________________     Measured by: ______________________________", 3.6);
  skip(2);
  put("Sizes measured here change nothing by themselves. TemariCad asks which panels take up a difference.", 3.4, true);
  const cols = [11, 13, room - 126, 26, 19, 19, 19, 19];
  const names = ["No.", "", "What", "Drawn", "Low, left", "Middle", "Top, right", "Use"];
  for (const wall of [...new Set(spans.map(place))]) {
    const mine = spans.filter((s) => place(s) === wall);
    page(wall);
    put(wall, 6, true);
    for (const [title, those] of [["Widths", mine.filter((s) => s.side === "width")], ["Heights", mine.filter((s) => s.side === "height")]] as const) {
      if (!those.length) continue;
      if (!fits(4)) page(wall);
      skip(4);
      put(title, 4.2, true);
      row(cols, names, true);
      for (const s of [...those.filter((q) => main.has(q)), ...those.filter((q) => !main.has(q))]) {
        if (!fits(1)) {
          page(wall);
          put(`${wall}, continued`, 4.5, true);
          skip(2);
          row(cols, names, true);
        }
        row(cols, [siteName(s.no), main.has(s) ? "FIRST" : "", shortWords(s, units, call), taped(s.drawn, units), ...Array.from({ length: 4 }, () => [blank(1, 17)])], main.has(s));
      }
    }
  }
  return done();
}

const COLORS = { width: "#7a2bbf", height: "#00705a" };
const hits = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
/** The sheets with a line for every length. */
export function measureMarked(bytes: Uint8Array, spans: NumberedSpan[]): Uint8Array {
  let pdf = bytes;
  const main = mainSpans(spans);
  for (const k of [...new Set(spans.map((s) => s.page))].sort((a, b) => a - b)) {
    const page = openPage(pdf, k);
    const marks: Mark[] = [];
    const taken: Box[] = [];
    // The main ones choose their place first.
    for (const s of spans.filter((q) => q.page === k).sort((a, b) => Number(main.has(b)) - Number(main.has(a)) || b.drawn - a.drawn)) {
      const h = main.has(s) ? 7 : 5;
      const name = siteName(s.no);
      const w = textWidth(name, h, { bold: true }) + 2;
      // Where along its row a line and its number cover no others.
      const [half, tall] = s.side === "width" ? [w / 2, h / 2 + 1] : [h / 2 + 1, w / 2];
      let best: { at: number; mid: number; bad: number } | null = null;
      for (const r of s.rows) for (const f of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) for (const g of [0.5, 0.3, 0.7, 0.15, 0.85]) {
        const [at, mid] = [r.lo + f * (r.hi - r.lo), s.from + g * (s.to - s.from)];
        const label = spanBox(s, mid - half, mid + half, at - tall, at + tall);
        const line = spanBox(s, s.from, s.to, at - 0.8, at + 0.8);
        const bad = taken.filter((b) => hits(b, label)).length * 3 + taken.filter((b) => hits(b, line)).length;
        if (!best || bad < best.bad) best = { at, mid, bad };
        if (!bad) break;
      }
      const { at, mid } = best!;
      taken.push(spanBox(s, mid - half, mid + half, at - tall, at + tall), spanBox(s, s.from, s.to, at - 0.8, at + 0.8));
      const color = COLORS[s.side];
      const pen = main.has(s) ? 0.45 : 0.2;
      const bar = (a: number, b: number, c: number, d: number): Mark => ({ t: "stroke", pts: [mm(spanPoint(s, a, b)), mm(spanPoint(s, c, d))], closed: false, pen, color, ...(s.opening ? { dash: [1.4, 0.9] } : {}) });
      marks.push(bar(s.from, at, s.to, at), bar(s.from, at - 4, s.from, at + 4), bar(s.to, at - 4, s.to, at + 4));
      const c = spanPoint(s, mid, at);
      marks.push(plate(c, w, h + 1), words(name, c, h, 0, color));
    }
    const title = `What to measure on site. Violet: widths. Green: heights. Thick: measure these first. Dashed: openings. The list to write on is "${MEASURE_FILE}".`;
    const w = textWidth(title, 9, { bold: true }) + 10;
    marks.push(plate({ x: 6 + w / 2, y: page.height - 12 }, w, 14), words(title, { x: 6 + w / 2, y: page.height - 12 }, 9));
    const { ops, look } = plotOver({ marks, bbox: null }, { minX: 0, minY: 0, maxX: page.width * POINT_MM, maxY: page.height * POINT_MM }, 1, { scale: 1 });
    pdf = page.add(ops, look);
  }
  return pdf;
}
/** A box given along and across a length. */
function spanBox(s: Pick<NumberedSpan, "side">, a: number, b: number, lo: number, hi: number): Box {
  return s.side === "width" ? { minX: a, maxX: b, minY: lo, maxY: hi } : { minX: lo, maxX: hi, minY: a, maxY: b };
}
/** Where a length is on its page: its first row. */
export const spanPlace = (s: NumberedSpan) => ({ page: s.page, box: spanBox(s, s.from, s.to, s.rows[0].lo, s.rows[0].hi) });

/** The measurements, and below them every panel they changed with all the sizes it has had. */
export function siteTab(settled: SiteSettled, lists: { name: string; list: CutList; before: CutNumber[] }[], call: (key: string) => string): Sheet {
  const all = lists.map((l) => l.list);
  const { units } = all[0];
  const say = (v: number) => lengthText(v, units);
  const rows: Cell[][] = settled.results.map((r) => {
    const { site, span } = r;
    return [siteName(site.no), site.page, span?.wall ? wallWords(span.wall) : null, span ? spanWords(span, call) : `a ${site.side}`, span ? taped(span.lines, units) : null, span ? say(span.drawn) : null, site.instead === undefined ? null : say(site.instead), say(site.measured), span ? (Math.abs(r.off) < 0.05 ? "none" : `${r.off > 0 ? "+" : "-"}${say(Math.abs(r.off))}`) : null, resultWords(r, all, call)];
  });
  const changed: Cell[][] = lists.flatMap(({ name, list, before }) =>
    list.pieces.flatMap((p) => {
      if (p.out || !p.drawnSize) return [];
      const K = (list.scales.find((s) => s.page === p.page)?.scale ?? 1) * POINT_MM;
      const old = sizeBefore(p);
      const was = [...before].reverse().find((q) => Math.abs(q.width - old[0]) < 0.5 && Math.abs(q.height - old[1]) < 0.5 && samePanel(q.key, p.key)) ?? list.sizes.find((s) => s.rect && Math.abs(s.width - old[0]) < 0.5 && Math.abs(s.height - old[1]) < 0.5);
      const now = [p.width, p.height];
      const lines = [p.box.maxX - p.box.minX, p.box.maxY - p.box.minY];
      return ([0, 1] as const).flatMap((i): Cell[][] => {
        if (Math.abs(now[i] - old[i]) < 0.05) return [];
        const by = settled.sites.filter((s) => s.side === (i ? "height" : "width") && s.moves?.some(([k]) => samePanel(k, p.key))).map((s) => siteName(s.no));
        return [[p.id, lists.length > 1 ? name : null, was?.id ?? null, p.page, p.area, i ? "height" : "width", taped(lines[i] * K, units), p.hand === "size" || p.hand === "added" ? "by hand" : p.written[i] ? say(old[i]) : null, say(old[i]), say(now[i]), by.join(", ")]];
      });
    }),
  );
  changed.sort((a, b) => String(a[0]).localeCompare(String(b[0]), "en", { numeric: true }));
  const none = changed.length ? [] : [["No panel has changed yet."]];
  return {
    name: SITE_TAB,
    widths: [12, 22, 24, 48, 18, 18, 24, 20, 18, 80, 16],
    rows: [
      ["No.", "Page", "Wall, by the title below it", "What", "By its lines", "By the list", "Drawn for other points", "Measured", "Difference", "What came of it"],
      ...rows,
      [null],
      ["Panels with another size because of it"],
      ["Panel # now", "Type and color", "Panel # before", "Page", "Area", "Side", "By its lines", "Written on the sheet", "In the list before", "Size now", "Because of"],
      ...changed,
      ...none,
    ],
  };
}
