# TemariCad Complete User Guide

## Start Here

TemariCad does two kinds of work, and you can learn either one without the other.

| You want to | Start with |
| :--- | :--- |
| Count the panels on a PDF of an elevation and make the files for the shop | **File ▸ Panel Job…**. Nothing has to be drawn. Follow **Tutorial 1** under **Quick Tutorials**. |
| Draw something: a part, a floor plan, a house, a wall of panels | **Getting Started**, then **Tutorial 2** (a room) or **Tutorial 3** (a part). |

### Things to Know First
- **Nothing is lost by trying.** `Ctrl+Z` takes back the last step, as often as you like, and `Ctrl+Shift+Z` brings it back. `Esc` gets you out of whatever tool you are in.
- **Save often.** `Ctrl+S` saves a drawing. A panel job is saved separately, with **Save Whole Job…** in its window.
- **On a Mac**, press `⌘` wherever this guide says `Ctrl`, and `⌥` (Option) where it says `Alt`. `F1` is usually `fn+F1`, or use the `Guide` menu. A right-click is a two-finger click.
- **Finding things**: type in the search box of this guide. `Ctrl+/` lists every shortcut. The line with the coordinates at the bottom says what the active tool wants next.
- **Getting your bearings**: `F` shows the whole drawing. Do this whenever you are lost.

### In a Browser or Installed
- The **browser version** needs nothing installed, and your files stay on your computer. Exports and saved jobs arrive in your downloads. It keeps no saved jobs for you, so keep the ZIP files. When it offers to restore a drawing that wasn't saved, **Restore** brings it back and **Cancel** throws that copy away.
- **Brave**: turn Shields off for the TemariCad page. Shields can change what a page reads back from a picture, which might change what is found on a PDF. This hasn't been tested in Brave.
- The **installed app** also saves straight to `Documents\TemariCAD`, opens `.tcad` files with a double-click and has the **Agent** panel for an AI on your own computer.

### When an AI Helps You
An AI can run panel jobs for you with the `tcad` command. Give it this address to read first: `solopass.github.io/temaricad/ai-panel-jobs.md`. It can also work from notes you put on a drawing (see **Notes for the AI**). You still decide every answer, correct what is wrong and release each panel.

---

## Getting Started

### Workspace Overview
TemariCad is a precision 2D CAD program modeled on classic Macintosh drafting workstations, with smart walls, dimensions that follow what they measure, wall panel shop drawings, drawing sets, and DXF, PDF and SVG files.

- **Menu Bar (top)**: `File`, `Edit`, `View`, `Arrange`, `Layout`, `Window`, and `Guide`.
- **Methods Bar**: Context-sensitive bar below the menu bar showing the active tool's **Methods** (how clicks construct the shape) and live parameters (wall thickness, corner radius, polygon sides, fillet radius, etc.).
- **Tools Palette (left)**: 2-column tool grid. Press and hold (or **right-click**) any tool with a corner triangle to pop out its Methods, or press the tool's letter key again to cycle Methods.
- **Modifiers Palette (top-right)**: Toggle point snaps (`END`, `MID`, `CEN`, `QUAD`, `INT`, `APP`, `PERP`, `TAN`, `ON`), `ALIGN` guides, `ANG` angle lock, and `GRID` snap, plus Grid spacing and Angle step fields.
- **Layers & Attributes Palettes**: Manage layers, per-layer print scales, pen weights, dash styles, colours, hatch fills, and line endings.
- **Layout Tabs (bottom)**: `Model` is the drawing itself; every other tab is a sheet of paper that shows it. See **Sheets, Sets & Revisions**.
- **Command Line (bottom)**: Type a command (`LINE`, `MOVE`, `TRIM`, or short forms such as `L`, `M`, `TR`) or a point: `100,50`, `@10,20` from the last point, `@50<45` as length and angle. `Enter` or `Space` runs it, and the up arrow brings back what you typed. The commands of `tcad` work here too, such as `room.check`.
- **Coordinates HUD (bottom)**: Live `X`, `Y`, `ΔX`, `ΔY`, `Length`, `Angle`, snap badge, zoom percentage (`100%` = true paper size), and tool prompts.

### Starting a Drawing
- `File ▸ New` (`Ctrl+N`) starts an empty architectural sheet. `File ▸ New from Template…` (`Alt+Shift+N`) also has a metric sheet and a one-room plan.
- **Units** are chosen in the `Layout` menu: feet and inches, decimal inches or feet, millimetres, centimetres or metres. A number typed without a unit is in these.
- The last few drawings are in the `File` menu as **Recent**.

### Navigating the Canvas
- **Zoom**: Mouse wheel or `Ctrl+Pinch` zooms centred on the cursor. Use `Ctrl++` / `Ctrl+-`, `F` (**Fit to Drawing**), `Shift+F` (**Fit Page**), `Alt+F` (**Zoom to Selection**), `Alt+Z` (**Zoom Window**), or `Alt+Left` (**Previous View**).
- **Pan**: Hold `Space` and drag, middle-mouse drag, or two-finger trackpad slide.
- **Views**: `View ▸ Save Current View…` keeps a place under a name; the `View` menu goes back to it, and **Delete View** forgets it.
- **What you see**: `View ▸ Show Grid` (`Alt+G`) and `View ▸ Show Line Weights` (`Alt+W`) switch the grid and the true pen widths on and off.
- **Palettes** are switched on and off in the `Window` menu. **Reset Palettes** puts them back where they were, if one got lost.

### Precision Input (Tab-to-Type)
While any drawing or editing tool is active:
1. Move the cursor in the direction you want, or start a line/wall/rect.
2. Press `Tab` to jump into the **Coordinates HUD** fields (`Length` when a base point is active, otherwise `X`).
3. Type any unit expression—such as `12'-4 3/8"`, `24 + 3/16`, `1.5m - 20cm`, or `45°`—and press `Enter` to place the exact point.
4. Press `Esc` in a HUD field to clear the typed override and return to the canvas.

> **Tip:** Hold `Shift` while drawing to temporarily lock to 45° increments without turning on `ANG`.

---

## Drawing Tools

Press a tool's letter key to select it; press the **same key again** to cycle through its Methods.

| Tool | Key | Methods & Usage |
| :--- | :--- | :--- |
| **Selection** | `V` | **Pick / Marquee** (drag Left→Right to select enclosed only; Right→Left for crossing), **Lasso**, **Polygon**. `Shift+Click` toggles selection. Drag any blue grip handle to reshape. Use **Filter** in the Methods bar to restrict `Select All` (`Ctrl+A`) to one entity kind. |
| **Single Line** | `L` | **Two Point**, **Continuous** (press `C` to close loop, `Backspace` to undo last vertex, `Enter`/right-click to finish), **Polar** (length + angle), **Orthogonal** (horizontal or vertical only). |
| **Double Line** | `D` | **Center**, **Left**, or **Right** justified parallel lines with custom **Width** and optional **End caps**. |
| **Rectangle** | `R` | **Corner-Corner**, **Center-Corner**, **3-Point Rotated**, rounded corners (any of them takes the **Corner radius** in the Methods bar). |
| **Circle** | `C` | **Center-Radius**, **2-Point Diameter**, **3-Point**, **Tangent-Tangent-Radius (TTR)** (pick two lines/arcs/circles + set radius). |
| **Arc** | `A` | **Center-Start-End**, **3-Point**, **Start-End-Radius**, **Tangent to Entity** (starts tangent to an existing curve). |
| **Ellipse** | `E` | **Bounding Box**, **Center + Axes** (rotated). |
| **Regular Polygon** | `G` | **Vertices** (any closed shape, corner by corner), **Center-Vertex** (inscribed), **Center-Side** (circumscribed), **Edge**; 3–64 sides. |
| **Curve** | `S` | **Through Points** (passes through every clicked point), **Control Points** (clamped B-spline), **Freehand** (press-drag-release with automatic RDP smoothing). |
| **Graphic Guide** | `U` | Infinite construction lines (never printed/plotted): **Horizontal**, **Vertical**, **Angled**, **Through Two Points**, **Perpendicular**, **Parallel**. |

---

## Editing & Booleans

### Moving, Copying & Stretching
- **Modify (`P`)**: Select objects first. **Move** and **Copy** go from a base point to a new one (Copy places one after another until `Enter`), **Mirror** takes a mirror line, and **Stretch** moves only the corners inside a window.
- **Lengthen (`2`)**: Click the end of a line, arc or open curve to change its length by an amount (**Delta**), a **Percent**, to a **Total**, or by dragging (**Dynamic**).
- **Join (`Alt+Shift+J`)**: Makes one polyline of lines that meet end to end.
- **Select Similar (`Alt+Shift+A`)**: Selects every object of the same kind on the same layer as what is selected.

### Geometry Editing Tools
- **Trim (`T`)**: Hover over any segment between intersections to preview the cut piece in highlight, then click to remove it. Works on lines, arcs, circles, rectangles, polygons, polylines, ellipses, and splines.
- **Extend (`X`)**: Click near the end of a line, an arc, or an open polyline that ends in a straight piece to extend it to the nearest crossing boundary.
- **Split (`K`)**: Click any point on an entity (with full snapping) to split it into two separate entities.
- **Offset (`O`)**: Pick an object and click the side to offset. Set **Distance** in the Methods bar (`0` = offset through the picked point).
- **Fillet (`I`)**: Click two lines, arcs, or circles to round their corner with **Radius** (`0` creates a sharp corner). Choose **Trim Both / First / None** in the Methods bar.
- **Chamfer (`H`)**: Bevel a corner using **Distance × Distance** or **Distance + Angle**.

### Boolean Operations (`Arrange` Menu)
Select two or more closed shapes (rectangles, circles, polygons, ellipses, or closed polylines) and choose:
- **Union**: Merges all selected shapes into their combined outer boundary.
- **Subtract (First − Rest)**: Cuts the second and subsequent selected shapes out of the **first** selected shape. A shape inside the first one leaves a real hole. Round holes and rounded corners stay true circles and arcs.
- **Intersect**: Keeps only the overlapping area shared by all selected shapes.

### Transform, Arrange & Organize
- **Cut, Copy, Paste and Clear**: `Ctrl+X`, `Ctrl+C`, `Ctrl+V` and `Delete`. A right-click on the drawing has the commands that fit what is selected. The arrow keys nudge the selection; hold `Shift` for ten times as far.
- **Duplicate (`Ctrl+D`)**, **Step and Repeat (`Ctrl+Alt+D`)**, **Polar Array (`Ctrl+Alt+P`)**: Create linear or circular pattern copies.
- **Rotate (`Ctrl+Alt+R`)**, **Scale (`Ctrl+Alt+S`)**, **Flip Horizontal (`Alt+H`)**, **Flip Vertical (`Alt+V`)**.
- **Align**: Align Left/Right/Top/Bottom (`Ctrl+Alt+Arrows`), Horizontal Centers (`Ctrl+Alt+H`), Vertical Centers (`Ctrl+Alt+J`).
- **Grouping & Locking**: `Group` (`Ctrl+G`), `Ungroup` (`Ctrl+Shift+G`), `Lock` (`Ctrl+Shift+K`), `Unlock` (`Ctrl+Alt+K`), `Bring to Front` (`Ctrl+Shift+]`), `Send to Back` (`Ctrl+Shift+[`).

---

## Walls & Symbols

### Smart Walls (`W`)
- Draw walls using **Center**, **Left face**, or **Right face** justification and set **Thickness** in the Methods bar.
- **Auto-Healing Junctions**: Walls automatically clean up **L corners**, **T joins**, **X crossings**, and **3+ wall mitres**.
- **Opening Method**: Switch the Wall tool to **Opening** to punch a clean framed opening into any wall.
- **Clean Up Tool (`B`)**:
  - **Open T**: Click the wall that should run into the joint, then the wall it meets. Its end is pulled onto the other wall, so that the joint cleans up.
  - **Break**: Click a wall, then the one that crosses it, to open the first where they cross.

### Symbols & Openings (`Y`)
- **Built-in Starter Library**: Open `Window ▸ Symbols` (`Alt+4`) for doors (single, double, sliding, pocket, bifold and overhead garage doors), a window, bathroom, kitchen and laundry fixtures, a bed, electrical symbols (outlets, switches, lights, fans, alarms, the panel), a north arrow and a section mark.
- **Dropping Doors/Windows on Walls**: Placing a door or window symbol onto a wall automatically inserts a wall opening sized to the symbol. Click side sets the swing; nearer end sets the hinge. A pocket door slides into the wall on its hinge side.
- **Wall Styles**: Select walls and choose `Arrange ▸ Wall Style: …` (stud wall, insulated exterior, double cavity masonry, brick and block cavity). The wall's thickness becomes the sum of its layers, and layer boundaries and hatches draw on screen, in plots and in DXF export. CLI/MCP: `wall.styles`, `wall.style` (built-in or custom layers).
- **Plain Wall**: `Arrange ▸ Wall Style: Plain Wall` takes the layers off again.
- **Opening Grips**: Select a wall with openings to drag the **centre** (slide along wall), **jamb** (resize width), or **swing** grip. Press `Alt+Shift+S` to flip the door swing.
- **Custom Symbols**: Select objects and run `Arrange ▸ Make Symbol` (`Ctrl+Shift+Y`). Export/import `.tcsym` symbol libraries from the Symbols palette.
- **Edit Symbol in Place**: Double-click a symbol (or press `Alt+Shift+E`) to edit its geometry directly—every instance updates live in the same undo step. Press `Alt+Shift+E` again to exit.
- **Explode Symbol** (`Arrange` menu) turns a symbol back into its lines, when one of them has to differ from the others.

---

## 3D Views & Tables

A 3D view here is a flat picture that knows what it is made of. It can be changed and drawn again, but it isn't a model you can walk through.

- **3D Views**: `Arrange ▸ New 3D View…` draws boxes, cylinders and shapes as a 3D-looking picture, isometric or in perspective. Give each piece its real size, colour, material and layer, and drag the picture to walk around it. What hides what is worked out for you. **Double-click** a 3D view to change its pieces or its viewpoint later; it is redrawn where it stands. CLI/MCP: `draw.solids`, `solids.info`, `solids.edit`.
- **3D Walls**: `Arrange ▸ New 3D Wall…` draws a wall as on shop drawings, with its layers cut back one behind the other. Start from aluminum composite, phenolic, corrugated or screenwall panels, then change the list of layers from outside to inside: thickness, material, studs and girts with their spacing. Everything behind a layer moves along when its thickness changes. **Save…** keeps a wall for other drawings. Double-click a wall to change it. On a sheet at a small scale such as 1/4" = 1'-0" a new wall is drawn enlarged, like a detail, so its layers and notes can be read; the dimensions still show the real sizes.
- **Callouts and dimensions on 3D views**: a new 3D wall gets a callout with its thickness for every layer, air gaps too, and dimensions of the thick ones, and they follow when you change the wall. Each layer's **Callout** box holds its words; write `{thickness}` where the thickness goes. For other sizes use the Dimension tool's **3D View** method: click a named part, then click beside, below or along the depth of the view. The number is the real size, not the slanted one. CLI/MCP: `draw.callout`, `draw.dim3d`, `wall3d.notes`.
- **Tables and spec blocks**: **Arrange ▸ Table…** makes text in columns: a spec block with labels on the left and values on the right, numbered notes, or a sheet index with lines. Long text wraps in its column and pushes the next rows down. Cells copied from a spreadsheet can be pasted straight in. Double-click a selected table to change it. CLI/MCP: `draw.table`, `table.info`, `table.edit`.

---

## House Plans & Blueprints

Draw the floor plan once, and TemariCad works out the other drawings from it. They are for a house of one floor. Sizes that aren't on your plan are usual ones for a small wood-framed house: an engineer or the building department has to confirm them, and no professional has reviewed these drawings.

### The Order That Works
1. **Walls**: draw them with the Wall tool (`W`), and put doors and windows in with the Symbols palette.
2. **Rooms and fixtures**: name every room with **Room Tag** (Text tool), place sinks, toilets and the range from the Symbols palette, and draw counters as lines about 24" from their walls.
3. **Sizes**: **Dimension Floor Plan** and **Dimension Rooms**.
4. **Lists**: **Door and Window Schedule…**, **Window Types** and **Room Finish Schedule…**.
5. **Roof Plan…**. The next drawings need it.
6. **Outside Views…**, **Building Section…**, **Wall Section…**.
7. **Foundation Plan…**, **Roof Framing Plan…** and **Inside Walls**.
8. **Sheets**: put each drawing on a layout of its own (see **Sheets, Sets & Revisions**) and print them all as one PDF.

All of these are in the `Arrange` menu. A menu item is gray until the drawing has what it needs. After you change the plan, choose the item again: it redraws in its place. Move views and add your own notes outside the drawings the program made, or a redraw may replace them.

### The Floor Plan
- **Dimension Floor Plan**: `Arrange ▸ Dimension Floor Plan` dimensions the outside of a plan made of walls in one step, the way architects do. Next to the building is a string to the doors and windows, then one to the inner walls and the corners where the outside steps back, and on the left and below the whole length and width. In feet and inches doors and windows are measured to their middle, in metric drawings to both edges (`draw.planDims --openings center|edges` chooses). Sizes go to the faces of the walls as they are drawn. The dimensions follow a window you drag; after bigger changes choose it again, and it replaces its own dimensions and leaves yours. Select walls first to dimension only their building. Doors inside, windows around a courtyard and slanted walls are left for you.
- **Dimension Rooms**: the width and the length of every room between the faces of its walls, on lines that keep clear of names, doors and furniture. A size between the same two walls is given once. Select walls first for one building only. Doors inside aren't measured. The dimensions don't follow the walls when you move them, so choose it again after a change. CLI/MCP: `draw.roomDims`.
- **Door and Window Schedule**: `Arrange ▸ Door and Window Schedule…` numbers the doors and windows of a floor plan and draws the tables that list them, as on house plans. Every door gets a number in a circle; windows of the same size and type share a letter in a hexagon, without I and O, which read as 1 and 0. Widths, the rooms a door joins and its hand come from the plan. Heights, how high a window starts above the floor, types such as CASEMENT and remarks don't show on a plan, so type them in the window; **Fill Empty Heights with Usual Ones** offers the common sizes, to be checked against what is really ordered. **Hand** is seen from outside, or from the side an inside door is pushed: LH has its hinges at the left, RH at the right, and an R behind it means the door opens towards somebody outside. Once a drawing has a schedule, a change to a wall or its doors and windows brings the numbers and tables up to date by itself, as one step to undo. Where that can't be done, as with a locked schedule, open the window again and press **OK**: every door and window keeps its number, and numbers you moved to a free place stay there. Double-click a schedule to open the same window. Same as `draw.schedule`.
- **Window Types** and **Door and Window Types**: draws every kind of window (and door) once, as seen from outside, with its letter, width, height, how it opens, the sill height and how many there are. Make the schedule first: it gives the letters and heights. CLI/MCP: `draw.openingTypes`.
- **Room Finish Schedule…**: a table of the named rooms with floor, base, walls, ceiling, ceiling height and remarks. A plan doesn't show these, so type them. **Fill Empty Places with Usual Finishes** proposes them by the name of the room, and **Number the rooms** puts 101, 102 and on under the names. CLI/MCP: `draw.roomSchedule`.

### The Roof and Outside
- **Roof Plan**: `Arrange ▸ Roof Plan…` draws the roof over the walls of a floor plan, seen from above, at the right of the drawing. Choose **Gable** (two slopes, wings run into the main ridge), **Hip** (slopes to every side) or **Flat**, the slope, the wall height and how far the roof goes past the walls. Usual sizes for a house are filled in; check them. Ridges are heavy lines, hips and valleys lighter ones, the walls below are dashed, and arrows point downhill. For a porch, draw a rectangle around its posts that touches the house, select it, and open the window. Open it again after a change: it redraws the roof in its place. It needs a building with level and upright walls. `draw.roof` on the command line can also give every porch its own slope and height, and returns surfaces and lengths along the slopes for ordering.
- **Outside Views**: `Arrange ▸ Outside Views…` draws all four sides of the building at the right of the drawing. It takes the walls, doors and windows from the floor plan, and the roof, the wall height and the porches from the roof plan, so make that one first; the window offers to. Choose what the walls and the roof are covered with and how far the ground lies below the floor. Doors and windows look the way they do in the schedule: a CASEMENT window gets dashed lines that meet at its hinges, SLIDING ones two panes, OVERHEAD doors four panels. Heights that the schedule doesn't have yet are drawn with a usual size. Every view gets the heights at its left, the slope of the roof, and a title by the compass: north is up on the page unless you turned a north arrow. After a change to the plan, open the window again: the views are drawn anew in their places, so things that you added inside their groups are lost. Draw notes on their own.

### Cuts Through the House
- **Building Section…**: cuts the whole house from the footings to the roof and marks the cut on the plan. Choose which way you look, where the cut is (leave it empty for a good place), how deep the footings go and whether rooms are open up to the roof. 0 for the footings leaves the foundation out. CLI/MCP: `draw.section`.
- **Wall Section…**: one outside wall that carries the roof, at a large scale with every layer named. **Draw the details too** adds the slab edge and the eave, and the window sill and head where the cut goes through a window, twice as large. CLI/MCP: `draw.wallSection`.

### Structure and Inside
- **Foundation Plan…**: footings, concrete walls, the slab with its joints, porch piers, sizes and notes, for a slab on the ground. Porches come from the roof plan. How deep footings go depends on the frost where the house stands. CLI/MCP: `draw.foundation`.
- **Roof Framing Plan…**: trusses or rafters over the walls, porch beams, and a header over every door and window with a table of their sizes. It doesn't size rafters, ridges or hips. CLI/MCP: `draw.framing`.
- **Inside Walls**: views of the walls of kitchens, baths and laundries, with counters, cabinets, sinks, appliances, tile and mirrors. Select room names first to draw those rooms instead. Heights are usual ones, and the wall cabinets are a proposal. CLI/MCP: `draw.interiors`.

---

## Wall Panel Shop Drawings

> **These drawings are proposals.** No professional has reviewed them. The usual sizes and habits come from published guides, but a project engineer and the panel shop must check every job before anything is ordered, cut or built. What an engineer decides is marked with a star.

### Panel Layout
1. Choose `Arrange ▸ Panel Layout…`. To use a wall you have drawn flat, select its outline with its windows and doors first.
2. Set the size of the wall, the panel size, the **Kind of panel** (aluminum composite, phenolic boards, or other) and the windows and doors.
3. Press **OK**. TemariCad divides the wall, cuts the panels at the edges and around openings, numbers them, and adds dimensions, notes and a table of sizes. It lands on the sheet, clear of the title block; in an empty drawing the paper grows or the scale gets smaller until all of it fits.

- **Change it**: Double-click a selected layout, or choose `Arrange ▸ Change Panel Layout…`. The numbers, the table and all the drawings below follow. A layout with a panel moved or changed by hand can't be drawn again, and the program says so.
- **Joints**: **Around openings** and **Across**/**Up** say whether joints line up with the windows. **First columns** and **First rows** take your own sizes.
- **Ends of the wall**: **Left end** and **Right end** say whether the panels stop there, fold around the corner in one piece, are covered by the next wall's panels, or meet an inside corner.
- **Gridlines and Floors**: A name, a colon and a distance, with commas between them, such as `1: 2', 2: 26'`.
- **Slopes and overhangs**: **Top of wall** takes a gable or a stepped top as places with their heights, such as `0: 10', 20': 16', 40': 10'`. **Leans, degrees** is for a leaning wall. **Panels on** a soffit lays out the underside of an overhang, lying the way the floor plan does.
- **Measured on site**: Tick it only when the wall has been measured. Without it, the cutting files say not to cut yet.
- **Numbers**: They shrink to fit a low panel and stand sideways only in a panel that is higher than wide. Sizes under the number are left out where they would be too small to read; the table has them. Where a gridline or floor would run through a number, it stands beside the line. In a strip too thin for a number that can be read, the number stands beside the panel, with a line to a dot on it. Where many such strips lie side by side there is no room for that, and the numbers stay small; a larger scale helps.
- **Dimensions**: In a metric drawing they are bare millimetres (`12000`), and a note says so.
- **When the wall grows**: The panel list, details and flat patterns beside it move out of its way. A list you put on the wall yourself stays there.
- **Sheets to order**: The window and the notes say how many sheets the panels take, keeping the direction of the finish. Order spares as well.

### Drawings That Go with a Layout
Select the layout and choose from the `Arrange` menu. Those without room on the sheet get a tab of their own, and all of them follow the layout. With nothing selected, Panel Details draws a set that belongs to no layout; the others use the only layout there is.

| Menu | What it draws |
| :--- | :--- |
| **Panel Details…** | Close-ups of how the panels meet and attach: joints, bottom and top, corners, windows, doors, and composite next to phenolic. You choose which ones, lettered A to M, and the layout gets those letters in circles. |
| **Wall Sections** | The whole wall cut from the ground to the coping, through a window, a door and the solid wall, with heights and layers. |
| **Fastening Layout** | A proposal for girts and clips (composite) or rails and rivets (phenolic), with counts and drill patterns. An engineer decides the spacing. |
| **Panel Flat Patterns** | The panels before folding: outline, cut corners, fold lines and router sizes. |

Panel Details and Wall Sections are for upright walls only, not for soffits or leaning walls.

The notice above also applies to jobs read from a PDF: see **Panel Jobs from a PDF**.

---

## Panel Jobs from a PDF

> **Check everything before it is cut.** No professional has reviewed how TemariCad reads a sheet or what it writes for the shop. Compare the panels with the sheets, have an engineer agree to holes and fasteners, and let the shop cut and fold one test panel from scrap first.

**File ▸ Panel Job…** does a whole job step by step, and is the place to start. The other windows below each do one part of it, for when you need only that. They are in the `Arrange` menu.

### Panels from a PDF (`Arrange ▸ Panels from PDF…`)
Reads the panels and their holes straight from a sheet, so that nobody has to trace them: every panel becomes a closed outline with its number, every hole a circle as wide as the sheet says, all at true size.

1. Choose the PDF and the page. If a PDF already lies behind the drawing, that one is read. The window shows on the page what was found: green panels are clear, red ones have something to look at.
2. Read **Not sure about**. **Show** goes to the place. If a hole size is wrong or missing, type it in.
3. Press **Put in Drawing**. The page goes behind the drawing, the panels on top of it, and the list of open points stays at the side. **Undo** takes all of it away again.

- **Sizes**: Lines on a printed sheet are a little rounded, so the sizes come from the written dimensions, and those are compared with the lines. Where the two disagree you are told, with both numbers. Where no dimension could be read, the lines are used, and that is told too.
- **Holes**: Sheets draw holes larger than they are. The real width comes from the legend or a note on the page. If there is none, the drawn width is used, and you are asked to check it. A hole whose width can't be known is drawn tiny and in red.
- **Wrong things taken for panels**: Say how the numbers begin, such as `M-`, in **Panel numbers begin with**.
- **Not possible**: A scan or a photo has no lines to read, and the window says so. A panel whose outline has a gap may be missed; its number is then in the list.
- Afterwards **Panel Holes** copies, dimensions and checks holes, and **Save onto Copy of PDF** adds your new holes and their dimensions to the sheet. New holes get dots as wide as those the sheet has, because at true size they would be too small to see. A panel number that stands where a new hole goes moves a little on the copy, to a free spot on the same panel, and the message after saving names it. Any other word under a new hole stays where it is, because its place may mean something: the message names those too, so look at them.
- **Before anyone cuts or drills**: Compare the panels with the sheet, above all those in the list. No professional has reviewed this reading. CLI/MCP: `panels.read`.

### First Check of a PDF (`Arrange ▸ First Check of a PDF…`)
Run this first when you get a new set of sheets. It says what to know before you count or cut anything, and writes the questions for whoever gave you the job.

1. Choose the PDF.
2. Paste what the job giver wrote, such as `Oak panels 48" x 24", start with M-12`, and press **Check Again**. Sizes and panel numbers in it are looked up on the sheets.
3. Click a finding to see its place. A number in a box marks it on the page.
4. Change the questions as you like, press **Copy Questions**, and send them.

- **To ask**: Findings that only the job giver can answer, such as one number on panels of two sizes, a size written differently than it is drawn, or a panel without a fixed hole. Each one is a question in the message. **Also ask the usual questions** adds three that no sheet answers: folded edges, waste and numbers.
- **To know**: Findings that change how you work, such as a sheet that is printed smaller than its scale says, or a wall that goes on on another sheet.
- **What is checked**: The true scale of every sheet; colors that are missing from the color key or look the same in it; one panel number on panels of different sizes; sizes that are written differently than drawn; detail sheets that are not in the PDF; the same part on two sheets; panels drawn over other panels.
- **What it can't see**: Scans, pages whose letters are drawn as lines, and anything it is not sure of. An empty list does not mean that the sheets are right.
- **Save Marked PDF** saves a copy with the places marked. Your PDF stays as it is. CLI: `tcad firstcheck sheets.pdf --asked "..." --out checked.pdf`.

### Panel Job (`File ▸ Panel Job…`)
A whole job in one window, from the PDF of a panel sheet to the files for the shop. Start here if you have never used TemariCad: nothing has to be drawn first. The row at the top shows the steps. A check mark means done, and otherwise it says what is still open. **Next** goes on, and you can go back to any step.

At the first step you say what the job is: **Cut panels**, **Add holes to panels** for a sheet where some panels have holes and others have none yet, or **Estimate folded trim** for cornices, fascias and soffits. The steps below are those of a job that cuts panels. For the others see **Add Holes to Panels** and **Estimate Folded Trim**.

1. **PDF**: Press **Choose PDF…** and tick the pages that have panels of this job. To go on with an earlier job, press **Open Saved Job…** instead.
2. **Color**: Paste the instructions, if there are any, and choose the panel type and color. Or choose **All colors of the color key** to do them in one job: panel numbers start again at P-1 for each color, so always give the color with the number, and each color gets its own folder of cutting files.
3. **Panels**: Compare the panels with the sheet. Click one to correct its size or leave it out, and go through those marked not sure.
4. **Folds and sheets**: Type what each folded edge adds, the size of a full sheet, and the rest that you know. Never guess: what stays empty becomes a question. Type 0 for "none".
5. **Questions**: Everything the app can't know. **Show** goes to the place on the sheet. If the answer changes a panel, click that panel and correct it first, then tick the question. Amounts can't be ticked: **Fill It In** goes to the field. **Copy Questions** copies the open ones, to send to whoever knows.
6. **Approval**: One PDF to send out before anything is cut. Type your company, the job and who is to approve it (your company and logo are remembered on this computer), then press **Make Approval Set…**. It has a cover with a box to tick and sign, the walls with every panel number and size, the panel list, the folded edges, and the open questions for the approver. Look through it before you send it: what you have to check yourself is listed in the window and never goes into the PDF. **Copy Message** gives a short text to send with it. **Save Whole Job…** puts a copy in the ZIP. 
   - **How the panels attach** is in the set only if you add it. **General details** draws the usual joints, edges, corner and window of composite or phenolic panels, marked "Typical, to be confirmed": they are not your own system, and no engineer has checked them. **Add Your Own Details…** puts pages of your own PDF of details in, one sheet each. With neither, the set says that attachment is not given. **Note** prints a line of your own words about it.
   - **Panels wait until they are approved.** A new job in this window waits: nothing can be released or cut before an approver's answer is recorded. If the job needs no approval, clear **Panels wait until they are approved** in this step. Jobs saved earlier don't wait unless you tick it.
   - **Recording the answer.** When the set comes back, open **Record their answer**: pick the set (its number is on the cover), tick approved, approved with changes, or not approved, and type who answered. You can name only some walls or panels, and add the signed copy, which is kept in the job's ZIP. Only you record an answer: no AI tool can.
   - **Approved with changes.** Type each change and the walls or panels it touches. Those wait until you have made it and press **Change Made**. The rest are free.
   - **An approval is for exactly what was sent.** If a size, fold, shape or count changes afterwards, those panels need approval again, and a STOP line says so. The next set clouds what changed and lists it on the cover. Approval never releases a panel: you still compare and release it in **Files**.
7. **Files**: Orange panels wait for an answer, green ones have no open question, blue ones you have released. Compare a panel with the sheet, then press **Release** beside its number. **Save Whole Job…** makes one ZIP with the cut list, marked PDFs, labels, lists per wall, questions and cutting files. Only what is in a folder `Released by you` may be cut. With several colors, `Cutting files.zip` has a folder for each color, and `Released by you` is inside it. No full sheet has panels of two colors, and every file has the name of its color in front. There is a drawing for each color, such as `Drawing - Oak.tcad`.
8. **Changes**: For later: sizes measured on site, a new version of the PDF, or a damaged panel to cut again.

- **Saving**: The job is only kept when you press **Save Whole Job…**. The window asks before it closes a job that is not saved. In a browser the ZIP goes to your downloads.
- **On a Mac**: Safari may unpack a downloaded ZIP by itself, so you find a folder instead. **Open Job Folder…** goes on with that folder. Nothing in it needs to be packed again.
- **Only holes to add**: The first step has a button to the window for that. There, after **Make Holes**, **Send it out for approval** works the same way: **Make Approval Set…** gives a cover with a box for the approver and one for an engineer, the walls with the new holes, the hole list, each kind of panel with the distances of its holes, and the open questions. Tick **Include approval set** before **Make Holes** to have the PDF saved with the job straight away. A new job waits until the answer is recorded: the cutting files of panels that aren't approved are kept apart. An approval is for the holes as they were sent, so a moved hole needs approval again. An engineer has to agree before anyone drills, whatever the answer.
- Each part is explained in more detail below, under **Cut List from a PDF**. That window has the same parts without the steps.

### Cut List from a PDF (`Arrange ▸ Cut List from PDF…`)
Counts all panels of one type and color on a sheet and makes the list to cut or order from: one number for each size, how many there are, and their area.

1. Choose the PDF. Up to six pages are read at once; in a longer set, go to each page you want and tick **Count this page**.
2. Choose the type and color. The names come from the color key on the sheet. If there is none, click a panel on the page.
3. Look at the panels on the page, first at those with a red outline. Areas have red letters: untick one that should not count, such as the end of a wall that is drawn on two sheets. Click a panel to correct it.
4. Read **To check**. A click on a line goes to the place.
5. **Save Spreadsheet** and **Save Marked PDF** write the two files. The marked PDF is a copy with the same numbers on the panels; your PDF stays as it is.

- **Numbers**: Panels of the same size have the same number. The most common whole size is P-1. A notched or slanted panel has its own number, and shares it only with panels of the same shape, not with mirrored ones.
- **Slopes**: A panel along a slope is measured along the slope, and its height square to it. When its ends are plumb, the spreadsheet also says how high they are, and the cut size is the longer rectangle it comes out of. A size written along the slope counts like any other, and is marked when it differs from the drawing. A panel with one slanted end has both its lengths there.
- **Sizes**: Sizes written on the sheet are used where they stand at the panel and fit the lines, and where a dimension ends right at both edges of the panel, even if the panel is drawn up to a tenth larger or smaller. Then it is marked as not sure, with both sizes. The others are measured from the lines, to the nearest 1/8" or millimeter, and the spreadsheet says which is which. Sizes that are only 1/8" apart stay apart where the PDF is exact enough to tell them. Only boards in rows are different: one drawn up to 1/8" shorter or longer than the whole boards counts as a whole one, and **To check** says how many. On a sheet at a small scale, a measured size can be off by about 1/4".
- **Not sure**: Red outlines and a **?** mark panels that need a look: something is drawn over them, a size written there does not fit the lines, their color and their outline end at different places, the outline is not closed, they are longer than a full board, their outline lies partly over the one beside them, or another size is written for a panel in line with them, their lines run on past the end of their color or end a line's width past where they are counted to, or boards right above each other nearly end together but not quite. The spreadsheet lists each of them with the reason, on the tab **Not sure**. They are counted, so correct those that are wrong. Bits too small for a panel are gray and not counted, and so is the short end of a long panel that the next sheet draws again past a match line; click one and press **Count It**. Pieces that are hatched with lines instead of painted, such as flashing or panels further back, are gray too: **To check** names them, so ask whether they belong to the job. Panels beside the others that are only outlined, without the color, are not counted either; **Count It** there adds them. Where two sheets seem to show the same part of a wall, such as the bay at a match line, both are counted; if it is one wall, **Leave Out** there takes the panels of one sheet off the list. A numbered panel that is drawn a second time on its own, apart from the wall, as details are, is asked about the same way. In **File ▸ Panel Job** these questions have **Same: Count Once** and **Different: Keep Both**, and a saved job has a box **They are the same: count them once**. Details of panels without a number are not found.
- **Written or drawn**: Where a size written on the sheet is not the size of what is drawn, the spreadsheet has a tab **Written or drawn** with both, and which one is in the list. Send it to whoever gave the job.
- **Partly covered**: Where a label hides a panel, the lines and the color beneath the label still give its size. Where a trim laps a little over an edge, the whole panel is counted, with a red outline. Where more of it is covered, only what shows is counted, and the reason names the size of the whole.
- **Logos and two kinds of panels**: A small bit of the color inside a picture, such as a logo in the title block, is left out and named; tick its area to count it. When one color is on boards in rows and on much larger panels too, **To check** says which areas to untick for a list of each.
- **Correcting**: Click a panel, type its true size and press **Set Size**; tick **all of** its number to change every plain panel of that size at once. **It Is Right** takes the red mark away, **Leave Out** stops counting it, and **As It Was Read** takes your correction back. **Next Not Sure** goes from one red panel to the next. For a panel that was missed, press **Add a Panel** and draw a box around it. Numbers, counts, areas and both files follow, and corrected panels get a green outline.
- **Where corrections are kept**: In the open drawing, for this PDF, so save the drawing. Open it again and choose the same PDF, and they are back. Undo works too. For a changed version of the PDF they are not used, and you are told. CLI: `cutlist.set`, `cutlist.omit`, `cutlist.keep`, `cutlist.add`, `cutlist.clear`.
- **Scale**: Sheets are often printed a little smaller than they say. The written sizes tell the true scale, and you are told when it isn't the one on the page. Details drawn larger are left out, and named.
- **Sheets to buy**: Type the size of a full sheet of material, what the cutter needs between two pieces and what is trimmed off each edge, then press **Set**. The list says how many full sheets are needed and how few any layout in rows could do with. Click that line for everything it assumes: without a size for the cutter it keeps 1/4" (6 mm), all pieces lie the same way unless you tick **Pieces may be turned**, and spare sheets are never in it. Some shops trim a new sheet before they cut panels from it. Leave **Trim each edge** empty until the job giver says how much, and type 0 only when nothing is trimmed. Where the edges differ, give one amount for all and then those that differ, like `1/4", top=1/2"`: left and right are the short ends of a sheet and top and bottom its long edges, as the sheet lies in the cutting files with the long side across. Left and bottom meet at 0,0 there. Until then the number is marked as still open, and the questions of the whole job say how many sheets it takes when more is trimmed. Panels larger than a sheet are named and not in the number. **Save Sheet Layouts** makes a PDF of how the pieces lie on every sheet, and the spreadsheet has them on the tab **Sheets to buy**. CLI: `tcad cutlist sheet.pdf --color "oak" --sheet 48x96in --gap 1/4in --out oak.xlsx`.
- **Profile and fasteners**: The window and the spreadsheet always say how many feet of edge all panels have together. Whether a metal profile goes around the panels, and where the clips, screws or rivets sit, isn't on an elevation, so ask the job giver. Then choose the edges at **Profile** and **Fasteners** and press **Set**. With the length the profile is sold in, the list says how many to buy: it allows 1/8" (3 mm) for each saw cut, and no spares. Fasteners need three answers: which edges, how far apart at most, and how far the first one is from a corner. Until all three are there, no number is shown. If two panels share one profile in the joint, choose **one for two panels**: that is noted, but not counted. The spreadsheet has the amounts for each panel number on the tab **Edges and fasteners** and for each wall on **Per wall**. Notches and slanted edges are counted too, and the questions of the whole job say how much that is. If the job giver says nothing goes on them, tick **Leave out notches and slanted edges** (`--notches out`); `--notches in` says they are counted, and the question is not asked again. The spacing depends on the wind and the wall, so it has to come from the maker of the panel system or an engineer. CLI: `tcad cutlist sheet.pdf --color "oak" --profile all --profile-length "24'" --fasteners all --fastener-spacing 16in --fastener-end 2in`.
- **Whole job in one file**: Open this line, paste what the job giver wrote, and type the size of P-1 if they said one. **Save Whole Job** makes a ZIP with the spreadsheet, the marked PDF, the sheet layouts, the questions to send, and a PDF with the number of each question at its place. Open `Read this first.txt` in it first: it says what came out, what is assumed and what to look at yourself. Folded edges, sheet size, cutter and waste that nobody gave are among the questions. Tick **Also the drawing and the cutting files**, and the ZIP also has the panels at true size as a drawing and a DXF for every panel number. When the size of a full sheet is given, the cutting files also have the folders `Full sheets`: one DXF for each way a sheet is cut, with the panels laid out on it. `Oak - Sheet 03 x 4` means that 4 sheets of oak are cut by that file. The name of the color is in front of every file and beside the panel numbers in it, on the layer `NOTE_DO_NOT_CUT`, which the shop switches off for the machine. Give the shop either these or the files of the single panels, never both to cut. Panels that wait for an answer are on sheets of their own, and those files say DO NOT CUT YET. As long as the room for the cutter or the trimmed edge is missing, all of them say so. A new run lays the panels out again, so don't mix sheets of two runs. `Read this first.txt` says which panels got no file, and why. CLI: `tcad job sheet.pdf --out job --color "oak"`.
- **After an answer**: `Arrange ▸ Open Saved Job…` and the ZIP, which opens in the **Panel Job** window at its questions. The PDF, your corrections and the panel numbers are in it, so you need nothing else. Change what the answer changes, tick the question, and save the job again: you get a new ZIP, and the old one stays. Panels keep their numbers, and both the window and `Read this first.txt` say what changed. If the open drawing has other corrections for the same PDF, you are asked which ones to keep. **Copy Questions** copies the open ones for an e-mail. ZIPs from versions before this one have no job in them: start those with the PDF. Unpacked, the ZIP is a folder that `tcad job` goes on with, and a packed folder of `tcad job` opens here.
- **Which panels wait for an answer**: One open question no longer holds back the whole job. In a saved job every question says how many panels it holds, `Read this first.txt` says which, and the PDF that ends in `open questions` shows it on the sheet: orange waits, with the numbers of the questions behind its own, green has no open question, blue you have released. The cutting files are in a folder for each. A size that doesn't fit, but where no panel of the list starts and ends, is most likely for panels of another color: it is only named, and holds none. Rules that nobody gave, such as folded edges, hold every panel until you type them; a tick alone doesn't settle those. For the cutting files the job also asks how much one fold takes off, which a test bend at the shop shows. Things to look at yourself can hold panels too: tick them once you have looked.
- **Releasing panels**: Green doesn't mean that a panel is right, only that nothing is left to ask. Compare it with the sheets. Then press **Release** beside its number at the step **Files** of the Panel Job window, and save the job. In the cut list window, type its number at **Release for cutting**, or `all` for everything green. Only you release panels; TemariCad and its AI never do. When a released panel later gets another size, fold or count, or waits again, the window and `Read this first.txt` start with **STOP**. **Take Back** takes one back, and `none` all of them. CLI: `tcad job job --release "P-1, P-7"`.
- **Weights**: Rough estimates of what each panel weighs are in the spreadsheet (the last columns of the cut list), on the labels, and in `Read this first.txt`. They come from the cut size and the material in the color's name: aluminum composite (`ACM`, 4 mm unless the name says otherwise) or phenolic board (`phenolic`, `HPL`, `Fundermax` or `Trespa`, 10 mm unless the name says otherwise). If the name says neither, no weight is shown: add the material at **Name**. Frames, clips and fasteners are not in them.
- **Labels and lists per wall**: Cut panels look alike, so the job also makes a label for every panel and a list for every wall. The PDF that ends in `labels` prints on office label sheets: Avery 5163 (Letter, 10 labels of 4" x 2") or, for a job in mm, L7163 (A4, 14 labels). Print at actual size (100%), not "fit to page", and try one page on plain paper first. A label has the panel number, the face and the cut size, the wall, which one it is of those with its number there ("3 of 5"), the type and color, a small picture of the panel from the front, and an arrow: stick it on with the arrow to the top of the panel as it hangs. A panel that waits for an answer has a label that says **DO NOT CUT**, and one that you haven't released says so too. Waiting, open and released panels are on separate sheets, so you can print only the released ones. `Lists per wall.pdf` has a page for each wall, with room to write how many of each number are cut, packed and hung, and starts with all walls together, which add up to the cut list. The spreadsheet has the same on the tab **Per wall**. Type the material and color at **Name** when the sheets don't name the color: otherwise the labels say that no name was given, and the job asks for it. Walls are called by the titles below them on the sheets. Where a title isn't clear, the list has the letter of the area on the marked PDF.
- **Sizes measured on site**: Real walls are never quite what is drawn, so where a wall stands, measure it before its panels are cut. **Measured on site** ▸ **Save List to Measure…** (also in every whole job) prints the lengths to measure, each with a number like S-3; `What to measure marked.pdf` in the job shows them on the elevations. Start with those marked **FIRST**. Then click a panel, choose the length, and type what was measured. If you measured between other points than the ends of the panels, also type what the drawing says there. Nothing changes yet: choose which panels take up the difference. Each choice shows the new sizes, and one is suggested. Small differences usually go into the joints, larger ones into the panel at the end that is cut to size there anyway. Changed panels get new numbers. The spreadsheet tab `Measured on site` lists every one of them with its drawn, written and new size. When two measurements can't both be right, TemariCad says so: measure again. CLI: `tcad job job --measured "S-3 = 40' 3 1/4\"" --take "S-3 = right"`.
- **Leftover pieces from earlier jobs**: With cutting files on, type the pieces that lie in the shop at **Leftover pieces you have**, at the step **Files** of the Panel Job window: `30x60; 24x48 x 3`, width x height as the panel hangs. Only pieces of the same color are cut from. In a job with several colors, typed pieces are not taken, as they don't say their color: load them from a saved job. When you save the whole job, released panels are cut from them first, in the folders `Leftover pieces`, and the rest from full sheets. Measure a piece in the shop before cutting it.
- **Full sheets and leftover pieces already cut**: After the shop has cut some sheets or leftover pieces, open the saved job, go to the step **Changes**, and say for each number how many are cut. Then save the whole job again. Their panels are left off the new sheets, a piece that is cut is not used again, and new sheets and pieces get new numbers. Leave the piece in the box of leftover pieces. If a cut panel now has another size, the files start with **STOP**. The files of the single panels still have every panel. CLI: `tcad job job --already-cut "1, 2, 4 x 3, L1"` (L1 is leftover piece 1).
- **Cutting a damaged panel again**: When a panel was damaged, lost or cut wrong, open the saved job and then **Cut a damaged panel again**, at the step **Changes**. Type its number as it stands on the label and how many, such as `P-7 x 2, P-9`, and press **Save Recut…**. The ZIP has a cutting file and a label for just those panels, and `Read this first.txt` with the piece left over that they fit on, or how many new full sheets it takes. Room for the cutter is kept on every side, and a leftover piece is offered only once: save the whole job again afterwards, so that it remembers. If you know which pieces lie in the shop, type their sizes and those are looked at first. The app can't see whether a sheet is cut already or whether a piece was kept, so look and measure. When a number hangs on several walls, type the wall and it stands on the new label. A panel that waits for an answer says **DO NOT CUT YET** here too, and so does one whose file would not cut the same as the one in `Cutting files.zip` of the job. Numbers, counts and the sheets to buy never change by a recut. Jobs that add holes have no recuts yet: take the file of the panel from their cutting files. CLI: `tcad job job --recut "P-7 x 2" --wall "North" --pieces "30x60; 24x48"`.
- **When the job giver sends a changed PDF**: open the saved job, then press **New Version of the PDF…** at the step **Changes** and choose the new file. Panels that are drawn as before keep their number and what you corrected, also when a wall was moved on the page. The window lists what is new, changed or gone. Save the job again: the ZIP then has `What changed.txt`, with the old and new sizes and the numbers that must not be cut any more, and `What changed marked.pdf`, where the changed panels are marked. A changed panel gets a new number, so an old cutting file can't be taken for the new panel. Look at what stands there before anything is cut, and tell the shop if it has cut one of those panels already. If you had released one of them for cutting, the first line says STOP. Panels that you had put on a drawing stay as they were: put the new ones on a new drawing.
- **On to holes and cutting files**: **Put Panels on Drawing** draws the counted panels at true size, with the same numbers. Then use **Panel Holes** if they get holes, and `File ▸ Export Panel Cutting Files`. After a correction press **Update Panels on Drawing**: a panel keeps its number as long as it keeps its size, and its holes stay. If a panel with holes got another size, you are told to copy its holes again. Use a new drawing for each color, as the numbers start again (a saved job with cutting files does that by itself). CLI/MCP: `cutlist.draw`.
- **Two areas**: The area of the panels, and the wall they cover together with the joints. Waste, folded edges and spare panels are not in either.
- **Not possible**: A scan has no lines to measure. Types painted in one color are told apart only by callouts that point at a wall with an arrow ("# M5"), or by their code written on a panel. One pattern also counts: where the callouts put one type only on walls drawn with ribs, as corrugated sheet is, the other ribbed walls are of that type too; other hatch patterns are not read. The ribs themselves are not counted as joints, the wavy end of a sheet seen from the side counts straight across its crests, and a sheet painted in several parts with no line between them is one panel. Two lines close beside each other down a whole painted wall are a joint and divide the sheets they cross; where a ribbed sheet is crossed by such a pair drawn unlike the sheet's other joints, it is left whole and marked. A notched panel on a ribbed wall is marked, with the one beside it. Where none of this settles it, the panel is marked: click it and choose its type, which then holds for the rest of that wall.
- **Before anyone orders or cuts**: Compare the list with the sheets. No professional has reviewed this reading. CLI: `tcad cutlist sheet.pdf --color "oak" --out oak.xlsx`.

### Add Holes to Panels (`File ▸ Panel Job…`, then **Add holes to panels**)
For a sheet on which some panels show their holes and others have none yet. It does the whole job in the same window as a job that cuts panels, step by step, from the PDF to the files for the shop. `Arrange ▸ Add Holes to PDF Sheet…` opens it too.

1. **PDF**: Choose **Add holes to panels**, then **Choose PDF…**, and the page if there are several.
2. **Panels**: Paste the instructions, if there are any. Choose the panels that get holes: click them on the page, or type a range like `M-12 to M-20A` and press **Only These**. Orange panels get holes, green ones have them. At first all panels without holes are chosen.
3. **Holes**: Fill in only what somebody told you: distances from the edges, for all panels or for some, the most between two holes, the panel thickness. What you leave empty is taken from the panels that have their holes, and what they don't show becomes a question. **Make Holes** shows the new holes on the page, with a list.
4. **Questions**: Send them with **Copy Questions**. **Show** goes to the place. **Fill It In** goes to the field that an answer belongs in. Tick what has its answer.
5. **Approval**: **Make Approval Set** makes one PDF to send out before anything is drilled. Record the answers here.
6. **Files**: **Save Whole Job** makes a ZIP: the sheet with holes and dimensions, a hole list, cutting files for these panels, the questions to send, and the drawing. **Open as Drawing** opens the sheet with the new holes, to look closer or to move a hole by hand.
7. **Changes**: For a changed PDF, press **New Version of the PDF…**. Panels that are as before keep their holes, and the window says which ones changed.

After an answer, open the ZIP with **Open Saved Job…**, change the field at **Holes** or **Panels**, tick the question at **Questions**, and save again at **Files**. An engineer has to agree before anyone drills. CLI: `tcad job sheet.pdf --out holes --holes "M-12 to M-20A"`.

### Estimate Folded Trim (`File ▸ Panel Job…`, then **Estimate folded trim**)
For cornices, fascias, gable edges and soffits that are folded from composite panel. You read the profile from the drawings and type it in. The lengths you type too, or measure by clicking on the PDF of the drawings. You get how many panels and full sheets they take, the cut list, the coverage, the joints, the corners and the feet of extrusion. It is an **estimate**: there are no cutting files, and every length has to be measured on site before anything is cut. **Try an Example** fills in a small invented job that shows how it works.

1. **Profile**: One for each kind of trim. A row for each piece, the top one first. **Seen** is every leg that shows, added up, such as `4+8+2`. **Set back** is how far the front of a piece stands behind the front of the trim. **Rearmost** is the same for its deepest part, and only matters at inside corners. Say whether pieces meet in a closed joint or leave an open gap, and whether a soffit joins underneath.
2. **Lengths**: The joint and the longest panel, then one row for each length of roof edge, with how it ends on the left and on the right: outside corner, inside corner, mitred without a step (a ridge or a change of slope), goes on in the next run, or stops. Panels are split evenly, unless you type them as drawn: `3'-5; 8' x 7; rest`, from the middle of one joint to the middle of the next. Soffits have their panels across and from front to back. Names of several buildings keep their numbers apart.
   - **Measuring on the drawings**: **Open the Drawings (PDF)…**, then **Measure on the PDF**. Choose the page. The **Scale** is taken from the page when it names only one. Otherwise choose it, or press **Measure the Scale**, click both ends of a length that is written on the page and type it. Always check one written length this way.
   - Click the left end of a run, then its right end. The points take the corners and lines of the drawing (hold **Shift** to click beside them), so zoom in with **+** where lines are close. Then click each joint, if the drawing shows them. Say how the run ends, and press **Next Run**. **Take Back Last Point** undoes a click, and **Measure** on a row measures that run.
   - Every measured run stays on the page in the color of its profile, so that nothing is counted twice. The length goes into the table, where you can still change it. For a sloped edge that the drawing shows straight on, type its **Rise in 12** (6 for 6:12). An elevation that shows the slope itself needs none.
3. **Sheets**: The folded edge, the sheet, what is trimmed off it, the room for the cutter, and what cut lengths are rounded up to.
4. **Questions**: What you left empty is a question, with what was used meanwhile. **Copy Questions** copies them for an e-mail.
5. **Files**: The numbers, **Copy Numbers** to paste them in a message, and **Save Whole Job**, which makes a ZIP with `Read this first.txt`, a spreadsheet with a cut list for each building, the sheet layouts and the questions. A job with measured runs also has the drawings and `Runs marked.pdf`, the drawings with every run drawn on them. **Open Saved Job** on the first step goes on with it.

Mitred panels count as rectangles of their longest edge, so the coverage is a little high. Both figures for extrusion are given: every edge of every panel, and only the outside edges. An AI can fill in such a job: the Agent panel in the app, or an AI that runs `tcad trim`. It reads sizes from the drawings, so check each one against the page. CLI: `tcad trim <folder with job.json>`.

### Holes on Drawn Panels (`Arrange ▸ Panel Holes…`)
For a sheet where some panels have their holes and the others should follow. A panel is a closed outline with its number written on it, and a hole is a circle inside it.

1. Select the panels that have their holes and press **Use Selection** beside **From**. Take two or three different ones if you can: one in the middle of the wall, one at its foot, one under a window. Each new panel takes its edge distances from the one with the same neighbours.
2. Select the panels that get holes and press **Use Selection** beside **To**. The window says how many holes each will get.
3. Read **Not sure about**, then press **Copy Holes**. **Show** goes to the panel or the hole.

- **How it works**: Holes keep their distance to the edges. Rows and columns between them are spread evenly, and a larger panel gets more, so that holes don't stand much farther apart than before: columns no farther than columns, and rows no farther than rows. Each panel gets one fixed hole; the others are wider, so that the panel can move in the heat.
- **Other distances**: Tick **Other distances to the edges** for panels that need them, and copy those panels by themselves.
- **Not sure about**: Holes added at a notch, narrow strips, edges that the source has no example for, and a fixed hole whose row had to be guessed. Ask about these before anyone drills.
- **Dimension Holes**: Measures from the edges of the panels to the first hole, from hole to hole and to the other edge, across and up. It takes the selected panels, or else those whose holes are not on the PDF behind the drawing. On a panel that stands at an angle the dimensions run along its lower sloped edge and square to it. Panels in line with the same places share one row of dimensions, as on most sheets; tick **All of them on every panel** if each panel should show its own. The numbers go where they can be read: beside the panels or on them, clear of holes, panel numbers and the words of the PDF. Where there is no free place the panel is listed, and you drag the number away. Dimensions follow a hole you move; after bigger changes press the button again, and it replaces its own and leaves yours. Sizes that are no whole 1/16", 1/32" or 1/64" get three decimals. CLI/MCP: `draw.holeDims`.
- **Check of all panels**: The lower half always looks at the whole drawing. It finds a number used twice, a panel without a fixed hole or with two, holes less than 20 mm from an edge (Trespa's least) or over it, and holes on top of each other. With the **Panel thickness** it also finds holes too far from an edge or from each other, by Trespa's table for a wind load of 600 N/m².
- **Which holes are fixed**: Those on a layer with "fixed" in its name, and the smaller ones where there are two sizes. If that is wrong, give their width in **Fixed holes are**.
- A panel with a text such as NO HOLES is left alone. Holes inside symbols are not seen: explode those first. What a PDF behind the drawing shows is not seen until **Panels from PDF** has read it.

### Files for the Shop
- `File ▸ Export Panel List (Excel)`: every panel with its sizes, weight and place on the building, the sheets to order, and a cutting list.
- `File ▸ Export Panel Cutting Files (DXF)`: a zip with a full-size DXF of every panel, a cutting list and instructions. Each kind of work has its own layer. Folded panels are shown from the back, already mirrored. Make the **Fastening Layout** first for phenolic boards: their rivet holes come from it, and without it the instructions say that the holes are missing. Have the shop check one sample before the first real job.
- The same menu item makes files for panels read from a PDF, put on the drawing by a cut list, or drawn by hand with a number on them. There is one file for each number, with the holes that are on the drawing. If panels from a cut list share a number but not their holes or exact shape, some of them become P-1A, P-1B and so on, on the drawing too. Numbers of the sheet itself are never changed: such panels get no file, and you are told which. Once you give the folded edges in the cut list window, the files show the panels unfolded, from the back, with grooves and corner notches, as large as the cut size in the list. Each edge folds back once, unless you also give a second fold. How deep they fold has to come from whoever gave you the job: until someone says it, the files show only the visible face, and tell the shop so. If the drawing knows the size of a full sheet from the cut list window, the ZIP also has the panels laid out on full sheets. Read the tab **Check first** in the cutting list before anyone cuts. CLI/MCP: `panels.number`, `panels.cut`.

**One panel as it is cut** (`Arrange ▸ Folded Panel Drawing…`): Type the size of the visible face, or take a numbered panel that is on the drawing, then what each folded edge adds, what a second fold adds if the edges fold twice (inward, so that the last part lies behind the face), and notches, windows and holes if there are any. The picture beside the fields shows what will be drawn. **Draw and Make Cutting Files** also makes the ZIP for the shop. For holes for mounting clips in the folded edges, type a **Clip hole diameter** under **What the shop may tell you**; how far apart they stand and how far from the ends of an edge can be changed there. The places follow that rule only, so an engineer has to agree before anyone drills. An AI or a script does the same with `draw.foldedPanel` (the local AI's tool is `draw_folded_panel`), also for a panel of a cut list. The flat piece is drawn at full size with fold lines, notches, holes, dimensions, number and quantity. Folds are only what somebody gave; what is missing stands in red on the drawing. `Export Panel Cutting Files` then takes that piece, with every change you made to its lines by hand.

CLI/MCP: `draw.panels`, `panels.edit`, `draw.details`, `draw.sections`, `draw.fixings`, `draw.flats`, `draw.foldedPanel`, `panels.export`, `panels.cut`, `holes.copy`, `holes.check`.

---

## Dimensions, Text & Measure

### Associative Dimensions (`M`)
- **Methods**: **Horizontal**, **Vertical**, **Aligned**, **Chain**, **Baseline**, **Angular**, **Radius**, **Diameter**, **Center Mark**, and **3D View** (real sizes on a 3D view).
- Dimensions attach to entity handles (`END`, `MID`, `CEN`, `QUAD`, vertices) and automatically update when you move, stretch, rotate, or trim the measured geometry.
- **Editing Dimensions**:
  - Drag the text grip to reposition the label.
  - Double-click a dimension (or press `Alt+Shift+T`) to enter or clear a custom **text override** while keeping associativity.
  - Press `Alt+Shift+F` to **flip** the dimension line/arrows to the opposite side.
- **Drafting Standards**: Switch between `ANSI Y14.5`, `ISO`, `DIN`, `JIS`, and `BS 308` in the `Layout` menu (**Standard: …**).
- **Titles & Marks** (`4`, or `Arrange ▸ Titles & Marks`; press `4` again for the next way): what ties the sheets of a set together.
  - **View Title**: click under a view and type its name. It gets the next free number in a circle, and its scale.
  - **Section Mark**: click both ends of the cut line, then the side the section looks to. **Elevation Mark**: click a place, then the way it looks. **Detail Mark**: click the middle of what is enlarged, how far the circle goes, and where the mark goes. Then type the name or number of the view the mark points to. That view may be drawn later.
  - A mark shows the number of its view over the number of its sheet, as on professional drawings. Move the view to another sheet, or change its number, its sheet's number or the scale of its window, and marks and titles follow in the same step. To renumber or rename a view, edit the words in its title. `check` lists marks that point to no view.
  - **Gridlines, Upright** and **Level**: click a point on every line, then `Enter`. Upright lines get 1, 2, 3 above the plan, level ones A, B, C at its left, without I and O, which read as 1 and 0.
  - CLI/MCP: `draw.viewTitle`, `draw.mark`, `draw.grid`, `views.list`, `views.edit`.
- **Dimension Settings**: `Layout ▸ Dimension Settings` changes decimals (or the nearest fraction), whether the unit is shown, text height, and arrow size and style for every dimension in the drawing. **Use Standard** goes back to the drafting standard's look. Dimensions imported from another program's DXF keep the look they had there, until you choose **Use These Settings** in the same window.

Whole floor plans are dimensioned in one step: see **House Plans & Blueprints**.

### Text & Leader Callouts (`Q`)
- **Click to Type**: Place single or multi-line text (`Shift+Enter` starts a new line, `Enter` finishes). Double-click any text entity to edit its contents; use the Methods bar for paper height, alignment, and rotation.
- **Paragraph**: For long notes. Click two corners of the space the words should fill, then type; `Enter` starts a new line, and `Ctrl+Enter` or a click elsewhere finishes. Lines break at that width by themselves, and break anew whenever the words change. Drag the grip at the end of the first line to make any text narrower or wider, or set the width in **Get Info**. The lines of a numbered note ("1. ") line up under its words.
- **Room Tag**: Switch the Text tool to **Room Tag**, click inside a closed room and type its name. The label shows the name and the net floor area inside the walls, and the area recomputes whenever the walls change (same undo step). A doorway counts only up to the face of the wall. Only walls make a room: bathtubs, counters and porches take nothing off it. A single straight line from wall to wall divides one, for the parts of an open plan. Type `room.check` in the command line to look for rooms without a door, rooms only reached through a bathroom, through a bedroom, from outdoors or not at all, two names in one space, doors that swing into a wall or into each other, windows in inside walls, and small steps in the outside walls. CLI/MCP: `room.add`, `room.check`, `room.tag`, `room.update`, `room.list`.
- **Leader Callout**: Switch the Text tool to **Leader Callout**, click what the arrow points at, click where the text goes (or corners of the line first), press `Enter` (or right-click), and type the words. Text, line and arrow are one object: move the text and the line follows, drag the arrow's handle to point elsewhere. An arrow on a named part of a 3D view stays on that part when the view changes.
- **Words on a sheet**: On a layout tab, **Click to Type** and **Paragraph** put words on the sheet itself, at full size, and not in the drawing. So general notes stay where they are when a window is moved or gets another scale. Select, move, copy, restyle and delete them as in the drawing. A leader callout goes on the sheet when its arrow starts outside every window. Text on a sheet that came with another program's DXF can be changed too, and the rest of that file stays as it was.
- **Find and Replace (`Ctrl+F`)**: Looks through the whole drawing: text, callouts, room names, dimension texts, tables, symbols, every sheet, sheet titles and the title block. **Next** goes to each place, **Replace All** changes them in one step that can be undone. Locked words, and words the program draws from its own settings such as panel numbers, are left alone and counted.

### Measure (`J`) & Get Info (`Ctrl+I`)
- **Measure (`J`)**:
  - **Distance / Path**: Click points with full snapping to measure total path length, direct distance, and segment angle.
  - **Area / Perimeter**: Click 3+ corners (or close the loop) to measure enclosed **Area** and **Perimeter** in current drawing units.
- **Get Info (`Ctrl+I`)**: Inspect and numerically edit coordinates, dimensions, and radii; closed shapes and multi-selections also display **Area** and **Perimeter**.

---

## Layers, Hatches & Styles

### Layers Palette (`Alt+2`)
- Toggle **Visible** (eye), **Locked** (padlock), **Frozen** (snowflake: hidden and not snapped to) and **Plot** (`P`) per layer, and set its **Colour**, **Lineweight**, **Linetype** and **Scale** (`1:1`, `1/4" = 1'-0"`, `1:50`, and so on, or custom). An object with its own colour, pen or line type keeps it.
- Double-click a layer name to rename it. Use **New**, **Delete**, **▲/▼** reorder, and **Move Selection Here**.
- *Note*: All layers share one millimeter model space so snaps and intersections work seamlessly across layers; each layer's **Scale** controls its annotation paper size and sheet scale.

### Attributes Palette (`Alt+3`)
- Sets **Pen Weight** (`0.13 mm` – `2.00 mm`), **Line Type** (Solid, Dashed, Dotted, Dash-Dot, Center, Hidden), **Colour**, **Fill Pattern**, **Start/End Line Endings** (arrows, ticks, dots) with their **Arrow size**, and **Bold** for text.
- When objects are selected, changing an attribute edits the selection in one undo step; when nothing is selected, it sets the defaults for new objects.

### Hatches & Boundary Hatch (`Z`)
- **Patterns**: Solid, Light Gray, Gray, Diagonal (ANSI 31), Crosshatch, Steel, Brick, Concrete, Insulation, Wood Grain, Earth, and Sand.
- **Building surfaces**, for outside views and walls of a bathroom: Lap Siding, Board and Batten, Brick Veneer, Roof Shingles, Standing Seam Metal and Tile. They have their real size at every layer scale; the pattern scale makes other sizes, such as 0.5 for 6" tiles.
- **Materials**: Rock Wool, Light and Dark Wood, Brushed and Painted Metal, Sheathing and Membrane look like the real thing. They keep their real size at every layer scale. With a shape selected, pick any **Fill colour** and the **Direction** of the grain; both stay with the shape when you turn or copy it.
- **Colour Fade**: Goes smoothly from one colour to another, in any direction.
- **Boundary Hatch (`Z`)**: Click **inside any enclosed region** bounded by lines, arcs, walls, or shapes—TemariCad traces the minimal closed boundary and fills it with the active hatch pattern.

### Match Properties Eyedropper (`N`)
- Click a source object to copy its **Pen**, **Colour**, **Dash**, **Endings**, **Fill**, and/or **Layer** (filtered by the checkboxes in the Methods bar) onto the current selection or onto target objects you click.

---

## Sheets, Sets & Revisions

### Paper & Title Block
- **Rulers & Drawing Size (`Alt+Shift+R`)**: Paper size (Letter, Legal, Tabloid, ANSI C to E, ARCH A to E, A4 to A0), orientation, how many pages the drawing covers (across and up), and the ruler scale.
- **Title Block (`Alt+Shift+B`)**: **Title**, **Drawn by**, **Date**, **Scale** and **Sheet no.** Under **Block** choose the small one in the corner, or the full one down the side with project, address, job number, companies, status and revisions. The drawing moves clear of the full block, on larger paper when it has to; when it can't, a note says so.
- **Which scale it says**: Leave **Scale** blank. A layout then shows the scale of its largest window, or none when it has only words, tables and 3D pictures, such as a cover. The model shows the scale it is plotted at. A plot fitted to the paper says `Not to scale`, unless it lands on a usual scale. `SCALE:` lines in the drawing follow the plot in the same way.

### Layouts
A layout is a sheet of paper with one or more windows (viewports) on the drawing, each at its own scale.
- The **+** beside the tabs, or `Layout ▸ New Layout`, makes one. Double-click a tab to rename it.
- **Add view** adds a window. Drag its border to move it and a corner to resize it. **Scales** sets the scale of each window and locks it.
- **Layer overrides per viewport**: On a layout tab, select a viewport frame and open the Layers palette. The "Layers in the selected viewport" list freezes or recolours a layer in that window only. The sheet, PDF/SVG plots and CLI renders respect it; model space is unchanged. CLI/MCP: `viewport.layer`, or `only` with the layers a sheet shows in `layout.add`, `viewport.add` and `viewport.set`, so that one floor plan serves as floor plan, electrical plan and plumbing plan. (In DXF export, other programs hide the layers you froze but show recoloured ones in their own colour. TemariCad reads both back.)
- Words can be typed on the sheet itself: see **Words on a sheet** under Dimensions, Text & Measure.

### Drawing Sets
- **Sheet**, beside the tabs, gives the sheet a title and number for its title block, and its place in the set. Sheets without a number count on from the first one. A title block without a title shows the title of the wall whose panels are on the sheet, if there is one wall.
- `Layout ▸ Insert Sheet Index` puts a table of all sheets on the open sheet, for the cover. After adding, renaming or moving sheets, choose `Layout ▸ Update Sheet References`: it renews the index and the sheet numbers that point to details.
- **All sheets in one PDF** in the Plot window writes the whole set.

### Revisions
- **Revisions**: **Layout ▸ Revisions…** starts a revision: its number, date and what changed go into the title block's list. The **Revision Cloud** tool is then ready: click two corners around each change. Press `3` to pick the tool later, and again for its other ways: many corners, around an object, or a triangle alone. Or right-click what changed and choose **Revision Cloud Around This**. The numbered triangle finds a free place beside the cloud, and sizes follow the scale of the sheet that shows it. When the next revision starts, the earlier clouds are put away and their triangles stay, so clouds always show what changed last; **Show** in the same window brings them back. On a set, each sheet lists only the revisions that changed something on it, plus those without marks, such as an issue for review. The small title block shows the newest one as `REV 2`. CLI/MCP: `revisions.add`, `draw.revision`, `revisions.list`, `revisions.edit`, `revisions.remove`.

### Plotting (`Ctrl+P`)
- Preview the sheet, choose a plot scale or **Fit to one sheet**, toggle **Black and white** or **Pen widths by colour**, and save a **Vector PDF** (split over several pages when it is larger than the paper) or a **True-size SVG**.
- With a layout tab open, that sheet is plotted, each window at its own scale.
- PDFs are packed, so a full sheet stays small enough to email.

---

## Files, DXF & Tracing

### Native `.tcad` Files & Auto-Recovery
- `File ▸ New` (`Ctrl+N`), `Open` (`Ctrl+O`), `Save` (`Ctrl+S`), `Save As` (`Ctrl+Shift+S`).
- **Desktop app: no file window when saving.** The first **Save** of a new drawing puts it in **Documents\TemariCAD**, named after the title in its title block, else after its panel layout if it has one, else `Untitled`. After that, Save goes to the same file, also when an agent saved it. Exports (DXF, PDF, SVG, PNG, Excel list, cutting files) go beside the drawing. A file that is already there is never replaced: the new one becomes `Plan (2).pdf`. A note on the drawing says where each file went. Use **Save As** to choose the place yourself, or turn on `File ▸ Ask Where to Save Each Time`.
- **In a browser**: exports go to your downloads. The first Save of a drawing asks for a file, because a browser only lets a page save again to a file you picked.
- **Desktop app**: a `.tcad` file linked to TemariCad opens with a double-click, in the window that is already open if there is one. Unsaved changes are only discarded if you say so, and nothing is replaced while an agent is drawing.
- Unsaved changes show a `•` in the title bar and trigger an automatic crash-recovery backup every 30 seconds.

### DXF Import & Export (`Ctrl+Shift+E`)
- **Export DXF**: Writes AutoCAD 2004 ASCII DXF with layers, exact colours, linetypes, blocks, line endings, hatches, colour fades and real dimensions. Materials go out as hatches that look alike. Every layout goes along as a sheet, with its paper size, viewports (scale, lock, hidden layers) and title block.
- **Open DXF**: Reads `LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `POLYLINE`, `ELLIPSE`, `SPLINE`, `XLINE`/`RAY`, `TEXT`/`MTEXT`, `INSERT`/`BLOCKS`, `HATCH`, `DIMENSION`, leaders, tables and pictures, from R12 on. Every layout comes in as a tab with its paper size, its windows, and what lies on the sheet itself, such as a title block. Words keep their font where it is installed. A message lists what could not be read.
- **The original is kept**: A drawing opened from another program's DXF (AutoCAD 2000 or later) keeps that file inside it. **Export DXF** then puts only your changes into it, so everything else comes out as it went in, also what TemariCad can't show.
- **Import DXF into Drawing…** (`File` menu) adds a DXF to the open drawing, on layers of its own, as one step you can undo.
- **Import a PDF page as a drawing** (`File ▸ Import PDF as Drawing…`): a page that a drawing program made becomes lines, shapes, circles, arcs and texts you can edit, at true size. It uses the PDF's own layers when it has them, else layers by kind (lines by color and width, Text, Dimensions, Fills, Circles). Untick layers you don't need. The scale comes from the written dimensions or the one scale on the page; choose it if the window can't tell. If the same page lies behind the drawing, the objects land on it. One undo takes them away. A scan is a picture and can't be imported. Dimensions come as lines and texts, not as live dimensions; hatch patterns and pictures are left out; fonts are replaced, so letters can look a little different. CLI/MCP: `pdf.import plan.tcad --pdf sheet.pdf --page 2`.
- **Pictures**: A DXF only names its picture files. The desktop app looks for them beside the DXF. A missing one shows as a marked box; `File ▸ Find Missing Pictures…` lets you pick it.
- **DWG** files can't be opened. Convert them to DXF first.

### Parts for a CNC machine (`File ▸ Export for CNC Cutting…`)
Writes a DXF with only the shapes to cut, at full size, for a router, laser, waterjet or plasma cutter. The window stays open beside the drawing and checks it again after every change.
- **What goes in**: everything on the layers you tick, or only the selected shapes. Texts, dimensions, tables, 3D views and revision marks stay out. Words to engrave must be drawn as shapes.
- **Ready to cut**: the window says so, or lists what is wrong: outlines that are open, the same line on two layers, lines that lie partly on each other or cross, dashed lines. **Show** goes to the place.
- **Is this meant?** starts with shapes that look 25.4 times too small, as if inches had been drawn as mm: a part of 8 x 6 mm in a file in inches. If the size in mm is right, choose mm for the file. It also names the outline of a part that is on a layer set to pocket, engrave or drill: it isn't cut through, so the part never comes out. It also lists edges that slant while most of the outline is square. A corner you left out makes such an edge, and the outline is closed all the same. The window names the point that would make a square step there, and the one that would make a full corner. The area helps to notice it, too. A round end that is only partly round is named as well: a slot with round ends is easiest as a rectangle with a corner radius of half its width. It also lists parts too close together, material thinner than 1.5 mm between two cuts, and grooves that would split a part if they were cut all the way through.
- **Cutter width**: with it, the window also names slots and notches the cutter doesn't fit in, round holes that have to be drilled, and inside corners that stay round. Enter 0 for a laser, waterjet or plasma cutter.
- **Room in inside corners** (`Arrange ▸ Room in Inside Corners…`, or **Make Room…** in this window): a round cutter leaves inside corners round, so a tab or shelf with square corners doesn't go all the way in. This cuts the corners out a little further. A **dogbone** goes across the corner and takes the least material. A **T-bone** goes into the longer side only, where the shoulder of the other part can hide it. Enter the width of your cutter, select the slots and notches that another part goes into, or untick corners in the list, and press **Cut Out**. Where two dogbones don't fit side by side, T-bones are made. Corners it can't do are listed with the reason. The bites are a little wider than the cutter (3.2 mm for one of 3 mm), because some CNC programs skip an arc that is exactly as wide. It changes the drawing: **Make Square Again** takes it out, which you also do before you choose another cutter. Hide the layer of lines that aren't cut, such as the edge of the sheet. It doesn't add play between the parts: draw the slot as much wider as your joint needs. CLI/MCP: `corners.relieve`.
- **Done for you in the file**: line ends that touch become one outline, a shape drawn exactly twice goes in once, and ellipses and smooth curves become arcs that stay within 0.01 mm of the curve. The drawing itself is not changed.
- **Close gaps up to** joins ends that don't quite meet, at most 5 mm apart. Straight edges get longer or shorter and keep their direction. Leave it at 0 and fix the drawing if you want to see each one.
- **What isn't cut through**: put grooves, recesses and engravings on a layer of their own, and choose **pocket** (clear the inside), **engrave** (follow the line) or **drill** beside its name, with the depth from the top of the material. They then don't count as holes. A drill layer with depth 0 goes all the way through. The work and depth stand in the file's layer names, such as `Shelf_pocket_0.375in`, where many shops look for them; untick **Put work and depth in the layer names** if yours wants other names. The machine's program doesn't set the depth by itself: check it there.
- The file's lower left corner is that of the part. It lies at 0,0, and inner holes come before the outline around them.
- **Fit the parts onto sheets of material** lays the parts out so that less is wasted, and shows every sheet. Give the size of the **Sheet**, left to right and then bottom to top as it lies on the machine; the grain of plywood usually runs along the long side. **Between parts** and **Free edge** start at 1/2" (12 mm), a common choice for a router; with a cutter wider than 1/4" (6 mm) the room between parts is twice its width, and for a laser both are 1/4" (6 mm). Ask your shop, and leave more at the edge where clamps hold the sheet. **Turn parts** keeps the grain unless you allow quarter turns; choose those for MDF, plastic or metal, where they often save material. **Export Sheets** saves a zip with a DXF for every sheet, a picture and instructions. There, 0,0 is the corner of the sheet, and the sheet's own outline is left out so that it isn't cut. All parts must be of the same material and thickness. Leave this off for a shop that lays parts out itself or wants one part per file.
- **Set in the machine's own program**: the cutter, which side of the line to cut, the depths and tabs. Inside corners come out as round as the cutter, unless you made room in them. Compare the overall size in the window with the size the machine's program shows, before you cut.

### Tracing over a Picture or PDF
- **Picture or PDF behind the drawing**: **View ▸ Picture or PDF Behind Drawing…** puts a photo, a scan or a page of a PDF behind the drawing to trace over. A PDF page comes in at its true size when **Printed at** shows the scale it was printed at; a single scale written on the page is found for you. The arrows turn the pages, each at the same place and scale, so the floors of one set lie on each other. **Set True Size…**: click two points and type their real distance. While you trace a PDF, the cursor snaps to the ends, crossings, middles and circle centres of its lines, as the **Modifiers** palette is set; **Snap to its lines** turns that off. A scan has no lines to snap to. Do **Set True Size…** for pictures, and to check a PDF, since many are shrunk to fit other paper. To give a 3D view the angle of the picture, select the view first, then **Match 3D View…** and drag at least 5 corners of the blue box onto the same corners in the picture; **Corners of** switches to one piece, such as the panels. The picture is saved with the drawing and never plotted. CLI/MCP: `underlay.set`, `underlay.info`, `underlay.remove`, `solids.match`; `export.png` with `underlay` shows it.

### Saving onto a Copy of the PDF
- With a PDF page behind the drawing, **File ▸ Save onto Copy of PDF** saves a new PDF: the original with what you drew added to that page, at the right place and scale, as sharp lines. Everything that was in the PDF stays as it was, except panel numbers that make room for new holes, and the original file is never changed. The copy gets the name of the original with `with changes` after it.
- What shows and plots is added. Hide the layers that should stay out. Things are drawn at their real size, so a small hole is a small dot on a sheet at 1/4" = 1'-0". What is already in the PDF can't be moved or changed. Panels and holes that were read from the PDF are left out, because the page shows them already.
- The drawing keeps only a picture of the page, so the PDF itself is needed. The desktop app looks where it was, then beside the drawing. When it isn't there, or in a browser, you are asked to choose it. When the file was changed since, you are asked first, and a page of another size is refused.
- Not possible: PDFs that are protected (encrypted), or whose index is damaged; the message says which. A signed PDF works, but PDF programs will say that the copy was changed after signing.
- CLI/MCP: `underlay.export plan.tcad --out copy.pdf`, with `--pdf` when the original was moved.

### Comparing Two Versions (`File ▸ Compare Versions…`)
When someone sends a revised sheet, this shows what changed: holes that moved, new sizes, other words, things added or taken away.

1. Choose the old and the new version: two PDFs, or two drawings (DXF or `.tcad`). **This Drawing** takes the open one as the new version.
2. Go through the list with the arrows. Each entry has a number, the panels it lies on and what changed. On the sheet, red is gone and green is new. **Old alone** and **New alone** show one version.
3. **Save Marked PDF** writes a copy of the new version with numbered clouds. **Put Clouds on Drawing** marks the changes in the open drawing as a revision, in one step that can be undone.

- **Sets of sheets**: Pages are paired by the words on them, so an added sheet doesn't upset the others. The page list shows how many changes each has.
- **A sheet that lies elsewhere**: If the whole drawing moved on the page or was printed at another size, it is laid on the old one first, and a note says so. A view that moved by itself is one entry.
- **Only the words changed**: This stands under a size that is written differently while no line beside it moved. Ask which of the two is right.
- **Looks different here**: Something without lines or words of its own changed, such as a hatch, a picture, a shade or a note from a PDF program. Go and look.
- **What it can't do**: Lines in a PDF are a little rounded, and moves smaller than the note names can't be seen. The thickness of lines isn't compared by itself. Scans are compared only as pictures, so small changes can be missed. Hidden layers are left out, and named. What a DXF has that TemariCad can't read isn't compared either; the notes name it.
- **Before anyone cuts or orders**: Use the list to find changes, not as proof that there are no others. CLI: `tcad compare old.pdf new.pdf --out marked.pdf`.

### Turning a Picture into Lines
To get lines from a photo, JPG or PNG without tracing by hand, turn it into a DXF with openvector, then open that file.
1. Install the CLI (Node.js 22.19 or later): `npm install openvector`.
2. Trace the image. The output suffix selects the format: `npx openvector vectorize blueprint.jpg --output blueprint.dxf`.
3. The default `--dxf-mode` is `dense-lines`. For smoother curves, add `--dxf-mode splines`. Splines are heavier but smoother.
4. Import the DXF with `File ▸ Open…` (`Ctrl+O`).

Openvector (https://github.com/Microck/openvector) is a separate AGPL-3.0 tool and is not included with TemariCad.

### Pictures
- **Export PNG (`Ctrl+Alt+E`)**: Save a raster image of the drawing, or of the sheet when a layout tab is open.

---

## Notes for the AI

Write on the drawing what should be done, and let an AI do it.

1. Press `5` (or open **Window ▸ Notes for the AI**, `Alt+6`) and click a panel, an object or an empty spot. Press `5` again to mark an area by two corners instead. You can also right-click what is selected and choose **Note for the AI…**.
2. Type what you want in your own words, such as "make this panel 23 1/2 in wide" or "skip this strip", and press `Enter`. It works on a PDF behind the drawing too: Claude can turn a note such as "this panel is 59 1/2 in wide" or "don't count this one" into a correction of the cut list.
3. Ask your AI to do the notes. Claude, or another AI that uses `tcad` or its MCP server, reads them with `note.list`, with the panel, objects and place on the PDF each one marks. For the agent on this computer, press **Let the Agent Do … Open Notes** (desktop app): it works through the orange ones in a new conversation. **Instructions first** is skipped, because the notes are the instructions.
4. Look at what comes back. The number on the drawing and in the window shows how a note stands:

- **Orange**: open, still to be done.
- **Red**: the AI has a question, or it did the note but isn't certain and wants you to check.
- **Green**: done, with what was changed. **Show What Changed** selects it.

Click a number to open its note. Answer a question there, or write what is still wrong: the note is open again. **Remove Finished** takes the green ones away; a red one stays until you have dealt with it.

- Notes are saved with the drawing, and Undo works on them. They never print or export. Untick **Show on drawing** to hide the marks.
- A mark on an object moves along with it.
- An AI can be wrong. Check the sizes it gives before anything is cut.
- CLI/MCP: `note.list`, `note.add`, `note.done`, `note.ask`, `note.answer`, `note.remove`. `export.png --notes true` makes a picture with the marks.

---

## Agent Bridge (Local AI)

### What it does
An AI agent running on your own computer can draw in the open window: add lines, rectangles, circles, arcs, ellipses, polygons, polylines, outlines with curved sides, smooth curves and text; draw furniture and parts as a 3D-looking view from their real sizes; copy, array and mirror; line things up and space them evenly; move, rotate and scale; set pen, colour, dash and fill; offset, fillet, chamfer, trim, extend, split and combine shapes (union, subtract, intersect); add dimensions, rooms of a given inside size, walls, doors, windows and symbols; give walls a layered style; tag rooms with their name and area; set the paper size and title block; make paper layouts and add, move or rescale their viewports, hiding or recolouring layers in one; draw walls in 3D layer by layer, tables, callouts, and wall panel layouts with their details and flat patterns; measure; check parts for a CNC machine and export only their shapes; switch or create layers and set their scale; look at a picture of the drawing; start a new drawing; and open, save and export (DXF, SVG, PNG, PDF). Plain numbers are millimetres; the agent can also write a size with its unit, such as `30 ft` or `5/8 in`.

Exports and pictures show model space unless the agent names a layout, whichever tab you have open. The agent can't delete layouts or viewports (Undo takes back its own) and can't change a locked viewport.

A new drawing is started as a **part** (full size) or a **building** (1:48 for feet and inches, 1:100 for metric), and every layer shares that scale. If dimensions or text come out far too big or small for the drawing, the agent is told and can fix it. A wall or rooms begun as a part get a scale at which the words can be read. The agent can't see the drawing, so it is told between which rooms each door and window ends up, and warned about a door from a bathroom straight to the outside. A room name under the swing of a new door moves out of the way. It is also told when a named room has no door, when two room names share one space because a wall is missing, when a room can only be reached through a bathroom, through a bedroom, from outdoors or not at all, and when a door would swing into a wall or into another door. A door it places against a wall or another door gets its hinge on the other side or moves a little, when that helps.

Some mistakes are refused, with a message that says what to do instead: a panel layout on top of another one, a room inside another room, a wall drawn twice, deleting single pieces of a panel layout, changing the drawing scale under one, and inches sent as millimetres. The agent is warned when a sheet cuts something off or the title block has no title. A new sheet on which the whole drawing would come out small gets a usual scale that fills it.

The agent can name what it draws and use that name later. The name is kept as a tag on the object. When it looks at the drawing it also gets a list, in words, of what is probably wrong: overlapping text, text that sticks out of its box, objects hidden under a later one or drawn twice, line ends that nearly meet, uneven spacing. That helps local models that can't see pictures.

A 3D-looking view is made of flat filled shapes in one group. The agent can change its pieces or its viewpoint, and it is then drawn again in its place. When it draws one scene in several steps, such as a cabin and then its trees, the steps with the same place on the drawing become one picture.

It can place doors, windows and lights in a panel layout by words: in the middle, with the middle at a size, or spread evenly, and it can give a size as a sum. TemariCad works out the numbers.

Some things only the `tcad` commands can do so far: placing a new picture or PDF behind the drawing, and wrapping text. An AI that should do those needs the other way in: `bun run tcad mcp --live` from the project folder, with the app started from `bun run dev` or `bun run tauri dev`, or an installed app with its live bridge turned on (see the README). It offers every command and never asks you first.

### The agent folder
The agent can only open, save and export files inside one folder: **Documents\TemariCAD**, the same one **Save** uses for a new drawing, also when OneDrive has moved your Documents. Start the bridge with `TEMARICAD_AGENT_DIR` set to use another folder. Its files from before Documents was moved, in `Documents\TemariCAD` of your user folder, stay within reach where they are. It can't reach anything else, and it can only use `.tcad`, `.dxf`, `.svg`, `.png` and `.pdf` files.

### The Agent panel (desktop app)
**Window > Agent** (`Alt+5`) opens a small terminal under the drawing. Type what you want and press `Enter`; the agent's thinking, its steps and its answer appear as it works. Click a step to see exactly what it did. Drag the top edge to resize the panel.

- Your next message carries on the same conversation. **New Chat** starts over; the drawing stays.
- You can send more messages while it works. They wait in line above the input and start one by one as each run finishes. Press **×** to remove one, or `Up` in the empty box to change the last one. If a run is stopped, fails or is cut off, the rest are held until you choose **Send next**.
- **Stop** ends the run. What was already drawn stays, and Undo takes it back step by step.
- **Undo Run…** (also **Edit > Undo Agent Run…**) takes back everything the agent did for your last message. It asks first, and says so when changes of your own made since then would go too. One **Redo** brings the whole run back, as long as you haven't changed the drawing in between. Saved files stay as they are.
- **Settings…** (also **Window > Agent Settings…**) holds the options below, says whether your agent is set up, and turns the Agent Bridge on for other AIs.
- **Allow save & delete without asking** lets the agent finish without asking you anything. It can then delete objects in the open drawing, save over the file of the open drawing, and replace or delete files it made itself since the app was opened. It can't replace or delete your other files, and it must save unsaved work before it starts or opens another drawing.
- **Think before each step** lets the agent reason before each step. You can follow along, but runs take noticeably longer.
- While it draws, **New** and **Open** wait: stop it or let it finish first, or the rest of its work would land in the other drawing.
- **Hide** only hides the panel; a run keeps going. Closing the app stops it.

#### Instructions first
A small local model draws better from clear steps than from a short wish. Tick **Instructions first** in the panel's bar and your request opens a card instead of starting the agent:

1. **Copy Prompt** and paste it into any web AI. The prompt holds your task, the rules for good instructions and a description of the open drawing, so don't paste it anywhere you wouldn't share the drawing.
2. Paste the AI's answer back, check it and change what you like.
3. **Start Agent**. Your local agent draws from those steps, in a new conversation. Later messages carry on from there.

**Let Local AI Write Them** has your own model write the steps instead, so nothing leaves your computer; it can't draw while it does. **Agent Settings** makes that the usual way. **Skip Instructions** starts straight away.

Claude, or another AI connected over MCP, can put instructions on the card too: ask it to "send instructions to my local agent". The panel opens by itself, and nothing runs until you press **Start Agent**. An AI on the Agent Bridge is disconnected while your local agent works, and can connect again shortly after. It can't replace instructions you are still editing.

The app doesn't include an agent: it starts the one you name in `agent.json`, in a folder called `.temaricad` in your user folder:

`{"command": "path/to/program", "args": ["..."], "env": {}}`

The program gets one line of JSON on its input (`prompt`, `think`, `resume`, and `mode`: `draw`, or `instructions` when it should only answer with text), prints one JSON event per line, and stops when its input closes. The event list is in `src/agent/agentRun.ts`; `{"type": "status", "text": "loading the model"}` sets the status line. The web version can't start programs, so there the panel only shows a note.

### Using another agent program
1. Start the bridge from a terminal in the project folder: `bun bridge/temaricad-mcp.ts`. It is an MCP server, so an MCP client (a local agent loop, or an AI coding tool) usually starts it for you.
2. In TemariCad choose **Window > Agent Bridge**, or tick it in **Agent Settings**. The badge in the top-right corner says when it is linked; click it and choose **Turn Off Bridge** to turn it off.

### Following along
While an agent works, the badge in the top-right corner says what it is doing and for how long, also when the Agent panel is hidden: waiting for the model, thinking, drawing 5 shapes. Click it for the latest steps, what went wrong with a failed one, and **Stop**.

- What the agent just added or changed is marked green on the drawing for a few seconds.
- The first answer can take a while when a local model still has to load. After a few seconds the badge says so.
- When another window is in front, a desktop notification says when a run ends or the agent needs your Allow or Deny, and the taskbar button flashes. Turn it off in **Agent Settings** (**Notify me when it is done or needs me**).
- If you hid the panel, the badge stays after the run to say how it ended.
- An agent started outside TemariCad is only heard when it does something in the drawing, so the badge shows its last step and how long ago that was.

### Safety
- It is off until you turn it on, and it only talks to a bridge on this computer (`127.0.0.1`, port 5190).
- Every agent action is one **Undo** step named `Agent: ...`. The agent's own undo can only undo its own steps.
- Deleting something the agent didn't draw itself, removing a revision, a text on a sheet or the picture behind the drawing that isn't its own, deleting a file, opening a drawing or starting a new one over unsaved work, and saving over an existing file ask you first (**Allow / Deny**), unless you ticked **Allow save & delete without asking** in Agent Settings.
- If you change a file the agent made, it is yours from then on.
- Files the agent replaces or deletes, and unsaved drawings it removes your work from without asking, are kept in a folder named `.old` inside the agent folder, with the time in their name. Empty it yourself when you like.
- Locked objects, hidden or locked layers, and a symbol being edited are off limits.
- The bridge refuses web pages from other sites. Programs on your own computer could still connect to it, so only run agents you trust.

---

## Shortcuts & Pro Tips

### Essential Keys
- **Tool Keys**: `V` Select, `P` Modify, `2` Lengthen, `L` Line, `D` Double Line, `W` Wall, `B` Clean Up, `R` Rect, `C` Circle, `A` Arc, `E` Ellipse, `G` Polygon, `S` Curve, `U` Guide, `M` Dimension, `T` Trim, `X` Extend, `K` Split, `O` Offset, `I` Fillet, `H` Chamfer, `Y` Symbol, `Q` Text, `3` Revision Cloud, `4` Titles & Marks, `5` Note for the AI, `N` Match, `Z` Boundary Hatch, `J` Measure.
- **Drawing Control**: `Tab` type in HUD, `Shift` (hold) 45° lock, `Space` (hold) pan, `Enter` or Right-click finish, `Backspace` remove last vertex, `C` close continuous line/wall, `Esc` cancel / return to Select.
- **View & Window**: `F` Fit Drawing, `Shift+F` Fit Page, `Alt+F` Zoom Selection, `Alt+Left` Previous View, `Alt+G` Grid, `Alt+W` Line Weights, `F1` This Guide, `Ctrl+/` All Shortcuts, `Alt+1..4` Toggle Palettes, `Alt+5` Agent Panel, `Alt+6` Notes for the AI.

### Pro Drafting Tips
1. **Press-and-drag OR click-click**: Every 2-point tool supports both classic Mac press-drag-release and click-move-click.
2. **Double-click to edit**: Double-click **Text** to edit words, **Dimensions** to override text, **Symbols** to edit the definition in place, or a selected **3D view**, **Table** or **Panel Layout** to change what it is made from.
3. **Crossing vs. Window Select**: Dragging Left→Right selects only objects **completely inside** the box; dragging Right→Left selects anything **crossed** by the box.
4. **Use Graphic Guides (`U`) + `Z` Boundary Hatch**: Lay out construction grids with Guides, draw walls/lines, then click inside rooms with `Z` to hatch floor areas in one click.

---

## Quick Tutorials

### Tutorial 1: Your First Panel Job
You need a PDF of elevations made by a drawing program, not a scan, and what the job giver told you.

1. **Open the window**: `File ▸ Panel Job…`.
2. **PDF**: press **Choose PDF…** and tick the pages that have panels of this job. Press **Next**.
3. **Color**: paste the job giver's words exactly, then choose one panel type and color.
4. **Panels**: look at every page. Start with the red outlines: click one, type the true size and press **Set Size**, or press **It Is Right** or **Leave Out**. Press **Next Not Sure** until none is left. Add a missed panel with **Add a Panel**.
5. **Folds and sheets**: type only what somebody told you. Leave the rest empty, so that it becomes a question.
6. **Questions**: press **Copy Questions** and send them.
7. **Approval**: if somebody has to approve the panels first, type your company and the job and press **Make Approval Set…**. When it comes back signed, record the answer under **Record their answer**. If nobody has to approve them, clear **Panels wait until they are approved**.
8. **Files**: press **Save Whole Job…**. Open the ZIP and read `Read this first.txt`.
9. **When the answers come**: open the window again, press **Open Saved Job…** and choose the newest ZIP. Type each amount in its field, correct panels, tick what is answered, and save again.
10. **Before cutting**: compare the green panels with the sheets and press **Release** for those that are right (orange ones can't be released while they wait), and save once more. Give the shop only what is in `Released by you`, and have one test panel cut first.

### Tutorial 2: Architectural Room with Door & Hatched Floor
1. **Set Units**: Open `Layout ▸ Architectural (1'-2 1/2")`.
2. **Draw Smart Walls**: Press `W` until **Continuous** is chosen, set **Thickness** to `6"` in the Methods bar, and click out a 16' × 12' room (press `Tab` after each click to type `16'` or `12'`, and press `C` on the last corner to close the loop).
3. **Insert a Door**: Open `Window ▸ Symbols` (`Alt+4`), click **Door (single swing)**, and click on a wall. The wall automatically breaks open and draws the door swing.
4. **Adjust the Door**: Press `V`, click the wall, and drag the **centre** grip to slide the door or press `Alt+Shift+S` to flip the swing.
5. **Hatch the Floor**: Select a pattern in `Attributes` (e.g. **Diagonal** or **Wood Grain**), press `Z` (**Boundary Hatch**), and click inside the room.
6. **Dimension & Plot**: Choose `Arrange ▸ Dimension Floor Plan` to dimension the outside (`M` adds single dimensions), then press `Ctrl+P` to preview and export a vector PDF.

### Tutorial 3: Precision Mechanical Bracket
1. **Switch to Metric**: Choose `Layout ▸ Millimeters`.
2. **Base & Boss**: Press `R` (**Rectangle**) and draw a `120 mm × 60 mm` plate. Press `C` (**Circle**) and draw a `30 mm` radius circle overlapping one end.
3. **Merge with Booleans**: Press `V`, select both shapes, and choose `Arrange ▸ Union` to fuse them into one clean outline.
4. **Add Bolt Holes**: Draw two `8 mm` radius circles inside the plate, select the plate first and then the holes (`Shift+Click`), and run `Arrange ▸ Subtract (First − Rest)`.
5. **Round Corners**: Press `I` (**Fillet**), set Radius to `6 mm` in the Methods bar, and click adjacent edges.
6. **Check Area**: Press `Ctrl+I` (**Get Info**) to inspect exact area and perimeter.

### Tutorial 4: Multi-line Notes & Callouts
1. **Leader Callout**: Press `Q` until **Leader Callout** is chosen in the Methods bar. Click the arrow tip on a part, click the shoulder point, press `Enter`, and type your note.
2. **Multi-line Text**: Press `Q` (**Click to Type**), click on the drawing, type your first line, press `Shift+Enter` for a new line, and press `Enter` to finish. For long notes choose **Paragraph** instead.

### Tutorial 5: Panel Layout for a Wall
1. **New Drawing**: `File ▸ New`, then choose `Arrange ▸ Panel Layout…`.
2. **The Wall**: Name it `North elevation`, set **Wall width** to `40'` and **Wall height** to `14'`, and the panels to `4'` by `7'`.
3. **A Window**: Press **Add** beside **Windows and doors** and give it a place and a size. The preview shows the joints. Press **OK**.
4. **The Rest**: With the layout selected, choose `Arrange ▸ Panel Details…`, **Wall Sections**, **Fastening Layout** and **Panel Flat Patterns**.
5. **Change It**: Double-click the layout and make the window wider. Everything is drawn again.
6. **Plot the Set**: Press `Ctrl+P`, tick the box for all sheets in one PDF, and save. Then have an engineer and the panel shop check it.

### Tutorial 6: From a Plan to a Set of Sheets
1. **Start**: `File ▸ New from Template…`, **One-room plan**.
2. **Name the Room**: press `Q` until **Room Tag** is chosen, click inside the room and type `Bedroom`.
3. **Dimension**: `Arrange ▸ Dimension Floor Plan`.
4. **A Sheet**: press **+** beside the tabs. The new sheet has a large window and a small close-up one; press `V` to get the arrow back, click the small one's border and press **Delete view**. Press **Sheet** to give the sheet a title and number.
5. **Print**: press `Ctrl+P` and **Save PDF**. The preview and the PDF show the sheet with its window.
6. **Roof and Views**: go back to the **Model** tab. Choose `Arrange ▸ Roof Plan…` and press **OK**, then `Arrange ▸ Outside Views…` and **OK**. Press `F` to see them all. To print them too, give them sheets of their own, set each window's scale under **Scales** (48 is 1/4" = 1'-0", 96 is 1/8" = 1'-0"), and tick **All sheets in one PDF** when you print.

