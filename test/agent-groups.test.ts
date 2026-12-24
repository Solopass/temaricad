import { describe, expect, test } from "bun:test";
import { WRITING_RULES, writingRulesFor } from "../src/agent/instructions";
import { AGENT_TOOLS, TOOL_GROUPS, filterToolsByGroups } from "../src/agent/toolDefs";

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
});
