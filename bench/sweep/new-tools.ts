// The tools of PR 177 and those of 2026-12-25 (parts, schedules, hole dimensions), with what each must really do, not only that it answers.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { call, check, dir, no, ok, snapshot, store } from "./world";
import { on } from "./fixtures";

const ids = () => store().doc.entities.map((e) => e.id);
const tagged = (name: string) => store().doc.entities.filter((e) => e.tags?.includes(name));
const panelCount = async (name: string) => ((await ok("edit_panels", { name }))?.count ?? 0) as number;
const bytes = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f)) : null);

export const newTools: Record<string, () => Promise<void>> = {
  async "fastening layouts"() {
    await on("empty drawing");
    await no("draw_panel_fixings", { panels: "north" }, "no layout", "high");
    await no("edit_panel_fixings", { name: "fix" }, "no fastening layout", "high");
    for (const wall of ["composite wall", "phenolic wall (mm)"]) {
      await on(wall);
      const panels = wall.startsWith("composite") ? "north" : "south";
      const n = await panelCount(panels);
      const made = await ok("draw_panel_fixings", { panels, name: "fix" }, "high");
      check(!made || made.panels.length === n, "draw_panel_fixings", { panels }, `lists ${made?.panels?.length} panels, the layout has ${n}`, "every panel");
      const count = made?.clips ?? made?.rivets;
      const word = wall.startsWith("composite") ? "clips" : "rivets";
      check(!made || count > 0, "draw_panel_fixings", { panels }, `${count} ${word}`, "more than none");
      for (const spacing of ["12 in", "4 ft", "1000 ft", 1, 0, -100]) {
        if (typeof spacing === "number" && spacing <= 0) await no("edit_panel_fixings", { name: "fix", spacing }, "a spacing must be above zero", "high");
        else await call("edit_panel_fixings", { name: "fix", spacing });
      }
      await no("edit_panel_fixings", { name: "nosuch" }, "wrong name", "high");
      await no("draw_panel_fixings", { panels: "nosuch" }, "wrong name", "high");
      await no("draw_panel_fixings", { panels, name: "fix2" }, "one fastening layout per panel layout");
      // It follows the layout.
      const before = tagged("fix").length;
      const changed = await ok("edit_panels", { name: panels, panelWidth: "2 ft" });
      check(!changed || before === 0 || tagged("fix").length !== before, "edit_panels", { name: panels, panelWidth: "2 ft" }, `the fastening layout kept its ${before} objects`, "it is redrawn for the narrower panels", "medium");
      const after = await ok("edit_panel_fixings", { name: "fix", spacing: 600 });
      const now = await panelCount(panels);
      check(!after || after.panels.length === now, "edit_panel_fixings", { name: "fix", spacing: 600 }, `lists ${after?.panels?.length} panels, the layout now has ${now}`, "follows the layout", "high");
    }
  },

  async "wall sections"() {
    await on("empty drawing");
    await no("draw_panel_sections", { panels: "north" }, "no layout", "high");
    await no("edit_panel_sections", { name: "sec" }, "no sections", "high");
    for (const wall of ["composite wall", "phenolic wall (mm)"]) {
      await on(wall);
      const panels = wall.startsWith("composite") ? "north" : "south";
      const made = await ok("draw_panel_sections", { panels, name: "sec" }, "high");
      check(!made || made.sections.length > 0, "draw_panel_sections", { panels }, "no sections", "at least one");
      await call("edit_panel_sections", { name: "sec" });
      await ok("edit_panel_sections", { name: "sec", scale: 4, insulation: "3 in", columns: 2 });
      await ok("edit_panel_sections", { name: "sec", framing: "wood", ground: "1 ft", studs: "16 in" }, "low");
      await no("draw_panel_sections", { panels, cuts: [{ x: "500 ft" }] }, "a cut beside the wall");
      await no("draw_panel_sections", { panels, cuts: [{ x: -100 }] }, "a cut beside the wall");
      await no("draw_panel_sections", { panels, cuts: [] }, "no cuts at all", "low");
      await no("draw_panel_sections", { panels, name: "sec2" }, "one set of sections per panel layout");
      for (const bad of [{ scale: 0 }, { scale: -2 }, { columns: 0 }, { sheathing: 0 }, { studs: 0 }, { spacing: 0 }])
        await no("edit_panel_sections", { name: "sec", ...bad }, "must be above zero");
      await no("edit_panel_sections", { name: "nosuch" }, "wrong name", "high");
      await ok("edit_panels", { name: panels, height: "14 ft" });
      await call("edit_panel_sections", { name: "sec" });
      await on(wall);
      await ok("draw_panel_sections", { panels, name: "cut", cuts: [{ x: "1 ft", name: "A" }, { x: "7 ft", name: "B" }] }, "medium");
    }
  },

  async "panel list and cutting files"() {
    await on("empty drawing");
    await no("export_panel_list", { panels: "north", path: "a.xlsx" }, "no layout", "high");
    await no("export_panel_cuts", { panels: "north", path: "a.zip" }, "no layout", "high");
    for (const wall of ["composite wall", "phenolic wall (mm)"]) {
      await on(wall);
      const panels = wall.startsWith("composite") ? "north" : "south";
      const f = panels + "-list.xlsx";
      const args = { panels, path: f };
      await ok("export_panel_list", args, "high");
      const xlsx = bytes(f);
      check(!!xlsx && !!unzipSync(new Uint8Array(xlsx))["xl/workbook.xml"], "export_panel_list", args, "no workbook on disk", "an .xlsx file", "high");
      await ok("export_panel_list", args, "high"); // twice: overwrite
      await no("export_panel_list", { panels, path: "list.pdf" }, "wrong extension");
      await no("export_panel_list", { panels, path: "../list.xlsx" }, "outside the folder", "high");
      await no("export_panel_list", { panels: "nosuch", path: "n.xlsx" }, "wrong name", "high");
      await no("export_panel_cuts", { panels: "nosuch", path: "n.zip" }, "wrong name", "high");

      if (panels === "south") await ok("draw_panel_fixings", { panels });
      const z = panels + "-cuts.zip";
      const cut = await ok("export_panel_cuts", { panels, path: z }, "high");
      const zip = bytes(z);
      if (zip && cut) {
        const files = unzipSync(new Uint8Array(zip));
        const n = await panelCount(panels);
        const dxfs = Object.keys(files).filter((k) => k.endsWith(".dxf"));
        const types = new Set(cut.files.map((x: any) => x.name)).size;
        check(dxfs.length === cut.files.length && dxfs.length >= 1 && dxfs.length <= n, "export_panel_cuts", { panels, path: z }, `${dxfs.length} DXF files, answer lists ${cut.files.length} (${types} names), layout has ${n} panels`, "one file per panel listed", "medium");
        for (const k of dxfs) if (/\bNaN\b|Infinity|undefined/.test(strFromU8(files[k]))) check(false, "export_panel_cuts", { panels, path: z }, `${k} contains NaN or undefined`, "numbers only", "high");
      }
      await ok("export_panel_cuts", { panels, path: panels + "-face.zip", side: "face", units: "mm", hole: "1/2 in" });
      await no("export_panel_cuts", { panels, path: "h0.zip", hole: 0 }, "a hole of no size");
      await no("export_panel_cuts", { panels, path: "h9.zip", hole: "10 ft" }, "a hole larger than a panel", "high");
      await no("export_panel_cuts", { panels, path: "u.zip", units: "ft" }, "unknown units");
      await no("export_panel_cuts", { panels, path: "s.zip", side: "top" }, "unknown side");
      const listed = await ok("list_files");
      const names = JSON.stringify(listed);
      check(names.includes(f) && names.includes(z), "list_files", {}, "the exported .xlsx or .zip is not listed", "both listed", "high");
      await ok("delete_file", { path: f });
      check(!existsSync(join(dir, f)), "delete_file", { path: f }, "the file is still there", "moved away", "high");
    }
    await on("composite wall");
    for (const id of ids().slice(0, 1)) await ok("export_panel_list", { panels: id, path: "by-id.xlsx" }, "low");
  },

  async revisions() {
    await on("empty drawing");
    await ok("list_revisions");
    await no("draw_revision", { at: { x: 0, y: 0 } }, "no revision yet", "high");
    await no("edit_revision", { no: "1", text: "x" }, "no revision yet", "high");
    const first = await ok("add_revision", { text: "Moved window" }, "high");
    const second = await ok("add_revision", { text: "Moved door" }, "high");
    check(!first || !second || first.no !== second.no, "add_revision", {}, `both are number ${first?.no}`, "the next number", "high");
    await no("add_revision", { text: "again", no: "1" }, "a number used twice", "high");
    await no("add_revision", { text: "" }, "empty words");
    await no("add_revision", { text: "   " }, "only spaces", "low");
    await ok("edit_revision", { no: "2", to: "B" });
    await no("edit_revision", { no: "B", to: "1" }, "a number used twice", "high");
    await ok("edit_revision", { no: "1" }); // with only the number: what it is now
    await no("edit_revision", { no: "9", text: "x" }, "no such revision", "high");
    await no("edit_revision", { no: "1", remove: true, text: "x" }, "remove and change at once");

    await on("composite wall");
    await ok("add_revision", { text: "Window moved" });
    for (const args of [{ around: ["north"] }, { around: ["W1"] }, { around: ["north/W1", "north"] }, { box: [{ x: 0, y: 0 }, { x: "4 ft", y: "3 ft" }] }, { points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 500, y: 800 }] }, { at: { x: 100, y: 100 } }, { around: ["north"], arc: 50 }])
      await ok("draw_revision", args, "medium");
    await no("draw_revision", {}, "nowhere to draw");
    await no("draw_revision", { around: ["nosuch"] }, "wrong name", "high");
    await no("draw_revision", { around: [] }, "nothing to go around");
    await no("draw_revision", { box: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }, "a box of no size");
    await no("draw_revision", { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }, "two points are no outline");
    await no("draw_revision", { at: { x: 0, y: 0 }, no: "7" }, "no such revision", "high");
    const list = await ok("list_revisions");
    check(!list || JSON.stringify(list).includes("Window moved"), "list_revisions", {}, JSON.stringify(list).slice(0, 120), "the revision with its words", "high");
    const count = ids().length;
    await ok("edit_revision", { no: "1", show: "none" });
    await ok("edit_revision", { no: "1", show: "cloud" });
    await ok("edit_revision", { no: "1", remove: true }, "high");
    check(ids().length < count, "edit_revision", { no: "1", remove: true }, "the marks stayed", "the clouds and triangles go too", "high");
    await ok("add_revision", { text: "Far" });
    await no("draw_revision", { box: [{ x: -1e9, y: -1e9 }, { x: 1e9, y: 1e9 }] }, "a cloud of 2000 km", "low");
  },

  async "sheet text"() {
    await on("empty drawing");
    await no("add_sheet_text", { layout: "S1", text: "x", at: { x: 10, y: 10 } }, "no sheet", "high");
    await no("edit_sheet_text", { layout: "S1" }, "no sheet", "high");
    await on("plate with notes and a sheet");
    const made = await ok("add_sheet_text", { layout: "S1", text: "Check on site", at: { x: 20, y: 60 }, height: 3, width: 60, align: "left", color: "#ff0000", bold: true }, "high");
    const listed = await ok("edit_sheet_text", { layout: "S1" });
    check(!made || listed?.texts?.some((t: any) => t.id === made.id), "edit_sheet_text", { layout: "S1" }, "the new text is not listed", "listed with its id", "high");
    await ok("edit_sheet_text", { layout: "S1", id: made?.id, text: "Checked", at: { x: 30, y: 70 } });
    await ok("add_sheet_text", { layout: "S1", text: "Upright", at: { x: 10, y: 90 }, rotation: 90 }, "high");
    await ok("edit_sheet_text", { layout: "S1", id: made?.id, rotation: 90 }, "high");
    const same = snapshot();
    await ok("edit_sheet_text", { layout: "S1", id: made?.id });
    check(same === snapshot(), "edit_sheet_text", { layout: "S1", id: made?.id }, "changed something", "no change without fields");
    for (const [args, why] of [
      [{ text: "", at: { x: 10, y: 10 } }, "empty words"],
      [{ text: "   ", at: { x: 10, y: 10 } }, "only spaces"],
      [{ text: "x", at: { x: 10, y: 10 }, height: 0 }, "letters of no height"],
      [{ text: "x", at: { x: 10, y: 10 }, height: 5000 }, "letters far taller than the sheet"],
      [{ text: "x", at: { x: 10, y: 10 }, width: -5 }, "a width below zero"],
      [{ text: "x", at: { x: 1e7, y: 10 } }, "far off the sheet"],
      [{ text: "x", at: { x: 10, y: 10 }, color: "reddish" }, "not a colour"],
      [{ text: "x", at: { x: 10, y: 10 }, layer: "nosuch" }, "wrong layer"],
    ] as const)
      await no("add_sheet_text", { layout: "S1", ...args }, why, why === "far off the sheet" || why.includes("taller") || why.includes("spaces") ? "low" : "medium");
    await ok("add_sheet_text", { layout: "S1", text: "6 ft\nunicode Ø ½″ 漢", at: { x: "1 in", y: "2 in" } }, "medium");
    await no("edit_sheet_text", { layout: "S1", id: "nosuch", text: "y" }, "wrong id", "high");
    await no("edit_sheet_text", { layout: "nosuch", id: made?.id, text: "y" }, "wrong sheet", "high");
    await ok("edit_sheet_text", { layout: "S1", id: made?.id, remove: true }, "high");
    await no("edit_sheet_text", { layout: "S1", id: made?.id, remove: true }, "removed twice", "high");
  },

  async "find and replace"() {
    await on("empty drawing");
    const none = await ok("find_replace_text", { find: "x" });
    check(!none || none.found === 0, "find_replace_text", { find: "x" }, `found ${none?.found}`, "0", "high");
    await ok("find_replace_text", { find: "x", replace: "y" });
    await on("plate with notes and a sheet");
    await ok("set_sheet", { titleBlock: { title: "PLATE SHEET", drawnBy: "AB" } });
    const found = await ok("find_replace_text", { find: "plate" });
    check(!found || found.found >= 2, "find_replace_text", { find: "plate" }, `found ${found?.found}`, "the note and the title block", "high");
    const changed = await ok("find_replace_text", { find: "plate", replace: "PANEL" }, "high");
    check(!changed || !found || changed.replaced + (changed.skipped?.reduce((n: number, s: any) => n + s.count, 0) ?? 0) === found.found, "find_replace_text", { find: "plate", replace: "PANEL" }, `replaced ${changed?.replaced} of ${found?.found}, skipped ${JSON.stringify(changed?.skipped ?? [])}`, "all, or the rest listed as skipped", "medium");
    await ok("find_replace_text", { find: "steel", replace: "stainless steel" });
    const twice = await ok("find_replace_text", { find: "stainless", matchCase: true, wholeWords: true });
    check(!twice || twice.found >= 1, "find_replace_text", { find: "stainless" }, `found ${twice?.found}`, "the new word", "medium");
    await no("find_replace_text", { find: "" }, "nothing to look for", "high");
    await no("find_replace_text", { find: "   " }, "only spaces", "low");
    for (const find of ["(", ".*", "[", "\\", "$1", "PANEL\nA"]) await ok("find_replace_text", { find });
    await ok("find_replace_text", { find: "All", replace: "$& $1" });
    const literal = await ok("find_replace_text", { find: "$& $1" });
    check(!literal || literal.found >= 1, "find_replace_text", { find: "All", replace: "$& $1" }, "the new words are not there as written", "replacement text taken literally", "high");
    await ok("find_replace_text", { find: "GENERAL NOTES", replace: "" });
    await on("composite wall");
    const renamed = await ok("find_replace_text", { find: "North elevation", replace: "East elevation" });
    const made = await ok("edit_panels", { name: "north", panelWidth: "2 ft" });
    const back = await ok("find_replace_text", { find: "East elevation" });
    check(!made || !back || !renamed?.replaced || back.found > 0, "find_replace_text", { find: "East elevation" }, "the new wall name is gone after editing the panels", "replaced words stay, or were listed as skipped", "medium");
  },

  async "picture behind"() {
    await on("empty drawing");
    await ok("edit_underlay", {});
    for (const args of [{ width: 100 }, { fade: 0.5 }, { remove: true }, { hidden: true }]) await no("edit_underlay", args, "there is no picture", "high");
    await on("drawing over a picture");
    const info = await ok("edit_underlay", {});
    check(!info || !!info.picture, "edit_underlay", {}, JSON.stringify(info), "where the picture lies", "high");
    await ok("edit_underlay", { width: "10 ft" }, "high");
    const wide = await ok("edit_underlay", {});
    const box = wide?.box;
    if (box) check(Math.abs(box.maxX - box.minX - 3048) < 1, "edit_underlay", { width: "10 ft" }, `the picture is ${box.maxX - box.minX} mm wide`, "3048 mm", "high");
    await ok("edit_underlay", { scale: { from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, length: 200 } }, "high");
    const scaled = (await ok("edit_underlay", {}))?.box;
    if (scaled) check(Math.abs(scaled.maxX - scaled.minX - 6096) < 1, "edit_underlay", { scale: "2x" }, `width ${scaled.maxX - scaled.minX}`, "6096 mm", "medium");
    await ok("edit_underlay", { at: { x: "1 ft", y: 0 }, fade: 0, snap: false, hidden: true });
    await ok("edit_underlay", { hidden: false, snap: true, fade: 0.9 });
    for (const [args, why] of [
      [{ width: 0 }, "no width"],
      [{ width: -5 }, "a width below zero"],
      [{ width: "100000 miles" }, "not a size"],
      [{ width: 1e12 }, "a picture a million km wide"],
      [{ fade: 2 }, "fade above 0.9"],
      [{ fade: -1 }, "fade below 0"],
      [{ printed: 48 }, "a picture that is not a PDF page"],
      [{ scale: { from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, length: 100 } }, "two equal points"],
      [{ scale: { from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, length: 0 } }, "no length"],
      [{ width: 100, scale: { from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, length: 1 } }, "two sizes at once"],
      [{ remove: true, fade: 0 }, "remove and change at once"],
      [{ remove: false }, "nothing to change"],
    ] as const)
      await no("edit_underlay", args, why, why.includes("million") || why.includes("nothing") ? "low" : "medium");
    await ok("save_drawing", { path: "with-picture.tcad" });
    await ok("edit_underlay", { remove: true }, "high");
    check(!store().doc.underlay, "edit_underlay", { remove: true }, "the picture is still there", "gone", "high");
    check((statSync(join(dir, "with-picture.tcad")).size ?? 0) > 100, "save_drawing", {}, "tiny file", "the drawing with its picture");
  },

  async "parts for a machine"() {
    await on("empty drawing");
    await ok("new_drawing", { type: "part", units: "mm" });
    const slot = { kind: "slot", name: "s", center: { x: 200, y: 150 }, length: 60, width: 10, rotation: 90 };
    const rect = (name: string, x0: number, y0: number, x1: number, y1: number) => ({ kind: "rect", name, from: { x: x0, y: y0 }, to: { x: x1, y: y1 } });
    await ok("add_shapes", { shapes: [rect("board", 0, 0, 400, 300), slot, rect("groove", 40, 40, 60, 260), rect("hole", 300, 100, 340, 140)] }, "high");
    // Shapes move to a layer with its own work, and a shape can name its layer.
    const moved = await ok("set_layer", { name: "GROOVE", work: "pocket", depth: 6, ids: ["groove"] });
    check(!moved || moved.moved === 1, "set_layer", { ids: ["groove"] }, `moved ${moved?.moved}`, "one shape moved");
    await no("set_layer", { name: "GROOVE", ids: ["nosuch"] }, "a shape that isn't there");
    await no("add_shapes", { shapes: [{ ...slot, name: "x", layer: "nosuch" }] }, "a layer that isn't there");
    await no("add_shapes", { shapes: [{ ...slot, name: "x", length: 5 }] }, "a slot shorter than it is wide");
    const board = 400 * 300 - 40 * 40 - (50 * 10 + Math.PI * 25);
    const area = async (what: string, want: number) => {
      const r = await ok("check_cutting", { units: "mm" });
      check(!r || (r.ready && r.parts === 1 && r.holes === 2 && Math.abs(r.area - want) < 1), "check_cutting", what, `ready ${r?.ready}, ${r?.parts} parts, ${r?.holes} holes, area ${r?.area}`, `ready, 1 part, 2 holes, area ${want.toFixed(1)}`, "high");
    };
    await area("a board", board);
    // Room for the cutter in the corners: the bites take a little more out, a second time nothing more, and they come off again.
    for (const style of ["dogbone", "tbone"]) {
      const r = await ok("relieve_corners", { ids: ["hole"], cutter: 6, style });
      check(!r || r.corners === 4, "relieve_corners", { style }, `${r?.corners} corners`, "4 corners");
      const bitten = (await ok("check_cutting", { units: "mm" }))?.area as number;
      check(bitten < board - 15 && bitten > board - 80, "relieve_corners", { style }, `the board is left with ${bitten} mm²`, `a little under ${board.toFixed(0)}`, "high");
      await call("relieve_corners", { ids: ["hole"], cutter: 6, style });
      const again = (await ok("check_cutting", { units: "mm" }))?.area as number;
      check(Math.abs(again - bitten) < 1, "relieve_corners", { style }, `a second time leaves ${again} mm²`, `still ${bitten}`, "high");
      await ok("relieve_corners", { ids: ["hole"], remove: true });
      await area(`after ${style} was taken off`, board);
    }
    await ok("relieve_corners", { ids: ["hole"], cutter: 6, at: [{ x: 300, y: 100 }] });
    await no("relieve_corners", { ids: ["hole"], cutter: 6, at: [{ x: 900, y: 900 }] }, "a corner that isn't there");
    await no("relieve_corners", { ids: ["hole"], cutter: 200 }, "a cutter wider than the hole");
    // The whole drawing is no file for a machine.
    await no("export", { path: "w.dxf", format: "dxf" }, "a plain DXF of parts with layers for a machine", "high");
    await ok("export", { path: "w.dxf", format: "dxf", whole: true });
    // An empty layer for a machine stops the file until it is said to be meant.
    await ok("set_layer", { name: "ENGRAVE", work: "engrave" });
    await no("export_cutting", { path: "c.dxf", units: "mm" }, "a layer for engraving with nothing on it", "high");
    await no("export_cutting", { path: "c.dxf", units: "mm", meant: ["nosuch"] }, "a word that isn't a choice");
    await ok("export_cutting", { path: "c.dxf", units: "mm", meant: ["layer"] });
    check(!!bytes("c.dxf")?.length, "export_cutting", { path: "c.dxf" }, "no file", "a file", "high");
  },

  async "door and window schedule"() {
    await on("empty drawing");
    await no("schedule_openings", {}, "no doors or windows", "medium");
    await ok("new_drawing", { type: "building", units: "mm" });
    await ok("add_rooms", { rooms: [{ name: "Office", x: 0, y: 0, width: 4000, height: 3000 }], thickness: 100 });
    const wall = store().doc.entities.find((e) => e.kind === "wall")!.id;
    const put = (symbol: string, x: number) => ({ symbol, position: { x, y: 0 }, wallId: wall });
    await ok("insert_symbols", { symbols: [put("door-single", 1000), put("window", 3000)] });
    for (const kind of ["room", "door", "window"]) {
      const r = await ok("list_entities", { kind });
      check(!r || r.total === 1, "list_entities", { kind }, `${r?.total} found`, "1", "high");
    }
    const first = await ok("schedule_openings", { doorHeight: 2032, windowHeight: 1200, windowSill: 900 }, "high");
    check(!first || (first.doors.length === 1 && first.windows.length === 1), "schedule_openings", {}, `${first?.doors?.length} doors, ${first?.windows?.length} windows`, "one of each", "high");
    const count = ids().length;
    const second = await ok("schedule_openings", {});
    check(ids().length === count, "schedule_openings", "a second time", `${ids().length} objects`, `${count}, brought up to date in place`, "high");
    check(JSON.stringify(second?.doors) === JSON.stringify(first?.doors), "schedule_openings", "a second time", JSON.stringify(second?.doors), "the same numbers and heights", "high");
    await ok("schedule_openings", { set: [{ mark: "1", newMark: "D7", remarks: "FIRE RATED" }, { at: { x: 3000, y: 0 }, type: "CASEMENT" }] });
    const third = await ok("schedule_openings", {});
    check(third?.doors?.[0]?.mark === "D7" && third?.windows?.[0]?.type === "CASEMENT", "schedule_openings", { set: "mark and type" }, JSON.stringify(third), "door D7 and a casement window", "high");
    await no("schedule_openings", { set: [{ mark: "nosuch", height: 2000 }] }, "a number that isn't there");
    await no("schedule_openings", { doorHeight: 0 }, "a door of no height");
  },

  async "hole dimensions"() {
    await on("composite wall");
    await no("dimension_holes", {}, "panels without holes");
    await on("drilled panels");
    const count = () => store().doc.entities.filter((e) => e.kind === "dimension").length;
    await ok("dimension_holes", {}, "high");
    const n = count();
    check(n > 0, "dimension_holes", {}, "no dimensions", "some", "high");
    await ok("dimension_holes", {});
    check(count() === n, "dimension_holes", "a second time", `${count()} dimensions`, `${n}, the earlier ones replaced`, "high");
    await no("dimension_holes", { panels: ["M-99"] }, "a panel that isn't there");
    // The holes copied to the next panel get theirs too.
    await ok("copy_holes", { from: ["M-1"], to: ["M-2"] });
    await ok("dimension_holes", { each: true });
    check(count() > n, "dimension_holes", { each: true }, `${count()} dimensions for two panels`, `more than the ${n} of one`, "high");
  },
};
