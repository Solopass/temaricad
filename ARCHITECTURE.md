# TemariCad: Architecture

A modern, local-first 2D precision drafting program for Windows and macOS,
modelled on the classic early-1990s Mac 2D CAD programs. This file says how it is
built: the stack, the layout of the code, the data model and the decisions. `PLAN.md` tracks what is done
and what is not. Section 4 is the owner's original blueprint of 2026-11-13; where the program differs from it, the
"Decisions" section explains why.

> The feature list below is the blueprint's. It has not been checked against
> a real copy of the original program, and some items (Smart Walls, the five
> drafting-standard presets) are probably additions, not original features.
> Treat it as our spec, not as a description of the 1990s product.

## 1. Tech stack

- **Desktop runtime:** Tauri v2 (Rust): file access, saving without the file window, starting the local agent, the live bridge, notifications. `src-tauri/`. The menu bar and PDF writer are in the frontend.
- **Frontend:** React 19 + TypeScript + Tailwind CSS v4, built with Vite (dev port 5183, loopback only).
- **State:** Zustand, with a command-pattern undo/redo stack.
- **Rendering:** three stacked HTML5 Canvas 2D layers: grid, static geometry, live overlay (rubber band, snap badges).
- **Spatial index:** R-tree (`rbush`) for hit-testing and snap queries.
- **Geometry:** pure TypeScript float64 kernel in `src/kernel/`, with no React, DOM or canvas imports.
- **PDF pages to trace:** pdf.js, without WebAssembly so that the desktop app's content security policy stays strict.
- **Drawing on a PDF:** own code, no library. `io/pdfRead.ts` reads the file's structure, `io/pdfStamp.ts` adds the drawing after the end of the file (an incremental update), so the original's bytes stay as they are. The `.tcad` keeps the PDF's name, place, length and fingerprint (`underlay.pdf`), not the PDF; `state/ontoPdf.ts` checks that the file given is the right one. Panel numbers under new holes move: `state/coveredWords.ts` finds them and a free spot, `io/pdfMoveText.ts` gives the operators that draw the word another place in a new version of the page's contents. It paints nothing over, and refuses a word when it isn't certain which operators are its own.
- **Zip files:** `fflate` (Excel lists, cutting files, the kept DXF).
- **Tooling:** Bun (package manager, test runner, command line). Node is not needed: use `bun x` instead of `npx`.

## 2. Layout

```text
temaricad/
├── src-tauri/src/      desktop shell (Tauri v2)
│   ├── agent.rs        starts the program in ~/.temaricad/agent.json
│   ├── bridge.rs       live bridge for `tcad --live` in installed builds (opt-in)
│   ├── opened.rs       .tcad files opened by double-click
│   ├── pictures.rs     picture files that a DXF names
│   └── saving.rs       new files without the file window
├── src/
│   ├── kernel/         pure geometry and arithmetic, no UI or store
│   ├── state/          document and tool stores, and everything that changes a drawing
│   ├── api/            command registry, session, `commands/` (one file per subject)
│   ├── cli/            `tcad`: file mode, live mode, MCP server, undo journal
│   ├── bridge/         window side and dev-server side of live mode
│   ├── agent/          Agent Bridge tools, Agent panel state
│   ├── io/             .tcad, DXF, SVG, PDF, Excel, cutting files, recovery, file access
│   ├── canvas/         camera, drawing, pointer and keyboard input
│   ├── tools/          the tools of the palette, as plain objects
│   ├── input/          shortcuts and the in-app command line
│   ├── components/     menus, palettes, dialogs, Agent panel
│   └── guide/GUIDE.md  the guide shown in the program
├── bridge/             Agent Bridge: MCP server and the agent folder
├── bench/              test drawings for the local agent
├── tools/              DXF comparison (Python), PDF files for the build
└── test/               Bun tests; dom-*.test.ts run in happy-dom
```

Every file starts with a comment that says what it is for. The main parts of the kernel:

| Subject | Files in `src/kernel/` |
| --- | --- |
| Data model | `types.ts` |
| Geometry | `vec`, `transform`, `prims`, `intersections`, `path`, `booleanOps`, `regionOps`, `construct`, `lengthen`, `simplify`, `roundBack`, `cutPaths`, `spatialIndex` |
| Pointing | `snapEngine`, `handles` |
| Look | `hatch`, `materials`, `linetype`, `endings`, `fonts`, `textMetrics` |
| Dimensions, text | `units`, `dimensions`, `dimNumber`, `callout`, `table` |
| Walls and symbols | `wallSolver`, `wallStyles`, `builtinSymbols` |
| 3D views | `solids`, `solidItems`, `solidViews`, `camera3d`, `solidDims`, `wallBuild`, `matchView` |
| Wall panels | `panels`, `panelShape`, `panelOrder`, `panelList`, `panelDetails`, `flatPattern`, `wallSection`, `fixings`, `panelView` |
| Sheets | `titleBlock`, `revisionCloud`, `aiNotes`, `viewportLayers`, `underlay`, `underlayLines`, `picture`, `cover` |

## 3. Kernel design

- **Units:** model space is millimetres, float64. Angles are radians, measured CCW. Arcs run CCW from `start` to `end`.
- **Entities are plain data** (`types.ts`): serializable, no methods, safe for the store, undo stack and file format.
- **Primitives:** every entity is decomposed by `toPrims()` into `seg`, `arc` (circles are 2π arcs), `xline` (guides),
  `ell` (elliptical arcs) and `curve` (splines with an evaluator plus flattened polyline). Intersections, snapping,
  bounding boxes and hit-testing operate on primitives only, so a new entity kind needs only a `toPrims` case.
- **Intersections:** line/line, line/circle, circle/circle and line/ellipse are solved analytically.
  Ellipse/arc, ellipse/ellipse and anything involving splines seed from flattened polylines and are polished with
  Newton's method; tests check results to 1e-9.
- **Apparent intersections:** the `extend` option treats segments as infinite lines and arcs as full circles.
- **Snapping** (`snap()`): gathers candidates from entities within the pick radius, ranks by priority
  (END = INT, then CEN = MID = INS, QUAD, PERP = TAN, APP, ALIGN, ON) then distance. With no point snap in range,
  constraints apply in order: parallel direction lock, angle lock, grid. Results carry a label for the cursor badge
  and guide segments for dotted alignment lines.
- **Spatial index:** unbounded entities (guides) are kept outside the R-tree and returned by every query.
- **Walls** are solved over the whole drawing (`wallSolver.ts`): L corners, T joins, X crossings, mitres of three or more
  walls, openings, and the layers of a wall style. The result is recomputed whenever a wall changes.
- **Trim, split, extend and offset** work on a path (`path.ts`): one parameter along a chain of primitives.
- **Dimensions** have no snap geometry; they are drawn by the dimension renderer from their definition points and
  associative `refs`.

### State and commands

- **Every edit is a patch** (`state/ops.ts`): a label and a list of operations that can be inverted. Undo and redo apply
  patches; there are no snapshots.
- **What follows a change is part of it.** `state/dependents.ts` adds the dimensions, room tags and callouts that depend
  on the changed objects to the same patch.
- **One command registry** (`src/api/`) serves the in-app command line, `tcad`, live mode and `tcad mcp`. The Agent Bridge
  has its own, smaller set of tools for local models; many of them run registry commands through `src/agent/commands.ts`.
  A local model can write only fields that the tool's schema names, so every object there lists all of them (a test checks it).
  Sizes may be text with a unit; `src/agent/lengths.ts` turns them into mm and refuses walls that must be inches sent as mm.
  `src/agent/guards.ts` refuses or points out what a model that can't see the drawing would miss: layouts on top of each other,
  rooms inside rooms, sheets that cut something off. `src/agent/openingNames.ts` finds doors and windows of panel layouts by name.
  `src/agent/sheetFill.ts` picks a usual scale when a guessed one leaves the drawing small on its sheet or cuts it off, and how a PDF is plotted
  when the call leaves that open.
- **Drawn from a recipe.** 3D views, 3D walls, tables, panel layouts, their details, flat patterns, sections and fastening
  layouts are plain shapes in one group. One shape carries the settings (`view3d`, `table`, `panels`, ...), so the group can be
  opened and drawn again in place. The views of a panel layout name its group and follow it. A group that was changed
  by hand is left alone.

## 4. Feature contract (from the blueprint)

This is the blueprint, kept as the spec of the drafting tools. The program has more by now, and names some Methods
differently: see the guide for what each tool does today.

### Tools, Methods, Modifiers

Tools are *what* is drawn, Methods are *how* the clicks build it, Modifiers are *where* points lock.

| Tool | Methods |
| --- | --- |
| Select / Reshape | Marquee (inside vs crossing), lasso, polygon select, vertex reshape handles |
| Single Line | Two-point, continuous polyline, polar (length + angle), orthogonal |
| Double Line | Center/left/right justified, custom width, open/capped ends |
| Smart Wall | Auto-healing L/T/X junctions, cavity/fill pattern, door/window insertion auto-break |
| Rectangle | Corner-corner, center-corner, 3-point rotated, rounded corners |
| Circle | Center-radius, 2-point diameter, 3-point, tangent-tangent-radius |
| Arc | Center-start-end, 3-point, start-end-radius, tangent to entity |
| Ellipse | Bounding box, center + axes, rotated |
| Regular Polygon | Center-vertex (inscribed), center-side (circumscribed), edge length; 3–64 sides |
| Spline / Freehand | Control-point B-spline, interpolated, freehand with decimation |
| Graphic Guides | Infinite horizontal, vertical, angled, parallel-offset, perpendicular |
| Fillet / Chamfer | Trim both / first / none; radius, or distance × distance / distance + angle |
| Trim / Extend / Split | Click-trim between intersections, extend to boundary, split at point/entity |
| Duplicate / Array | Linear step-and-repeat (N at ΔX, ΔY), polar array (N over θ) |
| Dimensioning | Linear H/V/aligned, chain, datum/baseline, angular, radius, diameter, center marks |

### Modifiers

- Point snaps: endpoint, midpoint, center, quadrant, intersection (real and apparent), nearest on entity, symbol insertion point.
- Constraints: perpendicular, tangent, parallel, angle lock (custom increment), grid.
- Smart cursor: floating badge (`END`, `MID`, `CEN`, `INT`, `PERP`, `TAN`, ...) and dotted alignment guides from hovered vertices.
- Modifiers toggle globally. One-shot by hotkey mid-command was in the blueprint and is not built; holding `Shift` locks to 45°.

### Layers, standards, units

- Per-layer drawing scale (e.g. 1/4" = 1'-0" plan and 1" = 1'-0" detail on one sheet).
- Units: architectural (`12'-4 3/8"`), engineering (`12.365'`), decimal inches/feet, mm, cm, m; HUD fields accept
  expressions (`24 + 3/16`).
- Drafting standard presets: ANSI Y14.5, ISO, DIN, JIS, BS 308 (arrowheads, extension-line gaps, text placement, tolerances).
- Hatches clipped to closed boundaries, materials at real size and colour fades; pen weights 0.13–2.00 mm; dash patterns.

### Files

- `.tcad` native JSON (layers with scales, associative dimension links, symbols, sheets, pictures), Save / Save As / Open, crash-recovery backup.
- DXF import (ASCII, R12 and later) and export (AutoCAD 2004): layers, linetypes, curves, hatches, blocks, dimensions, text, and a sheet for every layout. `tools/dxf-compare` compares two files.
- A drawing opened from another program's DXF (AutoCAD 2000 or later) keeps that file (`dxfSource`). Exporting puts only the changes into it (io/dxfKeep.ts), so what TemariCad can't show still comes out unchanged.
- SVG at true scale; vector PDF with pen-color-to-weight mapping, multi-page tiling and whole drawing sets.
- Panel lists as Excel workbooks, and cutting files: one DXF for each panel, in a zip.
- Floor plan dimensions: `kernel/planDims.ts` finds what to measure on each side of a building, `state/planDims.ts` places it; the menu, `draw.planDims` and the agent's `dimension_plan` all use these.
- Door and window schedules: `state/openingSchedule.ts` reads the openings, gives the numbers, places them and fills the tables. Number, height, sill, type and remarks are kept in the wall (`WallOpening`); a schedule is an ordinary table with `openings` in its recipe. The numbers are shapes named "door numbers" and "window numbers" (`kernel/openingTags.ts`), which rooms and plan dimensions leave out of account.
- Panel holes: `kernel/holePattern.ts` reads a pattern and fits it to a panel of another size, `state/panelHoles.ts` finds panels, numbers and holes in a drawing, copies and checks; the window, `holes.copy`, `holes.check` and the agent's tools all use these. Fastening layouts (`kernel/fixings.ts`) are something else: they propose holes for a layout the program made, and have none to follow.
- Notes for the AI: `kernel/aiNotes.ts` says what a note is (plain data on the document, no entity, so no export can contain one by accident), `state/aiNotes.ts` finds what a note marks and changes its state; the window, `note.*` and the agent's `list_notes` and `answer_note` all use these. The agent doesn't say itself what it changed: the program compares, and marks a note as to be checked when nothing did.
- Hole dimensions: `kernel/holeDims.ts` says what to measure on a panel, `state/holeDims.ts` finds the place for each string by trying many and counting what it would lie over, also the lines and words of the page behind the drawing (`underlay.lines`, `underlay.words`).
- Panels from a PDF: `io/pdfSheet.ts` turns a page into shapes, dots and texts (`kernel/sheetPage.ts`), `kernel/sheetDims.ts` finds the scale and the dimensions, `kernel/readPanels.ts` the panels, holes and doubts, all without the drawing. `state/panelsFromPdf.ts` makes objects of them, tagged "read from PDF" so that saving onto the PDF leaves them out. The window, `panels.read` and the agent's `read_panels` all use these. Tests draw their own sheets (`test/sheets.ts`).
- First check of a PDF: `state/firstCheck.ts`, one function for each check, over the same `CutPage`s as cut lists and with the same scale (`pageScale`). A check says nothing when it is not sure: a few findings that are right are worth more than many false alarms. A finding has an `ask` only when whoever gave the job has to answer it. `state/firstCheckFiles.ts` marks the places on a copy of the PDF; the window (`components/FirstCheckDialog.tsx`) and `tcad firstcheck` (`cli/firstCheck.ts`) use both.
- Cut lists: `kernel/colorFaces.ts` finds the panels of one color on a page. The page drawn as pixels says where the color shows and what labels cover it; the lines of the PDF give the exact edges. An outline is not taken for a whole panel when the color goes on beyond a side that isn't drawn or was painted over. `state/cutList.ts` reads the color key, finds the true scale, takes written sizes before measured ones, and gives the numbers. A piece that is not certain keeps a `doubt`, in words: it is counted, but marked in both files; say why rather than choose silently. `state/cutListFiles.ts` writes the spreadsheet and the marked PDF. The window and `tcad cutlist` (`cli/cutList.ts`) use these. Corrections by hand are in `CadDocument.cutFixes` (`kernel/cutFixes.ts`), one entry for each PDF, known by its contents. They name a panel by its place on the page, not by its number, and are changed only by the commands `cutlist.*` (`api/commands/cutList.ts`), which the window calls too. Folded edges and waste (`extras` there, changed by `cutlist.extra`) come only from whoever gave the job: missing means not given, which the list says, and 0 means none. Never put a usual amount in. The size of a full sheet is there too (`stock`): `kernel/stockSheets.ts` lays the cut sizes out in rows with a linear program that finds its own columns, which also gives the fewest any layout in rows can need; `state/cutStock.ts` says in words what the number assumes, and always goes along with it. It works in short steps, so that the window stays usable. The agent's tools (`agent/cutTools.ts`) keep the pages that were read and count again for every answer; each answer leads with the doubts, and none of them can settle one. Every color of a set is `namedColors`, `oneOfAll` for each, then `togetherLists`, which adds what only shows across colors.
  Two things it only asks about: `state/outlined.ts` finds panels beside the others that lack the color, by the line that most counted panels are drawn with, and `state/repeats.ts` finds the same part of a wall on two sheets. That one lays two views on each other by their grid lines and compares what the color covers, not single panels, because the two sheets often draw other joints.
- Whole panel jobs: `state/panelJob.ts` runs the first check, the cut lists and the sheet count and makes one list of questions out of them, each once. It counts nothing itself. A new kind of check in `cutList.ts` gets a `kind` only when the job has its own words for it; without one it goes under "look at this yourself". `state/jobFile.ts` is one run of such a job, and what the next run needs: rules as typed, corrections, numbers, answered questions, and what the last run came to. It never touches the disk. `cli/job.ts` keeps those files in a folder, the app keeps the same files in a ZIP (`jobZip`, `readJobZip`).
- The Panel Job window: `CutListDialog` with `guided` shows its parts step by step. `state/jobSteps.ts` says what is done and open, and `components/JobGuide.tsx` has the steps, the questions and the release list. Its questions come from `countJob`, which saves nothing. Which answers and releases count is decided by the run that saves the job.
- A job and a new version of its PDF: `state/carryJob.ts`, for command line and window. It pairs the pages with `compareFiles`, counts both versions as they are read, pairs the panels by their place (`state/samePlace.ts`, wall by wall, as walls move), and hands the corrections, numbers and answers that still fit to an ordinary run of `jobFile.ts`. One rule goes first: a number stands for one size and shape for good. Numbers that are over stay in `last.numbers` with a key `gone P-7`, which fits no panel.
- Which panels wait: `state/openQuestions.ts`. Every item of a job has `holds`, the keys of the panels that its answer could change. A new question must say it, and what can't be told holds all panels (`reachOf` does that for a finding of the first check without `holds`): a panel that a question could change must never look finished. `release` is typed by a person, in the window or the command line; no agent tool takes it. `released` in job.json has number, sizes, fold and count, so that a later run can tell what is different.
- Whole jobs by the agent: `agent/jobTools.ts` runs `state/jobFile.ts` in the app, `bridge/job.ts` reads and writes the folder. `agent/askedAmounts.ts` checks that an amount stands in the user's words. `api/jobCuts.ts` makes the drawing and the cutting files of a cut list (`cuts` in job.json) in a session of its own, never in the open drawing.
- Panels on full sheets: `state/fullSheets.ts` takes the pieces of `partFiles`, sorts them by color and by what they wait for, lets `kernel/stockSheets.ts` lay each batch out, and adds a folder of files to the zip. `io/panelSheets.ts` writes a sheet, checks it by the shapes that are cut (`sheetFault`) and finds what is left over. One panel that may still change spoils a whole sheet: a new reason to wait goes into `hold` of the piece, so that it gets a sheet of its own. What the material is called goes in front of every file (`materialIn`) and on `NOTE_LAYER` in it, never on a layer that is cut; `SheetFile.key` is the name without it, by which recuts remember a leftover piece.
- Holes for a whole sheet: `state/holeJob.ts`, run by `tcad job --holes` (`runHoleJob` in `state/jobFile.ts`). It decides which panels get holes and how far they stand from each kind of edge (`edgeKinds` in `state/panelHoles.ts`), and leaves the rest to `kernel/holePattern.ts`, `state/holeDims.ts`, `state/ontoPdf.ts` and `state/panelParts.ts`.
- `kernel/edgeParts.ts` has the arithmetic for what runs along panel edges (feet, places for fasteners, lengths of a profile to buy), and `state/edgeParts.ts` the words: what nobody gave (`CutHardware`) is `null` and named, never a usual amount.
- `state/recut.ts` cuts damaged panels of a saved job again. It counts the job as it was saved (`countJob`), takes the piece from `JobCuts`, compares what it cuts with the saved cutting files (`workOf` in `io/cutFiles.ts`: all but the words, so that files from before a color had a name still count), and looks for a place on what `SheetFile.over` says is left over. It returns the job with a note in `recuts` and nothing else changed.
- `state/wallLists.ts` makes the labels and the lists per wall of a job from the counted pieces and their states, so nothing is counted twice. With cutting files, `JobCuts.numbers` gives the number each panel has there.
- Sizes measured on site: `state/siteSpans.ts` finds the rows, parts and openings that can be measured, `state/siteSizes.ts` works out what comes of the measurements (openings first, then parts, then whole rows; differences, not totals), and `state/siteFiles.ts` prints them. `CutFixes.site` keeps each measurement with who takes it up and `moves`, how much each panel gets; `makeCutList` only adds those. Every run works `moves` out again with `sitesOf`, as sizes can have been corrected since. Without `who` there are no moves: nobody has decided.
- From a PDF to the cutting files, the drawing is what the tools share. `state/cutPanels.ts` puts a counted list on it (`cutlist.draw`): each outline remembers in its tags the place on the page, the PDF, the color and the doubt, and `numbersOn` gives the numbers back to the next count. Holes are plain circles in the outlines (`state/panelHoles.ts`). `state/panelParts.ts` groups drawn panels by number, tells unlike ones apart (`panels.number`) and writes the files (`panels.cut` without `id`). It never picks one of two unlike panels: no file, and it says why. Panels fold by what was given for their color (`foldsOf`), through `foldedPattern` in `kernel/flatPattern.ts`, which layouts share; the blank is always the cut size of the list. `CutFold` holds all that a side adds, so the cut size never depends on how often it folds; its `second` is the part of it behind the second fold. Edges in notches and windows fold once. Numbers printed on the sheet change only when asked.
- One panel as it is cut: `state/foldedPanel.ts` draws it (`draw.foldedPanel`) from `foldedPattern`, as real shapes at full size. The outline's tags hold the number, quantity, face, folds and what nobody gave; `state/flatPiece.ts` reads everything else back from the shapes, and `state/panelParts.ts` makes its cutting file in place of the panels with the same number. `findHoles` skips flat pieces, as they are no faces.
- Comparing versions: `kernel/compareSheets.ts` lays the old version on the new one (the shift and size most things agree on), then pairs words, circles and pieces of lines; whatever has no partner is listed. Lines are compared by what they cover, so other ways to split them don't matter. For PDFs `io/comparePixels.ts` also compares how the pages look and adds places the lines don't explain. `state/compareVersions.ts` makes both sides ready and says the changes in words, `state/compareFiles.ts` pairs pages and writes the marked PDF and the clouds; the window and `tcad compare` use these. A change listed twice is better than one missed: keep it that way.
- CNC parts: `kernel/cutPaths.ts` joins, cleans and checks the outlines, `io/cutShapes.ts` writes them; the window, `cut.check`, `export.cut` and the agent's tools all use these. `kernel/nest.ts` lays parts out on sheets (exact by the box around a part, on a fine grid by its shape) and `io/cutSheets.ts` writes a file for each sheet. `kernel/cornerRelief.ts` is the shape of dogbones and T-bones, `state/cornerRelief.ts` finds the inside corners and whether there is room; it changes the drawing, never just the file. `kernel/roundBack.ts` puts the arcs back after a boolean operation, which works on short lines.
- The menus are inside the window (File, Edit, View, Arrange, Layout, Window, Guide), not in the system's menu bar.

## 5. Decisions (changes from the blueprint)

- **Bun instead of npm + Vitest.** Bun runs the tests with the same `describe/test/expect` API, and the command line too.
- **Millimetres as model units.** Imperial values are exact enough in float64 (1/64" = 0.396875 mm exactly).
- **`prims.ts` added** as the shared layer between entities and all geometry algorithms.
- **`construct.ts`, `units.ts`, `simplify.ts` live in the kernel** because they are pure math the UI methods need and they
  are easy to test there.
- **Rectangles are their own entity** (centre, size, rotation, corner radius) rather than polygons, so rounded corners
  and the rectangle methods keep their construction data.
- **One model space for all layers.** Every layer's geometry is in the same millimetre coordinates; `Layer.scale`
  only changes how that layer is shown and printed on the sheet and the paper size of its annotations. Snapping and
  intersections across layers therefore need no conversion.
- **DXF-ready entities** (from the M1 review): polylines carry optional bulges (arc segments); symbol instances have
  `scaleX`/`scaleY` (negative = mirrored); splines are NURBS (`degree`, `knots`, `weights`, de Boor evaluation, clamped
  uniform by default); ellipses can be partial (`start`/`end`); polygon centres are always derived, never stored.
- **Dimension refs use vertex indices.** Any command that inserts/removes/splits vertices must remap the refs that
  point at the entity, in the same undoable command.
- **`CadDocument`** (types.ts) is the saved shape: `version`, units, standard, dimension settings, layers, ordered entity
  list (draw order), symbols, sheet, title block with revisions, saved views, layouts, the picture behind the drawing, the files
  of placed pictures, and the DXF it was opened from.
- **The menu bar stays inside the window.** The classic look is wanted, and a second, native menu would fire shortcuts twice.
- **Another program's DXF is kept** (`dxfSource`, `io/dxfKeep.ts`) rather than written anew, so what TemariCad can't show survives.
- **Panel sizes and habits come from published sources** (makers' guides, sample shop drawings), named in comments where
  they are used. Where no source gives a number, the comment says it is our own choice. No professional has reviewed the
  result, so the drawings mark what an engineer decides, and the details say they are not for construction.
- **No DWG.** Convert to DXF first.
- **Saving never replaces a file by surprise.** A first save and every export get a new name when the name is taken.
