#!/usr/bin/env bun
// Entry point: `bun src/cli/main.ts <command> ...` (see run.ts).
import { run } from "./run";

const r = run(process.argv.slice(2));
process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.code);
