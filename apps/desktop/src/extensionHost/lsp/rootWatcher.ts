/**
 * The file watching of `workspace/didChangeWatchedFiles`: one watcher per
 * root on the host, shared by every language server of that root.
 *
 * - **Shared.** A server subscribes with its root (`watchRoot`); the first
 *   subscriber of a root starts its watcher and the last one to leave closes
 *   it. Two servers of one Workspace no longer walk and watch its tree twice.
 * - **Heavy directories left out.** `EXCLUDED` — version control's own
 *   directories, `node_modules`, build output (`target`, `dist`, `out`,
 *   `build`), virtual environments and caches — is not watched, as VS Code's
 *   `files.watcherExclude` leaves them, unless a subscriber's pattern names one
 *   of them literally (`node_modules/foo/package.json`, a `baseUri` inside
 *   one): what a server asked for is watched.
 * - **How, by platform.** On Linux Node's recursive `fs.watch` walks the whole
 *   tree synchronously and puts an inotify watch on every directory, with no
 *   way to leave one out: measured on DevHub's own checkout, 4.5 s with the
 *   event loop held and 25 000 watches. So there the tree is walked here,
 *   asynchronously, with one non-recursive watch per directory that is not
 *   left out, a directory created later watched (and what is already in it
 *   said as created) and a deleted one let go. Elsewhere (macOS's FSEvents,
 *   Windows) the recursive watch is one cheap handle, and events under a
 *   directory left out are dropped.
 * - **No file system call per event.** An event is only noted, by its kind
 *   (`rename`: created or deleted, `change`), and the batch is flushed after
 *   `FLUSH_MS`: then the renamed paths are `lstat`ed, asynchronously — whether
 *   each is there says created or deleted, and a new directory is watched —
 *   and every subscriber is handed the changes its own patterns match.
 *
 * A directory that cannot be watched (the inotify limit, `ENOSPC`; a
 * permission) is said in each subscriber's log, with how many could not be,
 * and the rest goes on being watched.
 */

import {
  type Dirent,
  type FSWatcher,
  type Stats,
  watch as fsWatch,
} from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join, sep } from "node:path";

/** Directory names not watched unless a subscriber's pattern names them. */
export const EXCLUDED: ReadonlySet<string> = new Set([
  ".git",
  ".hg",
  ".svn",
  ".jj",
  "node_modules",
  "target",
  "dist",
  "out",
  "build",
  ".venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".gradle",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".direnv",
]);

/** How long events gather before a batch is flushed. */
export const FLUSH_MS = 100;

/**
 * The most paths a batch holds; past it the rest of the batch is dropped and
 * said in the log (a server then sees part of a flood, never DevHub's heap).
 */
export const MAX_PENDING = 50_000;

/** LSP's `FileChangeType`: 1 created, 2 changed, 3 deleted. */
export type FileChangeType = 1 | 2 | 3;

export interface WatchedChange {
  readonly path: string;
  readonly type: FileChangeType;
}

/** One language server's side of a root's watcher. */
export interface RootSubscriber {
  /**
   * Whether a change of `path` (absolute) of this kind is one it registered
   * for. `bit` is LSP's `WatchKind`: 1 create, 2 change, 4 delete.
   */
  matches(path: string, bit: 1 | 2 | 4): boolean;
  /** The names of `EXCLUDED` its patterns ask for by name. */
  included(): ReadonlySet<string>;
  /** The batch's changes it matched; never empty. */
  changed(changes: readonly WatchedChange[]): void;
  log(line: string): void;
  /**
   * Changes past `MAX_PENDING` were dropped from a batch: what it holds may
   * be stale, and a subscriber that keeps a state of the tree (the file-kind
   * tracker) reads it again. Called after that batch's `changed`.
   */
  overflowed?(): void;
}

/** What the watcher calls on the file system; the real one by default. */
export interface WatchFs {
  watch(
    path: string,
    options: { recursive: boolean },
    listener: (event: string, name: string | Buffer | null) => void,
  ): FSWatcher;
  readdir(path: string): Promise<Dirent[]>;
  lstat(path: string): Promise<Stats>;
}

const REAL_FS: WatchFs = {
  watch: (path, options, listener) => fsWatch(path, options, listener),
  readdir: (path) => readdir(path, { withFileTypes: true }),
  lstat: (path) => lstat(path),
};

export interface RootWatcherOptions {
  /** Walk the tree here (`tree`) or let the platform recurse (`native`). */
  readonly mode?: "tree" | "native";
  readonly fs?: WatchFs;
}

/** The mode a platform watches in: see the top of this file. */
export function defaultMode(platform = process.platform): "tree" | "native" {
  return platform === "linux" ? "tree" : "native";
}

/** One root's watcher. Made and closed by `watchRoot`. */
export class RootWatcher {
  readonly root: string;
  readonly #mode: "tree" | "native";
  readonly #fs: WatchFs;
  readonly #subscribers = new Set<RootSubscriber>();
  /** `tree`: one watch per directory; `native`: the root's one. */
  readonly #watches = new Map<string, FSWatcher>();
  #included: ReadonlySet<string> = new Set();
  /** What happened to each path since the last flush. */
  #pending = new Map<string, "rename" | "change">();
  #dropped = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  #started = false;
  /** Directories that could not be watched since the last time it was said. */
  #unwatchable: { count: number; first: string } | undefined;
  /** Settled once the first walk is done (`tree`) or the watch is made. */
  ready: Promise<void> = Promise.resolve();

  constructor(root: string, options: RootWatcherOptions = {}) {
    this.root = root;
    this.#mode = options.mode ?? defaultMode();
    this.#fs = options.fs ?? REAL_FS;
  }

  /** How many directories are watched now (one in `native`). */
  get watched(): number {
    return this.#watches.size;
  }

  get subscribers(): number {
    return this.#subscribers.size;
  }

  add(subscriber: RootSubscriber): void {
    this.#subscribers.add(subscriber);
    this.refresh();
  }

  remove(subscriber: RootSubscriber): void {
    this.#subscribers.delete(subscriber);
    if (this.#subscribers.size > 0) this.refresh();
  }

  /**
   * The subscribers' patterns moved: a directory left out that one now
   * names is watched from here on. (One no longer named stays watched until
   * the watcher closes; that costs watches, never a missed change.)
   */
  refresh(): void {
    if (this.#closed) return;
    const included = new Set<string>();
    for (const one of this.#subscribers)
      for (const name of one.included()) included.add(name);
    const grew = [...included].some((name) => !this.#included.has(name));
    const first = !this.#started;
    this.#started = true;
    this.#included = included;
    if (this.#mode === "native") {
      if (first) this.ready = this.#watchNative();
      return;
    }
    if (first || grew) this.ready = this.#walk(this.root, false);
  }

  close(): void {
    this.#closed = true;
    for (const watcher of this.#watches.values()) watcher.close();
    this.#watches.clear();
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = new Map();
  }

  /** Whether a directory named `name` is left out. */
  #excluded(name: string): boolean {
    return EXCLUDED.has(name) && !this.#included.has(name);
  }

  /** Whether `path` (absolute) lies in a directory left out. */
  #underExcluded(path: string): boolean {
    if (!path.startsWith(this.root)) return false;
    return path
      .slice(this.root.length)
      .split(sep)
      .slice(0, -1)
      .some((name) => this.#excluded(name));
  }

  async #watchNative(): Promise<void> {
    try {
      await this.#fs.lstat(this.root);
    } catch (failure) {
      this.#say(`[watch] ${this.root} cannot be watched: ${text(failure)}`);
      return;
    }
    if (this.#closed) return;
    try {
      const watcher = this.#fs.watch(
        this.root,
        { recursive: true },
        (event, name) => {
          if (name === null) return;
          this.#note(join(this.root, name.toString()), event);
        },
      );
      watcher.on("error", (error) => {
        this.#say(`[watch] ${this.root}: ${error.message}`);
        watcher.close();
        this.#watches.delete(this.root);
      });
      this.#watches.set(this.root, watcher);
    } catch (failure) {
      this.#say(`[watch] ${this.root} cannot be watched: ${text(failure)}`);
    }
  }

  /**
   * Watch `dir` and the directories under it not left out, asynchronously.
   * `announce`: a directory that has just appeared — what is already in it
   * is said as created, since it was made before its watch was.
   */
  async #walk(dir: string, announce: boolean): Promise<void> {
    if (this.#closed) return;
    let entries: Dirent[];
    try {
      entries = await this.#fs.readdir(dir);
    } catch (failure) {
      if (dir === this.root) {
        this.#say(`[watch] ${this.root} cannot be watched: ${text(failure)}`);
        return;
      }
      // Gone again before it was read: its delete is in the batch.
      if (codeOf(failure) === "ENOENT" || codeOf(failure) === "ENOTDIR") return;
      this.#unwatched(dir, failure);
      return;
    }
    if (this.#closed) return;
    if (!this.#watches.has(dir)) {
      try {
        const watcher = this.#fs.watch(
          dir,
          { recursive: false },
          (event, name) => {
            if (name === null) return;
            this.#note(join(dir, name.toString()), event);
          },
        );
        watcher.on("error", (error) => {
          this.#say(`[watch] ${dir}: ${error.message}`);
          this.#unwatch(dir);
        });
        this.#watches.set(dir, watcher);
      } catch (failure) {
        if (codeOf(failure) === "ENOENT") return;
        this.#unwatched(dir, failure);
        return;
      }
    }
    const walks: Promise<void>[] = [];
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (announce) this.#note(path, "rename");
      // A symbolic link is not followed: its target is watched where it is.
      if (entry.isDirectory() && !this.#excluded(entry.name))
        walks.push(this.#walk(path, announce));
    }
    await Promise.all(walks);
    this.#sayUnwatchable();
  }

  #unwatched(dir: string, failure: unknown): void {
    this.#unwatchable ??= { count: 0, first: `${dir}: ${text(failure)}` };
    this.#unwatchable.count += 1;
  }

  #sayUnwatchable(): void {
    const said = this.#unwatchable;
    if (said === undefined) return;
    this.#unwatchable = undefined;
    this.#say(
      `[watch] ${String(said.count)} director${said.count === 1 ? "y" : "ies"} under ${this.root} cannot be watched, so changes in them are not seen; the first: ${said.first}`,
    );
  }

  /** Let go of `dir` and every directory under it. */
  #unwatch(dir: string): void {
    for (const [path, watcher] of this.#watches) {
      if (path === dir || path.startsWith(dir + sep)) {
        watcher.close();
        this.#watches.delete(path);
      }
    }
  }

  #note(path: string, event: string): void {
    if (this.#mode === "native" && this.#underExcluded(path)) return;
    const kind = event === "rename" ? "rename" : "change";
    if (!this.#pending.has(path) && this.#pending.size >= MAX_PENDING) {
      this.#dropped += 1;
    } else if (this.#pending.get(path) !== "rename") {
      this.#pending.set(path, kind);
    }
    this.#timer ??= setTimeout(() => {
      void this.#flush();
    }, FLUSH_MS);
  }

  async #flush(): Promise<void> {
    this.#timer = undefined;
    const batch = this.#pending;
    this.#pending = new Map();
    const overflowed = this.#dropped > 0;
    if (this.#dropped > 0) {
      this.#say(
        `[watch] ${this.root}: ${String(this.#dropped)} changes past ${String(MAX_PENDING)} in one batch were not sent`,
      );
      this.#dropped = 0;
    }
    const changes: WatchedChange[] = [];
    const renamed: string[] = [];
    for (const [path, kind] of batch) {
      if (kind === "change") changes.push({ path, type: 2 });
      else renamed.push(path);
    }
    // Whether each renamed path is there: created, or deleted. One that
    // cannot be looked at (a permission) is said, and sent as changed.
    const stats = await Promise.all(
      renamed.map((path) =>
        this.#fs.lstat(path).then(
          (stats): Stats | "gone" | "unknown" => stats,
          (failure: unknown) => {
            if (codeOf(failure) === "ENOENT" || codeOf(failure) === "ENOTDIR")
              return "gone";
            this.#say(`[watch] ${path}: ${text(failure)}`);
            return "unknown";
          },
        ),
      ),
    );
    if (this.#closed) return;
    const walks: Promise<void>[] = [];
    renamed.forEach((path, i) => {
      const stat = stats[i]!;
      changes.push({
        path,
        type: stat === "gone" ? 3 : stat === "unknown" ? 2 : 1,
      });
      if (this.#mode !== "tree" || stat === "unknown") return;
      if (stat === "gone") {
        this.#unwatch(path);
        return;
      }
      if (
        stat.isDirectory() &&
        !this.#watches.has(path) &&
        !this.#excluded(path.slice(path.lastIndexOf(sep) + 1))
      )
        walks.push(this.#walk(path, true));
    });
    for (const subscriber of this.#subscribers) {
      const mine = changes.filter((change) =>
        subscriber.matches(
          change.path,
          change.type === 1 ? 1 : change.type === 2 ? 2 : 4,
        ),
      );
      if (mine.length > 0) subscriber.changed(mine);
      if (overflowed) subscriber.overflowed?.();
    }
    await Promise.all(walks);
  }

  #say(line: string): void {
    for (const subscriber of this.#subscribers) subscriber.log(line);
  }
}

const watchers = new Map<string, RootWatcher>();

/**
 * Subscribe to `root`'s watcher, made at its first subscriber; the answer
 * unsubscribes, and the last to go closes it.
 */
export function watchRoot(
  root: string,
  subscriber: RootSubscriber,
  options?: RootWatcherOptions,
): { refresh(): void; close(): void } {
  let watcher = watchers.get(root);
  if (watcher === undefined) {
    watcher = new RootWatcher(root, options);
    watchers.set(root, watcher);
  }
  const mine = watcher;
  mine.add(subscriber);
  let closed = false;
  return {
    refresh: () => {
      if (!closed) mine.refresh();
    },
    close: () => {
      if (closed) return;
      closed = true;
      mine.remove(subscriber);
      if (mine.subscribers === 0) {
        mine.close();
        if (watchers.get(root) === mine) watchers.delete(root);
      }
    },
  };
}

/** The watcher of `root` now, if any (for a test). */
export function rootWatcherOf(root: string): RootWatcher | undefined {
  return watchers.get(root);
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
