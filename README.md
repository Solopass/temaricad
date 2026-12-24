# TemariCad

A local-first 2D precision drafting program for Windows 11 and macOS, modelled on the classic early-1990s Mac 2D CAD programs. Built with Bun, React 19, Zustand and Tauri v2.

## Run it

```sh
bun install
bun run dev          # web UI at http://127.0.0.1:5183
bun run tauri dev    # desktop window (first Rust build takes about a minute)
```

## Check it

```sh
bun test             # kernel, store and file-format tests in test/; test/dom-*.test.ts run in a happy-dom DOM (see test/dom/setup.ts)
bun run typecheck
```

Pull requests run both checks in CI (`.github/workflows/ci.yml`). Every push to `main` also builds and deploys the web version to GitHub Pages.

## Command line (`tcad`)

Agents and scripts can create and edit `.tcad` drawings with no app running:

```sh
bun run tcad new plan.tcad --units architectural
bun run tcad draw.wall plan.tcad --from 0,0 --to 6000,0 --thickness 200 --id wall-south
bun run tcad list plan.tcad --kind wall
bun run tcad export.svg plan.tcad --out plan.svg
bun run tcad schema            # every command with its JSON Schema
```

- One JSON object per command on stdout; exit codes 0 ok, 1 command error, 2 bad usage, 3 file error.
- Bare numbers are millimetres; write units to get others (`12'-6"`, `3 m`). Angles are degrees.
- `batch` reads JSON Lines (`{"command": "...", "args": {...}}`) from stdin and applies all of them or none. `--dry-run` reports the change without writing.
- **Undo across runs:** every file-mode change is recorded in a `<file>.tcad.journal` sidecar (git-ignored), so `tcad undo plan.tcad` and `tcad redo plan.tcad` work between separate shell calls, one command per step (a `batch` is one step per command). The journal only applies while the file is exactly as `tcad` last left it; if the app or an editor saved it since, the history is dropped. `tcad new --force` starts over.
- **Live mode:** with the app running from the dev server (`bun run dev` or `bun run tauri dev`), add `--live` to drive the open window instead of a file, e.g. `bun run tcad draw.circle --live --center 0,0 --r 500`. Changes appear in the window and are undoable there. The dev server writes `.tcad-bridge.json` (URL and a random token, git-ignored) on loopback only; set `TCAD_BRIDGE=0` to turn the bridge off. 
  **Installed builds** have a Rust listener (`src-tauri/src/bridge.rs`) with the same security (loopback only, random port, per-launch token, Host check, no browser `Origin`). It is off by default: start the app with `TCAD_BRIDGE=1` (on macOS: `open -a TemariCad --env TCAD_BRIDGE=1`), or create an empty `bridge-enabled` file in the app's data folder (`~/Library/Application Support/com.solopass.temaricad/` on macOS). The app then writes `tcad-bridge.json` there (user-readable only) and `--live` finds it when no dev server is running; `--bridge <file>` picks one explicitly.
- **MCP:** `bun run tcad mcp --file plan.tcad` or `bun run tcad mcp --live` serves every command as an MCP tool over stdio (draw.line becomes `draw_line`, plus `batch`). `export_png` answers with a picture.
- **Less arithmetic for agents:** `arrange` lines things up and spaces them evenly, `draw.solids` draws boxes, cylinders and swept outlines as a 3D-looking view from their real sizes (isometric or in perspective, and `solids.edit` changes them later), and `check` lists in words what is probably wrong with a drawing (overlapping text, hidden or doubled objects, near misses, uneven spacing). `audit` is the one for broken data.
- **Walls in 3D:** `draw.wall3d` draws a wall from its layers, outside to inside, each cut back behind the next (`--from aluminum-composite`, `phenolic`, `corrugated` or `screenwall` for a ready one); `wall3d.edit` changes a layer and redraws it in place. It is enlarged on small-scale layers so it can be read; `--scale 1` draws it at its real size. `--notes` adds callouts and real thicknesses that follow the wall; `draw.callout` and `draw.dim3d` add single ones to any 3D view.
- **Tables and spec blocks:** `draw.table` lays out rows of text in columns (`--lines grid` for a sheet index or schedule), wraps long text and places the rows; `table.edit` changes cells and lays it out again. `--style '{"bold":true}'` makes any text bold.
- **Grids, floors and orders:** give `draw.panels` or `panels.edit` `--grids` and `--levels` (and `--elevation` for the bottom of the wall) and the layout shows the gridlines and floors of the building. The notes and the result say how many sheets to order, from a cutting plan that keeps the direction of the finish. `panels.export --id <group> --out list.xlsx` writes an Excel workbook: a row for every panel with its place on the building, the sheets to order and the cutting list. In the app: File ▸ Export Panel List (Excel).
- **Corners:** `--corners '{"left":{"kind":"wraps","size":"6\""},"right":{"kind":"inside"}}'` says what the ends of the wall are. `wraps` folds the last panels around an outside corner in one piece, `covered` leaves room for the next wall's panels that do, and `inside` stops a joint before an inside corner.
- **Sloped walls and overhangs:** `--outline '[[0,0],["40\'",0],["40\'","14\'"],["20\'","22\'"],[0,"14\'"]]'` gives `draw.panels` or `panels.edit` a wall with straight sides of any shape, such as a gable or a stepped top, in place of `--width` and `--height` (`--from` takes a drawn outline too). Panels are cut along the slope, small points join the panel beside them, and the table says how each one slopes. `--face soffit` lays out the underside of an overhang as a reflected plan, lying the way the floor plan does; its flat patterns and cutting files show the finished face, so they are turned over from it. `--tilt 5` is a wall that leans out by 5 degrees, with sizes along its face. Flat patterns, cutting files, lists, sheets to order and fastening layouts cover all of these. Wall sections and close-up details cover upright walls only and say so. In the app: Panels on, Top of wall and Degrees it leans in the Panel Layout window.
- **Flat patterns:** `draw.flats --layout <group>` draws the panels with cut-outs, notches or a wrapped corner as the shop cuts them: outline, notched corners, edges around windows, 45 degree cuts, fold lines and router sizes, with the corners enlarged. They follow the layout. In the app: Arrange ▸ Panel Flat Patterns.
- **Cutting files:** `panels.cut --id <group> --out panels.zip` writes a full-size DXF of every panel for the shop that cuts them, with a cutting list and instructions. Cuts, fold grooves, slits and drilled holes have their own layers (`CUT`, `VGROOVE`, `SLIT`, `DRILL`). Phenolic boards get their rivet holes on `RIVET_FIXED` and `RIVET_SLIDE` when the drawing has a fastening layout (`draw.fixings`); without one the instructions say that the holes are missing. Folded panels are shown from the back, already mirrored, since that is the side the grooves are cut in; `--side face` changes it, and `--units` and `--hole` set the units and the hole in inside corners. In the app: File ▸ Export Cutting Files (DXF).
- **Panel details:** `draw.details --layout <group>` draws the close-up sections that go with a panel layout: both joints, the bottom and top of the wall, outside and inside corners, windows and doors, for composite panels on clips or phenolic boards on rails. The layout gets their letters in circles, and the details follow it when its joint, folds or kind of panel change. What an engineer decides is marked with a star. `details.edit` and `details.info` change and read them. In the app: Arrange ▸ Panel Details.
- **Wall sections:** `draw.sections --layout <group>` cuts the whole wall from the ground to the coping through a window, a door and the solid wall (or where `cuts` says), with heights, floor levels, layers and the letters of the details. The elevation shows where it is cut and on which sheet to look. In the app: Arrange ▸ Wall Sections.
- **Fastening layouts:** `draw.fixings --layout <group>` proposes girts and clips for composite panels, or rails and rivets for phenolic boards with one fixed point per board, with counts and drill patterns. An engineer decides the spacing. Both follow the layout; `sections.edit` and `fixings.edit` change them. In the app: Arrange ▸ Fastening Layout.
- **Words:** `draw.text --width` and `sheet.text` (on a sheet itself) make paragraphs whose lines break by themselves. `text.find` and `text.replace` work through the whole drawing, tables, symbols, sheets and title block. In the app: the Text tool's Paragraph method, typing on a layout tab, and Ctrl+F.
- **Drawing sets:** `doc.titleBlock --form strip` puts a full title block down the side of every sheet: project, companies, revisions, status and room for a review stamp. `layout.add --show <group>` makes a sheet that shows a drawing at its own scale; `--title` and `--number` (also in `layout.set`) name it. `sheets.index` lists the sheets on the cover, `sheets.update` renews the list and the sheet numbers that point to details, and `export.pdf --all true` writes the whole set as one PDF. In the app: Layout ▸ Title Block, the Sheet button beside the tabs, and Plot.
- **Revisions:** `revisions.add --text "WINDOW W3 MOVED"` adds a line to the title block's list; `draw.revision --around <ids>` (or `--box`, `--points`, `--at`) marks the change with a cloud and a numbered triangle, sized for the sheet that shows it. The next revision puts earlier clouds away and keeps their triangles. Each sheet lists only the revisions that changed it.
- **Panel layouts:** `draw.panels` divides a wall face into panels with joints, cuts them at the edges and around windows and doors, numbers them and adds a table of counts and sizes (`--from <ids>` uses a wall and windows already drawn). Without `--at` it goes on the sheet with its table and notes, clear of the title block; in an empty drawing the paper grows or the scale gets smaller until all of it fits. A new layout starts the way panel shop drawings are made: joints in line with the openings, a number on every panel, finish arrows, dimensions to the joints and to the openings, notes, and flat sizes with the folded edges and weights in the table. `--system` picks the kind of panel (`composite`, `phenolic` or `plain`), and every number it brings is a setting. `panels.edit` changes any of it and numbers and table follow; `panels.info` gives the exact sizes. Details and flat patterns with a sheet of their own don't plot with the wall, and the sheets are numbered on from the number in the title block. In the app: Arrange ▸ Panel Layout, or double-click a layout.
- **Trace a picture:** `underlay.set --image sheet.png` puts a PNG or JPEG behind the drawing (or `--image plans.pdf --page 2`, at the scale written on the page or given with `--printed`), `solids.match` turns a 3D view so that its corners lie on those in the picture, and `export.png --underlay` shows both.
- `export.svg` and `export.png` (or `render --as png`) write pictures an agent can look at. PNG is rasterised with resvg and is available from the CLI, MCP, and `--live` (the CLI fetches the window's SVG and rasterises it locally).
- `room.add` builds rooms from their inside size and places the walls; `room.check` finds rooms without a door and two names in one space.

## Agent panel (desktop app)

**Window > Agent** runs an AI agent program of your choice and shows its thinking and steps while it draws. It uses a separate, smaller MCP server (`bun bridge/temaricad-mcp.ts`) that asks before anything destructive. See "Agent Bridge" in the in-app guide. `tcad mcp --live` is the other way in: every command, no questions.

**Test drawings:** `bun run bench` gives that agent program the same six requests every time, checks each drawing (sizes, holes, rooms, sheet) and compares with the last run, so you can see whether a new model, prompt or tool made it better or worse. It draws in memory, not in the open window. Results, with a picture of each drawing, go to `bench/results`. Options are at the top of `bench/run.ts`; the requests and their checks are in `bench/requests.ts`.

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): feature contract, data model and decisions
- [PLAN.md](PLAN.md): status and what is not done yet
