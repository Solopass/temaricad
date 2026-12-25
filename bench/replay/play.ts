// Plays the logged calls of one case again and says whether TemariCad catches the mistake now.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dir, plainCall, start } from "../sweep/world";
import { withIds, type Step } from "./log";
import type { Case } from "./cases";

export interface Played extends Step {
  now: "done" | "refused" | "skipped" | "crashed";
  /** The refusal, or the whole answer as text, with plain quotes. */
  said: string;
  answer?: unknown;
}

/** The parts of an answer that tell the AI that something is wrong. */
const ALARMS = ["warnings", "problems"];

const files = (ending = "") => readdirSync(dir).filter((f) => f.endsWith(ending));

export async function play(steps: Step[]): Promise<Played[]> {
  for (const f of files()) rmSync(join(dir, f), { recursive: true, force: true });
  start();
  const answers: unknown[] = [], out: Played[] = [];
  for (const step of steps) {
    const args = withIds(step.args, answers);
    let now: Played["now"] = "skipped", said = "", answer: unknown;
    if (args !== null)
      try {
        const r = await plainCall(step.tool, args);
        now = r.ok ? "done" : "refused";
        answer = r.data;
        said = r.ok ? JSON.stringify(r.data).replaceAll('\\"', '"') : r.error;
      } catch (e) {
        now = "crashed";
        said = String(e);
      }
    answers.push(answer);
    out.push({ ...step, now, said, answer });
  }
  return out;
}

export const alarms = (p: Played): string[] => {
  if (p.now !== "done") return [];
  const r = p.answer as Record<string, unknown> | null;
  return ALARMS.flatMap((k) => (Array.isArray(r?.[k]) ? (r[k] as (string | { message?: string })[]) : [])).map((w) => (typeof w === "string" ? w : w.message ?? JSON.stringify(w)));
};

/** What is wrong with a case, or nothing when it goes as it should. */
export function judge(c: Case, played: Played[]): string[] {
  const wrong = played.filter((p) => p.now === "crashed").map((p) => `${p.tool} crashed: ${p.said}`);
  const refused = played.filter((p) => p.now === "refused");
  if (c.refused && !refused.some((p) => c.refused!.test(p.said))) wrong.push(`no call is refused with ${c.refused}`);
  if (c.told && !played.some((p) => p.now === "done" && c.told!.test(p.said))) wrong.push(`no answer says ${c.told}`);
  if (c.now) {
    for (const p of refused) wrong.push(`${p.tool} is refused: ${p.said}`);
    if (!wrong.length && !c.now()) wrong.push("the drawing is still wrong");
  }
  if (c.noFile && files(".dxf").length) wrong.push(`a file for the machine was made: ${files(".dxf").join(", ")}`);
  if (c.right)
    for (const p of played) {
      if (p.now !== "done" && !p.refused) wrong.push(`${p.tool} is ${p.now}: ${p.said}`);
      for (const w of alarms(p)) if (!c.mayWarn?.test(w)) wrong.push(`${p.tool} warns: ${w}`);
    }
  return wrong;
}
