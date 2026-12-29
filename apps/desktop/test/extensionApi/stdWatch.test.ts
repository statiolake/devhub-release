/**
 * `@devhub/api/std/watch`: its rule over ports that misbehave on cue (a
 * watch that gives nothing, one that cannot be armed, one that fails), and
 * the module on this machine's file system in a `machine` part's Node (this
 * process standing in for it). Under the real part flags and over the fake
 * ssh: `stdPlace.test.ts`.
 */

import { git } from "../../src/model/git.testKit.js";
import { until } from "../../src/model/waiting.testKit.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  watchFolder,
  watchGit,
  type Watch,
} from "../../../../packages/extension-api/std/watch/index.js";
import {
  startWatch,
  type WatchPorts,
} from "../../../../packages/extension-api/std/watch/watcher.js";
import { partContext } from "./context.testKit.js";

const TIMING = { settleMs: 500, pollMs: 2000, checkMs: 60_000 };

/** A place whose files are `state` and whose watch the test drives. */
function fakePlace(options: { arm?: "throws" } = {}) {
  const place = {
    state: "a",
    snapshots: 0,
    listeners: [] as ((name: string | null) => void)[],
    errors: [] as ((error: unknown) => void)[],
    closed: 0,
  };
  const ports: WatchPorts = {
    watch: (_target, _recursive, onEvent, onError) => {
      if (options.arm === "throws") {
        throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      }
      place.listeners.push(onEvent);
      place.errors.push(onError);
      return { close: () => place.closed++ };
    },
    snapshot: () => {
      place.snapshots++;
      return Promise.resolve(place.state);
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  return { place, ports };
}

const target = { path: "/w", recursive: true, relevant: () => true };

describe("std/watch's rule", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles a burst: one call 500 ms after the last event", async () => {
    vi.useFakeTimers();
    const { place, ports } = fakePlace();
    const calls: number[] = [];
    const watch = await startWatch(
      ports,
      [target],
      () => {
        calls.push(Date.now());
      },
      TIMING,
    );
    const start = Date.now();
    for (let i = 0; i < 5; i++) {
      place.listeners[0]?.("f");
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(299);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([start + 800 + 500]);
    expect(watch.mode).toBe("events");
    watch.close();
  });

  it("ignores what the target does not keep, and stops on close", async () => {
    vi.useFakeTimers();
    const { place, ports } = fakePlace();
    let calls = 0;
    const watch = await startWatch(
      ports,
      [{ ...target, relevant: (name) => name !== "index" }],
      () => {
        calls++;
      },
      TIMING,
    );
    place.listeners[0]?.("index");
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(0);
    place.listeners[0]?.("HEAD");
    watch.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(0);
    expect(place.closed).toBe(1);
  });

  it("never runs onSettled twice at once: a change meanwhile runs it again after", async () => {
    vi.useFakeTimers();
    const { place, ports } = fakePlace();
    let running = 0;
    let most = 0;
    let calls = 0;
    const watch = await startWatch(
      ports,
      [target],
      async () => {
        calls++;
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 2000));
        running--;
      },
      TIMING,
    );
    place.listeners[0]?.("a");
    await vi.advanceTimersByTimeAsync(600);
    place.listeners[0]?.("b");
    await vi.advanceTimersByTimeAsync(600);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect([calls, most]).toEqual([2, 1]);
    watch.close();
  });

  it("polls where the watch gives nothing: a change the check finds with no event", async () => {
    vi.useFakeTimers();
    const { place, ports } = fakePlace();
    let calls = 0;
    const watch = await startWatch(
      ports,
      [target],
      () => {
        calls++;
      },
      TIMING,
    );
    // A change made elsewhere (a network or FUSE mount): no event comes.
    place.state = "b";
    await vi.advanceTimersByTimeAsync(60_000 + 500);
    expect(watch.mode).toBe("poll");
    expect(watch.reason).toBe(
      "a change was found with no event from fs.watch; polling every 2000 ms",
    );
    expect(place.closed).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(1);
    // From now on the poll is what sees a change, settled the same way.
    place.state = "c";
    await vi.advanceTimersByTimeAsync(2000 + 500);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(2);
    watch.close();
  });

  it("keeps the watch when the check's change came with its events", async () => {
    vi.useFakeTimers();
    const { place, ports } = fakePlace();
    const watch = await startWatch(ports, [target], () => undefined, TIMING);
    place.state = "b";
    place.listeners[0]?.("f");
    await vi.advanceTimersByTimeAsync(60_000 + 1000);
    expect(watch.mode).toBe("events");
    // And an event on its way when the snapshot is taken: given the settle time.
    await vi.advanceTimersByTimeAsync(59_000);
    place.state = "c";
    await vi.advanceTimersByTimeAsync(1000);
    place.listeners[0]?.("g");
    await vi.advanceTimersByTimeAsync(1000);
    expect(watch.mode).toBe("events");
    watch.close();
  });

  it("keeps to the watch for a change made while a snapshot was taken", async () => {
    vi.useFakeTimers();
    const { place, ports } = fakePlace();
    const slow: WatchPorts = {
      ...ports,
      snapshot: async () => {
        const state = await ports.snapshot();
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return state;
      },
    };
    let calls = 0;
    const starting = startWatch(
      slow,
      [target],
      () => {
        calls++;
      },
      TIMING,
    );
    const changedMeanwhile = async (state: string) => {
      await vi.advanceTimersByTimeAsync(500);
      place.state = state;
      place.listeners[0]?.("f");
      await vi.advanceTimersByTimeAsync(500);
    };
    await changedMeanwhile("b");
    const watch = await starting;
    // The first check begins at 60 s, and the next 60 s after it is done.
    await vi.advanceTimersByTimeAsync(60_000);
    await changedMeanwhile("c");
    await vi.advanceTimersByTimeAsync(63_000);
    expect(watch.mode).toBe("events");
    expect(calls).toBe(2);
    watch.close();
  });

  it("polls when the watch cannot be armed, or fails once armed, saying why", async () => {
    vi.useFakeTimers();
    const unarmed = fakePlace({ arm: "throws" });
    let calls = 0;
    const polled = await startWatch(
      unarmed.ports,
      [target],
      () => {
        calls++;
      },
      TIMING,
    );
    expect(polled.mode).toBe("poll");
    expect(polled.reason).toBe(
      "fs.watch could not watch /w (ENOSPC: no space); polling every 2000 ms",
    );
    unarmed.place.state = "b";
    await vi.advanceTimersByTimeAsync(2500);
    expect(calls).toBe(1);
    polled.close();

    const failing = fakePlace();
    const watch = await startWatch(
      failing.ports,
      [target],
      () => undefined,
      TIMING,
    );
    failing.place.errors[0]?.(
      Object.assign(new Error("gone"), { code: "EPERM" }),
    );
    expect(watch.mode).toBe("poll");
    expect(watch.reason).toBe(
      "fs.watch of /w failed (EPERM: gone); polling every 2000 ms",
    );
    expect(failing.place.closed).toBe(1);
    watch.close();
  });
});

// ---- on this machine -------------------------------------------------------------------

const machine = partContext("machine");

describe("std/watch on this machine", () => {
  const open: Watch[] = [];
  const dirs: string[] = [];
  afterEach(async () => {
    for (const watch of open.splice(0)) watch.close();
    for (const dir of dirs.splice(0))
      await rm(dir, { recursive: true, force: true });
  });
  const scratch = async () => {
    const dir = await mkdtemp(join(tmpdir(), "devhub-std-watch-"));
    dirs.push(dir);
    return dir;
  };

  it("settles a burst of writes under a folder into one call, .git and the ignored left out", async () => {
    const dir = await scratch();
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, ".git"));
    await mkdir(join(dir, "gen"));
    const calls: number[] = [];
    const watch = await watchFolder(
      machine,
      dir,
      () => {
        calls.push(Date.now());
      },
      {
        ignore: (relative) => relative === "gen" || relative.startsWith("gen/"),
      },
    );
    open.push(watch);
    expect(watch.mode).toBe("events");
    // FSEvents (macOS) may still hand over the folders made just before the
    // watch began: what came before it settles first, and is not counted.
    await new Promise((r) => setTimeout(r, 800));
    calls.length = 0;
    await writeFile(join(dir, ".git", "index"), "x");
    await writeFile(join(dir, "gen", "out"), "x");
    await new Promise((r) => setTimeout(r, 800));
    expect(calls).toEqual([]);
    let lastWrite = 0;
    for (let i = 0; i < 5; i++) {
      await writeFile(join(dir, "src", `f${String(i)}`), String(i));
      lastWrite = Date.now();
      await new Promise((r) => setTimeout(r, 100));
    }
    await until("the settled call", () => calls.length > 0);
    await new Promise((r) => setTimeout(r, 700));
    expect(calls.length).toBe(1);
    expect((calls[0] ?? 0) - lastWrite).toBeGreaterThanOrEqual(450);
  }, 10_000);

  it("follows a commit and a branch, and not git's index", async () => {
    const dir = await scratch();
    git(dir, "init", "-q", "-b", "main");
    await writeFile(join(dir, "a"), "a");
    git(dir, "add", "a");
    git(dir, "commit", "-qm", "one");
    let calls = 0;
    const watch = await watchGit(machine, dir, () => {
      calls++;
    });
    open.push(watch);
    expect(watch.mode).toBe("events");
    await writeFile(join(dir, "a"), "b");
    git(dir, "status");
    git(dir, "add", "a");
    await new Promise((r) => setTimeout(r, 900));
    expect(calls).toBe(0);
    git(dir, "commit", "-qm", "two");
    await until("the commit", () => calls === 1);
    git(dir, "branch", "side");
    await until("the branch", () => calls === 2);
    git(dir, "switch", "-q", "side");
    await until("the checkout", () => calls === 3);
  });

  it("follows a linked worktree's branches in the common directory", async () => {
    const dir = await scratch();
    const main = join(dir, "main");
    await mkdir(main);
    git(main, "init", "-q", "-b", "main");
    await writeFile(join(main, "a"), "a");
    git(main, "add", "a");
    git(main, "commit", "-qm", "one");
    const linked = join(dir, "linked");
    git(main, "worktree", "add", "-q", "-b", "feature", linked);
    let calls = 0;
    const watch = await watchGit(machine, linked, () => {
      calls++;
    });
    open.push(watch);
    // The branch moves in the common directory, from the main worktree.
    git(main, "commit", "-q", "--allow-empty", "-m", "two");
    await new Promise((r) => setTimeout(r, 900));
    calls = 0;
    git(main, "update-ref", "refs/heads/feature", "refs/heads/main");
    await until("the branch moved elsewhere", () => calls >= 1);
  });

  it("is a machine or toolchain part's", async () => {
    const ui = partContext("ui");
    await expect(watchFolder(ui, "/", () => undefined)).rejects.toThrow(
      "std/watch: watchFolder() needs a machine or toolchain part, which runs where the files are",
    );
  });
});
