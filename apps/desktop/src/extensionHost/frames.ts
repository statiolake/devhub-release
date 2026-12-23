/**
 * A web frame's files (`docs/extensions.md`, "Web frames"),
 * read where they are: by the UI host from an extension's `page/`, or by a
 * `machine` or `toolchain` part's own process from a directory it served
 * (`frames.serve`), under its own `--permission`. Both read through
 * `readConfined`, so a frame's request never leaves the directory it was
 * given: no absolute path, no `..`, no backslash or NUL, and no symbolic
 * link out of it.
 */

import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isWithin } from "../model/pathWithin.js";

/** Why `path` is not a file of the frame's directory, or `undefined`. */
export function framePathProblem(path: string): string | undefined {
  if (
    path === "" ||
    path.includes("\0") ||
    path.includes("\\") ||
    isAbsolute(path) ||
    path.split("/").some((part) => part === "..")
  ) {
    return `"${path}" is not a path inside the frame's directory`;
  }
  return undefined;
}

/** The bytes of `path` under `root`, refused when it would leave `root`. */
export async function readConfined(
  root: string,
  path: string,
): Promise<Uint8Array> {
  const problem = framePathProblem(path);
  if (problem !== undefined) throw new Error(problem);
  const base = await realpath(root);
  const target = await realpath(join(base, path));
  if (target === base || !isWithin(target, base)) {
    throw new Error(`"${path}" leads outside the frame's directory`);
  }
  return new Uint8Array(await readFile(target));
}

/** Bytes as the wire carries them. */
export function frameBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "base64",
  );
}
