import { describe, expect, test } from "bun:test";
import { matchShortcut } from "../src/input/keymap";
import { parseCall } from "../src/api/lineSyntax";
import { shouldRunRegistryLine, shouldSubmitOnSpace } from "../src/components/CommandLine";

const ev = (o: Partial<Parameters<typeof matchShortcut>[0]>) => ({ key: "", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

describe("keymap", () => {
  test("macOS Option+key matches by physical code", () => {
    expect(matchShortcut(ev({ key: "ƒ", code: "KeyF", altKey: true }))?.id).toBe("view.zoomSelection");
    expect(matchShortcut(ev({ key: "¡", code: "Digit1", altKey: true }))?.id).toBe("window.modifiers");
    expect(matchShortcut(ev({ key: "©", code: "KeyG", altKey: true }))?.id).toBe("view.grid");
  });
  test("Ctrl+Shift+{ and } send back/front", () => {
    expect(matchShortcut(ev({ key: "{", ctrlKey: true, shiftKey: true }))?.id).toBe("arrange.back");
    expect(matchShortcut(ev({ key: "}", metaKey: true, shiftKey: true }))?.id).toBe("arrange.front");
  });
  test("zoom in with Ctrl++ (shifted) and Ctrl+=", () => {
    expect(matchShortcut(ev({ key: "+", ctrlKey: true, shiftKey: true }))?.id).toBe("view.zoomIn");
    expect(matchShortcut(ev({ key: "=", ctrlKey: true }))?.id).toBe("view.zoomIn");
  });
});

describe("lineSyntax tokens", () => {
  test("brackets and spaces inside quoted JSON strings", () => {
    const c = parseCall('draw.text at=[1,2] text=["a ] b", "c { d"] id=t1');
    expect(c?.args.id).toBe("t1");
    expect(c?.args.text).toEqual(["a ] b", "c { d"]);
    expect(parseCall('x.y a=[{"k":"v [ w"}] b=2')?.args.b).toBe(2);
  });
});

describe("command line decisions", () => {
  const cmds: Record<string, { args: unknown }> = {
    list: { args: { properties: { kind: {} } } },
    get: { args: { properties: { id: {} }, required: ["id"] } },
    move: { args: { properties: { ids: {} }, required: ["ids"] } },
    undo: { args: { properties: {} } },
  };
  const probe = { get: (n: string) => cmds[n], isAlias: (n: string) => n === "move" };
  test("interactive aliases are not shadowed", () => {
    expect(shouldRunRegistryLine("move", probe)).toBe(false);
    expect(shouldRunRegistryLine("get", probe)).toBe(false);
    expect(shouldRunRegistryLine("move ids=e1", probe)).toBe(true);
    expect(shouldRunRegistryLine("draw.circle", probe)).toBe(true);
    expect(shouldRunRegistryLine("list", probe)).toBe(true);
    expect(shouldRunRegistryLine("undo", probe)).toBe(true);
  });
  test("space does not submit while typing registry args", () => {
    expect(shouldSubmitOnSpace("list", probe)).toBe(false);
    expect(shouldSubmitOnSpace("get", probe)).toBe(false);
    expect(shouldSubmitOnSpace("move", probe)).toBe(true);
    expect(shouldSubmitOnSpace("line", probe)).toBe(true);
    expect(shouldSubmitOnSpace("list kind=wall", probe)).toBe(false);
  });
});
