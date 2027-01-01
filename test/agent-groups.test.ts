import { describe, expect, test } from "bun:test";
import { WRITING_RULES, followUpGroups, toolGroupsFor, writingRulesFor } from "../src/agent/instructions";
import { AGENT_TOOLS, JOB_TOOLS, TOOL_GROUPS, filterToolsByGroups } from "../src/agent/toolDefs";
import { runAgentTool } from "../src/agent/tools";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

describe("tool domain groups", () => {
  test("every registered tool belongs to a known group", () => {
    const missing = AGENT_TOOLS.filter((t) => !Object.hasOwn(TOOL_GROUPS, t.name)).map((t) => t.name);
    expect(missing).toEqual([]);
  });

  test("filterToolsByGroups keeps all tools when unset, and always keeps core and files", () => {
    expect(filterToolsByGroups(AGENT_TOOLS, undefined)).toHaveLength(AGENT_TOOLS.length);
    expect(filterToolsByGroups(AGENT_TOOLS, "  ")).toHaveLength(AGENT_TOOLS.length);

    const panelsOnly = filterToolsByGroups(AGENT_TOOLS, "panels").map((t) => t.name);
    expect(panelsOnly).toContain("add_shapes");
    expect(panelsOnly).toContain("save_drawing");
    expect(panelsOnly).toContain("draw_panels");
    expect(panelsOnly).not.toContain("add_rooms");
    expect(panelsOnly).not.toContain("draw_solids");
    expect(panelsOnly.length).toBeLessThan(AGENT_TOOLS.length);
  });
});

describe("domain-scoped writingRulesFor", () => {
  test("keeps only relevant domain rules for focused tasks", () => {
    const panels = writingRulesFor("Lay out composite panels on a 30 ft gable wall");
    expect(panels).toContain("- draw_panels");
    expect(panels).not.toContain("- add_rooms");
    expect(panels).not.toContain("- draw_solids");

    const floorPlan = writingRulesFor("Draw a small floor plan with a kitchen and bedroom");
    expect(floorPlan).toContain("- add_rooms");
    expect(floorPlan).not.toContain("- draw_panels");
  });

  test("falls back to full WRITING_RULES when task is general", () => {
    expect(writingRulesFor("Draw a logo")).toBe(WRITING_RULES);
  });

  test("ignores sheet/domain words in the open drawing description and keeps all rules for sheet-only tasks", () => {
    const drawing = [
      "Units: mm, scale 1:1",
      "Layers: Layer 0 (active)",
      "Objects: 0",
      "Paper sheet: A3 landscape (420 x 297 mm), title block empty",
      "Layouts: none",
    ].join("\n");

    const chair = writingRulesFor("Draw a chair", drawing);
    expect(chair).toContain("- draw_solids");
    expect(chair).not.toContain("- add_rooms");
    expect(chair).not.toContain("- draw_panels");

    const sheetOnly = writingRulesFor("Put this on a PDF sheet", drawing);
    expect(sheetOnly).toBe(WRITING_RULES);
  });
});

describe("toolGroupsFor", () => {
  test("returns matching domain groups and undefined for general or sheet-only tasks", () => {
    expect(toolGroupsFor("Draw a chair")).toBe("solids,part");
    expect(toolGroupsFor("Draw a bracket")).toBe("solids,part");
    expect(toolGroupsFor("Lay out panels on an A1 sheet")).toBe("panels,sheet");
    expect(toolGroupsFor("Draw a floor plan with a kitchen and bedroom")).toBe("building");
    expect(toolGroupsFor("Draw a logo")).toBeUndefined();
    expect(toolGroupsFor("Put this on a PDF sheet")).toBeUndefined();
  });
});

describe("a task about two things keeps the tools for both", () => {
  for (const [task, tool] of [
    ["Draw a room with four chairs and two tables", "draw_solids"],
    ["Put a composite panel layout next to the house", "add_walls"],
    ["Draw a wall with a shelf on it", "add_walls"],
    ["Draw a bracket and two doors", "insert_symbols"],
    ["Trim the wall at the door", "trim"],
    ["Cut a round hole in the panel", "boolean"],
    ["Put a revision cloud around the window", "draw_revision"],
    ["Add a note about the door in the corner of the page", "add_sheet_text"],
  ])
    test(task, () => {
      const groups = toolGroupsFor(task);
      expect(groups).toBeDefined();
      expect(filterToolsByGroups(AGENT_TOOLS, groups).map((t) => t.name)).toContain(tool);
    });

  test("the writing rules too", () => {
    expect(writingRulesFor("Draw a room with four chairs")).toContain("- draw_solids");
    expect(writingRulesFor("Draw a room and save it as room.tcad")).toContain("- set_sheet");
  });
});

describe("toolGroupsFor looks at the open drawing", () => {
  const draw = async (tool: string, args: Record<string, unknown>) => {
    useDocumentStore.getState().load(newDocument());
    await runAgentTool(tool, args, { confirm: async () => true, zoomFit: () => {} });
    return useDocumentStore.getState().doc;
  };
  const toolsFor = (task: string, doc?: Parameters<typeof toolGroupsFor>[1]) => filterToolsByGroups(AGENT_TOOLS, toolGroupsFor(task, doc)).map((t) => t.name);

  test("a panel layout keeps edit_panels for tasks that don't say panel", async () => {
    const doc = await draw("draw_panels", { name: "front", width: 11000, height: 3600, panelWidth: 1200, panelHeight: 1800, openings: [{ x: 3000, y: 900, width: 1800, height: 1200, name: "W1" }] });
    for (const task of [
      "Move the window 3 feet to the right, and make the wall 6 feet longer",
      "The wall is 2 feet higher than we thought. The window stays at the same height.",
      "We forgot a door. Put one in at the right",
    ]) {
      expect(toolsFor(task)).not.toContain("edit_panels"); // from the words alone
      expect(toolsFor(task, doc)).toContain("edit_panels");
      expect(toolsFor(task, doc)).not.toContain("edit_solids");
    }
  });

  test("a 3D view keeps the 3D tools, and rooms keep the floor plan tools", async () => {
    const wall = await draw("draw_wall_view", { name: "cutaway", from: "phenolic", at: { x: 0, y: 0 } });
    expect(toolsFor("Leave the window out", wall)).toContain("edit_wall_view");
    const plan = await draw("add_rooms", { thickness: 150, rooms: [{ name: "Living", x: 0, y: 0, width: 5000, height: 4000 }] });
    expect(toolsFor("Put a chair in the corner", plan)).toContain("insert_symbols");
  });

  test("sheets and revisions that are there keep their tools", async () => {
    const doc = await draw("add_layout", { name: "S1" });
    expect(toolsFor("Make the window larger", doc)).toContain("edit_viewports");
  });

  test("an empty drawing adds nothing", () => {
    expect(toolGroupsFor("Draw a chair", newDocument())).toBe("solids,part");
    expect(toolGroupsFor("Draw a logo", newDocument())).toBeUndefined();
  });
});

describe("a panel job from a PDF loads only its own tools", () => {
  const jobs = [
    "Cut list for the M3 titanium ACM panels on Elevations Fox Hill.pdf, panel sizes and square feet. Excel and the marked up drawing.",
    "How many full planks are there? I need a cut list of the Taurus Oak on Elevations Fox Hill.pdf.",
    "Panels M-74 and M-76 on South Elevation E-1.1.pdf have no holes yet. Add them with dimensions from the panel edges, and save it as south holes.tcad.",
    "E-1 Elevations.pdf is the sheet. Make the cutting files, basalt gray cutting.zip, and a PDF of how the pieces lie on the full sheets. How many sheets do I buy?",
    "Panel P-7 got damaged on site, make it again.",
  ];
  for (const task of jobs)
    test(task, () => {
      expect(toolGroupsFor(task, newDocument())).toBe("job");
    });

  test("the tools of a job, and no drawing tools", () => {
    const names = filterToolsByGroups(AGENT_TOOLS, "job").map((t) => t.name);
    expect(names).toHaveLength(JOB_TOOLS.size);
    for (const name of ["run_cut_list_job", "run_hole_job", "export_panel_cuts", "save_drawing"]) expect(names).toContain(name);
    for (const name of ["add_shapes", "draw_panels", "add_layout"]) expect(names).not.toContain(name);
    // About 4 characters a token: under 12,000 of the 65,536 that the local model holds.
    expect(JSON.stringify(filterToolsByGroups(AGENT_TOOLS, "job")).length).toBeLessThan(45_000);
  });

  test("anything else in the request keeps the other tools", () => {
    for (const task of [
      "Cut list from Elevations.pdf, and put a title block on it",
      "Make the cutting files from plate.pdf and add a note about the folds",
      "Lay out panels on a 30 ft wall and save them as wall.pdf",
      "Draw one panel with holes and save it as panel.tcad",
      "Put holes in the bracket",
    ])
      expect(toolGroupsFor(task)).not.toBe("job");
    expect(filterToolsByGroups(AGENT_TOOLS, "job,building").map((t) => t.name)).toContain("add_rooms");
    expect(filterToolsByGroups(AGENT_TOOLS, "job,building").map((t) => t.name)).toContain("draw_panels");
  });

  test("the next message of the chat stays a job until it asks for something else", () => {
    expect(followUpGroups("The folds are 2 in", "job")).toBe("job");
    expect(followUpGroups("Now add a note to the drawing", "job")).toBeUndefined();
    expect(followUpGroups("The folds are 2 in", "panels")).toBeUndefined();
    expect(followUpGroups("The folds are 2 in", undefined)).toBeUndefined();
  });
});
