/**
 * The file kinds of a Workspace (`files` in extensions' manifests,
 * `docs/editor-extensions.md` "As built (file kinds and `when`)"): which of
 * its files match each kind, kept by the machine host, where the files are.
 *
 * Level-triggered: what it publishes is a function of the files now, never
 * a one-shot check at start.
 *
 * - **Subscribe, then walk.** It subscribes to the root's shared watcher
 *   (`watchRoot`, the LSP servers' own: no inotify of its own) first, then
 *   walks the folder once, asynchronously, pruning `EXCLUDED` as the watcher
 *   does. A change seen during the walk is applied after it, so a file
 *   created meanwhile is not lost.
 * - **A change** is looked at again (`stat`): a file is tested again and
 *   joins or leaves its kinds; a path gone takes every path under it (a
 *   directory deleted is one event); a directory created is walked here, in
 *   both watcher modes (macOS's native watch says `mv specs api` as one event
 *   for `api` and nothing for what is in it).
 * - **The watcher dropped changes** (`overflowed`): the whole tree is walked
 *   again.
 * - **Publish**: after the first walk, and after each change that moved a
 *   set, the whole state (`HostFilesWire`), if it differs from the last one.
 *
 * Anomalies go to the host's log: a walk past `MAX_WALK_ENTRIES`, a
 * directory that cannot be read, a file that cannot be tested.
 */

import type { Dirent } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  FILE_KIND_PATHS_SENT,
  type FileKindWire,
  type HostFilesWire,
} from "../../ipc/extensionFiles.js";
import {
  EXCLUDED,
  watchRoot,
  type RootSubscriber,
  type WatchedChange,
} from "../lsp/rootWatcher.js";
import { globRegex } from "../lsp/server.js";
import {
  hasTopLevelKey,
  KEY_TEST_HEAD_BYTES,
  KEY_TEST_MAX_FILE_BYTES,
} from "./keys.js";

/** The most entries one walk visits; past it the facts are said to be incomplete. */
export const MAX_WALK_ENTRIES = 200_000;

/** How many files are tested at once. */
const TESTS_AT_ONCE = 16;

/** What the tracker asks of the file system; the real one by default. */
export interface TrackerFs {
  readdir(path: string): Promise<Dirent[]>;
  stat(path: string): Promise<{
    isFile(): boolean;
    isDirectory(): boolean;
    readonly size: number;
  }>;
  /** The first `bytes` of the file, as UTF-8. */
  readHead(path: string, bytes: number): Promise<string>;
}

const REAL_FS: TrackerFs = {
  readdir: (path) => readdir(path, { withFileTypes: true }),
  stat: (path) => stat(path),
  readHead: async (path, bytes) => {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(bytes);
      const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  },
};

export interface FileKindTrackerOptions {
  /** The Workspace's folder on this machine. */
  readonly root: string;
  readonly publish: (state: HostFilesWire) => void;
  readonly log: (line: string) => void;
  readonly fs?: TrackerFs;
  /** The shared root watcher; `watchRoot` by default. */
  readonly watch?: (
    root: string,
    subscriber: RootSubscriber,
  ) => { close(): void };
  readonly maxWalkEntries?: number;
}

interface Kind {
  readonly wire: FileKindWire;
  readonly key: string;
  readonly globs: readonly RegExp[];
  /** Relative paths, `/`-separated. */
  readonly matches: Set<string>;
}

export class FileKindTracker {
  readonly #options: FileKindTrackerOptions;
  readonly #fs: TrackerFs;
  #kinds: Kind[] = [];
  #watching: { close(): void } | undefined;
  /** A walk under way: changes wait for it. */
  #walking: Promise<void> | undefined;
  #held: WatchedChange[] = [];
  #published: string | undefined;
  #closed = false;
  /** Bumped by `configure` and `close`: a walk of an older one is dropped. */
  #generation = 0;

  constructor(options: FileKindTrackerOptions) {
    this.#options = options;
    this.#fs = options.fs ?? REAL_FS;
  }

  /** The kinds to keep from now on: everything is walked again. */
  configure(kinds: readonly FileKindWire[]): void {
    if (this.#closed) return;
    this.#generation += 1;
    this.#kinds = kinds.map((wire) => ({
      wire,
      key: `${wire.repository}\u0000${wire.kind}`,
      globs: wire.glob.map(globRegex),
      matches: new Set(),
    }));
    this.#published = undefined;
    if (this.#kinds.length === 0) {
      this.#watching?.close();
      this.#watching = undefined;
      this.#publish();
      return;
    }
    this.#watching ??= (this.#options.watch ?? watchRoot)(this.#options.root, {
      matches: (path, bit) => bit !== 2 || this.#globMatches(this.#rel(path)),
      included: () => new Set(),
      changed: (changes) => this.#changed(changes),
      log: (line) => this.#options.log(line),
      overflowed: () => this.#rescan("the watcher dropped changes"),
    });
    this.#rescan(undefined);
  }

  /** Settled when no walk is under way (for a test). */
  async settled(): Promise<void> {
    while (this.#walking !== undefined) await this.#walking;
  }

  close(): void {
    this.#closed = true;
    this.#generation += 1;
    this.#watching?.close();
    this.#watching = undefined;
  }

  #rescan(why: string | undefined): void {
    if (why !== undefined)
      this.#options.log(`[files] ${this.#options.root} walked again: ${why}`);
    const generation = this.#generation;
    const walk = (async () => {
      await this.#walking?.catch(() => undefined);
      if (generation !== this.#generation) return;
      const found = new Map<string, Set<string>>(
        this.#kinds.map((kind) => [kind.key, new Set()]),
      );
      const budget = { left: this.#options.maxWalkEntries ?? MAX_WALK_ENTRIES };
      await this.#walk(this.#options.root, found, budget);
      if (budget.left < 0)
        this.#options.log(
          `[files] ${this.#options.root} has more than ${String(this.#options.maxWalkEntries ?? MAX_WALK_ENTRIES)} entries outside the directories left out: the rest was not looked at, so a file kind there is not seen`,
        );
      if (generation !== this.#generation) return;
      for (const kind of this.#kinds) {
        kind.matches.clear();
        for (const path of found.get(kind.key) ?? []) kind.matches.add(path);
      }
    })();
    this.#walking = walk;
    void walk.then(async () => {
      if (this.#walking !== walk) return;
      this.#walking = undefined;
      const held = this.#held.splice(0);
      if (held.length > 0) await this.#apply(held);
      this.#publish();
    });
  }

  /** Walk `dir`, adding each matching file to `found`. */
  async #walk(
    dir: string,
    found: Map<string, Set<string>>,
    budget: { left: number },
  ): Promise<void> {
    if (this.#closed || budget.left < 0) return;
    let entries: Dirent[];
    try {
      entries = await this.#fs.readdir(dir);
    } catch (failure) {
      if (codeOf(failure) !== "ENOENT" && codeOf(failure) !== "ENOTDIR")
        this.#options.log(`[files] ${dir} cannot be read: ${text(failure)}`);
      return;
    }
    budget.left -= entries.length;
    if (budget.left < 0) return;
    const dirs: Promise<void>[] = [];
    const files: string[] = [];
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        // A symbolic link is not followed, as the watcher does not.
        if (!EXCLUDED.has(entry.name))
          dirs.push(this.#walk(path, found, budget));
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (this.#globMatches(this.#rel(path))) files.push(path);
      }
    }
    await limited(files, TESTS_AT_ONCE, async (path) => {
      for (const key of await this.#kindsOf(path))
        found.get(key)?.add(this.#rel(path));
    });
    await Promise.all(dirs);
  }

  #changed(changes: readonly WatchedChange[]): void {
    if (this.#walking !== undefined) {
      this.#held.push(...changes);
      return;
    }
    void this.#apply(changes).then(() => this.#publish());
  }

  async #apply(changes: readonly WatchedChange[]): Promise<void> {
    const generation = this.#generation;
    await limited(
      [...new Set(changes.map((one) => one.path))],
      TESTS_AT_ONCE,
      async (path) => {
        const rel = this.#rel(path);
        if (rel === "" || rel.startsWith("..") || this.#underExcluded(rel))
          return;
        let stats;
        try {
          stats = await this.#fs.stat(path);
        } catch (failure) {
          if (codeOf(failure) !== "ENOENT" && codeOf(failure) !== "ENOTDIR")
            this.#options.log(`[files] ${path}: ${text(failure)}`);
          if (generation === this.#generation) this.#drop(rel);
          return;
        }
        if (stats.isDirectory()) {
          const found = new Map<string, Set<string>>(
            this.#kinds.map((kind) => [kind.key, new Set()]),
          );
          await this.#walk(path, found, {
            left: this.#options.maxWalkEntries ?? MAX_WALK_ENTRIES,
          });
          if (generation !== this.#generation) return;
          for (const kind of this.#kinds)
            for (const one of found.get(kind.key) ?? []) kind.matches.add(one);
          return;
        }
        const keys = new Set(await this.#kindsOf(path));
        if (generation !== this.#generation) return;
        for (const kind of this.#kinds) {
          if (keys.has(kind.key)) kind.matches.add(rel);
          else kind.matches.delete(rel);
        }
      },
    );
  }

  /** `rel` and everything under it is gone. */
  #drop(rel: string): void {
    const under = `${rel}/`;
    for (const kind of this.#kinds)
      for (const path of kind.matches)
        if (path === rel || path.startsWith(under)) kind.matches.delete(path);
  }

  /** The keys of the kinds the file at `path` is, tested once for all of them. */
  async #kindsOf(path: string): Promise<string[]> {
    const rel = this.#rel(path);
    const globbed = this.#kinds.filter((kind) =>
      kind.globs.some((glob) => glob.test(rel)),
    );
    if (globbed.length === 0) return [];
    let head: string | undefined;
    const out: string[] = [];
    for (const kind of globbed) {
      const keys = kind.wire.keys;
      if (keys === undefined) {
        out.push(kind.key);
        continue;
      }
      if (head === undefined) {
        try {
          const stats = await this.#fs.stat(path);
          if (!stats.isFile() || stats.size > KEY_TEST_MAX_FILE_BYTES)
            return out;
          head = await this.#fs.readHead(path, KEY_TEST_HEAD_BYTES);
        } catch (failure) {
          if (codeOf(failure) !== "ENOENT")
            this.#options.log(
              `[files] ${path} cannot be tested: ${text(failure)}`,
            );
          return out;
        }
      }
      if (hasTopLevelKey(head, keys)) out.push(kind.key);
    }
    return out;
  }

  #globMatches(rel: string): boolean {
    return this.#kinds.some((kind) =>
      kind.globs.some((glob) => glob.test(rel)),
    );
  }

  #rel(path: string): string {
    return relative(this.#options.root, path).split(sep).join("/");
  }

  #underExcluded(rel: string): boolean {
    return rel
      .split("/")
      .slice(0, -1)
      .some((name) => EXCLUDED.has(name));
  }

  #publish(): void {
    if (this.#closed || this.#walking !== undefined) return;
    const state: HostFilesWire = {
      kinds: this.#kinds.map((kind) => ({
        repository: kind.wire.repository,
        kind: kind.wire.kind,
        count: kind.matches.size,
        paths: [...kind.matches].sort().slice(0, FILE_KIND_PATHS_SENT),
      })),
    };
    const said = JSON.stringify(state);
    if (said === this.#published) return;
    this.#published = said;
    this.#options.publish(state);
  }
}

/** `fn` over `items`, `width` at a time. */
async function limited<T>(
  items: readonly T[],
  width: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from(
    { length: Math.min(width, items.length) },
    async () => {
      while (next < items.length) {
        const item = items[next++]!;
        await fn(item);
      }
    },
  );
  await Promise.all(lanes);
}

function codeOf(failure: unknown): string | undefined {
  return typeof failure === "object" &&
    failure !== null &&
    "code" in failure &&
    typeof failure.code === "string"
    ? failure.code
    : undefined;
}

function text(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
