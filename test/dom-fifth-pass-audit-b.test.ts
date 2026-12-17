// Fifth-pass audit (second list), item 9: a paper-space viewport drag does not survive loading another drawing.
import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { ViewportController } = await import("../src/canvas/controller");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");

afterAll(uninstallDom);

describe("viewport drag state across a drawing load", () => {
  test("vpDrag and vpLive are cleared when another drawing loads", () => {
    const host = document.createElement("div");
    const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
    host.append(grid, stat, over);
    document.body.appendChild(host);
    const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
    for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
    const c = new ViewportController(host, grid, stat, over);
    const priv = c as unknown as { vpDrag: unknown; vpLive: unknown };
    const vp = { id: "vp-old", center: { x: 0, y: 0 }, width: 100, height: 100, scale: 1, viewCenter: { x: 0, y: 0 } };
    priv.vpDrag = { grip: "move", origin: vp, start: { x: 0, y: 0 } };
    priv.vpLive = vp;
    useDocumentStore.getState().load(newDocument());
    expect(priv.vpDrag).toBeNull();
    expect(priv.vpLive).toBeNull();
    c.dispose();
  });
});
