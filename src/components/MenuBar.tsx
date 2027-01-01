// Classic menu bar. Click a title to open; hover moves between open menus.
import { insertSheetIndex, updateSheetRefs } from "../state/sheetCommands";
import { Suspense, lazy, useEffect, useState } from "react";
import type { UnitSystem } from "../kernel/types";
import { redoCount, useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { viewportRef } from "../canvas/controller";
import { Dialog, type DialogField } from "./Dialog";
import { LazyBoundary } from "./LazyBoundary";
const PlotDialog = lazy(() => import("./PlotDialog").then((m) => ({ default: m.PlotDialog })));
import { FIND_PICTURES, findPictures } from "../state/pictureLoad";
import { drawFlatPatterns, drawPanelView } from "../state/flatCommands";

import { asksWhere, setAsksWhere } from "../state/askWhere";
import type { PaletteId, PaletteState } from "../App";
import type { DraftingStandard } from "../kernel/types";
import { explodeSelection, makeSymbol } from "../state/symbols";
import { editDimensionText, flipSelectedDimensions } from "../state/dimEdit";
import { openRoomSchedule } from "../state/roomSchedule";
import { openElevations, openFoundation, openFraming, openRoof, openSection, openWallSection } from "../state/roofCommands";
import { isWindow } from "../state/doorSwing";
import { openSchedule } from "../state/openingSchedule";
import { dimensionFloorPlan, dimensionRooms, drawInteriors, drawTypes } from "../state/planDimsCommand";
import { openCorners } from "../state/cornerRelief";
import { openHoles } from "../state/panelHoles";
import { openCompare } from "../state/compareVersions";
import { openFirstCheck } from "../state/firstCheck";
import { openCutList } from "../state/cutList";
import { openFoldedPanel } from "../state/foldedPanel";
import { openHoleJob, openPanelJob, openSavedJob } from "../state/savedJob";
import { openPdfPanels } from "../state/panelsFromPdf";
import { openPdfImport } from "../state/drawingFromPdf";
import { WALL_STYLE_CHOICES, flipDoorSwings, setWallStyle } from "../state/wallEdit";
import { toggleSymbolEdit } from "../state/symbolEdit";
import { alignSelection, booleanSelection, deleteSelection, duplicate, flipSelection, polarArray, MAX_ARRAY, reorder, rotateSelection, scaleSelection, selectionCenter, stepAndRepeat } from "../state/arrange";
import { canSelect, editableSelected } from "../state/selection";
import { copyOnSheet, deleteOnSheet, selectedOnSheet, useSheetSelection } from "../state/sheetText";
import { joinSelection, selectSimilar } from "../state/modify";
import { copySelection, cutSelection, pasteSelection } from "../state/clipboard";
import { groupSelection, lockSelection, ungroupSelection, unlockSelection } from "../state/groups";
import { describeSelection } from "../state/inspect";
import { openPicture } from "../state/picture";
import { openPanelDetails } from "../state/panelDetails";
import { openPanels } from "../state/panels";
import { openRevisions } from "../state/revisions";
import { openTable } from "../state/tables";
import { openSolidView, openWallView, selectedView } from "../state/solidViewEdit";
const SheetDialog = lazy(() => import("./SheetDialog").then((m) => ({ default: m.SheetDialog })));
const DimStyleDialog = lazy(() => import("./DimStyleDialog").then((m) => ({ default: m.DimStyleDialog })));
const TitleBlockDialog = lazy(() => import("./TitleBlockDialog").then((m) => ({ default: m.TitleBlockDialog })));
const GuideDialog = lazy(() => import("./GuideDialog").then((m) => ({ default: m.GuideDialog })));
const TemplateDialog = lazy(() => import("./TemplateDialog").then((m) => ({ default: m.TemplateDialog })));
import { browserRecent, type RecentFile } from "../state/recentFiles";
import { shortcutText } from "../input/keymap";
import { addLayout, removeLayout, useLayoutStore } from "../state/layouts";
import { runCommand } from "../input/runCommand";
import { askText, showMessage } from "../state/dialogs";
import { postNotice } from "../state/notices";
import { useEscape } from "./useEscape";
import { useAgentBridge } from "../agent/bridgeClient";
import { undoAgentRun, useUndoableRun } from "../agent/undoRun";
const GUIDE_TITLES = [
  "Start Here",
  "Getting Started",
  "Drawing Tools",
  "Editing & Booleans",
  "Walls & Symbols",
  "3D Views & Tables",
  "House Plans & Blueprints",
  "Wall Panel Shop Drawings",
  "Panel Jobs from a PDF",
  "Dimensions, Text & Measure",
  "Layers, Hatches & Styles",
  "Sheets, Sets & Revisions",
  "Files, DXF & Tracing",
  "Notes for the AI",
  "Agent Bridge (Local AI)",
  "Shortcuts & Pro Tips",
  "Quick Tutorials"
];
const openAgentSettings = () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "agent.settings" }));
const reportErr = (e: unknown) => postNotice((e as Error)?.message ?? String(e), "error");
const runFile = (fn: (m: typeof import("../state/fileCommands")) => unknown) => void import("../state/fileCommands").then(fn).catch(reportErr);
const runPdf = (fn: (m: typeof import("../state/originalPdf")) => unknown) => void import("../state/originalPdf").then(fn).catch(reportErr);

const STANDARD_LABELS: [DraftingStandard, string][] = [
  ["ANSI", "ANSI Y14.5"],
  ["ISO", "ISO"],
  ["DIN", "DIN"],
  ["JIS", "JIS"],
  ["BS308", "BS 308"],
];

/** A message for invalid Step and Repeat / Polar Array / Scale input, or null when it is fine. */
export function arrangeError(kind: "step" | "polar" | "scale", v: Record<string, number>, count = 1): string | null {
  if (kind === "scale") return Number.isFinite(v.k) && v.k > 0 ? null : "Scale factor must be greater than 0.";
  if (kind === "step") return Number.isFinite(v.n) && v.n >= 1 ? (v.n * count > MAX_ARRAY ? `Step and Repeat makes at most ${MAX_ARRAY} objects (${v.n} copies of ${count} selected is ${v.n * count}).` : null) : "Step and Repeat needs at least 1 copy.";
  if (!Number.isFinite(v.n) || v.n < 2) return "Polar Array needs at least 2 items.";
  if (v.n > MAX_ARRAY || (v.n - 1) * count > MAX_ARRAY) return `Polar Array makes at most ${MAX_ARRAY} objects (${v.n} items of ${count} selected is ${(v.n - 1) * count}).`;
  if (!Number.isFinite(v.a) || v.a === 0) return "Polar Array fill angle can't be 0.";
  return null;
}

function guarded(error: string | null, run: () => void) {
  if (error) void showMessage(error);
  else {
    try {
      run();
    } catch (e) {
      void showMessage((e as Error).message);
    }
  }
}

/** How many editable entities an array command would copy. */
function selCount() {
  const { doc, selection } = useDocumentStore.getState();
  return editableSelected(doc, selection).length || 1;
}

type DialogSpec = { title: string; fields: DialogField[]; note?: string; okLabel?: string; run(v: Record<string, number>): void };

interface Item {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  run?: () => void;
}
type Menu = { title: string; items: (Item | "-")[] };

const UNITS: [UnitSystem, string][] = [
  ["architectural", `Architectural (1'-2 1/2")`],
  ["engineering", `Engineering (1.208')`],
  ["inches", `Decimal Inches (14.5")`],
  ["feet", `Decimal Feet`],
  ["mm", "Millimeters"],
  ["cm", "Centimeters"],
  ["m", "Meters"],
];

export function MenuBar({ palettes, setPalette, keysOpen, agentOpen, notesOpen }: { palettes: PaletteState; setPalette(id: PaletteId, v: boolean): void; keysOpen?: boolean; agentOpen?: boolean; notesOpen?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  const [plotOpen, setPlotOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [titleOpen, setTitleOpen] = useState(false);
  const [dimStyleOpen, setDimStyleOpen] = useState(false);
  const [guideTab, setGuideTab] = useState<number | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const layoutId = useLayoutStore((s) => s.activeId);
  useEscape(() => setOpen(null), open !== null);
  const [recent, setRecent] = useState<RecentFile[]>([]);
  useEffect(() => {
    const info = () => {
      const spec = describeSelection();
      if (spec) setDialog({ title: spec.title, fields: spec.fields, note: spec.note, okLabel: "Apply", run: spec.apply });
    };
    const onCmd = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const g = useToolStore.getState().settings.gridSpacing;
      const center = () => selectionCenter() ?? { x: 0, y: 0 };
      if (id === "file.plot") setPlotOpen(true);
      else if (id === "edit.info") info();
      else if (id === "layout.sheet") setSheetOpen(true);
      else if (id === "layout.title") setTitleOpen(true);
      else if (id === "guide.open") setGuideTab(0);
      else if (id === "file.template") setTemplateOpen(true);
      else if (id.startsWith("arrange.") && ["arrange.step", "arrange.polar", "arrange.rotate", "arrange.scale"].includes(id) && !editableSelected(useDocumentStore.getState().doc, useDocumentStore.getState().selection).length) return;
      else if (id === "arrange.step")
        setDialog({
          title: "Step and Repeat",
          okLabel: "Repeat",
          fields: [
            { key: "n", label: "Copies", kind: "count", value: 3 },
            { key: "dx", label: "Horizontal offset", kind: "length", value: g * 12 },
            { key: "dy", label: "Vertical offset", kind: "length", value: 0 },
          ],
          run: (v) => guarded(arrangeError("step", v, selCount()), () => stepAndRepeat(v.n, { x: v.dx, y: v.dy })),
        });
      else if (id === "arrange.polar") {
        const c = center();
        setDialog({
          title: "Polar Array",
          okLabel: "Array",
          fields: [
            { key: "n", label: "Total items", kind: "count", value: 6 },
            { key: "a", label: "Fill angle", kind: "angle", value: 2 * Math.PI },
            { key: "x", label: "Center X", kind: "length", value: c.x },
            { key: "y", label: "Center Y", kind: "length", value: c.y },
          ],
          run: (v) => guarded(arrangeError("polar", v, selCount()), () => polarArray(v.n, (v.a * 180) / Math.PI, { x: v.x, y: v.y })),
        });
      } else if (id === "arrange.rotate")
        setDialog({
          title: "Rotate (about the selection's center)",
          fields: [{ key: "a", label: "Angle (CCW)", kind: "angle", value: Math.PI / 2 }],
          run: (v) => rotateSelection((v.a * 180) / Math.PI, center()),
        });
      else if (id === "arrange.scale")
        setDialog({
          title: "Scale (about the selection's center)",
          fields: [{ key: "k", label: "Factor", kind: "number", value: 2 }],
          run: (v) => guarded(arrangeError("scale", v), () => scaleSelection(v.k, center())),
        });
    };
    window.addEventListener("temaricad:command", onCmd);
    return () => {
      window.removeEventListener("temaricad:command", onCmd);
    };
  }, []);
  const ds = useDocumentStore();
  useSheetSelection((s) => s.ids);
  const words = selectedOnSheet();
  const settings = useToolStore((s) => s.settings);
  const agentOn = useAgentBridge((s) => s.enabled);
  const setSetting = useToolStore((s) => s.setSetting);
  const lastUndo = ds.undoStack[ds.undoStack.length - 1];
  const lastRedo = ds.redoStack[ds.redoStack.length - 1];
  const undoableRun = useUndoableRun();
  const redoSteps = redoCount(ds.redoStack);
  const sc = shortcutText;

  useEffect(() => {
    if (open === "File") setRecent(browserRecent());
  }, [open]);

  const menus: Menu[] = [
    {
      title: "File",
      items: [
        { label: "New", shortcut: sc("file.new"), run: () => runFile((m) => m.newDrawing()) },
        { label: "New from Template…", shortcut: sc("file.template"), run: () => setTemplateOpen(true) },
        { label: "Open…", shortcut: sc("file.open"), run: () => runFile((m) => m.openDrawing()) },
        { label: "Panel Job…", run: openPanelJob },
        ...(recent.length ? (["-", ...recent.map((r) => ({ label: `Recent: ${r.name}`, run: () => runFile((m) => m.reopenRecent(r.name, r.text, r.path)) }))] as (Item | "-")[]) : []),
        "-",
        { label: "Save", shortcut: sc("file.save"), run: () => runFile((m) => m.saveDrawing()) },
        { label: "Save As…", shortcut: sc("file.saveAs"), run: () => runFile((m) => m.saveDrawingAs()) },
        { label: "Ask Where to Save Each Time", checked: asksWhere(), run: () => setAsksWhere(!asksWhere()) },
        "-",
        { label: "Import DXF into Drawing…", run: () => runFile((m) => m.importDxfIntoDrawing()) },
        { label: "Import PDF as Drawing…", run: openPdfImport },
        { label: FIND_PICTURES, run: () => void findPictures() },
        { label: "Export DXF", shortcut: sc("file.dxf"), run: () => runFile((m) => m.exportDxfFile()) },
        { label: "Export for CNC Cutting…", run: () => runFile((m) => m.openCutting()) },
        { label: "Export Panel List (Excel)", run: () => runFile((m) => m.exportPanelList()) },
        { label: "Export Panel Cutting Files (DXF)", run: () => runFile((m) => m.exportCuttingFiles()) },
        { label: "Export PNG", shortcut: sc("file.png"), run: () => runFile((m) => m.exportPngFile()) },
        { label: "Save onto Copy of PDF", disabled: !ds.doc.underlay?.paper, run: () => runPdf((m) => m.saveOntoPdf()) },
        { label: "Compare Versions…", run: openCompare },
        { label: "Plot (PDF / SVG)…", shortcut: sc("file.plot"), run: () => setPlotOpen(true) },
      ],
    },
    {
      title: "Edit",
      items: [
        { label: lastUndo ? `Undo ${lastUndo.label}` : "Can't Undo", shortcut: sc("edit.undo"), disabled: !lastUndo, run: () => {
            viewportRef.current?.cancelCurrentTool();
            ds.undo();
          },
        },
        { label: lastRedo ? (redoSteps > 1 ? `Redo ${redoSteps} Steps` : `Redo ${lastRedo.label}`) : "Can't Redo", shortcut: sc("edit.redo"), disabled: !lastRedo, run: () => {
            viewportRef.current?.cancelCurrentTool();
            ds.redo();
          },
        },
        { label: "Undo Agent Run…", disabled: !undoableRun, run: () => void undoAgentRun() },
        "-",
        { label: "Cut", shortcut: sc("edit.cut"), disabled: !ds.selection.size && !words.length, run: cutSelection },
        { label: "Copy", shortcut: sc("edit.copy"), disabled: !ds.selection.size && !words.length, run: copySelection },
        { label: "Paste", shortcut: sc("edit.paste"), run: pasteSelection },
        {
          label: "Clear",
          shortcut: "Del",
          disabled: !ds.selection.size && !words.length,
          run: () => (words.length ? deleteOnSheet() : void deleteSelection()),
        },
        {
          label: "Select All",
          shortcut: sc("edit.selectAll"),
          run: () => runCommand("edit.selectAll", { zoomBy() {}, zoomFit() {}, fitSheet() {}, cancelTool() {} }),
        },
        { label: "Select Similar", shortcut: sc("edit.similar"), disabled: !ds.selection.size, run: selectSimilar },
        { label: "Join", shortcut: sc("edit.join"), disabled: ds.selection.size < 2, run: joinSelection },
        {
          label: "Get Info…",
          shortcut: sc("edit.info"),
          disabled: !ds.selection.size && !words.length,
          run: () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "edit.info" })),
        },
        "-",
        { label: "Find and Replace…", shortcut: sc("edit.find"), run: () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "edit.find" })) },
      ],
    },
    {
      title: "View",
      items: [
        { label: "Zoom In", shortcut: sc("view.zoomIn"), run: () => viewportRef.current?.zoomBy(1.5) },
        { label: "Zoom Out", shortcut: sc("view.zoomOut"), run: () => viewportRef.current?.zoomBy(1 / 1.5) },
        { label: "Fit to Drawing", shortcut: sc("view.fit"), run: () => viewportRef.current?.zoomFit() },
        { label: "Fit Page", shortcut: sc("view.fitPage"), run: () => viewportRef.current?.fitSheet() },
        { label: "Zoom to Selection", shortcut: sc("view.zoomSelection"), disabled: !ds.selection.size, run: () => viewportRef.current?.zoomSelection() },
        { label: "Zoom Window", shortcut: sc("view.zoomWindow"), run: () => viewportRef.current?.startZoomWindow() },
        { label: "Previous View", shortcut: sc("view.prev"), run: () => viewportRef.current?.previousView() },
        "-",
        {
          label: "Save Current View…",
          disabled: !!layoutId,
          run: () => {
            if (layoutId) return;
            const v = viewportRef.current?.currentView();
            if (!v) return;
            const seq = useDocumentStore.getState().loadSeq;
            void askText("View name", `View ${(ds.doc.views?.length ?? 0) + 1}`).then((name) => {
              if (name?.trim() && useDocumentStore.getState().loadSeq === seq) ds.saveView({ id: `v-${Date.now().toString(36)}`, name: name.trim(), ...v });
            });
          },
        },
        ...(ds.doc.views ?? []).map((v) => ({ label: `View: ${v.name}`, run: () => viewportRef.current?.restoreView(v) })),
        ...(ds.doc.views ?? []).map((v) => ({ label: `Delete View: ${v.name}`, run: () => ds.deleteView(v.id) })),
        "-",
        { label: "Show Grid", shortcut: sc("view.grid"), checked: settings.gridVisible, run: () => setSetting("gridVisible", !settings.gridVisible) },
        { label: "Picture or PDF Behind Drawing…", run: openPicture },
        { label: "Show Line Weights", shortcut: sc("view.weights"), checked: settings.showWeights, run: () => setSetting("showWeights", !settings.showWeights) },
      ],
    },
    {
      title: "Arrange",
      items: (() => {
        // Matches onCmd: these act only on editable (unlocked, writable-layer) objects,
        // so a locked-only selection leaves them disabled.
        const editable = editableSelected(ds.doc, ds.selection);
        const noEdit = !editable.length;
        const oneEdit = editable.length < 2;
        const canLock = ds.doc.entities.some((e) => ds.selection.has(e.id) && !e.locked && canSelect(ds.doc, e, { allowLocked: true }));
        const grouped = editable.some((e) => e.groups?.length);
        const picked = grouped ? selectedView() : null;
        const chosenView = typeof picked === "object" ? picked : null;
        const g = settings.gridSpacing;
        const center = () => selectionCenter() ?? { x: 0, y: 0 };
        return [
          { label: "Group", shortcut: sc("arrange.group"), disabled: oneEdit, run: groupSelection },
          { label: "Ungroup", shortcut: sc("arrange.ungroup"), disabled: !grouped, run: ungroupSelection },
          { label: "Lock", shortcut: sc("arrange.lock"), disabled: !canLock, run: lockSelection },
          { label: "Unlock", shortcut: sc("arrange.unlock"), run: unlockSelection },
          "-",
          { label: "Union", disabled: oneEdit, run: () => booleanSelection("union") },
          { label: "Subtract (First − Rest)", disabled: oneEdit, run: () => booleanSelection("subtract") },
          { label: "Intersect", disabled: oneEdit, run: () => booleanSelection("intersect") },
          "-",
          { label: "Duplicate", shortcut: sc("edit.duplicate"), disabled: noEdit && !words.length, run: () => (words.length ? copyOnSheet(words, "Duplicate") : duplicate({ x: g, y: -g })) },
          {
            label: "Step and Repeat…",
            shortcut: sc("arrange.step"),
            disabled: noEdit,
            run: () =>
              setDialog({
                title: "Step and Repeat",
                okLabel: "Repeat",
                fields: [
                  { key: "n", label: "Copies", kind: "count", value: 3 },
                  { key: "dx", label: "Horizontal offset", kind: "length", value: g * 12 },
                  { key: "dy", label: "Vertical offset", kind: "length", value: 0 },
                ],
                run: (v) => guarded(arrangeError("step", v, selCount()), () => stepAndRepeat(v.n, { x: v.dx, y: v.dy })),
              }),
          },
          {
            label: "Polar Array…",
            shortcut: sc("arrange.polar"),
            disabled: noEdit,
            run: () => {
              const c = center();
              setDialog({
                title: "Polar Array",
                okLabel: "Array",
                fields: [
                  { key: "n", label: "Total items", kind: "count", value: 6 },
                  { key: "a", label: "Fill angle", kind: "angle", value: 2 * Math.PI },
                  { key: "x", label: "Center X", kind: "length", value: c.x },
                  { key: "y", label: "Center Y", kind: "length", value: c.y },
                ],
                run: (v) => guarded(arrangeError("polar", v, selCount()), () => polarArray(v.n, (v.a * 180) / Math.PI, { x: v.x, y: v.y })),
              });
            },
          },
          "-",
          {
            label: "Rotate…",
            shortcut: sc("arrange.rotate"),
            disabled: noEdit,
            run: () =>
              setDialog({
                title: "Rotate (about the selection's center)",
                fields: [{ key: "a", label: "Angle (CCW)", kind: "angle", value: Math.PI / 2 }],
                run: (v) => rotateSelection((v.a * 180) / Math.PI, center()),
              }),
          },
          {
            label: "Scale…",
            shortcut: sc("arrange.scale"),
            disabled: noEdit,
            run: () =>
              setDialog({
                title: "Scale (about the selection's center)",
                fields: [{ key: "k", label: "Factor", kind: "number", value: 2 }],
                run: (v) => guarded(arrangeError("scale", v), () => scaleSelection(v.k, center())),
              }),
          },
          { label: "Flip Horizontal", shortcut: sc("arrange.flipH"), disabled: noEdit, run: () => flipSelection("horizontal", center()) },
          { label: "Flip Vertical", shortcut: sc("arrange.flipV"), disabled: noEdit, run: () => flipSelection("vertical", center()) },
          "-",
          { label: "Align Left", shortcut: sc("arrange.alignLeft"), disabled: oneEdit, run: () => alignSelection("left") },
          { label: "Align Right", shortcut: sc("arrange.alignRight"), disabled: oneEdit, run: () => alignSelection("right") },
          { label: "Align Top", shortcut: sc("arrange.alignTop"), disabled: oneEdit, run: () => alignSelection("top") },
          { label: "Align Bottom", shortcut: sc("arrange.alignBottom"), disabled: oneEdit, run: () => alignSelection("bottom") },
          { label: "Align Horizontal Centers", shortcut: sc("arrange.alignH"), disabled: oneEdit, run: () => alignSelection("hcenter") },
          { label: "Align Vertical Centers", shortcut: sc("arrange.alignV"), disabled: oneEdit, run: () => alignSelection("vcenter") },
          "-",
          { label: "Bring to Front", shortcut: sc("arrange.front"), disabled: noEdit, run: () => reorder("front") },
          { label: "Send to Back", shortcut: sc("arrange.back"), disabled: noEdit, run: () => reorder("back") },
          "-",
          ...(chosenView
            ? [{ label: chosenView.recipe.wall ? "Change 3D Wall…" : "Change 3D View…", run: openSolidView }]
            : [
                { label: "New 3D View…", run: openSolidView },
                { label: "New 3D Wall…", run: openWallView },
              ]),
          { label: editable.some((e) => e.kind === "polyline" && e.panels) ? "Change Panel Layout…" : "Panel Layout…", run: openPanels },
          { label: editable.some((e) => e.kind === "polyline" && e.panelDetails) ? "Change Panel Details…" : "Panel Details…", run: openPanelDetails },
          { label: "Panel Flat Patterns", run: drawFlatPatterns },
          { label: "Wall Sections", run: () => drawPanelView("sections") },
          { label: "Fastening Layout", run: () => drawPanelView("fixings") },
          { label: "Panel Job…", run: openPanelJob },
          { label: "First Check of a PDF…", run: openFirstCheck },
          { label: "Panels from PDF…", run: openPdfPanels },
          { label: "Cut List from PDF…", run: openCutList },
          { label: "Add Holes to PDF Sheet…", run: openHoleJob },
          { label: "Open Saved Job…", run: () => void openSavedJob() },
          { label: "Panel Holes…", run: openHoles },
          { label: "Folded Panel Drawing…", run: openFoldedPanel },
          { label: "Room in Inside Corners…", run: () => openCorners() },
          { label: "Table…", run: openTable },
          {
            label: "Make Symbol…",
            shortcut: sc("arrange.symbol"),
            disabled: noEdit,
            run: () => {
              const seq = useDocumentStore.getState().loadSeq;
              void askText("Symbol name", `Symbol ${ds.doc.symbols.length + 1}`).then((name) => {
                if (name?.trim() && useDocumentStore.getState().loadSeq === seq) makeSymbol(name.trim());
              });
            },
          },
          { label: "Explode Symbol", shortcut: sc("arrange.explode"), disabled: !editable.some((e) => e.kind === "symbol"), run: explodeSelection },
          "-",
          { label: "Dimension Floor Plan", disabled: !ds.doc.entities.some((e) => e.kind === "wall"), run: dimensionFloorPlan },
          { label: "Dimension Rooms", disabled: !ds.doc.entities.some((e) => e.kind === "wall"), run: dimensionRooms },
          { label: "Door and Window Schedule…", disabled: !ds.doc.entities.some((e) => e.kind === "wall" && e.openings?.length), run: openSchedule },
          { label: "Window Types", disabled: !ds.doc.entities.some((e) => e.kind === "wall" && e.openings?.some((o) => isWindow(ds.doc, o.symbolId))), run: () => drawTypes(false) },
          { label: "Door and Window Types", disabled: !ds.doc.entities.some((e) => e.kind === "wall" && e.openings?.length), run: () => drawTypes(true) },
          { label: "Room Finish Schedule…", disabled: !ds.doc.entities.some((e) => e.kind === "text" && !!e.room), run: openRoomSchedule },
          { label: "Roof Plan…", disabled: !ds.doc.entities.some((e) => e.kind === "wall" || (e.kind === "polyline" && e.roof)), run: openRoof },
          { label: "Outside Views…", disabled: !ds.doc.entities.some((e) => e.kind === "wall" || (e.kind === "polyline" && e.roof)), run: openElevations },
          { label: "Inside Walls", disabled: !ds.doc.entities.some((e) => e.kind === "text" && !!e.room), run: drawInteriors },
          { label: "Building Section…", disabled: !ds.doc.entities.some((e) => e.kind === "wall" || (e.kind === "polyline" && e.roof)), run: openSection },
          { label: "Wall Section…", disabled: !ds.doc.entities.some((e) => e.kind === "wall" || (e.kind === "polyline" && e.roof)), run: openWallSection },
          { label: "Foundation Plan…", disabled: !ds.doc.entities.some((e) => e.kind === "wall"), run: openFoundation },
          { label: "Roof Framing Plan…", disabled: !ds.doc.entities.some((e) => e.kind === "wall" || (e.kind === "polyline" && e.roof)), run: openFraming },
          { label: "Titles & Marks", run: () => useToolStore.getState().setTool("viewmark") },
          { label: "Flip Dimension", shortcut: sc("dim.flip"), disabled: !editable.some((e) => e.kind === "dimension"), run: flipSelectedDimensions },
          { label: "Dimension Text…", shortcut: sc("dim.text"), disabled: !editable.some((e) => e.kind === "dimension"), run: () => editDimensionText() },
          { label: "Flip Door Swing", shortcut: sc("wall.swing"), disabled: !editable.some((e) => e.kind === "wall" && e.openings?.length), run: flipDoorSwings },
          ...WALL_STYLE_CHOICES.map((c) => ({ label: `Wall Style: ${c.name}`, disabled: !editable.some((e) => e.kind === "wall"), run: () => setWallStyle(c.id) })),
          { label: "Wall Style: Plain Wall", disabled: !editable.some((e) => e.kind === "wall" && e.assembly), run: () => setWallStyle(null) },
          { label: ds.doc.entities.some((e) => e.bufferOf) ? "Finish Symbol" : "Edit Symbol", shortcut: sc("symbol.edit"), disabled: !ds.doc.entities.some((e) => e.bufferOf) && !editable.some((e) => e.kind === "symbol"), run: toggleSymbolEdit },
        ] as (Item | "-")[];
      })(),
    },
    {
      title: "Layout",
      items: [
        { label: "Rulers & Drawing Size…", shortcut: sc("layout.sheet"), run: () => setSheetOpen(true) },
        { label: "Title Block…", shortcut: sc("layout.title"), run: () => setTitleOpen(true) },
        { label: "Revisions…", run: openRevisions },
        { label: "Dimension Settings…", run: () => setDimStyleOpen(true) },
        { label: "New Layout", run: () => useLayoutStore.getState().setActive(addLayout().id) },
        { label: "Insert Sheet Index", disabled: !ds.doc.layouts?.length, run: insertSheetIndex },
        { label: "Update Sheet References", disabled: !ds.doc.layouts?.length, run: updateSheetRefs },
        {
          label: "Delete Layout",
          disabled: !layoutId,
          run: () => {
            if (layoutId) removeLayout(layoutId);
          },
        },
        "-",
        ...UNITS.map(([u, label]) => ({ label, checked: ds.doc.units === u, run: () => ds.setUnits(u) })),
        "-",
        ...STANDARD_LABELS.map(([s, label]) => ({ label: `Standard: ${label}`, checked: ds.doc.standard === s, run: () => ds.setStandard(s) })),
      ] as (Item | "-")[],
    },
    {
      title: "Window",
      items: [
        ...(
          [
            ["modifiers", "Modifiers", "window.modifiers"],
            ["layers", "Layers", "window.layers"],
            ["attributes", "Attributes", "window.attributes"],
            ["symbols", "Symbols", "window.symbols"],
          ] as [PaletteId, string, string][]
        ).map(([id, label, sid]) => ({ label, shortcut: sc(sid), checked: palettes[id], run: () => setPalette(id, !palettes[id]) })),
        "-",
        { label: "Shortcuts", shortcut: sc("window.shortcuts"), checked: Boolean(keysOpen), run: () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "window.shortcuts" })) },
        { label: "Notes for the AI", shortcut: sc("window.notes"), checked: Boolean(notesOpen), run: () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "window.notes" })) },
        { label: "Agent", shortcut: sc("window.agent"), checked: Boolean(agentOpen), run: () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "window.agent" })) },
        { label: "Agent Bridge", checked: agentOn, run: () => useAgentBridge.getState().setEnabled(!agentOn) },
        { label: "Agent Settings…", run: openAgentSettings },
        {
          label: "Reset Palettes",
          run: () => {
            try {
              for (const k of ["tools", "modifiers", "layers", "attributes", "symbols"]) localStorage.removeItem(`temaricad.palette.${k}`);
            } catch {
              /* ignore */
            }
            window.dispatchEvent(new CustomEvent("temaricad:reset-palettes"));
          },
        },
      ],
    },
    {
      title: "Guide",
      items: [
        { label: "Complete User Guide…", shortcut: sc("guide.open"), run: () => setGuideTab(0) },
        "-",
        ...GUIDE_TITLES.map((title, idx) => ({ label: `${idx + 1}. ${title}`, run: () => setGuideTab(idx) })),
      ],
    },
  ];

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest("[data-menubar]")) setOpen(null);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  return (
    <>
    <LazyBoundary resetKey={`${plotOpen}:${templateOpen}:${sheetOpen}:${dimStyleOpen}:${titleOpen}:${guideTab ?? ""}`}>
      <Suspense fallback={null}>
        {plotOpen && <PlotDialog onClose={() => setPlotOpen(false)} />}
        {templateOpen && <TemplateDialog onClose={() => setTemplateOpen(false)} />}
        {sheetOpen && <SheetDialog onClose={() => setSheetOpen(false)} />}
        {dimStyleOpen && <DimStyleDialog onClose={() => setDimStyleOpen(false)} />}
        {titleOpen && <TitleBlockDialog onClose={() => setTitleOpen(false)} />}
        {guideTab !== null && <GuideDialog initialTab={guideTab} onClose={() => setGuideTab(null)} />}
      </Suspense>
    </LazyBoundary>
    {dialog && (
      <Dialog
        key={dialog.title}
        title={dialog.title}
        fields={dialog.fields}
        note={dialog.note}
        okLabel={dialog.okLabel}
        onCancel={() => setDialog(null)}
        onOk={(v) => {
          setDialog(null);
          dialog.run(v);
        }}
      />
    )}
    <div data-menubar className="relative z-50 flex h-[20px] items-stretch border-b border-black bg-white px-2">
      <span className="mr-3 flex items-center font-bold" title="TemariCad">◆</span>
      {menus.map((m) => (
        <div key={m.title} className="relative">
          <button
            className="h-full px-2"
            aria-haspopup="menu"
            aria-expanded={open === m.title}
            style={{ background: open === m.title ? "#000" : undefined, color: open === m.title ? "#fff" : undefined }}
            onPointerDown={() => setOpen(open === m.title ? null : m.title)}
            onPointerEnter={() => open && setOpen(m.title)}
          >
            {m.title}
          </button>
          {open === m.title && (
            <div className="mac-frame absolute top-[19px] left-0 max-h-[70vh] min-w-[260px] overflow-y-auto py-[2px]">
              {m.items.map((it, i) =>
                it === "-" ? (
                  <div key={i} className="my-[3px] border-t border-dotted border-black" />
                ) : (
                  <div
                    key={i}
                    aria-disabled={it.disabled}
                    className="mac-menu-item flex cursor-default justify-between gap-6 whitespace-nowrap py-[1px] pr-3 pl-1"
                    style={{ color: it.disabled ? "#999" : undefined }}
                    onPointerUp={(e) => {
                      if (e.button !== 0) return;
                      if (it.disabled) return;
                      setOpen(null);
                      it.run?.();
                    }}
                  >
                    <span>
                      <span className="inline-block w-4">{it.checked ? "✓" : ""}</span>
                      {it.label}
                    </span>
                    {it.shortcut && <span>{it.shortcut}</span>}
                  </div>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </div>
    </>
  );
}
