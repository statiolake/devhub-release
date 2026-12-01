/**
 * `@devhub/api/std/watch`: following files in the part's place
 * (`docs/editor-extensions.md`, "The standard library"). A `machine` or
 * `toolchain` part's: it runs where the files are, so a folder on an SSH
 * host is watched there, natively.
 *
 * - **`fs.watch` where it works, else a poll** every `pollMs` (2 s, a
 *   remote Runtime's `HEAD` poll): when the watch cannot be armed, fails
 *   once armed, or is found to give nothing (a change a minute's check
 *   finds with no event for it, as on a network or FUSE mount). `mode` and
 *   `reason` say which, and why.
 * - **Settled**: `onSettled` runs 500 ms after the last change of a burst
 *   (the Review tab's rule), never twice at once. What it throws or rejects
 *   with is not caught: it reaches the part's host as any other failure.
 * - **`watchGit`** follows `HEAD` and the refs, loose and packed, of a
 *   worktree, a linked one's common directory included, and nothing else
 *   of the git directory: an index written by the `git status` the change
 *   runs does not run it again.
 *
 * Under Node's permission model a path the part's `fs.read` does not grant
 * is refused at once, naming it, rather than polled into nothing. This file
 * uses no Node or DOM types, like `devhub.d.ts`.
 */

import type { ExtensionContext } from "../../devhub.js";
import {
  CHECK_MS,
  POLL_MS,
  SETTLE_MS,
  startWatch,
  type Watch,
  type WatchPorts,
  type WatchTarget,
} from "./watcher.js";

export { CHECK_MS, POLL_MS, SETTLE_MS, type Watch } from "./watcher.js";

export interface WatchOptions {
  /** The poll's interval when it polls; `POLL_MS` when absent. */
  readonly pollMs?: number;
}

export interface WatchFolderOptions extends WatchOptions {
  /**
   * A path relative to the folder (`src/gen`, `/`-separated) that is not
   * followed, nor, for a folder, anything under it. `.git` never is: it is
   * `watchGit`'s.
   */
  readonly ignore?: (relative: string) => boolean;
}

/** Follows everything under `folder` (in the part's place). */
export async function watchFolder(
  ctx: ExtensionContext,
  folder: string,
  onSettled: () => void | Promise<void>,
  options: WatchFolderOptions = {},
): Promise<Watch> {
  const node = await nodeModules(ctx, "watchFolder");
  const root = node.path.resolve(folder);
  readable(root);
  const ignored = (relative: string) =>
    relative === ".git" ||
    relative.startsWith(".git/") ||
    (options.ignore?.(relative) ?? false);
  return startWatch(
    ports(node, async () => {
      const lines: string[] = [];
      await walk(node, root, "", ignored, lines);
      return lines.join("\n");
    }),
    [
      {
        path: root,
        recursive: true,
        relevant: (name) => name === null || !ignored(name),
      },
    ],
    onSettled,
    timing(options),
  );
}

/**
 * Follows the `HEAD` and refs of the worktree at `worktree` (in the part's
 * place): a commit, a checkout, a fetch, a branch made or removed.
 */
export async function watchGit(
  ctx: ExtensionContext,
  worktree: string,
  onSettled: () => void | Promise<void>,
  options: WatchOptions = {},
): Promise<Watch> {
  const node = await nodeModules(ctx, "watchGit");
  const root = node.path.resolve(worktree);
  const gitDirectory = await gitDirectoryOf(node, root);
  const common = await commonDirectoryOf(node, gitDirectory);
  const targets: WatchTarget[] = [];
  const files: string[] = [];
  const trees: string[] = [];
  const directories =
    common === gitDirectory ? [gitDirectory] : [gitDirectory, common];
  for (const directory of directories) {
    readable(directory);
    const names =
      directory === gitDirectory ? ["HEAD", "packed-refs"] : ["packed-refs"];
    targets.push({
      path: directory,
      recursive: false,
      relevant: (name) => name === null || names.includes(name),
    });
    files.push(...names.map((name) => node.path.join(directory, name)));
    const refs = node.path.join(directory, "refs");
    // A linked worktree's git directory has a `refs/` only once it has a
    // ref of its own; its branches are the common directory's.
    if ((await kind(node, refs)) === "directory") {
      targets.push({ path: refs, recursive: true, relevant: () => true });
      trees.push(refs);
    }
  }
  return startWatch(
    ports(node, async () => {
      const lines: string[] = [];
      for (const file of files)
        lines.push(`${file}\t${await entry(node, file)}`);
      for (const tree of trees) await walk(node, tree, "", () => false, lines);
      return lines.join("\n");
    }),
    targets,
    onSettled,
    timing(options),
  );
}

// ---- Node, reached at run time ---------------------------------------------------------

interface Stats {
  readonly size: number;
  readonly mtimeMs: number;
  readonly ino: number;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

interface Dirent {
  readonly name: string;
  isDirectory(): boolean;
}

interface FsWatcher {
  on(event: "error", listener: (error: unknown) => void): void;
  close(): void;
}

interface NodeModules {
  readonly fs: {
    watch(
      path: string,
      options: { readonly recursive: boolean; readonly encoding: "utf8" },
      listener: (event: string, name: string | null) => void,
    ): FsWatcher;
  };
  readonly fsPromises: {
    lstat(path: string): Promise<Stats>;
    readdir(
      path: string,
      options: { readonly withFileTypes: true },
    ): Promise<Dirent[]>;
    readFile(path: string, encoding: "utf8"): Promise<string>;
  };
  readonly path: {
    resolve(...paths: string[]): string;
    join(...paths: string[]): string;
    isAbsolute(path: string): boolean;
  };
}

interface Globals {
  readonly process?: {
    readonly permission?: { has(scope: string, reference?: string): boolean };
  };
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const globals = globalThis as unknown as Globals;

/** Specifiers TypeScript does not resolve, so this file needs no Node types. */
const FS: string = "node:fs";
const FS_PROMISES: string = "node:fs/promises";
const PATH: string = "node:path";
let loaded: Promise<NodeModules> | undefined;

async function nodeModules(
  ctx: ExtensionContext,
  what: string,
): Promise<NodeModules> {
  if (ctx.place.role === "ui" || globals.process === undefined) {
    throw new Error(
      `std/watch: ${what}() needs a machine or toolchain part, which runs where the files are`,
    );
  }
  loaded ??= Promise.all([
    import(FS) as Promise<NodeModules["fs"]>,
    import(FS_PROMISES) as Promise<NodeModules["fsPromises"]>,
    import(PATH) as Promise<NodeModules["path"]>,
  ]).then(([fs, fsPromises, path]) => ({ fs, fsPromises, path }));
  return loaded;
}

/** Refuses, naming it, a path Node's permission model will not let this part read. */
function readable(path: string): void {
  const permission = globals.process?.permission;
  if (permission !== undefined && !permission.has("fs.read", path)) {
    throw new Error(
      `std/watch: ${path} cannot be read by this part: its manifest's node fs.read does not grant it`,
    );
  }
}

function ports(node: NodeModules, snapshot: () => Promise<string>): WatchPorts {
  return {
    watch: (target, recursive, onEvent, onError) => {
      const watcher = node.fs.watch(
        target,
        { recursive, encoding: "utf8" },
        (_event, name) => onEvent(name),
      );
      watcher.on("error", onError);
      return watcher;
    },
    snapshot,
    setTimeout: (fn, ms) => globals.setTimeout(fn, ms),
    clearTimeout: (handle) => globals.clearTimeout(handle),
  };
}

function timing(options: WatchOptions) {
  return {
    settleMs: SETTLE_MS,
    pollMs: options.pollMs ?? POLL_MS,
    checkMs: CHECK_MS,
  };
}

function code(error: unknown): string | undefined {
  const value = (error as { readonly code?: unknown } | null)?.code;
  return typeof value === "string" ? value : undefined;
}

/** One entry's line of a snapshot: what it is, its size, time and inode. */
async function entry(node: NodeModules, path: string): Promise<string> {
  try {
    const stats = await node.fsPromises.lstat(path);
    const what = stats.isDirectory() ? "d" : stats.isSymbolicLink() ? "l" : "f";
    return `${what}\t${String(stats.size)}\t${String(stats.mtimeMs)}\t${String(stats.ino)}`;
  } catch (error: unknown) {
    // Absent is a state, as is unreadable: both are compared, neither hidden.
    return `!${code(error) ?? String(error)}`;
  }
}

async function walk(
  node: NodeModules,
  directory: string,
  prefix: string,
  ignored: (relative: string) => boolean,
  lines: string[],
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await node.fsPromises.readdir(directory, { withFileTypes: true });
  } catch (error: unknown) {
    lines.push(`${prefix}/\t!${code(error) ?? String(error)}`);
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const dirent of entries) {
    const relative = prefix === "" ? dirent.name : `${prefix}/${dirent.name}`;
    if (ignored(relative)) continue;
    const path = node.path.join(directory, dirent.name);
    lines.push(`${relative}\t${await entry(node, path)}`);
    if (dirent.isDirectory()) await walk(node, path, relative, ignored, lines);
  }
}

async function kind(
  node: NodeModules,
  path: string,
): Promise<"directory" | "file" | "absent"> {
  try {
    const stats = await node.fsPromises.lstat(path);
    return stats.isDirectory() ? "directory" : "file";
  } catch (error: unknown) {
    if (code(error) === "ENOENT") return "absent";
    throw new Error(
      `std/watch: ${path} could not be read (${code(error) ?? String(error)})`,
      {
        cause: error,
      },
    );
  }
}

/** The worktree's git directory: `.git`, or the one its `.git` file names (DevHub's `gitDirectoryOf`). */
async function gitDirectoryOf(
  node: NodeModules,
  worktree: string,
): Promise<string> {
  const dotGit = node.path.join(worktree, ".git");
  readable(dotGit);
  const what = await kind(node, dotGit);
  if (what === "directory") return dotGit;
  if (what === "absent") throw new Error(`std/watch: ${dotGit} does not exist`);
  const text = await node.fsPromises.readFile(dotGit, "utf8");
  const line = text.split("\n")[0]?.trim() ?? "";
  if (!line.startsWith("gitdir:")) {
    throw new Error(
      `std/watch: ${dotGit} is not a directory and does not name one`,
    );
  }
  const target = line.slice("gitdir:".length).trim();
  if (target === "")
    throw new Error(`std/watch: ${dotGit} names an empty gitdir`);
  return node.path.isAbsolute(target)
    ? target
    : node.path.resolve(worktree, target);
}

/** Where a git directory's branches are: its `commondir` (a linked worktree's), else itself. */
async function commonDirectoryOf(
  node: NodeModules,
  gitDirectory: string,
): Promise<string> {
  const file = node.path.join(gitDirectory, "commondir");
  readable(gitDirectory);
  if ((await kind(node, file)) !== "file") return gitDirectory;
  const target = (await node.fsPromises.readFile(file, "utf8")).trim();
  return node.path.resolve(gitDirectory, target);
}
