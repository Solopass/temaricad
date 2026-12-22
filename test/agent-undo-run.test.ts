// Undoing a whole agent run: which steps go, what the question says, and one redo for all of it.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lastRun, markSteps, noteRun } from "../src/agent/agentHistory";
import { EMPTY_RUN, useAgentRun } from "../src/agent/agentRun";
import { runAgentTool } from "../src/agent/tools";
import { undoAgentRun, undoRunQuestion } from "../src/agent/undoRun";
import { settle, useDialogStore } from "../src/state/dialogs";
import { addPatch } from "../src/state/ops";
import { newDocument, redoCount, useDocumentStore } from "../src/state/useDocumentStore";

const st = () => useDocumentStore.getState();
const ids = () => st().doc.entities.length;
const host = { confirm: async () => true, zoomFit() {} };
const circle = { kind: "circle", center: { x: 0, y: 0 }, r: 5 };
const agentDraws = async (run: string | null, now?: number) => {
  await runAgentTool("add_shapes", { shapes: [circle] }, host);
  return markSteps(run, st().undoStack, now);
};
const userDraws = () => st().commit(addPatch(st().doc, "Line", [{ kind: "line", id: `u${ids()}`, layerId: st().doc.activeLayerId, a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }]));
const answer = async (yes: boolean) => {
  const asked = undoAgentRun();
  const q = useDialogStore.getState().queue[0];
  settle(q.id, yes);
  await asked;
  return q;
};

beforeEach(() => {
  useDialogStore.setState({ queue: [] });
  st().load(newDocument());
});
// Leave nothing unsaved behind: a later test file would be asked about it.
afterAll(() => st().load(newDocument()));
afterEach(() => useAgentRun.setState({ ...EMPTY_RUN }));

describe("undo agent run", () => {
  test("only the latest run goes, and one redo brings it back as separate steps", async () => {
    userDraws();
    noteRun("r1", "a plate");
    await agentDraws("r1");
    noteRun("r2", "holes");
    for (let i = 0; i < 3; i++) await agentDraws("r2");
    const full = st().doc.entities;
    const q = await answer(true);
    expect(q).toMatchObject({ kind: "confirm", careful: true });
    expect(q.message).toContain("“holes”? That is 3 steps.");
    expect(q.message).not.toContain("also undoes");
    expect(ids()).toBe(2);
    expect(redoCount(st().redoStack)).toBe(3);
    st().redo();
    expect(st().doc.entities).toEqual(full);
    st().undo();
    expect(ids()).toBe(4);
    st().redo();
    expect(ids()).toBe(5);
    // Undone again, then the run before it: each redo brings back one run.
    await answer(true);
    await answer(true);
    expect(ids()).toBe(1);
    st().redo();
    expect(ids()).toBe(2);
    st().redo();
    expect(ids()).toBe(5);
  });

  test("after undoing the run step by step, redo goes step by step too", async () => {
    for (let i = 0; i < 2; i++) await agentDraws("s1");
    await answer(true);
    st().redo();
    st().undo();
    st().undo();
    st().redo();
    expect(ids()).toBe(1);
  });

  test("the question counts the user's own later changes; saying no changes nothing", async () => {
    await agentDraws("o1");
    userDraws();
    const q = await answer(false);
    expect(q.message).toContain("1 step.");
    expect(q.message).toContain("1 other change made");
    expect(ids()).toBe(2);
  });

  test("nothing is undone while the agent works, or when the drawing changed under the question", async () => {
    await agentDraws("w1");
    useAgentRun.setState({ phase: "working" });
    await undoAgentRun();
    expect(useDialogStore.getState().queue).toEqual([]);
    useAgentRun.setState({ phase: "idle" });
    const asked = undoAgentRun();
    userDraws();
    settle(useDialogStore.getState().queue[0].id, true);
    await asked;
    expect(ids()).toBe(2);
  });

  test("an agent from outside gets a new run after a long pause", async () => {
    await agentDraws(null, 0);
    await agentDraws(null, 60_000);
    expect(lastRun(st().undoStack)).toEqual({ prompt: "", steps: 2, others: 0 });
    await agentDraws(null, 60 * 60_000);
    expect(lastRun(st().undoStack)?.steps).toBe(1);
    expect(undoRunQuestion(lastRun(st().undoStack)!)).toContain("in its last run");
  });
});
