// DOM regressions for the fifth-pass audit: a discard prompt answered after the drawing changed asks again.
import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { setHost } = await import("../src/api/host");
const { newDrawing, reopenRecent, startFromTemplate } = await import("../src/state/fileCommands");
const { TEMPLATES } = await import("../src/state/templates");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { serializeDocument } = await import("../src/io/nativeJson");
const S = () => useDocumentStore.getState();

afterAll(uninstallDom);

const edit = () =>
  S().commit({ label: "x", ops: [{ op: "add", entity: { id: `e${Math.random()}`, layerId: S().doc.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 9 } }, index: S().doc.entities.length }] });
const dirty = () => {
  S().load(newDocument());
  edit();
};

describe("discard prompts re-ask when the drawing changed while they were open", () => {
  const other = newDocument();
  other.entities.push({ id: "other", layerId: other.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });
  const cases: [string, () => Promise<unknown>][] = [
    ["newDrawing", () => newDrawing()],
    ["startFromTemplate", () => startFromTemplate(TEMPLATES[0].id)],
    ["reopenRecent", () => reopenRecent("b.tcad", serializeDocument(other))],
  ];
  for (const [name, run] of cases) {
    test(`${name}: an edit during the prompt gets its own say`, async () => {
      dirty();
      const answers = [true, false];
      let asked = 0;
      const restore = setHost({
        confirm: async () => {
          if (asked === 0) edit(); // made by the app or tcad --live while the first prompt is up
          return answers[asked++];
        },
      });
      await run();
      restore();
      expect(asked).toBe(2);
      expect(S().doc.entities.some((e) => e.id === "other")).toBe(false);
      expect(S().doc.entities.length).toBe(2); // both edits kept
    });
    test(`${name}: an unchanged drawing asks once`, async () => {
      dirty();
      let asked = 0;
      const restore = setHost({ confirm: async () => (asked++, true) });
      await run();
      restore();
      expect(asked).toBe(1);
      expect(S().doc.entities.some((e) => e.id.startsWith("e0."))).toBe(false); // the discarded edit is gone
    });
  }
});
