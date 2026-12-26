# TemariCad

A local-first 2D precision drafting program for Windows and macOS, modelled on the classic early-1990s Mac 2D CAD programs. Built with Bun, React 19, Zustand and Tauri v2.

- **Drafting:** lines, curves, smart walls, doors and windows, rooms with areas, hatches, symbols, dimensions that follow what they measure, layers with their own scale.
- **Shop drawings:** 3D-looking views and walls cut away layer by layer, wall panel layouts with details, sections, flat patterns, fastening layouts, panel lists and cutting files.
- **Drawing sets:** sheets with viewports, title blocks, a sheet index, revision clouds, notes typed on a sheet, one PDF of the whole set.
- **Files:** its own `.tcad`, DXF in and out, PDF, SVG and PNG out, and a picture or PDF page behind the drawing to trace over. There is no DWG support: convert a DWG to DXF first.
- **AI and scripts:** a command line, two MCP servers, and an Agent panel for a local model.

There is a web version at <https://solopass.github.io/temaricad/>. The guide is in the program (`F1`) and in [src/guide/GUIDE.md](src/guide/GUIDE.md).

> **Wall panel drawings are proposals.** No professional has reviewed the layouts, details, sections, fastening layouts, flat patterns or cutting files that TemariCad makes. A project engineer and the panel shop must check them before anything is ordered, cut or built.

## Run it

```sh
bun install
bun run dev          # web UI at http://127.0.0.1:5183
bun run tauri dev    # desktop window; needs Rust, and the first build takes a while
```

## Check it

```sh
bun test             # tests in test/; test/dom-*.test.ts run in a happy-dom DOM (see test/dom/setup.ts)
bun run typecheck
cargo test --manifest-path src-tauri/Cargo.toml   # the desktop shell; needs a dist/ folder, which may be empty
```

Pull requests run all three in CI (`.github/workflows/ci.yml`). Every push to `main` runs the first two, then builds and deploys the web version to GitHub Pages. `.github/workflows/release-macos.yml` builds the macOS app by hand or for a `v*` tag.

## Command line (`tcad`)

Agents and scripts can create and edit `.tcad` drawings with no app running:

```sh
bun run tcad new plan.tcad --units architectural
bun run tcad draw.wall plan.tcad --from 0,0 --to 6000,0 --thickness 200 --id wall-south
bun run tcad list plan.tcad --kind wall
bun run tcad export.svg plan.tcad --out plan.svg
bun run tcad help draw.wall    # one command, with its arguments
bun run tcad schema            # every command with its JSON Schema
```

- One JSON object per command on stdout; exit codes 0 ok, 1 command error, 2 bad usage, 3 file error.
- Bare numbers are millimetres; write units to get others (`12'-6"`, `3 m`). Angles are degrees. Lists and objects are JSON, such as `--ids '["a","b"]'`.
- `batch` reads JSON Lines (`{"command": "...", "args": {...}}`) from stdin and applies all of them or none. `--dry-run` reports the change without writing.
- **Undo across runs:** every file-mode change is recorded in a `<file>.tcad.journal` sidecar (git-ignored), so `tcad undo plan.tcad` and `tcad redo plan.tcad` work between separate shell calls, one command per step (a `batch` is one step per command). The journal only applies while the file is exactly as `tcad` last left it; if the app or an editor saved it since, the history is dropped. `tcad new --force` starts over.
- **Live mode:** with the app running from the dev server (`bun run dev` or `bun run tauri dev`), add `--live` to drive the open window instead of a file, e.g. `bun run tcad draw.circle --live --center 0,0 --r 500`. Changes appear in the window and are undoable there. The dev server writes `.tcad-bridge.json` (URL and a random token, git-ignored) on loopback only; set `TCAD_BRIDGE=0` to turn the bridge off. 
  **Installed builds** have a Rust listener (`src-tauri/src/bridge.rs`) with the same security (loopback only, random port, per-launch token, Host check, no browser `Origin`). It is off by default: start the app with `TCAD_BRIDGE=1` (on macOS: `open -a TemariCad --env TCAD_BRIDGE=1`), or create an empty `bridge-enabled` file in the app's data folder (`~/Library/Application Support/com.solopass.temaricad/` on macOS). The app then writes `tcad-bridge.json` there (user-readable only) and `--live` finds it when no dev server is running; `--bridge <file>` picks one explicitly.
- **MCP:** `bun run tcad mcp --file plan.tcad` or `bun run tcad mcp --live` serves every command as an MCP tool over stdio, for Claude or any other MCP client (draw.line becomes `draw_line`, plus `batch`). `export_png` answers with a picture.

### Drawing and checking

- **Doors, windows and openings:** `opening.add --wall w --symbol builtin:door-sliding --at "10'" --width "6'"` cuts one into a wall: `door-single`, `door-double`, `door-sliding`, `door-pocket`, `door-bifold`, `door-garage`, `window`, or a symbol of your own. Without `--symbol` it is a plain opening, such as the way from a hall into a living room.
- **Rooms:** `room.add` builds rooms from their inside size and places the walls; `room.check` finds rooms without a door, two names in one space, rooms only reached through a bathroom (going by the English room names), rooms only reached through a bedroom or from outdoors, a home without a front door, rooms cut off from the rest, doors that would swing into a wall or into each other, windows in inside walls and small steps in the outside walls.
- **Floor plan dimensions:** `draw.planDims` puts all the outside dimensions around a plan made of walls: openings, inner walls and corners, whole length and width. Called again it replaces them. In the app: Arrange ▸ Dimension Floor Plan.
- **Door and window schedules:** `draw.schedule` numbers every door (a circle each) and every kind of window (a letter in a hexagon) and draws the tables that list them. Widths, rooms and door hands come from the plan; give heights with `--doorHeight`, `--windowHeight`, `--windowSill` or, with types and remarks, in `--set`. Called again it updates everything and keeps the numbers; `check` says when it is out of date. In the app: Arrange ▸ Door and Window Schedule.
- **Roof plans:** `draw.roof` puts a gable, hip or flat roof over the walls of a floor plan and draws it from above: ridges, hips, valleys, slope arrows and the walls below as dashed lines. `--rise 6` is 6:12; porches go in `--extras`. It returns surfaces and lengths along the slopes. Called again it changes the roof that is there, and `check` says when the walls have moved. In the app: Arrange ▸ Roof Plan.
- **Outside views:** `draw.elevations` draws all four sides of a building from its floor plan and its roof plan: siding, doors and windows as they look, porches, roof, ground, heights and slope, each with a title. What stands behind something else is left out. Heights of doors and windows come from the schedule, usual ones are drawn (and named) where they are missing. `--siding brick-veneer --roofing standing-seam` change the look. Called again it draws them anew after a change to the plan, and `check` says when that is needed. In the app: Arrange ▸ Outside Views.
- **Building section:** `draw.section` cuts the house through from the footings to the roof, from the same floor plan and roof plan: cut walls, windows, floor, foundation, ceiling, insulation and roof, the rooms behind the cut with their doors and windows, room names, heights, slope and width, with a title. It puts the section mark on the floor plan too. It cuts across the ridge at a good place, or where `--look up|down|left|right --cut <place>` says; `--ceiling open` lets the rooms go up to the roof, `--footing` sets the depth of the foundation. Called again it draws the sections anew after a change. In the app: Arrange ▸ Building Section.
- **Wall section and details:** `draw.wallSection` cuts one outside wall of a wood-framed house from the footing to the roof at 3/4" = 1'-0", with every layer named and measured: footing, foundation wall, slab, insulation, bolts, studs, sheathing, siding, header, window, ceiling, trusses or rafters, eave. Beside it come the slab edge, the eave and the window sill and head at twice that scale. The plan gets a section mark, the wall section the marks of its details. Wall thickness, window and roof come from the plans; the rest are usual sizes, which an engineer or the building department has to confirm. `--side bottom --cut "12'"` says where, `--footing`, `--siding`, `--ceiling open` and others change it. Called again it draws them anew. In the app: Arrange ▸ Wall Section.
- **Foundation plan:** `draw.foundation` draws the foundation of a house on a concrete slab from its floor plan: concrete walls and footings all around, the slab with control joints (from every inside corner, and so that no piece is over 12 feet), porch slabs and the piers under their posts from the roof plan, dimensions, sizes, numbered notes and a title. `--footing "42\""` sets the depth; by default it is that of the sections. Sizes are usual ones, which an engineer or the building department has to confirm. Called again it draws the plan anew, and `check` says when that is needed. In the app: Arrange ▸ Foundation Plan.
- **Titles, marks and gridlines:** `draw.viewTitle` puts a numbered title with its scale under a view, `draw.mark` a section, elevation or detail mark that points to one, and `draw.grid` the gridlines of a building. A mark shows the number of its view over the number of its sheet. These and the scales follow by themselves when views or sheets change; `views.edit` renumbers a view, `views.list` lists them, and `check` finds marks that point nowhere. In the app: the Titles & Marks tool (`4`).
- **Less arithmetic for agents:** `arrange` lines things up and spaces them evenly, `draw.solids` draws boxes, cylinders and swept outlines as a 3D-looking view from their real sizes (isometric or in perspective, and `solids.edit` changes them later), and `check` lists in words what is probably wrong with a drawing (overlapping text, hidden or doubled objects, near misses, uneven spacing). `audit` is the one for broken data.
- **Walls in 3D:** `draw.wall3d` draws a wall from its layers, outside to inside, each cut back behind the next (`--from aluminum-composite`, `phenolic`, `corrugated` or `screenwall` for a ready one); `wall3d.edit` changes a layer and redraws it in place. It is enlarged on small-scale layers so it can be read; `--scale 1` draws it at its real size. `--notes` adds callouts and real thicknesses that follow the wall; `draw.callout` and `draw.dim3d` add single ones to any 3D view.
- **Tables and spec blocks:** `draw.table` lays out rows of text in columns (`--lines grid` for a sheet index or schedule), wraps long text and places the rows (`--rows` is a JSON list of rows); `table.edit` changes cells and lays it out again. `--style '{"bold":true}'` makes any text bold.
- **Words:** `draw.text --width` and `sheet.text` (on a sheet itself) make paragraphs whose lines break by themselves. `text.find` and `text.replace` work through the whole drawing, tables, symbols, sheets and title block. In the app: the Text tool's Paragraph method, typing on a layout tab, and Ctrl+F.
- **Trace a picture:** `underlay.set --image sheet.png` puts a PNG or JPEG behind the drawing (or `--image plans.pdf --page 2`, at the scale written on the page or given with `--printed`), `solids.match` turns a 3D view so that its corners lie on those in the picture, and `export.png --underlay` shows both.
- **Draw on a PDF:** with a PDF page behind the drawing, `underlay.export plan.tcad --out copy.pdf` writes a copy of that PDF with the drawing added to the page as sharp lines, at its place and scale. The original stays as it is (`--pdf` says where it is now, `--changed` accepts another version). A panel number that a new hole would cover moves to a free spot on its panel (`moved`; `--keepLabels true` leaves it). Other words under new holes stay and are listed in `covered`. In the app: File ▸ Save onto Copy of PDF.
- **Compare two versions:** `tcad compare old.pdf new.pdf --out marked.pdf` lists what changed between two PDFs, or two drawings (DXF or `.tcad`), and writes the new version with numbered clouds. Pages of a set are paired by their words; `--page 3 --old-page 2` takes one pair, `--scale 48` gives real distances when the page doesn't say its scale, `--units mm` is for a DXF that names none. `unsure` means the list can't be relied on (scans, two different sheets), and `notes` say what couldn't be compared. In the app: File ▸ Compare Versions.
- **Panels from a PDF sheet:** `panels.read plan.tcad --pdf sheet.pdf --page 2` reads panel outlines, their numbers and their holes from a sheet that a drawing program made, at true size. A scan can't be read. Sizes come from the written dimensions, hole widths from the legend. `doubts` lists everything it wasn't sure of: look at those before anyone cuts or drills. `holes.copy`, `holes.check` and `underlay.export` go on from there. In the app: Arrange ▸ Panels from PDF.

### Wall panels

These commands draw what the note at the top calls proposals: an engineer and the panel shop must check them.

A first layout with everything that goes with it:

```sh
bun run tcad new wall.tcad --units architectural
bun run tcad draw.panels wall.tcad --width "40'" --height "14'" --panel-width "4'" --panel-height "7'" --name "North elevation" --group north
bun run tcad draw.details wall.tcad --layout north
bun run tcad draw.sections wall.tcad --layout north
bun run tcad draw.fixings wall.tcad --layout north
bun run tcad draw.flats wall.tcad --layout north
bun run tcad export.pdf wall.tcad --all true --out set.pdf
bun run tcad panels.cut wall.tcad --id north --out panels.zip
```

- **Panel layouts:** `draw.panels` divides a wall face into panels with joints, cuts them at the edges and around windows and doors, numbers them and adds a table of counts and sizes (`--from <ids>` uses a wall and windows already drawn). Without `--at` it goes on the sheet with its table and notes, clear of the title block; in an empty drawing the paper grows or the scale gets smaller until all of it fits. A new layout starts the way panel shop drawings are made: joints in line with the openings, a number on every panel, finish arrows, dimensions to the joints and to the openings, notes, and flat sizes with the folded edges and weights in the table. `--system` picks the kind of panel (`composite`, `phenolic` or `plain`), and every number it brings is a setting. `panels.edit` changes any of it and numbers and table follow; `panels.info` gives the exact sizes. Details and flat patterns with a sheet of their own don't plot with the wall, and the sheets are numbered on from the number in the title block. In the app: Arrange ▸ Panel Layout, or double-click a layout.
- **Grids, floors and orders:** give `draw.panels` or `panels.edit` `--grids` and `--levels` (and `--elevation` for the bottom of the wall) and the layout shows the gridlines and floors of the building. The notes and the result say how many sheets to order, from a cutting plan that keeps the direction of the finish. `panels.export --id <group> --out list.xlsx` writes an Excel workbook: a row for every panel with its place on the building, the sheets to order and the cutting list. In the app: File ▸ Export Panel List (Excel).
- **Corners:** `--corners '{"left":{"kind":"wraps","size":"6\""},"right":{"kind":"inside"}}'` says what the ends of the wall are. `wraps` folds the last panels around an outside corner in one piece, `covered` leaves room for the next wall's panels that do, and `inside` stops a joint before an inside corner.
- **Sloped walls and overhangs:** `--outline '[[0,0],["40\'",0],["40\'","14\'"],["20\'","22\'"],[0,"14\'"]]'` gives `draw.panels` or `panels.edit` a wall with straight sides of any shape, such as a gable or a stepped top, in place of `--width` and `--height` (`--from` takes a drawn outline too). Panels are cut along the slope, small points join the panel beside them, and the table says how each one slopes. `--face soffit` lays out the underside of an overhang as a reflected plan, lying the way the floor plan does; its flat patterns and cutting files show the finished face, so they are turned over from it. `--tilt 5` is a wall that leans out by 5 degrees, with sizes along its face. Flat patterns, cutting files, lists, sheets to order and fastening layouts cover all of these. Wall sections and close-up details cover upright walls only and say so. In the app: Panels on, Top of wall and Degrees it leans in the Panel Layout window.
- **Panel details:** `draw.details --layout <group>` draws the close-up sections that go with a panel layout: both joints, the bottom and top of the wall, outside and inside corners, windows and doors, for composite panels on clips or phenolic boards on rails. The layout gets their letters in circles, and the details follow it when its joint, folds or kind of panel change. What an engineer decides is marked with a star. `details.edit` and `details.info` change and read them. In the app: Arrange ▸ Panel Details.
- **Wall sections:** `draw.sections --layout <group>` cuts the whole wall from the ground to the coping through a window, a door and the solid wall (or where `cuts` says), with heights, floor levels, layers and the letters of the details. The elevation shows where it is cut and on which sheet to look. In the app: Arrange ▸ Wall Sections.
- **Fastening layouts:** `draw.fixings --layout <group>` proposes girts and clips for composite panels, or rails and rivets for phenolic boards with one fixed point per board, with counts and drill patterns. An engineer decides the spacing. Both follow the layout; `sections.edit` and `fixings.edit` change them. In the app: Arrange ▸ Fastening Layout.
- **Holes on other panels:** `holes.copy --from '["M-12"]' --to '["M-13","M-14"]'` gives drawn panels (closed outlines with their number in them) the holes of another panel, also when their sizes differ: the distances to the edges stay, rows and columns are spread evenly, larger panels get more, and each has one fixed hole. The answer lists in `doubts` what it guessed, such as holes at a notch or a free edge; look at those before anyone drills. `holes.check --thickness 10` finds numbers used twice, missing fixed holes, and holes too near an edge (20 mm, Trespa) or too far apart. In the app: Arrange ▸ Panel Holes.
- **Hole dimensions:** `draw.holeDims` dimensions the holes of panels from the edges and from hole to hole, across and up. Panels in line share one string unless you say `--each true`. The numbers keep clear of holes, texts and what a PDF behind the drawing shows; `crowded` names the panels where that wasn't possible. Called again it replaces them. The way from a sheet to a sheet: `panels.read`, `holes.copy`, `draw.holeDims`, `holes.check`, `underlay.export`.
- **Flat patterns:** `draw.flats --layout <group>` draws the panels with cut-outs, notches or a wrapped corner as the shop cuts them: outline, notched corners, edges around windows, 45 degree cuts, fold lines and router sizes, with the corners enlarged. They follow the layout. In the app: Arrange ▸ Panel Flat Patterns.
- **CNC parts:** `export.cut --layers '["Outline","Holes"]' --out part.dxf` (or `--ids`) writes only the shapes to cut, full size: closed outlines of lines, arcs and circles, without texts or dimensions, on their own layers. `cut.check` with the same arguments only checks and lists what is not ready, such as open outlines and doubled lines. `--gap 0.5` closes gaps up to half a millimetre, `--units in|mm` picks the unit, and `--cutter '1/4"'` also names slots the cutter doesn't fit in, holes to drill and inside corners it leaves round. `layer.set --layer Shelf --work pocket --depth '3/8"'` says what isn't cut through (`pocket`, `engrave`, `drill`): it then takes nothing off the area, and the file calls the layer `Shelf_pocket_0.375in` (`--plainNames true` keeps your names). In the app: File ▸ Export for CNC Cutting.
- **Room in inside corners:** `corners.relieve --ids '["slot"]' --cutter '1/4"'` bites the inside corners of holes, notches and pockets out a little further, so that a part with square corners goes in after a round cutter has cut them. `--style dogbone` (default) goes across the corner, `tbone` into the longer side, where the shoulder of the other part can hide it. It changes the drawing, so what you see is what the file holds; `--remove true` makes the corners square again. `left` says which corners it couldn't do, and why. In the app: Arrange ▸ Room in Inside Corners.
- **CNC parts on sheets:** `export.cutsheets --layers '["Outline","Holes"]' --width 48in --height 96in --out sheets.zip` lays the same parts out on sheets of material and writes a full-size DXF for every sheet, with a picture and instructions. `--space` is the room between parts and `--margin` the free edge (1/2" or 12 mm each unless you say otherwise), `--copies` how many of every part. Parts turn only end for end, so that wood grain keeps its direction; `--turn any` allows quarter turns and `--turn none` no turning. Parts are fitted by their real shape, also into notches and large holes. Use `export.cut` for a shop that lays parts out itself. In the app: **Fit the parts onto sheets of material** in File ▸ Export for CNC Cutting.
- **Panel cutting files:** `panels.cut --id <group> --out panels.zip` writes a full-size DXF of every panel for the shop that cuts them, with a cutting list and instructions. A wall that isn't marked as measured on site (`--verified true`) gets a DO NOT CUT YET in the instructions. Cuts, fold grooves, slits and drilled holes have their own layers (`CUT`, `VGROOVE`, `SLIT`, `DRILL`). Phenolic boards get their rivet holes on `RIVET_FIXED` and `RIVET_SLIDE` when the drawing has a fastening layout (`draw.fixings`); without one the instructions say that the holes are missing. Folded panels are shown from the back, already mirrored, since that is the side the grooves are cut in; `--side face` changes it, and `--units` and `--hole` set the units and the hole in inside corners. In the app: File ▸ Export Cutting Files (DXF).

### Sheets, revisions and output

- **Drawing sets:** `doc.titleBlock --form strip` puts a full title block down the side of every sheet: project, companies, revisions, status and room for a review stamp. The drawing moves clear of it, on larger paper when it has to. A plot fitted to the paper says `Not to scale` unless it lands on a usual scale. `layout.add --show '["<group>"]'` makes a sheet that shows a drawing at its own scale; `--title` and `--number` (also in `layout.set`) name it. `sheets.index` lists the sheets on the cover, `sheets.update` renews the list and the sheet numbers that point to details, and `export.pdf --all true` writes the whole set as one PDF. In the app: Layout ▸ Title Block, the Sheet button beside the tabs, and Plot.
- **Revisions:** `revisions.add --text "WINDOW W3 MOVED"` adds a line to the title block's list; `draw.revision --around '["<id>"]'` (objects or groups; or `--box`, `--points`, `--at`) marks the change with a cloud and a numbered triangle, sized for the sheet that shows it. The next revision puts earlier clouds away and keeps their triangles. On a set, each sheet lists only the revisions marked on it, plus those without marks. In the app: Layout ▸ Revisions.
- **Pictures and plots:** `export.pdf` plots; `export.svg` and `export.png` (or `render --as png`) write pictures an agent can look at. PNG is rasterised with resvg and is available from the CLI, MCP, and `--live` (the CLI fetches the window's SVG and rasterises it locally).
- **DXF:** `import.dxf` reads R12 and later (ASCII) into a drawing, or adds to it with `--merge true` (`--text "$(cat plans.dxf)"`, or `--args` with JSON); `export.dxf` writes AutoCAD 2004 with every layout as a sheet. A drawing opened from another program's DXF (AutoCAD 2000 or later) keeps that file, and exporting puts only the changes into it. `python tools/dxf-compare/compare.py original.dxf ours.dxf --out dir` compares two files.

## Agent panel (desktop app)

**Window > Agent** runs an AI agent program of your choice and shows its thinking and steps while it draws. TemariCad does not include one: you name it in `~/.temaricad/agent.json`. It uses a separate, smaller MCP server, the Agent Bridge (`bun bridge/temaricad-mcp.ts`), whose tools take batches, take sizes in millimetres or as text (`30 ft`, `5/8 in`), answer with warnings in words, and ask before anything destructive. See "Agent Bridge" in the in-app guide.

There are two ways for an AI to draw:

| | Agent Bridge | `tcad mcp` |
| --- | --- | --- |
| Start | `bun bridge/temaricad-mcp.ts`, and **Window > Agent Bridge** on | `bun run tcad mcp --live` or `--file plan.tcad` |
| Tools | about 50, for drawing with a small local model | every command |
| Asks you | before deleting your work or replacing files | never |
| Files | one folder, `Documents/TemariCAD` | whatever paths it is given |
| Not there | placing a new picture or PDF behind the drawing (except to read its panels), saving onto a copy of that PDF, wrapping text | |

**Test drawings:** `bun run bench` gives that agent program the same six requests every time, checks each drawing (sizes, holes, rooms, sheet) and compares with the last run, so you can see whether a new model, prompt or tool made it better or worse. It draws in memory, not in the open window. Results, with a picture of each drawing, go to `bench/results`. Options are at the top of `bench/run.ts`; the requests and their checks are in `bench/requests.ts`.

**Past mistakes:** `bun run replay` plays again what local models got wrong in our test nights, call by call as it was logged, and says whether TemariCad catches it now: inches drawn as millimeters, a wall on top of a wall, a bedroom behind the bathroom. A few right drawings are in it too, because a new warning must not get in their way. It needs no model, no graphics card and no open window. `bun run replay notch wall` plays only the cases with these words in their name, `--calls` shows every call and answer, and `bun run replay --log <folder>` goes through the logs of a whole test night and tells what is refused or warned about now that wasn't then. It says nothing about how well a model draws: a model that is refused may still go wrong in another way. The cases are in `bench/replay/`.

**Bug sweep:** `bun run sweep` calls the Agent Bridge tools about 2,000 times with good and odd arguments, without a model, and prints only what looks wrong: crashes, refused calls that still change the drawing, undo or reopening that gives another drawing, internal words in messages. It takes a few minutes and needs about 2 GB of free memory or more. `bun run sweep new` or `bun run sweep add_table` runs a part. It is not part of `bun test`; a finding is a lead to check, not a proven bug. Cases are in `bench/sweep/`.

The same command also tries every `tcad` command with good and odd values (`bun run sweep tcad`) and the files going out and in: DXF and back, SVG, PDF, PNG, Excel, cutting files and damaged files (`bun run sweep files`). `bun run sweep:window` drives the real app in a hidden Chrome or Edge through every menu item, dialog and tool method (about six minutes).

`bun run sweep:agent` holds whole chats with the Agent panel in that hidden browser: moving a window in a panel wall, Allow and Deny, Stop, Undo Run, messages in line, New Chat (about a minute). A stand-in plays the AI, so it needs no model and no graphics card, but its tool calls go through the real Agent Bridge. `bun run sweep:agent stop` runs only the chats with that word in their name. The desktop side is a stand-in too: it says nothing about the installed app starting the program, or about how well a model draws.

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): how it is built, the data model and decisions
- [PLAN.md](PLAN.md): what is done, and what is not done yet
