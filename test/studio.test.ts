import { beforeEach, describe, expect, test } from "bun:test";
import { solveWalls } from "../src/kernel/wallSolver";
import { matchShortcut } from "../src/input/keymap";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { rememberRecent, readRecent, writeRecent, type RecentFile, type RecentStorage } from "../src/state/recentFiles";
import { TEMPLATES, templateById } from "../src/state/templates";

beforeEach(() => useDocumentStore.getState().load(newDocument()));

class MemoryStorage implements RecentStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

describe("drawing templates", () => {
  test("the metric sheet is A4, millimetres, and 1:100", () => {
    const doc = templateById("metric")!.create();
    expect(doc.units).toBe("mm");
    expect(doc.standard).toBe("ISO");
    expect(doc.sheet).toMatchObject({ paperId: "a4", landscape: true });
    expect(doc.layers[0].scale).toBe(100);
    expect(doc.titleBlock?.scale).toBe("1:100");
    expect(doc.entities).toEqual([]);
  });

  test("the one-room plan is a closed room with a door, and it round-trips", () => {
    const doc = templateById("room")!.create();
    expect(doc.units).toBe("architectural");
    expect(doc.entities.filter((e) => e.kind === "wall")).toHaveLength(4);
    const south = doc.entities.find((e) => e.id === "south");
    expect(south?.kind).toBe("wall");
    if (south?.kind === "wall") {
      expect(south.openings?.[0].symbolId).toBe("builtin:door-single");
      expect(south.openings?.[0].width).toBeCloseTo(36 * 25.4, 4);
    }
    const solved = solveWalls(doc.entities.filter((e): e is Extract<typeof e, { kind: "wall" }> => e.kind === "wall"));
    expect(solved.get("south")?.frames.length).toBe(1);
    const back = parseDocument(serializeDocument(doc));
    expect(back.warnings).toEqual([]);
    expect(back.doc.entities.filter((e) => e.kind === "wall")).toHaveLength(4);
    expect(back.doc.titleBlock?.title).toBe("One room");
  });

  test("every template has a name and the shortcut is free of the New key", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(["architectural", "metric", "room"]);
    expect(matchShortcut({ key: "n", ctrlKey: false, metaKey: false, shiftKey: true, altKey: true })?.id).toBe("file.template");
    expect(matchShortcut({ key: "n", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })?.id).toBe("file.new");
  });
});

describe("recent drawings", () => {
  const entry = (name: string, text = "x"): RecentFile => ({ name, savedAt: "2026-11-13T00:00:00.000Z", text });

  test("keeps the newest five, one per name, and skips a huge file", () => {
    let list: RecentFile[] = [];
    for (let i = 1; i <= 6; i++) list = rememberRecent(list, entry(`Plan ${i}.tcad`));
    expect(list.map((e) => e.name)).toEqual(["Plan 6.tcad", "Plan 5.tcad", "Plan 4.tcad", "Plan 3.tcad", "Plan 2.tcad"]);
    list = rememberRecent(list, { ...entry("Plan 2.tcad"), text: "newer" });
    expect(list[0]).toMatchObject({ name: "Plan 2.tcad", text: "newer" });
    expect(list.filter((e) => e.name === "Plan 2.tcad")).toHaveLength(1);
    const huge = entry("Big.tcad", "z".repeat(400_001));
    expect(rememberRecent(list, huge)).toBe(list);
  });

  test("reads and writes through storage, and ignores a damaged list", () => {
    const storage = new MemoryStorage();
    expect(readRecent(storage)).toEqual([]);
    const list = rememberRecent([], entry("Kitchen.tcad", "{\"format\":\"tcad\"}"));
    expect(writeRecent(storage, list)).toBe(true);
    expect(readRecent(storage)[0].name).toBe("Kitchen.tcad");
    storage.setItem("temaricad.recent.v1", "not json");
    expect(readRecent(storage)).toEqual([]);
  });
});
