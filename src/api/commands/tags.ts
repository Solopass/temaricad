// Semantic tags, groups and symbol explode: lets an agent label things ("exterior-wall",
// "bedroom") and then address them by label instead of tracking raw entity ids.
import type { Entity, Id } from "../../kernel/types";
import { explodeChild, findSymbol } from "../../state/symbols";
import { symbolTransform } from "../../kernel/prims";
import { removePatch, replacePatch } from "../../state/ops";
import { editingSymbol } from "../../state/symbolEditOps";
import { CommandError, editableEntities, entityById, idsArg, register } from "../registry";
import { newId, type SessionLike } from "../session";

const IDS = { description: "An entity id or a list of ids." };
const TAGS = { type: "array", items: { type: "string" }, description: "Tag names. No commas; surrounding spaces are trimmed." };

/** A clean, de-duplicated tag list from a command argument. */
export function tagsArg(v: unknown, name = "tags"): string[] {
  const list = typeof v === "string" ? [v] : v;
  if (!Array.isArray(list)) throw new CommandError("bad_args", `"${name}" must be a tag name or a list of them.`, { argument: name });
  const out: string[] = [];
  for (const t of list) {
    if (typeof t !== "string" || !t.trim()) throw new CommandError("bad_args", `"${name}" needs non-empty strings.`, { argument: name });
    if (/[\r\n]/.test(t)) throw new CommandError("bad_args", `Tag "${t.replace(/[\r\n]+/g, " ")}" contains a line break.`, { argument: name });
    if (t.includes(",")) throw new CommandError("bad_args", `Tag "${t}" contains a comma.`, { argument: name });
    if (!out.includes(t.trim())) out.push(t.trim());
  }
  return out;
}

const withTags = (e: Entity, tags: string[]): Entity => {
  const after = { ...e, tags } as Entity;
  if (!tags.length) delete after.tags;
  return after;
};

/** Pairs whose tags really differ: the rest would only add an empty undo step. */
const tagsChanged = ([before, after]: [Entity, Entity]) => JSON.stringify(before.tags ?? []) !== JSON.stringify(after.tags ?? []);

register({
  name: "tag.add",
  summary: "Add semantic tags to entities (`list` can filter by tag).",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, tags: TAGS }, required: ["ids", "tags"], additionalProperties: false },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    const add = tagsArg(a.tags);
    const pairs = ents.map((e) => [e, withTags(e, [...new Set([...(e.tags ?? []), ...add])])] as [Entity, Entity]).filter(tagsChanged);
    if (pairs.length) s.commit(replacePatch("Tag", pairs));
    return { changed: pairs.map(([e]) => e.id), tags: add };
  },
});

register({
  name: "tag.remove",
  summary: "Remove tags from entities, or all their tags when `tags` is omitted.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, tags: TAGS }, required: ["ids"], additionalProperties: false },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    const drop = a.tags === undefined ? null : new Set(tagsArg(a.tags));
    const pairs = ents.map((e) => [e, withTags(e, drop ? (e.tags ?? []).filter((t) => !drop.has(t)) : [])] as [Entity, Entity]).filter(tagsChanged);
    if (pairs.length) s.commit(replacePatch("Untag", pairs));
    return { changed: pairs.map(([e]) => e.id) };
  },
});

register({
  name: "tag.list",
  summary: "Every tag in the drawing with how many entities carry it.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const counts = new Map<string, number>();
    for (const e of s.doc.entities) for (const t of e.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    return { tags: [...counts].sort((x, y) => x[0].localeCompare(y[0])).map(([tag, count]) => ({ tag, count })) };
  },
});

register({
  name: "group",
  summary: "Wrap two or more entities in a new outer group (existing groups stay nested inside it).",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, id: { type: "string", description: "Group id (generated when omitted)." } }, required: ["ids"], additionalProperties: false },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    if (ents.length < 2) throw new CommandError("bad_args", "A group needs at least two entities.");
    if (a.id !== undefined && (typeof a.id !== "string" || !a.id)) throw new CommandError("bad_args", '"id" must be a non-empty string.', { argument: "id" });
    const gid = typeof a.id === "string" ? a.id : newId("grp");
    if (typeof a.id === "string" && s.doc.entities.some((e) => e.groups?.includes(gid))) throw new CommandError("bad_args", `A group with id "${gid}" already exists.`, { id: gid });
    const pairs = ents.map((e) => [e, { ...e, groups: [gid, ...(e.groups ?? [])] }] as [Entity, Entity]);
    s.commit(replacePatch("Group", pairs));
    return { group: gid, members: ents.map((e) => e.id) };
  },
});

register({
  name: "ungroup",
  summary: "Peel the outer group off the given entities, and off every other member of that group. Nested groups remain.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS }, required: ["ids"], additionalProperties: false },
  run(s, a) {
    const given = idsArg(a.ids, "ids").map((id) => entityById(s, id));
    const outers = new Set<Id>(given.flatMap((e) => (e.groups?.length ? [e.groups[0]] : [])));
    if (!outers.size) throw new CommandError("no_result", "None of those entities is in a group.");
    const members = s.doc.entities.filter((e) => e.groups?.[0] && outers.has(e.groups[0]));
    const locked = editableEntities(s, members.map((e) => e.id));
    const pairs = locked.map((e) => {
      const after: Entity = { ...e };
      const rest = e.groups!.slice(1);
      if (rest.length) after.groups = rest;
      else delete after.groups;
      return [e, after] as [Entity, Entity];
    });
    s.commit(replacePatch("Ungroup", pairs));
    return { ungrouped: [...outers], changed: members.map((e) => e.id) };
  },
});

register({
  name: "symbol.explode",
  summary: "Replace symbol instances with their contents as ordinary entities.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS }, required: ["ids"], additionalProperties: false },
  run(s: SessionLike, a) {
    if (editingSymbol(s.doc)) throw new CommandError("bad_args", "Finish the in-place symbol edit before exploding symbols.");
    const insts = editableEntities(s, a.ids);
    const bad = insts.filter((e) => e.kind !== "symbol");
    if (bad.length) throw new CommandError("bad_args", `Not symbol instances: ${bad.map((e) => `${e.id} (${e.kind})`).join(", ")}.`, { ids: bad.map((e) => e.id) });
    const added: Entity[] = [];
    for (const inst of insts) {
      if (inst.kind !== "symbol") continue;
      const def = findSymbol(s.doc, inst.symbolId);
      if (!def) throw new CommandError("not_found", `Symbol "${inst.symbolId}" is not defined.`, { symbol: inst.symbolId });
      const T = symbolTransform(def.origin, inst.position, inst.rotation, inst.scaleX, inst.scaleY);
      for (const c of def.entities) {
        for (const e of explodeChild(c, T, inst.scaleX, inst.scaleY, inst.rotation, () => newId(), inst.layerId, 0, { doc: s.doc, ctx: s.index.ctx })) {
          const tags = [...new Set([...(e.tags ?? []), ...(inst.tags ?? [])])];
          const groups = [...(inst.groups ?? []), ...(e.groups ?? [])];
          added.push({ ...e, ...(tags.length ? { tags } : {}), ...(groups.length ? { groups } : {}) } as Entity);
        }
      }
    }
    const rem = removePatch(s.doc, "", insts.map((e) => e.id)).ops;
    const n = s.doc.entities.length - rem.length;
    s.commit({ label: "Explode", ops: [...rem, ...added.map((entity, k) => ({ op: "add" as const, entity, index: n + k }))] });
    return { removed: insts.map((e) => e.id), created: added.map((e) => e.id) };
  },
});
