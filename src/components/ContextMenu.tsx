// Right-click canvas context menu (shown when no multi-point command is finishing).
import { openPanelDetails } from "../state/panelDetails";
import { drawFlatPatterns } from "../state/flatCommands";

import { openPanels } from "../state/panels";
import { noteOnSelection } from "../state/noteCommands";
import { cloudSelection } from "../state/revisionCommands";
import { openTable } from "../state/tables";
import { openSolidView } from "../state/solidViewEdit";
import { useEffect, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { booleanSelection, deleteSelection, duplicate, flipSelection, reorder, selectionCenter } from "../state/arrange";
import { pasteSelection } from "../state/clipboard";
import { groupSelection, lockSelection, ungroupSelection, unlockSelection } from "../state/groups";
import { canSelect } from "../state/selection";
import { copyOnSheet, deleteOnSheet, selectedOnSheet } from "../state/sheetText";
import { toggleSymbolEdit } from "../state/symbolEdit";
import { useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { flipDoorSwings } from "../state/wallEdit";
import { postNotice } from "../state/notices";

const runFile = (fn: (m: typeof import("../state/fileCommands")) => unknown) =>
  void import("../state/fileCommands").then(fn).catch((e) => postNotice((e as Error)?.message ?? String(e), "error"));

interface MenuItem {
  label: string;
  disabled?: boolean;
  run(): void;
}

export function ContextMenu() {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onOpen = (e: Event) => setPos((e as CustomEvent<{ x: number; y: number }>).detail);
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest("[data-context-menu]")) setPos(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPos(null);
    };
    window.addEventListener("temaricad:contextmenu", onOpen);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("temaricad:contextmenu", onOpen);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  if (!pos) return null;

  const ds = useDocumentStore.getState();
  const ts = useToolStore.getState();
  // Edits act only on what may be edited; locked objects in the selection only offer Unlock.
  const sel = ds.doc.entities.filter((e) => ds.selection.has(e.id) && canSelect(ds.doc, e));
  const hasLocked = ds.doc.entities.some((e) => ds.selection.has(e.id) && e.locked && canSelect(ds.doc, e, { allowLocked: true }));
  const unlock: MenuItem = { label: "Unlock", run: unlockSelection };
  const g = ts.settings.gridSpacing;
  const center = () => selectionCenter() ?? { x: 0, y: 0 };

  const words = selectedOnSheet();
  const info: MenuItem = { label: "Get Info…", run: () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "edit.info" })) };
  const items: (MenuItem | "-")[] = words.length
    ? [...(words.length === 1 ? [info] : []), { label: "Duplicate", run: () => void copyOnSheet(words, "Duplicate") }, "-", { label: "Delete", run: () => deleteOnSheet() }]
    : sel.length
    ? [
        info,
        { label: "Duplicate", run: () => duplicate({ x: g, y: -g }) },
        "-",
        ...(sel.length >= 2
          ? [
              { label: "Group", run: groupSelection },
              { label: "Union", run: () => booleanSelection("union") },
              { label: "Subtract", run: () => booleanSelection("subtract") },
              { label: "Intersect", run: () => booleanSelection("intersect") },
              "-",
            ] as (MenuItem | "-")[]
          : []),
        ...(sel.some((e) => e.kind === "polyline" && e.view3d) ? [{ label: sel.some((e) => e.kind === "polyline" && e.view3d?.wall) ? "Change 3D Wall…" : "Change 3D View…", run: openSolidView }] : []),
        ...(sel.some((e) => e.kind === "polyline" && e.panels) ? [{ label: "Change Panel Layout…", run: openPanels }, { label: "Panel Details…", run: openPanelDetails }, { label: "Panel Flat Patterns", run: drawFlatPatterns }, { label: "Export Panel List (Excel)", run: () => runFile((m) => m.exportPanelList()) }, { label: "Export Cutting Files (DXF)", run: () => runFile((m) => m.exportCuttingFiles()) }] : []),
        ...(sel.some((e) => e.kind === "polyline" && e.panelDetails) ? [{ label: "Change Panel Details…", run: openPanelDetails }] : []),
        ...(sel.some((e) => e.kind === "text" && e.table) ? [{ label: "Change Table…", run: openTable }] : []),
        ...(sel.some((e) => e.groups?.length) ? [{ label: "Ungroup", run: ungroupSelection }] : []),
        { label: "Note for the AI…", run: noteOnSelection },
        ...(sel.some((e) => e.revision === undefined) ? [{ label: "Revision Cloud Around This", run: cloudSelection }] : []),
        ...(sel.length ? [{ label: "Export for CNC Cutting…", run: () => runFile((m) => m.openCutting()) }] : []),
        { label: "Bring to Front", run: () => reorder("front") },
        { label: "Send to Back", run: () => reorder("back") },
        { label: "Flip Horizontal", run: () => flipSelection("horizontal", center()) },
        { label: "Flip Vertical", run: () => flipSelection("vertical", center()) },
        ...(sel.some((e) => e.kind === "wall" && e.openings?.length) ? [{ label: "Flip Door Swing", run: flipDoorSwings }] : []),
        ...(ds.doc.entities.some((e) => e.bufferOf)
          ? [{ label: "Finish Symbol", run: toggleSymbolEdit }]
          : sel.length === 1 && sel[0].kind === "symbol"
            ? [{ label: "Edit Symbol in Place", run: toggleSymbolEdit }]
            : []),
        "-",
        { label: "Lock", run: lockSelection },
        ...(hasLocked ? [unlock] : []),
        {
          label: "Delete",
          run: () => void deleteSelection(),
        },
      ]
    : hasLocked
      ? [...(ds.doc.entities.some((e) => e.bufferOf) ? [{ label: "Finish Symbol", run: toggleSymbolEdit }, "-"] as (MenuItem | "-")[] : []), unlock]
      : [
        // The instance being edited in place cannot be selected, but the edit can still be finished.
        ...(ds.doc.entities.some((e) => e.bufferOf) ? [{ label: "Finish Symbol", run: toggleSymbolEdit }, "-"] as (MenuItem | "-")[] : []),
        { label: "Paste", run: pasteSelection },
        "-",
        { label: "Fit to Drawing", run: () => viewportRef.current?.zoomFit() },
        { label: "Fit Page", run: () => viewportRef.current?.fitSheet() },
        { label: "Zoom Window", run: () => viewportRef.current?.startZoomWindow() },
        { label: "Previous View", run: () => viewportRef.current?.previousView() },
        "-",
        { label: ts.settings.gridVisible ? "Hide Grid" : "Show Grid", run: () => ts.setSetting("gridVisible", !ts.settings.gridVisible) },
      ];

  const left = Math.min(pos.x, window.innerWidth - 190);
  const top = Math.min(pos.y, window.innerHeight - items.length * 22 - 12);

  return (
    <div
      data-context-menu
      className="mac-frame fixed z-[65] min-w-[180px] py-[2px]"
      style={{ left: Math.max(4, left), top: Math.max(22, top) }}
    >
      {items.map((it, i) =>
        it === "-" ? (
          <div key={i} className="my-[3px] border-t border-dotted border-black" />
        ) : (
          <div
            key={i}
            aria-disabled={it.disabled}
            className="mac-menu-item cursor-default whitespace-nowrap px-3 py-[1px]"
            style={{ color: it.disabled ? "#999" : undefined }}
            onPointerUp={(e) => {
              if (e.button !== 0) return;
              if (it.disabled) return;
              setPos(null);
              it.run();
            }}
          >
            {it.label}
          </div>
        ),
      )}
    </div>
  );
}
