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
 * - **One at a time.** Every batch of changes is applied on one chain, the
 *   batch held through a walk included, so an older batch's answers never
 *   land after a newer one's; a walk waits for the batches before it. The
 *   price is that one batch that hangs (a `stat` on a network mount that
 *   never answers) holds every later one for the root. Nothing guesses a
 *   deadline for it, since a late answer is still the right one; a batch
 *   or a walk past `SLOW_APPLY_MS` is said in the log instead, with the path
 *   it is on (and, for a walk, how many changes wait for it). Past
 *   `MAX_HELD_CHANGES` held through one walk, they are dropped for another
 *   walk after it, which sees them all the same.
 * - **A batch that could not be applied** is said, and the whole tree is
 *   walked again, so the sets come back to the files as they are; one that
 *   fails again straight after waits longer each time (`RETRY_MS`, doubled,
 *   to a minute). A walk that throws is walked once more, then said.
 * - **Publish**: after the first walk, and after each change that moved a
 *   set, the whole state (`HostFilesWire`), if it differs from the last one.
 *   A publish that throws is said and tried once more after `RETRY_MS`.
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

/**
 * How long one batch of changes may take before the log says so. A batch
 * on a healthy local disk takes milliseconds; a directory created in one
 * event (a checkout, an archive unpacked) is walked within it and can take
 * a few seconds. Ten is well past that, and soon enough that the log
 * explains why the file kinds stopped following before anyone goes
 * looking.
 */
export const SLOW_APPLY_MS = 10_000;

/** The most changes held through one walk; past it, the tree is walked again. */
export const MAX_HELD_CHANGES = 10_000;

/** How long before a publish that threw is tried again, and the first back-off. */
export const RETRY_MS = 1_000;

/** The longest back-off between walks after batches that keep failing. */
const MAX_BACK_OFF_MS = 60_000;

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
  /** `SLOW_APPLY_MS` by default (for a test). */
  readonly slowApplyMs?: number;
  /** `RETRY_MS` by default (for a test). */
  readonly retryMs?: number;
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
  /** Changes dropped past `MAX_HELD_CHANGES` during the walk under way. */
  #heldDropped = 0;
  /** The directories and files the walk under way is reading. */
  readonly #reading = new Set<string>();
  /** Batches that failed with none applied between them. */
  #failedInARow = 0;
  /** A walk or a publish waiting to be tried again. */
  #backOff: ReturnType<typeof setTimeout> | undefined;
  #republish: ReturnType<typeof setTimeout> | undefined;
  /** The batches of changes, applied one after another; never rejects. */
  #applying: Promise<void> = Promise.resolve();
  /** The paths the batch under way is looking at. */
  readonly #examining = new Set<string>();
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
      this.#publishOrRetry();
      return;
    }
    this.#watching ??= (this.#options.watch ?? watchRoot)(this.#options.root, {
      matches: (path, bit) => bit !== 2 || this.#globMatches(this.#rel(path)),
      included: () => new Set(),
      changed: (changes) => this.#changed(changes),
      log: (line) => this.#say(line),
      overflowed: () => this.#rescan("the watcher dropped changes"),
    });
    this.#rescan(undefined);
  }

  /** Settled when no walk and no batch of changes is under way (for a test). */
  async settled(): Promise<void> {
    for (;;) {
      if (this.#walking !== undefined) {
        await this.#walking.catch(() => undefined);
        continue;
      }
      const applying = this.#applying;
      await applying;
      if (this.#walking === undefined && this.#applying === applying) return;
    }
  }

  close(): void {
    this.#closed = true;
    this.#generation += 1;
    this.#watching?.close();
    this.#watching = undefined;
    clearTimeout(this.#backOff);
    clearTimeout(this.#republish);
    this.#backOff = undefined;
    this.#republish = undefined;
  }

  /** Walk the whole tree; `attempt` 1 is the one more after a walk threw. */
  #rescan(why: string | undefined, attempt = 0): void {
    if (this.#closed) return;
    if (why !== undefined)
      this.#say(`[files] ${this.#options.root} walked again: ${why}`);
    const generation = this.#generation;
    const walk = (async () => {
      const began = Date.now();
      let slow = false;
      let reading = false;
      const timer = setTimeout(() => {
        slow = true;
        const on = reading
          ? `still reading ${[...this.#reading][0] ?? this.#options.root}`
          : "still waiting for the walk or batch of changes before it";
        this.#say(
          `[files] ${this.#options.root}: a walk has taken more than ${seconds(began)} s, ${on}; ${String(this.#held.length + this.#heldDropped)} changes wait for it`,
        );
      }, this.#options.slowApplyMs ?? SLOW_APPLY_MS);
      timer.unref?.();
      try {
        await this.#walking?.catch(() => undefined);
        await this.#applying;
        if (generation !== this.#generation) return;
        reading = true;
        const found = new Map<string, Set<string>>(
          this.#kinds.map((kind) => [kind.key, new Set()]),
        );
        const budget = {
          left: this.#options.maxWalkEntries ?? MAX_WALK_ENTRIES,
        };
        await this.#walk(this.#options.root, found, budget, this.#reading);
        if (budget.left < 0)
          this.#say(
            `[files] ${this.#options.root} has more than ${String(this.#options.maxWalkEntries ?? MAX_WALK_ENTRIES)} entries outside the directories left out: the rest was not looked at, so a file kind there is not seen`,
          );
        if (generation !== this.#generation) return;
        for (const kind of this.#kinds) {
          kind.matches.clear();
          for (const path of found.get(kind.key) ?? []) kind.matches.add(path);
        }
      } finally {
        clearTimeout(timer);
        this.#reading.clear();
        if (slow)
          this.#say(
            `[files] ${this.#options.root}: the slow walk settled after ${seconds(began)} s`,
          );
      }
    })();
    this.#walking = walk;
    const done = () => {
      if (this.#walking !== walk) return;
      this.#walking = undefined;
      const dropped = this.#heldDropped;
      this.#heldDropped = 0;
      // On the chain in the same turn, so no batch seen later goes first.
      if (dropped === 0) this.#queue(this.#held.splice(0));
      else {
        this.#held = [];
        this.#rescan(
          `${String(dropped)} changes came during the walk, more than are held`,
        );
      }
    };
    void walk.then(done, (failure: unknown) => {
      done();
      if (attempt === 0 && !this.#closed) {
        this.#say(
          `[files] ${this.#options.root} could not be walked (${text(failure)}): walking it once more`,
        );
        if (this.#walking === undefined) this.#rescan(undefined, 1);
        return;
      }
      this.#say(
        `[files] ${this.#options.root} could not be walked again (${text(failure)}): its file kinds stay as they were till the next change`,
      );
    });
  }

  /** Walk `dir`, adding each matching file to `found`. */
  async #walk(
    dir: string,
    found: Map<string, Set<string>>,
    budget: { left: number },
    reading?: Set<string>,
  ): Promise<void> {
    if (this.#closed || budget.left < 0) return;
    let entries: Dirent[];
    reading?.add(dir);
    try {
      entries = await this.#fs.readdir(dir);
    } catch (failure) {
      if (codeOf(failure) !== "ENOENT" && codeOf(failure) !== "ENOTDIR")
        this.#say(`[files] ${dir} cannot be read: ${text(failure)}`);
      return;
    } finally {
      reading?.delete(dir);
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
          dirs.push(this.#walk(path, found, budget, reading));
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (this.#globMatches(this.#rel(path))) files.push(path);
      }
    }
    await limited(files, TESTS_AT_ONCE, async (path) => {
      reading?.add(path);
      try {
        for (const key of await this.#kindsOf(path))
          found.get(key)?.add(this.#rel(path));
      } finally {
        reading?.delete(path);
      }
    });
    await Promise.all(dirs);
  }

  #changed(changes: readonly WatchedChange[]): void {
    if (this.#walking !== undefined) {
      if (this.#heldDropped > 0) this.#heldDropped += changes.length;
      else if (this.#held.length + changes.length <= MAX_HELD_CHANGES)
        this.#held.push(...changes);
      else {
        this.#heldDropped = this.#held.length + changes.length;
        this.#held = [];
        this.#say(
          `[files] ${this.#options.root}: more than ${String(MAX_HELD_CHANGES)} changes came during a walk; they are dropped, and the tree is walked again after it`,
        );
      }
      return;
    }
    this.#queue(changes);
  }

  /**
   * Apply `changes` after every batch before them, then publish. Nothing
   * that goes wrong here rejects the chain: a batch not applied is said and
   * the tree walked again (later each time, while batches keep failing); a
   * publish that threw is said and tried once more a moment later.
   */
  #queue(changes: readonly WatchedChange[]): void {
    this.#onChain(async () => {
      try {
        await this.#timed(changes);
      } catch (failure: unknown) {
        this.#notApplied(failure);
        return;
      }
      this.#failedInARow = 0;
      this.#publishOrRetry();
    });
  }

  /** `step` after everything on the chain; what it throws is only said. */
  #onChain(step: () => Promise<void> | void): void {
    if (this.#closed) return;
    this.#applying = this.#applying.then(step).catch((failure: unknown) => {
      this.#say(
        `[files] ${this.#options.root}: a step went wrong: ${text(failure)}`,
      );
    });
  }

  /** A batch failed: walk again, at once the first time, later after that. */
  #notApplied(failure: unknown): void {
    this.#failedInARow += 1;
    const base = this.#options.retryMs ?? RETRY_MS;
    const wait =
      this.#failedInARow === 1
        ? 0
        : Math.min(base * 2 ** (this.#failedInARow - 2), MAX_BACK_OFF_MS);
    this.#say(
      `[files] ${this.#options.root}: changes not applied: ${text(failure)}${wait === 0 ? "" : `; failed ${String(this.#failedInARow)} times in a row, so walked again in ${String(wait)} ms`}`,
    );
    if (this.#closed) return;
    if (wait === 0) {
      this.#rescan("changes not applied");
      return;
    }
    if (this.#backOff !== undefined) return;
    this.#backOff = setTimeout(() => {
      this.#backOff = undefined;
      this.#rescan("changes not applied, after a wait");
    }, wait);
    this.#backOff.unref?.();
  }

  /**
   * Publish; one that throws is said, and tried once more after
   * `RETRY_MS` (that one, failing, waits for the next change).
   */
  #publishOrRetry(again = false): void {
    try {
      this.#publish();
    } catch (failure: unknown) {
      this.#published = undefined;
      this.#say(
        `[files] ${this.#options.root}: not published: ${text(failure)}${again ? "" : "; tried again in a moment"}`,
      );
      if (again || this.#closed || this.#republish !== undefined) return;
      this.#republish = setTimeout(() => {
        this.#republish = undefined;
        this.#onChain(() => this.#publishOrRetry(true));
      }, this.#options.retryMs ?? RETRY_MS);
      this.#republish.unref?.();
    }
  }

  /** `#apply`, said in the log when it runs past `SLOW_APPLY_MS`. */
  async #timed(changes: readonly WatchedChange[]): Promise<void> {
    const began = Date.now();
    let slow = false;
    const timer = setTimeout(() => {
      slow = true;
      const on = [...this.#examining][0] ?? "(between paths)";
      this.#say(
        `[files] ${this.#options.root}: a batch of changes has taken more than ${seconds(began)} s, still on ${on}; later changes wait for it`,
      );
    }, this.#options.slowApplyMs ?? SLOW_APPLY_MS);
    timer.unref?.();
    try {
      await this.#apply(changes);
    } finally {
      clearTimeout(timer);
      this.#examining.clear();
      if (slow)
        this.#say(
          `[files] ${this.#options.root}: the slow batch of changes settled after ${seconds(began)} s`,
        );
    }
  }

  /**
   * A line for the log; the log failing is not the tracker's failure. The
   * log shares its channel with what may just have failed, so the line then
   * goes to stderr.
   */
  #say(line: string): void {
    try {
      this.#options.log(line);
    } catch (failure: unknown) {
      try {
        console.error(`${line} (the log failed: ${text(failure)})`);
      } catch {
        // Nowhere left to say it.
      }
    }
  }

  async #apply(changes: readonly WatchedChange[]): Promise<void> {
    const generation = this.#generation;
    await limited(
      [...new Set(changes.map((one) => one.path))],
      TESTS_AT_ONCE,
      async (path) => {
        this.#examining.add(path);
        try {
          await this.#applyOne(path, generation);
        } finally {
          this.#examining.delete(path);
        }
      },
    );
  }

  /** One path of a batch: tested again, walked, or dropped. */
  async #applyOne(path: string, generation: number): Promise<void> {
    const rel = this.#rel(path);
    if (rel === "" || rel.startsWith("..") || this.#underExcluded(rel)) return;
    let stats;
    try {
      stats = await this.#fs.stat(path);
    } catch (failure) {
      if (codeOf(failure) !== "ENOENT" && codeOf(failure) !== "ENOTDIR")
        this.#say(`[files] ${path}: ${text(failure)}`);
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
            this.#say(`[files] ${path} cannot be tested: ${text(failure)}`);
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
  try {
    return failure instanceof Error ? failure.message : String(failure);
  } catch {
    return "(a failure that cannot be said)";
  }
}

/** Whole seconds since `began`. */
function seconds(began: number): string {
  return String(Math.round((Date.now() - began) / 1000));
}
