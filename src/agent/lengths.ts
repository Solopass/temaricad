// Sizes the way a model gets them from the user. A number is mm; text brings its unit ("30 ft", "5/8 in").
// Small models can't convert reliably: they send 360 for 30 feet. So text is turned into mm here, and a wall
// that would come out tiny because of a bare number is refused before anything is drawn.
import { parseLength } from "../kernel/units";
import { type Args, fail } from "./common";
import { readPlace } from "./openingPlaces";
import { AGENT_TOOLS } from "./toolDefs";

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  exclusiveMinimum?: number;
}
const isObj = (v: unknown): v is Args => !!v && typeof v === "object" && !Array.isArray(v);
/** Fields made with `len` in ./toolDefs.ts are the only ones that take a number or text. */
const isLength = (s: Schema) => Array.isArray(s.type) && s.type.includes("number") && s.type.includes("string");

const UNIT = /[a-z'"]/i;
const FEET_INCHES = /['"]|\b(ft|foot|feet|in|inch|inches)\b|\d(ft|in)/i;
const EXAMPLES = '"30 ft", "6 ft 4 in", "5/8 in" or "900 mm"';

/** Where an opening may also be placed by words. */
const PLACED = /^openings\[\d+\]\.[xy]$/;

function toMm(text: string, at: string): number {
  const tidy = text
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/\b(ft|in|mm|cm)\./gi, "$1");
  try {
    // Without the last digits that adding feet and inches leaves behind.
    return Math.round(parseLength(tidy, "mm") * 1e6) / 1e6;
  } catch {
    return fail(`${at}: ${JSON.stringify(text)} is not a size. Write a number in mm, or text such as ${EXAMPLES}${PLACED.test(at) ? ', or "middle", "middle at 20 ft" or (x only) "evenly"' : ""}.`);
  }
}

function convert(value: unknown, schemas: Schema[], at: string): unknown {
  const open = schemas.flatMap((s) => s.anyOf ?? [s]);
  if (typeof value === "string") {
    if (!open.some(isLength)) return value;
    const place = PLACED.test(at) ? readPlace(value, (size) => toMm(size, at)) : null;
    if (place) return place;
    const mm = toMm(value, at);
    if (mm <= 0 && open.some((s) => isLength(s) && s.exclusiveMinimum === 0)) fail(`${at} must be greater than 0`);
    return mm;
  }
  if (Array.isArray(value)) {
    const items = open.flatMap((s) => (s.items ? [s.items] : []));
    return items.length ? value.map((v, i) => convert(v, items, `${at}[${i}]`)) : value;
  }
  if (!isObj(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      const fields = open.flatMap((s) => (s.properties && Object.hasOwn(s.properties, k) ? [s.properties[k]] : []));
      return [k, fields.length ? convert(v, fields, at ? `${at}.${k}` : k) : v];
    }),
  );
}

const SCHEMAS = new Map(AGENT_TOOLS.map((t) => [t.name, t.inputSchema as Schema]));

/** The arguments of a tool with every size in mm. Refuses sizes that must be inches or feet sent as bare numbers. */
export function lengthsInMm(tool: string, args: Args): Args {
  const schema = SCHEMAS.get(tool);
  if (!schema) return args;
  refuseTiny(tool, args, schema);
  return convert(args, [schema], "") as Args;
}

/** A number without a unit: those are the ones a model forgets to convert. */
const bare = (v: unknown): number | null => (typeof v === "number" ? v : typeof v === "string" && !UNIT.test(v) && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

type Found = { at: string; value: number };
const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : []);

function refuseTiny(tool: string, a: Args, schema: Schema) {
  const found: Found[] = [];
  const under = (o: Args, key: string, limit: number, at = "") => {
    const v = bare(o[key]);
    if (v !== null && v > 0 && v < limit) found.push({ at: at + key, value: v });
  };
  if (tool === "draw_panels" || tool === "edit_panels") {
    for (const k of ["width", "height"]) under(a, k, 600);
    for (const k of ["panelWidth", "panelHeight"]) under(a, k, 150);
    for (const k of ["joint", "gap"]) under(a, k, 2);
    const outline = list(a.outline);
    for (const k of ["x", "y"]) {
      const all = outline.map((p) => bare(p[k]));
      if (all.length && all.every((v) => v !== null)) {
        const nums = all as number[];
        const span = Math.max(...nums) - Math.min(...nums);
        if (span > 0 && span < 600) found.push({ at: `outline ${k}`, value: span });
      }
    }
    list(a.openings).forEach((o, i) => ["width", "height"].forEach((k) => under(o, k, 100, `openings[${i}].`)));
  } else if (tool === "draw_wall_view" || tool === "edit_wall_view") {
    for (const k of ["width", "height"]) under(a, k, 300);
    for (const key of ["layers", "change", "add"])
      list(a[key]).forEach((l, i) => {
        const at = `${key}[${i}].`;
        under(l, "spacing", 100, at);
        under(l, "screws", 100, at);
        if (l.kind === "bars") under(l, "thickness", 10, at);
        if (l.kind === "gap") under(l, "thickness", 5, at);
        if (l.material === "rockwool") under(l, "thickness", 15, at);
      });
  } else if (tool === "add_rooms") {
    under(a, "thickness", 25);
    list(a.rooms).forEach((r, i) => ["width", "height"].forEach((k) => under(r, k, 500, `rooms[${i}].`)));
  } else if (tool === "add_walls") {
    list(a.walls).forEach((w, i) => under(w, "thickness", 25, `walls[${i}].`));
  } else return;
  if (usesFeetInches(a, schema)) mixed(a, [schema], "", found);
  if (!found.length) return;
  const seen = [...new Map(found.map((f) => [f.at, f])).values()];
  const { value } = seen[0];
  fail(
    `Nothing was drawn. A number without a unit is mm, so these are very small: ${seen.slice(0, 8).map((f) => `${f.at} ${f.value}`).join(", ")}${seen.length > 8 ? " and more" : ""}. ` +
      `If the user gave feet or inches, write every size as text with its unit, such as ${EXAMPLES}. If ${value} mm is really meant, write "${value} mm".`,
  );
}

/** Every size in the arguments. */
function eachLength(value: unknown, schemas: Schema[], at: string, fn: (v: unknown, at: string) => void) {
  const open = schemas.flatMap((s) => s.anyOf ?? [s]);
  if (Array.isArray(value)) {
    const items = open.flatMap((s) => (s.items ? [s.items] : []));
    if (items.length) value.forEach((v, i) => eachLength(v, items, `${at}[${i}]`, fn));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      const fields = open.flatMap((s) => (s.properties && Object.hasOwn(s.properties, k) ? [s.properties[k]] : []));
      // Where a drawing goes is read off the drawing, in mm.
      if (fields.length && !(at === "" && k === "at")) eachLength(v, fields, at ? `${at}.${k}` : k, fn);
    }
  } else if (open.some(isLength)) fn(value, at);
}

function usesFeetInches(a: Args, schema: Schema): boolean {
  let yes = false;
  eachLength(a, [schema], "", (v) => (yes ||= typeof v === "string" && FEET_INCHES.test(v)));
  return yes;
}

/** Some sizes came as feet or inches: a small round number beside them was most likely meant that way too. */
function mixed(a: Args, schemas: Schema[], at: string, found: Found[]) {
  eachLength(a, schemas, at, (v, where) => {
    const n = bare(v);
    if (n !== null && n !== 0 && Math.abs(n) < 200 && Number.isInteger(n * 16)) found.push({ at: where, value: n });
  });
}
