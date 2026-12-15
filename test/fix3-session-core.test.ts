import { describe, expect, test } from "bun:test";
import { Session, newId } from "../src/api/session";
import { setHost } from "../src/api/host";
import { fitBox } from "../src/canvas/camera";
import { newDocument } from "../src/api/session";

describe("session core", () => {
  test("newId unique and has random suffix", () => {
    const ids = new Set(Array.from({ length: 2000 }, () => newId()));
    expect(ids.size).toBe(2000);
  });
  test("fit emitted after state committed", () => {
    const s = new Session();
    let seenVersion = -1;
    const restore = setHost({ emit: () => { seenVersion = s.state.version; } });
    const before = s.state.version;
    s.load(newDocument());
    restore();
    expect(seenVersion).toBeGreaterThan(before);
  });
  test("fitBox with tiny camera stays finite and positive", () => {
    const c = fitBox({ cx: 0, cy: 0, zoom: 1, width: 50, height: 30 } as any, { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    expect(c.zoom).toBeGreaterThan(0);
    expect(Number.isFinite(c.zoom)).toBe(true);
  });
});
