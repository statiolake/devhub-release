/**
 * A process and everything it started, stopped as a whole.
 *
 * Stopping an Agent's CLI, by a tmux `kill-session` (Stop) or the host's
 * SIGTERM to it (sleep, Restart Session, a rewind), reaches the CLI and what
 * shares its process group. What it started in a group or a session of its own
 * does not get the hang-up: a background shell or a dev server a tool started
 * detached, an MCP server spawned with `detached`. Once the CLI is gone those
 * are re-parented to init, nothing names them as the Agent's any more, and they
 * would keep running for as long as the Mac stays up. So the tree is read
 * **before** anything is stopped, and what is still running of it afterwards is
 * stopped.
 *
 * A process that left the tree before it was read (double-forked away and
 * re-parented to init while the CLI still ran) is out of reach: nothing on the
 * machine says whose it is.
 */

import { EVERY_PROCESS_FUNCTION } from "../runtime/machineScript.js";

/**
 * `started PID`: when the process at that pid started, as a word to compare,
 * or nothing when there is none. A pid alone is not a process: once the one
 * DevHub recorded has ended, the system gives the number to the next process
 * that starts, anyone's. So every pid the scripts here read from a file, and
 * every one they hold that a shell may already have reaped, is acted on only
 * while `started` says the same as when it was recorded.
 *
 * Linux (busybox included) has `/proc/PID/stat`, whose 22nd field is the
 * start in clock ticks since boot; the command name before it may hold
 * spaces and parentheses, so the fields are counted after its last `) `.
 * macOS has no `/proc`, and its `ps` says the start to the second; its pids
 * are handed out in order, so one recycled within the second is not a case.
 * Its `lstart` column is padded with spaces to its width, which a `read` of
 * the word back (or a trim) drops: so the word is said with its blanks made
 * single spaces, the same however it is read back.
 *
 * `alive FILE`: the process whose pid `FILE` holds is running, and is the one
 * that started when `FILE.start` says. A host an earlier DevHub started wrote
 * no `.start`; its pid is taken as it was then, by `kill -0` alone.
 *
 * `same PID WORD`: the process at PID is still the one that started at WORD,
 * blanks in WORD made single spaces as `started` makes them: a `.start` a
 * host from before that wrote holds macOS's padded column.
 *
 * No single quote in it: the host defines it again inside the single-quoted
 * script its CLI is started through.
 */
export const PROCESS_START = `started() {
  if [ -r "/proc/$1/stat" ]; then
    _st=$(cat "/proc/$1/stat" 2>/dev/null) && _st=\${_st##*") "} &&
      set -- $_st && shift 19 && printf "%s\\n" "$1"
  else
    _st=$(LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null) && set -- $_st &&
      [ "$#" -gt 0 ] && printf "%s\\n" "$*"
  fi
}
same() { [ -n "$2" ] && _sw=$(started "$1") && set -- $2 && [ "$_sw" = "$*" ]; }
alive() {
  _pid=$(cat "$1" 2>/dev/null) && [ -n "$_pid" ] && kill -0 "$_pid" 2>/dev/null || return 1
  [ ! -f "$1.start" ] || same "$_pid" "$(cat "$1.start" 2>/dev/null)"
}`;

/** How long a stopped tree has to end on SIGTERM before SIGKILL, in tenths of a second. */
export const REAP_GRACE_TENTHS = 30;

export const REAP_EXIT = { leftRunning: 5 } as const;

/**
 * `procs`: every running process as `pid ppid`, zombies left out.
 * `tree PID…`: those pids and every running process descended from them, one
 * a line as `pid start` (`started`; a pid that is not running is left out).
 * `living PID…`: those of the pids still running, one a line.
 * `still LINES`: of the `pid start` lines `tree` printed, the pids whose
 * process is still the one that started then (`same`).
 * Needs `PROCESS_START`.
 */
export const TREE_FUNCTION = `${EVERY_PROCESS_FUNCTION}
procs() {
  every_process -o pid= -o ppid= -o stat= |
    awk '$3 !~ /^Z/ { print $1, $2 }'
}
tree() {
  for _t in $(procs | awk -v roots="$*" '
    BEGIN { n = split(roots, r, " "); for (i = 1; i <= n; i++) keep[r[i]] = 1 }
    { parent[$1] = $2 }
    END {
      do {
        more = 0
        for (p in parent) if (!(p in keep) && (parent[p] in keep)) { keep[p] = 1; more = 1 }
      } while (more)
      for (p in keep) if (p in parent) print p
    }'); do
    printf '%s %s\\n' "$_t" "$(started "$_t")"
  done
}
living() {
  procs | awk -v pids="$*" '
    BEGIN { n = split(pids, r, " "); for (i = 1; i <= n; i++) want[r[i]] = 1 }
    ($1 in want) { print $1 }'
}
still() {
  printf '%s\\n' "$1" | while read -r _p _w; do
    [ -n "$_p" ] && same "$_p" "$_w" && printf '%s ' "$_p"
  done
}`;

/**
 * `descends PID ROOT…`: prints the root PID is, or is descended from (the
 * nearest), and succeeds; fails when there is none. It asks one `procs`
 * listing, so the chain is the one that held at that moment. Only the pid is
 * looked at: whoever asks says with `same` that PID is still the process meant.
 * Needs `TREE_FUNCTION`.
 */
export const DESCENDS_FUNCTION = `descends() {
  _dp=$1
  shift
  procs | awk -v pid="$_dp" -v roots="$*" '
    BEGIN { n = split(roots, r, " "); for (i = 1; i <= n; i++) root[r[i]] = 1 }
    { parent[$1] = $2 }
    END {
      p = pid
      for (i = 0; i < 1000000; i++) {
        if (p in root) { print p; exit 0 }
        if (!(p in parent) || parent[p] == p) exit 1
        p = parent[p]
      }
      exit 1
    }'
}`;

/**
 * `tick`: waits a tenth of a second, or a whole one on a machine whose `sleep`
 * takes no fraction, and adds the tenths waited to `waited`, which whoever
 * counts them sets to 0 first.
 */
export const TICK_FUNCTION = `tick() { if sleep 0.1 2>/dev/null; then waited=$((\${waited:-0} + 1)); else sleep 1; waited=$((\${waited:-0} + 10)); fi; }`;

/**
 * `reap LINES`: of the `pid start` lines `tree` printed, SIGTERM to each
 * process still the one read (`still`), and SIGKILL to those still running
 * after the grace — read again by pid and start first; returns
 * `REAP_EXIT.leftRunning`, the survivors said on stderr, when any is still
 * running after that. Needs `TREE_FUNCTION`.
 */
export const REAP_FUNCTION = `${TICK_FUNCTION}
reap() {
  left=$(still "$1")
  [ -n "$left" ] || return 0
  kill -TERM $left 2>/dev/null
  waited=0
  left=$(living $left)
  while [ -n "$left" ] && [ "$waited" -lt ${String(REAP_GRACE_TENTHS)} ]; do
    tick
    left=$(living $left)
  done
  [ -n "$left" ] || return 0
  left=$(living $(still "$1"))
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

export const PROCESS_TREE_SCRIPT = `${PROCESS_START}
${TREE_FUNCTION}
[ "$#" -gt 0 ] || exit 0
tree "$@"
`;

/** `$1` is what `PROCESS_TREE_SCRIPT` printed. */
export const REAP_SCRIPT = `${PROCESS_START}
${TREE_FUNCTION}
${REAP_FUNCTION}
reap "$1"
`;

export interface TreeProcess {
	readonly pid: number;
	readonly start: string;
}

/** One whose start was not read is gone. */
export function treeProcesses(stdout: string): readonly TreeProcess[] {
	return stdout.split("\n").flatMap((line) => {
		const match = /^(\d+) (.+)$/u.exec(line.trim());
		return match === null ? [] : [{ pid: Number(match[1]), start: match[2]! }];
	});
}

/** As `REAP_SCRIPT` takes it back. */
export function treeLines(tree: readonly TreeProcess[]): string {
	return tree.map((one) => `${one.pid} ${one.start}`).join("\n");
}
