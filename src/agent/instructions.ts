// "Instructions first": the words that ask an AI to write instructions, and the words that hand
// them to the local agent. Pure text with no imports, so the bridge can load it too.

/** For whoever writes the instructions: a web AI, one connected over MCP, or the local model itself. */
export const WRITING_RULES = [
  "The instructions are for a small AI model that draws in TemariCad, a 2D CAD program. It follows clear steps well but is poor at planning and arithmetic, so do all of that for it.",
  "- Start with one line saying what the finished drawing is and which assumptions you made.",
  "- Then numbered steps in drawing order. Each step is one group of things to draw or change.",
  "- Step 1 says whether to work in the open drawing or start a new one (type part or building, and which units).",
  "- Give every position and size as a worked-out number in millimetres, with x to the right and y up. Never write \"centred\", \"evenly spaced\" or \"as before\" without the numbers.",
  "- Lines need both end points; rectangles a centre, width and height; circles a centre and radius; walls both end points and a thickness; text its position and letter height; dimensions the two points measured and how far away the dimension line sits.",
  "- Name the layer for each group. Give colours as #rrggbb.",
  "- It can draw lines, polylines, rectangles, circles, arcs, ellipses, polygons and text; walls, doors, windows and other symbols; room labels with areas; dimensions. It can copy in rows and circles, move, rotate, scale, offset, round or bevel corners, trim, extend, and join or subtract shapes. It can set up a paper sheet and layouts.",
  "- Say to save or export only if the task asks for it.",
  "- End with a short list of measurements to check.",
  "- Plain text, no code, under 1500 words.",
].join("\n");

/** Asks a web AI for instructions. `drawing` describes the open drawing. */
export const webPrompt = (task: string, drawing: string) =>
  `Write drawing instructions for the task below. ${WRITING_RULES}\n\nThe task:\n${task}\n\nThe drawing that is open now:\n${drawing}\n\nIf something important is unclear, ask me before you write. Otherwise answer with the instructions only.`;

/** Asks the local model for instructions, which it follows in a second run. */
export const localPrompt = (task: string, drawing: string) =>
  `Do not draw or change anything now. Only write drawing instructions for the task below; they are followed later. ${WRITING_RULES}\n\nThe task:\n${task}\n\nThe drawing that is open now:\n${drawing}\n\nAnswer with the instructions only.`;

/** What the local agent gets once the user has checked the instructions. */
export const runPrompt = (task: string, instructions: string) =>
  `${task}\n\nFollow these instructions, which the user has checked. Do the steps in order and use their numbers as they are. If a step can't be done as written, do the closest thing and say so at the end.\n\n${instructions}`;

/** Web AIs often wrap the whole answer in a code block. */
export function cleanInstructions(text: string): string {
  const t = text.replace(/\r\n?/g, "\n").trim();
  const m = /^```[^\n`]*\n([\s\S]*?)\n?```$/.exec(t);
  return m && !m[1].includes("```") ? m[1].trim() : t;
}

/** The desktop app refuses a request over 32,000 bytes (MAX_REQUEST in agent.rs); this leaves room for its other fields. */
const MAX_PROMPT_BYTES = 31_500;
export const fitsRequest = (prompt: string) => new TextEncoder().encode(JSON.stringify(prompt)).length <= MAX_PROMPT_BYTES;
