// Agent tools for cut lists from a PDF and for the first check of one. People order and cut from what the agent says, so
// every answer says first whether something is doubtful, and no tool can settle a doubt: that takes a person who looks.
import { lengthArg } from "../api/registry";
import { FOLD_KEYS, fixesOf } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import type { PdfSource } from "../kernel/underlay";
import { isPdf } from "../io/pdfPage";
import { type ColorList, type CutCheck, type CutList, type CutLists, type CutPage, CutListProblem, type SheetColor, NO_KEY, areaText, colorNamed, foldText, hexOf, makeCutList, nameOf, namedColors, oneOfAll, readCutPage, reasonOf, sheetColors, togetherLists, wordsOf } from "../state/cutList";
import { type StockCount, sheetText, stockSoon } from "../state/cutStock";
import { stockPdf } from "../state/cutStockFiles";
import { allWorkbook, cutMarkedPdf, cutWorkbook } from "../state/cutListFiles";
import { CHECK_WARNING, USUAL_QUESTIONS, firstCheck, questionsText } from "../state/firstCheck";
import { pdfSource } from "../state/ontoPdf";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { drawArgs, numbersOn, originOf } from "../state/cutPanels";
import { flatPieces } from "../state/flatPiece";
import { drawnParts } from "../state/panelParts";
import { rememberPdf } from "../state/originalPdf";
import { okToRemove, oneStep } from "./commands";
import { sayLength } from "./lengths";
import { type Args, type Handler, drawable, fail, findLayer, obj, onlyKeys, ownObjects, store } from "./common";

/** More pages than this in one call would keep the model waiting too long. */
const MOST_PAGES = 8;

interface OpenSheets {
  pdf: Omit<PdfSource, "page">;
  bytes: Uint8Array;
  total: number;
  /** By number. Read once, as each takes seconds. */
  pages: Map<number, CutPage>;
}
let sheets: OpenSheets | null = null;
/** What the last list was of. It is counted again for every answer, so that corrections and undo always show. */
let last: { of: OpenSheets; pages: number[]; color: string } | null = null;
/** How much the last sizes given by hand are larger than what was read, mm. */
let grown: { width: number; height: number }[] = [];
/** So many sizes in a row, all larger by the same, are folded edges put in by hand. */
const SAME_GROWTH = 3;
export function forgetCutSheets() {
  sheets = null;
  last = null;
  grown = [];
}

export function bytesOf(a: Args): Uint8Array {
  if (typeof a.path !== "string" || !/\.pdf$/i.test(a.path)) fail("'path' must be the name of a PDF in the agent folder (see list_files)");
  const f = obj(a._file, "file (the bridge didn't send it)");
  if (typeof f.base64 !== "string") return fail("The bridge sent no file data");
  const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
  if (!isPdf(bytes)) fail("That file is not a PDF.");
  return bytes;
}

/** The PDF of a call, with the pages that were read already. */
function sheetsOf(a: Args, bytes: Uint8Array): OpenSheets {
  const { page: _p, ...pdf } = pdfSource(bytes, (a.path as string).split(/[\\/]/).pop()!, typeof a._full === "string" ? a._full : null, 1);
  return sheets?.pdf.print === pdf.print && sheets.pdf.bytes === pdf.bytes ? sheets : { pdf, bytes, total: 0, pages: new Map<number, CutPage>() };
}
/** For a whole job (jobTools): the pages it needs, and what the other tools go on from when it is done. */
export function jobSheets(a: Args, bytes: Uint8Array, file: OpenPdf) {
  const of = sheetsOf(a, bytes);
  of.total = file.pages;
  sheets = of;
  return {
    pdf: of.pdf,
    page: async (k: number) => of.pages.get(k) ?? of.pages.set(k, await readCutPage(file, k)).get(k)!,
    counted: (pages: number[], color: string) => {
      last = { of, pages, color };
      grown = [];
    },
  };
}
export function tooManyPages(total: number, pages: number[] | undefined) {
  if ((pages?.length ?? total) > MOST_PAGES) fail(`The PDF has ${total} pages. Give pages: the ones with the panels, at most ${MOST_PAGES}.`);
}

async function read(a: Args): Promise<{ of: OpenSheets; pages: number[] }> {
  const bytes = bytesOf(a);
  if (a.pages !== undefined && !(Array.isArray(a.pages) && a.pages.length && a.pages.every((k) => Number.isInteger(k) && (k as number) >= 1))) fail("'pages' must be a list of page numbers from 1");
  const of = sheetsOf(a, bytes);
  // Opening a PDF takes its bytes away.
  const file = await openPdf(bytes.slice()).catch((e: Error) => fail(e.message));
  try {
    of.total = file.pages;
    const pages = a.pages === undefined ? Array.from({ length: file.pages }, (_, i) => i + 1) : [...new Set(a.pages as number[])].sort((p, q) => p - q);
    const none = pages.find((k) => k > file.pages);
    if (none) fail(`There is no page ${none}: the PDF has ${file.pages}.`);
    tooManyPages(file.pages, pages);
    sheets = of;
    for (const k of pages) if (!of.pages.has(k)) of.pages.set(k, await readCutPage(file, k).catch((e: Error) => fail(e.message)));
    return { of, pages };
  } finally {
    file.close();
  }
}

export const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
export const short = <T,>(list: T[], most: number) => (list.length > most ? { first: list.slice(0, most), more: list.length - most } : list);
/** A long sentence cut at a word, for answers that a small model has to hold in its memory. */
export const brief = (s: string, most = 140) => (s.length > most ? `${s.slice(0, s.lastIndexOf(" ", most) || most).replace(/[,;:]$/, "")} …` : s);
const checksIn = (checks: CutCheck[], most: number) => short(checks.map((c) => (c.page ? `Page ${c.page}: ${c.text}` : c.text)), most);
const unsureIn = (l: CutList) => l.sizes.reduce((s, q) => s + q.unsure, 0);
/** Panels that aren't plain rectangles: notched ones, and ones cut at an angle. */
const shapedIn = (l: CutList) => l.sizes.reduce((s, q) => s + (q.rect ? 0 : q.count), 0);
/** The first thing in every answer about a list. */
export const statusOf = (unsure: number, all: number) => (unsure ? `NOT CERTAIN: ${unsure} of ${n(all, "panel")} ${unsure === 1 ? "is" : "are"} doubtful.` : `The program has no doubt about single panels, but nobody has checked the list of ${n(all, "panel")}.`);
export function tellUser(unsure: number, fold: boolean, waste: boolean, sized = 0, shaped = 0): string {
  const open = [...(fold ? [] : ["folded edges were not given, so the cut size is only the visible face"]), ...(waste ? [] : ["no waste was given"])];
  return `Say in your answer: ${[...(unsure ? [`${n(unsure, "panel")} ${unsure === 1 ? "is" : "are"} doubtful, which ones and why`] : []), ...(sized ? [`${n(sized, "panel")} ${sized === 1 ? "has" : "have"} a size that was given by hand, not read`] : []), ...(shaped ? [`${n(shaped, "panel")} ${shaped === 1 ? "is" : "are"} not a plain rectangle but notched or sloped, so the width and height are only the piece to cut ${shaped === 1 ? "it" : "them"} from`] : []), ...open, "nobody has checked the list, so compare it with the sheets before ordering or cutting"].join("; ")}. Don't call the list certain, checked or ready to cut.`;
}
const extrasOf = (l: CutList) => ({ folds: l.fold ? foldText(l.fold, l.units) : "not given", waste: l.waste === null ? "not given" : `${l.waste}%` });

/** The full sheets to buy. The notes say what the number depends on, so they always come along. */
export const boughtOf = (l: CutList, s: StockCount) => ({ buy: s.sheets, size: sheetText(s.asked, l.units), notes: s.notes });
export const SHEETS_TOO = " Give the number of full sheets only together with what its notes say was assumed or left out.";

async function answerFor(list: CutList, name: string, file: string) {
  const stock = await stockSoon(list);
  const say = (mm: number) => lengthText(mm, list.units);
  const unsure = unsureIn(list);
  // Every doubtful panel is named, those with one reason together: a cut-off list would leave the rest without a reason.
  const doubts = new Map<string, typeof list.pieces>();
  let bits = 0;
  for (const p of list.pieces) {
    if (!p.doubt || list.areas.find((a) => a.letter === p.area)?.out) continue;
    if (p.out) bits++;
    else (doubts.get(reasonOf(p.doubt)) ?? doubts.set(reasonOf(p.doubt), []).get(reasonOf(p.doubt))!).push(p);
  }
  const numbers = (ps: typeof list.pieces) => [...new Set(ps.map((p) => p.id))].map((id) => { const k = ps.filter((p) => p.id === id).length; return k > 1 ? `${id} (${k} of them)` : id; }).join(", ");
  const areas = list.areas.filter((a) => a.pieces);
  return {
    status: statusOf(unsure, list.count),
    file,
    color: name,
    panels: list.count,
    ...(shapedIn(list) ? { notRectangles: shapedIn(list) } : {}),
    faceArea: areaText(list.face, list.units),
    ...(list.fold || list.waste !== null ? { material: areaText(list.order, list.units) } : {}),
    ...extrasOf(list),
    ...(stock ? { fullSheets: boughtOf(list, stock) } : {}),
    sizes: short(list.sizes.map((s) => ({ panel: s.id, count: s.count, width: say(s.width), height: say(s.height), ...(list.fold ? { cutWidth: say(s.cutWidth), cutHeight: say(s.cutHeight) } : {}), ...(s.words ? { shape: s.words } : {}), ...(s.unsure ? { doubtful: s.unsure } : {}) })), 40),
    ...(areas.length > 1 ? { areas: short(areas.map((a) => ({ area: a.letter, page: a.page, panels: a.pieces, ...(a.out ? { counted: false } : {}) })), 30) } : {}),
    ...(doubts.size ? { doubts: [...doubts].sort((a, b) => b[1].length - a[1].length).map(([why, ps]) => ({ panels: numbers(ps), count: ps.length, why, ids: short(ps.map((p) => p.key), 8) })) } : {}),
    ...(bits ? { notCounted: `${n(bits, "small bit")} of this color, too small for a panel.` } : {}),
    ...(list.pieces.some((p) => p.hand) ? { changedByHand: list.pieces.filter((p) => p.hand).length } : {}),
    check: checksIn(list.checks, 12),
    tellUser: tellUser(unsure, !!list.fold, list.waste !== null, list.pieces.filter((p) => p.hand === "size" && !p.out).length, shapedIn(list)) + (stock ? SHEETS_TOO : ""),
  };
}
async function answerForAll(all: CutLists, file: string) {
  const lists = all.colors.flatMap((c) => (c.list?.count ? [{ name: c.name, list: c.list }] : []));
  const stocks: (StockCount | null)[] = [];
  for (const { list } of lists) stocks.push((await stockSoon(list)) ?? null);
  const [unsure, count] = [lists.reduce((s, c) => s + unsureIn(c.list), 0), lists.reduce((s, c) => s + c.list.count, 0)];
  const none = all.colors.filter((c) => !c.list?.count).map((c) => c.name);
  return {
    status: statusOf(unsure, count),
    file,
    color: "all",
    panels: count,
    colors: lists.map(({ name, list }, i) => ({ color: name, panels: list.count, sizes: list.sizes.length, faceArea: areaText(list.face, list.units), ...(list.fold || list.waste !== null ? { material: areaText(list.order, list.units) } : {}), ...extrasOf(list), ...(stocks[i] ? { fullSheets: boughtOf(list, stocks[i]!) } : {}), doubtful: unsureIn(list) })),
    ...(none.length ? { withoutPanels: none } : {}),
    check: checksIn(all.checks, 12),
    tellUser: tellUser(unsure, lists.every((c) => c.list.fold), lists.every((c) => c.list.waste !== null), 0, lists.reduce((s, c) => s + shapedIn(c.list), 0)) + (stocks.some(Boolean) ? SHEETS_TOO : ""),
    next: "read_cut_list with one color gives its sizes and doubts.",
  };
}

/** After a correction: the totals and the sizes that are new. The whole list each time would fill the room of a local model. */
function correctedOf(before: CutList, now: CutList) {
  const say = (mm: number) => lengthText(mm, now.units);
  const line = (s: CutList["sizes"][number]) => `${s.id}: ${s.count} x ${say(s.width)} x ${say(s.height)}`;
  const had = new Set(before.sizes.map(line));
  const fresh = now.sizes.map(line).filter((s) => !had.has(s));
  return { status: statusOf(unsureIn(now), now.count), panels: now.count, faceArea: areaText(now.face, now.units), ...(fresh.length ? { newInTheList: short(fresh, 12) } : {}), changedByHand: now.pieces.filter((p) => p.hand).length };
}

type Counted = { kind: "one"; list: CutList; name: string; color: string } | { kind: "all"; all: CutLists };
async function count(what: NonNullable<typeof last>): Promise<Counted> {
  const pages = what.pages.map((k) => what.of.pages.get(k)!);
  const fixes = fixesOf(store().doc.cutFixes, what.of.pdf);
  // Panels that are on the drawing already keep their numbers.
  const known = (c: SheetColor) => ({ ...(fixes ? { fixes } : {}), numbers: numbersOn(store().doc, what.of.pdf.print, wordsOf(c), store().index.ctx) });
  if (what.color === "all") {
    const named = namedColors(pages);
    if (!named.length) fail(NO_KEY);
    const done: ColorList[] = [];
    for (const c of named) {
      done.push(oneOfAll(pages, c, known(c)));
      // The window and the bridge get a turn in between.
      await new Promise((go) => setTimeout(go, 0));
    }
    return { kind: "all", all: togetherLists(pages, done, fixes) };
  }
  const colors = sheetColors(pages);
  const fit = colorNamed(colors, what.color);
  if (fit.length !== 1) fail(`${fit.length ? `"${what.color}" fits ${fit.length} colors` : `No color is called "${what.color}"`}. There ${colors.length === 1 ? "is" : "are"}: ${colors.slice(0, 20).map((c) => c.name ?? hexOf(c.rgb)).join("; ") || "none"}.${!fit.length && colors.length && colors.every((c) => !c.name) ? " The page has no color key with names, so give one of these colors as it is written here, and tell the user which one you took." : ""}`);
  try {
    return { kind: "one", list: makeCutList(pages, fit[0], known(fit[0])), name: nameOf(fit[0]), color: wordsOf(fit[0]) };
  } catch (e) {
    if (e instanceof CutListProblem) return fail(e.message);
    throw e;
  }
}
const answer = (c: Counted, file: string) => (c.kind === "one" ? answerFor(c.list, c.name, file) : answerForAll(c.all, file));
const before = () => last ?? fail("No cut list was read yet. Use read_cut_list first.");

/** For export_cut_list, which writes a file. */
export async function cutListFile(kind: "xlsx" | "pdf", sheets = false): Promise<{ bytes: Uint8Array; told: object }> {
  const what = before();
  const c = await count(what);
  const { status, color, panels, tellUser: tell } = await answer(c, what.of.pdf.name);
  const told = { status, color, panels, tellUser: tell };
  if (sheets) {
    if (kind !== "pdf") fail("The layouts of the sheets are a PDF: give a path ending in .pdf. The spreadsheet has them in a tab.");
    if (c.kind === "all") return fail("Use read_cut_list with one color first: each color has its own sheets.");
    const stock = (await stockSoon(c.list)) ?? fail("The size of a full sheet was not given. When the user says it, use set_cut_extras first.");
    if (!stock.sheets) fail(stock.notes.join(" "));
    return { bytes: stockPdf(c.list, c.name, stock), told: { ...told, fullSheets: boughtOf(c.list, stock) } };
  }
  if (c.kind === "all") return kind === "xlsx" ? { bytes: allWorkbook(c.all), told } : fail("The marked PDF shows one color. Use read_cut_list with one color, then export_cut_list again, for each color.");
  return { bytes: kind === "xlsx" ? cutWorkbook(c.list, c.name) : cutMarkedPdf(what.of.bytes, c.list, c.name).pdf, told };
}

/** Sizes for real panels: a number alone could be inches or millimeters. */
function sized(a: Args, key: string): string | undefined {
  const v = a[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !/["'″”′’]|[a-z]/i.test(v)) fail(`Give '${key}' as text with its unit, like "59 1/2 in" or "1511 mm".`);
  try {
    lengthArg(v, "mm", key);
  } catch {
    fail(`'${key}' is not a size. Give it like "59 1/2 in" or "1511 mm".`);
  }
  return v as string;
}

export const CUT_HANDLERS: Record<string, Handler> = {
  async read_cut_list(a) {
    onlyKeys(a, ["path", "color", "pages", "_file", "_full", "_stamp"], "read_cut_list");
    if (a.color !== undefined && (typeof a.color !== "string" || !a.color.trim() || a.color.length > 200)) fail("'color' must be words of the color's name in the color key, or all");
    const { of, pages } = await read(a);
    if (a.color === undefined) {
      const colors = sheetColors(pages.map((k) => of.pages.get(k)!));
      return { file: of.pdf.name, pages: of.total, colors: colors.map((c) => c.name ?? hexOf(c.rgb)), next: colors.length ? "Nothing was counted yet. Call read_cut_list again with the color the user asked for, or all." : "No colored panels were found. A scan can't be read." };
    }
    const color = (a.color as string).trim();
    const what = { of, pages, color: /^all$/i.test(color) ? "all" : color };
    const counted = await count(what);
    last = what;
    grown = [];
    return answer(counted, of.pdf.name);
  },

  async correct_cut_list(a) {
    onlyKeys(a, ["action", "panel", "area", "width", "height", "page", "at", "type"], "correct_cut_list");
    const what = before();
    const { version, loadSeq } = store();
    const c = await count(what);
    if (c.kind === "all") return fail("Use read_cut_list with one color first: panel numbers start again for each color.");
    const { list, name } = c;
    const size = { ...(a.width === undefined ? {} : { width: sized(a, "width") }), ...(a.height === undefined ? {} : { height: sized(a, "height") }) };
    if (a.panel !== undefined && a.area !== undefined) fail("Give panel or area, not both.");
    /** The panels that a number or a place means. */
    const meant = () => {
      if (typeof a.panel !== "string" || !a.panel.trim()) return fail("Give 'panel': its number in the list, such as P-2, or one of the ids in doubts.");
      const it = a.panel.trim();
      const found = list.pieces.filter((p) => !p.out && (p.id.toLowerCase() === it.toLowerCase() || p.key === it));
      if (!found.length) fail(`There is no counted panel "${it}" in this list. Numbers can change with every correction: use those of the last answer.`);
      return found;
    };
    const pdf = what.of.pdf;
    let did: string;
    let run: [string, Record<string, unknown>];
    if (a.action === "set_size") {
      if (a.area !== undefined || a.page !== undefined || a.at !== undefined) fail("set_size takes panel, width and height.");
      if (!size.width && !size.height) fail("Give the true width, height or both.");
      const found = meant();
      const now = (k: "width" | "height") => size[k] === undefined || found.every((p) => Math.abs(p[k] - lengthArg(size[k], "mm", k)) < 0.5);
      if (now("width") && now("height")) fail("The list has that size already, so there is nothing to correct. A doubt can't be settled here: the user looks at the panel in Arrange > Cut List from PDF.");
      const by = { width: size.width ? lengthArg(size.width, "mm", "width") - found[0].width : 0, height: size.height ? lengthArg(size.height, "mm", "height") - found[0].height : 0 };
      const alike = (v: number, w: number) => Math.abs(v - w) < 1;
      const row = by.width > 1 || by.height > 1 ? [...grown.filter((g) => alike(g.width, by.width) && alike(g.height, by.height)), by] : [];
      if (row.length >= SAME_GROWTH) fail(`Nothing was changed. This is the third size in a row that is larger by the same amount (${sayLength(by.width)} wide, ${sayLength(by.height)} high). The list holds the visible faces, and folded edges don't belong in them. Take the ${n(SAME_GROWTH - 1, "earlier correction")} back with undo, and give the folds once with set_cut_extras: it works out the cut size of every panel.`);
      grown = row;
      run = ["cutlist.set", { panel: found.map((p) => p.key), ...size, color: name }];
      did = `Size given by hand for ${n(found.length, "panel")} that ${found.length === 1 ? "was" : "were"} ${found[0].id}.`;
    } else if (a.action === "set_type") {
      if (Object.keys(size).length || a.area !== undefined || a.page !== undefined || a.at !== undefined) fail("set_type takes panel and type.");
      if (typeof a.type !== "string" || !a.type.trim()) fail("Give 'type': the code of the panel type the user named, such as M5.");
      const found = meant();
      run = ["cutlist.set", { panel: found.map((p) => p.key), type: (a.type as string).trim() }];
      did = `Type ${(a.type as string).trim()} given for ${n(found.length, "panel")}.`;
    } else if (a.action === "leave_out") {
      if (Object.keys(size).length || a.page !== undefined || a.at !== undefined) fail("leave_out takes panel or area.");
      if (a.area !== undefined) {
        const area = list.areas.find((q) => q.letter === String(a.area).toUpperCase() && q.pieces && !q.out) ?? fail(`There is no counted area "${a.area}". There are: ${list.areas.filter((q) => q.pieces && !q.out).map((q) => q.letter).join(", ")}.`);
        const one = list.pieces.find((p) => p.area === area.letter && p.hand !== "added") ?? fail("That area has only panels added by hand. Leave them out one by one.");
        run = ["cutlist.omit", { panel: one.key, area: true, color: name }];
        did = `Area ${area.letter} with ${n(area.pieces, "panel")} left out.`;
      } else {
        const found = meant();
        if (found.length > 1) fail(`${found[0].id} is ${found.length} panels, so say which one by its id (page:x,y, from the lower left of the page): ${found.slice(0, 12).map((p) => p.key).join("; ")}${found.length > 12 ? "; and more" : ""}. Ask the user when you don't know.`);
        run = ["cutlist.omit", { panel: found[0].key, color: name }];
        did = `${found[0].id} at ${found[0].key} left out.`;
      }
    } else if (a.action === "add") {
      if (a.panel !== undefined || a.area !== undefined) fail("add takes page, at, width and height.");
      const at = obj(a.at, "at");
      if (!what.pages.includes(a.page as number)) fail(`'page' must be a page of this list: ${what.pages.join(", ")}.`);
      if (typeof at.x !== "number" || typeof at.y !== "number") fail("'at' needs x and y, in points of the page from its lower left.");
      if (!size.width || !size.height) fail("Give width and height of the added panel.");
      const sheet = what.of.pages.get(a.page as number)!.sheet;
      if ((at.x as number) < 0 || (at.y as number) < 0 || (at.x as number) > sheet.width || (at.y as number) > sheet.height) fail(`'at' lies off the page, which is ${Math.round(sheet.width)} by ${Math.round(sheet.height)} points.`);
      run = ["cutlist.add", { page: a.page, at: [at.x, at.y], ...size, color: name }];
      did = "One panel added by hand.";
    } else return fail("'action' must be set_size, set_type, leave_out or add. A doubt can't be settled here: the user looks at the panel in Arrange > Cut List from PDF.");
    if (store().version !== version || store().loadSeq !== loadSeq) fail("The drawing changed meanwhile, so nothing was done. Try again.");
    oneStep("correct cut list", (go) => go(run[0], { ...run[1], pdf }));
    const now = await count(what);
    return { changed: did, ...(now.kind === "one" ? correctedOf(list, now.list) : {}), note: "This is only what changed: read_cut_list gives the whole list again. Panel numbers can be new after a correction. It is kept in the open drawing; undo takes it back." };
  },

  async place_cut_list(a, host) {
    onlyKeys(a, ["replace"], "place_cut_list");
    const what = before();
    const { version, loadSeq } = store();
    const c = await count(what);
    if (c.kind === "all") return fail("Use read_cut_list with one color first: panel numbers start again for each color, so each needs a drawing of its own.");
    const args = await drawArgs(c.list, c.color, what.pages.map((k) => what.of.pages.get(k)!), what.of.pdf, () => openPdf(what.of.bytes.slice())).catch((e: Error) => fail(e.message));
    if (store().version !== version || store().loadSeq !== loadSeq) fail("The drawing changed meanwhile, so nothing was done. Try again.");
    let kept = {};
    if (a.replace === true) {
      const own = ownObjects();
      const others = store().doc.entities.filter((e) => originOf(e)?.print === what.of.pdf.print && !own.has(e.id)).length;
      if (others) kept = await okToRemove(host, `draw ${n(others, "panel")} anew that the user had put on the drawing`);
    }
    const r = oneStep("cut list on drawing", (go) => go("cutlist.draw", { ...args, ...(a.replace === true ? { replace: true } : {}) })) as { panels: number; numbers: number; check?: string[] };
    rememberPdf(what.of.bytes);
    host.zoomFit();
    const unsure = unsureIn(c.list);
    return { status: statusOf(unsure, c.list.count), placed: r.panels, numbers: r.numbers, ...(r.check ? { check: r.check } : {}), ...kept, next: "The panels have the numbers of the list. copy_holes puts holes on them, export_panel_cuts without panels makes a cutting file for every number.", tellUser: tellUser(unsure, !!c.list.fold, c.list.waste !== null, 0, shapedIn(c.list)) };
  },

  async draw_folded_panel(a, host) {
    onlyKeys(a, ["panel", "width", "height", ...FOLD_KEYS, "notchFold", "bend", "clearance", "quantity", "notches", "openings", "holes", "replace"], "draw_folded_panel");
    const { version, loadSeq, doc, index } = store();
    const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
    drawable(layer);
    const mark = (s: string) => s.toUpperCase().replace(/[\s.-]/g, "");
    let args: Record<string, unknown> = { ...a };
    // By its number alone: the one on the drawing has holes too, so it goes before the one in the list.
    if (typeof a.panel === "string" && a.width === undefined && a.height === undefined && last && !drawnParts(doc, index.ctx).groups.some((g) => mark(g.mark) === mark(a.panel as string))) {
      const c = await count(last);
      if (c.kind === "all") return fail("Use read_cut_list with one color first: panel numbers start again for each color.");
      args = { ...args, list: c.list, color: c.color, pdf: last.of.pdf };
    }
    let kept = {};
    if (a.replace === true && typeof a.panel === "string") {
      const own = ownObjects();
      const old = flatPieces(doc, index.ctx).filter((f) => f.mark && mark(f.mark) === mark(a.panel as string));
      const groups = new Set(old.map((f) => f.group));
      if (doc.entities.some((e) => e.groups?.some((g) => groups.has(g)) && !own.has(e.id))) kept = await okToRemove(host, `draw panel ${a.panel} anew, which it didn't draw`);
    }
    if (store().version !== version || store().loadSeq !== loadSeq) fail("The drawing changed meanwhile, so nothing was done. Try again.");
    const r = oneStep("panel drawing", (go) => go("draw.foldedPanel", { ...args, layer: layer.id })) as Record<"face" | "flat", { text: string }> & { panel?: string; quantity?: number; from?: string; folds: string; foldLines: number; holes: number; notGiven?: string[]; sheet?: string; warnings?: string[] };
    host.zoomFit();
    return {
      ...(r.panel ? { panel: r.panel } : {}), ...(r.quantity ? { quantity: r.quantity } : {}), ...(r.from ? { from: r.from } : {}), face: r.face.text, flat: r.flat.text, folds: r.folds, foldLines: r.foldLines, ...(r.holes ? { holes: r.holes } : {}),
      ...(r.notGiven ? { notGiven: r.notGiven } : {}), ...(r.sheet ? { sheet: r.sheet } : {}), ...(r.warnings ? { warnings: r.warnings } : {}), ...kept,
      next: "The drawing is complete: outline, fold lines, dimensions, number and notes are on it, so add nothing. Save it. For the cutter: export_cutting for one .dxf, or export_panel_cuts without panels for a .zip with a cutting list.",
      tellUser: `Say in your answer: ${[...(r.notGiven ? [`nobody has said ${r.notGiven.join("; ")}`] : []), "nobody has checked the drawing, so check the sizes before anyone cuts"].join(", and ")}. Don't call it checked or ready to cut.`,
    };
  },

  async set_cut_extras(a) {
    onlyKeys(a, [...FOLD_KEYS, "bend", "waste", "sheet", "gap", "margin", "turn", "color", "said"], "set_cut_extras");
    const what = before();
    if (typeof a.said !== "string" || a.said.trim().length < 3) fail("Give 'said': the user's own words that name these amounts or the sheet size. When the user named none, don't use this tool: say that they are not given.");
    const { said, ...given } = a;
    const r = oneStep("folded edges, waste and sheets", (go) => go("cutlist.extra", { ...given, pdf: what.of.pdf }));
    return { given: { ...(r as object), corrections: undefined }, said, ...(await answer(await count(what), what.of.pdf.name)) };
  },

  async check_pdf(a) {
    onlyKeys(a, ["path", "asked", "pages", "_file", "_full", "_stamp"], "check_pdf");
    if (a.asked !== undefined && (typeof a.asked !== "string" || a.asked.length > 20_000)) fail("'asked' must be the words of whoever gave the job");
    const { of, pages } = await read(a);
    const r = firstCheck(pages.map((k) => of.pages.get(k)!), a.asked as string | undefined, of.total);
    const asks = r.findings.filter((f) => f.ask).length;
    return {
      status: r.findings.length ? `${n(r.findings.length, "finding")}, ${asks} of them to ask about.` : "Nothing was found. That does not mean that the sheets are right.",
      file: of.pdf.name,
      pages: r.pages.map((p) => ({ page: p.page, sheet: p.sheet, scaleWritten: p.named.map((k) => `1:${k}`), scaleTrue: p.scale === null ? "can't be told" : `1:${+p.scale.toFixed(1)}` })),
      findings: short(r.findings.map((f) => ({ no: f.no, text: f.text, ...(f.ask ? { ask: f.ask } : {}), pages: [...new Set(f.places.map((p) => p.page))] })), 25),
      questions: questionsText(r.findings, of.pdf.name, USUAL_QUESTIONS),
      tellUser: `Tell the user every finding with its page, and give the questions to send to whoever gave the job. ${CHECK_WARNING}`,
    };
  },
};
