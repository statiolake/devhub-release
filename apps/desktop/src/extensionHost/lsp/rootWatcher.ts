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
 * - **One that ends is begun again** by the rule every followed folder has
 *   (`main/runtime/followedFolder.ts`). A root removed or replaced is
 *   watched again once it is there, what is in it said as created. A
 *   directory that cannot be watched (the inotify limit) is compared with
 *   what it held at each try, about once a minute, so its changes are told
 *   late and not missed, while the rest goes on being watched; that is said
 *   to each subscriber (`unfollowed`) for as long as it is so, and what the
 *   system said is in its log.
 */

import type { Dirent, Stats } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { FileChangeType, WatchKind } from "vscode-languageserver-protocol/node";
import {
  Following,
  isGone,
  watchFolder,
  type FolderWatch,
} from "../../main/runtime/followedFolder.js";
import { failureText } from "../../model/failure.js";
import { unfollowedWords } from "../../model/unfollowedWords.js";
import { isWithin } from "../../model/pathWithin.js";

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

/** The kind a server registers to be told of a change of each type. */
const WATCHED_AS: Readonly<Record<FileChangeType, WatchKind>> = {
  [FileChangeType.Created]: WatchKind.Create,
  [FileChangeType.Changed]: WatchKind.Change,
  [FileChangeType.Deleted]: WatchKind.Delete,
};

export interface WatchedChange {
  readonly path: string;
  readonly type: FileChangeType;
}

/** One language server's side of a root's watcher. */
export interface RootSubscriber {
  /**
   * Whether a change of `path` (absolute) of this kind is one it registered
   * for. `kind` is one of its bits.
   */
  matches(path: string, kind: WatchKind): boolean;
  /** The names of `EXCLUDED` its patterns ask for by name. */
  included(): ReadonlySet<string>;
  /** The batch's changes it matched; never empty. */
  changed(changes: readonly WatchedChange[]): void;
  log(line: string): void;
  /** Directories of the root cannot be watched, in the person's words; `undefined`: all are again. */
  unfollowed(said: string | undefined): void;
}

export interface RootWatcherOptions {
  /** Walk the tree here (`tree`) or let the platform recurse (`native`). */
  readonly mode?: WatchMode;
}

/** What a directory that is not watched held when it was last read: each entry, and what tells a change of it. */
type HeldEntries = ReadonlyMap<string, string>;

/** What one walk of the tree met. */
interface Walk {
  /** The directories that could not be watched. */
  readonly unwatchable: string[];
  failure: unknown;
}

/** How a root is watched: a watch per folder, or one the system keeps over the tree. */
export type WatchMode = "tree" | "native";

/** The mode a platform watches in: see the top of this file. */
export function defaultMode(platform = process.platform): WatchMode {
  return platform === "linux" ? "tree" : "native";
}

/** One root's watcher. Made and closed by `watchRoot`. */
export class RootWatcher {
  readonly root: string;
  readonly #mode: WatchMode;
  readonly #subscribers = new Set<RootSubscriber>();
  /** `tree`: one watch per directory; `native`: the root's one. */
  readonly #watches = new Map<string, FolderWatch>();
  /** What the directories that cannot be watched held when last read. */
  readonly #unwatched = new Map<string, HeldEntries>();
  /** Their reading: one after the other, whatever their number. */
  #reading: Promise<unknown> = Promise.resolve();
  /** Directories whose watch ended: what is in them is said as created when they are walked again. */
  readonly #missed = new Set<string>();
  /** Directories this user may not read, each said once in the log. */
  readonly #denied = new Set<string>();
  readonly #following: Following;
  /** The directories of the last walk that could not be watched. */
  #left: readonly string[] = [];
  /** What was lost since the last try began. */
  #lostMeanwhile: unknown;
  #said: string | undefined;
  #logged: string | undefined;
  #included: ReadonlySet<string> = new Set();
  /** What happened to each path since the last flush. */
  #pending = new Map<string, "rename" | "change">();
  #dropped = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  #started = false;
  /** Settled once the first walk is done (`tree`) or the watch is made. */
  ready: Promise<void> = Promise.resolve();

  constructor(root: string, options: RootWatcherOptions = {}) {
    this.root = root;
    this.#mode = options.mode ?? defaultMode();
    this.#following = new Following({
      what: `the tree of ${root}`,
      begin: () => this.#follow(),
      // Read anew by the walk that follows it again: what changed is told
      // only once there is something to compare it with.
      anew: () => undefined,
      trouble: (failure) => {
        this.#trouble(failure);
      },
    });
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
    if (this.#said !== undefined) subscriber.unfollowed(this.#said);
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
    if (first)
      this.ready = this.#follow().then(
        (held) => {
          this.#following.began(held);
        },
        (failure: unknown) => {
          this.#following.failed(failure);
        },
      );
    else if (grew && this.#mode === "tree") this.ready = this.#reach(this.root);
  }

  close(): void {
    this.#closed = true;
    this.#following.close();
    this.#letGo(this.root);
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

  /**
   * Watch what is not watched yet, and compare what could not be before.
   * Fails while any of it cannot be; what is watched stays so.
   */
  async #follow(): Promise<FolderWatch> {
    const walk: Walk = { unwatchable: [], failure: undefined };
    this.#lostMeanwhile = undefined;
    try {
      // Asked on another thread first: a disk that does not answer holds
      // the watch, not the host.
      await stat(this.root);
      if (this.#closed) return NOTHING_HELD;
      if (this.#mode === "native") this.#watch(this.root, walk);
      if (
        this.#mode === "tree" ||
        walk.failure !== undefined ||
        this.#unwatched.size > 0 ||
        this.#missed.size > 0
      )
        await this.#walk(this.root, false, walk);
      walk.failure ??= this.#lostMeanwhile;
      this.#settled(walk);
    } catch (failure: unknown) {
      this.#log(
        `[watch] ${this.root} cannot be watched: ${failureText(failure)}`,
      );
      throw failure;
    }
    // Its watches are the tree's (`#watches`), each closed on its own.
    return NOTHING_HELD;
  }

  /** `dir` came to be, or may be watched now: walk it, and begin again what could not be. */
  async #reach(dir: string, announce = false): Promise<void> {
    const walk: Walk = { unwatchable: [], failure: undefined };
    try {
      await this.#walk(dir, announce, walk);
      this.#settled(walk);
    } catch (failure: unknown) {
      this.#lost(failure);
    }
  }

  /** Throws why a walk could not watch all of it. */
  #settled(walk: Walk): void {
    if (this.#closed) return;
    if (walk.failure === undefined) {
      if (this.#unwatched.size === 0) this.#logged = undefined;
      return;
    }
    this.#left = walk.unwatchable;
    throw walk.failure instanceof Error
      ? walk.failure
      : new Error(failureText(walk.failure));
  }

  /** Whether `dir` is watched, from now on if it was not. */
  #watch(dir: string, walk: Walk): boolean {
    if (this.#watches.has(dir)) return true;
    try {
      this.#watches.set(
        dir,
        watchFolder({
          folder: dir,
          recursive: this.#mode === "native",
          looked: dir === this.root,
          changed: (name, event) => {
            if (name !== null) this.#note(join(dir, name), event);
          },
          ended: (failure) => {
            this.#ended(dir, failure);
          },
        }),
      );
      return true;
    } catch (failure: unknown) {
      if (isGone(failure) || isDenied(failure)) throw failure;
      walk.unwatchable.push(dir);
      walk.failure ??= failure;
      return false;
    }
  }

  /** Part of the tree is not watched: begin again, a try under way included, as it may have passed that part. */
  #lost(failure: unknown): void {
    this.#lostMeanwhile = failure;
    this.#following.lost(failure);
  }

  #ended(dir: string, failure: unknown): void {
    if (isGone(failure)) {
      // The directories under it were the old one's too.
      this.#letGo(dir);
      if (dir !== this.root) {
        // The batch looks at what is there now, and watches it.
        this.#note(dir, "rename");
        return;
      }
    } else {
      this.#watches.get(dir)?.close();
      this.#watches.delete(dir);
    }
    this.#missed.add(dir);
    this.#lost(failure);
  }

  /**
   * Watch `dir` and the directories under it not left out, asynchronously.
   * `announce`: a directory that has just appeared — what is already in it
   * is said as created, since it was made before its watch was.
   */
  async #walk(dir: string, announce: boolean, walk: Walk): Promise<void> {
    if (this.#closed) return;
    let entries: Dirent[];
    let watched: boolean;
    try {
      // Watched before it is read, so nothing falls between the two.
      watched =
        this.#mode === "native"
          ? this.#watches.has(this.root)
          : this.#watch(dir, walk);
      entries = await readdir(dir, { withFileTypes: true });
    } catch (failure: unknown) {
      // Gone again before it was read: its delete is in the batch.
      if (dir !== this.root && isGone(failure)) return;
      if (dir === this.root) throw failure;
      // Nobody reads it as this user, a server neither: nothing to wait for.
      if (isDenied(failure)) {
        if (!this.#denied.has(dir))
          this.#say(`[watch] ${dir} is not watched: ${failureText(failure)}`);
        this.#denied.add(dir);
        return;
      }
      walk.unwatchable.push(dir);
      walk.failure ??= failure;
      return;
    }
    if (this.#closed) return;
    const missed = this.#missed.delete(dir);
    const whole = missed || announce;
    const before = this.#unwatched.get(dir);
    if (whole)
      for (const entry of entries) this.#note(join(dir, entry.name), "rename");
    if (!watched || this.#unwatched.has(dir))
      await this.#compare(dir, entries, watched, whole);
    // A replaced root is new all through. Where changes were missed, only a
    // directory that was not there is: what is in it was never told.
    const isNew = (name: string) =>
      announce ||
      (missed && (dir === this.root || !this.#knows(join(dir, name)))) ||
      (before !== undefined && !before.has(name));
    await Promise.all(
      entries.map((entry) =>
        // A symbolic link is not followed: its target is watched where it is.
        entry.isDirectory() && !this.#excluded(entry.name)
          ? this.#walk(join(dir, entry.name), isNew(entry.name), walk)
          : undefined,
      ),
    );
  }

  /** Whether a walk was in `dir` before. */
  #knows(dir: string): boolean {
    return this.#watches.has(dir) || this.#unwatched.has(dir);
  }

  /** Note what `dir`, not watched since it was last read, holds otherwise than then. */
  #compare(
    dir: string,
    entries: readonly Dirent[],
    watched: boolean,
    told: boolean,
  ): Promise<void> {
    const turn = this.#reading.then(async () => {
      const now = new Map<string, string>();
      for (const entry of entries) {
        if (this.#closed) return;
        const is = await heldAs(join(dir, entry.name), entry);
        if (is !== undefined) now.set(entry.name, is);
      }
      const before = this.#unwatched.get(dir);
      if (before !== undefined && !told) {
        for (const [name, is] of now) {
          const was = before.get(name);
          if (was !== is)
            this.#note(
              join(dir, name),
              was === undefined ? "rename" : "change",
            );
        }
        for (const name of before.keys())
          if (!now.has(name)) this.#note(join(dir, name), "rename");
      }
      if (watched) this.#unwatched.delete(dir);
      else this.#unwatched.set(dir, now);
    });
    this.#reading = turn.catch(() => undefined);
    return turn;
  }

  /** Let go of `dir` and every directory under it. */
  #letGo(dir: string): void {
    const under = (path: string) => isWithin(path, dir);
    for (const [path, held] of this.#watches)
      if (under(path)) {
        held.close();
        this.#watches.delete(path);
      }
    for (const path of this.#unwatched.keys())
      if (under(path)) this.#unwatched.delete(path);
    for (const path of this.#missed) if (under(path)) this.#missed.delete(path);
  }

  /** Said to every subscriber, for as long as it is so. */
  #trouble(failure: unknown): void {
    this.#said =
      failure === undefined
        ? undefined
        : unfollowedWords({
            first: this.#left[0] ?? this.root,
            count: Math.max(1, this.#left.length),
            shownIn: "言語サーバー",
            technical: failureText(failure),
            platform: process.platform,
          });
    for (const subscriber of this.#subscribers)
      subscriber.unfollowed(this.#said);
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
    if (this.#dropped > 0) {
      this.#say(
        `[watch] ${this.root}: ${String(this.#dropped)} changes past ${String(MAX_PENDING)} in one batch were not sent`,
      );
      this.#dropped = 0;
    }
    const changes: WatchedChange[] = [];
    const renamed: string[] = [];
    for (const [path, kind] of batch) {
      if (kind === "change")
        changes.push({ path, type: FileChangeType.Changed });
      else renamed.push(path);
    }
    // Whether each renamed path is there: created, or deleted. One that
    // cannot be looked at (a permission) is said, and sent as changed.
    const stats = await Promise.all(
      renamed.map((path) =>
        lstat(path).then(
          (stats): Stats | "gone" | "unknown" => stats,
          (failure: unknown) => {
            if (isGone(failure)) return "gone";
            this.#say(`[watch] ${path}: ${failureText(failure)}`);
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
        type:
          stat === "gone"
            ? FileChangeType.Deleted
            : stat === "unknown"
              ? FileChangeType.Changed
              : FileChangeType.Created,
      });
      // A root watched whole needs no walk of its new directories; one that
      // could not be watched is compared by directory, as a tree's.
      const whole = this.#mode === "native" && this.#unwatched.size === 0;
      if (whole || stat === "unknown") return;
      if (stat === "gone") {
        this.#letGo(path);
        return;
      }
      if (
        stat.isDirectory() &&
        !this.#watches.has(path) &&
        !this.#excluded(path.slice(path.lastIndexOf(sep) + 1))
      )
        walks.push(this.#reach(path, true));
    });
    for (const subscriber of this.#subscribers) {
      const mine = changes.filter((change) =>
        subscriber.matches(change.path, WATCHED_AS[change.type]),
      );
      if (mine.length > 0) subscriber.changed(mine);
    }
    await Promise.all(walks);
  }

  /** A failure that lasts is one line, not one at every try. */
  #log(line: string): void {
    if (line === this.#logged) return;
    this.#logged = line;
    this.#say(line);
  }

  #say(line: string): void {
    for (const subscriber of this.#subscribers) subscriber.log(line);
  }
}

/** What the tree's `Following` holds: each watch is the tree's own. */
const NOTHING_HELD: FolderWatch = { close: () => undefined };

/** What tells a change of an entry; `undefined`: it is gone. A directory's own changes are its entries'. */
async function heldAs(
  path: string,
  entry: Dirent,
): Promise<string | undefined> {
  if (entry.isDirectory()) return "directory";
  try {
    const { mtimeMs, size, ino } = await lstat(path);
    return `${String(mtimeMs)}:${String(size)}:${String(ino)}`;
  } catch (failure: unknown) {
    return isGone(failure) ? undefined : failureText(failure);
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

function isDenied(failure: unknown): boolean {
  return (
    failure instanceof Error &&
    "code" in failure &&
    (failure.code === "EACCES" || failure.code === "EPERM")
  );
}
