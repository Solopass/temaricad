// arrange: line things up and space them evenly, so nobody has to work out the positions.
import { arrangeBoxes, type ArrangeOptions } from "../../kernel/arrangeBoxes";
import { translateEntity } from "../../kernel/edit";
import { entityBBox, unionBox } from "../../kernel/prims";
import { translation } from "../../kernel/transform";
import type { BBox, Entity } from "../../kernel/types";
import type { Op } from "../../state/ops";
import { CommandError, editableEntities, entityById, idsArg, lengthArg, register } from "../registry";
import type { SessionLike } from "../session";

const bad = (message: string, argument: string): never => {
  throw new CommandError("bad_args", message, { argument });
};

function boxOf(s: SessionLike, ents: Entity[], what: string): BBox {
  const boxes = ents.map((e) => entityBBox(e, s.index.ctx)).filter((b): b is BBox => !!b && Number.isFinite(b.minX));
  return boxes.length ? boxes.reduce(unionBox) : bad(`${what} has no size.`, "items");
}

register({
  name: "arrange",
  summary:
    "Move things so they line up and are evenly spaced; the positions are worked out for you. items: ids, or lists of ids that move as one piece, in order. " +
    "direction row (left to right) or column (top to bottom) with gap puts them that far apart; without gap the space is shared out evenly: within `inside`, or between the outer two. " +
    "inside is a shape they must stay in, margin the distance from its edges. alignX and alignY line them up in `inside`, or with the first item. Without direction each item is only aligned, for example alignX center and alignY middle to put a label in the middle of a box.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      items: { type: "array", minItems: 1, maxItems: 500, items: { description: "An id, or a list of ids that move together." } },
      direction: { enum: ["row", "column"] },
      gap: { description: "mm number or unit text. Negative overlaps them." },
      inside: { type: "string", description: "Id of the shape to stay in." },
      margin: { description: "mm number or unit text." },
      alignX: { enum: ["left", "center", "right"] },
      alignY: { enum: ["bottom", "middle", "top"] },
    },
    required: ["items"],
    additionalProperties: false,
  },
  run(s, a) {
    if (!Array.isArray(a.items) || !a.items.length) return bad('"items" must be a list of ids.', "items");
    const seen = new Set<string>();
    const items = a.items.map((it, i) => {
      const ids = idsArg(it, `items[${i}]`);
      if (!ids.length) bad(`items[${i}] is empty.`, "items");
      for (const id of ids) {
        if (seen.has(id)) bad(`"${id}" is in the list twice.`, "items");
        seen.add(id);
      }
      return editableEntities(s, ids, `items[${i}]`);
    });
    if (!a.direction && !a.alignX && !a.alignY) bad("Give direction, alignX or alignY.", "direction");
    if (a.margin !== undefined && a.inside === undefined) bad('"margin" needs "inside".', "margin");
    if (a.gap !== undefined && !a.direction) bad('"gap" needs a direction: row or column.', "gap");
    if (a.inside === undefined && items.length < 2) bad('One item needs "inside" to line up with.', "items");
    if (a.inside !== undefined && seen.has(a.inside as string)) bad('"inside" is also one of the items.', "inside");
    const u = s.doc.units;
    const boxes = items.map((ents, i) => boxOf(s, ents, `items[${i}]`));
    const o: ArrangeOptions = {
      direction: a.direction as ArrangeOptions["direction"],
      alignX: a.alignX as ArrangeOptions["alignX"],
      alignY: a.alignY as ArrangeOptions["alignY"],
      ...(a.gap === undefined ? {} : { gap: lengthArg(a.gap, u, "gap") }),
      ...(a.margin === undefined ? {} : { margin: lengthArg(a.margin, u, "margin") }),
      ...(a.inside === undefined ? {} : { inside: boxOf(s, [entityById(s, a.inside as string)], '"inside"') }),
    };
    let r: ReturnType<typeof arrangeBoxes>;
    try {
      r = arrangeBoxes(boxes, o);
    } catch (e) {
      throw new CommandError("no_result", `${(e as Error).message}. Nothing was moved.`);
    }
    const ops: Op[] = items.flatMap((ents, i) => {
      const { x, y } = r.moves[i];
      if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) return [];
      return ents.map((e): Op => ({ op: "replace", before: e, after: translateEntity(e, r.moves[i]), transform: translation(x, y) }));
    });
    if (ops.length) s.commit({ label: "Arrange", ops });
    return {
      changed: ops.length,
      ...(r.gap === undefined ? {} : { gap: r.gap }),
      items: boxes.map((b, i) => [b.minX + r.moves[i].x, b.minY + r.moves[i].y, b.maxX + r.moves[i].x, b.maxY + r.moves[i].y]),
    };
  },
});
