// What a shortcut does. Dialogs are opened by an event the menu bar listens for,
// so the key and the menu item share one implementation.
import { alignSelection, booleanSelection, duplicate, flipSelection, reorder, selectionCenter } from "../state/arrange";
import { copySelection, cutSelection, pasteSelection } from "../state/clipboard";

import { groupSelection, lockSelection, ungroupSelection, unlockSelection } from "../state/groups";
import { explodeSelection, makeSymbol } from "../state/symbols";
import { editDimensionText, flipSelectedDimensions } from "../state/dimEdit";
import { flipDoorSwings } from "../state/wallEdit";
import { toggleSymbolEdit } from "../state/symbolEdit";
import { canSelect, editableSelected, selectableIds } from "../state/selection";
import { joinSelection, selectSimilar } from "../state/modify";
import { useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { TOOLS } from "../tools/defs";
import { copyOnSheet, openSheet, selectOnSheet, selectedOnSheet } from "../state/sheetText";
import { askText } from "../state/dialogs";
import { postNotice } from "../state/notices";

const runFile = (fn: (m: typeof import("../state/fileCommands")) => unknown) =>
  void import("../state/fileCommands").then(fn).catch((e) => postNotice((e as Error)?.message ?? String(e), "error"));

export interface CommandHost {
  zoomBy(factor: number): void;
  zoomFit(): void;
  zoomSelection?(): void;
  zoomWindow?(): void;
  previousView?(): void;
  fitSheet(): void;
  cancelTool(): void;
}

const emit = (id: string) => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: id }));

/** Returns true when the id was a real command (including ones the menu bar finishes). */
export function runCommand(id: string, host: CommandHost): boolean {
  if (id.startsWith("tool:")) {
    const toolId = id.slice(5);
    const tool = TOOLS.find((t) => t.id === toolId);
    if (!tool) return false;
    const cur = useToolStore.getState();
    if (cur.tool === tool.id) {
      const i = tool.methods.findIndex((m) => m.id === cur.methods[tool.id]);
      cur.setMethod(tool.id, tool.methods[(i + 1) % tool.methods.length].id);
    } else cur.setTool(tool.id);
    return true;
  }
  const doc = useDocumentStore.getState();
  const center = () => selectionCenter() ?? { x: 0, y: 0 };
  switch (id) {
    case "file.new":
      runFile((m) => m.newDrawing());
      return true;
    case "file.template":
      emit(id);
      return true;
    case "file.open":
      runFile((m) => m.openDrawing());
      return true;
    case "file.save":
      runFile((m) => m.saveDrawing());
      return true;
    case "file.saveAs":
      runFile((m) => m.saveDrawingAs());
      return true;
    case "file.dxf":
      runFile((m) => m.exportDxfFile());
      return true;
    case "file.png":
      runFile((m) => m.exportPngFile());
      return true;
    case "file.plot":
    case "edit.info":
    case "edit.find":
    case "layout.sheet":
    case "layout.title":
    case "arrange.step":
    case "arrange.polar":
    case "arrange.rotate":
    case "arrange.scale":
    case "window.shortcuts":
    case "window.modifiers":
    case "window.layers":
    case "window.attributes":
    case "window.symbols":
    case "window.agent":
    case "window.notes":
    case "guide.open":
      emit(id);
      return true;
    case "edit.undo":
      host.cancelTool();
      doc.undo();
      return true;
    case "edit.redo":
    case "edit.redoY":
      host.cancelTool();
      doc.redo();
      return true;
    case "edit.cut":
      cutSelection();
      return true;
    case "edit.copy":
      copySelection();
      return true;
    case "edit.paste":
      pasteSelection();
      return true;
    case "edit.duplicate": {
      const words = selectedOnSheet();
      if (words.length) return copyOnSheet(words, "Duplicate"), true;
      const g = useToolStore.getState().settings.gridSpacing;
      duplicate({ x: g, y: -g });
      return true;
    }
    case "edit.selectAll": {
      useToolStore.getState().setTool("select");
      // On a sheet with words of its own, those.
      const sheet = openSheet();
      const words = sheet?.doc.entities.filter((e) => canSelect(sheet.doc, e)) ?? [];
      if (words.length) {
        doc.setSelection([]);
        selectOnSheet(words.map((e) => e.id));
        return true;
      }
      doc.setSelection(selectableIds(doc.doc, { filter: useToolStore.getState().settings.selectFilter }));
      return true;
    }
    case "edit.similar":
      selectSimilar();
      return true;
    case "edit.join":
      joinSelection();
      return true;
    case "view.zoomIn":
      host.zoomBy(1.5);
      return true;
    case "view.zoomOut":
      host.zoomBy(1 / 1.5);
      return true;
    case "view.fit":
      host.zoomFit();
      return true;
    case "view.fitPage":
      host.fitSheet();
      return true;
    case "view.zoomSelection":
      host.zoomSelection?.();
      return true;
    case "view.zoomWindow":
      host.zoomWindow?.();
      return true;
    case "view.prev":
      host.previousView?.();
      return true;
    case "view.grid":
      useToolStore.getState().setSetting("gridVisible", !useToolStore.getState().settings.gridVisible);
      return true;
    case "view.weights":
      useToolStore.getState().setSetting("showWeights", !useToolStore.getState().settings.showWeights);
      return true;
    case "arrange.group":
      groupSelection();
      return true;
    case "arrange.ungroup":
      ungroupSelection();
      return true;
    case "arrange.lock":
      lockSelection();
      return true;
    case "arrange.unlock":
      unlockSelection();
      return true;
    case "arrange.front":
      reorder("front");
      return true;
    case "arrange.back":
      reorder("back");
      return true;
    case "arrange.flipH":
      flipSelection("horizontal", center());
      return true;
    case "arrange.union":
      booleanSelection("union");
      return true;
    case "arrange.subtract":
      booleanSelection("subtract");
      return true;
    case "arrange.intersect":
      booleanSelection("intersect");
      return true;
    case "arrange.flipV":
      flipSelection("vertical", center());
      return true;
    case "arrange.alignLeft":
      alignSelection("left");
      return true;
    case "arrange.alignRight":
      alignSelection("right");
      return true;
    case "arrange.alignTop":
      alignSelection("top");
      return true;
    case "arrange.alignBottom":
      alignSelection("bottom");
      return true;
    case "arrange.alignH":
      alignSelection("hcenter");
      return true;
    case "arrange.alignV":
      alignSelection("vcenter");
      return true;
    case "arrange.symbol": {
      // Same guard as the menu: locked-only selections can't become a symbol.
      if (!editableSelected(doc.doc, doc.selection).length) return true;
      const seq = doc.loadSeq;
      void askText("Symbol name", `Symbol ${doc.doc.symbols.length + 1}`).then((name) => {
        if (useDocumentStore.getState().loadSeq !== seq) return; // another drawing was opened while the dialog was up
        if (name?.trim()) makeSymbol(name.trim());
      });
      return true;
    }
    case "arrange.explode":
      explodeSelection();
      return true;
    case "dim.flip":
      flipSelectedDimensions();
      return true;
    case "dim.text":
      editDimensionText();
      return true;
    case "wall.swing":
      flipDoorSwings();
      return true;
    case "symbol.edit":
      toggleSymbolEdit();
      return true;
    default:
      return false;
  }
}
