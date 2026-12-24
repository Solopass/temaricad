// Saving in the desktop app without the file window: where files go, and what never gets replaced.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
installDom();
afterAll(uninstallDom);

const { drawingPlace, exportDxfFile, rememberPlace, reopenRecent, saveDrawing, saveDrawingAs } = await import("../src/state/fileCommands");
const { setAsksWhere } = await import("../src/state/askWhere");
const { browserRecent } = await import("../src/state/recentFiles");
const { subscribeNotices } = await import("../src/state/notices");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { serializeDocument } = await import("../src/io/nativeJson");
const { FILE_HANDLERS } = await import("../src/agent/fileTools");

const W = window as any;
const HOME = "C:\\Users\\me\\Documents\\TemariCAD";
const store = () => useDocumentStore.getState();
let disk: Record<string, string> = {};
/** Files outside our folder that the page may write. */
let allowed: string[] = [];
let windows: string[] = [];
let full = false;
let said = "";
afterAll(subscribeNotices((n) => void (said = n?.message ?? "")));

const ok = (p: string) => p.startsWith(HOME) || allowed.includes(p);
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\"));

beforeEach(() => {
  disk = {};
  allowed = [];
  windows = [];
  full = false;
  localStorage.clear();
  W.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (cmd: string, args: any, options: any) => {
      if (cmd === "new_file") {
        const dir = args.beside && ok(args.beside) ? dirOf(args.beside) : HOME;
        const [, stem, ext] = /^(.*)(\.[^.]+)$/.exec(args.name)!;
        for (let n = 1; ; n++) {
          const p = `${dir}\\${n === 1 ? stem : `${stem} (${n})`}${ext}`;
          if (p in disk) continue;
          disk[p] = "";
          allowed.push(p);
          return p;
        }
      }
      if (cmd === "plugin:dialog|save") {
        windows.push(args.options.defaultPath);
        allowed.push("D:\\picked.tcad");
        return "D:\\picked.tcad";
      }
      if (cmd === "plugin:fs|write_text_file" || cmd === "plugin:fs|write_file") {
        const p = decodeURIComponent(options.headers.path);
        if (!ok(p)) throw new Error(`forbidden path: ${p}`);
        if (full) throw new Error("disk full");
        disk[p] = new TextDecoder().decode(args);
        return null;
      }
      if (cmd === "plugin:fs|rename") {
        disk[args.newPath] = disk[args.oldPath];
        delete disk[args.oldPath];
        return null;
      }
      if (cmd === "plugin:fs|remove") return void delete disk[args.path];
      if (cmd === "plugin:fs|read_file") {
        if (!ok(args.path)) throw new Error("forbidden path");
        if (!(args.path in disk)) throw new Error("no such file");
        return [...new TextEncoder().encode(disk[args.path])];
      }
      return null;
    },
  };
  store().load(newDocument());
});
afterEach(() => {
  delete W.__TAURI_INTERNALS__;
  localStorage.clear();
});
const draw = (id: string) => store().commit({ label: "Line", ops: [{ op: "add", entity: { id, kind: "line", layerId: "layer-1", a: { x: 0, y: 0 }, b: { x: 9, y: 0 } } }] } as never);

test("a new drawing saves by itself, says where, and then keeps to that file", async () => {
  disk[`${HOME}\\Untitled.tcad`] = "someone else's";
  draw("a");
  // Two quick presses make one file.
  expect(await Promise.all([saveDrawing(), saveDrawing()])).toEqual([true, true]);
  expect(windows).toEqual([]);
  expect(Object.keys(disk)).toEqual([`${HOME}\\Untitled.tcad`, `${HOME}\\Untitled (2).tcad`]);
  expect(disk[`${HOME}\\Untitled.tcad`]).toBe("someone else's");
  expect(said).toContain(`"Untitled (2).tcad" in ${HOME}.`);
  expect([store().fileName, store().filePath, store().isDirty()]).toEqual(["Untitled (2).tcad", `${HOME}\\Untitled (2).tcad`, false]);
});

test("an unnamed drawing takes the title of its title block", async () => {
  store().load({ ...newDocument(), titleBlock: { title: "House: north wall" } as never });
  await saveDrawing();
  expect(store().fileName).toBe("House- north wall.tcad");
});

test("an export goes beside the drawing and never replaces the one before", async () => {
  allowed = ["D:\\Jobs\\plan.tcad"];
  store().load(newDocument(), { name: "plan.tcad", path: "D:\\Jobs\\plan.tcad" });
  await exportDxfFile();
  const first = disk["D:\\Jobs\\plan.dxf"];
  expect(first).toContain("SECTION");
  draw("b");
  await exportDxfFile();
  expect(disk["D:\\Jobs\\plan.dxf"]).toBe(first);
  expect(disk["D:\\Jobs\\plan (2).dxf"]).toContain("SECTION");
  expect(said).toBe('Saved as "plan (2).dxf" in D:\\Jobs.');
  expect(windows).toEqual([]);
});

test("a save that fails leaves no empty file and stays unsaved", async () => {
  draw("a");
  full = true;
  expect(await saveDrawing()).toBe(false);
  expect(said).toContain("disk full");
  expect(disk).toEqual({});
  expect([store().isDirty(), store().filePath]).toEqual([true, null]);
});

test("Save As, and the setting, still open the window", async () => {
  await saveDrawingAs();
  expect(windows).toEqual(["Untitled.tcad"]);
  store().load(newDocument());
  setAsksWhere(true);
  await saveDrawing();
  await exportDxfFile();
  expect(windows.slice(1)).toEqual(["Untitled.tcad", "picked.dxf"]);
});

test("Save goes on in the file an agent saved", async () => {
  const at = `${HOME}\\shelf.tcad`;
  const host = { unattended: true, confirm: async () => true } as never;
  draw("a");
  const r = (await FILE_HANDLERS.save_drawing({ path: "shelf.tcad" }, host)) as any;
  disk[at] = "by the agent";
  await FILE_HANDLERS._mark_done({ token: r.__token, stamp: "1", name: "shelf.tcad", full: at }, host);
  draw("b");
  expect(await saveDrawing()).toBe(true);
  expect(Object.keys(disk)).toEqual([at]);
  expect(JSON.parse(disk[at]).entities ?? disk[at]).toBeTruthy();
  expect(disk[at]).toContain('"b"');
  expect(windows).toEqual([]);
});

test("a recent drawing opens from its file and saves back to it", async () => {
  draw("old");
  await saveDrawing();
  const [recent] = browserRecent();
  const newer = newDocument();
  newer.entities.push({ id: "newer", kind: "line", layerId: "layer-1", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } } as never);
  disk[recent.path!] = serializeDocument(newer);
  store().load(newDocument());
  expect(await reopenRecent(recent.name, recent.text, recent.path)).toBe(true);
  expect(store().doc.entities.map((e) => e.id)).toEqual(["newer"]);
  await saveDrawing();
  expect(Object.keys(disk)).toEqual([recent.path!]);
});

test("a known file that may not be written is asked for, starting at that file", async () => {
  store().load(newDocument(), { name: "plan.tcad", dirty: true });
  rememberPlace("D:\\Jobs\\plan.tcad");
  expect(drawingPlace()).toBe("D:\\Jobs\\plan.tcad");
  expect(await saveDrawing()).toBe(true);
  expect(windows).toEqual(["D:\\Jobs\\plan.tcad"]);
  expect(Object.keys(disk)).toEqual(["D:\\picked.tcad"]);
});
