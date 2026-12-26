// Owns the three viewport canvases, the camera, pointer/keyboard input and
// the requestAnimationFrame loop. Lives outside React: stores are read
// directly and redraws are driven by dirty flags.
import { detailsOf, openPanelDetails } from "../state/panelDetails";
import { openPanels, panelsOf } from "../state/panels";
import { openTable, tableOf } from "../state/tables";
import type { BBox, Entity, Id, PaperViewport, TextEntity } from "../kernel/types";
import { snap, type SnapResult } from "../kernel/snapEngine";
import { noteColor } from "../kernel/aiNotes";
import { openNotes, placedNotes, useNotesView } from "../state/aiNotes";
import { linesNear } from "../kernel/underlayLines";
import { entityBBox, unionBox } from "../kernel/prims";
import { dimStyleOf } from "../kernel/dimensions";
import { layersForViewport } from "../kernel/viewportLayers";
import { layoutPaper, onSheet, sheetBounds, sheetPages } from "../state/sheetModel";
import { highlightFrame, highlighted } from "../agent/highlight";
import { activeLayout, paperToModel, updateLayout, useLayoutStore, viewportAt } from "../state/layouts";
import { dragViewport, hitViewportFrame, type ViewportGrip } from "../state/viewportEdit";
import { matchShortcut } from "../input/keymap";
import { runCommand } from "../input/runCommand";
import { type Vec2, dist } from "../kernel/vec";
import { commitOnSheet, openSheet, selectOnSheet, useSheetSelection } from "../state/sheetText";
import { useDocumentStore, newId } from "../state/useDocumentStore";
import { gripsOf } from "../kernel/handles";
import { shownText } from "../kernel/textMetrics";
import { replacePatch } from "../state/ops";
import { canSelect } from "../state/selection";
import { isRoomTag, roomLabel } from "../state/roomTags";
import { expandSelection } from "../state/groups";
import { editDimensionText } from "../state/dimEdit";
import { viewOf } from "../state/solidViews";
import { openSolidView } from "../state/solidViewEdit";
import { enterSymbolEdit } from "../state/symbolEdit";
import { useToolStore } from "../state/useToolStore";
import { useCursorStore } from "../state/useCursorStore";
import { methodDef, type Shape } from "../tools/defs";
import { DrawTool, SelectTool, type PointerInfo, type Tool, type ToolContext } from "../tools/runtime";
import { type Camera, fitBox, panBy, screenToWorld, viewBox, worldToScreen, zoomAt } from "./camera";
import {
  CLASSIC,
  type DrawContext,
  drawCrosshair,
  drawEntities,
  drawGrid,
  drawPaperSpace,
  drawTitleBlock,
  drawUnderlay,
  pictureReader,
  drawGuides,
  drawHandles,
  drawNote,
  onNoteBadge,
  drawSnapBadge,
  handlePoints,
  setupCanvas,
  strokeEntity,
  viewportScreen,
} from "./render";

const PICK_PX = 8;
/** Grid on a sheet, in millimetres: also how far an arrow key moves words. */
const PAPER_STEP = 1;

/** True while a modal dialog or overlay is open (canvas shortcuts must stand down). */
/** Zoom factor for a wheel event: pixels, lines (deltaMode 1) or pages (deltaMode 2). */
export function wheelZoomFactor(deltaY: number, deltaMode: number, ctrl: boolean): number {
  const k = deltaMode === 2 ? 0.5 : deltaMode === 1 ? 0.05 : 0.0015;
  return Math.exp(-deltaY * k * (ctrl ? 4 : 1));
}

/**
 * Does a wheel event zoom (pinch, a mouse-wheel tick) rather than pan (a trackpad's two-finger slide)?
 * `deltaMode` is read first: Firefox reports a mouse wheel in lines only when it is. A big pure-vertical
 * pixel delta reads as a wheel tick, except when the legacy `wheelDeltaY` is three times `deltaY`,
 * which is how Chromium and WebKit report trackpad scrolling, so a long trackpad flick still pans.
 */
export function isWheelZoom(ev: { ctrlKey: boolean; deltaMode: number; deltaX: number; deltaY: number; wheelDeltaY?: number }): boolean {
  if (ev.ctrlKey || ev.deltaMode !== 0) return true;
  if (ev.deltaX !== 0 || Math.abs(ev.deltaY) < 50) return false;
  const legacy = ev.wheelDeltaY;
  const trackpad = typeof legacy === "number" && legacy !== 0 && Math.abs(legacy + 3 * ev.deltaY) <= 3;
  return !trackpad;
}

const AGENT_MARK = "#1a9c3a";

export function modalOpen(doc: Document = document): boolean {
  return !!doc.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal-overlay');
}

export class ViewportController {
  cam: Camera = { cx: 0, cy: 0, zoom: 1, width: 1, height: 1 };
  private tool: Tool;
  /** The same command at work on the sheet of paper instead of the drawing. Only the tools that can: Select and Text. */
  private paperTool: Tool | null = null;
  /** The pointer, or the command in progress, belongs to the sheet and not to a window on the drawing. */
  private onPaper = false;
  private dirty = { grid: true, static: true, overlay: true };
  private raf = 0;
  private pointer: { screen: Vec2; shift: boolean; alt: boolean; ctrl: boolean } | null = null;
  private lastInfo: PointerInfo | null = null;
  /** A press was delivered to the tool and its release hasn't been yet. */
  private toolDown = false;
  private lastSnap: SnapResult | null = null;
  private panning: { x: number; y: number; button: number } | null = null;
  private spaceDown = false;
  private anchors: Vec2[] = [];
  /** Vertices clicked or typed during the active command; snap as END only while a tool is busy. */
  private commandPoints: Vec2[] = [];
  /** Paper-space drag of a viewport frame. Committed once, on release. */
  private vpDrag: { grip: ViewportGrip; origin: PaperViewport; start: Vec2 } | null = null;
  private vpLive: PaperViewport | null = null;
  private unsubs: (() => void)[] = [];
  private ro: ResizeObserver;

  constructor(
    private host: HTMLElement,
    private grid: HTMLCanvasElement,
    private stat: HTMLCanvasElement,
    private over: HTMLCanvasElement,
  ) {
    this.tool = this.makeTool();
    this.paperTool = this.makePaperTool();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    // Until the page can be framed, sit near the origin instead of a blank zoom.
    if (!this.seenSize) this.cam = { ...this.cam, zoom: 0.08, cx: 2000, cy: 1500 };

    this.unsubs.push(
      useDocumentStore.subscribe((s, prev) => {
        // Another drawing replaced this one: a half-finished command points at entities that no longer exist.
        if (s.loadSeq !== prev.loadSeq) {
          this.cancelTools();
          this.toolDown = false;
          this.anchors = [];
          this.commandPoints = [];
          this.clearZoomWindow();
          // A paper-space viewport drag holds a viewport from the old drawing.
          const dragging = !!(this.vpDrag || this.vpLive);
          this.vpDrag = null;
          this.vpLive = null;
          if (dragging) this.mark("static", "overlay");
          else this.mark("overlay");
        }
        if (s.version !== prev.version) {
          this.anchors = [];
          // A command that just committed (or an undo) leaves no command in progress to track points for.
          if (!this.cur.busy()) this.commandPoints = [];
          this.mark("grid", "static", "overlay");
        }
        if (s.selection !== prev.selection) this.mark("overlay");
      }),
      useToolStore.subscribe((s, prev) => {
        if (s.tool !== prev.tool || s.methods[s.tool] !== prev.methods[prev.tool]) {
          this.cancelTools();
          this.toolDown = false;
          this.tool = this.makeTool();
          this.paperTool = this.makePaperTool();
          this.anchors = [];
          this.commandPoints = [];
          this.clearZoomWindow();
        }
        if (s.settings !== prev.settings) this.mark("grid", "static");
        this.mark("overlay");
      }),
      useLayoutStore.subscribe((s, prev) => {
        if (s.activeId !== prev.activeId) {
          this.paperTool?.cancel();
          this.setOnPaper(false);
          this.fitSheet();
        }
        this.mark("grid", "static", "overlay");
      }),
      useSheetSelection.subscribe(() => this.mark("overlay")),
      useNotesView.subscribe(() => this.mark("overlay")),
    );

    over.addEventListener("pointerdown", this.onDown);
    over.addEventListener("pointermove", this.onMove);
    over.addEventListener("pointerup", this.onUp);
    over.addEventListener("pointerleave", this.onLeave);
    over.addEventListener("dblclick", this.onDbl);
    over.addEventListener("wheel", this.onWheel, { passive: false });
    over.addEventListener("contextmenu", this.onContext);
    window.addEventListener("blur", this.onBlur);
    over.addEventListener("pointercancel", this.onCancel);
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("temaricad:fit", this.onFit);
    window.addEventListener("temaricad:fit-sheet", this.onFitSheet);
    this.loop();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.unsubs.forEach((u) => u());
    // Every listener must go: React StrictMode mounts twice in dev, and a disposed
    // controller left listening would act on clicks a second time.
    const o = this.over;
    o.removeEventListener("pointerdown", this.onDown);
    o.removeEventListener("pointermove", this.onMove);
    o.removeEventListener("pointerup", this.onUp);
    o.removeEventListener("pointerleave", this.onLeave);
    o.removeEventListener("dblclick", this.onDbl);
    o.removeEventListener("wheel", this.onWheel);
    o.removeEventListener("contextmenu", this.onContext);
    window.removeEventListener("blur", this.onBlur);
    o.removeEventListener("pointercancel", this.onCancel);
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("temaricad:fit", this.onFit);
    window.removeEventListener("temaricad:fit-sheet", this.onFitSheet);
  }

  // ------------------------------------------------------------ tools

  private toolContext(): ToolContext {
    return {
      doc: () => useDocumentStore.getState().doc,
      index: () => useDocumentStore.getState().index,
      commit: (p) => useDocumentStore.getState().commit(p),
      selection: () => useDocumentStore.getState().selection,
      setSelection: (ids) => useDocumentStore.getState().setSelection(ids),
      settings: () => useToolStore.getState().settings,
      tolerance: () => PICK_PX / this.pickZoom(),
      newId: () => newId(),
      openText: (pos, initial, onCommit, opts) => this.openTextEditor(pos, initial, onCommit, opts),
      layerHidden: (layerId) => {
        const layout = this.currentLayout();
        const vp = layout && this.pointer ? viewportAt(layout, screenToWorld(this.cam, this.pointer.screen)) : undefined;
        if (!vp) return false;
        const l = layersForViewport(useDocumentStore.getState().doc.layers, vp).find((x) => x.id === layerId);
        return !!l && (l.frozen === true || !l.visible);
      },
    };
  }

  /** What a tool works on when it works on the open sheet: its words, in paper millimetres. */
  private paperContext(): ToolContext {
    const store = useDocumentStore.getState;
    let typingOn: Id | undefined;
    return {
      doc: () => openSheet()?.doc ?? store().doc,
      index: () => openSheet()?.index ?? store().index,
      commit: (p) => commitOnSheet(p),
      commitText: (p) => commitOnSheet(p, typingOn),
      selection: () => useSheetSelection.getState().ids,
      setSelection: selectOnSheet,
      settings: () => ({ ...useToolStore.getState().settings, gridSpacing: PAPER_STEP, selectFilter: "all" }),
      tolerance: () => PICK_PX / this.cam.zoom,
      newId: () => newId(),
      openText: (pos, initial, onCommit, opts) => {
        typingOn = this.currentLayout()?.id;
        this.openTextEditor(pos, initial, onCommit, { ...opts, onPaper: true });
      },
    };
  }

  private makePaperTool(): Tool | null {
    const { tool, methods } = useToolStore.getState();
    if (tool === "select") return new SelectTool(this.paperContext(), methods.select as "pick" | "lasso" | "polygon");
    // A room tag needs the walls of the drawing.
    return tool === "text" && methods.text !== "room" ? new DrawTool(methodDef(tool, methods[tool]), this.paperContext()) : null;
  }

  /** The tool that the pointer is working with. */
  private get cur(): Tool {
    return this.onPaper && this.paperTool ? this.paperTool : this.tool;
  }

  /** The tool that gets the keys: words selected on the sheet come first. */
  private get keyTool(): Tool {
    const { paperTool } = this;
    const words = paperTool instanceof SelectTool && !this.tool.busy() && !!this.currentLayout() && useSheetSelection.getState().ids.size > 0;
    return paperTool && (paperTool.busy() || words) ? paperTool : this.cur;
  }

  private cancelTools() {
    this.tool.cancel();
    this.paperTool?.cancel();
  }

  private setOnPaper(on: boolean) {
    if (on === this.onPaper) return;
    this.onPaper = on;
    this.anchors = [];
    this.commandPoints = [];
    this.lastSnap = null;
    this.lastInfo = null;
  }

  private wordsAt(p: Vec2): TextEntity | null {
    const sheet = openSheet();
    const hit = sheet?.index.nearest(p, PICK_PX / this.cam.zoom, (e) => canSelect(sheet.doc, e))[0]?.entity;
    return hit?.kind === "text" ? hit : null;
  }

  /**
   * Decide whether the pointer is on the sheet or in a window on the drawing, unless a command is under way.
   * New words always go on the sheet, as they do in other CAD programs. A callout goes where its arrow points.
   * Returns true when it is on words of the sheet, which are above everything else.
   */
  private route(): boolean {
    if (this.tool.busy() || this.paperTool?.busy()) return false;
    const layout = this.currentLayout();
    if (!layout || !this.paperTool || !this.pointer) {
      this.setOnPaper(false);
      return false;
    }
    const p = screenToWorld(this.cam, this.pointer.screen);
    const { tool, methods } = useToolStore.getState();
    const typing = tool === "text" && methods.text !== "leader";
    const words = tool === "select" && methods.select !== "polygon" && (!!this.wordsAt(p) || this.gripAt(p));
    this.setOnPaper(typing || words || !viewportAt(layout, p));
    return words;
  }

  private gripAt(p: Vec2): boolean {
    const sheet = openSheet();
    if (!sheet) return false;
    const { units, standard, dimStyle } = sheet.doc;
    return [...useSheetSelection.getState().ids].some((id) => {
      const e = sheet.index.get(id);
      return !!e && gripsOf(e, { scale: 1, units, standard, dimStyle }).some((g) => dist(g.p, p) <= PICK_PX / this.cam.zoom);
    });
  }

  /** `opts` sizes the editor for existing text (its own height and layer); new text uses the tool's height on the active layer. */
  private openTextEditor(worldPos: Vec2, initial: string, onCommit: (text: string) => void, opts: { height?: number; layerId?: Id; width?: number; onPaper?: boolean } = {}) {
    const s = opts.onPaper ? worldToScreen(this.cam, worldPos) : this.screenOf(worldPos);
    const ts = useToolStore.getState().settings;
    const ds = useDocumentStore.getState().doc;
    const layer = ds.layers.find((l) => l.id === (opts.layerId ?? ds.activeLayerId));
    const layout = this.currentLayout();
    const vp = layout ? (this.pointer && viewportAt(layout, screenToWorld(this.cam, this.pointer.screen))) || layout.viewports[0] : undefined;
    const viewZoom = vp && !opts.onPaper ? this.cam.zoom / vp.scale : this.cam.zoom;
    const fontZoom = viewZoom * (opts.onPaper ? 1 : (layer?.scale ?? 1));
    const height = (opts.height ?? ts.textHeight) * fontZoom;
    const fontSizePx = Math.max(11, Math.min(48, height));
    // As wide in letters as the words will be, so the lines break in the same places.
    const widthPx = opts.width ? (opts.width * viewZoom * fontSizePx) / height : undefined;
    window.dispatchEvent(
      new CustomEvent("temaricad:text-edit", {
        detail: { x: s.x, y: s.y, initial, fontSizePx, widthPx, onCommit },
      }),
    );
  }

  private makeTool(): Tool {
    const { tool, methods } = useToolStore.getState();
    if (tool === "select") return new SelectTool(this.toolContext(), methods.select as "pick" | "lasso" | "polygon");
    return new DrawTool(methodDef(tool, methods[tool]), this.toolContext());
  }

  /** Called by the HUD when the user types a point. */
  typedPoint(p: Vec2) {
    this.cur.typed(p);
    this.recordCommandPoint();
    this.mark("overlay");
  }

  private recordCommandPoint() {
    if (!this.cur.busy()) {
      this.commandPoints = [];
      return;
    }
    const f = this.cur.from();
    if (f) this.commandPoints = [f, ...this.commandPoints.filter((a) => dist(a, f) > 1e-9)].slice(0, 6);
  }

  private isFreehand(): boolean {
    const { tool, methods } = useToolStore.getState();
    if (tool === "select") return false;
    return !!methodDef(tool, methods[tool]).freehand;
  }

  toolBusy() {
    return this.cur.busy();
  }

  /** Enter or Space from the command line: finish the command in progress. */
  finishCommand() {
    this.cur.key("Enter");
    if (!this.cur.busy()) this.commandPoints = [];
    this.mark("overlay");
  }

  cancelCurrentTool() {
    this.anchors = [];
    this.commandPoints = [];
    this.clearZoomWindow();
    this.cancelTools();
    this.mark("overlay");
  }

  currentFrom(): Vec2 | undefined {
    return this.cur.from();
  }

  // ------------------------------------------------------------ view commands

  private viewHistory: Camera[] = [];

  private pushView() {
    this.viewHistory.push({ ...this.cam });
    if (this.viewHistory.length > 20) this.viewHistory.shift();
  }

  zoomBy(f: number) {
    this.cam = zoomAt(this.cam, { x: this.cam.width / 2, y: this.cam.height / 2 }, f);
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  zoomFit() {
    if (this.currentLayout()) return this.fitSheet();
    const { doc } = useDocumentStore.getState();
    let box = null;
    const layers = new Map(doc.layers.map((l) => [l.id, l]));
    // Skip the instance hidden behind an in-place edit buffer, not the buffer itself (as frame() does).
    const editing = new Set(doc.entities.flatMap((e) => (e.bufferInst ? [e.bufferInst] : [])));
    for (const e of doc.entities) {
      const layer = layers.get(e.layerId);
      if (layer?.visible === false || layer?.frozen || editing.has(e.id)) continue;
      const b = entityBBox(e, useDocumentStore.getState().index.ctx);
      if (b) box = box ? unionBox(box, b) : b;
    }
    if (!box) return this.fitSheet();
    this.pushView();
    this.cam = fitBox(this.cam, box);
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  zoomSelection() {
    if (this.currentLayout()) return this.fitSheet();
    const { doc, index, selection } = useDocumentStore.getState();
    let box = null;
    for (const e of doc.entities) {
      if (!selection.has(e.id)) continue;
      const b = entityBBox(e, index.ctx);
      if (b) box = box ? unionBox(box, b) : b;
    }
    if (!box) return;
    this.pushView();
    this.cam = fitBox(this.cam, box);
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  /** Select these objects of the model and bring them into view, or the place on them that matters. */
  showPlace(ids: Id[], at?: Vec2) {
    useToolStore.getState().setTool("select");
    if (this.currentLayout()) useLayoutStore.getState().setActive(null);
    const { doc, index, setSelection } = useDocumentStore.getState();
    const some = new Set(ids);
    const list = doc.entities.filter((e) => some.has(e.id));
    const box = list.map((e) => entityBBox(e, index.ctx)).reduce((a, b) => (a && b ? unionBox(a, b) : (a ?? b)), null) ?? (at ? { minX: at.x - 2000, maxX: at.x + 2000, minY: at.y - 2000, maxY: at.y + 2000 } : null);
    if (!box) return;
    setSelection(list.filter((e) => canSelect(doc, e)).map((e) => e.id));
    const by = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1) / 8;
    this.pushView();
    this.cam = fitBox(this.cam, at ? { minX: at.x - by, minY: at.y - by, maxX: at.x + by, maxY: at.y + by } : { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by });
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  /** Bring a place of the model into view, with room around it. */
  showBox(box: BBox) {
    if (this.currentLayout()) useLayoutStore.getState().setActive(null);
    const [w, h] = [box.maxX - box.minX, box.maxY - box.minY];
    // A point has no size: what can be seen at once stays about as much as it was.
    const by = Math.max(w, h) || 100 / this.cam.zoom;
    this.pushView();
    this.cam = fitBox(this.cam, { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by });
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  /** Go to something found: open its sheet, or the model, and bring it into view with room around it. */
  showObject(id: Id | undefined, sheet: Id | undefined) {
    useToolStore.getState().setTool("select");
    if ((this.currentLayout()?.id ?? null) !== (sheet ?? null)) useLayoutStore.getState().setActive(sheet ?? null);
    const { doc, index, setSelection } = useDocumentStore.getState();
    const layout = this.currentLayout();
    const e = id === undefined ? undefined : layout ? onSheet(layout).find((x) => x.id === id) : index.get(id);
    if (!e) return this.fitSheet();
    // A table is found as a whole.
    const group = e.kind === "text" && e.table ? doc.entities.filter((x) => x.groups?.at(-1) === e.groups?.at(-1)) : [e];
    const box = group.map((x) => entityBBox(x, layout ? openSheet()?.index.ctx : index.ctx)).reduce((a, b) => (a && b ? unionBox(a, b) : (a ?? b)));
    if (!box) return;
    if (layout) {
      setSelection([]);
      selectOnSheet([e.id]);
    } else setSelection(group.filter((x) => canSelect(doc, x)).map((x) => x.id));
    const [w, h] = [box.maxX - box.minX, box.maxY - box.minY];
    // Room for what is around it; a short word gets more, or it would fill the screen.
    const line = e.kind === "text" && !e.table ? h / shownText(e).split("\n").length : 0;
    const by = Math.max(w / 2, h / 2, 8 * line);
    this.pushView();
    this.cam = fitBox(this.cam, { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by });
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  previousView() {
    const prev = this.viewHistory.pop();
    if (!prev) return;
    this.cam = { ...prev, width: this.cam.width, height: this.cam.height };
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  private zoomWin: { start?: Vec2; cur?: Vec2 } | null = null;

  /** Leave zoom-window mode, restoring the normal cursor. */
  private clearZoomWindow() {
    this.zoomWin = null;
    this.over.style.cursor = "";
  }

  startZoomWindow() {
    this.zoomWin = {};
    this.over.style.cursor = "crosshair";
    this.mark("overlay");
  }

  currentView() {
    return { cx: this.cam.cx, cy: this.cam.cy, zoom: this.cam.zoom };
  }

  restoreView(v: { cx: number; cy: number; zoom: number }) {
    // Saved views are model-space cameras: leave any paper layout so they do not strand the paper camera.
    if (this.currentLayout()) useLayoutStore.getState().setActive(null);
    this.pushView();
    this.cam = { ...this.cam, cx: v.cx, cy: v.cy, zoom: v.zoom };
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  /** Frame the sheet (every page), or the paper when a layout tab is open. */
  fitSheet() {
    const doc = useDocumentStore.getState().doc;
    const layout = this.currentLayout();
    const paper = layout ? layoutPaper(doc, layout) : null;
    const b = paper ? { minX: 0, minY: 0, maxX: paper.w, maxY: paper.h } : sheetBounds(doc);
    this.cam = fitBox(this.cam, b, 28);
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  private onFit = () => {
    const n = useDocumentStore.getState().doc.entities.filter((e) => e.kind !== "guide").length;
    if (n) this.zoomFit();
    else this.fitSheet();
  };

  private onFitSheet = () => this.fitSheet();

  private publishView() {
    const c = this.cam;
    useCursorStore.getState().set({ view: { cx: c.cx, cy: c.cy, zoom: c.zoom, width: c.width, height: c.height }, zoom: c.zoom });
  }

  // ------------------------------------------------------------ input

  private info(ev: { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const r = this.over.getBoundingClientRect();
    this.pointer = { screen: { x: ev.clientX - r.left, y: ev.clientY - r.top }, shift: ev.shiftKey, alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey };
    if (this.zoomWin?.start) {
      this.zoomWin.cur = screenToWorld(this.cam, this.pointer.screen);
      this.mark("overlay");
      return;
    }
    return this.computeInfo();
  }

  private currentLayout() {
    return activeLayout(useDocumentStore.getState().doc);
  }

  /** The open layout, with an in-progress viewport drag drawn in place of the saved frame. */
  private shownLayout() {
    const layout = this.currentLayout();
    if (!layout || !this.vpLive) return layout;
    return { ...layout, viewports: layout.viewports.map((v) => (v.id === this.vpLive!.id ? this.vpLive! : v)) };
  }

  /** Border of a paper viewport: select it, and start a move or resize unless it is locked. */
  private beginViewportDrag(ev: PointerEvent): boolean {
    // Drawing tools and in-progress commands must be able to place points near a viewport frame.
    if (useToolStore.getState().tool !== "select" || this.tool.busy()) return false;
    const layout = this.currentLayout();
    if (!layout) return false;
    const r = this.over.getBoundingClientRect();
    const screen = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    this.pointer = { screen, shift: ev.shiftKey, alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey };
    const paper = screenToWorld(this.cam, screen);
    const hit = hitViewportFrame(layout, paper);
    if (!hit) {
      if (useLayoutStore.getState().selectedVpId) useLayoutStore.getState().setSelected(null);
      return false;
    }
    const vp = layout.viewports.find((v) => v.id === hit.id);
    if (!vp) return false;
    useLayoutStore.getState().setSelected(hit.id);
    if (!vp.locked) this.vpDrag = { grip: hit.grip, origin: vp, start: paper };
    ev.preventDefault();
    this.mark("overlay");
    return true;
  }

  private finishViewportDrag(): boolean {
    if (!this.vpDrag) return false;
    const layout = this.currentLayout();
    if (layout && this.vpLive) {
      updateLayout({ ...layout, viewports: layout.viewports.map((v) => (v.id === this.vpLive!.id ? this.vpLive! : v)) });
    }
    this.vpDrag = null;
    this.vpLive = null;
    this.mark("static", "overlay");
    return true;
  }

  /** Camera-space point, and the model point when a layout viewport is under the cursor. */
  private modelAt(screen: Vec2): { p: Vec2; inViewport: boolean; tolZoom: number } {
    const cameraPt = screenToWorld(this.cam, screen);
    const layout = this.currentLayout();
    if (!layout) return { p: cameraPt, inViewport: true, tolZoom: this.cam.zoom };
    const vp = viewportAt(layout, cameraPt);
    if (!vp) return { p: cameraPt, inViewport: false, tolZoom: this.cam.zoom };
    return { p: paperToModel(vp, cameraPt), inViewport: true, tolZoom: this.cam.zoom / vp.scale };
  }

  private pickZoom() {
    if (!this.pointer) return this.cam.zoom;
    return this.modelAt(this.pointer.screen).tolZoom;
  }

  /** Screen position of a model point. In a layout it goes through the viewport under the cursor. */
  private screenOf(world: Vec2): Vec2 {
    const layout = this.currentLayout();
    if (!layout) return worldToScreen(this.cam, world);
    const vp = (this.pointer && viewportAt(layout, screenToWorld(this.cam, this.pointer.screen))) || layout.viewports[0];
    if (!vp) return worldToScreen(this.cam, world);
    const box = viewportScreen(this.cam, vp);
    const local = worldToScreen(box.cam, world);
    return { x: box.x + local.x, y: box.y + local.y };
  }

  /** Snap the current pointer. Shared by events and the frame loop. */
  private computeInfo(): PointerInfo | null {
    if (!this.pointer) return null;
    const { screen, shift, alt, ctrl } = this.pointer;
    this.route();
    const sheet = this.onPaper ? openSheet() : null;
    const placed = sheet ? { p: screenToWorld(this.cam, screen), inViewport: true, tolZoom: this.cam.zoom } : this.modelAt(screen);
    if (!placed.inViewport) {
      this.lastSnap = null;
      this.lastInfo = null;
      return null;
    }
    const raw = placed.p;
    const ts = useToolStore.getState();
    const ds = useDocumentStore.getState();
    // In paper space a viewport can freeze layers for itself: snap only to what that viewport shows.
    const layout = this.currentLayout();
    const vp = layout && !sheet ? viewportAt(layout, screenToWorld(this.cam, screen)) : undefined;
    const tool = this.cur;
    const layers = new Map((vp ? layersForViewport(ds.doc.layers, vp) : ds.doc.layers).map((l) => [l.id, l]));
    const from = tool.from();
    const modifiers = { ...ts.modifiers };
    // Shift constrains to 45° steps (or the angle-lock step if that modifier is on).
    if (shift && from) modifiers.angle = true;
    const angleStep = ((modifiers.angle && !ts.modifiers.angle ? 45 : ts.settings.angleStep) * Math.PI) / 180;
    const editing = new Set(ds.doc.entities.flatMap((e) => (e.bufferInst ? [e.bufferInst] : [])));
    const wantsSnap = tool.wantsSnap();
    const snapped = snap(raw, sheet?.index ?? ds.index, { modifiers, tolerance: PICK_PX / placed.tolZoom, grid: { spacing: sheet ? PAPER_STEP : ts.settings.gridSpacing }, angleStep }, {
      from,
      anchors: this.anchors,
      under: layout ? undefined : linesNear(ds.doc.underlay), // it doesn't show on sheets
      exclude: tool.snapExclude() as Set<Id> | undefined,
      filter: (e) => {
        const layer = layers.get(e.layerId);
        return e.kind !== "dimension" && !editing.has(e.id) && layer?.visible !== false && !layer?.frozen;
      },
    });
    let res = wantsSnap ? snapped : null;
    const busy = tool.busy();
    // Earlier clicks of this command snap like endpoints, so a polygon can close on its first vertex.
    // The point just placed (`from`) is excluded, or the cursor would stick to it.
    if (busy && this.commandPoints.length) {
      const tol = PICK_PX / placed.tolZoom;
      let hit: Vec2 | null = null;
      let best = tol;
      for (const a of this.commandPoints) {
        if (from && dist(a, from) <= 1e-6) continue;
        const d = dist(raw, a);
        if (d <= best) {
          best = d;
          hit = a;
        }
      }
      if (hit && (!res || res.kind === "none" || res.kind === "grid" || res.kind === "alignment" || res.kind === "track" || dist(res.point, raw) >= best)) {
        res = { point: hit, kind: "endpoint", label: "END", entityIds: [], guides: [] };
      }
    }
    this.lastSnap = wantsSnap ? res : snapped.guides.length ? snapped : null;
    if (["endpoint", "midpoint", "center", "intersection", "quadrant"].includes(snapped.kind)) {
      if (!this.anchors.some((a) => dist(a, snapped.point) < 1e-9)) this.anchors = [snapped.point, ...this.anchors].slice(0, 8);
    }
    const info: PointerInfo = { p: wantsSnap ? (res?.point ?? raw) : raw, raw, screen, shift, alt, ctrl, ids: wantsSnap ? res?.entityIds : undefined };
    this.lastInfo = info;
    return info;
  }

  private onDown = (ev: PointerEvent) => {
    if (ev.button === 0 || ev.button === 1) this.over.setPointerCapture(ev.pointerId);
    if (ev.button === 1 || (ev.button === 0 && this.spaceDown)) {
      this.panning = { x: ev.clientX, y: ev.clientY, button: ev.button };
      ev.preventDefault();
      return;
    }
    if (ev.button !== 0) return;
    // Zoom Window works in camera space (paper on a layout tab, model otherwise), so handle it first.
    if (this.zoomWin) {
      const r = this.over.getBoundingClientRect();
      const screen = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      this.pointer = { screen, shift: ev.shiftKey, alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey };
      const w = screenToWorld(this.cam, screen);
      this.zoomWin = { start: w, cur: w };
      this.mark("overlay");
      return;
    }
    const box = this.over.getBoundingClientRect();
    this.pointer = { screen: { x: ev.clientX - box.left, y: ev.clientY - box.top }, shift: ev.shiftKey, alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey };
    const note = this.noteAt(this.pointer.screen);
    if (note !== null) {
      useNotesView.setState({ picked: note });
      openNotes();
      return;
    }
    if (this.route()) useLayoutStore.getState().setSelected(null);
    else if (this.beginViewportDrag(ev)) return;
    const info = this.info(ev);
    if (!info) return;
    this.toolDown = true;
    // Things are selected on the sheet or in the drawing, never in both.
    if (this.onPaper) useDocumentStore.getState().setSelection([]);
    else selectOnSheet([]);
    this.cur.down(info);
    this.recordCommandPoint();
    this.mark("overlay");
  };

  private onMove = (ev: PointerEvent) => {
    if (this.panning) {
      this.cam = panBy(this.cam, ev.clientX - this.panning.x, ev.clientY - this.panning.y);
      this.panning = { ...this.panning, x: ev.clientX, y: ev.clientY };
      this.publishView();
      this.mark("grid", "static", "overlay");
      return;
    }
    const r = this.over.getBoundingClientRect();
    this.pointer = { screen: { x: ev.clientX - r.left, y: ev.clientY - r.top }, shift: ev.shiftKey, alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey };
    if (this.vpDrag) {
      this.vpLive = dragViewport(this.vpDrag.origin, this.vpDrag.grip, this.vpDrag.start, screenToWorld(this.cam, this.pointer.screen));
      this.mark("static", "overlay");
      return;
    }
    if (this.zoomWin?.start) {
      this.zoomWin.cur = screenToWorld(this.cam, this.pointer.screen);
      this.mark("overlay");
      return;
    }
    // Freehand needs every sample; everything else snaps once per frame.
    const coalesced = typeof ev.getCoalescedEvents === "function" ? ev.getCoalescedEvents() : [];
    if (coalesced.length > 1 && this.tool.busy() && this.isFreehand()) {
      for (const c of coalesced) {
        const placed = this.modelAt({ x: c.clientX - r.left, y: c.clientY - r.top });
        if (placed.inViewport) this.tool.move({ p: placed.p, raw: placed.p, screen: { x: c.clientX - r.left, y: c.clientY - r.top }, shift: ev.shiftKey, alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey });
      }
    }
    this.mark("overlay");
  };

  private onUp = (ev: PointerEvent) => {
    if (this.panning) {
      // Only the button that started the pan ends it; another button coming up mid-pan is not ours.
      if (ev.button === this.panning.button) this.panning = null;
      return;
    }
    if (ev.button !== 0) return;
    if (this.zoomWin) {
      const r = this.over.getBoundingClientRect();
      const screen = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      this.pointer = { screen, shift: ev.shiftKey, alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey };
      if (this.zoomWin.start) {
        const a = this.zoomWin.start;
        const b = screenToWorld(this.cam, screen);
        if (Math.abs(a.x - b.x) > 1e-3 && Math.abs(a.y - b.y) > 1e-3) {
          this.pushView();
          this.cam = fitBox(this.cam, { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) }, 16);
          this.publishView();
          this.mark("grid", "static", "overlay");
        }
      }
      this.clearZoomWindow();
      this.mark("overlay");
      return;
    }
    if (this.finishViewportDrag()) return;
    const info = this.info(ev);
    if (info) {
      // Deliver the final position before the release (moves are otherwise once per frame).
      const tool = this.cur;
      if (tool.busy()) tool.move(info);
      this.toolDown = false;
      tool.up(info);
    } else if (this.toolDown) {
      // Released outside every viewport (layout tab): finish the drag where it last was, so the tool never stays stuck.
      this.toolDown = false;
      if (this.lastInfo) this.cur.up(this.lastInfo);
      else this.cur.cancel();
    }
    if (!this.cur.busy()) this.commandPoints = [];
    this.mark("overlay");
  };

  private onLeave = () => {
    if (!this.cur.busy()) {
      this.pointer = null;
      this.lastInfo = null;
      this.mark("overlay");
    }
  };

  /** Entities a double-click or right-click may pick: selectable, and not the in-place symbol edit copies. */
  private pickable() {
    const ds = useDocumentStore.getState();
    const editing = new Set(ds.doc.entities.flatMap((e) => (e.bufferInst ? [e.bufferInst] : [])));
    const layout = this.currentLayout();
    const vp = layout && this.pointer ? viewportAt(layout, screenToWorld(this.cam, this.pointer.screen)) : undefined;
    const layers = vp ? new Map(layersForViewport(ds.doc.layers, vp).map((l) => [l.id, l])) : null;
    return (e: Entity) => !editing.has(e.id) && canSelect(ds.doc, e) && !(layers && layers.get(e.layerId)?.frozen);
  }

  /** Type over words that are there. `onPaper`: they are on the open sheet, not in the drawing. */
  private editWords(e: TextEntity, onPaper: boolean) {
    const { loadSeq, doc } = useDocumentStore.getState();
    const sheet = onPaper ? this.currentLayout()?.id : undefined;
    const save = (text: string) => {
      // They may have been deleted or changed while the editor was open.
      const st = useDocumentStore.getState();
      if (st.loadSeq !== loadSeq) return;
      const layout = st.doc.layouts?.find((l) => l.id === sheet);
      const live = (sheet ? (layout ? onSheet(layout) : []) : st.doc.entities).find((x) => x.id === e.id);
      if (live?.kind !== "text" || !canSelect(st.doc, live)) return;
      if (isRoomTag(live)) {
        // A room tag's text is generated (name + area): edit the name and let the label follow.
        const name = text.trim();
        if (!name || name === live.room.name) return;
        const room = { ...live.room, name };
        st.commit(replacePatch("Edit Room Tag", [[live, { ...live, room, text: roomLabel(room, room.area, st.doc.units) }]]));
      } else if (text !== live.text) {
        const patch = replacePatch("Edit Text", [[live, { ...live, text }]]);
        if (sheet) commitOnSheet(patch, sheet);
        else st.commit(patch);
      }
    };
    const width = (e.wrap ?? 0) * (onPaper ? 1 : (doc.layers.find((l) => l.id === e.layerId)?.scale ?? 1));
    const back = width * (e.align === "center" ? 0.5 : e.align === "right" ? 1 : 0);
    const at = { x: e.position.x - back * Math.cos(e.rotation), y: e.position.y - back * Math.sin(e.rotation) };
    this.openTextEditor(at, isRoomTag(e) ? e.room.name : e.text, save, { height: e.height, layerId: e.layerId, width: width || undefined, onPaper });
  }

  private onDbl = (ev: MouseEvent) => {
    const info = this.info(ev);
    if (!info) return;
    if (this.onPaper) {
      const words = this.cur instanceof SelectTool && !this.cur.busy() ? this.wordsAt(info.raw) : null;
      if (words) this.editWords(words, true);
      else this.cur.dblclick(info);
      this.mark("overlay");
      return;
    }
    // Double-clicking text with the Select tool edits it.
    if (this.tool instanceof SelectTool && !this.tool.busy()) {
      const ds = useDocumentStore.getState();
      const hit = ds.index.nearest(info.raw, PICK_PX / this.pickZoom(), this.pickable())[0]?.entity;
      if (hit && ds.selection.has(hit.id) && tableOf(ds.doc, hit)) {
        openTable();
        return;
      }
      if (hit && ds.selection.has(hit.id) && panelsOf(ds.doc, hit)) {
        openPanels();
        return;
      }
      if (hit && ds.selection.has(hit.id) && detailsOf(ds.doc, hit)) {
        openPanelDetails();
        return;
      }
      if (hit?.kind === "text") {
        this.editWords(hit, false);
        return;
      }
      if (hit?.kind === "dimension") {
        editDimensionText(hit);
        return;
      }
      if (hit?.kind === "symbol" && !ds.doc.entities.some((e) => e.bufferInst === hit.id)) {
        ds.setSelection([hit.id]);
        enterSymbolEdit();
        return;
      }
      // The first click of the two has selected the whole view.
      if (hit && ds.selection.has(hit.id) && viewOf(ds.doc, hit)) {
        openSolidView();
        return;
      }
    }
    this.tool.dblclick(info);
    this.mark("overlay");
  };

  private onContext = (ev: MouseEvent) => {
    ev.preventDefault();
    if (this.zoomWin) {
      this.clearZoomWindow();
      this.mark("overlay");
      return;
    }
    // Right-click finishes a multi-point command, like Enter; when idle, open context menu.
    if (this.cur.key("Enter", { shift: false, ctrl: false })) {
      if (!this.cur.busy()) this.commandPoints = [];
      this.mark("overlay");
      return;
    }
    const info = this.info(ev);
    if (info && this.onPaper) {
      const words = this.wordsAt(info.raw);
      if (words && !useSheetSelection.getState().ids.has(words.id)) {
        useDocumentStore.getState().setSelection([]);
        selectOnSheet([words.id]);
      }
    } else if (info) {
      const ds = useDocumentStore.getState();
      const hit = ds.index.nearest(info.raw, PICK_PX / this.pickZoom(), this.pickable())[0]?.entity;
      if (hit) selectOnSheet([]);
      if (hit && !ds.selection.has(hit.id)) {
        const members = expandSelection(ds.doc, [hit.id], "click").filter((id) => {
          const m = ds.doc.entities.find((e) => e.id === id);
          return !!m && canSelect(ds.doc, m);
        });
        ds.setSelection(members.length ? members : [hit.id]);
      }
    }
    window.dispatchEvent(new CustomEvent("temaricad:contextmenu", { detail: { x: ev.clientX, y: ev.clientY } }));
  };

  private onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const r = this.over.getBoundingClientRect();
    const s = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    // Pinch (ctrl) and a mouse-wheel tick zoom. A trackpad's two-finger slide pans, including a long flick.
    if (isWheelZoom(ev as WheelEvent & { wheelDeltaY?: number })) {
      this.cam = zoomAt(this.cam, s, wheelZoomFactor(ev.deltaY, ev.deltaMode, ev.ctrlKey));
    } else {
      this.cam = panBy(this.cam, -ev.deltaX, -ev.deltaY);
    }
    this.publishView();
    this.mark("grid", "static", "overlay");
  };

  private resetDrags() {
    const hadVp = !!this.vpLive;
    this.spaceDown = false;
    this.panning = null;
    this.vpDrag = null;
    this.vpLive = null;
    if (hadVp) this.mark("static", "overlay");
    else this.mark("overlay");
  }
  private onBlur = () => this.resetDrags();
  // A cancelled pointer also abandons any tool press (Alt-Tab, window.blur, keeps a multi-click command alive).
  private onCancel = () => {
    if (this.toolDown) {
      this.toolDown = false;
      this.cur.cancel();
    }
    this.resetDrags();
  };

  private onKey = (ev: KeyboardEvent) => {
    const t = ev.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (modalOpen()) return;
    if (ev.key === "Escape" && this.zoomWin) {
      this.clearZoomWindow();
      this.mark("overlay");
      ev.preventDefault();
      return;
    }
    if (ev.key === "Escape") {
      this.anchors = [];
      this.commandPoints = [];
    }
    // Plain Space holds for panning; a chord with a modifier (Ctrl/Alt/Cmd+Space) is left to the OS and browser.
    if (ev.key === " " && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      this.spaceDown = true;
      ev.preventDefault();
      return;
    }
    const hit = matchShortcut(ev);
    const host = {
      zoomBy: (f: number) => this.zoomBy(f),
      zoomFit: () => this.zoomFit(),
      zoomSelection: () => this.zoomSelection(),
      zoomWindow: () => this.startZoomWindow(),
      previousView: () => this.previousView(),
      fitSheet: () => this.fitSheet(),
      cancelTool: () => this.cancelCurrentTool(),
    };
    // Modifier and Alt chords win over an in-progress command (Copy, Group, the grid toggle).
    if (hit && (hit.chord.mod || hit.chord.alt)) {
      ev.preventDefault();
      runCommand(hit.id, host);
      this.mark("overlay");
      return;
    }
    // The active command gets Escape, Enter, C-to-close, Delete and the arrow keys first.
    const tool = this.keyTool;
    const lastFrom = ev.key === "Backspace" ? tool.from() : null;
    if (tool.key(ev.key, { shift: ev.shiftKey, ctrl: ev.ctrlKey || ev.metaKey })) {
      ev.preventDefault();
      if (!tool.busy()) this.commandPoints = [];
      // Backspace took back the last point: stop offering it as a tracking anchor.
      else if (lastFrom && tool.from() !== lastFrom) this.commandPoints = this.commandPoints.filter((a) => dist(a, lastFrom) > 1e-9);
      this.mark("overlay");
      return;
    }
    if (hit) {
      ev.preventDefault();
      runCommand(hit.id, host);
      this.mark("overlay");
      return;
    }
    if (ev.key === "Escape") useToolStore.getState().setTool("select");
  };

  private onKeyUp = (ev: KeyboardEvent) => {
    if (ev.key === " ") this.spaceDown = false;
    if (ev.key === "Shift") this.mark("overlay");
  };

  // ------------------------------------------------------------ rendering

  private mark(...what: ("grid" | "static" | "overlay")[]) {
    for (const w of what) this.dirty[w] = true;
  }

  private seenSize = false;
  /** The agent marks as last drawn. */
  private marks = "";

  private resize() {
    const r = this.host.getBoundingClientRect();
    this.cam = { ...this.cam, width: Math.max(1, r.width), height: Math.max(1, r.height) };
    if (!this.seenSize && r.width > 40 && r.height > 40) {
      this.seenSize = true;
      this.fitSheet();
      return;
    }
    this.publishView();
    this.mark("grid", "static", "overlay");
  }

  private drawContext(cam: Camera = this.cam, vp?: PaperViewport): DrawContext {
    const ds = useDocumentStore.getState();
    return {
      cam,
      ...(this.currentLayout() ? { paperZoom: this.cam.zoom } : {}),
      theme: CLASSIC,
      layers: new Map((vp ? layersForViewport(ds.doc.layers, vp) : ds.doc.layers).map((l) => [l.id, l])),
      symbols: ds.index.ctx ?? {},
      showWeights: useToolStore.getState().settings.showWeights,
      dimStyle: dimStyleOf(ds.doc),
      units: ds.doc.units,
      picture: pictureReader(ds.doc, () => this.mark("static")),
    };
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    this.frame();
  };

  /** Draw whatever is dirty. Public so tests/devtools can drive frames when rAF is paused. */
  frame() {
    const { width, height } = this.cam;
    const layout = this.shownLayout();
    if (this.dirty.grid) {
      const ctx = setupCanvas(this.grid, width, height);
      const s = useToolStore.getState().settings;
      const doc = useDocumentStore.getState().doc;
      const pages = layout ? [{ x: 0, y: 0, ...layoutPaper(doc, layout) }] : sheetPages(doc);
      drawGrid(ctx, this.cam, CLASSIC, s.gridSpacing, layout ? false : s.gridVisible, pages);
      this.dirty.grid = false;
    }
    if (this.dirty.static) {
      const ctx = setupCanvas(this.stat, width, height);
      const ds = useDocumentStore.getState();
      const editing = new Set(ds.doc.entities.flatMap((e) => (e.bufferInst ? [e.bufferInst] : [])));
      const entities = ds.doc.entities.filter((e) => !editing.has(e.id));
      if (layout) drawPaperSpace(ctx, this.cam, ds.doc, layout, entities, this.drawContext());
      else {
        const visible = new Set(ds.index.spatial.search(viewBox(this.cam)));
        drawUnderlay(ctx, this.cam, ds.doc, () => (this.dirty.static = true));
        drawEntities(ctx, entities.filter((e) => visible.has(e.id)), this.drawContext());
        drawTitleBlock(ctx, this.cam, ds.doc);
      }
      this.dirty.static = false;
    }
    const marks = highlightFrame();
    if (marks !== this.marks) {
      this.marks = marks;
      this.dirty.overlay = true;
    }
    if (this.dirty.overlay) {
      this.drawOverlay();
      this.dirty.overlay = false;
    }
  }

  private drawOverlay() {
    const ctx = setupCanvas(this.over, this.cam.width, this.cam.height);
    const layout = this.shownLayout();
    const info = this.pointer && !this.vpDrag ? this.computeInfo() : null;
    // Drags (move, grip, marquee, lasso) see the snapped pointer once per frame.
    if (info && this.cur.busy()) this.cur.move(info);
    if (!layout) this.paintOverlay(ctx, this.cam, info, true);
    else {
      // Only the viewport under the pointer gets the crosshair and snap badge.
      const activeVp = this.pointer ? viewportAt(layout, screenToWorld(this.cam, this.pointer.screen)) : undefined;
      for (const vp of layout.viewports) {
        const box = viewportScreen(this.cam, vp);
        ctx.save();
        ctx.beginPath();
        ctx.rect(box.x, box.y, box.w, box.h);
        ctx.clip();
        ctx.translate(box.x, box.y);
        this.paintOverlay(ctx, box.cam, vp === activeVp && !this.onPaper ? info : null, false, vp);
        ctx.restore();
      }
      this.paintOverlay(ctx, this.cam, this.onPaper ? info : null, false, undefined, openSheet());
      this.paintZoomWindow(ctx, this.cam);
      this.drawViewportGrips(ctx, layout);
    }

    const snapRes = this.lastSnap;
    useCursorStore.getState().set({
      point: info?.p ?? this.lastInfo?.p ?? { x: 0, y: 0 },
      from: this.cur.from() ?? null,
      snapLabel: snapRes && snapRes.kind !== "none" ? snapRes.label : "",
      prompt: this.cur.prompt(),
      zoom: this.cam.zoom,
    });
  }

  private paintNotes(ctx: CanvasRenderingContext2D, cam: Camera) {
    const { draft, picked, shown } = useNotesView.getState();
    const { doc, index } = useDocumentStore.getState();
    if (shown) for (const { note, box } of placedNotes(doc, index.ctx)) drawNote(ctx, cam, box, { label: String(note.no), color: noteColor(note), strong: note.no === picked });
    if (draft) drawNote(ctx, cam, draft.box, { label: "?", color: noteColor({ state: "open" }), strong: true });
  }

  /** The number of a note under the pointer, on the drawing itself. The last one drawn is on top. */
  private noteAt(screen: Vec2): number | null {
    if (this.currentLayout() || !useNotesView.getState().shown || useToolStore.getState().tool !== "select" || this.tool.busy()) return null;
    const { doc, index } = useDocumentStore.getState();
    return [...placedNotes(doc, index.ctx)].reverse().find(({ box }) => onNoteBadge(this.cam, box, screen))?.note.no ?? null;
  }

  private paintOverlay(ctx: CanvasRenderingContext2D, cam: Camera, info: PointerInfo | null, zoomWindow: boolean, vp?: PaperViewport, sheet: ReturnType<typeof openSheet> = null) {
    const dc = { ...this.drawContext(cam, vp), ...(sheet ? { layers: new Map(sheet.doc.layers.map((l) => [l.id, l])) } : {}) };
    const ds = useDocumentStore.getState();

    // What the agent just did, under everything else: a wide see-through band along each object.
    if (this.marks && !sheet) {
      ctx.save();
      for (const [id, strength] of highlighted()) {
        const e = ds.index.get(id);
        const layer = e && dc.layers.get(e.layerId);
        if (!e || !strength || layer?.visible === false || layer?.frozen) continue;
        ctx.globalAlpha = 0.45 * strength;
        // Lettering has no outline to widen, so its box is tinted instead.
        const box = (e.kind === "text" || e.kind === "dimension") && entityBBox(e, dc.symbols);
        if (box) {
          const a = worldToScreen(cam, { x: box.minX, y: box.maxY });
          const b = worldToScreen(cam, { x: box.maxX, y: box.minY });
          ctx.fillStyle = AGENT_MARK;
          ctx.fillRect(a.x - 3, a.y - 3, b.x - a.x + 6, b.y - a.y + 6);
        } else strokeEntity(ctx, e, dc, { color: AGENT_MARK, width: 7, dash: [] });
      }
      ctx.restore();
    }

    // Selection handles.
    for (const id of sheet ? useSheetSelection.getState().ids : ds.selection) {
      const e = (sheet?.index ?? ds.index).get(id);
      const layer = e ? dc.layers.get(e.layerId) : undefined;
      if (e && !(layer && (layer.visible === false || layer.frozen))) {
        const doc = sheet?.doc ?? ds.doc;
        drawHandles(ctx, cam, handlePoints(e, { scale: doc.layers.find((l) => l.id === e.layerId)?.scale ?? 1, units: doc.units, standard: doc.standard, dimStyle: doc.dimStyle }));
      }
    }

    const ov = ((sheet && this.paperTool) || this.tool).overlay(info);
    for (const s of ov.shapes) {
      const ent = { ...s, id: "preview", layerId: ds.doc.activeLayerId } as Entity;
      strokeEntity(ctx, ent, dc, { color: CLASSIC.preview, width: 1, dash: s.kind === "guide" ? [4, 4] : [] });
    }
    for (const s of ov.highlight) {
      const ent = { ...s, id: "preview", layerId: ds.doc.activeLayerId } as Entity;
      strokeEntity(ctx, ent, dc, { color: CLASSIC.snap, width: 2, dash: [5, 3] });
    }
    if (ov.outline && ov.outline.length > 1) {
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ov.outline.forEach((p, i) => {
        const q = worldToScreen(cam, p);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const p of ov.points) {
      const q = worldToScreen(cam, p);
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(q.x - 3, q.y - 3);
      ctx.lineTo(q.x + 3, q.y + 3);
      ctx.moveTo(q.x + 3, q.y - 3);
      ctx.lineTo(q.x - 3, q.y + 3);
      ctx.stroke();
    }
    if (!sheet) this.paintNotes(ctx, cam);
    if (zoomWindow) this.paintZoomWindow(ctx, cam);
    if (ov.marquee) {
      const a = worldToScreen(cam, ov.marquee.a);
      const b = worldToScreen(cam, ov.marquee.b);
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 1;
      // Marching-ants look: dotted for crossing, solid for inside.
      ctx.setLineDash(ov.marquee.crossing ? [3, 3] : []);
      ctx.strokeRect(Math.round(Math.min(a.x, b.x)) + 0.5, Math.round(Math.min(a.y, b.y)) + 0.5, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.setLineDash([]);
    }

    for (const a of !!sheet === this.onPaper ? this.anchors : []) {
      const s = worldToScreen(cam, a);
      ctx.strokeStyle = "#c45c26";
      ctx.lineWidth = 1;
      ctx.strokeRect(s.x - 3, s.y - 3, 6, 6);
    }
    const snapRes = this.lastSnap;
    if (info && snapRes) {
      drawGuides(ctx, cam, snapRes.guides, CLASSIC);
      if (snapRes.kind !== "none" && snapRes.kind !== "grid") drawSnapBadge(ctx, cam, snapRes.point, snapRes.label, CLASSIC);
    }
    if (info) drawCrosshair(ctx, cam, info.p);
  }

  private drawViewportGrips(ctx: CanvasRenderingContext2D, layout: { viewports: PaperViewport[] } | null) {
    const id = useLayoutStore.getState().selectedVpId;
    const vp = layout?.viewports.find((v) => v.id === id);
    if (!vp) return;
    const corners: Vec2[] = [
      { x: vp.x, y: vp.y },
      { x: vp.x + vp.w, y: vp.y },
      { x: vp.x, y: vp.y + vp.h },
      { x: vp.x + vp.w, y: vp.y + vp.h },
      { x: vp.x + vp.w / 2, y: vp.y },
      { x: vp.x + vp.w / 2, y: vp.y + vp.h },
      { x: vp.x, y: vp.y + vp.h / 2 },
      { x: vp.x + vp.w, y: vp.y + vp.h / 2 },
    ];
    ctx.save();
    ctx.strokeStyle = vp.locked ? "#666" : "#000";
    ctx.lineWidth = 1;
    const a = worldToScreen(this.cam, { x: vp.x, y: vp.y + vp.h });
    const b = worldToScreen(this.cam, { x: vp.x + vp.w, y: vp.y });
    ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, b.x - a.x, b.y - a.y);
    if (!vp.locked) {
      ctx.fillStyle = "#fff";
      for (const p of corners) {
        const s = worldToScreen(this.cam, p);
        ctx.fillRect(s.x - 3, s.y - 3, 6, 6);
        ctx.strokeRect(s.x - 3, s.y - 3, 6, 6);
      }
    }
    ctx.restore();
  }

  private paintZoomWindow(ctx: CanvasRenderingContext2D, cam: Camera) {
    if (!this.zoomWin?.start || !this.zoomWin.cur) return;
    const a = worldToScreen(cam, this.zoomWin.start);
    const b = worldToScreen(cam, this.zoomWin.cur);
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 2]);
    ctx.strokeRect(Math.round(Math.min(a.x, b.x)) + 0.5, Math.round(Math.min(a.y, b.y)) + 0.5, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    ctx.setLineDash([]);
  }
}

/** The mounted viewport (one per window), for menus and the HUD. */
export const viewportRef: { current: ViewportController | null } = { current: null };

export type { Shape };
