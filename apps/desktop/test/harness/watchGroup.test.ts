// What a test started ends when the process that started it ends without
// its teardown (`watch-group.sh`): the process group, and the tmux server of
// its scratch root. Run by `/bin/sh`, which is dash on Linux.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TMUX } from "../tmuxSockets";

const WATCH_GROUP = fileURLToPath(new URL("./watch-group.sh", import.meta.url));

/** Whether `pid` is running: there, and not a zombie waiting to be reaped. */
function running(pid: number): boolean {
  try {
    const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    return stat.length > 0 && !stat.startsWith("Z");
  } catch {
    return false;
  }
}

async function stopsRunning(pid: number, withinMs: number): Promise<boolean> {
  const until = Date.now() + withinMs;
  while (running(pid)) {
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

const started: ChildProcess[] = [];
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
  for (const one of started.splice(0)) {
    try {
      process.kill(-(one.pid as number), "SIGKILL");
    } catch {
      // Gone already: what the test wanted.
    }
  }
  for (const directory of scratch.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** `sh -c script` as a process group of its own, as a test's host or app is. */
function group(script: string): ChildProcess {
  const child = spawn("/bin/sh", ["-c", script], {
    stdio: ["ignore", "pipe", "ignore"],
    detached: true,
  });
  started.push(child);
  return child;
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
    const below = Number(await firstLine(host));
    spawn("/bin/sh", [WATCH_GROUP, String(owner.pid), String(host.pid)], {
      stdio: "ignore",
      detached: true,
    }).unref();
    // Watching: the group lives while its owner does.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(running(host.pid as number)).toBe(true);
    process.kill(owner.pid as number, "SIGKILL");
    expect(await stopsRunning(host.pid as number, 5_000)).toBe(true);
    expect(await stopsRunning(below, 5_000)).toBe(true);
  }, 15_000);

  it.runIf(TMUX !== undefined)(
    "ends the tmux server of the owner's scratch root, and the panes in it",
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
      const pane = Number(
        execFileSync(
          tmux,
          ["-S", socket, "list-panes", "-a", "-F", "#{pane_pid}"],
          {
            encoding: "utf8",
          },
        ).trim(),
      );
      expect(running(pane)).toBe(true);
      const owner = group("exec sleep 300");
      const app = group("exec sleep 300");
      spawn(
        "/bin/sh",
        [WATCH_GROUP, String(owner.pid), String(app.pid), tmux, socket],
        { stdio: "ignore", detached: true },
      ).unref();
      process.kill(owner.pid as number, "SIGKILL");
      expect(await stopsRunning(app.pid as number, 5_000)).toBe(true);
      expect(await stopsRunning(pane, 5_000)).toBe(true);
    },
    15_000,
  );
});
