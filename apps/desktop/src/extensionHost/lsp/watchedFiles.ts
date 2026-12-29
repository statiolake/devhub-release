/**
 * The files one server asked to be told of
 * (`workspace/didChangeWatchedFiles`): the globs it registered, and its
 * subscription to the root's shared watcher (`rootWatcher.ts`) while it has
 * any.
 */

import { isRecord } from "../../model/record.js";
import { pathBelow, isWithin } from "../../model/pathWithin.js";
import { sep } from "node:path";
import { WatchKind } from "vscode-languageserver-protocol/node";
import { uriToPath } from "./convert.js";
import { globOf, type Glob } from "./glob.js";
import {
  EXCLUDED,
  watchRoot,
  type RootSubscriber,
  type RootSubscription,
} from "./rootWatcher.js";
import { isGlob } from "../../model/languageServerTable.js";

/** What a registration that names no kind is for. */
const EVERY_KIND = WatchKind.Create | WatchKind.Change | WatchKind.Delete;

export class WatchedFiles {
  readonly #root: string;
  readonly #ports: Pick<RootSubscriber, "changed" | "log" | "unfollowed">;
  /** By registration id. */
  readonly #watchers = new Map<string, readonly WatchPattern[]>();
  /** Its subscription to the root's shared watcher (`rootWatcher.ts`). */
  #watching: RootSubscription | undefined;

  /** `root` as the server names it; `ports` hear what changed there. */
  constructor(
    root: string,
    ports: Pick<RootSubscriber, "changed" | "log" | "unfollowed">,
  ) {
    this.#root = root;
    this.#ports = ports;
  }

  /**
   * `workspace/didChangeWatchedFiles`: the root's watcher where the host runs
   * (in a container, the bind mount's view, so a machine change is seen
   * through it), shared with the root's other servers and leaving out heavy
   * directories its patterns do not name (`rootWatcher.ts`); the changes its
   * globs match are sent in batches.
   */
  register(id: string, options: unknown): void {
    const watchers =
      isRecord(options) && Array.isArray(options["watchers"])
        ? options["watchers"]
        : [];
    const patterns: WatchPattern[] = [];
    for (const one of watchers) {
      if (!isRecord(one)) continue;
      const glob = one["globPattern"];
      const kind = typeof one["kind"] === "number" ? one["kind"] : EVERY_KIND;
      if (typeof glob === "string")
        patterns.push(watchPattern(glob, undefined, kind));
      else if (isRecord(glob) && typeof glob["pattern"] === "string") {
        const baseUri = glob["baseUri"];
        const base =
          typeof baseUri === "string"
            ? uriToPath(baseUri)
            : isRecord(baseUri) && typeof baseUri["uri"] === "string"
              ? uriToPath(baseUri["uri"])
              : undefined;
        patterns.push(watchPattern(glob["pattern"], base, kind));
      }
    }
    this.#watchers.set(id, patterns);
    if (this.#watching !== undefined) {
      this.#watching.refresh();
      return;
    }
    this.#watching = watchRoot(this.#root, {
      matches: (path, bit) =>
        [...this.#watchers.values()].some((list) =>
          list.some((pattern) =>
            matchesPattern(pattern, this.#root, path, bit),
          ),
        ),
      included: () => {
        const names = new Set<string>();
        for (const list of this.#watchers.values())
          for (const pattern of list)
            for (const name of pattern.named) names.add(name);
        return names;
      },
      changed: this.#ports.changed,
      log: this.#ports.log,
      unfollowed: this.#ports.unfollowed,
    });
  }

  /** The server took a registration back: with none left, nothing is watched. */
  unregister(id: string): void {
    if (this.#watchers.delete(id) && this.#watchers.size === 0) this.stop();
  }

  /** The process that asked is over: what it registered goes with it. */
  stop(): void {
    if (this.#watching !== undefined) this.#ports.unfollowed(undefined);
    this.#watching?.close();
    this.#watching = undefined;
    this.#watchers.clear();
  }
}

/** A registration's pattern, with what is cheap to test before its glob. */
function watchPattern(
  glob: string,
  base: string | undefined,
  kind: number,
): WatchPattern {
  // The glob's leading segments with no wildcard: a path not under them
  // (relative to its base) cannot match.
  const segments = glob.split("/");
  const literal: string[] = [];
  for (const segment of segments.slice(0, -1)) {
    if (isGlob(segment)) break;
    literal.push(segment);
  }
  // The directories left out by default that it asks for by name.
  const named = new Set(
    [...(base?.split(sep) ?? []), ...segments].filter((name) =>
      EXCLUDED.has(name),
    ),
  );
  return {
    base,
    prefix: literal.join("/"),
    glob: globOf(glob),
    kind,
    named,
  };
}

/** Whether a change of `path` of kind `bit` is one `pattern` registered for. */
export function matchesPattern(
  pattern: WatchPattern,
  root: string,
  path: string,
  bit: number,
): boolean {
  if ((pattern.kind & bit) === 0) return false;
  const base = pattern.base ?? root;
  const rel = pathBelow(path, base);
  if (rel === undefined) return pattern.glob.test(path);
  if (pattern.prefix !== "" && !isWithin(rel, pattern.prefix))
    return pattern.glob.test(path);
  return pattern.glob.test(rel) || pattern.glob.test(path);
}

export interface WatchPattern {
  readonly base: string | undefined;
  /** The glob's leading literal directories, `/`-joined; `""`: none. */
  readonly prefix: string;
  readonly glob: Glob;
  /** LSP's `WatchKind` bits. */
  readonly kind: number;
  /** The names of `EXCLUDED` it asks for by name. */
  readonly named: ReadonlySet<string>;
}
