/**
 * The one way DevHub replaces a file, its own (`main/storage/jsonFile.ts`) or
 * the person's (`personFile.ts`), or makes a directory (`replaceDirectory`):
 * a temporary one beside it, renamed over it. A DevHub that dies in the middle
 * leaves a file as it was or the new one, never half of one, and what it left
 * of the write is removed at the first use of the file it was for
 * (`sweepStaged`).
 */

import { isMissing, isProcessGone } from "./isMissing.js";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { failureText } from "./failure.js";

/** The mode of every file DevHub keeps for itself. */
export const PRIVATE_FILE = 0o600;
/** The mode of a folder DevHub makes for one. */
export const PRIVATE_FOLDER = 0o700;
/** The same, as a shell and a person read it. */
export const PRIVATE_FOLDER_MODE = `0${PRIVATE_FOLDER.toString(8)}`;
/** Whether another login can do anything with what has this mode. */
export const isOpenToOthers = (mode: number): boolean => (mode & 0o077) !== 0;

/**
 * Where a write of `path` is staged: a name of its own for every write, so
 * that two of one file never share it, and one left by a DevHub that died is
 * never written into (its mode would be kept). It has the process in it, by
 * which one that is nobody's any more is known (`sweepStaged`).
 */
function stagedPath(path: string): string {
  return `${path}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
}

/** What `stagedPath` adds to a name, its process first. */
const ADDED = String.raw`\.(\d+)\.[0-9a-f]{8}\.tmp`;
/** The end of a staged file's name; and as `state.json`'s was once, which may be there still. */
const STAGED_END = String.raw`(?:${ADDED}|\.tmp\.(\d+)\.\d{13})$`;
const STAGED = new RegExp(`^${STAGED_END}`, "u");

/** Whether `name` is a write's that has not ended, or never did: no file of its own. */
export function isStaged(name: string): boolean {
  const from = new RegExp(STAGED_END, "u").exec(name);
  return from !== null && from.index > 0;
}

const left = new Set<string>();

/**
 * The file at `path` stays as it is until this DevHub ends: no write replaces
 * it and `removeFile` does not remove it. For one DevHub goes on without,
 * though what is in it is no waste: another DevHub's, or one it could not
 * open. Who asks for it says so to the person, that nothing is kept there
 * meanwhile among it (`main/storage/jsonFile.ts`).
 */
export function leaveAsItIs(path: string): void {
  left.add(path);
}

/** Whether the file at `path` stays as it is (`leaveAsItIs`). */
export function isLeftAsItIs(path: string): boolean {
  return left.has(path);
}

/** Remove a file of DevHub's own, if it is there and may go. */
export function removeFile(path: string): void {
  if (!left.has(path)) rmSync(path, { force: true });
}

const swept = new Set<string>();

/**
 * Remove what writes of `path` that never ended left beside it: those of a
 * process that is gone, and of this one file. Once in a run, before the file is
 * first read or written; one that cannot be removed is no reason not to.
 */
export function sweepStaged(path: string): void {
  if (swept.has(path)) return;
  swept.add(path);
  const name = basename(path);
  try {
    for (const one of readdirSync(dirname(path))) {
      if (!one.startsWith(name)) continue;
      const found = STAGED.exec(one.slice(name.length));
      if (found !== null && !isRunning(Number(found[1] ?? found[2])))
        rmSync(join(dirname(path), one), { recursive: true, force: true });
    }
  } catch (error: unknown) {
    if (!isMissing(error))
      console.warn(
        `[devhub] what an earlier write of ${path} left was not removed: ${failureText(error)}`,
      );
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // Another user's process is one too.
    return !isProcessGone(error);
  }
}

/**
 * Replace `path` with `contents`: written beside it, then renamed over it. On
 * disk when this returns; thrown when it could not be, the file as it was.
 * `mode` is for a file that is not the person's alone.
 */
export function writeFileAtomic(
  path: string,
  contents: string | Uint8Array,
  mode = PRIVATE_FILE,
): void {
  replaceNow(path, (staged) => {
    writeFileSync(staged, contents, { mode, flag: "wx" });
  });
}

/**
 * `writeFileAtomic` of a text in parts, which are never made one string: for
 * one of any length. What it writes survives the power going.
 */
export function writeChunksAtomic(
  path: string,
  chunks: Iterable<string>,
): void {
  replaceNow(path, (staged) => {
    const file = openSync(staged, "wx", PRIVATE_FILE);
    try {
      // To its end or thrown: `writeSync` may write a part and say so.
      for (const chunk of chunks) writeFileSync(file, chunk);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  });
}

/** What `fill` writes at the path it is given, in place of `path`. */
function replaceNow(path: string, fill: (staged: string) => void): void {
  if (left.has(path)) return;
  sweepStaged(path);
  mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_FOLDER });
  const staged = stagedPath(path);
  try {
    fill(staged);
    renameSync(staged, path);
  } catch (error: unknown) {
    try {
      rmSync(staged, { force: true });
    } catch {
      // The write's own failure is the one to say.
    }
    throw error;
  }
}

/**
 * `writeFileAtomic` without holding main's thread: `fill` makes the staged
 * file, which must not be there yet, and it is renamed over `path` if it is
 * `wanted` still.
 */
export async function replaceFile(
  path: string,
  fill: (staged: string) => Promise<void>,
  wanted: () => boolean = () => true,
): Promise<void> {
  if (left.has(path)) return;
  sweepStaged(path);
  const staged = stagedPath(path);
  try {
    await mkdir(dirname(path), { recursive: true, mode: PRIVATE_FOLDER });
    await fill(staged);
    if (wanted()) await rename(staged, path);
    else await rm(staged, { recursive: true, force: true });
  } catch (error: unknown) {
    // The write's own failure is the one to say.
    await rm(staged, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Make `directory` hold what `fill` puts in the staged one it is given, in
 * place of what was there: it is there whole or not at all. Answers what
 * `fill` does.
 */
export async function replaceDirectory<T>(
  directory: string,
  fill: (staged: string) => T | Promise<T>,
): Promise<T> {
  let filled!: T;
  await replaceFile(directory, async (staged) => {
    await mkdir(staged);
    filled = await fill(staged);
    // A rename does not go over a directory that holds anything.
    await rm(directory, { recursive: true, force: true });
  });
  return filled;
}

/**
 * Why a write failed, in the same words for the same reason: the system's,
 * without the name this one write was staged under.
 */
export function whyUnwritten(error: unknown): string {
  const message = failureText(error);
  return message.replace(new RegExp(ADDED, "gu"), "");
}

/** `text` as the staged file, on disk when it returns: what a rename then puts in place survives the power going. */
export async function fillDurably(staged: string, text: string): Promise<void> {
  const file = await open(staged, "wx", PRIVATE_FILE);
  try {
    await file.writeFile(text, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
}
