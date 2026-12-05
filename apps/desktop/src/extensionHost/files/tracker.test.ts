import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileKindWire, HostFilesWire } from "../../ipc/extensionFiles.js";
import type { RootSubscriber, WatchedChange } from "../lsp/rootWatcher.js";
import {
  FileKindTracker,
  MAX_HELD_CHANGES,
  type TrackerFs,
} from "./tracker.js";

const OPENAPI: FileKindWire = {
  repository: "o/swagger",
  kind: "openapi",
  glob: ["**/*.yaml", "**/*.yml", "**/*.json"],
  keys: ["openapi", "swagger"],
};
const DOCKERFILE: FileKindWire = {
  repository: "o/docker",
  kind: "dockerfile",
  glob: ["**/Dockerfile"],
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "file-kinds-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) write(root, path, text);
  return root;
}

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A tracker on `root` with a watcher the test drives. */
function track(
  root: string,
  kinds: readonly FileKindWire[],
  options: {
    maxWalkEntries?: number;
    fs?: TrackerFs;
    slowApplyMs?: number;
    retryMs?: number;
  } = {},
) {
  const published: HostFilesWire[] = [];
  let failing = 0;
  const logs: string[] = [];
  let subscriber: RootSubscriber | undefined;
  let closed = false;
  const tracker = new FileKindTracker({
    root,
    publish: (state) => {
      if (failing > 0) {
        failing -= 1;
        throw new Error("the window went away");
      }
      published.push(state);
    },
    log: (line) => logs.push(line),
    watch: (_root, one) => {
      subscriber = one;
      return { close: () => (closed = true) };
    },
    ...options,
  });
  tracker.configure(kinds);
  const last = () => published.at(-1);
  const paths = (kind: string) =>
    last()?.kinds.find((one) => one.kind === kind)?.paths;
  return {
    tracker,
    published,
    logs,
    last,
    paths,
    watcher: () => subscriber!,
    closed: () => closed,
    /** The next publish throws. */
    failNextPublish: () => {
      failing += 1;
    },
    /** The watcher's batch, without waiting for it. */
    send(...changes: [string, WatchedChange["type"]][]): void {
      subscriber!.changed(
        changes.map(([path, type]) => ({ path: join(root, path), type })),
      );
    },
    /** The watcher's batch, and the tracker settled after it. */
    async change(...changes: [string, WatchedChange["type"]][]): Promise<void> {
      this.send(...changes);
      await tracker.settled();
    },
  };
}

describe("the file-kind tracker", () => {
  it("walks once and publishes each kind's matches, pruning the directories left out", async () => {
    const root = tree({
      "api/openapi.yaml": "openapi: 3.1.0\n",
      "api/v2.json": '{"swagger":"2.0"}',
      "config.yaml": "name: x\n",
      "node_modules/pkg/openapi.yaml": "openapi: 3.0.0\n",
      "dist/openapi.yaml": "openapi: 3.0.0\n",
      "docker/Dockerfile": "FROM x\n",
    });
    const t = track(root, [OPENAPI, DOCKERFILE]);
    await t.tracker.settled();
    expect(t.published).toHaveLength(1);
    expect(t.last()).toEqual({
      kinds: [
        {
          repository: "o/swagger",
          kind: "openapi",
          count: 2,
          paths: ["api/openapi.yaml", "api/v2.json"],
        },
        {
          repository: "o/docker",
          kind: "dockerfile",
          count: 1,
          paths: ["docker/Dockerfile"],
        },
      ],
    });
  });

  it("follows a file created, changed so it no longer matches, and deleted", async () => {
    const root = tree({ "readme.md": "x" });
    const t = track(root, [OPENAPI]);
    await t.tracker.settled();
    expect(t.paths("openapi")).toEqual([]);
    write(root, "spec.yaml", "openapi: 3.0.0\n");
    await t.change(["spec.yaml", 1]);
    expect(t.paths("openapi")).toEqual(["spec.yaml"]);
    write(root, "spec.yaml", "name: not a spec\n");
    await t.change(["spec.yaml", 2]);
    expect(t.paths("openapi")).toEqual([]);
    write(root, "spec.yaml", "openapi: 3.0.0\n");
    await t.change(["spec.yaml", 2]);
    rmSync(join(root, "spec.yaml"));
    await t.change(["spec.yaml", 3]);
    expect(t.paths("openapi")).toEqual([]);
    // Published only when the state moved.
    expect(t.published.map((one) => one.kinds[0]!.count)).toEqual([
      0, 1, 0, 1, 0,
    ]);
  });

  it("walks a directory created in one event (macOS's native watch) and drops one deleted", async () => {
    const root = tree({
      "specs/a.yaml": "openapi: 3.0.0\n",
      "specs/deep/b.json": '{"openapi":"3.1.0"}',
    });
    const t = track(root, [OPENAPI]);
    await t.tracker.settled();
    expect(t.paths("openapi")).toEqual(["specs/a.yaml", "specs/deep/b.json"]);
    renameSync(join(root, "specs"), join(root, "api"));
    await t.change(["specs", 3], ["api", 1]);
    expect(t.paths("openapi")).toEqual(["api/a.yaml", "api/deep/b.json"]);
    rmSync(join(root, "api"), { recursive: true });
    await t.change(["api", 3]);
    expect(t.paths("openapi")).toEqual([]);
  });

  it("asks the watcher for every create and delete, and for changes its globs match", async () => {
    const root = tree({});
    const t = track(root, [OPENAPI]);
    await t.tracker.settled();
    const w = t.watcher();
    expect(w.matches(join(root, "src/main.rs"), 1)).toBe(true);
    expect(w.matches(join(root, "src/main.rs"), 4)).toBe(true);
    expect(w.matches(join(root, "src/main.rs"), 2)).toBe(false);
    expect(w.matches(join(root, "api/x.yaml"), 2)).toBe(true);
  });

  it("walks again when the watcher dropped changes", async () => {
    const root = tree({});
    const t = track(root, [OPENAPI]);
    await t.tracker.settled();
    write(root, "x/openapi.json", '{"openapi":"3.0.0"}');
    t.watcher().overflowed?.();
    await t.tracker.settled();
    expect(t.paths("openapi")).toEqual(["x/openapi.json"]);
    expect(
      t.logs.some((line) => line.includes("the watcher dropped changes")),
    ).toBe(true);
  });

  it("holds the changes seen during a walk and applies them after it", async () => {
    const root = tree({ "a.yaml": "openapi: 3.0.0\n" });
    const t = track(root, [OPENAPI]);
    // Still walking: a file deleted now is applied after the walk.
    rmSync(join(root, "a.yaml"));
    t.watcher().changed([{ path: join(root, "a.yaml"), type: 3 }]);
    await t.tracker.settled();
    expect(t.paths("openapi")).toEqual([]);
  });

  it("does not test a file larger than the bound", async () => {
    const root = tree({
      "big.json": `{"openapi":"3.0.0","x":"${"y".repeat(4 * 1024 * 1024)}"}`,
    });
    const t = track(root, [OPENAPI]);
    await t.tracker.settled();
    expect(t.paths("openapi")).toEqual([]);
  });

  it("says a walk past its ceiling", async () => {
    const root = tree({
      "a.yaml": "openapi: 3.0.0\n",
      "b.txt": "",
      "c.txt": "",
    });
    const t = track(root, [OPENAPI], { maxWalkEntries: 2 });
    await t.tracker.settled();
    expect(t.logs.some((line) => line.includes("more than 2 entries"))).toBe(
      true,
    );
  });

  it("is configured again: kinds gone are not published, and none stops the watch", async () => {
    const root = tree({ "a.yaml": "openapi: 3.0.0\n", Dockerfile: "FROM x\n" });
    const t = track(root, [OPENAPI]);
    await t.tracker.settled();
    t.tracker.configure([DOCKERFILE]);
    await t.tracker.settled();
    expect(t.last()?.kinds.map((one) => [one.kind, one.count])).toEqual([
      ["dockerfile", 1],
    ]);
    t.tracker.configure([]);
    expect(t.last()).toEqual({ kinds: [] });
    expect(t.closed()).toBe(true);
  });

  it("is settled only once a batch of changes has been applied", async () => {
    const root = tree({});
    const fs = heldStats(join(root, "Dockerfile"));
    const t = track(root, [DOCKERFILE], { fs: fs.fs });
    await t.tracker.settled();
    write(root, "Dockerfile", "FROM x\n");
    t.send(["Dockerfile", 1]);
    let settled = false;
    const settling = t.tracker.settled().then(() => {
      settled = true;
    });
    await fs.asked(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    fs.release(0, "file");
    await settling;
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
  });

  it("ends in the newer state when an older batch's answer comes back last", async () => {
    const root = tree({});
    const fs = heldStats(join(root, "Dockerfile"));
    const t = track(root, [DOCKERFILE], { fs: fs.fs });
    await t.tracker.settled();
    // Created, then deleted: the deletion's answer comes back first.
    t.send(["Dockerfile", 1]);
    t.send(["Dockerfile", 3]);
    fs.release(1, "gone");
    await fs.asked(1);
    fs.release(0, "file");
    await t.tracker.settled();
    // Every answer is in: a late one would have landed by now.
    await new Promise((resolve) => setImmediate(resolve));
    expect(t.paths("dockerfile")).toEqual([]);
    // Applied in order: created, then deleted.
    expect(t.published.map((one) => one.kinds[0]!.count)).toEqual([0, 1, 0]);
  });

  it("keeps applying and walking after a publish that threw", async () => {
    const root = tree({});
    const t = track(root, [DOCKERFILE]);
    await t.tracker.settled();
    t.failNextPublish();
    write(root, "Dockerfile", "FROM x\n");
    await t.change(["Dockerfile", 1]);
    expect(t.logs.some((line) => line.includes("not published"))).toBe(true);
    // A walk after it still finishes, and says what the throw did not.
    t.watcher().overflowed?.();
    await t.tracker.settled();
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
    // And a later batch is applied.
    write(root, "app/Dockerfile", "FROM x\n");
    await t.change(["app/Dockerfile", 1]);
    expect(t.paths("dockerfile")).toEqual(["Dockerfile", "app/Dockerfile"]);
  });

  it("walks again when a batch could not be applied", async () => {
    const root = tree({});
    const path = join(root, "Dockerfile");
    const fs: TrackerFs = {
      readdir: (dir) => readdir(dir, { withFileTypes: true }),
      stat: async (one) => {
        if (one !== path) return stat(one);
        return {
          isFile: () => true,
          isDirectory: () => {
            throw new Error("the mount went away");
          },
          size: 7,
        };
      },
      readHead: () => Promise.resolve(""),
    };
    const t = track(root, [DOCKERFILE], { fs });
    await t.tracker.settled();
    write(root, "Dockerfile", "FROM x\n");
    await t.change(["Dockerfile", 1]);
    expect(
      t.logs.some((line) => line.includes("changes not applied: the mount")),
    ).toBe(true);
    expect(
      t.logs.some((line) => line.includes("walked again: changes not applied")),
    ).toBe(true);
    // The walk found it all the same.
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
  });

  it("walks again on a batch not applied even when the log throws", async () => {
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const root = tree({});
    const path = join(root, "Dockerfile");
    const published: HostFilesWire[] = [];
    let subscriber: RootSubscriber | undefined;
    const tracker = new FileKindTracker({
      root,
      publish: (state) => published.push(state),
      log: () => {
        throw new Error("the log is gone");
      },
      watch: (_root, one) => {
        subscriber = one;
        return { close: () => undefined };
      },
      fs: {
        readdir: (dir) => readdir(dir, { withFileTypes: true }),
        stat: async (one) => {
          if (one !== path) return stat(one);
          return {
            isFile: () => true,
            isDirectory: () => {
              throw new Error("the mount went away");
            },
            size: 7,
          };
        },
        readHead: () => Promise.resolve(""),
      },
    });
    tracker.configure([DOCKERFILE]);
    await tracker.settled();
    write(root, "Dockerfile", "FROM x\n");
    subscriber!.changed([{ path, type: 1 }]);
    await tracker.settled();
    expect(published.at(-1)?.kinds[0]?.paths).toEqual(["Dockerfile"]);
    // Said on stderr instead.
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining("changes not applied: the mount went away"),
    );
    errors.mockRestore();
  });

  it("says a batch that runs long, and the path it is on", async () => {
    const root = tree({});
    const fs = heldStats(join(root, "Dockerfile"));
    const t = track(root, [DOCKERFILE], { fs: fs.fs, slowApplyMs: 20 });
    await t.tracker.settled();
    t.send(["Dockerfile", 1]);
    await vi.waitFor(() => {
      expect(
        t.logs.filter((line) => line.includes("a batch of changes has taken")),
      ).toEqual([expect.stringContaining(join(root, "Dockerfile"))]);
    });
    fs.release(0, "file");
    await t.tracker.settled();
    expect(
      t.logs.some((line) => line.includes("slow batch of changes settled")),
    ).toBe(true);
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
  });

  it("takes no changes once closed", async () => {
    const root = tree({});
    const fs = heldStats(join(root, "Dockerfile"));
    const t = track(root, [DOCKERFILE], { fs: fs.fs });
    await t.tracker.settled();
    t.tracker.close();
    t.send(["Dockerfile", 1]);
    await t.tracker.settled();
    await new Promise((resolve) => setImmediate(resolve));
    // Not even looked at.
    expect(fs.count()).toBe(0);
  });

  it("says a walk that is stuck, the directory it reads, and the changes waiting", async () => {
    const root = tree({ "sub/x.txt": "" });
    const sub = join(root, "sub");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fs: TrackerFs = {
      // Read at once (no real I/O to race the timer): only sub is held.
      readdir: async (dir) => {
        if (dir === sub) await held;
        return readdirSync(dir, { withFileTypes: true });
      },
      stat: (one) => stat(one),
      readHead: () => Promise.resolve(""),
    };
    const t = track(root, [DOCKERFILE], { fs, slowApplyMs: 20 });
    write(root, "Dockerfile", "FROM x\n");
    t.send(["Dockerfile", 1]);
    await vi.waitFor(() => {
      expect(
        t.logs.filter((line) => line.includes("a walk has taken more than")),
      ).toEqual([
        expect.stringContaining(`still reading ${sub}; 1 changes wait`),
      ]);
    });
    release();
    await t.tracker.settled();
    expect(t.logs.some((line) => line.includes("the slow walk settled"))).toBe(
      true,
    );
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
  });

  it("says a walk that waits behind a stuck batch of changes", async () => {
    const root = tree({});
    const fs = heldStats(join(root, "Dockerfile"));
    const t = track(root, [DOCKERFILE], { fs: fs.fs, slowApplyMs: 20 });
    await t.tracker.settled();
    t.send(["Dockerfile", 1]);
    await fs.asked(1);
    // A walk asked for now waits for the batch, which is stuck.
    t.watcher().overflowed?.();
    t.send(["Dockerfile", 2]);
    await vi.waitFor(() => {
      expect(
        t.logs.filter((line) => line.includes("a walk has taken more than")),
      ).toEqual([
        expect.stringContaining(
          "still waiting for the walk or batch of changes before it; 1 changes wait",
        ),
      ]);
    });
    fs.release(0, "gone");
    fs.release(1, "gone");
    await t.tracker.settled();
    expect(t.logs.some((line) => line.includes("the slow walk settled"))).toBe(
      true,
    );
  });

  it("drops changes past the bound during a walk, and walks again after it", async () => {
    const root = tree({ "sub/x.txt": "" });
    const sub = join(root, "sub");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let walks = 0;
    const fs: TrackerFs = {
      readdir: async (dir) => {
        if (dir === root) walks += 1;
        if (dir === sub && walks === 1) await held;
        return readdir(dir, { withFileTypes: true });
      },
      stat: (one) => stat(one),
      readHead: () => Promise.resolve(""),
    };
    const t = track(root, [DOCKERFILE], { fs });
    await vi.waitFor(() => {
      expect(walks).toBe(1);
    });
    // Created after the walk read the root: only another walk sees it.
    write(root, "Dockerfile", "FROM x\n");
    t.watcher().changed(
      Array.from({ length: MAX_HELD_CHANGES + 1 }, () => ({
        path: join(root, "Dockerfile"),
        type: 2 as const,
      })),
    );
    release();
    await t.tracker.settled();
    expect(
      t.logs.some((line) =>
        line.includes(`more than ${String(MAX_HELD_CHANGES)} changes came`),
      ),
    ).toBe(true);
    expect(
      t.logs.some((line) =>
        line.includes(`walked again: ${String(MAX_HELD_CHANGES + 1)} changes`),
      ),
    ).toBe(true);
    expect(walks).toBe(2);
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
  });

  it("walks once more after a walk that threw, and then only says it", async () => {
    const root = tree({ Dockerfile: "FROM x\n" });
    let throwing = 1;
    const fs: TrackerFs = {
      readdir: async (dir) => {
        const entries = await readdir(dir, { withFileTypes: true });
        if (throwing === 0) return entries;
        throwing -= 1;
        return entries.map((entry) =>
          Object.assign(Object.create(entry) as typeof entry, {
            isDirectory: () => {
              throw new Error("the entry went away");
            },
          }),
        );
      },
      stat: (one) => stat(one),
      readHead: () => Promise.resolve(""),
    };
    const t = track(root, [DOCKERFILE], { fs });
    await t.tracker.settled();
    expect(
      t.logs.some((line) =>
        line.includes(
          "could not be walked (the entry went away): walking it once more",
        ),
      ),
    ).toBe(true);
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
    // Throwing twice in a row: said, and settled all the same.
    throwing = 2;
    t.watcher().overflowed?.();
    await t.tracker.settled();
    expect(
      t.logs.some((line) => line.includes("could not be walked again")),
    ).toBe(true);
  });

  it("publishes once more a moment after a publish that threw", async () => {
    const root = tree({});
    const t = track(root, [DOCKERFILE], { retryMs: 10 });
    await t.tracker.settled();
    t.failNextPublish();
    write(root, "Dockerfile", "FROM x\n");
    await t.change(["Dockerfile", 1]);
    expect(t.paths("dockerfile")).toEqual([]);
    // No further change: the tracker tries again by itself.
    await vi.waitFor(() => {
      expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
    });
  });

  it("waits before walking again when batches keep failing", async () => {
    const root = tree({});
    const path = join(root, "Dockerfile");
    let failing = true;
    const fs: TrackerFs = {
      readdir: (dir) => readdir(dir, { withFileTypes: true }),
      stat: async (one) => {
        if (one !== path || !failing) return stat(one);
        return {
          isFile: () => true,
          isDirectory: () => {
            throw new Error("the mount went away");
          },
          size: 7,
        };
      },
      readHead: () => Promise.resolve(""),
    };
    const t = track(root, [DOCKERFILE], { fs, retryMs: 10 });
    await t.tracker.settled();
    write(root, "Dockerfile", "FROM x\n");
    t.send(["Dockerfile", 1]);
    t.send(["Dockerfile", 2]);
    await vi.waitFor(() => {
      expect(
        t.logs.some((line) =>
          line.includes("failed 2 times in a row, so walked again in 10 ms"),
        ),
      ).toBe(true);
    });
    failing = false;
    await vi.waitFor(() => {
      expect(
        t.logs.some((line) =>
          line.includes("walked again: changes not applied, after a wait"),
        ),
      ).toBe(true);
    });
    await t.tracker.settled();
    expect(t.paths("dockerfile")).toEqual(["Dockerfile"]);
  });

  it("does not throw out of configure when its publish throws", async () => {
    const root = tree({});
    const t = track(root, [DOCKERFILE], { retryMs: 10 });
    await t.tracker.settled();
    t.failNextPublish();
    expect(() => {
      t.tracker.configure([]);
    }).not.toThrow();
    await vi.waitFor(() => {
      expect(t.last()).toEqual({ kinds: [] });
    });
  });
});

/**
 * The real file system, but each `stat` of `path` waits until the test
 * releases it: the n-th asked gets the n-th release's answer.
 */
function heldStats(path: string) {
  const answers: {
    promise: Promise<"file" | "gone">;
    resolve: (answer: "file" | "gone") => void;
  }[] = [];
  const answer = (n: number) => {
    while (answers.length <= n) {
      let resolve!: (answer: "file" | "gone") => void;
      const promise = new Promise<"file" | "gone">((done) => {
        resolve = done;
      });
      answers.push({ promise, resolve });
    }
    return answers[n]!;
  };
  let asked = 0;
  const fs: TrackerFs = {
    readdir: (dir) => readdir(dir, { withFileTypes: true }),
    stat: async (one) => {
      if (one !== path) return stat(one);
      const kind = await answer(asked++).promise;
      if (kind === "gone")
        throw Object.assign(new Error(`ENOENT: ${one}`), { code: "ENOENT" });
      return { isFile: () => true, isDirectory: () => false, size: 7 };
    },
    readHead: () => Promise.resolve(""),
  };
  return {
    fs,
    /** Settled once `n` stats of `path` have been asked. */
    async asked(n: number): Promise<void> {
      while (asked < n) await new Promise((resolve) => setImmediate(resolve));
    },
    release: (n: number, kind: "file" | "gone") => answer(n).resolve(kind),
    /** How many stats of `path` have been asked. */
    count: () => asked,
  };
}
