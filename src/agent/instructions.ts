import { MATERIAL_IDS } from "../kernel/materials";
import type { CadDocument, Entity } from "../kernel/types";
import { WALL_PRESETS } from "../kernel/wallBuild";
// "Instructions first": the words that ask an AI to write instructions, and the words that hand
// them to the local agent. Pure text with no imports, so the bridge can load it too.

/** For whoever writes the instructions: a web AI, one connected over MCP, or the local model itself. */
export const WRITING_RULES = [
  "The instructions are for a small AI model that draws in TemariCad, a 2D CAD program. It follows clear steps well, but it runs out of room when it has to design or calculate. So make every design decision and do all the arithmetic for it.",
  "- Start with one line saying what the finished drawing is and what you assumed.",
  "- Then numbered steps in drawing order. One step is one tool call, and starts with the tool's name. Put many shapes in one step. Use 15 steps or fewer.",
  "- Give every position and size as a final number in millimetres, x to the right and y up. When the user gives feet or inches, write every size and position as text with the unit instead (a plain number is mm, also in a drawing in inches), such as \"30 ft\", \"6 ft 4 in\" or \"5/8 in\": every tool takes them. A size may be a sum, such as \"(40 ft - 6 ft)/2\". Never write \"centred\" or \"evenly spaced\" instead of the numbers, except for the openings of draw_panels. To centre, space or mirror things, use a step with arrange or copy_entities and say exactly what goes in it.",
  "- Give a name to everything a later step uses, such as name frame, and use that name in the later step. Several shapes may share a name, such as slats: the name then means all of them.",
  "- Prefer simple shapes. Never list points along a curve: use circle, arc, ellipse, or path, where a side is curved by giving one point it passes through. Half a disc is a path (0,0), (100,0), (0,0) via (50,50), closed.",
  "- For anything that should look 3D, use draw_solids with real sizes. Never work out slanted outlines. For a wall made of layers use draw_wall_view.",
  "- Later shapes cover earlier ones, so put filled areas first and lines, text and dimensions last.",
  "The tools and what each needs:",
  "- new_drawing: type part or building, and units (mm, cm, m, inches, feet, architectural, engineering). Leave it out to work in the open drawing.",
  "- set_layer: name. Makes the layer if it is new. Things go on the layer set last. Once per layer is enough: shapes take layer. ids moves shapes onto it. For CNC parts also work (pocket, engrave or drill) and depth.",
  "- add_shapes, up to 100 at once: line a, b; polyline points, closed; path points (each x, y and, for a curved side, via), closed; curve points (a few), closed: a smooth free form; rect from, to (opposite corners) or center, width, height, rotation; both take cornerRadius; slot center, length (over all, with the round ends), width, rotation; circle center, r; arc center, r, startDeg, endDeg (counter-clockwise); ellipse center, rx, ry, rotation; polygon points; text text, position, size (letter height), align (left, center, right), rotation.",
  `- Any shape takes name, layer and color (#rrggbb); all but text take penWeight (0.13 to 2) and dash (solid, dashed, dotted, dashdot, center, hidden). Only rect, circle, ellipse, polygon and closed polyline, path and curve take fill (none, solid, gray25, gray50, ansi31, crosshatch, steel, brick, concrete, insulation, wood, earth, sand, and in real sizes for elevations lap-siding, board-batten, brick-veneer, shingles, standing-seam, tile), drawn in the shape's color, or a material that looks real (${MATERIAL_IDS.join(", ")}), or fade; those take fillColor and fillAngle, the direction of the grain, and fade also takes fillTo. Lines and arcs can't be filled.`,
  "- add_rooms, for rectangular rooms: name, x and y of the inside lower left corner, inside width and height, and the thickness or style (stud, insulated, double-cavity, brick-cavity) of the outside walls. The program places the walls. The space left between two rooms becomes the wall between them, so leave 100 for a 100 mm wall. It writes the names too. Every room needs a door. Rooms on one side of a building share one straight outside wall, so their sizes plus the walls between them have to add up to the same length.",
  "- add_walls, for other walls: a, b along the middle of the wall, name, thickness. insert_symbols: door-single, door-double, window or north, with a position and, for doors and windows, the wall it sits in. Keep doors clear of wall corners and of each other's swing; doors on a hall open into the rooms. Windows only in outside walls, one in every bedroom. Give a plan a front door. Never make a bathroom or a bedroom the only way to another room, and let the bathroom open to the hall or the living room.",
  "- tag_rooms: name and a point inside a space closed by walls or lines, for rooms not made with add_rooms. One name per space. For any other label use text.",
  "- add_dimensions: horizontal, vertical or aligned with p1, p2 and offset; radius or diameter of a circle or arc.",
  "- dimension_plan, for floor plans in place of add_dimensions: one step without any numbers, after all walls, doors and windows. It places every outside dimension itself, and with inside: true those of the rooms, when the task asks for them.",
  "- schedule_openings, when the task asks for door and window numbers or a schedule: one step after all doors and windows, with doorHeight, windowHeight and windowSill, and set for types and remarks. The program numbers them, finds widths and rooms and draws the tables.",
  "- draw_window_types, when the task asks for drawings of the window or door types, or a window legend: one step after schedule_openings, with doors: true when it asks for the doors too. The program draws every kind once with its letter, size and way of opening.",
  "- schedule_rooms, when the task asks for a room schedule or a finish schedule: one step after the rooms have names, with what the task says of floors, walls and ceilings in set, and usual for the rest. The program lists the rooms and draws the table.",
  "- draw_roof, when the task asks for a roof or a roof plan of a building: one step after all walls, with form (gable, hip or flat), rise (in 12) or degrees, eave and rake, and extras for porches (from, to, form). The program works out ridges, hips and valleys and places it beside the floor plan.",
  "- draw_elevations, when the task asks for elevations or outside views of a building: one step after draw_roof, with siding and roofing if the task names them. The program draws all four sides with doors, windows, roof, heights and titles.",
  "- draw_interiors, when the task asks for interior elevations, kitchen or bath elevations, or views of inside walls: one step after the rooms have names and the fixtures and counters stand on the plan. The program draws the walls with cabinets, fixtures, heights, titles and marks.",
  "- draw_section, when the task asks for a section through a house or building: one step after draw_roof. The program cuts it, draws rooms, roof and foundation, and puts the title and the section mark. Not for the wall of a panel layout.",
  "- draw_wall_section, when the task asks for a wall section, a slab edge or footing detail, an eave detail or a window detail of a house: one step after draw_roof. The program draws the wall section and its details.",
  "- draw_foundation, when the task asks for a foundation plan: one step after the walls, and after draw_roof when there is one, since porches come from it. The program draws footings, slab, joints, piers, sizes, notes and the title.",
  "- draw_framing, when the task asks for a roof framing plan, roof trusses or rafters, or headers over doors and windows: one step after draw_roof. The program draws the framing, beams, headers with their table, sizes, notes and the title.",
  "- mark_views, when the task asks for titles under views, section, elevation or detail marks, or gridlines: titles, marks and grid in one step, after the views are drawn. The program draws the symbols and fills in view numbers, sheet numbers and scales.",
  "- boolean: union, subtract or intersect, with the closed shapes in order. It replaces them with one new shape in the color and fill of the first.",
  "- copy_entities: which shapes, dx, dy, angleDeg, about, count, or mirrorX (the x of the mirror line) or mirrorY. move_rotate_scale: which shapes, dx, dy, angleDeg, scale, about, mirrorX, mirrorY.",
  "- arrange: items (names, in order), direction row or column, then gap, or inside (the name of a shape to spread them in evenly) with margin; alignX left, center or right; alignY bottom, middle or top.",
  "- draw_solids: at (lower left corner of the picture), view iso-right, iso-left, front-right, front-left, perspective-right or perspective-left, scale, name, and solids: box x, y, z, w, d, h; cylinder x, y, z, r, length, axis; profile points (x, z), y, d; slab points (x, y), z, h; rail points (y, z), x, w, for things that run left to right. x is right, y is back, z is up. Steps with the same at and view draw one scene in one picture; another picture needs another at. box and profile take board (thickness, makes it hollow and open at the front) and back (colour of a back panel); all take color, material (rockwool, wood-light and so on, as for fill), grain (x, y or z) and repeat (count, dx, dy, dz).",
  `- draw_wall_view, for a building wall in 3D cut away layer by layer: at, name, and either from (${WALL_PRESETS.map((w) => w.id).join(", ")}) or width, height and layers from outside to inside, each with kind (sheet, panels, ribs, bars, clips or gap), name and thickness. bars take shape (c, z, hat, angle, channel, tube, flat), runs (up or across) and spacing; within: true puts them inside the layer before them. notes: true adds a callout with thickness and name for each layer. Leave out cut and scale. Drywall on the inside is the last layer, a sheet.`,
  "- draw_panels, for a wall face seen flat and divided into panels: name, width, height, panelWidth, panelHeight, joint, openings (each x, y from the lower left corner of the wall, or \"middle\", \"middle at 20 ft\" and for x \"evenly\", then width, height, name), title, finish and system (composite, phenolic or plain). The usual ways of shop drawings are the defaults, so give grids and levels when the task names gridlines or floors, and give joint, across, up and around only when the user asks for them, and leave out at: the program then places it on the sheet. For a gable, a sloping or a stepped top give outline instead of width and height, and for the underside of an overhang face soffit. The program places, cuts and numbers the panels and makes the table of sizes, so never work these out yourself. draw_panel_details, with panels (its name), then draws the close-ups of how the panels attach, draw_panel_flats the flat pieces with their fold lines, draw_panel_sections vertical wall sections through openings and a solid bay, and draw_panel_fixings the fastening layout (girts/clips or rails/rivets). Export shop deliverables with export_panel_list (.xlsx) or export_panel_cuts (.zip). Give corners when the task names a corner of the building.",
  "- draw_folded_panel, for the shop drawing, flat piece or cutting drawing of one panel: panel (its number), width and height of the visible face, fold or left, right, top and bottom, second when the task says that the edge folds a second time, quantity, notches, openings and holes, every size with its unit. Without width and height it takes the panel with that number from the drawing or the cut list. clearance \"0 in\" when it asks for square cut-outs in the corners. One step: it draws outline, fold lines, dimensions, number and notes itself, so add nothing. Give a fold or a quantity only when the task names it, and tell the user everything in notGiven.",
  "- run_cut_list_job, whenever the task is about the panels of a material or color of a PDF (a cut list, a drawing of them, cutting files, sheets to buy): one step for the whole job, with path, asked (the user's words, all of them), color, pages if the task names some, and cuts: true when it asks for a drawing or cutting files. Folds, waste, sheet size and gap only as the task gives them. Then save_drawing if the task gives the drawing a name of its own. Tell the user everything in tellUser.",
  "- run_hole_job, whenever numbered panels of a PDF need holes: one step for the whole job, with path, asked, panels (all of them, ranges are fine), the distances that the task gives (sides, top, bottom), and other distances for some panels in except. Then save_drawing if the task gives the drawing a name of its own. Tell the user everything in tellUser.",
  "- run_trim_job, for an estimate of folded trim (cornices, fascias, soffits): read the profiles and the length of every run from the drawings, then one step with path of the PDF, asked, buildings, profiles, runs (each with ref: where you read it) and soffits. Never guess a size: put it in unread and ask. Fold and sheet size only as the user gives them. Tell the user everything in tellUser.",
  "- carry_job, when the job giver sends a newer or changed PDF for a saved job folder: pass folder and the new PDF's path. Keeps numbers, corrections, and holes for unchanged panels and writes What changed.txt and What changed marked.pdf. Tell the user everything in tellUser.",
  "- recut_panels, when panels of a saved job were damaged, lost or cut wrong: folder, asked (the user's words) and panels with how many of each. One step: it makes their cutting files and labels and says which leftover piece they fit on. Don't run the job again for that. Tell the user everything in tellUser.",
  "- read_panels, for numbered panels and holes that a PDF sheet shows (for a material or color run_cut_list_job, for holes run_hole_job): path of the PDF, or nothing for the PDF behind the drawing. One step without sizes. Tell the user what it was not sure of.",
  "- read_cut_list, for a question about how many panels a PDF has, or to correct a list: path, and color as the task names it. Never count or measure panels yourself. correct_cut_list only as the user says, set_cut_extras only when the user gives folded edges, waste or the size of a full sheet (it then says how many sheets to buy), export_cut_list when the task asks for a spreadsheet (.xlsx) or a marked PDF (.pdf). When the counted panels need holes or cutting files (.zip), place_cut_list puts them on the drawing, then copy_holes, then export_panel_cuts without panels. Repeat what is doubtful and what was not given, and never call the list certain.",
  "- check_pdf, before a job on a PDF starts or when the task asks what is wrong or unclear on the sheets: path, and asked with the words of whoever gave the job. Tell every finding and the questions.",
  "- copy_holes, for holes in flat panels that repeat those of another panel: from and to, both panel numbers or names. One step without other numbers: it places all holes itself. Then check_holes. Tell the user what both were not sure of.",
  "- dimension_holes, for sizes from the edges of panels to their holes, in place of add_dimensions: one step without any numbers, after the holes are in. It places all of them itself.",
  "- add_table, for a spec block, numbered notes, a schedule or a sheet index: at (top left corner), rows (each a list of cells), widths of the columns, size (letter height), lines (none, rows or grid), title, header. Long text wraps by itself.",
  "- add_callouts, for texts with an arrow: text, then view and part to point at a part of a 3D view by name, or tip and at (where the text starts). add_view_dimensions, for real sizes on a 3D view: view, and for each measure (thickness, width or height) and part.",
  "- set_sheet and add_layout for a printed sheet, add_sheet_text/edit_sheet_text for notes on a sheet, list_revisions/add_revision/edit_revision/draw_revision for revision rows and clouds (a cloud around a window takes its name: around W1), find_replace_text to search or replace text across the drawing, save_drawing and export for files: only if the task asks for them.",
  "- list_notes, when the task is to do the notes the user put on the drawing: it says what each note asks and what it marks. After the steps for a note comes answer_note with did, or with question when the note isn't clear.",
  "- For parts that a CNC machine cuts: draw every part as one closed outline at full size, holes as circles, slots with round ends as slot, and nothing twice. A notch in a corner takes three points: where it starts, its inner corner and where it ends. What isn't cut through (a groove, a recess, an engraving) goes on a layer of its own, made by set_layer with work pocket or engrave and depth. Then check_cutting, compare its size, area, sizes and notes with the task, and export_cutting (never export) with a path, when the task asks for a file to cut (or export_cut_sheets for a .zip nested onto full sheets).",
  "- Last step: view_drawing, which also gives warnings in words, with a short list of what to check.",
  "- Plain text, no code, under 1500 words.",
].join("\n");

function taskDomains(task: string) {
  const text = task.toLowerCase();
  return {
    wantBuilding: /\b(room|rooms|floor\s*plan|bedroom|bathroom|kitchen|living|hall|door|window|wall\s+style|insulated\s+wall)\b/.test(text),
    wantPanels: /\b(panel|panels|cut\s*lists?|take\s*-?\s*offs?|(first\s+)?check\s+(of\s+)?(the\s+|this\s+)?pdf|cladding|soffit|gable|fascia|joint|flat\s+pattern|composite|phenolic)\b/.test(text),
    wantSolids: /\b(3d|solid|solids|shelf|box|cylinder|iso|isometric|perspective|cutaway|wall\s+view|stud|girt|chair|table|desk|cabinet|furniture|bracket)\b/.test(text),
    wantSheet: /\b(sheet|layout|viewport|pdf|title\s*block|a0|a1|a2|a3|a4|letter|tabloid|arch|ansi|export|print)\b/.test(text),
  };
}

/**
 * Words that are too general to narrow a task to one kind of drawing, but that need its tools once it is narrowed by
 * another word: "a room with chairs", "trim the wall at the door", "a cloud around the window".
 */
function alsoNeeds(task: string) {
  const text = task.toLowerCase();
  return {
    // The wall of a panel task is what the panels go on, drawn by draw_panels itself.
    building: (!taskDomains(task).wantPanels && /\bwalls?\b/.test(text)) || /\b(doors|windows|kitchens|bedrooms|bathrooms|halls|houses?|homes?|apartments?|offices?|garages?|closets?|hallways?|corridors?|toilets?|(roof|floor)\s+plans?|(hip|gable|flat|shed)\s+roofs?|outside\s+views?|(building|house|cross|longitudinal)[\s-]+sections?|(footings?|foundations?|eaves?|slab\s+edges?|roof\s+framing|(room|finish(es)?)\s+schedules?|truss(es)?|rafters?)|(north|south|east|west|front|rear|exterior)\s+elevations?|porch(es)?)\b/.test(text),
    panels: /\b(claddings|soffits|gables|fascias|joints|flat\s+patterns|composites|phenolics|facades?|façades?|rainscreens?|cutting\s+files?|fastening|fasteners|rivets?|wall\s+sections?)\b/.test(text),
    solids: /\b(shelves|bookshel(f|ves)|boxes|cylinders|cutaways|studs|girts|chairs|tables|desks|cabinets|brackets|beds?|sofas?|couch(es)?|benches|bench|stools?|3-d)\b/.test(text),
    part: /\b(offset|fillet\w*|chamfer\w*|bevel\w*|round(ed)?|trim\w*|extend\w*|split\w*|merge\w*|union|subtract\w*|intersect\w*|cut|cuts|cutting|holes?|notch\w*|cnc|router|laser|plasma|water\s*jet|machin\w*|engrav\w*|dxf)\b/.test(text),
    sheet: /\b(sheets|layouts|viewports|title\s*blocks|pdfs|paper|pages?|plot\w*|revis\w+|clouds?|notes?|grid\s*lines?|(section|elevation|detail)\s+(marks?|markers?|bubbles?|symbols?)|view\s+(titles?|numbers?)|titles)\b/.test(text),
    files: /\b(save\w*|files?|dxf|svg|png|excel|find|replace|rename|exports|exported|prints|printed)\b/.test(text),
  };
}

/**
 * Pick only the domain rule lines relevant to `task` so planning prompts stay
 * focused and short. Searches only the task text (never the open drawing description),
 * and falls back to the full WRITING_RULES unless building, panels or 3D is requested.
 */
export function writingRulesFor(task: string, _drawing = ""): string {
  const { wantBuilding, wantPanels, wantSolids, wantSheet } = taskDomains(task);
  if (!wantBuilding && !wantPanels && !wantSolids) return WRITING_RULES;
  const also = alsoNeeds(task);
  return WRITING_RULES.split("\n")
    .filter((line) => {
      if (line.startsWith("- add_rooms") || line.startsWith("- add_walls") || line.startsWith("- tag_rooms") || line.startsWith("- dimension_plan") || line.startsWith("- schedule_openings") || line.startsWith("- draw_window_types") || line.startsWith("- schedule_rooms") || line.startsWith("- draw_roof") || line.startsWith("- draw_elevations") || line.startsWith("- draw_section") || line.startsWith("- draw_interiors") || line.startsWith("- draw_wall_section") || line.startsWith("- draw_foundation") || line.startsWith("- draw_framing")) return wantBuilding || also.building;
      if (line.startsWith("- draw_panels") || line.startsWith("- draw_folded_panel") || line.startsWith("- copy_holes") || line.startsWith("- dimension_holes") || line.startsWith("- run_cut_list_job") || line.startsWith("- run_hole_job") || line.startsWith("- run_trim_job") || line.startsWith("- carry_job") || line.startsWith("- recut_panels") || line.startsWith("- read_panels") || line.startsWith("- read_cut_list") || line.startsWith("- check_pdf")) return wantPanels || also.panels;
      if (line.startsWith("- draw_solids") || line.startsWith("- draw_wall_view")) return wantSolids || also.solids;
      if (line.startsWith("- set_sheet") || line.startsWith("- mark_views")) return wantSheet || also.sheet || also.files;
      return true;
    })
    .join("\n");
}

type OpenDrawing = Pick<CadDocument, "entities" | "layouts" | "titleBlock">;

/** What the drawing already holds. A task that changes it seldom names it: "move the window" may mean one in a panel layout. */
function drawingDomains(doc?: OpenDrawing) {
  const has = (test: (e: Entity) => boolean) => !!doc?.entities.some((e) => !e.bufferOf && test(e));
  return {
    hasBuilding: has((e) => e.kind === "wall" || (e.kind === "text" && !!e.room)),
    hasPanels: has((e) => e.kind === "polyline" && !!(e.panels || e.panelDetails || e.panelFlats)),
    hasSolids: has((e) => e.kind === "polyline" && !!e.view3d),
    hasSheet: !!doc?.layouts?.length || !!doc?.titleBlock?.revisions?.length,
  };
}

/** Work that a panel job's tools can't do: drawing by hand, layouts and paper, buildings and 3D. */
const beyondJob = (task: string) =>
  /\b(rooms?|floor\s*plans?|3-?d|isometric|furniture|shelf|shelves|viewports?|layouts?|lay\s+out|title\s*blocks?|paper|print\w*|revisions?|clouds?|notes?|text|tables?|arrows?|callouts?|draw\s+(a|an|the|one)|add\s+(a\s+|the\s+|some\s+)?dimensions?|move|rotate|delete|remove)\b/i.test(task);

/** A cut list or holes for the panels of a PDF that the user has, or going on with such a job. */
function isPanelJob(task: string) {
  if (beyondJob(task)) return false;
  if (/\bpanels?\b/i.test(task) && /\b(damaged|recut|cut\s+wrong)\b/i.test(task)) return true;
  return /\.pdf\b/i.test(task) && /\b(cut\s*-?\s*lists?|take\s*-?\s*offs?|holes?|panel\s+sizes?|cutting\s+files?|(new|newer|revised|changed)\s+(version|pdf|drawings?))\b/i.test(task);
}

/** The tools for a further message of a chat: a panel job stays one until something else is asked; otherwise all. */
export const followUpGroups = (task: string, before: string | undefined) => (before === "job" && !beyondJob(task) ? "job" : undefined);

/**
 * Comma-separated TEMARICAD_TOOL_GROUPS value for a fresh task, or undefined to
 * keep all tool groups enabled (when no specific domain matches). What is in the open
 * drawing always keeps the tools that change it. A panel job from a PDF is "job": its own short list of tools.
 */
export function toolGroupsFor(task: string, doc?: OpenDrawing): string | undefined {
  const { wantBuilding, wantPanels, wantSolids, wantSheet } = taskDomains(task);
  const { hasBuilding, hasPanels, hasSolids, hasSheet } = drawingDomains(doc);
  if (!hasBuilding && !hasPanels && !hasSolids && !hasSheet && isPanelJob(task)) return "job";
  if (!wantBuilding && !wantPanels && !wantSolids) return undefined;
  const also = alsoNeeds(task);
  const groups: string[] = [];
  if (wantBuilding || also.building || hasBuilding) groups.push("building");
  if (wantPanels || also.panels || hasPanels) groups.push("panels");
  const solids = wantSolids || also.solids || hasSolids;
  if (solids) groups.push("solids");
  if (solids || also.part) groups.push("part");
  if (wantSheet || also.sheet || hasSheet) groups.push("sheet");
  return groups.join(",");
}

/** Asks a web AI for instructions. `drawing` describes the open drawing. */
export const webPrompt = (task: string, drawing: string) =>
  `Write drawing instructions for the task below. ${writingRulesFor(task, drawing)}\n\nThe task:\n${task}\n\nThe drawing that is open now:\n${drawing}\n\nIf something important is unclear, ask me before you write. Otherwise answer with the instructions only.`;

/** Asks the local model for instructions, which it follows in a second run. */
export const localPrompt = (task: string, drawing: string) =>
  `Do not draw or change anything now. Only write drawing instructions for the task below; they are followed later. ${writingRulesFor(task, drawing)}\n\nThe task:\n${task}\n\nThe drawing that is open now:\n${drawing}\n\nDecide quickly, keep the design simple, and don't try out alternatives. Answer with the instructions only.`;

/** What the local agent gets once the user has checked the instructions. */
export const runPrompt = (task: string, instructions: string) =>
  `${task}\n\nFollow these instructions, which the user has checked. The design is finished: don't plan it again and don't recalculate anything. Start with step 1 now, do the steps in order and use their numbers as they are. If a step can't be done as written, do the closest thing and say so at the end.\n\n${instructions}`;

/** Web AIs often wrap the whole answer in a code block. */
export function cleanInstructions(text: string): string {
  const t = text.replace(/\r\n?/g, "\n").trim();
  const m = /^```[^\n`]*\n([\s\S]*?)\n?```$/.exec(t);
  return m && !m[1].includes("```") ? m[1].trim() : t;
}

/** The desktop app refuses a request over 32,000 bytes (MAX_REQUEST in agent.rs); this leaves room for its other fields. */
const MAX_PROMPT_BYTES = 31_500;
export const fitsRequest = (prompt: string) => new TextEncoder().encode(JSON.stringify(prompt)).length <= MAX_PROMPT_BYTES;
