/**
 * The files one server asked to be told of (`workspace/didChangeWatchedFiles`):
 * the globs it registered, on the root's shared watcher (`rootWatcher.ts`)
 * while it has any.
 */

import { asRecord, isRecord, listIn } from "../../model/record.js";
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
  #watching: RootSubscription | undefined;

  /** `root` is as the server names it. */
  constructor(
    root: string,
    ports: Pick<RootSubscriber, "changed" | "log" | "unfollowed">,
  ) {
    this.#root = root;
    this.#ports = ports;
  }

  register(id: string, options: unknown): void {
    const patterns: WatchPattern[] = [];
    for (const one of listIn(asRecord(options)?.["watchers"])) {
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

  unregister(id: string): void {
    if (this.#watchers.delete(id) && this.#watchers.size === 0) this.stop();
  }

  /** The server's process is over, and its registrations with it. */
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
  // A path not under them (relative to its base) cannot match.
  const segments = glob.split("/");
  const literal: string[] = [];
  for (const segment of segments.slice(0, -1)) {
    if (isGlob(segment)) break;
    literal.push(segment);
  }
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
  readonly kind: number;
  /** The names of `EXCLUDED` it asks for by name. */
  readonly named: ReadonlySet<string>;
}
