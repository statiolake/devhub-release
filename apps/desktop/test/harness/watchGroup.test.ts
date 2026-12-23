// What a test started ends when the process that started it ends without
// its teardown (`ownedProcess.testKit.ts watch`): the process group, and the
// tmux server of its scratch root. That a group whose id has gone to another
// process is left alone is `scripts/owned_process_test.py`'s.
import { needs } from "../../src/model/needs.testKit";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  groupToken,
  identify,
  identifyStartedBy,
  isRunning,
  ownGroup,
  processToken,
  signalGroup,
  signalProcess,
  type OwnedGroup,
  type OwnedProcess,
} from "../../src/main/ownedProcess.testKit";
import { lacksTmux, TMUX } from "../tmuxSockets";

const KIT = fileURLToPath(
  new URL("../../src/main/ownedProcess.testKit.ts", import.meta.url),
);

/** The watcher of `group`, which `owner` started. */
function watch(
  owner: ChildProcess,
  group: OwnedGroup,
  ...tmux: string[]
): void {
  const pid = owner.pid as number;
  spawn(
    process.execPath,
    [
      KIT,
      "watch",
      processToken(identify(pid), pid),
      groupToken(group),
      ...tmux,
    ],
    { stdio: "ignore", detached: true },
  ).unref();
}

async function stopsRunning(
  owned: OwnedProcess | undefined,
  withinMs: number,
): Promise<boolean> {
  const until = Date.now() + withinMs;
  while (isRunning(owned)) {
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

const started: OwnedGroup[] = [];
const scratch: string[] = [];
const servers: string[] = [];
afterEach(() => {
  for (const socket of servers.splice(0)) {
    try {
      execFileSync(TMUX as string, ["-S", socket, "kill-server"], {
        stdio: "ignore",
      });
    } catch {
      // No server on it: what the test wanted.
    }
  }
  for (const group of started.splice(0)) signalGroup(group, "SIGKILL");
  for (const directory of scratch.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** `sh -c script` as a process group of its own, as a test's host or app is. */
function group(script: string): { child: ChildProcess; group: OwnedGroup } {
  const child = spawn("/bin/sh", ["-c", script], {
    stdio: ["ignore", "pipe", "ignore"],
    detached: true,
  });
  const owned = ownGroup(child);
  started.push(owned);
  return { child, group: owned };
}

/** The first line `child` prints. */
function firstLine(child: ChildProcess): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      const end = text.indexOf("\n");
      if (end >= 0) resolve(text.slice(0, end));
    });
  });
}

describe("the watcher of what a test started", () => {
  it("ends the whole group once its owner is gone, the owner's teardown never run", async () => {
    const owner = group("exec sleep 300");
    const host = group("sleep 300 & echo $!; wait");
    const said = Number(await firstLine(host.child));
    const below = identifyStartedBy(said, Date.now());
    const leader = identify(host.child.pid as number);
    watch(owner.child, host.group);
    // Watching: the group lives while its owner does.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(isRunning(leader)).toBe(true);
    expect(signalProcess(identify(owner.child.pid as number), "SIGKILL")).toBe(
      true,
    );
    expect(await stopsRunning(leader, 5_000)).toBe(true);
    expect(await stopsRunning(below, 5_000)).toBe(true);
  }, 15_000);

  it(
    "ends the tmux server of the owner's scratch root, and the panes in it",
    { timeout: 15_000, ...needs(lacksTmux) },
    async () => {
      const root = mkdtempSync(join(tmpdir(), "wg-"));
      scratch.push(root);
      const socket = join(root, "s");
      const tmux = TMUX as string;
      servers.push(socket);
      execFileSync(
        tmux,
        ["-S", socket, "-f", "/dev/null", "new-session", "-d", "sleep 300"],
        {
          stdio: "ignore",
        },
      );
      const pane = identify(
        Number(
          execFileSync(
            tmux,
            ["-S", socket, "list-panes", "-a", "-F", "#{pane_pid}"],
            {
              encoding: "utf8",
            },
          ).trim(),
        ),
      );
      expect(isRunning(pane)).toBe(true);
      const owner = group("exec sleep 300");
      const app = group("exec sleep 300");
      const appLeader = identify(app.child.pid as number);
      watch(owner.child, app.group, tmux, socket);
      expect(
        signalProcess(identify(owner.child.pid as number), "SIGKILL"),
      ).toBe(true);
      expect(await stopsRunning(appLeader, 5_000)).toBe(true);
      expect(await stopsRunning(pane, 5_000)).toBe(true);
    },
  );
});
