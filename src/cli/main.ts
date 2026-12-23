#!/usr/bin/env bun
// Entry point: `bun src/cli/main.ts <command> ...` (see run.ts, live.ts, mcp.ts).
import { liveTarget, fileTarget, serveStdio } from "./mcp";
import { parseArgv, run, runLive } from "./run";

const argv = process.argv.slice(2);

async function main(): Promise<number> {
  const p = parseArgv(argv);
  if (p.missing.length) {
    process.stderr.write(`--${p.missing[0]} needs a value.\n`);
    return 2;
  }
  if (p.invalid.length) {
    process.stderr.write(`${p.invalid[0]}: boolean flags take true or false.\n`);
    return 2;
  }
  if (p.positionals[0] === "mcp" && p.reserved.help !== true) {
    const file = typeof p.flags.file === "string" ? p.flags.file : undefined;
    const live = p.flags.live === true || p.reserved.live === true;
    if (file && live) {
      process.stderr.write("tcad mcp takes --file or --live, not both.\n");
      return 2;
    }
    if (!file && !live) {
      process.stderr.write("Usage: tcad mcp --file plan.tcad | tcad mcp --live\n");
      return 2;
    }
    await serveStdio(file ? fileTarget(file) : liveTarget({ bridge: typeof p.reserved.bridge === "string" ? p.reserved.bridge : undefined }));
    return 0;
  }
  const r = p.reserved.live === true ? await runLive(argv) : run(argv);
  // Wait until everything is out: leaving early cuts a long answer off after 64 kB when it goes into a pipe.
  await new Promise<void>((done) => process.stdout.write(r.stdout, () => done()));
  if (r.stderr) process.stderr.write(r.stderr);
  return r.code;
}

process.exit(await main());
