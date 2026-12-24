# TemariCad Complete User Guide

## Getting Started

### Workspace Overview
TemariCad is a precision 2D CAD program modeled on classic Macintosh drafting workstations, enhanced with modern float64 geometry, smart walls, associative dimensions, and full DXF/PDF/SVG support.

- **Menu Bar (top)**: `File`, `Edit`, `View`, `Arrange`, `Layout`, `Window`, and `Guide`.
- **Methods Bar**: Context-sensitive bar below the menu bar showing the active tool's **Methods** (how clicks construct the shape) and live parameters (wall thickness, corner radius, polygon sides, fillet radius, etc.).
- **Tools Palette (left)**: 2-column tool grid. Press and hold (or **right-click**) any tool with a corner triangle to pop out its Methods, or press the tool's letter key again to cycle Methods.
- **Modifiers Palette (top-right)**: Toggle point snaps (`END`, `MID`, `CEN`, `QUAD`, `INT`, `APP`, `PERP`, `TAN`, `ON`), `ALIGN` guides, `ANG` angle lock, and `GRID` snap, plus Grid spacing and Angle step fields.
- **Layers & Attributes Palettes**: Manage layers, per-layer print scales, pen weights, dash styles, colours, hatch fills, and line endings.
- **Coordinates HUD (bottom)**: Live `X`, `Y`, `ΔX`, `ΔY`, `Length`, `Angle`, snap badge, zoom percentage (`100%` = true paper size), and tool prompts.

### Navigating the Canvas
- **Zoom**: Mouse wheel or `Ctrl+Pinch` zooms centred on the cursor. Use `Ctrl++` / `Ctrl+-`, `F` (**Fit to Drawing**), `Shift+F` (**Fit Page**), `Alt+F` (**Zoom to Selection**), or `Alt+Left` (**Previous View**).
- **Pan**: Hold `Space` and drag, middle-mouse drag, or two-finger trackpad slide.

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
| **Single Line** | `L` | **Two-Point**, **Continuous** (press `C` to close loop, `Backspace` to undo last vertex, `Enter`/right-click to finish), **Polar** (length + angle). |
| **Double Line** | `D` | **Center**, **Left**, or **Right** justified parallel lines with custom **Width** and optional **End caps**. |
| **Rectangle** | `R` | **Corner-Corner**, **Center-Corner**, **3-Point Rotated**, **Rounded** (uses **Corner radius** in Methods bar). |
| **Circle** | `C` | **Center-Radius**, **2-Point Diameter**, **3-Point**, **Tangent-Tangent-Radius (TTR)** (pick two lines/arcs/circles + set radius). |
| **Arc** | `A` | **Center-Start-End**, **3-Point**, **Start-End-Radius**, **Tangent to Entity** (starts tangent to an existing curve). |
| **Ellipse** | `E` | **Bounding Box**, **Center + Axes** (rotated). |
| **Regular Polygon** | `G` | **Center-Vertex** (inscribed), **Center-Side** (circumscribed), **Edge Length**; 3–64 sides. |
| **Spline / Freehand** | `S` | **Control Points** (clamped B-spline), **Interpolated** (passes through every clicked point), **Freehand** (press-drag-release with automatic RDP smoothing). |
| **Graphic Guide** | `U` | Infinite construction lines (never printed/plotted): **Horizontal**, **Vertical**, **Angled**, **Through Two Points**, **Perpendicular**, **Parallel**. |

---

## Editing & Booleans

### Geometry Editing Tools
- **Trim (`T`)**: Hover over any segment between intersections to preview the cut piece in highlight, then click to remove it. Works on lines, arcs, circles, rectangles, polygons, polylines, ellipses, and splines.
- **Extend (`X`)**: Click near the end of a line, arc, or open polyline to extend it to the nearest crossing boundary.
- **Split (`K`)**: Click any point on an entity (with full snapping) to split it into two separate entities.
- **Offset (`O`)**: Pick an object and click the side to offset. Set **Distance** in the Methods bar (`0` = offset through the picked point).
- **Fillet (`I`)**: Click two lines, arcs, or circles to round their corner with **Radius** (`0` creates a sharp corner). Choose **Trim Both / First / None** in the Methods bar.
- **Chamfer (`H`)**: Bevel a corner using **Distance × Distance** or **Distance + Angle**.

### Boolean Operations (`Arrange` Menu)
Select two or more closed shapes (rectangles, circles, polygons, ellipses, or closed polylines) and choose:
- **Union**: Merges all selected shapes into their combined outer boundary.
- **Subtract (First − Rest)**: Cuts the second and subsequent selected shapes out of the **first** selected shape.
- **Intersect**: Keeps only the overlapping area shared by all selected shapes.

### Transform, Arrange & Organize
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
  - **Open T**: Cleanly open a T-junction.
  - **Extend to Bar**: Extend stem walls to stop cleanly against a cross wall without mitring through.
  - **Break**: Break a crossing wall into an opening.

### Symbols & Openings (`Y`)
- **Built-in Starter Library**: Open `Window ▸ Symbols` (`Alt+4`) for architectural doors (single/double), windows, north arrow, and section mark.
- **Dropping Doors/Windows on Walls**: Placing a door or window symbol onto a wall automatically inserts a wall opening sized to the symbol. Click side sets the swing; nearer end sets the hinge.
- **Wall Styles**: Select walls and choose `Arrange ▸ Wall Style: …` (stud wall, insulated exterior, double cavity masonry, brick and block cavity). The wall's thickness becomes the sum of its layers, and layer boundaries and hatches draw on screen, in plots and in DXF export. CLI/MCP: `wall.styles`, `wall.style` (built-in or custom layers).
- **Opening Grips**: Select a wall with openings to drag the **centre** (slide along wall), **jamb** (resize width), or **swing** grip. Press `Alt+Shift+S` to flip the door swing.
- **Custom Symbols**: Select objects and run `Arrange ▸ Make Symbol` (`Ctrl+Shift+Y`). Export/import `.tcsym` symbol libraries from the Symbols palette.
- **3D Views**: `Arrange ▸ New 3D View…` draws boxes, cylinders and shapes as a 3D-looking picture, isometric or in perspective. Give each piece its real size, colour, material and layer, and drag the picture to walk around it. What hides what is worked out for you. **Double-click** a 3D view to change its pieces or its viewpoint later; it is redrawn where it stands. CLI/MCP: `draw.solids`, `solids.info`, `solids.edit`.
- **3D Walls**: `Arrange ▸ New 3D Wall…` draws a wall as on shop drawings, with its layers cut back one behind the other. Start from aluminum composite, phenolic, corrugated or screenwall panels, then change the list of layers from outside to inside: thickness, material, studs and girts with their spacing. Everything behind a layer moves along when its thickness changes. **Save…** keeps a wall for other drawings. Double-click a wall to change it. On a sheet at a small scale such as 1/4" = 1'-0" a new wall is drawn enlarged, like a detail, so its layers and notes can be read; the dimensions still show the real sizes.
- **Callouts and dimensions on 3D views**: a new 3D wall gets a callout for every layer and the thickness of the thick ones, and they follow when you change the wall. Each layer's **Callout** box holds its words; write `{thickness}` where the thickness goes. For other sizes use the Dimension tool's **3D View** method: click a named part, then click beside, below or along the depth of the view. The number is the real size, not the slanted one. CLI/MCP: `draw.callout`, `draw.dim3d`, `wall3d.notes`.
- **Tables and spec blocks**: **Arrange ▸ Table…** makes text in columns: a spec block with labels on the left and values on the right, numbered notes, or a sheet index with lines. Long text wraps in its column and pushes the next rows down. Cells copied from a spreadsheet can be pasted straight in. Double-click a selected table to change it. CLI/MCP: `draw.table`, `table.info`, `table.edit`. **Bold text** and **Arrow size** are in the Attributes palette (`style` with `bold` or `endingSize`).
- **Revisions**: **Layout ▸ Revisions…** starts a revision: its number, date and what changed go into the title block's list. The **Revision Cloud** tool is then ready: click two corners around each change. Press `3` to pick the tool later, and again for its other ways: many corners, around an object, or a triangle alone. Or right-click what changed and choose **Revision Cloud Around This**. The numbered triangle finds a free place beside the cloud, and sizes follow the scale of the sheet that shows it. When the next revision starts, the earlier clouds are put away and their triangles stay, so clouds always show what changed last; **Show** in the same window brings them back. On a set, each sheet lists only the revisions that changed something on it, plus those without marks, such as an issue for review. The small title block shows the newest one as `REV 2`. CLI/MCP: `revisions.add`, `draw.revision`, `revisions.list`, `revisions.edit`, `revisions.remove`.
- **Picture or PDF behind the drawing**: **View ▸ Picture or PDF Behind Drawing…** puts a photo, a scan or a page of a PDF behind the drawing to trace over. A PDF page comes in at its true size when **Printed at** shows the scale it was printed at; a single scale written on the page is found for you. The arrows turn the pages, each at the same place and scale, so the floors of one set lie on each other. **Set True Size…**: click two points and type their real distance. While you trace a PDF, the cursor snaps to the ends, crossings, middles and circle centres of its lines, as the **Modifiers** palette is set; **Snap to its lines** turns that off. A scan has no lines to snap to. Do **Set True Size…** for pictures, and to check a PDF, since many are shrunk to fit other paper. To give a 3D view the angle of the picture, select the view first, then **Match 3D View…** and drag at least 5 corners of the blue box onto the same corners in the picture; **Corners of** switches to one piece, such as the panels. The picture is saved with the drawing and never plotted. CLI/MCP: `underlay.set`, `underlay.info`, `underlay.remove`, `solids.match`; `export.png` with `underlay` shows it.
- **Big sheets**: paper goes up to ARCH E (36 × 48 in) in **Rulers and Drawing Size** and **Plot**. Saved PDFs are packed, so a full sheet stays small enough to email.
- **Edit Symbol in Place**: Double-click a symbol (or press `Alt+Shift+E`) to edit its geometry directly—every instance updates live in the same undo step. Press `Alt+Shift+E` again to exit.

---

## Dimensions, Text & Measure

### Associative Dimensions (`M`)
- **Methods**: **Horizontal**, **Vertical**, **Aligned**, **Chain**, **Baseline**, **Angular**, **Radius**, **Diameter**, and **Center Mark**.
- Dimensions attach to entity handles (`END`, `MID`, `CEN`, `QUAD`, vertices) and automatically update when you move, stretch, rotate, or trim the measured geometry.
- **Editing Dimensions**:
  - Drag the text grip to reposition the label.
  - Double-click a dimension (or press `Alt+Shift+T`) to enter or clear a custom **text override** while keeping associativity.
  - Press `Alt+Shift+F` to **flip** the dimension line/arrows to the opposite side.
- **Drafting Standards**: Switch between `ANSI Y14.5`, `ISO`, `DIN`, `JIS`, and `BS 308` under `Layout ▸ Standard`.
- **Dimension Settings**: `Layout ▸ Dimension Settings` changes decimals (or the nearest fraction), whether the unit is shown, text height, and arrow size and style for every dimension in the drawing. **Use Standard** goes back to the drafting standard's look. Dimensions imported from another program's DXF keep the look they had there, until you choose **Use These Settings** in the same window.

### Text & Leader Callouts (`Q`)
- **Click to Type**: Place single or multi-line text (use `\n` in text edits for multiple lines). Double-click any text entity to edit its contents; use the Methods bar for paper height, alignment, and rotation.
- **Paragraph**: For long notes. Click two corners of the space the words should fill, then type; `Enter` starts a new line, and `Ctrl+Enter` or a click elsewhere finishes. Lines break at that width by themselves, and break anew whenever the words change. Drag the grip at the end of the first line to make any text narrower or wider, or set the width in **Get Info**. The lines of a numbered note ("1. ") line up under its words.
- **Room Tag**: Switch the Text tool to **Room Tag**, click inside a closed room and type its name. The label shows the name and the net floor area inside the walls, and the area recomputes whenever the walls change (same undo step). A doorway counts only up to the face of the wall. CLI/MCP: `room.add`, `room.check`, `room.tag`, `room.update`, `room.list`.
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
- Toggle **Visible** (eye), **Locked** (padlock), **Color**, and **Scale** per layer (`1:1`, `1/4" = 1'-0"`, `1/8"`, `1"`, `1:20`, `1:50`, `1:100`, or custom).
- Double-click a layer name to rename it. Use **New**, **Delete**, **▲/▼** reorder, and **Move Selection Here**.
- *Note*: All layers share one millimeter model space so snaps and intersections work seamlessly across layers; each layer's **Scale** controls its annotation paper size and sheet scale.

### Attributes Palette (`Alt+3`)
- Sets **Pen Weight** (`0.13 mm` – `2.00 mm`), **Line Type** (Solid, Dashed, Dotted, Dash-Dot, Center, Hidden), **Colour**, **Fill Pattern**, and **Start/End Line Endings** (arrows, ticks, dots).
- When objects are selected, changing an attribute edits the selection in one undo step; when nothing is selected, it sets the defaults for new objects.

### Hatches & Boundary Hatch (`Z`)
- **13 Patterns**: Solid, Light/Dark Gray, ANSI31, Crosshatch, Steel, Brick, Concrete, Insulation, Wood, Earth, and Sand.
- **Materials**: Rock Wool, Light and Dark Wood, Brushed and Painted Metal, Sheathing and Membrane look like the real thing. They keep their real size at every layer scale. With a shape selected, pick any **Fill colour** and the **Direction** of the grain; both stay with the shape when you turn or copy it.
- **Colour Fade**: Goes smoothly from one colour to another, in any direction.
- **Boundary Hatch (`Z`)**: Click **inside any enclosed region** bounded by lines, arcs, walls, or shapes—TemariCad traces the minimal closed boundary and fills it with the active hatch pattern.

### Match Properties Eyedropper (`N`)
- Click a source object to copy its **Pen**, **Dash**, **Endings**, **Fill**, and/or **Layer** (filtered by the checkboxes in the Methods bar) onto the current selection or onto target objects you click.

---

## Files, DXF & Plotting

### Native `.tcad` Files & Auto-Recovery
- `File ▸ New` (`Ctrl+N`), `Open` (`Ctrl+O`), `Save` (`Ctrl+S`), `Save As` (`Ctrl+Shift+S`).
- **Desktop app: no file window when saving.** The first **Save** of a new drawing puts it in **Documents\TemariCAD**, named after the title in its title block, or `Untitled`. After that, Save goes to the same file, also when an agent saved it. Exports (DXF, PDF, SVG, PNG, Excel list, cutting files) go beside the drawing. A file that is already there is never replaced: the new one becomes `Plan (2).pdf`. A note on the drawing says where each file went. Use **Save As** to choose the place yourself, or turn on `File ▸ Ask Where to Save Each Time`.
- **In a browser**: exports go to your downloads. The first Save of a drawing asks for a file, because a browser only lets a page save again to a file you picked.
- **Desktop app**: a `.tcad` file linked to TemariCad opens with a double-click, in the window that is already open if there is one. Unsaved changes are only discarded if you say so, and nothing is replaced while an agent is drawing.
- Unsaved changes show a `•` in the title bar and trigger an automatic crash-recovery backup every 30 seconds.

### DXF Import & Export (`Ctrl+Shift+E`)
- **Export DXF**: Writes AutoCAD 2000 ASCII DXF with layers, ACI colours, linetypes, blocks, bulges, line endings, `HATCH` entities, and real `DIMENSION` entities. Every layout goes along as a sheet, with its paper size, viewports (scale, lock, hidden layers) and title block.
- **Open DXF**: Reads `LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `POLYLINE`, `ELLIPSE`, `SPLINE`, `XLINE`/`RAY`, `TEXT`/`MTEXT`, `INSERT`/`BLOCKS`, `HATCH`, and `DIMENSION`. Viewports on every layout come in as layout tabs with the same paper size. Other paper-space objects, such as another program's title block, are left out.

### Tracing a Raster Image
A blueprint photo, JPG, or PNG is a picture, not geometry. Trace it to DXF with openvector, then import that file.
1. Install the CLI (Node.js 22.19 or later): `npm install openvector`.
2. Trace the image. The output suffix selects the format: `npx openvector vectorize blueprint.jpg --output blueprint.dxf`.
3. The default `--dxf-mode` is `dense-lines`. For smoother curves, add `--dxf-mode splines`. Splines are heavier but smoother.
4. Import the DXF with `File ▸ Open…` (`Ctrl+O`).

Openvector (https://github.com/Microck/openvector) is a separate AGPL-3.0 tool and is not included with TemariCad.

### Sheet Setup, Title Block & Plotting (`Ctrl+P`)
- **Rulers & Drawing Size (`Alt+Shift+R`)**: Configure paper size (Letter, Legal, Tabloid, ANSI C/D, A4–A1), orientation, multi-page sheet grid (`Pages across × up`), and ruler scale.
- **Title Block (`Alt+Shift+B`)**: Set **Title**, **Drawn by**, **Date**, **Scale**, and **Sheet no.**—rendered live on the sheet and in PDF plots. Leave **Scale** blank and a layout shows the scale of its largest viewport; model space shows the active layer's.
- **Plot (`Ctrl+P`)**: Preview the sheet, choose plot scale or **Fit to one sheet**, toggle **Black and white** or **Pen widths by colour** (MacPlot-style), and export **Vector PDF** (with automatic multi-page tiling) or **True-size SVG**.
- **Layer overrides per viewport**: On a layout tab, select a viewport frame and open the Layers palette. The "Layers in the selected viewport" list freezes or recolours a layer in that window only. The sheet, PDF/SVG plots and CLI renders respect it; model space is unchanged. CLI/MCP: `viewport.layer`. (In DXF export, other programs hide the layers you froze but show recoloured ones in their own colour. TemariCad reads both back.)
- **Export PNG (`Ctrl+Alt+E`)**: Save a crisp raster image of the drawing.

---

## Agent Bridge (Local AI)

### What it does
An AI agent running on your own computer can draw in the open window: add lines, rectangles, circles, arcs, ellipses, polygons, polylines, outlines with curved sides, smooth curves and text; draw furniture and parts as a 3D-looking view from their real sizes; copy, array and mirror; line things up and space them evenly; move, rotate and scale; set pen, colour, dash and fill; offset, fillet, chamfer, trim, extend, split and combine shapes (union, subtract, intersect); add dimensions, rooms of a given inside size, walls, doors, windows and symbols; give walls a layered style; tag rooms with their name and area; set the paper size and title block; make paper layouts and add, move or rescale their viewports, hiding or recolouring layers in one; measure; switch or create layers and set their scale; look at a picture of the drawing; start a new drawing; and open, save and export (DXF, SVG, PNG, PDF). All numbers are millimetres.

Exports and pictures show model space unless the agent names a layout, whichever tab you have open. The agent can't delete layouts or viewports (Undo takes back its own) and can't change a locked viewport.

A new drawing is started as a **part** (full size) or a **building** (1:48 for feet and inches, 1:100 for metric), and every layer shares that scale. If dimensions or text come out far too big or small for the drawing, the agent is told and can fix it. It is also told when a named room has no door, or when two room names share one space because a wall is missing.

The agent can name what it draws and use that name later. The name is kept as a tag on the object. When it looks at the drawing it also gets a list, in words, of what is probably wrong: overlapping text, text that sticks out of its box, objects hidden under a later one or drawn twice, line ends that nearly meet, uneven spacing. That helps local models that can't see pictures.

A 3D-looking view is made of flat filled shapes in one group. It doesn't turn: to see the other side, the agent draws it again from there.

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
- Deleting something the agent didn't draw itself, deleting a file, opening a drawing or starting a new one over unsaved work, and saving over an existing file ask you first (**Allow / Deny**), unless you ticked **Allow save & delete without asking** in Agent Settings.
- If you change a file the agent made, it is yours from then on.
- Files the agent replaces or deletes, and unsaved drawings it deletes your objects from without asking, are kept in a folder named `.old` inside the agent folder, with the time in their name. Empty it yourself when you like.
- Locked objects, hidden or locked layers, and a symbol being edited are off limits.
- The bridge refuses web pages from other sites. Programs on your own computer could still connect to it, so only run agents you trust.

---

## Shortcuts & Pro Tips

### Essential Keys
- **Tool Letters**: `V` Select, `L` Line, `D` Double Line, `W` Wall, `B` Clean Up, `R` Rect, `C` Circle, `A` Arc, `E` Ellipse, `G` Polygon, `S` Spline, `U` Guide, `M` Dimension, `T` Trim, `X` Extend, `K` Split, `O` Offset, `I` Fillet, `H` Chamfer, `Y` Symbol, `Q` Text, `N` Match, `Z` Boundary Hatch, `J` Measure.
- **Drawing Control**: `Tab` type in HUD, `Shift` (hold) 45° lock, `Space` (hold) pan, `Enter` or Right-click finish, `Backspace` remove last vertex, `C` close continuous line/wall, `Esc` cancel / return to Select.
- **View & Window**: `F` Fit Drawing, `Shift+F` Fit Page, `Alt+F` Zoom Selection, `Alt+Left` Previous View, `Alt+G` Grid, `Alt+W` Line Weights, `Ctrl+/` Toggle Shortcut Bar, `Alt+1..4` Toggle Palettes, `Alt+5` Agent Panel.

### Pro Drafting Tips
1. **Press-and-drag OR click-click**: Every 2-point tool supports both classic Mac press-drag-release and click-move-click.
2. **Double-click to edit**: Double-click **Text** to edit words, **Dimensions** to override text, or **Symbols** to edit the definition in place.
3. **Crossing vs. Window Select**: Dragging Left→Right selects only objects **completely inside** the box; dragging Right→Left selects anything **crossed** by the box.
4. **Use Graphic Guides (`U`) + `Z` Boundary Hatch**: Lay out construction grids with Guides, draw walls/lines, then click inside rooms with `Z` to hatch floor areas in one click.

---

## Quick Tutorials

### Tutorial 1: Architectural Room with Door & Hatched Floor
1. **Set Units**: Open `Layout ▸ Architectural (1'-2 1/2")`.
2. **Draw Smart Walls**: Press `W`, set **Thickness** to `6"` in the Methods bar, and click out a 16' × 12' room (press `Tab` after each click to type `16'` or `12'`, and press `C` on the last corner to close the loop).
3. **Insert a Door**: Open `Window ▸ Symbols` (`Alt+4`), click **Door (Single)**, and click on a wall. The wall automatically breaks open and draws the door swing.
4. **Adjust the Door**: Press `V`, click the wall, and drag the **centre** grip to slide the door or press `Alt+Shift+S` to flip the swing.
5. **Hatch the Floor**: Select a pattern in `Attributes` (e.g. `ANSI31` or `Wood`), press `Z` (**Boundary Hatch**), and click inside the room.
6. **Dimension & Plot**: Press `M` (**Dimension**) to dimension the walls, then press `Ctrl+P` to preview and export a vector PDF.

### Tutorial 2: Precision Mechanical Bracket
1. **Switch to Metric**: Choose `Layout ▸ Millimeters`.
2. **Base & Boss**: Press `R` (**Rectangle**) and draw a `120 mm × 60 mm` plate. Press `C` (**Circle**) and draw a `30 mm` radius circle overlapping one end.
3. **Merge with Booleans**: Press `V`, select both shapes, and choose `Arrange ▸ Union` to fuse them into one clean outline.
4. **Add Bolt Holes**: Draw two `8 mm` radius circles inside the plate, select the plate first and then the holes (`Shift+Click`), and run `Arrange ▸ Subtract (First − Rest)`.
5. **Round Corners**: Press `I` (**Fillet**), set Radius to `6 mm` in the Methods bar, and click adjacent edges.
6. **Check Area**: Press `Ctrl+I` (**Get Info**) to inspect exact area and perimeter.

### Tutorial 3: Multi-line Notes & Callouts
1. **Leader Callout**: Press `Q` until **Leader Callout** is chosen in the Methods bar. Click the arrow tip on a part, click the shoulder point, press `Enter`, and type your note.
2. **Multi-line Text**: Press `Q` (**Click to Type**), click on the drawing, type your first line, press `Shift+Enter` for a new line, and press `Enter` to finish. For long notes choose **Paragraph** instead.

