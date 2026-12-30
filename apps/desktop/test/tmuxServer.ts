/**
 * Where a run's tmux sockets are, and the end of a server on one: for the
 * suites (`tmuxSockets.ts`) and for the runs plain Node starts, which can load
 * this file as it imports nothing of the app's.
 */

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * The directory tmux puts the sockets in, under `TMUX_TMPDIR`. Unset, this
 * process would quietly write into the shared directory `tmuxSockets.ts` exists
 * to keep it out of, so it stops here.
 */
export function tmuxSocketDirectory(): string {
  const root = process.env.TMUX_TMPDIR;
  if (root === undefined || root.length === 0) {
    throw new Error(
      "TMUX_TMPDIR is unset, so tmux would put this test's sockets in the shared /tmp/tmux-<uid> directory and leave them there. It is set by the vitest global setup in test/tmuxSockets.ts and by test/terminal/run-under-electron.sh; if it is missing here, the environment is not reaching this process.",
    );
  }
  return join(root, `tmux-${process.getuid?.() ?? 0}`);
}

/**
 * Stop the server on one of this run's sockets, by the tmux at `tmux`, and take
 * its socket file, which tmux leaves (`tmuxSockets.ts`). Safe only because the
 * directory belongs to this run.
 */
export function endTmuxServer(tmux: string | undefined, socket: string): void {
  if (tmux !== undefined) {
    try {
      execFileSync(tmux, ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {
      // No server on that socket is the state this wants.
    }
  }
  rmSync(join(tmuxSocketDirectory(), socket), { force: true });
}

/**
 * The last `count` lines of the log of the tmux server started with `-v` in
 * `directory`, but for its record of what its panes wrote, which would bury
 * how the server ended.
 */
export function tmuxServerLog(directory: string, count = 30): string {
  const logs = readdirSync(directory).filter((name) =>
    name.startsWith("tmux-server-"),
  );
  if (logs.length === 0) return `(no log of a tmux server in ${directory})`;
  return logs
    .map((name) =>
      readFileSync(join(directory, name), "utf8")
        .split("\n")
        .filter((line) => !/^\S+ (?:input_|screen_write_|grid_)/u.test(line))
        .slice(-count - 1)
        .join("\n"),
    )
    .join("\n");
}
