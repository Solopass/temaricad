// `bun run replay` plays the mistakes of the local AI's test nights again, call by call as they were logged, and says
// whether TemariCad catches them now. No model, no graphics card, no open window; the files it makes go to a folder of
// its own that is deleted at the end.
//
//   bun run replay                 every mistake, and the right drawings that must stay right
//   bun run replay notch wall      only the cases with these words in their name
//   bun run replay --calls notch   the calls and answers too
//   bun run replay --log <folder>  the logs of a test night (every events.jsonl below it): what is refused or warned
//                                  about now that wasn't then. Runs that began from a given drawing can't be followed.
//
// Exit code 1 when a mistake gets through or a right drawing is held up.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { CASES, type Case } from "./cases";
import { readLog, type Step } from "./log";
import { alarms, judge, play, type Played } from "./play";
import { cleanUp } from "../sweep/world";

const t0 = performance.now();
const flags = process.argv.slice(2).filter((a) => a.startsWith("--")), words = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const unknown = flags.find((f) => !["--calls", "--log"].includes(f));
const stop = (why: string): never => (console.error(why), cleanUp(), process.exit(2));
if (unknown) stop(`Unknown: ${unknown}. There are --calls and --log <folder>.`);

const short = (s: string, n = 220) => (s.length > n ? `${s.slice(0, n)}…` : s);
const line = (p: Played, i: number) => `    ${i + 1}. ${p.tool} ${short(JSON.stringify(p.args), 160)}\n       ${p.now}: ${short(p.said)}`;
const seconds = () => `${((performance.now() - t0) / 1000).toFixed(1)} s`;

async function night(folder: string) {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) stop(`There is no folder ${folder}.`);
  const logs = (readdirSync(folder, { recursive: true }) as string[]).filter((f) => basename(f) === "events.jsonl").sort();
  if (!logs.length) stop(`No events.jsonl in ${folder}.`);
  let more = 0;
  for (const log of logs) {
    const text = readFileSync(join(folder, log), "utf8"), played = await play(readLog(text));
    const news = new Set<string>();
    for (const p of played) {
      if (p.now === "crashed") news.add(`${p.tool} crashed: ${p.said}`);
      if (p.now === "refused" && !p.refused) news.add(`${p.tool} is refused: ${p.said}`);
      // The first words are enough: the rest holds ids and sizes. In the log the quotes are escaped.
      for (const w of alarms(p)) if (!text.includes(JSON.stringify(JSON.stringify(w.slice(0, 30))).slice(3, -3))) news.add(`${p.tool} warns: ${w}`);
    }
    if (news.size) more++;
    console.log(`\n${dirname(log)}: ${played.length} calls${news.size ? "" : ", nothing new"}`);
    for (const n of [...news].slice(0, 12)) console.log(`  ${short(n)}`);
    if (news.size > 12) console.log(`  and ${news.size - 12} more`);
  }
  console.log(`\n${logs.length} logs, ${more} with something new, in ${seconds()}.`);
}

async function cases(picked: Case[]) {
  const failed: string[] = [], open: string[] = [], closed: string[] = [];
  let caught = 0, right = 0;
  for (const c of picked) {
    const steps = JSON.parse(readFileSync(join(import.meta.dir, "cases", `${c.name}.json`), "utf8")) as Step[];
    const played = await play(steps), wrong = judge(c, played);
    const mark = c.open ? (wrong.length ? "not yet" : "NEW") : wrong.length ? "FAILED" : c.right ? "right" : "caught";
    console.log(`${mark.padEnd(8)} ${c.name}: ${c.what} (${c.from})`);
    if (flags.includes("--calls")) console.log(played.map(line).join("\n"));
    if (c.open) (wrong.length ? open : closed).push(c.name);
    else if (wrong.length) {
      failed.push(c.name);
      for (const w of wrong) console.log(`           ${short(w, 400)}`);
    } else if (c.right) right++;
    else caught++;
  }
  const mistakes = picked.filter((c) => !c.right && !c.open).length, good = picked.filter((c) => c.right).length;
  console.log(`\n${caught} of ${mistakes} mistakes are caught, ${right} of ${good} right drawings go through, in ${seconds()}.`);
  if (open.length) console.log(`Known, and nothing catches it yet: ${open.join(", ")}.`);
  if (closed.length) console.log(`Caught now: ${closed.join(", ")}. Take "open" off in bench/replay/cases.ts.`);
  if (failed.length) console.log(`To look at: ${failed.join(", ")}. The calls: bun run replay --calls ${failed[0]}`);
  return failed.length ? 1 : 0;
}

let code = 0;
if (flags.includes("--log")) {
  if (words.length !== 1) stop("Give one folder with logs: bun run replay --log <folder>");
  await night(resolve(words[0]));
} else {
  const picked = CASES.filter((c) => !words.length || words.some((w) => c.name.includes(w)));
  if (!picked.length) stop(`No case with ${words.join(" or ")} in its name. There are: ${CASES.map((c) => c.name).join(", ")}.`);
  code = await cases(picked);
}
cleanUp();
process.exit(code);
