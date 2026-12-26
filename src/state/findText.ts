// Find and replace for words, wherever a drawing has them: text, callouts, room names, dimensions, tables, symbols,
// the words on sheets, sheet titles and the title block. Nothing here touches the screen or the store.
import { isOpeningNumber } from "../kernel/openingTags";
import { layoutTable } from "../kernel/table";
import { STRIP_TEXTS } from "../kernel/titleBlock";
import type { CadDocument, Entity, Id, Layout, SymbolDef, TextEntity, TitleBlock } from "../kernel/types";
import type { Op, Patch } from "./ops";
import { isRoomTag, roomLabel } from "./roomTags";
import { canSelect } from "./selection";
import { after } from "./sheetIndex";
import { onSheet } from "./sheetModel";
import { editableOnSheet } from "./sheetText";
import { editingSymbol } from "./symbolEditOps";
import { redrawTable, tableOf } from "./tables";

export interface FindOptions {
  /** Capitals must be the same too. */
  matchCase?: boolean;
  /** Not inside longer words: "door" leaves "indoor" alone. */
  wholeWords?: boolean;
}

/** Words in one place. */
export interface Place {
  text: string;
  /** Where they are, in words. */
  where: string;
  /** The sheet they are on. Missing: the drawing itself, or nowhere in particular. */
  sheet?: Id;
  /** The object to show, in the drawing or on that sheet. */
  entity?: Id;
  /** Why they can't be replaced. */
  locked?: string;
  /** Puts other words there. False: they can't be, such as a second tab with the same name. */
  put(next: string, d: Draft): unknown;
}

export interface Hit extends Place {
  /** How often the words are found in this place. */
  count: number;
}

/** Changes being collected, one of each thing however often it is changed. */
interface Draft {
  entities: Map<Id, Entity | null>;
  symbols: Map<Id, SymbolDef>;
  tables: Map<Id, { rows: string[][]; title?: string }>;
  layouts: Layout[];
  titleBlock: TitleBlock | undefined;
}

const HIDDEN = "locked, or on a locked or hidden layer";
const DRAWN = "drawn by the program from its own settings";
const FOREIGN = "part of another program's sheet that can't be changed here";
const LETTER = "[\\p{L}\\p{N}_]";

/** Finds words as typed: nothing in them has a special meaning. A space also finds a line break. */
export function finder(find: string, o: FindOptions = {}): RegExp | null {
  const words = find.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  if (!words.length) return null;
  const re = words.join("\\s+");
  return new RegExp(o.wholeWords ? `(?<!${LETTER})${re}(?!${LETTER})` : re, o.matchCase ? "gu" : "giu");
}

/** Line breaks inside the words found stay when the new words have as many spaces. */
export function replaceWords(text: string, re: RegExp, by: string): string {
  const gaps = by.trim().split(/\s+/).length - 1;
  return text.replace(re, (m) => {
    const had = m.match(/\s+/g) ?? [];
    let i = 0;
    return had.length === gaps && had.some((g) => g.includes("\n")) ? by.replace(/(\S)\s+(?=\S)/g, (_, c: string) => c + had[i++]) : by;
  });
}

/** Every place that has words. */
export function placesOf(doc: CadDocument): Place[] {
  const out: Place[] = [];
  // Groups that the program draws, and would no longer draw again after a change by hand.
  const drawn = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" && (e.view3d || e.panels || e.panelDetails || e.panelFlats || e.panelView || e.roof || e.elevation || e.section || e.wallCut || e.foundation || e.framing || e.openingTypes || e.interior) ? (e.groups?.slice(-1) ?? []) : [])));
  const tables = new Set<Id>();
  const set = (e: Entity, make: (now: Entity, text: string) => Entity | null | false) => (next: string, d: Draft) => {
    const made = make(d.entities.get(e.id) ?? e, next);
    if (made === false) return false;
    d.entities.set(e.id, made);
  };
  const words = (now: Entity, text: string) => (text.trim() ? ({ ...now, text } as Entity) : null);

  for (const e of doc.entities) {
    if (e.kind === "dimension") {
      if (e.textOverride) out.push({ text: e.textOverride, where: "a dimension", entity: e.id, locked: canSelect(doc, e) ? undefined : HIDDEN, put: set(e, (now, t) => ({ ...now, textOverride: t.trim() ? t : undefined }) as Entity) });
      continue;
    }
    if (e.kind !== "text") continue;
    const locked = canSelect(doc, e) ? undefined : HIDDEN;
    const group = e.groups?.at(-1);
    const table = group ? tableOf(doc, e) : null;
    if (table && table !== "changed") {
      if (tables.has(table.carrier.id)) continue;
      tables.add(table.carrier.id);
      const { carrier, members, spec } = table;
      const why = spec.panels || spec.sheets || spec.openings || spec.rooms ? DRAWN : members.every((m) => canSelect(doc, m)) ? undefined : HIDDEN;
      const edit = (f: (t: { rows: string[][]; title?: string }) => void) => (d: Draft) => {
        const t = d.tables.get(carrier.id) ?? { rows: spec.rows.map((r) => [...r]), title: spec.title };
        f(t);
        d.tables.set(carrier.id, t);
      };
      if (spec.title) out.push({ text: spec.title, where: "a table", entity: carrier.id, locked: why, put: (next, d) => edit((t) => (t.title = next.trim() ? next : undefined))(d) });
      spec.rows.forEach((r, i) => r.forEach((text, j) => text && out.push({ text, where: "a table", entity: carrier.id, locked: why, put: (next, d) => edit((t) => (t.rows[i][j] = next))(d) })));
    } else if (isRoomTag(e)) {
      out.push({
        text: e.room.name,
        where: "a room name",
        entity: e.id,
        locked,
        put: set(e, (now, t) => {
          // A room keeps its name when nothing would be left of it.
          if (!t.trim() || now.kind !== "text" || !now.room) return false;
          const room = { ...now.room, name: t };
          return { ...now, room, text: roomLabel(room, room.area, doc.units) };
        }),
      });
    } else if (e.text) out.push({ text: e.text, where: e.callout ? "a callout" : "the drawing", entity: e.id, locked: e.revision || isOpeningNumber(e) || e.view?.of !== undefined || e.view?.part === "scale" || (group && drawn.has(group)) ? DRAWN : locked, put: set(e, words) });
  }

  for (const l of doc.layouts ?? []) {
    const where = `the sheet "${l.name}"`;
    const editable = editableOnSheet(doc, l);
    const swap = (d: Draft, f: (x: Layout) => Layout) => (d.layouts = d.layouts.map((x) => (x.id === l.id ? f(x) : x)));
    for (const e of onSheet(l))
      if (e.kind === "text" && e.text)
        out.push({
          text: e.text,
          where,
          sheet: l.id,
          entity: e.id,
          locked: !editable(e) ? FOREIGN : canSelect(doc, e) ? undefined : HIDDEN,
          put: (next, d) =>
            swap(d, (x) => {
              const f = <T extends Entity>(list: T[] | undefined) => list?.flatMap((n) => (n.id === e.id ? (words(n, next) as T | null) ?? [] : [n]));
              return { ...x, ...(x.entities ? { entities: f(x.entities) } : {}), ...(x.notes ? { notes: f<TextEntity>(x.notes) } : {}) };
            }),
        });
    if (l.title) out.push({ text: l.title, where: `the title of ${where}`, sheet: l.id, put: (next, d) => swap(d, (x) => ({ ...x, title: next.trim() ? next : undefined })) });
    if (l.number) out.push({ text: l.number, where: `the number of ${where}`, sheet: l.id, put: (next, d) => swap(d, (x) => ({ ...x, number: next.trim() ? next : undefined })) });
    // The name of the tab is the title of a sheet that has no other. Two tabs can't have one name.
    if (!l.title) out.push({ text: l.name, where: `the name of ${where}`, sheet: l.id, put: (next, d) => next.trim() && !d.layouts.some((x) => x.id !== l.id && x.name === next.trim()) && swap(d, (x) => ({ ...x, name: next.trim() })) });
  }

  // Symbols that are drawn somewhere, in the drawing or inside one that is.
  const used = new Map<Id, Place["entity"] | undefined>();
  const sheetOf = new Map<Id, Id>();
  const visit = (list: Entity[], shown: Id | undefined, sheet?: Id) => {
    for (const e of list) {
      if (e.kind !== "symbol" || used.has(e.symbolId)) continue;
      used.set(e.symbolId, shown ?? e.id);
      if (sheet) sheetOf.set(e.symbolId, sheet);
      visit(doc.symbols.find((s) => s.id === e.symbolId)?.entities ?? [], shown ?? e.id, sheet);
    }
  };
  visit(doc.entities, undefined);
  for (const l of doc.layouts ?? []) visit(l.entities ?? [], undefined, l.id);
  for (const s of doc.symbols) {
    // While it is open for editing its words are in the drawing itself.
    if (!used.has(s.id) || editingSymbol(doc)?.defId === s.id) continue;
    const sheet = sheetOf.get(s.id);
    for (const e of s.entities) {
      if (e.kind !== "text" || !e.text) continue;
      out.push({
        text: e.text,
        where: `the symbol "${s.name}"`,
        entity: used.get(s.id),
        sheet,
        locked: sheet ? FOREIGN : undefined,
        put: (next, d) => {
          const def = d.symbols.get(s.id) ?? s;
          d.symbols.set(s.id, { ...def, entities: def.entities.flatMap((x) => (x.id === e.id ? (words(x, next) ?? []) : [x])) });
        },
      });
    }
  }

  const tb = doc.titleBlock;
  if (tb) {
    const block = (text: string | undefined, f: (t: TitleBlock, next: string) => TitleBlock) => text && out.push({ text, where: "the title block", put: (next, d) => (d.titleBlock = f(d.titleBlock ?? tb, next)) });
    for (const k of ["title", "drawnBy", "date", "scale", "sheetNo", ...STRIP_TEXTS] as const) block(tb[k], (t, next) => ({ ...t, [k]: next }));
    tb.parties?.forEach((p, i) => (["role", "name"] as const).forEach((k) => block(p[k], (t, next) => ({ ...t, parties: t.parties?.map((x, j) => (j === i ? { ...x, [k]: next } : x)) }))));
    tb.revisions?.forEach((r, i) => (["no", "date", "text"] as const).forEach((k) => block(r[k], (t, next) => ({ ...t, revisions: t.revisions?.map((x, j) => (j === i ? { ...x, [k]: next } : x)) }))));
  }
  return out;
}

export function findText(doc: CadDocument, find: string, o: FindOptions = {}): Hit[] {
  const re = finder(find, o);
  if (!re) return [];
  return placesOf(doc).flatMap((p) => {
    const count = p.text.match(re)?.length ?? 0;
    return count ? [{ ...p, count }] : [];
  });
}

export interface Replaced {
  patch: Patch;
  /** How many were replaced. */
  count: number;
  /** Found, but not to be changed. */
  skipped: Hit[];
}

/** Puts `by` in place of the words, as one step. `only`: just these places, as found in this drawing. */
export function replaceText(doc: CadDocument, find: string, by: string, o: FindOptions, newId: () => Id, only?: Hit[]): Replaced {
  const re = finder(find, o);
  const hits = only ?? findText(doc, find, o);
  const free = hits.filter((h) => !h.locked);
  const layouts = doc.layouts ?? [];
  const d: Draft = { entities: new Map(), symbols: new Map(), tables: new Map(), layouts, titleBlock: doc.titleBlock };
  let count = 0;
  if (re) for (const h of free) if (h.put(replaceWords(h.text, re, by), d) !== false) count += h.count;

  const ops: Op[] = [];
  for (const e of doc.entities) {
    const next = d.entities.get(e.id);
    if (next && JSON.stringify(next) !== JSON.stringify(e)) ops.push({ op: "replace", before: e, after: next });
  }
  let now = doc;
  const step = (more: Op[]) => {
    ops.push(...more);
    now = after(now, { label: "", ops: more });
  };
  doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((x) => d.entities.get(x.entity.id) === null).reverse().forEach((op) => step([op]));
  for (const [id, change] of d.tables) {
    const t = tableOf(now, now.entities.find((e) => e.id === id));
    if (!t || t === "changed") continue;
    const { title: _t, ...rest } = t.spec;
    const spec = { ...rest, rows: change.rows, ...(change.title ? { title: change.title } : {}) };
    // A table has to have some words left, or there is nothing to draw it again from.
    if (JSON.stringify(spec) !== JSON.stringify(t.spec) && layoutTable(spec).texts.length) step(redrawTable(now, t, spec, newId).patch.ops);
  }
  doc.symbols.forEach((s, index) => {
    const next = d.symbols.get(s.id);
    if (next) ops.push({ op: "symbolDef", before: s, after: next, index });
  });
  const props = {
    ...(JSON.stringify(d.layouts) !== JSON.stringify(layouts) ? { layouts: d.layouts } : {}),
    ...(JSON.stringify(d.titleBlock) !== JSON.stringify(doc.titleBlock) ? { titleBlock: d.titleBlock } : {}),
  };
  if (Object.keys(props).length) ops.push({ op: "docProps", before: { ...(props.layouts ? { layouts: doc.layouts } : {}), ...(props.titleBlock ? { titleBlock: doc.titleBlock } : {}) }, after: props });
  return { patch: { label: "Replace Text", ops }, count: ops.length ? count : 0, skipped: hits.filter((h) => h.locked) };
}

const reasons = (hits: Hit[]) => {
  const why = new Map<string, number>();
  for (const h of hits) if (h.locked) why.set(h.locked, (why.get(h.locked) ?? 0) + h.count);
  return [...why].map(([w, n]) => `${n} ${w}`).join("; ") + "." + (why.has(DRAWN) ? " Change those where they were set, such as a wall's name in Panel Layout." : "");
};

/** What was left alone, in a sentence. Empty when nothing was. */
export const skippedWords = (skipped: Hit[]): string => (skipped.length ? `Left alone: ${reasons(skipped)}` : "");

/** How many were found, and before anything is replaced, which of them can't be and why. */
export function foundWords(hits: Hit[]): string {
  const sum = (list: Hit[]) => list.reduce((n, h) => n + h.count, 0);
  const [all, locked] = [sum(hits), sum(hits.filter((h) => h.locked))];
  if (!all) return "Not found.";
  const found = `Found ${all === 1 ? "1 time" : `${all} times`}${hits.length > 1 ? ` in ${hits.length} places` : ""}.`;
  if (!locked) return found;
  return `${found} ${locked < all ? `${locked} of them can't be replaced` : all === 1 ? "It can't be replaced" : "None can be replaced"}: ${reasons(hits)}`;
}
