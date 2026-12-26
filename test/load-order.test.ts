// Every file has to load as the first one. Files that import each other in a circle can fail then with "Cannot access
// 'X' before initialization", depending on which one a script happens to ask for first.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const src = join(import.meta.dir, "..", "src");
const files = ["agent", "api/commands", "io", "kernel", "state"].flatMap((d) => readdirSync(join(src, d)).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts")).map((f) => `${d}/${f}`));

test("every file loads by itself", async () => {
  const bad: string[] = [];
  const left = [...files];
  const worker = async () => {
    for (let f = left.pop(); f; f = left.pop()) {
      const p = Bun.spawn([process.execPath, "-e", `await import(${JSON.stringify(pathToFileURL(join(src, f)).href)})`], { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true });
      const said = await new Response(p.stderr).text();
      if ((await p.exited) !== 0) bad.push(`${f}: ${/\w*Error: .*/.exec(said)?.[0] ?? said.slice(0, 200)}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker));
  expect(files.length).toBeGreaterThan(200);
  expect(bad).toEqual([]);
}, 120_000);
