import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FileKindWire, HostFilesWire } from "../../ipc/extensionFiles.js";
import type { RootSubscriber, WatchedChange } from "../lsp/rootWatcher.js";
import { FileKindTracker } from "./tracker.js";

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
  maxWalkEntries?: number,
) {
  const published: HostFilesWire[] = [];
  const logs: string[] = [];
  let subscriber: RootSubscriber | undefined;
  let closed = false;
  const tracker = new FileKindTracker({
    root,
    publish: (state) => published.push(state),
    log: (line) => logs.push(line),
    watch: (_root, one) => {
      subscriber = one;
      return { close: () => (closed = true) };
    },
    ...(maxWalkEntries === undefined ? {} : { maxWalkEntries }),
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
    /** The watcher's batch, and the tracker settled after it. */
    async change(...changes: [string, WatchedChange["type"]][]): Promise<void> {
      subscriber!.changed(
        changes.map(([path, type]) => ({ path: join(root, path), type })),
      );
      await tracker.settled();
      await new Promise((resolve) => setTimeout(resolve, 20));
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
    await new Promise((resolve) => setTimeout(resolve, 20));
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
    const t = track(root, [OPENAPI], 2);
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
});
