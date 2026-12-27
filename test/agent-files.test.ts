import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { forgetAgentFiles, fromBase64, toBase64 } from "../src/agent/fileTools";
import { agentFileExists, listAgentFiles, readAgentFile, resolveInAgentDir, writeAgentFile } from "../bridge/files";
import { routeCall } from "../bridge/route";
import { parseDocument } from "../src/io/nativeJson";
import { useLayoutStore } from "../src/state/layouts";

const store = () => useDocumentStore.getState();
let answer = true;
let asked: string[] = [];
const host: AgentHost = {
  confirm: async (m) => {
    asked.push(m);
    return answer;
  },
  zoomFit: () => {},
  renderPng: async () => ({ png: new Uint8Array([137, 80, 78, 71]), bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 } }),
};
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const text = (b64: string) => new TextDecoder().decode(fromBase64(b64));

beforeEach(() => {
  store().load(newDocument());
  forgetAgentFiles();
  answer = true;
  asked = [];
});

const drawPlate = () => run("add_shapes", { shapes: [{ kind: "rect", center: { x: 0, y: 0 }, width: 100, height: 60 }, { kind: "circle", center: { x: 0, y: 0 }, r: 10 }] });

describe("file tools, app side", () => {
  test("parts for a CNC machine: checked, then exported without the words, and it says when they aren't ready", async () => {
    await run("add_shapes", { shapes: [{ kind: "rect", center: { x: 0, y: 0 }, width: 100, height: 60 }, { kind: "circle", center: { x: 0, y: 0 }, r: 10 }, { kind: "text", text: "SHELF", position: { x: 0, y: 50 }, size: 5 }] });
    expect(await run("check_cutting", { units: "mm" })).toMatchObject({ ready: true, parts: 1, holes: 1 });
    // Sharp corners are not told: a model would round them.
    expect(JSON.stringify(await run("check_cutting", { units: "mm", cutter: 6 }))).not.toContain("inside corner");
    const good = await run("export_cutting", { path: "shelf.dxf", units: "mm" });
    expect(good).toMatchObject({ exported: "shelf.dxf", ready: true });
    expect(good.note).toBeUndefined();
    expect(text(good.__file.base64)).toContain("CIRCLE");
    expect(text(good.__file.base64)).not.toContain("SHELF");
    await run("add_shapes", { shapes: [{ kind: "line", a: { x: 200, y: 0 }, b: { x: 300, y: 0 } }] });
    const open = await run("export_cutting", { path: "shelf2.dxf", units: "mm" });
    expect(open.ready).toBe(false);
    expect(open.note).toContain("Not ready to cut");
  });

  test("a groove on a layer with work and depth is no hole, and names its layer in the file", async () => {
    await run("set_layer", { name: "Part" });
    await run("add_shapes", { shapes: [{ kind: "rect", from: { x: 0, y: 0 }, to: { x: 300, y: 600 } }] });
    expect(await run("set_layer", { name: "Groove", work: "pocket", depth: "3/8 in" })).toMatchObject({ created: true });
    await run("add_shapes", { shapes: [{ kind: "rect", from: { x: 0, y: 290 }, to: { x: 300, y: 310 } }] });
    const r = await run("export_cutting", { path: "side.dxf", units: "in" });
    expect(r).toMatchObject({ ready: true, parts: 1, holes: 0, layerNames: ["Groove_pocket_0.375in"] });
    // An existing layer takes the work too; inches sent as a bare number and a depth without work are refused.
    expect(await run("set_layer", { name: "Groove", work: "pocket", depth: "6 mm" })).toMatchObject({ created: false, depth: 6 });
    await expect(run("set_layer", { name: "Groove", work: "pocket", depth: 0.375 })).rejects.toThrow("0.375 in");
    await expect(run("set_layer", { name: "Groove", depth: "5 mm" })).rejects.toThrow("Give work");
  });

  test("moving shapes to a layer that is made or changed with it is one step to undo", async () => {
    await run("add_shapes", { shapes: [{ kind: "rect", name: "slot", from: { x: 0, y: 290 }, to: { x: 300, y: 310 } }] });
    const { doc, undoStack } = store();
    await run("set_layer", { name: "Groove", work: "pocket", depth: 6, ids: ["slot"] });
    expect(store().undoStack.length).toBe(undoStack.length + 1);
    await run("undo", {});
    expect([store().doc.layers, store().doc.entities, store().doc.activeLayerId]).toEqual([doc.layers, doc.entities, doc.activeLayerId]);
  });

  test("save returns the .tcad bytes and marks the drawing saved; open loads them back", async () => {
    await drawPlate();
    expect(store().isDirty()).toBe(true);
    const saved = await run("save_drawing", { path: "plate.tcad" });
    expect(store().isDirty()).toBe(true); // not on disk yet
    await run("_mark_done", { token: saved.__token });
    expect(store().isDirty()).toBe(false);
    expect(store().fileName).toBe("plate.tcad");
    const tcad = text(saved.__file.base64);
    expect(parseDocument(tcad).doc.entities.length).toBe(2);
    store().load(newDocument());
    const opened = await run("open_drawing", { path: "plate.tcad", _file: { base64: saved.__file.base64 } });
    expect(opened.entities).toBe(2);
    expect(asked.length).toBe(0); // the empty new drawing had nothing to lose
  });

  test("an edit made while the file was being written stays unsaved", async () => {
    await drawPlate();
    const saved = await run("save_drawing", { path: "plate.tcad" });
    await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 30, y: 0 }, r: 3 }] });
    await run("_mark_done", { token: saved.__token });
    expect(store().isDirty()).toBe(true);
    store().undo();
    expect(store().isDirty()).toBe(false);
  });

  test("open and new ask before discarding unsaved work; deny keeps the drawing", async () => {
    await drawPlate();
    answer = false;
    await expect(run("new_drawing", { type: "part", units: "mm" })).rejects.toThrow(/kept the current drawing/);
    expect(store().doc.entities.length).toBe(2);
    expect(asked[0]).toMatch(/unsaved changes/);
    answer = true;
    await run("new_drawing", { type: "part", units: "mm" });
    expect(store().doc.entities.length).toBe(0);
  });

  test("save asks before overwriting an existing file", async () => {
    await drawPlate();
    answer = false;
    await expect(run("save_drawing", { path: "plate.tcad", _overwrite: true })).rejects.toThrow(/did not allow overwriting/);
    expect(asked[0]).toMatch(/overwrite the existing file "plate.tcad"/);
  });

  test("export dxf, svg, pdf and png", async () => {
    await drawPlate();
    expect(text((await run("export", { path: "p.dxf", format: "dxf" })).__file.base64)).toContain("SECTION");
    expect(text((await run("export", { path: "p.svg", format: "svg" })).__file.base64)).toContain("<svg");
    const pdf = await run("export", { path: "p.pdf", format: "pdf", paper: "a4" });
    expect(text(pdf.__file.base64).startsWith("%PDF")).toBe(true);
    expect(pdf.pages).toBe(1);
    const png = await run("export", { path: "p.png", format: "png" });
    expect(Array.from(fromBase64(png.__file.base64))).toEqual([137, 80, 78, 71]);
    await expect(run("export", { path: "p.pdf", format: "dxf" })).rejects.toThrow(/must end in .dxf/);
    await expect(run("export", { path: "p.dxf", format: "dxf", paper: "a4" })).rejects.toThrow(/only for pdf/);
  });

  test("export refuses an empty drawing; view_drawing returns a picture", async () => {
    await expect(run("export", { path: "p.dxf", format: "dxf" })).rejects.toThrow(/empty/);
    await drawPlate();
    const v = await run("view_drawing", { maxSize: 512 });
    expect(v.__image.mimeType).toBe("image/png");
    expect(v.entities).toBe(2);
  });

  const box = (pdf: { __file: { base64: string } }) => text(pdf.__file.base64).match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/)!.slice(1).map(Number);

  test("pdf plots model space with a layout tab open, and the sheet when a layout is named", async () => {
    await drawPlate();
    const model = await run("export", { path: "m.pdf", format: "pdf", paper: "a4" });
    const { layout } = await run("add_layout", { name: "A", scale: 2 });
    useLayoutStore.getState().setActive(layout);
    try {
      const open = await run("export", { path: "m2.pdf", format: "pdf", paper: "a4" });
      expect([open.scale, box(open)]).toEqual([model.scale, box(model)]);
      const sheet = await run("export", { path: "s.pdf", format: "pdf", layout: "A" });
      expect(sheet).toMatchObject({ layout: "A", pages: 1 });
      expect(box(sheet)[0]).toBeCloseTo((279.4 / 25.4) * 72, 1);
      expect(box(sheet)[1]).toBeCloseTo((215.9 / 25.4) * 72, 1);
    } finally {
      useLayoutStore.getState().setActive(null);
    }
  });

  test("layout works for svg, png and view_drawing", async () => {
    await drawPlate();
    const { layout, viewport } = await run("add_layout", { name: "A", scale: 2 });
    const seen: unknown[] = [];
    const spy: AgentHost = { ...host, renderPng: async (max, l) => (seen.push([max, l?.id]), { png: new Uint8Array([1]), bbox: null }) };
    expect(text((await run("export", { path: "s.svg", format: "svg", layout })).__file.base64)).toContain('width="279.4mm"');
    await runAgentTool("export", { path: "s.png", format: "png", layout: "A" }, spy);
    const v = (await runAgentTool("view_drawing", { layout: "A", maxSize: 512 }, spy)) as any;
    expect(seen).toEqual([[3200, layout], [512, layout]]);
    expect(v).toMatchObject({ layout: "A", sheet: { paper: "letter" }, viewports: [viewport] });
    expect(v.warnings).toBeUndefined();
  });

  test("layout is refused with dxf, sheet settings and unknown names", async () => {
    await drawPlate();
    await run("add_layout", { name: "A" });
    await expect(run("export", { path: "p.dxf", format: "dxf", layout: "A" })).rejects.toThrow(/every sheet/);
    for (const extra of [{ paper: "a4" }, { landscape: true }, { fit: true }, { scale: 2 }])
      await expect(run("export", { path: "p.pdf", format: "pdf", layout: "A", ...extra })).rejects.toThrow(/sheet decides/);
    await expect(run("export", { path: "p.pdf", format: "pdf", layout: "B" })).rejects.toThrow(/The layouts are: A\./);
    await expect(run("view_drawing", { layout: "B" })).rejects.toThrow(/No layout/);
  });

  test("base64 round trip handles large binary data", () => {
    const big = new Uint8Array(200_000).map((_, i) => i % 256);
    expect(fromBase64(toBase64(big))).toEqual(big);
  });
});

describe("file tools, app side: what must not get lost", () => {
  test("an overwrite is called off when another drawing was opened while the user was asked", async () => {
    await drawPlate();
    const swap: AgentHost = { ...host, confirm: async () => (store().load(newDocument()), true) };
    await expect(runAgentTool("save_drawing", { path: "a.tcad", _overwrite: true }, swap)).rejects.toThrow(/nothing was written/);
  });

  test("an unsaved title block counts as work even with nothing drawn", async () => {
    store().commit({ label: "Title Block", ops: [{ op: "docProps", before: {}, after: { titleBlock: { title: "House", drawnBy: "", date: "", scale: "", sheetNo: "" } } }] });
    await expect(runAgentTool("new_drawing", { type: "part", units: "mm" }, { ...host, unattended: true })).rejects.toThrow(/Save it first/);
    expect(store().doc.titleBlock?.title).toBe("House");
  });

  test("saving over the file the user opened keeps File > Save on that file; another name doesn't", async () => {
    await drawPlate();
    useDocumentStore.setState({ fileName: "a.tcad", filePath: "/d/a.tcad" });
    const save = async (name: string) => {
      const r = await run("save_drawing", { path: name, _overwrite: true, _full: `/d/${name}` });
      await run("_mark_done", { token: r.__token, stamp: "1", name });
      return store().filePath;
    };
    expect(await save("a.tcad")).toBe("/d/a.tcad");
    expect(await save("b.tcad")).toBeNull();
  });
});

describe("agent folder (bridge)", () => {
  const root = mkdtempSync(join(tmpdir(), "tcad-agent-"));
  const outside = mkdtempSync(join(tmpdir(), "tcad-outside-"));
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  test("refuses absolute paths, '..', wrong types and odd names", () => {
    expect(() => resolveInAgentDir(root, "C:/Windows/win.ini")).toThrow(/absolute/);
    expect(() => resolveInAgentDir(root, "/etc/passwd.tcad")).toThrow(/absolute/);
    expect(() => resolveInAgentDir(root, "../escape.tcad")).toThrow(/'\.\.'/);
    expect(() => resolveInAgentDir(root, "a/../../escape.tcad")).toThrow(/'\.\.'/);
    expect(() => resolveInAgentDir(root, "notes.txt")).toThrow(/Only/);
    expect(() => resolveInAgentDir(root, "bad|name.tcad")).toThrow(/characters/);
    expect(resolveInAgentDir(root, "sub/part.tcad")).toBe(join(root, "sub", "part.tcad"));
  });

  test("refuses a link that leads outside", () => {
    try {
      symlinkSync(outside, join(root, "link"), "junction");
    } catch {
      return; // no permission to make links here: nothing to test
    }
    expect(() => resolveInAgentDir(root, "link/x.tcad")).toThrow(/outside/);
  });

  test("refuses to write through a dangling symlink", () => {
    const link = join(root, "dangling.tcad");
    try {
      symlinkSync(join(outside, "missing.tcad"), link, "file");
    } catch {
      return; // no permission to make file links here: nothing to test
    }
    expect(() => writeAgentFile(root, "dangling.tcad", new TextEncoder().encode("{}"))).toThrow(/link/);
  });

  test("write, exists, read and list", () => {
    const full = writeAgentFile(root, "parts/plate.tcad", new TextEncoder().encode("{}"));
    expect(readFileSync(full, "utf8")).toBe("{}");
    expect(agentFileExists(root, "parts/plate.tcad")).toBe(true);
    expect(readAgentFile(root, "parts/plate.tcad").name).toBe("parts/plate.tcad");
    writeFileSync(join(root, "ignore.txt"), "x");
    expect(listAgentFiles(root).files.map((f) => f.path)).toEqual(["parts/plate.tcad"]);
    expect(() => readAgentFile(root, "missing.tcad")).toThrow(/No file/);
    mkdirSync(join(root, "dir.tcad"));
    expect(() => agentFileExists(root, "dir.tcad")).toThrow(/folder/);
  });

  test("routeCall strips the model's _args, passes _overwrite, writes the returned file, forwards images", async () => {
    const calls: { name: string; args: any }[] = [];
    const hub = {
      call: async (name: string, args: any) => {
        calls.push({ name, args });
        if (name === "save_drawing") return { saved: args.path, __file: { base64: toBase64(new TextEncoder().encode("drawing")) }, __token: "t1" };
        if (name === "open_drawing") return { opened: args.path };
        if (name === "view_drawing") return { shows: "x", __image: { base64: "AAAA", mimeType: "image/png" } };
        return { ok: true };
      },
    };
    const r1 = await routeCall(hub, root, "save_drawing", { path: "r.tcad", _overwrite: false });
    expect(calls[0].args._overwrite).toBe(false); // ours (file did not exist), not the model's
    expect(readFileSync(join(root, "r.tcad"), "utf8")).toBe("drawing");
    expect(JSON.parse(r1.text).file).toBe(join(root, "r.tcad"));
    await routeCall(hub, root, "save_drawing", { path: "r.tcad" });
    expect(calls[2].args._overwrite).toBe(true);
    await routeCall(hub, root, "open_drawing", { path: "r.tcad", _file: { base64: "evil" } });
    expect(text(calls[4].args._file.base64)).toBe("drawing");
    expect(calls.map((c) => c.name)).toEqual(["save_drawing", "_mark_done", "save_drawing", "_mark_done", "open_drawing"]);
    expect(calls[1].args).toEqual({ token: "t1", name: "r.tcad", full: join(root, "r.tcad"), stamp: expect.stringMatching(/^[\d.]+:7$/) });
    const img = await routeCall(hub, root, "view_drawing", {});
    expect(img.image).toEqual({ data: "AAAA", mimeType: "image/png" });
    expect(JSON.parse((await routeCall(hub, root, "list_files", {})).text).files.length).toBeGreaterThan(0);
    await expect(routeCall(hub, root, "open_drawing", { path: "../x.tcad" })).rejects.toThrow(/'\.\.'/);
    await expect(routeCall(hub, root, "_mark_done", { token: "t1" })).rejects.toThrow(/Unknown tool/);
    await expect(routeCall(hub, root, "export", { path: "x.exe", format: "exe" })).rejects.toThrow(/format/);
  });

  test("a save whose mark step fails still reports the written file", async () => {
    const hub = {
      call: async (name: string) => {
        if (name === "_mark_done") throw new Error("Unknown tool '_mark_done'");
        return { __file: { base64: "AAAA" }, __token: "t5" };
      },
    };
    const r = JSON.parse((await routeCall(hub, root, "save_drawing", { path: "marked.tcad" })).text);
    expect(r.file).toBe(join(root, "marked.tcad"));
    expect(r.note).toMatch(/still shows unsaved changes/);
  });

  test("a failed write never tells the app the drawing is saved", async () => {
    const names: string[] = [];
    const hub = {
      call: async (name: string) => {
        names.push(name);
        mkdirSync(join(root, "blocked.tcad", "x"), { recursive: true }); // the write will now fail
        return { __file: { base64: "AAAA" }, __token: "t9" };
      },
    };
    await expect(routeCall(hub, root, "save_drawing", { path: "blocked.tcad" })).rejects.toThrow();
    expect(names).toEqual(["save_drawing"]);
  });
});

describe("allow save & delete: nothing is asked, and only its own work is touched", () => {
  const root = mkdtempSync(join(tmpdir(), "tcad-auto-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root);
    answer = false; // a question would be denied, and is counted in `asked`
  });
  let unattended = true;
  const hub = { call: (name: string, args: unknown) => runAgentTool(name, args, { ...host, unattended }) };
  const go = async (name: string, args: unknown = {}) => JSON.parse((await routeCall(hub, root, name, args)).text);
  const old = () => (existsSync(join(root, ".old")) ? readdirSync(join(root, ".old")) : []);
  const put = (name: string, body = "user's") => writeFileSync(join(root, name), body);
  const drawing = () => {
    store().commit({ label: "Circle", ops: [{ op: "add", index: 0, entity: { id: "u1", layerId: store().doc.layers[0].id, kind: "circle", center: { x: 0, y: 0 }, r: 5 } }] });
  };
  beforeEach(() => {
    unattended = true;
  });

  test("saves over its own file again and again; earlier versions are kept", async () => {
    await drawPlate();
    await go("save_drawing", { path: "plate.tcad" });
    await go("export", { path: "plate.dxf", format: "dxf" });
    const first = readFileSync(join(root, "plate.tcad"), "utf8");
    await drawPlate();
    // Where file names ignore case (Windows, macOS), "Plate" is the same file as "plate".
    const sameFile = existsSync(join(root, "PLATE.tcad"));
    await go("save_drawing", { path: sameFile ? "Plate.tcad" : "plate.tcad" });
    await go("export", { path: "plate.dxf", format: "dxf" });
    expect(asked).toEqual([]);
    expect(old().length).toBe(2);
    expect(readFileSync(join(root, ".old", old().find((f) => f.endsWith(".tcad"))!), "utf8")).toBe(first);
    expect((await go("list_files")).files.length).toBe(2); // .old is not listed
  });

  test("another file is refused, not asked, and stays as it was", async () => {
    put("mine.tcad");
    put("mine.pdf");
    await drawPlate();
    await expect(go("save_drawing", { path: "mine.tcad" })).rejects.toThrow(/Use another name/);
    await expect(go("export", { path: "mine.pdf", format: "pdf" })).rejects.toThrow(/Use another name/);
    await expect(go("delete_file", { path: "mine.tcad" })).rejects.toThrow(/so it stays/);
    expect([asked, old(), readFileSync(join(root, "mine.tcad"), "utf8")]).toEqual([[], [], "user's"]);
  });

  test("a drawing it opened can be saved back, until another drawing is open", async () => {
    await drawPlate();
    await go("save_drawing", { path: "a.tcad" });
    forgetAgentFiles(); // as after a restart: a.tcad is now just a file
    await go("open_drawing", { path: "a.tcad" });
    await drawPlate();
    await go("save_drawing", { path: "a.tcad" });
    await expect(go("delete_file", { path: "a.tcad" })).rejects.toThrow(/so it stays/); // opened, not made
    await go("new_drawing", { type: "part", units: "mm" });
    await drawPlate();
    await expect(go("save_drawing", { path: "a.tcad" })).rejects.toThrow(/Use another name/);
    expect(asked).toEqual([]);
  });

  test("the file the user has open counts by its full path, not by its name", async () => {
    put("a.tcad");
    drawing();
    useDocumentStore.setState({ fileName: "a.tcad", filePath: join(root, "elsewhere", "a.tcad") });
    await expect(go("save_drawing", { path: "a.tcad" })).rejects.toThrow(/Use another name/);
    useDocumentStore.setState({ filePath: join(root, "a.tcad") });
    await go("save_drawing", { path: "a.tcad" });
    expect(old().length).toBe(1);
  });

  test("unsaved work has to be saved before another drawing is started or opened", async () => {
    drawing();
    await expect(go("new_drawing", { type: "part", units: "mm" })).rejects.toThrow(/Save it first/);
    expect(store().doc.entities.length).toBe(1);
    await go("save_drawing", { path: "kept.tcad" });
    await go("new_drawing", { type: "part", units: "mm" });
    expect([store().doc.entities.length, asked.length]).toEqual([0, 0]);
  });

  test("it can delete anything in the open drawing (undo brings it back), and files it made", async () => {
    drawing();
    await go("delete_entities", { ids: ["u1"] });
    store().undo();
    await go("save_drawing", { path: "a.tcad" });
    expect(store().isDirty()).toBe(false);
    const r = await go("delete_file", { path: "a.tcad" });
    expect(existsSync(join(root, "a.tcad"))).toBe(false);
    expect(existsSync(join(root, r.movedTo))).toBe(true);
    expect(store().isDirty()).toBe(true); // only on screen now, so closing warns
    expect(asked).toEqual([]);
    put("a.tcad"); // the user makes one with the same name: not the agent's any more
    await expect(go("delete_file", { path: "a.tcad" })).rejects.toThrow(/so it stays/);
  });

  test("without the checkbox, files are asked about, also its own", async () => {
    unattended = false;
    await drawPlate();
    await go("save_drawing", { path: "a.tcad" });
    await expect(go("delete_file", { path: "a.tcad" })).rejects.toThrow(/did not allow/);
    await expect(go("save_drawing", { path: "a.tcad" })).rejects.toThrow(/did not allow/);
    answer = true;
    await go("delete_file", { path: "a.tcad" });
    expect(asked.length).toBe(3);
    expect(old().length).toBe(1);
  });

  test("the user's unsaved work survives 'delete everything, then start a new drawing'", async () => {
    drawing();
    const r = await go("delete_entities", { ids: ["u1"] });
    await go("new_drawing", { type: "part", units: "mm" });
    const kept = parseDocument(readFileSync(join(root, r.copyKept), "utf8")).doc;
    expect(kept.entities.map((e) => e.id)).toEqual(["u1"]);
    expect(r.copyKept).toStartWith(".old/Untitled before delete ");
  });

  test("no copy is made of the agent's own objects, or of a drawing that is on disk", async () => {
    const { added } = await go("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }] });
    await go("delete_entities", { ids: [added[0].id] });
    drawing();
    await go("save_drawing", { path: "a.tcad" });
    expect((await go("delete_entities", { ids: ["u1"] })).copyKept).toBeUndefined();
    expect(old()).toEqual([]);
  });

  test("an imported DXF can't replace the drawing with the same name", async () => {
    await drawPlate();
    await go("export", { path: "house.dxf", format: "dxf" });
    await go("save_drawing", { path: "house.tcad" });
    forgetAgentFiles();
    await go("open_drawing", { path: "house.tcad" });
    await go("open_drawing", { path: "house.dxf" });
    expect(store().fileName).toBe("house.tcad");
    await expect(go("save_drawing", { path: "house.tcad" })).rejects.toThrow(/Use another name/);
  });

  test("its file becomes the user's once something else changes it", async () => {
    await drawPlate();
    await go("save_drawing", { path: "a.tcad" });
    put("a.tcad", "edited by the user");
    await expect(go("save_drawing", { path: "a.tcad" })).rejects.toThrow(/Use another name/);
    await expect(go("delete_file", { path: "a.tcad" })).rejects.toThrow(/so it stays/);
    expect(readFileSync(join(root, "a.tcad"), "utf8")).toBe("edited by the user");
  });

  test("a save that finishes after another drawing was opened doesn't mark that one saved", async () => {
    await drawPlate();
    const r = await runAgentTool("save_drawing", { path: "a.tcad" }, host) as any;
    store().load(newDocument());
    drawing();
    await run("_mark_done", { token: r.__token, stamp: "1", name: "a.tcad" });
    expect([store().fileName, store().isDirty()]).toEqual(["Untitled", true]);
  });

  test("the .old folder is out of reach, and a missing file says so", async () => {
    for (const path of [".old/a.tcad", "x/.old/a.tcad", ".a.tcad"]) await expect(go("delete_file", { path })).rejects.toThrow(/dot/);
    await expect(go("delete_file", { path: "none.tcad" })).rejects.toThrow(/No file/);
    await expect(go("delete_file", { path: "../a.tcad" })).rejects.toThrow(/not allowed/);
  });
});
