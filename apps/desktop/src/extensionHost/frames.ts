/**
 * A web frame's files (`docs/extensions.md`, "Web frames"), read by the UI host
 * or by the part's own process that serves them. A frame's request never leaves
 * the directory it was given: no absolute path, no `..`, no backslash or NUL,
 * and no symbolic link out of it.
 */

import { bufferOf } from "../model/bytes.js";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isBelow, staysInside } from "../model/pathWithin.js";

export function framePathProblem(path: string): string | undefined {
  return staysInside(path)
    ? undefined
    : `"${path}" is not a path inside the frame's directory`;
}

export async function readConfined(
  root: string,
  path: string,
): Promise<Uint8Array> {
  const problem = framePathProblem(path);
  if (problem !== undefined) throw new Error(problem);
  const base = await realpath(root);
  const target = await realpath(join(base, path));
  if (!isBelow(target, base)) {
    throw new Error(`"${path}" leads outside the frame's directory`);
  }
  return new Uint8Array(await readFile(target));
}

export function frameBase64(bytes: Uint8Array): string {
  return bufferOf(bytes).toString("base64");
}
