import { Suspense, lazy, useEffect, useState } from "react";
import { MenuBar } from "./components/MenuBar";
import { AgentBridgePanel } from "./components/AgentBridgePanel";
import { AgentPanel } from "./components/AgentPanel";
const AgentSettingsDialog = lazy(() => import("./components/AgentSettingsDialog").then((m) => ({ default: m.AgentSettingsDialog })));
import { MethodsBar } from "./components/MethodsBar";
import { Viewport } from "./components/Viewport";
import { ToolsPalette } from "./components/ToolsPalette";
import { ModifiersPalette } from "./components/ModifiersPalette";
import { LayersPalette } from "./components/LayersPalette";
import { AttributesPalette } from "./components/AttributesPalette";
import { SymbolsPalette } from "./components/SymbolsPalette";
import { CoordinatesHUD } from "./components/CoordinatesHUD";
import { CommandLine } from "./components/CommandLine";
import { LayoutTabs } from "./components/LayoutTabs";
import { ShortcutBar } from "./components/ShortcutBar";
import { ContextMenu } from "./components/ContextMenu";
const SolidViewDialog = lazy(() => import("./components/SolidViewDialog").then((m) => ({ default: m.SolidViewDialog })));
const WallViewDialog = lazy(() => import("./components/WallViewDialog").then((m) => ({ default: m.WallViewDialog })));
const PictureDialog = lazy(() => import("./components/PictureDialog").then((m) => ({ default: m.PictureDialog })));
import { FindPalette } from "./components/FindPalette";
import { useNotesView } from "./state/aiNotes";
import { NotesPalette } from "./components/NotesPalette";
const CutDialog = lazy(() => import("./components/CutDialog").then((m) => ({ default: m.CutDialog })));
const CornersDialog = lazy(() => import("./components/CornersDialog").then((m) => ({ default: m.CornersDialog })));
const HolesDialog = lazy(() => import("./components/HolesDialog").then((m) => ({ default: m.HolesDialog })));
const CompareDialog = lazy(() => import("./components/CompareDialog").then((m) => ({ default: m.CompareDialog })));
const FirstCheckDialog = lazy(() => import("./components/FirstCheckDialog").then((m) => ({ default: m.FirstCheckDialog })));
const CutListDialog = lazy(() => import("./components/CutListDialog").then((m) => ({ default: m.CutListDialog })));
const FoldedPanelDialog = lazy(() => import("./components/FoldedPanelDialog").then((m) => ({ default: m.FoldedPanelDialog })));
const HoleJobDialog = lazy(() => import("./components/HoleJobDialog").then((m) => ({ default: m.HoleJobDialog })));
import { type OpenedJob, takeJob } from "./state/savedJob";
const PdfImportDialog = lazy(() => import("./components/PdfImportDialog").then((m) => ({ default: m.PdfImportDialog })));
const PdfPanelsDialog = lazy(() => import("./components/PdfPanelsDialog").then((m) => ({ default: m.PdfPanelsDialog })));
const RevisionsDialog = lazy(() => import("./components/RevisionsDialog").then((m) => ({ default: m.RevisionsDialog })));
const ElevationsDialog = lazy(() => import("./components/ElevationsDialog").then((m) => ({ default: m.ElevationsDialog })));
const FoundationDialog = lazy(() => import("./components/FoundationDialog").then((m) => ({ default: m.FoundationDialog })));
const FramingDialog = lazy(() => import("./components/FramingDialog").then((m) => ({ default: m.FramingDialog })));
const WallSectionDialog = lazy(() => import("./components/WallSectionDialog").then((m) => ({ default: m.WallSectionDialog })));
const SectionDialog = lazy(() => import("./components/SectionDialog").then((m) => ({ default: m.SectionDialog })));
const RoofDialog = lazy(() => import("./components/RoofDialog").then((m) => ({ default: m.RoofDialog })));
const RoomScheduleDialog = lazy(() => import("./components/RoomScheduleDialog").then((m) => ({ default: m.RoomScheduleDialog })));
const ScheduleDialog = lazy(() => import("./components/ScheduleDialog").then((m) => ({ default: m.ScheduleDialog })));
const TableDialog = lazy(() => import("./components/TableDialog").then((m) => ({ default: m.TableDialog })));
const PanelDetailsDialog = lazy(() => import("./components/PanelDetailsDialog").then((m) => ({ default: m.PanelDetailsDialog })));
const PanelsDialog = lazy(() => import("./components/PanelsDialog").then((m) => ({ default: m.PanelsDialog })));
import { type FoundDetails, detailsFor, selectedDetails } from "./state/panelDetails";
import { uprightOnly } from "./kernel/panels";
import { type FoundPanels, selectedPanels } from "./state/panels";
import { type FoundTable, selectedTable } from "./state/tables";
import type { SolidsRecipe } from "./kernel/solidItems";
import { postNotice } from "./state/notices";
import { useDocumentStore } from "./state/useDocumentStore";
import { selectedView } from "./state/solidViewEdit";
import type { FoundView } from "./state/solidViews";
import { AppDialogs } from "./components/AppDialogs";
import { LazyBoundary } from "./components/LazyBoundary";
import { NoticeBanner } from "./components/NoticeBanner";
import { WelcomeCard } from "./components/WelcomeCard";
import { useAgentPlan } from "./agent/agentPlan";
import { useAppLifecycle } from "./components/useAppLifecycle";

export type PaletteId = "modifiers" | "layers" | "attributes" | "symbols";
export type PaletteState = Record<PaletteId, boolean>;

const KEY = "temaricad.palettes.v1";
const KEYS_OPEN = "temaricad.shortcuts.open";
export function loadOpen(): PaletteState {
  const narrow = typeof matchMedia !== "undefined" && matchMedia("(max-width: 800px)").matches;
  const def: PaletteState = narrow
    ? { modifiers: false, layers: false, attributes: false, symbols: false }
    : { modifiers: true, layers: true, attributes: true, symbols: false };
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    // Stored state may be stale or hand-edited: keep only known palettes with boolean values.
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const k of ["modifiers", "layers", "attributes", "symbols"] as const) {
        const v = (raw as Record<string, unknown>)[k];
        if (typeof v === "boolean") def[k] = v;
      }
    }
  } catch {
    /* unreadable: defaults */
  }
  return def;
}

const AGENT_OPEN = "temaricad.agentPanel.open";

function loadFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export default function App() {
  useAppLifecycle();
  const [open, setOpenState] = useState<PaletteState>(loadOpen);
  const [keysOpen, setKeysOpen] = useState(() => loadFlag(KEYS_OPEN));
  const [agentOpen, setAgentOpen] = useState(() => loadFlag(AGENT_OPEN));
  const [picture, setPicture] = useState<{ view: FoundView | null } | null>(null);
  const [table, setTable] = useState<{ table: FoundTable | null } | null>(null);
  const [panels, setPanels] = useState<{ found: FoundPanels | null } | null>(null);
  const [details, setDetails] = useState<{ found: FoundDetails | null; layout: FoundPanels | null } | null>(null);
  const [solidView, setSolidView] = useState<{ view: FoundView | null; wall: boolean; pieces?: SolidsRecipe } | null>(null);
  /** Counts up when the window is asked for again, so that the cursor goes back into it. */
  const [find, setFind] = useState(0);
  const [notes, setNotes] = useState(false);
  // Closing the notes window drops a note that was begun and not added.
  useEffect(() => {
    if (!notes) useNotesView.setState({ draft: null, picked: null });
  }, [notes]);
  const [revisions, setRevisions] = useState(false);
  const [schedule, setSchedule] = useState(false);
  const [roof, setRoof] = useState(false);
  const [outside, setOutside] = useState(false);
  const [section, setSection] = useState(false);
  const [wallCut, setWallCut] = useState(false);
  const [foundation, setFoundation] = useState(false);
  const [framing, setFraming] = useState(false);
  const [roomSchedule, setRoomSchedule] = useState(false);
  const [cutting, setCutting] = useState(false);
  const [holes, setHoles] = useState(false);
  const [corners, setCorners] = useState(false);
  const [pdfPanels, setPdfPanels] = useState(false);
  const [pdfImport, setPdfImport] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [firstCheck, setFirstCheck] = useState(false);
  const [cutList, setCutList] = useState<{ no: number; job: OpenedJob | null; guided: boolean } | null>(null);
  const [holeJob, setHoleJob] = useState<{ no: number; job: OpenedJob | null } | null>(null);
  const [folded, setFolded] = useState(false);
  const [agentSettings, setAgentSettings] = useState(false);
  // Functional updates so several toggles in one tick each see the previous value.
  const updateKeys = (f: (prev: boolean) => boolean) =>
    setKeysOpen((prev) => {
      const v = f(prev);
      try {
        localStorage.setItem(KEYS_OPEN, v ? "1" : "0");
      } catch {
        /* storage unavailable */
      }
      return v;
    });
  const updateAgent = (f: (prev: boolean) => boolean) =>
    setAgentOpen((prev) => {
      const v = f(prev);
      try {
        localStorage.setItem(AGENT_OPEN, v ? "1" : "0");
      } catch {
        /* storage unavailable */
      }
      return v;
    });
  // A connected AI sent instructions: show them.
  const offers = useAgentPlan((s) => s.offers);
  useEffect(() => {
    if (offers) updateAgent(() => true);
  }, [offers]);
  const setKeys = (v: boolean) => updateKeys(() => v);
  const updateOpen = (id: PaletteId, f: (prev: boolean) => boolean) =>
    setOpenState((s) => {
      const next = { ...s, [id]: f(s[id]) };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  const setOpen = (id: PaletteId, v: boolean) => updateOpen(id, () => v);
  useEffect(() => {
    const onCmd = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id === "window.shortcuts") updateKeys((v) => !v);
      if (id === "window.agent") updateAgent((v) => !v);
      if (id === "agent.open") updateAgent(() => true);
      if (id === "edit.find") setFind((n) => n + 1);
      if (id === "agent.settings") setAgentSettings(true);
      if (id === "notes.open") setNotes(true);
      if (id === "window.notes") setNotes((v) => !v);
      if (id === "revisions.open") setRevisions(true);
      if (id === "compare.open") setComparing(true);
      if (id === "firstCheck.open") setFirstCheck(true);
      if (id === "cutList.open" || id === "panelJob.open" || id === "holeJob.open") {
        // A saved job opens its window anew, and a window of the other kind makes room.
        const job = takeJob();
        const guided = id === "panelJob.open";
        const next = <T extends { no: number }>(was: T | null, stays: boolean, now: Omit<T, "no">) => (was && stays && !job ? was : ({ no: (was?.no ?? 0) + 1, ...now } as T));
        setCutList((was) => (id === "holeJob.open" ? null : next(was, was?.guided === guided, { job, guided })));
        setHoleJob((was) => (id === "holeJob.open" ? next(was, true, { job }) : null));
      }
      if (id === "foldedPanel.open") setFolded(true);
      if (id === "schedule.open") setSchedule(true);
      if (id === "roof.open") setRoof(true);
      if (id === "elevations.open") setOutside(true);
      if (id === "section.open") setSection(true);
      if (id === "wallSection.open") setWallCut(true);
      if (id === "foundation.open") setFoundation(true);
      if (id === "framing.open") setFraming(true);
      if (id === "roomSchedule.open") setRoomSchedule(true);
      if (id === "pdfImport.open") setPdfImport(true);
      // All stand at the right side, so one makes room for the other.
      if (id === "cut.open" || id === "holes.open" || id === "corners.open" || id === "pdfPanels.open") {
        setPdfPanels(id === "pdfPanels.open");
        setCutting(id === "cut.open");
        setHoles(id === "holes.open");
        setCorners(id === "corners.open");
      }
      if (id === "view3d.open" || id === "wall3d.open") {
        const view = selectedView();
        if (typeof view === "string") postNotice(view);
        // A selected view opens in the window it was made in.
        else setSolidView({ view, wall: view ? !!view.recipe.wall : id === "wall3d.open" });
      }
      if (id === "picture.open") {
        const view = selectedView();
        if (typeof view === "string") postNotice(view);
        setPicture({ view: typeof view === "string" ? null : view });
      }
      if (id === "panels.open") {
        const { doc, selection } = useDocumentStore.getState();
        const found = selectedPanels(doc, selection);
        if (typeof found === "string") postNotice(found);
        else setPanels({ found });
      }
      if (id === "panelDetails.open") {
        const { doc, selection } = useDocumentStore.getState();
        const found = selectedDetails(doc, selection);
        const layout = found ? null : selectedPanels(doc, selection);
        // A layout that has details already opens those.
        const own = layout && typeof layout !== "string" ? (detailsFor(doc, layout.carrier.groups!.at(-1)!)[0] ?? null) : null;
        if (typeof found === "string") postNotice(found);
        else if (typeof layout === "string") postNotice(layout);
        else if (layout && !own && !["composite", "phenolic"].includes(layout.layout.system ?? "")) postNotice("Details are drawn for composite and phenolic panels. Choose the kind of panel in Panel Layout first.");
        else if (layout && !own && uprightOnly(layout.layout)) postNotice(uprightOnly(layout.layout)!);
        else setDetails({ found: found ?? own, layout: own ? null : layout });
      }
      if (id === "table.open") {
        const { doc, selection } = useDocumentStore.getState();
        const t = selectedTable(doc, selection);
        if (typeof t === "string") postNotice(t);
        // Its rows come from the plan, so it opens where they are made.
        else if (t?.spec.openings) setSchedule(true);
        else if (t?.spec.rooms) setRoomSchedule(true);
        else setTable({ table: t });
      }
      const palettes: Record<string, PaletteId> = {
        "window.modifiers": "modifiers",
        "window.layers": "layers",
        "window.attributes": "attributes",
        "window.symbols": "symbols",
      };
      const pid = palettes[id];
      if (pid) updateOpen(pid, (v) => !v);
    };
    window.addEventListener("temaricad:command", onCmd);
    return () => window.removeEventListener("temaricad:command", onCmd);
    // Subscribed once: the updaters read state through setState, not through this closure.
  }, []);
  return (
    <div className="flex h-full flex-col">
      <MenuBar palettes={open} setPalette={setOpen} keysOpen={keysOpen} agentOpen={agentOpen} notesOpen={notes} />
      <MethodsBar />
      <div className="relative min-h-0 flex-1">
        <Viewport />
        <NoticeBanner />
        <WelcomeCard />
        <ToolsPalette />
        {open.modifiers && <ModifiersPalette onClose={() => setOpen("modifiers", false)} />}
        {open.layers && <LayersPalette onClose={() => setOpen("layers", false)} />}
        {open.attributes && <AttributesPalette onClose={() => setOpen("attributes", false)} />}
        {find > 0 && <FindPalette asked={find} onClose={() => setFind(0)} />}
        {notes && <NotesPalette onClose={() => setNotes(false)} />}
        {open.symbols && <SymbolsPalette onClose={() => setOpen("symbols", false)} />}
      </div>
      {agentOpen && <AgentPanel onClose={() => updateAgent(() => false)} />}
      {keysOpen && <ShortcutBar onClose={() => setKeys(false)} />}
      <LayoutTabs />
      <CommandLine />
      <CoordinatesHUD keysOpen={keysOpen} onToggleKeys={() => updateKeys((v) => !v)} />
      <ContextMenu />
      <AppDialogs />
      <AgentBridgePanel panelOpen={agentOpen} />
      <LazyBoundary
        resetKey={`${!!solidView?.wall}:${!!solidView}:${!!picture}:${!!details}:${!!panels}:${!!table}:${roof}:${foundation}:${framing}:${roomSchedule}:${wallCut}:${section}:${outside}:${schedule}:${cutting}:${corners}:${holes}:${pdfPanels}:${pdfImport}:${firstCheck}:${cutList?.no ?? 0}:${holeJob?.no ?? 0}:${folded}:${comparing}:${revisions}:${agentSettings}`}
      >
        <Suspense fallback={null}>
          {solidView?.wall && <WallViewDialog view={solidView.view} onClose={() => setSolidView(null)} onPieces={(pieces) => setSolidView({ view: solidView.view, wall: false, pieces })} />}
          {solidView && !solidView.wall && <SolidViewDialog view={solidView.view} start={solidView.pieces} onClose={() => setSolidView(null)} />}
          {picture && <PictureDialog view={picture.view} onClose={() => setPicture(null)} />}
          {details && <PanelDetailsDialog found={details.found} layout={details.layout} onClose={() => setDetails(null)} />}
          {panels && <PanelsDialog found={panels.found} onClose={() => setPanels(null)} />}
          {table && <TableDialog table={table.table} onClose={() => setTable(null)} />}
          {roof && <RoofDialog onClose={() => setRoof(false)} />}
          {foundation && <FoundationDialog onClose={() => setFoundation(false)} />}
          {framing && <FramingDialog onClose={() => setFraming(false)} />}
          {roomSchedule && <RoomScheduleDialog onClose={() => setRoomSchedule(false)} />}
          {wallCut && <WallSectionDialog onClose={() => setWallCut(false)} />}
          {section && <SectionDialog onClose={() => setSection(false)} />}
          {outside && <ElevationsDialog onClose={() => setOutside(false)} />}
          {schedule && <ScheduleDialog onClose={() => setSchedule(false)} />}
          {cutting && <CutDialog onClose={() => setCutting(false)} />}
          {corners && <CornersDialog onClose={() => setCorners(false)} />}
          {holes && <HolesDialog onClose={() => setHoles(false)} />}
          {pdfPanels && <PdfPanelsDialog onClose={() => setPdfPanels(false)} />}
          {pdfImport && <PdfImportDialog onClose={() => setPdfImport(false)} />}
          {firstCheck && <FirstCheckDialog onClose={() => setFirstCheck(false)} />}
          {cutList && <CutListDialog key={cutList.no} guided={cutList.guided} opened={cutList.job} onClose={() => setCutList(null)} />}
          {holeJob && <HoleJobDialog key={holeJob.no} opened={holeJob.job} onClose={() => setHoleJob(null)} />}
          {folded && <FoldedPanelDialog onClose={() => setFolded(false)} />}
          {comparing && <CompareDialog onClose={() => setComparing(false)} />}
          {revisions && <RevisionsDialog onClose={() => setRevisions(false)} />}
          {agentSettings && <AgentSettingsDialog onClose={() => setAgentSettings(false)} />}
        </Suspense>
      </LazyBoundary>
    </div>
  );
}
