/**
 * The shared root watcher on a real directory, in both of its modes: one
 * watcher per root whatever the number of servers, heavy directories left out
 * unless a pattern names them, a new directory's files said as created, a
 * delete said as such, and each server handed only what its patterns match.
 */

import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  rootWatcherOf,
  watchRoot,
  type RootSubscriber,
  type WatchedChange,
} from "./rootWatcher.js";
import { matchesPattern, type WatchPattern } from "./watchedFiles.js";
import { globOf } from "./glob.js";

const roots: string[] = [];
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function tree(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "devhub-watch-")));
  roots.push(root);
  mkdirSync(join(root, "src", "deep"), { recursive: true });
  mkdirSync(join(root, "node_modules", "pkg", "lib"), { recursive: true });
  mkdirSync(join(root, ".git", "objects"), { recursive: true });
  mkdirSync(join(root, "target", "debug"), { recursive: true });
  writeFileSync(join(root, "src", "old.ts"), "x");
  return root;
}

/**
 * The kind a change to a file that is there is said as. FSEvents (macOS,
 * whose per-directory watch the tree mode uses there too) marks a write to a
 * file made a moment before, even before the watch began, as a create
 * (`rename`): one that is there is then said as created, which a server
 * reads again as it would a change. Elsewhere it is a change.
 */
const CHANGED: unknown =
  process.platform === "darwin" ? expect.toBeOneOf([1, 2]) : 2;

/** FSEvents (macOS) is late on a busy machine. */
const until = (what: () => void) => vi.waitFor(what, { timeout: 10_000 });

/** A server that wants every file whose name ends with `suffix`. */
function server(suffix: string, named: readonly string[] = []) {
  const seen: WatchedChange[] = [];
  const logs: string[] = [];
  const subscriber: RootSubscriber = {
    matches: (path) => path.endsWith(suffix),
    included: () => new Set(named),
    changed: (changes) => seen.push(...changes),
    log: (line) => logs.push(line),
    unfollowed: () => undefined,
  };
  return { seen, logs, subscriber };
}

for (const mode of ["tree", "native"] as const) {
  describe(`the root watcher (${mode})`, () => {
    it("is one watcher for every server of a root, closed with the last", async () => {
      const root = tree();
      const a = server(".ts");
      const b = server(".rs");
      const one = watchRoot(root, a.subscriber, { mode });
      const two = watchRoot(root, b.subscriber, { mode });
      const watcher = rootWatcherOf(root)!;
      await watcher.ready;
      expect(watcher.subscribers).toBe(2);
      if (mode === "tree") {
        // The root, src and src/deep: nothing under node_modules, .git or target.
        expect(watcher.watched).toBe(3);
      } else expect(watcher.watched).toBe(1);
      writeFileSync(join(root, "src", "a.ts"), "x");
      writeFileSync(join(root, "src", "deep", "b.rs"), "x");
      await until(() => {
        expect(a.seen).toContainEqual({
          path: join(root, "src", "a.ts"),
          type: 1,
        });
        expect(b.seen).toContainEqual({
          path: join(root, "src", "deep", "b.rs"),
          type: 1,
        });
      });
      // Each server only what its patterns match.
      expect(a.seen.every((change) => change.path.endsWith(".ts"))).toBe(true);
      one.close();
      expect(rootWatcherOf(root)).toBe(watcher);
      two.close();
      expect(rootWatcherOf(root)).toBeUndefined();
      expect(watcher.watched).toBe(0);
    }, 30_000);

    it("leaves heavy directories out, unless a pattern names one", async () => {
      const root = tree();
      const plain = server(".js");
      closers.push(watchRoot(root, plain.subscriber, { mode }).close);
      await rootWatcherOf(root)!.ready;
      writeFileSync(join(root, "node_modules", "pkg", "lib", "x.js"), "x");
      writeFileSync(join(root, "target", "debug", "y.js"), "x");
      writeFileSync(join(root, "src", "z.js"), "x");
      await until(() =>
        expect(plain.seen.map((change) => change.path)).toContain(
          join(root, "src", "z.js"),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(plain.seen.map((change) => change.path)).toEqual([
        join(root, "src", "z.js"),
      ]);
      // A server whose pattern names node_modules has it watched.
      const named = server(".json", ["node_modules"]);
      closers.push(watchRoot(root, named.subscriber, { mode }).close);
      await rootWatcherOf(root)!.ready;
      writeFileSync(join(root, "node_modules", "pkg", "package.json"), "{}");
      await until(() =>
        expect(named.seen).toContainEqual({
          path: join(root, "node_modules", "pkg", "package.json"),
          type: 1,
        }),
      );
    }, 30_000);

    it("says a new directory's files as created, a change as changed and a delete as deleted", async () => {
      const root = tree();
      const ts = server(".ts");
      closers.push(watchRoot(root, ts.subscriber, { mode }).close);
      await rootWatcherOf(root)!.ready;
      const fresh = join(root, "src", "fresh");
      mkdirSync(join(fresh, "inner"), { recursive: true });
      writeFileSync(join(fresh, "inner", "n.ts"), "x");
      await until(() =>
        expect(ts.seen).toContainEqual({
          path: join(fresh, "inner", "n.ts"),
          type: 1,
        }),
      );
      // Then watched: a later change inside it is seen.
      await new Promise((resolve) => setTimeout(resolve, 200));
      let before = ts.seen.length;
      writeFileSync(join(fresh, "inner", "n.ts"), "y");
      if (mode === "tree")
        await until(() =>
          expect(ts.seen.slice(before)).toContainEqual({
            path: join(fresh, "inner", "n.ts"),
            type: CHANGED,
          }),
        );
      // A file from before the watch, changed. (FSEvents may coalesce a
      // fresh file's creation into its change, so the kind of a change to
      // one just made is the platform's to say.)
      before = ts.seen.length;
      writeFileSync(join(root, "src", "old.ts"), "y");
      await until(() =>
        expect(ts.seen.slice(before)).toContainEqual({
          path: join(root, "src", "old.ts"),
          type: CHANGED,
        }),
      );
      rmSync(join(fresh, "inner", "n.ts"));
      await until(() =>
        expect(ts.seen).toContainEqual({
          path: join(fresh, "inner", "n.ts"),
          type: 3,
        }),
      );
    }, 30_000);
  });
}

describe("a registration's pattern", () => {
  const pattern = (glob: string, prefix = "", base?: string): WatchPattern => ({
    base,
    prefix,
    glob: globOf(glob),
    kind: 7,
    named: new Set(),
  });

  it("matches relative to its base or the root, and by its literal prefix first", () => {
    expect(matchesPattern(pattern("**/*.rs"), "/w", "/w/src/a.rs", 1)).toBe(
      true,
    );
    expect(
      matchesPattern(
        pattern("crates/**/*.rs", "crates"),
        "/w",
        "/w/src/a.rs",
        1,
      ),
    ).toBe(false);
    expect(
      matchesPattern(
        pattern("crates/**/*.rs", "crates"),
        "/w",
        "/w/crates/x/a.rs",
        1,
      ),
    ).toBe(true);
    expect(
      matchesPattern(
        pattern("*.toml", "", "/w/sub"),
        "/w",
        "/w/sub/Cargo.toml",
        4,
      ),
    ).toBe(true);
    // The kind is honoured: a create-only pattern ignores a delete.
    expect(
      matchesPattern({ ...pattern("**/*.rs"), kind: 1 }, "/w", "/w/a.rs", 4),
    ).toBe(false);
  });
});
