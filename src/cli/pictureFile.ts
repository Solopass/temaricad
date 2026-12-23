// underlay.set takes a picture as a data URL. On the command line (and over MCP) it may also be a file name.
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { imageSize } from "../kernel/underlay";

const MAX_BYTES = 15_000_000;

/** The same arguments with the picture read from its file. Throws with what is wrong. */
export function withPicture(command: string, args: Record<string, unknown>, cwd = process.cwd()): Record<string, unknown> {
  if (command !== "underlay.set" || typeof args.image !== "string" || args.image.startsWith("data:")) return args;
  const path = resolve(cwd, args.image);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`There is no file "${args.image}".`);
  if (statSync(path).size > MAX_BYTES) throw new Error(`"${args.image}" is larger than 15 MB.`);
  const bytes = readFileSync(path);
  const image = `data:image/${bytes[0] === 0xff ? "jpeg" : "png"};base64,${bytes.toString("base64")}`;
  if (!imageSize(image)) throw new Error(`"${args.image}" is not a PNG or JPEG picture.`);
  return { ...args, image };
}
