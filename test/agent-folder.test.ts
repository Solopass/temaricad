// Which folder the agent works in, when Documents was moved (OneDrive does that), and files left in the old one.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agentDirs, windowsDocuments } from "../bridge/files";
import { routeCall } from "../bridge/route";

const base = mkdtempSync(join(tmpdir(), "tcad-folder-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const dirs = { dir: join(base, "new"), old: join(base, "old") };
beforeEach(() => {
  for (const d of [dirs.dir, dirs.old]) {
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d);
  }
});
const sent: any[] = [];
const hub = {
  call: async (name: string, args: any) => {
    sent.push({ name, args });
    return name === "save_drawing" ? { __file: { base64: btoa("saved") }, __token: "t" } : { ok: true };
  },
} as any;
const go = async (name: string, args = {}) => JSON.parse((await routeCall(hub, dirs, name, args)).text);

test("Windows says where Documents is; without an answer it is in the home folder", () => {
  expect(windowsDocuments(() => "D:\\Cloud\\Documents\r\n")).toBe("D:\\Cloud\\Documents");
  expect(windowsDocuments(() => "\r\n")).toBeNull();
  expect(windowsDocuments(() => { throw new Error("no powershell"); })).toBeNull();
  const env = process.env.TEMARICAD_AGENT_DIR;
  delete process.env.TEMARICAD_AGENT_DIR;
  try {
    expect(agentDirs(() => base).dir).toBe(join(base, "TemariCAD"));
    expect(agentDirs(() => null)).toEqual({ dir: join(homedir(), "Documents", "TemariCAD") });
    process.env.TEMARICAD_AGENT_DIR = "/elsewhere";
    expect(agentDirs(() => base)).toEqual({ dir: "/elsewhere" });
  } finally {
    if (env === undefined) delete process.env.TEMARICAD_AGENT_DIR;
    else process.env.TEMARICAD_AGENT_DIR = env;
  }
});

test("files in the old folder are listed, opened, saved and deleted where they are", async () => {
  writeFileSync(join(dirs.old, "shelf.tcad"), "old shelf");
  writeFileSync(join(dirs.dir, "plan.tcad"), "plan");
  const { folder, files } = await go("list_files");
  expect([folder, files.map((f: any) => [f.path, f.folder])]).toEqual([dirs.dir, [["plan.tcad", undefined], ["shelf.tcad", dirs.old]]]);
  await go("open_drawing", { path: "shelf.tcad" });
  expect(sent.at(-1).args._full).toBe(join(dirs.old, "shelf.tcad"));
  expect((await go("save_drawing", { path: "shelf.tcad" })).file).toBe(join(dirs.old, "shelf.tcad"));
  expect(sent.at(-2).args._overwrite).toBe(true);
  await go("delete_file", { path: "shelf.tcad" });
  expect(existsSync(join(dirs.old, "shelf.tcad"))).toBe(false);
});

test("new files go to the present folder, which wins when both have the name", async () => {
  expect((await go("save_drawing", { path: "new.tcad" })).file).toBe(join(dirs.dir, "new.tcad"));
  writeFileSync(join(dirs.old, "new.tcad"), "older");
  await go("save_drawing", { path: "new.tcad" });
  expect(readFileSync(join(dirs.old, "new.tcad"), "utf8")).toBe("older");
  const list = await go("list_files");
  expect(list.files.map((f: any) => f.path)).toEqual(["new.tcad"]);
  expect(list.note).toContain("new.tcad");
});

test("a folder in the present folder hides an older file of the same name instead of crashing", async () => {
  mkdirSync(join(dirs.dir, "shadow.tcad"));
  writeFileSync(join(dirs.old, "shadow.tcad"), "older");
  writeFileSync(join(dirs.old, "keep.tcad"), "kept");
  const list = await go("list_files");
  expect(list.files.map((f: any) => f.path)).toEqual(["keep.tcad"]);
  expect(list.note).toContain("shadow.tcad");
});

test("xlsx and zip files in the older agent folder are listed, exported and deleted", async () => {
  writeFileSync(join(dirs.old, "panels.xlsx"), "old xlsx");
  writeFileSync(join(dirs.old, "cuts.zip"), "old zip");

  const list = await go("list_files");
  expect(list.files.map((f: any) => [f.path, f.folder]).sort()).toEqual([
    ["cuts.zip", dirs.old],
    ["panels.xlsx", dirs.old],
  ]);

  const exportHub = {
    call: async (name: string, args: any) => {
      sent.push({ name, args });
      if (name === "export_panel_list") return { exported: args.path, format: "xlsx", __file: { base64: btoa("new xlsx") }, __token: "t1" };
      if (name === "export_panel_cuts") return { exported: args.path, format: "zip", __file: { base64: btoa("new zip") }, __token: "t2" };
      return { ok: true };
    },
  } as any;
  const goExp = async (name: string, args = {}) => JSON.parse((await routeCall(exportHub, dirs, name, args)).text);

  const xl = await goExp("export_panel_list", { panels: "north", path: "panels.xlsx" });
  expect(xl.file).toBe(join(dirs.old, "panels.xlsx"));
  expect(readFileSync(join(dirs.old, "panels.xlsx"), "utf8")).toBe("new xlsx");

  const zp = await goExp("export_panel_cuts", { panels: "north", path: "cuts.zip" });
  expect(zp.file).toBe(join(dirs.old, "cuts.zip"));
  expect(readFileSync(join(dirs.old, "cuts.zip"), "utf8")).toBe("new zip");

  await go("delete_file", { path: "panels.xlsx" });
  await go("delete_file", { path: "cuts.zip" });
  expect(existsSync(join(dirs.old, "panels.xlsx"))).toBe(false);
  expect(existsSync(join(dirs.old, "cuts.zip"))).toBe(false);
});
