// A colour or wood that the user asked for often ends up in the words of the finish, where only the notes show it.
const COLORS: [RegExp, string][] = [
  [/traffic orange/, "#e15501"],
  [/burnt orange|rust|corten/, "#a4532b"],
  [/orange/, "#e8731e"],
  [/navy|midnight/, "#1f2f4f"],
  [/klein blue|ultramarine|cobalt/, "#1f3aa6"],
  [/teal|turquoise|petrol/, "#1f8a8a"],
  [/(light|sky|pale) blue/, "#9cc3dd"],
  [/blue/, "#2f66a8"],
  [/dark green|forest/, "#2f5a41"],
  [/green|jade/, "#5f9275"],
  [/yellow|mustard/, "#e8bd2f"],
  [/burgundy|maroon|wine/, "#6d2233"],
  [/red|crimson|scarlet/, "#b52f2a"],
  [/pink|magenta/, "#d2588f"],
  [/purple|violet/, "#6f4a94"],
  [/bronze/, "#6b4f3a"],
  [/copper/, "#b36a42"],
  [/gold|brass|champagne/, "#c0a15c"],
  [/brown/, "#6e4f3a"],
  [/beige|sand|cream|ivory/, "#ddd0b3"],
  [/anthracite|charcoal|graphite/, "#3c4146"],
  [/black/, "#2a2c2e"],
  [/dark gr[ae]y/, "#5a5f63"],
  [/gr[ae]y|silver|zinc|aluminum|aluminium|steel/, "#b3b8bb"],
];
const whole = (re: RegExp) => new RegExp(`\\b(${re.source})\\b`);
const KNOWN = COLORS.map(([re, color]) => [whole(re), color] as const);
// Only when it is the look of the panel: "wood" alone also stands in for "wood screws".
const DARK_WOOD = /\b(walnut|dark (wood|oak)|mahogany|wenge)\b/;
const WOOD = /\b(oak|cedar|larch|pine|teak|birch|maple|timber|wood[- ]?(look|grain|grained|tone|effect|finish)?)\b(?! screws?)/;

/** What the panels should look like, going by the words of the finish. */
export function lookOfFinish(finish: string): { material: string } | { color: string } | null {
  const s = finish.toLowerCase().replace(/off[- ]white|\bwhite aluminiu?m\b/g, "white");
  if (DARK_WOOD.test(s)) return { material: "wood-dark" };
  if (WOOD.test(s)) return { material: "wood-light" };
  // The first one named is the panel; "white with red trim" is white.
  const hits = KNOWN.flatMap(([re, color]) => { const at = s.search(re); return at < 0 ? [] : [{ at, color }]; }).sort((a, b) => a.at - b.at);
  const white = s.search(/\bwhite\b/);
  return hits.length && (white < 0 || hits[0].at < white) ? { color: hits[0].color } : null;
}
