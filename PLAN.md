# TemariCad: Plan and status

What is done and what is not, as of 2026-12-26. How it is built is in `ARCHITECTURE.md`; how to use it is in `README.md` and in the
guide (`src/guide/GUIDE.md`, `F1` in the program). Older plans and the notes of each milestone are in the git history of this file.

## Done

| Subject | What | Built |
| --- | --- | --- |
| Drafting | All tools of the blueprint, smart walls, associative dimensions, hatches, siding, shingles, brick and tile in real sizes, symbols (furniture, plumbing, electrical, laundry), layers, five drafting standards | Nov 2026 |
| Files | `.tcad` with crash recovery, DXF, PDF, SVG, PNG, desktop app, web version | Nov to Dec 2026 |
| Command line | One command registry for the in-app command line, `tcad`, live mode and MCP; undo between runs | Dec 2026 |
| Rooms and walls | Fixtures, room tags with areas between the walls, wall styles, rooms from their inside size, sliding, pocket, bifold and garage doors and plain openings, all outside dimensions of a floor plan in one step, door and window numbers with their schedules, a hint when an outside dimension runs through the building, room checks (doors, passages through a bathroom or a bedroom, bathrooms reached only from outdoors, doors that hit a wall or each other, windows in inside walls, small steps in outside walls) | Dec 2026 |
| Agent | Agent Bridge, Agent panel, instructions first, message queue, undo of a whole run, sizes with units and as sums, one 3D scene from several calls, openings placed by their middle or evenly, refusals and warnings for what a model can't see, sheets that fill the page and don't cut the drawing off, revision clouds around a door or window by its name, the nearest place for a section cut on a joint, a warning that names pieces of a 3D view that hang in the air, tool groups picked from the task and the open drawing (`TEMARICAD_TOOL_GROUPS`), a cut list or hole job from a PDF loading only its own 27 tools, a spatial report in `view_drawing` (coverage, notes that hit the title block or a viewport, dimension numbers that overlap), panel sections/fixings/exports, revisions, sheet text, find & replace, underlay controls, test drawings (`bun run bench`) | Dec 2026 |
| DXF fidelity | Exact export, the original file kept and only changes put in, sheets, tables, pictures and fonts shown, comparison tool | Dec 2026 |
| 3D views | Boxes, cylinders and outlines in isometric or perspective, walls cut away layer by layer, materials, callouts, real sizes, matching a view to a picture | Dec 2026 |
| Wall panels | Layouts with numbers and tables, corners, gridlines and floors, sheets to order, Excel list, details, wall sections, fastening layouts, flat patterns, the shop drawing of one panel in one step, cutting files, a hole pattern copied to drawn panels of other sizes, dimensions from the edges to the holes, a check of panel holes and numbers, gables, stepped and leaning walls, soffits | Dec 2026 |
| Drawing sets | Full title block, sheet titles and numbers, sheet index, one PDF, revision clouds and triangles, view titles with section, elevation and detail marks that follow the set, gridlines, sheets that show only the layers they are told to, true scale in the title block | Dec 2026 |
| Text | Tables, callouts, paragraphs that wrap, words on sheets, find and replace | Dec 2026 |
| CNC parts | A DXF with only the shapes to cut, a check whether it is ready and what a cutter of a given width would get wrong, a depth for grooves, pockets, engravings and drilled holes, round holes that stay round after Subtract, parts laid out on sheets of material, room for the cutter in inside corners (dogbones and T-bones) | Dec 2026 |
| Tracing | A picture or PDF page behind the drawing at true size, snapping to the PDF's lines, saving the drawing onto a copy of the PDF, reading panels and holes from a PDF sheet, importing a whole PDF page as objects on layers | Dec 2026 |
| Panel job in one window | PDF, color, panels, folds and sheets, questions, files and later changes as eight steps, with what is still open in each. Questions show before anything is saved. Tried in Chrome and in WebKit, not yet in Safari itself | Dec 2026 |
| Folded trim estimate | Cornices, fascias, gable edges and soffits from a typed profile and typed run lengths: panels, cut list, full sheets, coverage, joints, corners and extrusion, per building. A third kind of job in the Panel Job window, `tcad trim`, and the agent tool `run_trim_job`. Lengths can be measured on the PDF (snapping to its lines, marked on a copy). No cutting files. Tried in Chrome, not in Safari | Jan 2027 |
| Approval set | One PDF to send out before cutting: cover to sign, walls, panel list, folded edges, open questions; in the window and `tcad job --approval-set`. The answer is recorded per set, wall and panel; panels wait for it in new window jobs, and later sets cloud what changed. Attachment details only when chosen: general ones marked typical, or pages of the user's own PDF. Jobs that add holes have a set too, with walls, hole list, hole distances and a box for an engineer; the AI's job tools can make either set, never record an answer. No professional has seen a set or the typical details | Dec 2026 |
| First check of a PDF | What to know and what to ask before a job starts: true scale, sizes and numbers of the instructions that are not on the sheets, gaps in the color key, sizes written differently than drawn, missing detail sheets, parts drawn twice. With places on the page and a message to send | Dec 2026 |
| Panel job in one run | A PDF and the rules of the job giver in; first check, cut lists, marked PDFs, sheet layouts and one numbered list of questions out. Run again after an answer: numbers stay, and it says what changed. Every panel waits for the questions that could change it or has no open question, on the lists, a marked PDF and the folders of the cutting files; a person releases panels, and hears when a released one changes. A label for every panel, and a list for every wall to check off when its panels are cut, packed and hung. In the window too, also for jobs that add holes to a sheet: the job is one ZIP, and Open Saved Job goes on with it. Also as one step for the local agent | Dec 2026 |
| Job with a changed PDF | A saved job goes on with the new version of its PDF: panels that are as before keep number, corrections and holes, the others are listed as new, changed or gone and marked on the sheets. Numbers that are over are named and never used again. Also as a tool of the local agent (`carry_job`); not for scans | Dec 2026 |
| Cut lists | All panels of one type and color on the pages of a PDF: one number for each size, count and area, as a spreadsheet and a marked copy of the PDF, for one color or all of them. Face size and cut size, with folded edges and waste as given. Sizes and panels are corrected by clicking or by command, and the drawing keeps it. The counted panels go on the drawing with their numbers, get holes there, and become cutting files. How many full sheets to buy, and how the pieces lie on them. A cutting file for every full sheet with its panels laid out, apart from the panels that wait for an answer. Where written and drawn sizes differ | Dec 2026 |
| Notes for the AI | A person marks a panel, object or area and types what should be done; Claude (`tcad`, MCP) or the local agent reads the notes, does them, says what changed or asks on the note | Dec 2026 |
| Comparing versions | Two PDFs or two drawings: a list of what changed with old and new on top of each other, a copy of the PDF with numbered clouds, clouds on the drawing | Dec 2026 |
| Saving | First save and exports without the file window | Dec 2026 |

## Not checked yet

- **No professional has reviewed the wall panel drawings.** They follow published guides and sample sets, but an engineer and the
  panel shop must check every job. The cutting files have not been opened in a cutting shop's software.
- **No panel was ever drilled from copied holes.** The rules come from one real job and from the guides of Trespa and Fundermax; numbers that are our own choice are marked as such in `kernel/holePattern.ts` and `state/panelHoles.ts`.
- **The files for CNC parts were never opened in the program of a real machine, and nothing was ever cut from them.** One was opened in FreeCAD 26.3: right sizes, closed outlines, layer names with their depth, and a tool path around the part at half a cutter's distance.
- **The first check was tried on two real PDFs and on invented ones.** It says nothing where it is not sure, so it misses things. Not tried in the installed Windows app.
- **Cut lists were tried on one real set of sheets and on invented ones.** On the real set all metal panels were found, about 19 of 20 within 1/8" of a list made another way and the others marked as not sure. Of the boards in rows, about 19 of 20 came out within 1/8" too; most others follow the drawn outline where the two readings differ by up to 3/8", or stand where the joints on the sheet are unclear. Where the size of the whole boards measures just between two eighths, the list says so and the true size has to be asked for. Two short strips of boards were missing from the other list, not from this one. No professional has checked either. Not tried in the installed Windows app.
- **Holes added in one run were tried on one real sheet.** There it put them where an earlier job had put them another way, but for one more at a notch. When the holes of each drilled panel were taken away in turn and worked out again, 81 of 86 came back in the same places; the other five have patterns that no other panel shows.
- **Walls drawn on two sheets, and panels without color, were found at every known place of two real sets.** Both are only asked about. A wall is seen as drawn twice only where both sheets have grid lines with names; a detail only where the panel has a number and the copy stands apart from all others; panels without color only where most other panels are drawn as closed outlines.
- **Comparing versions was tried on one real sheet and on invented ones.** Sheets of other offices may write their lines and words in ways that give a longer list. It was not tried in the installed Windows app.
- **DXF files were never opened in AutoCAD itself.** They are checked with ezdxf, and one was looked at in Autodesk's online viewer.
- The local agent drew 3D walls and panel layouts from plain requests in one night of tests; about half passed. What went
  wrong was changed afterwards (sizes in feet and inches, changing a wall's layers, finding what is in the drawing, layouts
  and rooms on top of each other, floor plan checks, panel numbers, small or cut-off sheets). After a second night of tests,
  bathrooms behind bedrooms, doors that hit each other, wall labels and lights on panel joints were changed too. The agent has
  not drawn with those last changes yet.
- The macOS app has only been built by the workflow and nobody has used it on a Mac. Without the owner's Apple Developer
  secrets (listed at the top of `release-macos.yml`) it is signed ad hoc, so a downloaded copy has to be allowed once under
  System Settings > Privacy & Security.

## Not built

Wall panels:

- Folded trim: measuring was tried on one page of one real set in Chrome, not on a scan and not in Safari or Brave. No AI has tried `run_trim_job`. No cutting files, prices or lengths of profile to buy for trim. Inside corners follow our own rule and were not checked against a real job.
- Stiffeners, tolerances, the makers' own profiles, and changing a single panel by hand.
- Wall sections and close-up details of soffits and leaning walls; curved outlines; panels folded from a wall onto the soffit below it.
- Holes for the clips of folded panels are supported in the cutting files when `clipHole` and a fastening layout are provided (`CLIP_HOLE` layer, drill before folding). The side and the size of the inside-corner hole can be chosen in Folded Panel Drawing (`What the shop may tell you`) as well as on the command line. Panels drawn as flat pieces get clip holes from that window too: give their width, and the holes go in the middle of each outer folded edge, at most 24" (600 mm) apart and 2" (50 mm) from each end unless typed otherwise. That is a typed rule, not an engineered fastening.

- Hole dimensions: sloped panels group `y` views by slope angle (within 1°); `x` views stay per-panel so differing plumb skews never project across frames. Curved edges get no point to hold on to.
- Words under new holes on the copy of a PDF: only panel numbers move, and only when a spot on their panel is free of lines, holes and words; sizes and notes stay and are named. Drawings whose panels were read before this need them read again.
- Copying holes: panels at an angle that are neither rectangles nor parallelograms, holes inside symbols, and rails or studs behind the panels, which the program doesn't know. Holes copied onto layout panels (`HOLE_TAG`) are forwarded into the layout's cutting files when exporting.

Leftover pieces and cut sheets:
- Leftover pieces can be carried over from an earlier saved job ZIP in the cut list window (deduplicated by key) or typed by hand (only in a job with one color). Trim by side has a toggle with a box for each edge. The local AI's `run_cut_list_job` accepts both `leftovers` and `alreadyCut`.

Damaged panels cut again:
- Hole-job recuts copy the panel DXF from `Cutting files.zip` preserving its hold/release state. Leftover-piece DXFs are emitted when a recut fits on a known or user-provided leftover; pieces smaller than 12" x 24" are not listed by default (`minLeftover` is configurable in `FullSheetOptions`). No shop has used it yet.

Labels and lists per wall:
- Includes a `4" x 2"` thermal roll-printer label preset (selectable in Cut List dialog and saved job files). No barcodes, none for jobs that add holes to a sheet, and nothing about crates. Weights in cut lists and labels are rough estimates (sheet only), made only where the color's name says aluminum composite or phenolic. The labels have not been tried on a real label sheet.

Cut lists:
- Types in one color are told apart only where the sheet's callouts or codes on panels say which is which, or by the ribs of corrugated sheet; other hatch patterns are not read. Ribs are told from joints only where the joints are drawn with a line width and the ribs as hairlines in groups of three or more; boards and much larger panels are pointed out, with the areas of each. Panels that a band covers by more than about 1 1/2" count with the part that shows, and are marked. What lies under labels is only read exactly where the PDF paints the walls as shapes, not where a picture colors them. An area drawn on two sheets is not found by itself, only pointed out in general. Folded edges and waste count only as far as they are given: bends, folded edges inside notches and spare panels are not worked out. Full sheets are laid out in rows from edge to edge, one sheet size at a time; nested inner-before-outer cut order is checked and reported per sheet in `READ ME FIRST.txt`, and layouts can't be changed by hand. Released panels can be cut from leftover pieces typed by hand or carried from a saved job (same type and color, with room for the cutter), and the panels of full sheets marked as already cut are left off the next ones; cutting files still have no tabs. Panel layouts made in the app have no files for full sheets. Cutting files fold edges once or twice, by 90 degrees and always inward; an edge in a notch or a window folds only once, and other ways to make a corner are only in layouts, and what a fold takes off can be given in the window, by command, or by the local AI. One drawing holds one color, or several with other prefixes, and several pages have no PDF behind them. Numbers follow the pages that were counted, so count the same ones again. Panel numbers start again for every color, so in a job with several colors each has its own folder of cutting files and its own drawing, and leftover pieces typed by hand are not taken. The tools of the local agent were not tried with a model yet.
- Edge profile and fasteners: shared profiles (`profile: "shared"`) count shared joints once from panel layout geometry (lengths to buy are packed from one piece per panel edge, less what the neighbor covers), `--notches out` excludes notch/slanted edges, and `cornerPieces` reports corner trim counts. Hole jobs now have hardware parity with cut lists (including CLI forwarding). The local agent's `run_cut_list_job` accepts hardware rules and site measurements.
- Sheets to buy: supports a uniform trim or one by side (`--margin "1/4in, top=1/2in"`; left and right are the short ends of the sheet) in the window and on the command line. The job asks for it and names the numbers of sheets, tried in steps of 1/8" up to 1" (5 mm up to 25 mm), with the other rules as they are. The cut list window alone says that it is open and how much room the layouts have.

Comparing versions:

- Scans are compared as pictures only, turned pages and a PDF against a DXF not at all, and line thickness not by itself. In drawings with very small units a moved part can be listed as gone and new instead of moved. Also as a tool of the local agent (`compare_versions`).

CNC parts:

- Tool paths. Room in inside corners (dogbones, T-bones) was checked by calculation, not by cutting. It leaves corners with a curved side alone, and doesn't add play between parts. The depth of a layer stands only in its name in the file. Words are left out: they can't be turned into outlines.
- Parts on sheets: every part gets the same number of copies, parts turn by quarters only, and the sheets can't be changed by hand. The arrangement is a good one, not proven to be the best. Also as a tool of the local agent (`export_cut_sheets`).
- Notches cut before December 25 keep their short lines instead of arcs. Whole round holes from then do become circles in the file.

Floor plans:

- Automatic dimensions cover the outside only: not inner doors and walls that don't reach an outside wall, courtyards, slanted walls or buildings turned on the sheet.
- Sliding, bifold and garage doors get no hand in the door schedule. Double swing doors report `LH/RH` (or `LHR/RHR` when swinging outward) and pocket doors report `PKT L` / `PKT R`.
- In the app, door and window schedules and the numbers on the plan follow a change to a wall or its openings in the same undo step (`refreshSchedulesOps` in `useDocumentStore.commit`), not on the command line; a locked or hand-edited table is left alone and `check` flags it. Optional `ROUGH OPENING` and `HARDWARE` columns appear in the schedule table when populated in the dialog; fire rating and glass values still go in remarks. Doors and windows from another program's DXF are plain blocks, so they aren't listed. Room-based door numbering (`doors: "room"`) numbers doors as `101A`, `101B`, ... from room numbers or sequential 101+ room IDs.

Roof plans:

- Only over buildings with level and upright walls that aren't turned on the drawing. One slope and one wall height for the whole house (gable, hip, flat, or shed with configurable `high` side); porches can have their own. No dormers and no mixed gable and hip ends.
- Gutters, downspouts, vents and skylights are drawn by hand, and so are notes such as the kind of shingles.

Outside views:

- Made from the floor plan and the roof plan, so they share the limits of the roof plan. One floor, level ground, one kind of siding for the whole house, steps and railings by hand. Porch posts are 140 mm square and stand at the corners only.
- They don't change by themselves when the plan does: `check` says so, and calling the command again draws them anew.
- Not tried with the local AI model yet.

Building sections:

- They share the limits of the roof plan: one floor, level ground. The floor is a concrete slab on the ground with footings under the outside walls only; no crawl space or basement, and none under bearing walls inside.
- The cut is one straight line. Walls and roof are drawn as solid shapes, without studs, sheathing or trusses. Sizes that weren't given are usual ones and named as assumed; nobody has calculated them.
- They don't change by themselves when the plan does: `check` says so, and calling the command again draws them anew.
- Not tried with the local AI model yet.

Wall sections of houses:

- Wood-framed walls on a concrete slab with a footing all around, under an eave or a flat roof. No gable walls, crawl spaces, basements, upper floors, masonry or log walls, and no jamb detail.
- Studs, bolts, insulation values, slab, footing, gutter and trims are usual sizes from guides of building departments and the residential code. The program doesn't know the place: frost, snow, wind, earthquakes and the energy code can ask for more. No engineer has checked the drawings.
- The words can't be changed one by one without losing the change when the views are drawn again.
- Not tried with the local AI model yet.

Foundation plans of houses:

- A concrete slab with walls and footings below the outside walls, all at one level. No crawl space, basement, step in the footings or garage floor, and no footings below inside walls that carry something; a note on the plan says so.
- Porches come from the roof plan, with piers at their corners only. Terraces, steps and pipes through the slab are not drawn.
- Only buildings with level and upright walls. Sizes are usual ones; nobody has calculated them.
- Not tried with the local AI model yet.

Roof framing plans of houses:

- The roof only: no floor framing, no wall bracing, no plan of the ceiling joists that tie rafters together.
- Trusses are lines at even distances. Their shape, girders and hip sets come from the truss maker; a hip roof is shown with rafters.
- Headers come from one table of the residential code (2018, roof and ceiling, ground snow up to 30 psf). An upper floor, more snow or other wood is not worked out. Rafters, ridge, hips and valleys get no sizes. Metric sizes are the next larger usual ones.
- Porch beams are sized with the same table, taking the house as the span. Posts stand at porch corners only.
- Openings in the roof for a chimney, skylight or attic hatch are not drawn. Only buildings with level and upright walls.
- Not tried with the local AI model yet.

Dimensions inside rooms:

- Widths and lengths of rooms between drawn wall faces. Doors inside, cabinets and fixtures are not measured, and slanted walls are left out.
- They don't move with the walls. `check` says so, and running it again draws them anew.
- Not tried with the local AI model yet.

Views of inside walls:

- Walls that are square to the page, of rooms with a name. An island and what else stands free in a room is not drawn.
- A counter is a line 17 to 28 inches from its wall, in a room with fixtures or a name such as Kitchen. Each cabinet door is as wide as its neighbor; real cabinet sizes, corner cabinets and hinge sides are not worked out.
- Counters of 36" (vanities 34 1/2"), tile to 84" and the other heights are usual ones and can't be set yet. Finishes stay in the room finish schedule.
- Ceilings are drawn flat, also where a room is open to the roof.
- The mark on the plan is left out where a small room has no clear place, and the program says so.
- Not tried with the local AI model yet.

Window and door types:

- One picture per kind, as simple as in the outside views: no grids between panes, no trim, no hardware, and no sections through frames.
- Sizes are those of the openings on the plan. No rough openings, glass or energy values.
- When windows with one letter have their hinges left and right, one is drawn and the words say so.
- Not tried with the local AI model yet.

Room finish schedules:

- One entry for all walls of a room. A wall that differs goes in the remarks. No codes with a legend, products, colors or finish plan.
- Numbers go in the order one reads the plan, from the top left, on one floor. Door numbers can follow room numbers (`doors: "room"`).
- Usual finishes are chosen by the name of the room, and are a proposal only.
- Not tried with the local AI model yet.

Titles and marks:

- Gridlines aren't tied to the columns or walls they stand on: they don't move along, and two of them drawn in two steps both begin at 1 or A.
- One mark points to one view. The four-way mark for the walls of a room is four single marks.

House plans. One invented house was drawn as a set of 15 sheets on December 25. These parts still have to be drawn by hand, line by line:

- Details of window jambs and wet rooms.
- Built-in symbols with centered text rotated upside down export upright text via a derived DXF block; custom/non-centered symbol text still rotates with its block.

Sheets, text and revisions:

- Changing a layer's scale under a panel layout or a table makes its words lie over each other until it is drawn again, and
  the list may then still lie on the notes. The local agent is not allowed to; the app (`LayersPalette`) and `tcad` (`layer.set`) now warn.
- Only words can be typed on a sheet: no lines, tables or clouds.
- Notes for the AI lie on the drawing, not on a sheet, in the cut list window or on several PDF pages at once. No test with a real model so far.
- Revision clouds don't follow objects that move later, and can't be reshaped.
- Changing the paper or the scale re-checks whether the full title block has room and posts a warning when it overlaps the drawing.
- Turning or cropping the page behind the drawing.
- A PDF page imported as a drawing has its dimensions as lines and texts, not live dimensions, and no hatch patterns, pictures or original fonts. Scans can't be imported.
- Reading panels from a scan, panels that stand at an angle to the page, and several pages of a PDF into one drawing.
- Moving or changing what is already in a PDF, and drawing on several pages of one PDF at once.

Files:

- DWG (convert to DXF first), binary DXF.
- From a DXF, not shown: multilines, 3D solids and meshes, arc dimensions, PDF underlays that aren't clipped. They stay in the kept file.
- Linked drawings (xrefs), and comparing two versions in the program.

Local agent (Agent Bridge). Wall sections, fastening layouts, cutting files, Excel lists, revisions, words on sheets, model-space text wrapping (`add_shapes` `text.width`), find and replace, and placing/adjusting a base64 picture underlay (`edit_underlay`) are now exposed as Agent Bridge tools. Uploading a brand-new PDF underlay file by path remains CLI/app-only (but `read_panels` puts the page it reads behind the drawing), as does saving onto a copy of the PDF.
A sheet whose middle lies away from the middle of the drawing, at a scale that can't show all of it, counts as meant for a part: it only gets a warning. So does a scale set with `edit_viewports`.

Drafting:

- The room check goes by English room names.
- Built-in symbol text rotates upright in DXF export when a symbol is turned upside down; custom DXF blocks still turn as drawn.
- Symbols with labels to fill in or sizes to adjust; hiding or isolating objects; saved layer states.
- One-shot modifier keys in the middle of a command.

## Left as it is, on purpose

- An object's ruler is its layer's scale. One shared model space is deliberate: snaps and intersections work across layers.
  Per-object magnification is not planned.
- A fillet of two arcs is the minor arc. A tangent touch between two curves (a double root) can still be missed.
- Trim, split and offset of splines, and offset of ellipses, follow the curve with an interpolated spline, not an exact NURBS split.
- Extend works on lines, arcs and open polylines that end in a straight piece.
- Offset, trim, fillet and vertex editing of a shape with holes work on its outline only.
- The menu bar stays inside the window, so a native macOS menu doesn't fire the same shortcuts twice.
- A few keys differ from the classic programs because the browser owns them (view source, address bar, reload, tab switching).
  The shortcut panel lists the keys that are bound.
- 3D views are flat pictures with a recipe. Full 3D modelling, point clouds, maps and cloud sharing are not planned.

## Things to know when working on it

- llama.cpp keeps a tool schema's property order in its grammar, so `add_shapes` has one schema per kind with the required
  fields right after `kind`. A test guards it.
- Windows load when they are opened (`components/lazyWindow.tsx`), and `loadAhead` fetches them shortly after the start, so a tab that is still open after an update can save. Import `state/fileCommands` and `agent/tools` with `import()` in code that runs at the start.
- `bun test` can wait on a question when it has a terminal: run it with `</dev/null` in scripts.
- `bun run tauri build` makes installers for the system it runs on; on Windows they are unsigned. There are no plans to publish a Windows installer.
- Soffits are drawn as a reflected plan, while their flat patterns and cutting files show the finished face. So those are
  mirrored on purpose.
