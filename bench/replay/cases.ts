// The mistakes of the local AI's test nights that `bun run replay` plays again. The calls of each are in cases/<name>.json,
// as they were logged. Here stands what went wrong and what TemariCad does about it now.
import { layerNotes, roomLabels } from "./look";

export interface Case {
  name: string;
  /** The test night, or the rerun by day. */
  from: string;
  /** What the AI got wrong, or for a right drawing what it drew. */
  what: string;
  /** Caught: a call is refused with these words. */
  refused?: RegExp;
  /** Caught: an answer has these words, as a warning or a note. */
  told?: RegExp;
  /** Avoided: the same calls now give a right drawing. */
  now?: () => boolean;
  /** No file for a machine may come out of it. */
  noFile?: true;
  /** Nothing catches it yet. It is listed, but doesn't count as a failure. */
  open?: true;
  /** A right drawing: nothing may be refused or warned about that wasn't in the log. */
  right?: true;
  /** A warning that belongs to this right drawing. */
  mayWarn?: RegExp;
}

const FIRST = "2026-12-24", SECOND = "2026-12-25", RERUN = "2026-12-25, rerun";
const TINY = /A number without a unit is mm, so these are very small/;
const INCHES = /in feet or inches, but a number without a unit is always mm/;

export const CASES: Case[] = [
  // Parts for a machine
  { name: "bracket-in-mm", from: SECOND, what: "a bracket of 8 x 6 inches drawn as 8 x 6 mm", refused: INCHES, noFile: true },
  { name: "bracket-in-mm-check", from: SECOND, what: "the same tiny bracket, already in the drawing when the file is made", refused: /25(\.4)? times too small/, noFile: true },
  { name: "groove-and-holes-in-mm", from: SECOND, what: "a board in inches with its groove and holes in mm", refused: INCHES, noFile: true },
  { name: "groove-on-cut-layer", from: SECOND, what: "a groove on the layer that is cut through", refused: /Layer "GROOVE" is set to pocket, but nothing is on it/, noFile: true },
  { name: "slanted-notch", from: RERUN, what: "a square notch drawn as a slanted corner", refused: /An edge slants.*would make a square step/ },
  { name: "slant-called-meant", from: RERUN, what: "the AI says that the slanted corner is meant, and gets its file", noFile: true, open: true },
  { name: "half-round-slots", from: SECOND, what: "slot ends that are half round and half straight", refused: /round ends are only partly round/, noFile: true },
  { name: "dimensions-in-machine-file", from: SECOND, what: "three dimensions in the file for the machine", refused: /For the machine use export_cutting/, noFile: true },
  { name: "outline-as-pocket", from: RERUN, what: "the outline of a board set to a pocket, so it never comes out of the sheet", refused: /The outline around 3 other shapes.*the part never comes out/ },
  { name: "short-slots", from: RERUN, what: "slots of 50 mm that should have been 60", told: /slot with round ends, 50 mm long over all/ },
  // Panel walls
  { name: "gable-in-mm", from: FIRST, what: "a wall of 30 feet drawn 14 inches wide", refused: TINY },
  { name: "second-save-in-mm", from: FIRST, what: "a wall of 20 feet drawn 9 inches wide", refused: TINY },
  { name: "garage-wall-in-mm", from: FIRST, what: "a garage wall of 32 feet drawn 15 inches wide", refused: TINY },
  { name: "wall-on-wall", from: FIRST, what: "a second wall drawn right on top of the first", refused: /called 'panel_layout' already/ },
  { name: "door-drawn-on-panels", from: FIRST, what: "a door drawn as lines over the panels", told: /its panels and its list don't follow them/ },
  { name: "panel-lines-deleted", from: FIRST, what: "single lines deleted out of a panel layout", refused: /which edit_panels draws as a whole/ },
  { name: "scale-under-layout", from: FIRST, what: "a new drawing scale that piled the words of a layout on each other", refused: /was laid out for the scale 1:100/ },
  { name: "joint-of-zero", from: FIRST, what: "panels without any joint between them", refused: /A joint of 0 can't be built/ },
  { name: "door-beside-middle", from: FIRST, what: "a door in the middle that stands a foot beside it", told: /304\.80 mm beside the middle/ },
  { name: "color-only-in-finish", from: FIRST, what: "wood panels that came out white", told: /"material":"wood-light","note":"taken from the finish"/ },
  { name: "lights-on-joints", from: FIRST, what: "canopy lights on the joints between panels", told: /A joint runs through holes in the underside/ },
  { name: "sheet-cuts-off", from: FIRST, what: "a sheet that cuts off the panel list", told: /cuts off .*the panel list/ },
  { name: "small-on-the-sheet", from: FIRST, what: "a drawing that fills a fifth of its sheet", told: /would be small on this sheet, so the sheet shows it at 1:48/ },
  { name: "sheet-made-twice", from: SECOND, what: "two sheets that show the same", refused: /has a sheet of its own already/ },
  { name: "window-touches-door", from: FIRST, what: "a window right against the door, with no panel between", told: /stand right against each other, with no panel between them/ },
  { name: "panels-six-meters", from: FIRST, what: "panels of up to 6 m asked for, which nobody makes", told: /too large to make from a sheet of/ },
  // Floor plans
  { name: "looks-for-rooms", from: SECOND, what: "seven refused searches for rooms, doors and windows", now: () => true },
  { name: "wall-drawn-twice", from: SECOND, what: "walls drawn on top of the walls that were there", refused: /would lie on wall/ },
  { name: "room-in-room", from: FIRST, what: "a bathroom drawn inside the bedroom", refused: /would take floor of the room "Bedroom"/ },
  { name: "bath-cut-out-of-bedroom", from: FIRST, what: "a bathroom cut out of the bedroom, which had to stay as it was", told: /The room "Bedroom" got smaller/ },
  { name: "bedroom-behind-bath", from: FIRST, what: "a bedroom that is only reached through the bathroom", told: /"Bedroom 2" can only be reached through "Bathroom"/ },
  { name: "bedroom-without-way-in", from: FIRST, what: "a bedroom that no door leads to", told: /can't be reached from the other rooms/ },
  { name: "bath-behind-bedroom", from: SECOND, what: "the only bathroom behind the bedroom", told: /"Bathroom" can only be reached through "Bedroom"/ },
  { name: "no-window-in-bedroom", from: SECOND, what: "a bedroom without a window", told: /"Bedroom 2" has no window to the outside/ },
  { name: "hall-too-short", from: SECOND, what: "a hall 200 mm too short, so the outside wall has a step", told: /are 200 mm out of line/ },
  { name: "inside-size-outside", from: SECOND, what: "an outside dimension that measures the inside", told: /reads 6600 mm; from outside face to outside face it is/ },
  { name: "dimension-through-plan", from: SECOND, what: "a dimension that runs through the rooms", told: /runs through 2 rooms/ },
  { name: "typed-room-names", from: SECOND, what: "room areas typed by hand to silence a warning", told: /plain text inside a room/ },
  { name: "rooms-labelled-twice", from: FIRST, what: "rooms that got a second label over the first", told: /Labelled already, so no second label was made/, now: () => roomLabels() === 5 },
  // 3D
  { name: "studs-without-thickness", from: FIRST, what: "a wall refused three times because the studs' depth stood in the wrong field", now: () => true },
  { name: "wall-without-labels", from: FIRST, what: "a wall in 3D whose layers had no labels", now: () => layerNotes() },
  { name: "drywall-in-the-studs", from: SECOND, what: "drywall put between the studs and the wrong side", now: () => layerNotes("drywall") },
  { name: "callouts-on-a-wall", from: FIRST, what: "help that named commands the AI doesn't have", refused: /edit_wall_view/ },
  { name: "city-piled-up", from: FIRST, what: "the towers of a city in pictures on top of each other", told: /Joined the picture "City base"/ },
  { name: "cabin-two-views", from: FIRST, what: "a cabin and its trees seen from different sides in one place", refused: /already stands at this "at", with another view/ },
  { name: "floating-shelves", from: FIRST, what: "shelves that hang in the air", told: /Hanging in the air/ },
  // Right drawings of those nights: a new warning must not get in their way
  { name: "right-bracket", from: SECOND, what: "a bracket in inches with a square notch", right: true },
  { name: "right-slots", from: SECOND, what: "a plate with a hole and two slots", right: true },
  { name: "right-drawer-side", from: SECOND, what: "a board with a groove and two holes", right: true },
  { name: "right-shop-front", from: FIRST, what: "a shop front with a door and two windows", right: true },
  { name: "right-window-to-one-side", from: FIRST, what: "a wall in mm with a door at the left and a window placed by its size", right: true, mayWarn: /^(The joints across are|One row or column is only)/ },
  { name: "right-gable", from: FIRST, what: "a gable wall of 30 feet", right: true, mayWarn: /lies off the sheet/ },
  { name: "right-canopy", from: FIRST, what: "a canopy with two lights", right: true, mayWarn: /^The joints across are/ },
  { name: "right-house", from: SECOND, what: "a house with five rooms", right: true },
  { name: "right-office", from: SECOND, what: "an office with a hall", right: true },
  { name: "right-wall", from: FIRST, what: "a metal wall in 3D with its layers", right: true },
  { name: "right-robot", from: FIRST, what: "a robot in 3D", right: true },
];
