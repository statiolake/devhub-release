/**
 * A process and everything it started, stopped as a whole.
 *
 * Stopping an Agent's CLI — a tmux `kill-session` (Stop), or the host's
 * SIGTERM to it (sleep, Restart Session, a rewind) — reaches the CLI and what
 * shares its process group. What it started in a group or a session of its
 * own does not get the hang-up: a background shell or a dev server a tool
 * started detached, an MCP server spawned with `detached`. Once the CLI is
 * gone those are re-parented to init and nothing names them as the Agent's
 * any more, so they kept running, and kept their memory, for as long as the
 * Mac stayed up.
 *
 * So the tree is read **before** anything is stopped (`TREE_FUNCTION`: the
 * roots and every process descended from them, by parent pid, zombies left
 * out), and what is still running of it afterwards is stopped
 * (`REAP_FUNCTION`): SIGTERM, a grace of `REAP_GRACE_TENTHS`, then SIGKILL.
 * What survives even that is said, never let go: `REAP_EXIT.leftRunning`
 * with the pids on stderr.
 *
 * Plain POSIX `sh`, `ps` and `awk`, as the host's scripts are: `ps -A -o
 * pid= -o ppid= -o stat=` on macOS and procps, and busybox's `ps -o …`,
 * which lists every process without `-A` (and refuses it).
 *
 * A process that left the tree before it was read (double-forked away and
 * re-parented to init while the CLI still ran) is out of reach: nothing on
 * the machine says whose it is.
 */

/** How long a stopped tree has to end on SIGTERM before SIGKILL, in tenths of a second. */
export const REAP_GRACE_TENTHS = 30;

/** How a reap ends, as an exit status. */
export const REAP_EXIT = { leftRunning: 5 } as const;

/**
 * `procs`: every running process as `pid ppid`, zombies left out.
 * `tree PID…`: those pids and every running process descended from them, one
 * a line (a pid that is not running is left out).
 * `living PID…`: those of the pids still running, one a line.
 */
export const TREE_FUNCTION = `procs() {
  { ps -A -o pid= -o ppid= -o stat= 2>/dev/null || ps -o pid= -o ppid= -o stat=; } |
    awk '$3 !~ /^Z/ { print $1, $2 }'
}
tree() {
  procs | awk -v roots="$*" '
    BEGIN { n = split(roots, r, " "); for (i = 1; i <= n; i++) keep[r[i]] = 1 }
    { parent[$1] = $2 }
    END {
      do {
        more = 0
        for (p in parent) if (!(p in keep) && (parent[p] in keep)) { keep[p] = 1; more = 1 }
      } while (more)
      for (p in keep) if (p in parent) print p
    }'
}
living() {
  procs | awk -v pids="$*" '
    BEGIN { n = split(pids, r, " "); for (i = 1; i <= n; i++) want[r[i]] = 1 }
    ($1 in want) { print $1 }'
}`;

/**
 * `reap PID…`: SIGTERM to each, and SIGKILL to those still running after
 * the grace; returns non-zero, the survivors said on stderr, when any is
 * still running after that. Needs `TREE_FUNCTION`.
 */
export const REAP_FUNCTION = `tick() { if sleep 0.1 2>/dev/null; then waited=$((waited + 1)); else sleep 1; waited=$((waited + 10)); fi; }
reap() {
  [ "$#" -gt 0 ] || return 0
  kill -TERM "$@" 2>/dev/null
  waited=0
  left=$(living "$@")
  while [ -n "$left" ] && [ "$waited" -lt ${String(REAP_GRACE_TENTHS)} ]; do
    tick
    left=$(living $left)
  done
  [ -n "$left" ] || return 0
  kill -KILL $left 2>/dev/null
  waited=0
  while [ -n "$left" ] && [ "$waited" -lt 10 ]; do
    tick
    left=$(living $left)
  done
  [ -n "$left" ] || return 0
  echo "these processes it started are still running after SIGKILL:" $left >&2
  return ${String(REAP_EXIT.leftRunning)}
}`;

/** Print the tree of the pids given as arguments (`tree`), one a line. */
export const TREE_SCRIPT = `${TREE_FUNCTION}
[ "$#" -gt 0 ] || exit 0
tree "$@"
`;

/** Stop every process given as an argument that is still running (`reap`). */
export const REAP_SCRIPT = `${TREE_FUNCTION}
${REAP_FUNCTION}
reap "$@"
`;

/** The pids a `TREE_SCRIPT` printed. */
export function treePids(stdout: string): readonly number[] {
	return stdout
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => /^\d+$/u.test(line))
		.map(Number);
}
