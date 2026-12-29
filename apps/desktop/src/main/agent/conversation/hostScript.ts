/**
 * The host: a GUI Agent's CLI, wired to files, inside the Agent's tmux session.
 *
 * A GUI Agent is a tmux session like every other Agent, and this is its
 * session command. It connects the structured-mode CLI's stdin to a FIFO and
 * its stdout to a file that is only ever appended to, and when the CLI exits
 * it writes down how. That is all it does, and all of it is POSIX `sh`,
 * `mkfifo`, `tail`, `tee`, `wc` and `cat` — so it runs the same on this Mac,
 * on a Linux host and on a busybox appliance with no Node on it, and there is
 * nothing to install: the script travels as the session command's own argv,
 * which also means a running host can never be edited underneath itself by a
 * newer DevHub writing a newer copy. (tmux is handed that argv in a one-shot
 * script that `exec`s it, `terminal/launchScripts.ts`: tmux's own
 * command line is too short for it.)
 *
 * Why the files, and not a pipe to DevHub: DevHub restarts, often, and a turn
 * must not notice. A CLI writing into a pipe nobody is reading blocks; a CLI
 * appending to a file never does. So the file is the journal, DevHub reads it
 * from wherever it got to, and DevHub being gone for a minute costs nothing.
 *
 * # The state directory contract
 *
 * One directory per Agent (`hostCommand.ts` says where). DevHub makes it
 * before the launch, its login's alone (`Runtime.makePrivateDirectory`), and
 * removes it when the Agent is closed; the host only
 * ever creates files in it.
 *
 * - `out`    the CLI's stdout, appended to, never truncated. The journal.
 *            A launch that resumes a session DevHub has to draw the past of
 *            writes that past here first, before the host starts
 *            (`claude/history.ts`, `seedJournal`); everything after it is the CLI's.
 * - `err`    the CLI's stderr, and the host's own complaints, prefixed
 *            `devhub-agent-host:`.
 * - `in`     a FIFO; the CLI's stdin. The host holds it open for reading and
 *            writing, so the CLI never sees EOF and a writer never blocks on
 *            open while the host is alive.
 * - `in.log` every line DevHub wrote to `in`, appended by the writer, each
 *            after the journal offset the conversation had read when it
 *            wrote it: `<offset>@<ms> <line>`. A replay puts every written line
 *            back where it was written, which the lines alone cannot say.
 *            Among them, DevHub's lines for itself, which are not written to
 *            `in` (`KEEP_SCRIPT`, `ownLines.ts`).
 * - `pid`    the host's own pid, written (atomically) once `in` is open: the
 *            host is ready when this exists. Beside it, written first,
 *            `pid.start`: when that process started (`PROCESS_START`), so
 *            that a pid the system has since given another process is not
 *            taken for the host.
 * - `cli`    the running CLI's pid, written (atomically) each time the host
 *            starts it, before the CLI's mark or output is in `out`. What
 *            DevHub stops to have the CLI started again — only while the
 *            process at that pid started when `cli.start`, written first by
 *            the CLI's own process, says.
 * - `version` written before `pid`: `4`, a host whose `again` is the CLI's
 *            whole argv in words of any number of lines (`ARGV_WORDS`), and
 *            whose CLI reads its secrets from the files DevHub places before
 *            each start, deleting them (`SECRET_READER`). A host of an
 *            earlier version (`3` read its secrets from DevHub's store
 *            itself, `2` read `again` one word per line, none added `again`
 *            to the argv it was started with) is not restarted in place: it
 *            is replaced ("Replacing a host").
 * - `again`  written by DevHub (`RESTART_SCRIPT`) to have the CLI started
 *            again once it ends: the CLI's whole argv for that start, as
 *            `ARGV_WORDS` says, which replaces the one the host was started
 *            with. With it, `again.mark`: the lines the host
 *            appends to `out` between the two CLIs' output, so the journal
 *            itself says where the one ended and the other began. The host
 *            removes `again` and renames the mark `again.now` when it starts
 *            the CLI again, and removes that once the mark is in `out`.
 * - `idle`   written (atomically) by DevHub, never by the host: the journal
 *            offset at which the conversation last became idle and when, in
 *            the host's epoch seconds (`HostLink.markIdle`), which a DevHub
 *            attaching again counts its idle time from.
 * - `replacing` written by DevHub (`REPLACE_SCRIPT`) before it starts a new
 *            host in the pane of one that cannot start its CLI again (a host
 *            an earlier DevHub started; "Replacing a host" below): the mark's
 *            lines, as `again.mark` holds them. With it, `replacing.old`:
 *            the old host and everything it started, each as `pid start`,
 *            when the process at the old host's pid is this directory's host
 *            by its command line; empty when it is not. While `replacing`
 *            is there the host is neither over nor written to: a stream and
 *            a write wait. The new host removes it once its own `pid` is
 *            written. One left for `COMING_MINUTES` is of a machine that
 *            went down in between: no host is on its way.
 * - `exit`   written (atomically) once, when the host is over (the CLI ended
 *            with no `again` waiting): the CLI's exit status as a decimal (128 + n for a signal, as `sh` reports it),
 *            or the word `host` when the host itself could not start the CLI
 *            — the reason is then the last line of `err`.
 *
 * No `exit` and no live `pid` means the host was killed: tmux killed the
 * session (DevHub's Stop, or a person's `kill-session`) or the machine went
 * down. That is the one way to tell "stopped" from "ended".
 *
 * # A host that is over
 *
 * The directory outlives its host, and so does the Agent: a host that is over
 * is an Agent asleep with nothing in the CLI's place (`conversation.ts`,
 * "Asleep"). DevHub writes that down in the journal itself, once
 * (`OVER_SCRIPT`), with how the host ended, so that a replay reads it where it
 * happened; and what wakes the Agent has a host started in its place, as for
 * one that cannot start its CLI again (below), with nothing to stop but what
 * outlived it.
 *
 * # Replacing a host
 *
 * A host outlives the DevHub that started it, so one may be running an
 * earlier DevHub's script: it wrote no `cli.start` (so nothing says its
 * `cli` pid is still its CLI's), or it cannot take a restart's whole argv.
 * `RESTART_SCRIPT` signals nothing for such a host and says so with
 * `WRITE_EXIT.notInPlace`, and DevHub starts a host of its own script in the
 * same pane, state directory and journal, on the argv the restart asked for
 * (the CLI resumes its session by id): `REPLACE_SCRIPT`, then tmux's
 * `respawn-pane -k`.
 *
 * What is stopped, and by what: tmux closes the old pane's terminal, which
 * hangs up the old host and its CLI by tmux's own handle on the pane, never
 * by a pid. A pid is signalled only for a process the system itself names
 * as the old host's: the process at `pid` whose command line is the host's
 * for this directory (`HOSTS_FUNCTION`), and its descendants, each acted on
 * only while it is still the process read (pid and start). The new host
 * stops those that outlived the hang-up before it starts its CLI, and
 * refuses to start one while any still runs: two CLIs never write one
 * session. Where the process at `pid` is not this directory's host, nothing
 * is signalled: the pane is closed, the old input pipe is removed (a CLI
 * left reading it has no writer and reads its end), the stale records go,
 * and the new CLI starts.
 */

import { lineStart } from "./devhubLines.js";
import { statOf } from "../../runtime/machineScript.js";
import {
	PROCESS_START,
	REAP_EXIT,
	REAP_FUNCTION,
	REAP_GRACE_TENTHS,
	TREE_FUNCTION,
} from "../../terminal/processTree.js";

/** The files of the state directory, above: every script here and every path into it is made from these. */
export const HOST_FILE = {
	out: "out",
	sent: "in.log",
	input: "in",
	stderr: "err",
	pid: "pid",
	pidStart: "pid.start",
	cli: "cli",
	cliStart: "cli.start",
	exit: "exit",
	version: "version",
	again: "again",
	againMark: "again.mark",
	againNow: "again.now",
	idle: "idle",
	replacing: "replacing",
	replacingOld: "replacing.old",
} as const;

/**
 * How the host is given an argv in a file or on a stdin: every word as the
 * number of newlines in it, on a line of its own, and then the word's lines,
 * each ended by a newline. So a word of no newline is two lines (`0` and
 * itself) and the Orchestrator's charter, which rides in
 * `--append-system-prompt`, is its line count and then its lines.
 *
 * Plain `read -r` and a counter are all it takes to read it back, in any POSIX
 * `sh` with nothing installed — no `base64`, no `head -c`, no `read -d` — and
 * nothing in a word is ever taken for anything but its bytes: not a
 * backslash, not leading blanks, not an empty line or a trailing newline.
 * (A word cannot hold a NUL; no argv can.)
 */
export function argvWords(argv: readonly string[]): string {
	return argv
		.map((word) => {
			if (word.includes("\0")) {
				throw new Error("an argument cannot contain a NUL");
			}
			const lines = word.split("\n");
			return `${String(lines.length - 1)}\n${lines.map((line) => `${line}\n`).join("")}`;
		})
		.join("");
}

/** `$0` of the host, so that `ps` on any machine says what it is. */
export const HOST_NAME = "devhub-agent-host";

/**
 * `hosts PID DIR`: the process at PID is the host of the state directory
 * DIR, by the command line the system reports for it: `$0` is `HOST_NAME`
 * and `$1` the directory (`hostSessionCommand`). Linux (busybox included)
 * gives the argv word by word in `/proc/PID/cmdline`; macOS has only `ps`,
 * which joins the words with spaces.
 */
export const HOSTS_FUNCTION = `hosts() {
  if [ -r "/proc/$1/cmdline" ]; then
    tr '\\000' '\\n' <"/proc/$1/cmdline" 2>/dev/null |
      _d="$2" awk 'p == "${HOST_NAME}" && $0 == ENVIRON["_d"] { f = 1 } { p = $0 } END { exit !f }'
  else
    case "$(LC_ALL=C ps -ww -o args= -p "$1" 2>/dev/null) " in
      *" ${HOST_NAME} $2 "*) return 0 ;;
      *) return 1 ;;
    esac
  fi
}`;

/** `$0` of the shell a CLI is started through, for the moment before it is the CLI. */
const CLI_NAME = "devhub-agent-cli";

/**
 * The host's variable holding the umask it was started with. The host keeps
 * its own files under 077; its CLI is started under the login's own again,
 * so what the CLI writes in the person's project is as it is anywhere else.
 * The shell a CLI is started through sets it back, after the host's own
 * files are written, and takes the variable away before the CLI starts.
 */
const CLI_UMASK = "DEVHUB_CLI_UMASK";

/**
 * The host's variable holding the lines that read the CLI's secrets
 * (`secretReaderLines`): the files DevHub places them in, never a value. The
 * shell a CLI is started through runs them before each start, the first and
 * every restart, reading each file and deleting it; DevHub places them again
 * before each start (`profileProcess` under the Agent's slot), so a key put
 * in the store since is the one the CLI gets. Then it takes the variable
 * away, and the CLI never sees it.
 */
export const SECRET_READER = "DEVHUB_SECRET_READER";

/** What `exit` holds, in a status's place, when the host could not start the CLI. */
export const HOST_FAILED = "host";

/**
 * What this host's `version` says: how it reads `again`, and where its secrets
 * are. One that says another is not asked to start its CLI again
 * (`RESTART_SCRIPT`), so it goes up with either.
 */
const HOST_VERSION = "4";

/**
 * The host itself. `$1` is the state directory; the rest is the CLI's argv.
 *
 * `command exec` and not `exec` for the redirections that may fail: a failed
 * redirection on the special builtin `exec` exits a non-interactive shell on
 * the spot, before the `||` could say why.
 *
 * The CLI runs as an asynchronous command the host waits for, so that its pid
 * is known (`cli`) and DevHub can stop it to have it started again. It is
 * started through a `sh` that writes its own pid to `cli`, then the mark of a
 * start again, and only then `exec`s the CLI under that same pid: so `cli`
 * names the CLI before the mark or anything the CLI says is in the journal,
 * and a restart asked for the moment either is seen stops this CLI and not
 * the one before it. (Written by the host after `&`, it raced the CLI's own
 * first line.) A stop (SIGTERM) that comes while that `sh` is writing them
 * waits until both are written and the mark's file is gone, and then ends
 * it, before the CLI starts: stopped between the mark and the removal of
 * `again.now`, it left the file behind and the host refused to go on, so a
 * restart that came the moment the mark was read ended the Agent. A CLI it cannot find it runs rather than `exec`s, so that the
 * shell says so in its own words and status, 127, as for any command: a
 * failed `exec` says 126 when a directory on the `PATH` is not searchable. It stays
 * in the host's process group, so tmux's hang-up on Stop reaches it as it
 * reached the CLI in the foreground. `again` makes its own positional
 * parameters, which a function has, the argv DevHub wrote: each start's argv
 * is whole, and the one the host was started with is only the first's.
 *
 * `err` holds what this start wrote and no earlier one's: it is emptied as
 * the host comes and before each start again, since its end is quoted as why
 * a start failed. The shell writes "Terminated" there of every CLI DevHub
 * stopped. It is opened to append, so what follows an emptying starts at the
 * file's beginning.
 */
export const HOST_SCRIPT = `set -u
${PROCESS_START}
${TREE_FUNCTION}
${REAP_FUNCTION}
${CLI_UMASK}=$(umask)
export ${CLI_UMASK}
umask 077
D=$1
shift
command exec 2>"$D/${HOST_FILE.stderr}" 2>>"$D/${HOST_FILE.stderr}" || exit 70
say() { printf '${HOST_NAME}: %s\\n' "$*" >&2; }
ended() { printf '%s\\n' "$1" >"$D/${HOST_FILE.exit}.new" && mv -f "$D/${HOST_FILE.exit}.new" "$D/${HOST_FILE.exit}" && rm -f "$D/${HOST_FILE.replacing}"; }
refuse() { say "$1"; ended ${HOST_FAILED}; exit 70; }
if [ -f "$D/${HOST_FILE.replacing}" ]; then
  # In the place of a host that could not start its CLI again: what the
  # system named as that host's and still runs is stopped first, so that no
  # two CLIs write one session, and that host's records go.
  rm -f "$D/${HOST_FILE.exit}"
  reap "$(cat "$D/${HOST_FILE.replacingOld}" 2>/dev/null)" ||
    refuse "the CLI this host takes the place of is still running, so another is not started on its session"
  rm -f "$D/${HOST_FILE.input}" "$D/${HOST_FILE.cli}" "$D/${HOST_FILE.cliStart}" "$D/${HOST_FILE.again}" "$D/${HOST_FILE.again}.new" "$D/${HOST_FILE.againMark}" "$D/${HOST_FILE.replacingOld}" &&
    cat "$D/${HOST_FILE.replacing}" >"$D/${HOST_FILE.againNow}" ||
    refuse "cannot take the place of the host that was in $D"
fi
: >>"$D/${HOST_FILE.out}" || refuse "cannot create the journal $D/${HOST_FILE.out}"
chmod 600 "$D/${HOST_FILE.stderr}" "$D/${HOST_FILE.out}" &&
  { [ ! -f "$D/${HOST_FILE.sent}" ] || chmod 600 "$D/${HOST_FILE.sent}"; } ||
  refuse "cannot make the host's files in $D its login's own (0600)"
mkfifo "$D/${HOST_FILE.input}" || refuse "cannot make the input pipe $D/${HOST_FILE.input}"
command exec 3<>"$D/${HOST_FILE.input}" || refuse "cannot open the input pipe $D/${HOST_FILE.input}"
printf '${HOST_VERSION}\\n' >"$D/${HOST_FILE.version}" || refuse "cannot record the host's version in $D/${HOST_FILE.version}"
{ started "$$" >"$D/${HOST_FILE.pidStart}.new" && [ -s "$D/${HOST_FILE.pidStart}.new" ] &&
  mv -f "$D/${HOST_FILE.pidStart}.new" "$D/${HOST_FILE.pidStart}" &&
  printf '%s\\n' "$$" >"$D/${HOST_FILE.pid}.new" && mv -f "$D/${HOST_FILE.pid}.new" "$D/${HOST_FILE.pid}"; } ||
  refuse "cannot record the host's pid and its start in $D/${HOST_FILE.pid}"
rm -f "$D/${HOST_FILE.replacing}" || refuse "cannot say that the host in $D is in place"
run() {
  /bin/sh -c '${PROCESS_START}
t=
trap "t=1" TERM
{ started "$$" >"$1/${HOST_FILE.cliStart}.new" && [ -s "$1/${HOST_FILE.cliStart}.new" ] &&
  mv -f "$1/${HOST_FILE.cliStart}.new" "$1/${HOST_FILE.cliStart}" &&
  printf "%s\\n" "$$" >"$1/${HOST_FILE.cli}.new" && mv -f "$1/${HOST_FILE.cli}.new" "$1/${HOST_FILE.cli}"; } || exit 70
[ ! -f "$1/${HOST_FILE.againNow}" ] || { cat "$1/${HOST_FILE.againNow}" && rm -f "$1/${HOST_FILE.againNow}"; } || exit 70
trap - TERM
[ -z "$t" ] || exit 143
shift
umask "$${CLI_UMASK}" || exit 70
unset ${CLI_UMASK}
if [ -n "\${${SECRET_READER}-}" ]; then eval "$${SECRET_READER}" || exit 1; fi
unset ${SECRET_READER}
command -v -- "$1" >/dev/null 2>&1 || { "$@"; exit; }
exec "$@"' ${CLI_NAME} "$D" "$@" <&3 3<&- >>"$D/${HOST_FILE.out}" &
  c=$!
  wait "$c"
  s=$?
  [ "$(cat "$D/${HOST_FILE.cli}" 2>/dev/null)" = "$c" ] ||
    refuse "cannot record the CLI's pid in $D/${HOST_FILE.cli}"
  [ ! -f "$D/${HOST_FILE.againNow}" ] ||
    refuse "cannot write the CLI's new start into the journal $D/${HOST_FILE.out}"
  return "$s"
}
again() {
  set --
  bad=
  while IFS= read -r k; do
    case $k in ''|*[!0-9]*) bad=1; break ;; esac
    IFS= read -r a || { bad=1; break; }
    while [ "$k" -gt 0 ]; do
      IFS= read -r l || { bad=1; break 2; }
      a="$a
$l"
      k=$((k - 1))
    done
    set -- "$@" "$a"
  done <"$D/${HOST_FILE.again}" || bad=1
  [ -z "$bad" ] ||
    refuse "cannot read the arguments to start the CLI again with from $D/${HOST_FILE.again}"
  mv -f "$D/${HOST_FILE.againMark}" "$D/${HOST_FILE.againNow}" ||
    refuse "cannot take the CLI's new start from $D/${HOST_FILE.againMark}"
  rm -f "$D/${HOST_FILE.again}"
  command : >"$D/${HOST_FILE.stderr}" || refuse "cannot empty $D/${HOST_FILE.stderr} for the CLI's new start"
  run "$@"
}
run "$@"
s=$?
while [ -f "$D/${HOST_FILE.again}" ]; do
  again
  s=$?
done
ended "$s"
`;

/** How long a host on its way, the first or one in another's place, is waited for, in minutes. */
const COMING_MINUTES = 2;

/** `gone`: the host in `$D` wrote how it ended, or no process answers at its `pid`. Needs `PROCESS_START`. */
const GONE_FUNCTION = `gone() { [ -f "$D/${HOST_FILE.exit}" ] || ! alive "$D/${HOST_FILE.pid}"; }`;

/**
 * `over`: the host in `$D` is over: it is `gone`, and no host is on its way in
 * its place (`replacing`). Needs `PROCESS_START`; the one test of it, for the stream
 * and for `ENDING_SCRIPT`.
 *
 * Neither file is read at the same instant as the other, and a replacement
 * moves both: DevHub writes `replacing` and only then has the old host hung
 * up, and the next host removes it only once its own `pid` is written. So
 * `replacing` is looked for after the host was found gone (looked for
 * first, it could be missing just before DevHub wrote it, and the host
 * found gone just after its hang-up: a journal ended in the middle of a
 * replacement), and the host is looked at again after `replacing` was found
 * missing (the next host may have taken its place in between, and is
 * running). A replacement takes seconds: one written longer ago than
 * `COMING_MINUTES` never came about, the machine having gone down under
 * it, and is nothing to wait for.
 */
export const OVER_FUNCTION = `${GONE_FUNCTION}
coming() { [ -f "$D/${HOST_FILE.replacing}" ] && [ -n "$(find "$D/${HOST_FILE.replacing}" -mmin -${String(COMING_MINUTES)} 2>/dev/null)" ]; }
over() { gone && ! coming && gone; }`;

/** `$0` of a journal stream. */
export const STREAM_NAME = "devhub-agent-stream";

/**
 * How a journal stream ends, as its exit status.
 *
 * Zero is not "fine" but a fact: the host is over, so the journal will not
 * grow again and whatever `tail` had not yet passed on can be read once, to
 * the end. Every other status is a reason the stream cannot go on, with its
 * sentence on stderr.
 */
export const STREAM_EXIT = {
	hostOver: 0,
	notStarted: 71,
	stateMissing: 72,
	truncated: 73,
	tailStopped: 74,
} as const;

/** How long a stream waits for a host that has not written its `pid` yet. */
export const HOST_START_SECONDS = 30;

/** How often a stream looks for its host's start and end: once a second. */
export const STREAM_POLL_TENTHS = 10;

/** Of how many of those looks one is whole (`STREAM_SCRIPT`): one in 30 seconds. */
const STREAM_WHOLE_LOOK = 30;

/**
 * Follow the journal from a byte offset. `$1` is the state directory, `$2`
 * the number of bytes already read, `$3` how often the two waits below look,
 * in tenths of a second (`STREAM_POLL_TENTHS`; the tests look more often, so
 * that a host's start and end are not each a second of every test). The
 * start wait stays `HOST_START_SECONDS` long whatever the interval.
 *
 * `tail -f` is the follower, and it is fast where it can be (kqueue on macOS,
 * inotify on GNU) and a one-second poll on busybox. Beside it runs a watchdog,
 * once a second, for the three things `tail -f` will not say:
 *
 * - **The host is over.** `tail -f` follows a file for ever, and the file
 *   stopping growing is not an ending. The watchdog sees `exit`, or a `pid`
 *   that no longer answers, and ends the stream with `hostOver`.
 * - **The journal shrank.** BSD `tail` silently starts again from the top of
 *   a truncated file, which would hand DevHub the whole conversation a second
 *   time as if it were new. The journal is append-only by contract, so a size
 *   smaller than one already seen — or than the offset asked for — is a broken
 *   invariant and ends the stream with `truncated`.
 * - **DevHub let go.** Killing a local `ssh` or `docker exec` sends nothing to
 *   the far side, where this would otherwise poll for ever. The stream's stdin
 *   is held open by DevHub and never written; EOF on it stops everything. It
 *   is read through fd 4 because an asynchronous list in a shell without job
 *   control gets `/dev/null` as its stdin.
 *
 * There is one watchdog for every Agent, idle ones too, so a look starts no
 * program: that the host has not written `exit`, and that its pid and `tail`'s
 * still answer, the shell says itself. Only when one of them does not, and on
 * one look in `STREAM_WHOLE_LOOK`, is everything looked at with programs: that
 * the pids are still the same processes, and how long the journal is. Between
 * looks it waits in `read -t` on the stdin above, where the shell has it (bash,
 * which is macOS's `sh`, and busybox) and the interval is whole seconds (all
 * that bash 3.2 takes), and in `sleep` elsewhere (dash).
 *
 * From an offset past 0, `tail` starts one byte early, at the newline that
 * ends the last line already read: its first byte is `tail`'s own word that
 * it is following, which DevHub waits for to call a lost link found again
 * (`HostLink.lines`), and checks is a newline. A host already over starts no
 * `tail` at all, so a journal read to its end is not taken for one followed.
 */
export const STREAM_SCRIPT = `set -u
${PROCESS_START}
D=$1
N=$2
T=\${3:-${STREAM_POLL_TENTHS}}
say() { printf '${STREAM_NAME}: %s\\n' "$*" >&2; }
${OVER_FUNCTION}
# A whole second is said as one: a \`sleep\` that takes no fraction still takes it.
if [ $((T % 10)) -eq 0 ]; then P=$((T / 10)); else P=$((T / 10)).$((T % 10)); fi
nap() { sleep "$P" 2>/dev/null || sleep 1; }
exec 4<&0
if [ $((T % 10)) -eq 0 ]; then
  # A shell without \`-t\` refuses the option (2); one with it reads the end (1).
  ( read -r -t 1 x </dev/null ) 2>/dev/null
  if [ $? -eq 1 ]; then nap() { read -r -t "$P" x <&4; }; fi
fi
n=0
while [ ! -f "$D/${HOST_FILE.pid}" ] && [ ! -f "$D/${HOST_FILE.exit}" ]; do
  [ -d "$D" ] || { say "there is no host state at $D"; exit ${STREAM_EXIT.stateMissing}; }
  n=$((n + 1))
  [ $((n * T)) -le $((${HOST_START_SECONDS} * 10)) ] ||
    { say "the host in $D did not start within ${HOST_START_SECONDS} seconds"; exit ${STREAM_EXIT.notStarted}; }
  nap
done
s=$(wc -c <"$D/${HOST_FILE.out}") || { say "the journal $D/${HOST_FILE.out} cannot be read"; exit ${STREAM_EXIT.stateMissing}; }
last=$((s))
[ "$last" -ge "$N" ] ||
  { say "the journal $D/${HOST_FILE.out} has $last bytes, fewer than the $N already read: it was truncated or replaced"; exit ${STREAM_EXIT.truncated}; }
if over; then exit ${STREAM_EXIT.hostOver}; fi
if [ "$N" -gt 0 ]; then F=$N; else F=1; fi
tail -c +$F -f "$D/${HOST_FILE.out}" &
t=$!
tt=$(started "$t")
me=$(started "$$")
( cat <&4 >/dev/null 2>&1; same "$t" "$tt" && kill "$t"; same "$$" "$me" && kill "$$" ) >/dev/null 2>&1 &
w=$!
ww=$(started "$w")
stop() { same "$w" "$ww" && kill "$w" 2>/dev/null; same "$t" "$tt" && kill "$t" 2>/dev/null; exit "$1"; }
n=0
while :; do
  if over; then stop ${STREAM_EXIT.hostOver}; fi
  h=
  { read -r h <"$D/${HOST_FILE.pid}"; } 2>/dev/null
  s=$(wc -c <"$D/${HOST_FILE.out}") || { say "the journal $D/${HOST_FILE.out} cannot be read"; stop ${STREAM_EXIT.stateMissing}; }
  s=$((s))
  [ "$s" -ge "$last" ] ||
    { say "the journal $D/${HOST_FILE.out} went from $last to $s bytes: it was truncated or replaced"; stop ${STREAM_EXIT.truncated}; }
  last=$s
  same "$t" "$tt" || { say "tail stopped following $D/${HOST_FILE.out}"; stop ${STREAM_EXIT.tailStopped}; }
  n=0
  while nap; n=$((n + 1)); [ "$n" -lt ${STREAM_WHOLE_LOOK} ] && [ ! -f "$D/${HOST_FILE.exit}" ] && kill -0 "$h" && kill -0 "$t"; do :; done 2>/dev/null
done
`;

/** How a write to the host refuses, as its exit status. */
export const WRITE_EXIT = {
	stateMissing: 3,
	hostGone: 4,
	/** The host cannot start its CLI again itself ("Replacing a host"). */
	notInPlace: 6,
} as const;

/** The state directory `$D` is there; without it a script says so and does nothing. */
const STATE_THERE = `[ -d "$D" ] || { echo "there is no host state at $D" >&2; exit ${WRITE_EXIT.stateMissing}; }`;

/** A line of `file` that a write was cut short in (a full disk) ended, so that what is appended next is a line of its own. */
const lineEnded = (file: string) =>
	`if [ -s "$D/${file}" ] && [ -n "$(tail -c 1 "$D/${file}")" ]; then printf '\\n' >>"$D/${file}" || exit 1; fi`;

/**
 * One line into the CLI, and into `in.log`. `$1` is the state directory; stdin
 * is `<offset>@<ms> <line>`, all of which goes to `in.log` and only the line to the
 * CLI.
 *
 * A host that has not written its `pid` yet is waited for — the first line a
 * conversation sends goes out straight after the launch, before the host has
 * had its first few milliseconds — and the wait is bounded by the write's own
 * deadline, not by anything here.
 *
 * The checks after it are what keep the write from being a silent wrong:
 * without the first, a missing FIFO would be *created* as a regular file by
 * the redirection and the line written into nowhere; without the second,
 * opening a FIFO nobody holds blocks until the deadline, and a host that is
 * gone would be reported as one that is slow.
 *
 * None of these sentences may say "is not running": that is docker's phrase
 * for a stopped container, and the container runtime reads it as one.
 */
export const WRITE_SCRIPT = `set -u
umask 077
${PROCESS_START}
${GONE_FUNCTION}
D=$1
# A host being replaced is waited for like one starting: its pipe is the next's to make.
while [ ! -f "$D/${HOST_FILE.pid}" ] || [ -f "$D/${HOST_FILE.replacing}" ]; do
  ${STATE_THERE}
  [ ! -f "$D/${HOST_FILE.exit}" ] || [ -f "$D/${HOST_FILE.replacing}" ] || { echo "the host in $D ended before it started" >&2; exit ${WRITE_EXIT.hostGone}; }
  sleep 0.1 2>/dev/null || sleep 1
done
[ -p "$D/${HOST_FILE.input}" ] || { echo "there is no input pipe at $D/${HOST_FILE.input}" >&2; exit ${WRITE_EXIT.stateMissing}; }
if gone; then
  echo "the host in $D has ended, so nothing is reading its input" >&2; exit ${WRITE_EXIT.hostGone}
fi
IFS= read -r x || { echo "the write to $D carried no line" >&2; exit 2; }
${lineEnded(HOST_FILE.sent)}
printf '%s\\n' "$x" >>"$D/${HOST_FILE.sent}" || exit 1
printf '%s\\n' "\${x#* }" >"$D/${HOST_FILE.input}"
`;

/**
 * One line of DevHub's own into `in.log`, which the CLI is not given
 * (`ownLines.ts`). `$1` is the state directory; stdin is `<offset>@<ms> <line>`.
 * It asks nothing of the host: one that is over keeps it as well.
 */
export const KEEP_SCRIPT = `set -u
umask 077
D=$1
${STATE_THERE}
IFS= read -r x || { echo "the line to keep in $D did not come whole" >&2; exit 2; }
${lineEnded(HOST_FILE.sent)}
printf '%s\\n' "$x" >>"$D/${HOST_FILE.sent}"
`;

/**
 * Have the host start its CLI again. `$1` is the state directory; stdin is the
 * number of words in the CLI's whole argv for that start, on a line, those
 * words as `argvWords` writes them, and then the mark: every line left, for
 * the journal. The arguments are read a line at a time and the mark copied
 * whole, because a mark can be long (a resumed session's past). The CLI is sent
 * SIGTERM; the host, finding `again` when it ends, appends the mark to the
 * journal and starts it again.
 *
 * `again` and its mark are the CLI's argv and a session's past, so they are
 * the person's own: 0600 (`umask 077`, and a `chmod` that says so), each
 * made new, never a leftover of an earlier restart whose mode it would keep.
 *
 * Everything the CLI started goes with it (`processTree.ts`): its tree is
 * read before the SIGTERM, and what of it is still running after the grace
 * is killed — an MCP server, a tool's background shell, a dev server it
 * started detached. A CLI that ignores SIGTERM is killed too, so the host
 * does start the next one. This waits until they have ended; what is still
 * running even then is said, with `REAP_EXIT.leftRunning`, after the CLI was
 * stopped and the restart set going.
 *
 * A host an earlier DevHub started that cannot do this is not asked to, and
 * nothing of it is signalled: `WRITE_EXIT.notInPlace`, with which host on
 * stderr, and DevHub starts a host of its own in its place ("Replacing a
 * host"). Those are a host from before restarts (no `cli`: stopping its CLI
 * would end the Agent), one that wrote no `cli.start` (nothing says the
 * process at its `cli` pid is still its CLI), one that would add the argv to
 * its own (no `version`), and one of an earlier version than `HOST_VERSION` (which reads
 * `again` otherwise, or its secrets from where DevHub no longer keeps them).
 * Like `WRITE_SCRIPT`'s, no sentence here may say "is not running".
 */
export const RESTART_SCRIPT = `set -u
umask 077
D=$1
${PROCESS_START}
${TREE_FUNCTION}
${REAP_FUNCTION}
${GONE_FUNCTION}
if gone; then
  echo "the host in $D has ended or never started, so there is no CLI to start again" >&2; exit ${WRITE_EXIT.hostGone}
fi
[ ! -f "$D/${HOST_FILE.replacing}" ] || { echo "the host in $D is already being replaced" >&2; exit 1; }
[ -f "$D/${HOST_FILE.cli}" ] ||
  { echo "the host in $D cannot start its CLI again in place: it was started by a DevHub from before restarts" >&2; exit ${WRITE_EXIT.notInPlace}; }
[ -f "$D/${HOST_FILE.cliStart}" ] ||
  { echo "the host in $D cannot start its CLI again in place: it was started by a DevHub from before the CLI's start was recorded with its pid, so nothing says the process at that pid is still its CLI" >&2; exit ${WRITE_EXIT.notInPlace}; }
[ "$(cat "$D/${HOST_FILE.version}" 2>/dev/null)" = ${HOST_VERSION} ] ||
  { echo "the host in $D cannot start its CLI again in place: it was started by an earlier DevHub, which gave its CLI its arguments or its secrets another way" >&2; exit ${WRITE_EXIT.notInPlace}; }
[ ! -f "$D/${HOST_FILE.again}" ] || { echo "the CLI in $D is already being started again" >&2; exit 1; }
IFS= read -r n || { echo "the restart of $D carried nothing" >&2; exit 2; }
case $n in ''|*[!0-9]*) echo "the restart of $D carried no count of arguments" >&2; exit 2 ;; esac
rm -f "$D/${HOST_FILE.again}.new" "$D/${HOST_FILE.againMark}" || exit 1
: >"$D/${HOST_FILE.again}.new" && chmod 600 "$D/${HOST_FILE.again}.new" || exit 1
i=0
while [ "$i" -lt "$n" ]; do
  IFS= read -r k || { echo "the restart of $D carried fewer arguments than $n" >&2; exit 2; }
  case $k in ''|*[!0-9]*) echo "the restart of $D carried an argument without its count of lines" >&2; exit 2 ;; esac
  printf '%s\\n' "$k" >>"$D/${HOST_FILE.again}.new" || exit 1
  j=0
  while [ "$j" -le "$k" ]; do
    IFS= read -r a || { echo "the restart of $D carried an argument cut short" >&2; exit 2; }
    printf '%s\\n' "$a" >>"$D/${HOST_FILE.again}.new" || exit 1
    j=$((j + 1))
  done
  i=$((i + 1))
done
cat >"$D/${HOST_FILE.againMark}" || exit 1
[ -s "$D/${HOST_FILE.againMark}" ] || { echo "the restart of $D carried no mark" >&2; exit 2; }
c=$(cat "$D/${HOST_FILE.cli}")
cs=$(cat "$D/${HOST_FILE.cliStart}")
same "$c" "$cs" ||
  { echo "the CLI in $D has ended, so there is no CLI to start again" >&2; exit 1; }
# Each with its start, so that what is stopped after the grace is what was
# read here, and not a process given one of these pids since.
known=$(tree "$c")
family=$(printf '%s\\n' "$known" | while read -r p w; do printf '%s ' "$p"; done)
case " $(echo $family) " in
  *" $c "*) ;;
  *) same "$c" "$cs" || { echo "the CLI in $D has ended, so there is no CLI to start again" >&2; exit 1; }
     echo "cannot read which processes the CLI in $D started: ps lists no process $c" >&2; exit 1 ;;
esac
mv -f "$D/${HOST_FILE.again}.new" "$D/${HOST_FILE.again}" || exit 1
{ same "$c" "$cs" && kill "$c"; } ||
  { rm -f "$D/${HOST_FILE.again}" "$D/${HOST_FILE.againMark}"; echo "the CLI in $D could not be stopped to start it again" >&2; exit 1; }
# The CLI first, alone: stopped while it writes the mark, it finishes that
# (a cat of its own) before it ends, which a SIGTERM to the cat would cut.
waited=0
while [ -n "$(living "$c")" ] && [ "$waited" -lt ${REAP_GRACE_TENTHS} ]; do tick; done
reap "$known" || { echo "the CLI in $D was stopped, but not everything it started" >&2; exit ${REAP_EXIT.leftRunning}; }
`;

/** What `REPLACE_SCRIPT` says of the process at the host's recorded pid. */
export const REPLACED = {
	/** The host is over: only what outlived it, if anything, is stopped. */
	over: "over",
	/** It is this directory's host: it and what it started are stopped. */
	identified: "identified",
	/** It is some other process: nothing is signalled. */
	unidentified: "unidentified",
} as const;

/**
 * Make ready for a new host in the place of the one in `$1` ("Replacing a
 * host"); stdin is the mark. Writes `replacing.old` (the old host's tree,
 * when the system names the process at `pid` as this directory's host) and
 * then `replacing`, and says which of `REPLACED` on stdout. It signals
 * nothing and removes nothing of the running host's: a replacement that
 * does not come about (`UNREPLACE_SCRIPT`) leaves that host as it was.
 *
 * A host that is over leaves nothing to stop but a CLI that outlived it
 * (tmux's hang-up is a signal a program may ignore): still the process
 * recorded at `cli`, it is stopped with what it started, so that no two CLIs
 * write one session.
 */
export const REPLACE_SCRIPT = `set -u
umask 077
D=$1
${PROCESS_START}
${TREE_FUNCTION}
${HOSTS_FUNCTION}
${OVER_FUNCTION}
${STATE_THERE}
! coming || { echo "the host in $D is already being replaced" >&2; exit 1; }
rm -f "$D/${HOST_FILE.replacing}" "$D/${HOST_FILE.replacing}.new" "$D/${HOST_FILE.replacingOld}" || exit 1
cat >"$D/${HOST_FILE.replacing}.new" || exit 1
[ -s "$D/${HOST_FILE.replacing}.new" ] || { echo "the replacement of the host in $D carried no mark" >&2; exit 2; }
h=$(cat "$D/${HOST_FILE.pid}" 2>/dev/null)
c=$(cat "$D/${HOST_FILE.cli}" 2>/dev/null)
if gone; then
  if [ -n "$c" ] && same "$c" "$(cat "$D/${HOST_FILE.cliStart}" 2>/dev/null)"; then tree "$c"; fi >"$D/${HOST_FILE.replacingOld}" || exit 1
  found=${REPLACED.over}
elif hosts "$h" "$D"; then
  tree "$h" >"$D/${HOST_FILE.replacingOld}" || exit 1
  found=${REPLACED.identified}
else
  : >"$D/${HOST_FILE.replacingOld}" || exit 1
  found=${REPLACED.unidentified}
fi
mv -f "$D/${HOST_FILE.replacing}.new" "$D/${HOST_FILE.replacing}" || exit 1
echo "$found"
`;

/** A replacement that did not come about: the host in `$1` is as it was. */
export const UNREPLACE_SCRIPT = `rm -f "$1/${HOST_FILE.replacing}" "$1/${HOST_FILE.replacing}.new" "$1/${HOST_FILE.replacingOld}"
`;

/** Everything DevHub has written to the host. `$1` is the state directory. */
export const SENT_LOG_SCRIPT = `D=$1
${STATE_THERE}
[ -f "$D/${HOST_FILE.sent}" ] || exit 0
exec cat -- "$D/${HOST_FILE.sent}"
`;

/** How long the journal is, in bytes: 0 when there is none yet. */
export const JOURNAL_SIZE_SCRIPT = `[ -f "$1/${HOST_FILE.out}" ] || { echo 0; exit 0; }; exec wc -c < "$1/${HOST_FILE.out}"`;

/** The journal from its `$2`th byte, counted from 1, to its end. */
export const JOURNAL_END_SCRIPT = `exec tail -c "+$2" -- "$1/${HOST_FILE.out}"`;

/**
 * What a DevHub attaching again knows of how long the Agent has sat, by this
 * machine's clock: on the first line, the seconds since `out` or `in.log`
 * last changed; on a second, when DevHub left one, the `idle` record's
 * journal offset and the seconds since the time it names. Nothing when there
 * is no journal.
 */
export const LAST_ACTIVITY_SCRIPT = `[ -f "$1/${HOST_FILE.out}" ] || exit 0
m() { ${statOf(["mtime"], '"$1"')}; }
n=$(date +%s) || exit 1
a=$(m "$1/${HOST_FILE.out}") || exit 1
if [ -f "$1/${HOST_FILE.sent}" ]; then b=$(m "$1/${HOST_FILE.sent}") || exit 1; [ "$b" -le "$a" ] || a=$b; fi
echo $(( n - a ))
[ -f "$1/${HOST_FILE.idle}" ] || exit 0
read -r o t <"$1/${HOST_FILE.idle}" || exit 1
echo "$o $(( n - t ))"
`;

/**
 * DevHub's record that the conversation became idle at journal offset `$2`,
 * `$3` seconds ago, by this machine's clock: `idle`, replaced whole.
 */
export const MARK_IDLE_SCRIPT = `t=$(( $(date +%s) - $3 )) || exit 1
printf '%s %s\\n' "$2" "$t" >"$1/${HOST_FILE.idle}.new" || exit 1
exec mv -f "$1/${HOST_FILE.idle}.new" "$1/${HOST_FILE.idle}"
`;

/** How many bytes of `err` an ending carries. */
export const STDERR_TAIL_BYTES = 4096;

/** How each line that says the CLI is not running begins. */
const SLEEP_LINE = lineStart("devhub_sleep");
const OVER_LINE = lineStart("devhub_over");

/** What `OVER_SCRIPT` says when it wrote nothing. */
export const OVER_SAID = {
	/** The host is not over. */
	running: "running",
	/** The journal said so already. */
	known: "known",
} as const;

/**
 * Say in the journal that the host is over. `$1` is the state directory, `$2`
 * `again` to say it whatever the journal says last (a start of the CLI again
 * that came to nothing); stdin is the line. Only for a host that is over, and
 * only once: a journal that ends on a sleep, or on this, says already that no
 * CLI runs. A line the CLI was cut short in is ended first, so that this one
 * is a line of its own. A host that never came to write anything has its
 * `exit` written for it, so that nothing waits for it to start. Says
 * `running` when the host is not over, `known` when the journal said it
 * already; the line is read then too, since a program that succeeds with its
 * input unread is a failed write to whoever sent it (`childRun.ts`).
 */
export const OVER_SCRIPT = `set -u
umask 077
D=$1
${PROCESS_START}
${OVER_FUNCTION}
${STATE_THERE}
over || { cat >/dev/null; echo ${OVER_SAID.running}; exit 0; }
if [ "\${2-}" != again ]; then
  case "$(tail -n 1 "$D/${HOST_FILE.out}" 2>/dev/null | cut -c 1-${String(Math.max(SLEEP_LINE.length, OVER_LINE.length))})" in
    '${SLEEP_LINE}'*|'${OVER_LINE}'*) cat >/dev/null; echo ${OVER_SAID.known}; exit 0 ;;
  esac
fi
[ -f "$D/${HOST_FILE.pid}" ] || [ -f "$D/${HOST_FILE.exit}" ] || echo ${HOST_FAILED} >"$D/${HOST_FILE.exit}" || exit 1
${lineEnded(HOST_FILE.out)}
cat >>"$D/${HOST_FILE.out}"
`;

/** The first line `ENDING_SCRIPT` says; after `exited`, what the host wrote in `exit`. */
export const ENDING = {
	missing: "missing",
	starting: "starting",
	running: "running",
	vanished: "vanished",
	exited: "exit ",
} as const;

/**
 * How the host ended, and the end of its stderr. `$1` is the state directory.
 *
 * The first line is the verdict — `missing`, `starting` (it has written
 * neither its `pid` nor an `exit`, and the directory is as young as a host on
 * its way: `COMING_MINUTES`), `running`, `vanished` or `exit
 * <what the host wrote>` — and everything after it is the tail of `err`.
 * `exit` is looked for again once the host is found gone: a host writes it
 * as its last act, so it can be written between the first look and the
 * check that the host is alive, and that host ended as it says, not
 * vanished. A host being replaced (`replacing`) is running: the next one is
 * on its way.
 */
export const ENDING_SCRIPT = `D=$1
${PROCESS_START}
${OVER_FUNCTION}
[ -d "$D" ] || { echo ${ENDING.missing}; exit 0; }
if [ ! -f "$D/${HOST_FILE.pid}" ] && [ ! -f "$D/${HOST_FILE.exit}" ] && [ -n "$(find "$D" -maxdepth 0 -mmin -${String(COMING_MINUTES)} 2>/dev/null)" ]; then echo ${ENDING.starting}
elif ! over; then echo ${ENDING.running}
elif [ -f "$D/${HOST_FILE.exit}" ]; then printf '${ENDING.exited}%s\\n' "$(cat "$D/${HOST_FILE.exit}")"
else echo ${ENDING.vanished}
fi
[ ! -f "$D/${HOST_FILE.stderr}" ] || exec tail -c ${STDERR_TAIL_BYTES} "$D/${HOST_FILE.stderr}"
`;
