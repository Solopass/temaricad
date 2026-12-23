// Fonts named by a drawing. TemariCad's own words are in Helvetica or Arial; words from another program keep the name of their
// font, which is used where it is installed, and otherwise the nearest of the fonts every computer and PDF reader has.

/** How letters look. Part of a text's style. */
export interface TextLook {
  bold?: true;
  italic?: true;
  /** Font family. Missing: Helvetica or Arial. */
  font?: string;
}

interface Face {
  kind: "sans" | "serif" | "mono";
  /** For CSS. */
  family: string;
  /** Text heights are for Helvetica, whose capitals are 0.72 of it. This makes this font's capitals as tall. */
  grow: number;
  /** Letters are this much narrower. */
  squeeze: number;
}

export const TEXT_FONT = `"Helvetica Neue", Helvetica, Arial, sans-serif`;
const STACK = {
  sans: TEXT_FONT,
  serif: `"Times New Roman", Times, "Liberation Serif", serif`,
  mono: `"Courier New", Courier, "Liberation Mono", monospace`,
};
/** Height of the capitals, to the size of the font. */
const CAPS: Record<string, number> = {
  "times new roman": 0.662, georgia: 0.692, cambria: 0.667, garamond: 0.656, "book antiqua": 0.684, "palatino linotype": 0.7, "courier new": 0.571, consolas: 0.638, "lucida console": 0.63,
  calibri: 0.644, "segoe ui": 0.7, "arial narrow": 0.72, verdana: 0.727, tahoma: 0.727, "trebuchet ms": 0.715, "century gothic": 0.717, "open sans": 0.714,
};
const SERIF = /times|serif|roman|georgia|cambria|garamond|antiqua|palatino|bookman|century schoolbook|baskerville|bodoni|dutch|romant/i;
const MONO = /courier|mono|consol|typewriter|fixed/i;
const NARROW = /narrow|condensed|\bcn\b/i;

const faces = new Map<string, Face>();
export function faceOf(font = ""): Face {
  let f = faces.get(font);
  if (!f) {
    // A name from a file goes into CSS: only what names are made of.
    const name = font.replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 60);
    const kind = MONO.test(name) ? "mono" : SERIF.test(name) && !/sans/i.test(name) ? "serif" : "sans";
    // Few computers have a narrow font, so all of them draw Arial narrower.
    const narrow = kind === "sans" && NARROW.test(name);
    const cap = CAPS[name.toLowerCase()] ?? { sans: 0.72, serif: 0.662, mono: 0.571 }[kind];
    faces.set(font, (f = { kind, family: name && !narrow && !STACK[kind].startsWith(`"${name}"`) ? `"${name}", ${STACK[kind]}` : STACK[kind], grow: 0.72 / cap, squeeze: narrow ? 0.82 : 1 }));
  }
  return f;
}

/** For a canvas, letters `px` high as TemariCad counts. */
export const cssFont = (look: TextLook | undefined, px: number): string => `${look?.italic ? "italic " : ""}${look?.bold ? "bold " : ""}${px * faceOf(look?.font).grow}px ${faceOf(look?.font).family}`;

/** The font every PDF reader has that is nearest, and its size to Helvetica's. */
export function pdfFace(look: TextLook): { name: string; grow: number; squeeze: number } {
  const { kind, squeeze } = faceOf(look.font);
  const slant = kind === "serif" ? "Italic" : "Oblique";
  const style = `${look.bold ? "Bold" : ""}${look.italic ? slant : ""}`;
  const base = { sans: "Helvetica", serif: "Times", mono: "Courier" }[kind];
  return { name: style ? `${base}-${style}` : kind === "serif" ? "Times-Roman" : base, grow: PDF_GROW[kind], squeeze };
}
export const PDF_GROW = { sans: 1, serif: 0.72 / 0.662, mono: 0.72 / 0.562 };

// ---------------------------------------------------------------- names in a DXF

/** Font files by the start of their name, longest first, with their bold and italic ends. */
const FILES: [file: string, family: string, bold: string, italic: string, both: string][] = [
  ["times", "Times New Roman", "bd", "i", "bi"], ["cour", "Courier New", "bd", "i", "bi"], ["arialn", "Arial Narrow", "b", "i", "bi"], ["arial", "", "bd", "i", "bi"],
  ["calibri", "Calibri", "b", "i", "z"], ["cambria", "Cambria", "b", "i", "z"], ["georgia", "Georgia", "b", "i", "z"], ["verdana", "Verdana", "b", "i", "z"], ["consola", "Consolas", "b", "i", "z"],
  ["comic", "Comic Sans MS", "bd", "i", "z"], ["trebuc", "Trebuchet MS", "bd", "it", "bi"], ["segoeui", "Segoe UI", "b", "i", "z"], ["tahoma", "Tahoma", "bd", "", ""], ["gothic", "Century Gothic", "b", "i", "bi"], ["ariblk", "Arial Black", "", "", ""],
];
/** AutoCAD's own fonts with serifs. The others are plain strokes, nearest to Helvetica. */
const SERIF_SHX = /^(romanc|romant|italicc?|italict|complex|greekc)(\.shx)?$/i;
const OWN = /^(arial|helvetica|helvetica neue|liberation sans|standard|txt|arial unicode ms)$/i;

/** The look for a family name with its bold and italic flags. */
export const familyLook = (family: string, bold: boolean, italic: boolean): TextLook => {
  const name = family.trim().replace(/^@/, "").slice(0, 60);
  return { ...(bold ? { bold: true as const } : {}), ...(italic ? { italic: true as const } : {}), ...(name && !OWN.test(name) ? { font: name } : {}) };
};

/** The look for a font file, by its name. */
export function fileLook(path: string): TextLook {
  const file = (path.split(/[\\/]/).pop() ?? "").trim();
  if (SERIF_SHX.test(file)) return familyLook("Times New Roman", false, /^italic/i.test(file));
  const m = /^(.+)\.(?:tt[fc]|otf)$/i.exec(file);
  if (!m) return {}; // plain strokes
  const stem = m[1].toLowerCase();
  for (const [start, family, b, i, z] of FILES) {
    const end = stem.startsWith(start) ? stem.slice(start.length) : undefined;
    if (end === "" || (end && [b, i, z].includes(end))) return familyLook(family, end !== "" && (end === b || end === z), end !== "" && (end === i || end === z));
  }
  // "OpenSans-BoldItalic"
  const [name, style = ""] = m[1].split(/[-_](?=[^-_]*$)/);
  const plain = /^(regular|medium|light|thin|book|roman|(semi|extra|demi|ultra)?bold|black|heavy)?(italic|oblique|it)?$/i.test(style);
  return familyLook((plain ? name : m[1]).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_+/g, " "), /bold|black|heavy/i.test(style) || /bold/i.test(m[1]), /italic|oblique/i.test(style));
}

/** The font file for a look, for programs that go by files. */
export function fontFile(look: TextLook): string {
  const family = look.font ?? "";
  const known = FILES.find(([, f]) => f.toLowerCase() === family.toLowerCase());
  if (known) return `${known[0]}${look.bold && look.italic ? known[4] : look.bold ? known[2] : look.italic ? known[3] : ""}.ttf`;
  const style = `${look.bold ? "Bold" : ""}${look.italic ? "Italic" : ""}`;
  return `${family.replace(/[^\p{L}\p{N}_-]/gu, "")}${style ? `-${style}` : ""}.ttf`;
}
/** A name for the text style, the same for the same look. */
export const lookName = (look: TextLook): string => `${(look.font ?? "Arial").replace(/[^\p{L}\p{N} _-]/gu, "")}${look.bold ? " Bold" : ""}${look.italic ? " Italic" : ""}`;
/** The look of a text's letters for a mark of a plot; empty when it is the usual one. */
export function lookOf(style: TextLook | undefined): { look?: TextLook } {
  if (!style?.bold && !style?.italic && !style?.font) return {};
  return { look: { ...(style.bold ? { bold: true } : {}), ...(style.italic ? { italic: true } : {}), ...(style.font ? { font: style.font } : {}) } };
}
