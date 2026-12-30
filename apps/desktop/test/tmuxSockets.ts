/**
 * Where a test run's tmux sockets live, and the proof that none survive it.
 *
 * tmux never unlinks a socket file, not even on `kill-server`; and
 * `tmux -L <name>` puts it in the shared `/tmp/tmux-<uid>/`, beside the
 * developer's own live `devhub` and `default` sockets, where nothing could
 * safely sweep up a dead one. So a run owns its socket directory
 * (`TMUX_TMPDIR`, in `process.env`, which every child inherits), and killing a
 * server deletes its file, which is safe only because of that.
 *
 * The directory goes with the run, which would hide a leak: teardown reads it
 * before that, and fails the run over anything still there.
 */

import { existsSync, readdirSync } from "node:fs";
import {
  bundledTmuxMissing,
  bundledTmuxPath,
} from "../src/main/terminal/bundledTmux";
import type { Lack } from "../src/model/needs.testKit";
import { endTmuxServer, tmuxSocketDirectory } from "./tmuxServer";
import { makeSocketDir } from "../src/model/temp.testKit";

export { tmuxSocketDirectory };

// The tmux DevHub runs (`src/main/terminal/bundledTmux.ts`), never the
// machine's own, which is a version DevHub does not run.
const BUNDLED_TMUX = bundledTmuxPath();

/**
 * The bundled tmux, or nothing in a checkout that has not built it, where the
 * tests that need one skip. With `CI` set (`scripts/test-local.sh` sets it too)
 * that fails: a runner without it skipped every real-tmux test and was green.
 */
export const TMUX = existsSync(BUNDLED_TMUX) ? BUNDLED_TMUX : undefined;

export const lacksTmux: Lack =
  TMUX === undefined ? bundledTmuxMissing().message : undefined;

function checkTmuxForCi(): void {
  if (TMUX === undefined && (process.env.CI ?? "") !== "") {
    throw new Error(
      `CI is set and there is no bundled tmux at ${BUNDLED_TMUX} for the real-tmux tests: \`pnpm --filter @devhub/desktop build:binaries\` builds it (\`test\` runs it first).`,
    );
  }
}

export function tmuxSocketFiles(): readonly string[] {
  const directory = tmuxSocketDirectory();
  return existsSync(directory) ? [...readdirSync(directory)].sort() : [];
}

export const killTmuxServer = (socket: string): void =>
  endTmuxServer(TMUX, socket);

export function setup(): void {
  checkTmuxForCi();
  // A socket directory, because tmux puts `tmux-<uid>/<name>` underneath it
  // and the whole path has to fit in a socket address.
  process.env.TMUX_TMPDIR = makeSocketDir();
}

export function teardown(): void {
  const leaked = tmuxSocketFiles();
  for (const socket of leaked) killTmuxServer(socket);
  if (leaked.length > 0) {
    throw new Error(
      `the tmux tests left ${leaked.length} socket(s) behind: ${leaked.join(", ")}. Every test that starts a tmux server has to end it through killTmuxServer, which is the only thing that removes the file tmux leaves.`,
    );
  }
}
