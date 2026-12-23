// underlay.set and import.dxf take pictures as data URLs. On the command line (and over MCP) each may also be a file name.
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { imageSize } from "../kernel/underlay";

const MAX_BYTES = 15_000_000;

/** The same arguments with the picture read from its file. Throws with what is wrong. */
export function withPicture(command: string, args: Record<string, unknown>, cwd = process.cwd()): Record<string, unknown> {
  if (command === "underlay.set") return typeof args.image === "string" ? { ...args, image: readImage(args.image, cwd) } : args;
  if (command === "import.dxf" && args.pictures && typeof args.pictures === "object")
    return { ...args, pictures: Object.fromEntries(Object.entries(args.pictures).map(([name, at]) => [name, typeof at === "string" ? readImage(at, cwd) : at])) };
  return args;
}

function readImage(file: string, cwd: string): string {
  if (file.startsWith("data:")) return file;
  const path = resolve(cwd, file);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`There is no file "${file}".`);
  if (statSync(path).size > MAX_BYTES) throw new Error(`"${file}" is larger than 15 MB.`);
  const bytes = readFileSync(path);
  const image = `data:image/${bytes[0] === 0xff ? "jpeg" : "png"};base64,${bytes.toString("base64")}`;
  if (!imageSize(image)) throw new Error(`"${file}" is not a PNG or JPEG picture.`);
  return image;
}
