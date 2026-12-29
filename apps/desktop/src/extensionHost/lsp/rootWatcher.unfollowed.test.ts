/** What a root watcher does of a directory it cannot watch, and of a root that is replaced. */

import { hushed } from "../../model/console.testKit.js";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lookAtFollowed,
  type WatchFolder,
} from "../../main/runtime/followedFolder.js";
import {
  rootWatcherOf,
  watchRoot,
  type RootSubscriber,
  type WatchedChange,
} from "./rootWatcher.js";

/** The folders the system has no watch left for. */
const refused = new Set<string>();
/** What each folder's watch is told when it ends. */
const ended = new Map<string, WatchFolder["ended"]>();

vi.mock("../../main/runtime/followedFolder.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../main/runtime/followedFolder.js")
    >();
  return {
    ...real,
    watchFolder: (asked: WatchFolder) => {
      if (refused.has(asked.folder))
        throw Object.assign(
          new Error("ENOSPC: System limit for number of file watchers reached"),
          { code: "ENOSPC" },
        );
      ended.set(asked.folder, asked.ended);
      return real.watchFolder(asked);
    },
  };
});

let root: string;
let close: (() => void) | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "devhub-unfollowed-")));
  hushed("error");
});
afterEach(() => {
  close?.();
  close = undefined;
  refused.clear();
  ended.clear();
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const until = (what: () => void) => vi.waitFor(what, { timeout: 10_000 });

/**
 * Until the system has told of everything done under `root` so far: FSEvents
 * (macOS) hands a watch what was written shortly before it began, too.
 */
async function settled() {
  const told = new Set<string | null>();
  const watcher = watch(root, { recursive: true }, (_event, name) =>
    told.add(name),
  );
  try {
    await until(() => {
      writeFileSync(join(root, "settled"), "");
      expect(told).toContain("settled");
    });
  } finally {
    watcher.close();
  }
}

async function watched(at: string, mode: "tree" | "native") {
  const seen: WatchedChange[] = [];
  const said: (string | undefined)[] = [];
  const subscriber: RootSubscriber = {
    matches: (path) => path.endsWith(".ts"),
    included: () => new Set(),
    changed: (changes) => seen.push(...changes),
    log: () => undefined,
    unfollowed: (words) => said.push(words),
  };
  await settled();
  close = watchRoot(at, subscriber, { mode }).close;
  await rootWatcherOf(at)!.ready;
  return { seen, said };
}

it("tells what is in a directory made after the watch of the one it is in ended, and nothing of those that were there", async () => {
  const src = join(root, "src");
  mkdirSync(join(src, "old"), { recursive: true });
  writeFileSync(join(src, "old", "was.ts"), "x");
  const { seen } = await watched(root, "tree");
  ended.get(src)!(new Error("EIO: i/o error, watch"));
  mkdirSync(join(src, "made"));
  writeFileSync(join(src, "made", "in.ts"), "x");
  await until(() =>
    expect(seen).toContainEqual({ path: join(src, "made", "in.ts"), type: 1 }),
  );
  expect(seen).toHaveLength(1);
}, 30_000);

for (const mode of ["tree", "native"] as const)
  describe(`a root watcher (${mode})`, () => {
    it("tells what changes in a directory it cannot watch, says so, and says when it can", async () => {
      const src = join(root, "src");
      mkdirSync(src);
      writeFileSync(join(src, "old.ts"), "x");
      writeFileSync(join(src, "gone.ts"), "x");
      refused.add(mode === "tree" ? src : root);
      const { seen, said } = await watched(root, mode);
      writeFileSync(join(src, "old.ts"), "longer");
      writeFileSync(join(src, "new.ts"), "x");
      rmSync(join(src, "gone.ts"));
      await until(() => {
        expect(seen).toEqual(
          expect.arrayContaining([
            { path: join(src, "old.ts"), type: 2 },
            { path: join(src, "new.ts"), type: 1 },
            { path: join(src, "gone.ts"), type: 3 },
          ]),
        );
      });
      // Each once: the next tries find nothing new.
      await until(() => expect(said).toHaveLength(1));
      expect(seen).toHaveLength(3);
      expect(said[0]).toContain(mode === "tree" ? src : root);
      expect(said[0]).toContain("言語サーバー");
      expect(said[0]).toContain("上限に達しています");
      expect(said[0]).not.toContain("ENOSPC");
      refused.clear();
      await until(() => expect(said.at(-1)).toBeUndefined());
      writeFileSync(join(src, "after.ts"), "x");
      await until(() =>
        expect(seen.map((change) => change.path)).toContain(
          join(src, "after.ts"),
        ),
      );
    }, 30_000);

    it("tells what is in a directory made where it cannot watch", async () => {
      refused.add(root);
      const { seen } = await watched(root, mode);
      mkdirSync(join(root, "made"));
      writeFileSync(join(root, "made", "in.ts"), "x");
      await until(() =>
        expect(seen).toContainEqual({
          path: join(root, "made", "in.ts"),
          type: 1,
        }),
      );
    }, 30_000);

    it("is on the root made anew in its place, its files said as created", async () => {
      const at = join(root, "w");
      mkdirSync(join(at, "src"), { recursive: true });
      const { seen, said } = await watched(at, mode);
      renameSync(at, join(root, "old"));
      mkdirSync(join(at, "src"), { recursive: true });
      writeFileSync(join(at, "src", "missed.ts"), "x");
      // Where the platform says nothing of it, the next look finds it.
      await lookAtFollowed();
      await until(() =>
        expect(seen).toContainEqual({
          path: join(at, "src", "missed.ts"),
          type: 1,
        }),
      );
      writeFileSync(join(at, "src", "after.ts"), "x");
      await until(() =>
        expect(seen.map((change) => change.path)).toContain(
          join(at, "src", "after.ts"),
        ),
      );
      expect(said).toEqual([]);
    }, 30_000);
  });
