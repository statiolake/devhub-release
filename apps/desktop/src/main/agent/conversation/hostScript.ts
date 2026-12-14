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
 * script that `exec`s it, `launchScript` in `terminal/tmux.ts`: tmux's own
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
 * before the launch and removes it after the Agent is over; the host only
 * ever creates files in it.
 *
 * - `out`    the CLI's stdout, appended to, never truncated. The journal.
 *            A launch that resumes a session DevHub has to draw the past of
 *            writes that past here first, before the host starts
 *            (`resume.ts`, `seedJournal`); everything after it is the CLI's.
 * - `err`    the CLI's stderr, and the host's own complaints, prefixed
 *            `devhub-agent-host:`.
 * - `in`     a FIFO; the CLI's stdin. The host holds it open for reading and
 *            writing, so the CLI never sees EOF and a writer never blocks on
 *            open while the host is alive.
 * - `in.log` every line DevHub wrote to `in`, appended by the writer, each
 *            after the journal offset the conversation had read when it
 *            wrote it: `<offset> <line>`. A replay puts every written line
 *            back where it was written, which the lines alone cannot say.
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
 * - `version` written before `pid`: `3`, a host whose `again` is the CLI's
 *            whole argv in words of any number of lines (`ARGV_WORDS`). A
 *            `2` (an earlier DevHub's) reads `again` one word per line, so it
 *            is restarted only on an argv with no newline in it. A host
 *            without one (earlier still, which added `again` to the argv it
 *            was started with) is refused a restart rather than started on
 *            two sessions' arguments.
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
 * - `exit`   written (atomically) once, when the host is over (the CLI ended
 *            with no `again` waiting): the CLI's exit status as a decimal (128 + n for a signal, as `sh` reports it),
 *            or the word `host` when the host itself could not start the CLI
 *            — the reason is then the last line of `err`.
 *
 * No `exit` and no live `pid` means the host was killed: tmux killed the
 * session (DevHub's Stop, or a person's `kill-session`) or the machine went
 * down. That is the one way to tell "stopped" from "ended".
 */

import {
	REAP_EXIT,
	REAP_FUNCTION,
	REAP_GRACE_TENTHS,
	TREE_FUNCTION,
} from "../../terminal/processTree.js";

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
 * (`secretReaderLines`): where each is, never a value. The shell a CLI is
 * started through runs them before each start, the first and every restart,
 * so a key put in the store since is the one the CLI gets; then it takes the
 * variable away, and the CLI never sees it.
 */
export const SECRET_READER = "DEVHUB_SECRET_READER";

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
 *
 * `alive FILE`: the process whose pid `FILE` holds is running, and is the one
 * that started when `FILE.start` says. A host an earlier DevHub started wrote
 * no `.start`; its pid is taken as it was then, by `kill -0` alone.
 *
 * `same PID WORD`: the process at PID is still the one that started at WORD.
 *
 * No single quote in it: the host defines it again inside the single-quoted
 * script its CLI is started through.
 */
export const PROCESS_START = `started() {
  if [ -r "/proc/$1/stat" ]; then
    _st=$(cat "/proc/$1/stat" 2>/dev/null) && _st=\${_st##*") "} &&
      set -- $_st && shift 19 && printf "%s\\n" "$1"
  else
    LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null
  fi
}
same() { [ -n "$2" ] && [ "$(started "$1")" = "$2" ]; }
alive() {
  _pid=$(cat "$1" 2>/dev/null) && [ -n "$_pid" ] && kill -0 "$_pid" 2>/dev/null || return 1
  [ ! -f "$1.start" ] || same "$_pid" "$(cat "$1.start" 2>/dev/null)"
}`;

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
 */
export const HOST_SCRIPT = `set -u
${PROCESS_START}
${CLI_UMASK}=$(umask)
export ${CLI_UMASK}
umask 077
D=$1
shift
command exec 2>>"$D/err" || exit 70
say() { printf 'devhub-agent-host: %s\\n' "$*" >&2; }
ended() { printf '%s\\n' "$1" >"$D/exit.new" && mv -f "$D/exit.new" "$D/exit"; }
refuse() { say "$1"; ended host; exit 70; }
chmod 700 "$D" || refuse "cannot make $D its login's own (0700)"
: >>"$D/out" || refuse "cannot create the journal $D/out"
chmod 600 "$D/err" "$D/out" &&
  { [ ! -f "$D/in.log" ] || chmod 600 "$D/in.log"; } ||
  refuse "cannot make the host's files in $D its login's own (0600)"
mkfifo "$D/in" || refuse "cannot make the input pipe $D/in"
command exec 3<>"$D/in" || refuse "cannot open the input pipe $D/in"
printf '3\\n' >"$D/version" || refuse "cannot record the host's version in $D/version"
{ started "$$" >"$D/pid.start.new" && [ -s "$D/pid.start.new" ] &&
  mv -f "$D/pid.start.new" "$D/pid.start" &&
  printf '%s\\n' "$$" >"$D/pid.new" && mv -f "$D/pid.new" "$D/pid"; } ||
  refuse "cannot record the host's pid and its start in $D/pid"
run() {
  /bin/sh -c '${PROCESS_START}
t=
trap "t=1" TERM
{ started "$$" >"$1/cli.start.new" && [ -s "$1/cli.start.new" ] &&
  mv -f "$1/cli.start.new" "$1/cli.start" &&
  printf "%s\\n" "$$" >"$1/cli.new" && mv -f "$1/cli.new" "$1/cli"; } || exit 70
[ ! -f "$1/again.now" ] || { cat "$1/again.now" && rm -f "$1/again.now"; } || exit 70
trap - TERM
[ -z "$t" ] || exit 143
shift
umask "$${CLI_UMASK}" || exit 70
unset ${CLI_UMASK}
if [ -n "\${${SECRET_READER}-}" ]; then eval "$${SECRET_READER}" || exit 1; fi
unset ${SECRET_READER}
command -v -- "$1" >/dev/null 2>&1 || { "$@"; exit; }
exec "$@"' ${CLI_NAME} "$D" "$@" <&3 3<&- >>"$D/out" &
  c=$!
  wait "$c"
  s=$?
  [ "$(cat "$D/cli" 2>/dev/null)" = "$c" ] ||
    refuse "cannot record the CLI's pid in $D/cli"
  [ ! -f "$D/again.now" ] ||
    refuse "cannot write the CLI's new start into the journal $D/out"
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
  done <"$D/again" || bad=1
  [ -z "$bad" ] ||
    refuse "cannot read the arguments to start the CLI again with from $D/again"
  mv -f "$D/again.mark" "$D/again.now" ||
    refuse "cannot take the CLI's new start from $D/again.mark"
  rm -f "$D/again"
  run "$@"
}
run "$@"
s=$?
while [ -f "$D/again" ]; do
  again
  s=$?
done
ended "$s"
`;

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
say() { printf 'devhub-agent-stream: %s\\n' "$*" >&2; }
# A whole second is said as one: a \`sleep\` that takes no fraction still takes it.
if [ $((T % 10)) -eq 0 ]; then P=$((T / 10)); else P=$((T / 10)).$((T % 10)); fi
nap() { sleep "$P" 2>/dev/null || sleep 1; }
n=0
while [ ! -f "$D/pid" ]; do
  [ -d "$D" ] || { say "there is no host state at $D"; exit ${STREAM_EXIT.stateMissing}; }
  if [ -f "$D/exit" ]; then
    say "the host in $D ended before it started: $(tail -n 1 "$D/err" 2>/dev/null)"
    exit ${STREAM_EXIT.notStarted}
  fi
  n=$((n + 1))
  [ $((n * T)) -le $((${HOST_START_SECONDS} * 10)) ] ||
    { say "the host in $D did not start within ${HOST_START_SECONDS} seconds"; exit ${STREAM_EXIT.notStarted}; }
  nap
done
pid=$(cat "$D/pid") || { say "the host's pid in $D cannot be read"; exit ${STREAM_EXIT.stateMissing}; }
s=$(wc -c <"$D/out") || { say "the journal $D/out cannot be read"; exit ${STREAM_EXIT.stateMissing}; }
last=$((s))
[ "$last" -ge "$N" ] ||
  { say "the journal $D/out has $last bytes, fewer than the $N already read: it was truncated or replaced"; exit ${STREAM_EXIT.truncated}; }
if [ -f "$D/exit" ] || ! alive "$D/pid"; then exit ${STREAM_EXIT.hostOver}; fi
if [ "$N" -gt 0 ]; then F=$N; else F=1; fi
exec 4<&0
tail -c +$F -f "$D/out" &
t=$!
tt=$(started "$t")
me=$(started "$$")
( cat <&4 >/dev/null 2>&1; same "$t" "$tt" && kill "$t"; same "$$" "$me" && kill "$$" ) >/dev/null 2>&1 &
w=$!
ww=$(started "$w")
stop() { same "$w" "$ww" && kill "$w" 2>/dev/null; same "$t" "$tt" && kill "$t" 2>/dev/null; exit "$1"; }
while :; do
  if [ -f "$D/exit" ] || ! alive "$D/pid"; then stop ${STREAM_EXIT.hostOver}; fi
  s=$(wc -c <"$D/out") || { say "the journal $D/out cannot be read"; stop ${STREAM_EXIT.stateMissing}; }
  s=$((s))
  [ "$s" -ge "$last" ] ||
    { say "the journal $D/out went from $last to $s bytes: it was truncated or replaced"; stop ${STREAM_EXIT.truncated}; }
  last=$s
  same "$t" "$tt" || { say "tail stopped following $D/out"; stop ${STREAM_EXIT.tailStopped}; }
  nap
done
`;

/** How a write to the host refuses, as its exit status. */
export const WRITE_EXIT = { stateMissing: 3, hostGone: 4 } as const;

/**
 * One line into the CLI, and into `in.log`. `$1` is the state directory; stdin
 * is `<offset> <line>`, all of which goes to `in.log` and only the line to the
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
D=$1
while [ ! -f "$D/pid" ]; do
  [ -d "$D" ] || { echo "there is no host state at $D" >&2; exit ${WRITE_EXIT.stateMissing}; }
  [ ! -f "$D/exit" ] || { echo "the host in $D ended before it started" >&2; exit ${WRITE_EXIT.hostGone}; }
  sleep 0.1 2>/dev/null || sleep 1
done
[ -p "$D/in" ] || { echo "there is no input pipe at $D/in" >&2; exit ${WRITE_EXIT.stateMissing}; }
if [ -f "$D/exit" ] || ! alive "$D/pid"; then
  echo "the host in $D has ended, so nothing is reading its input" >&2; exit ${WRITE_EXIT.hostGone}
fi
IFS= read -r x || { echo "the write to $D carried no line" >&2; exit 2; }
printf '%s\\n' "$x" >>"$D/in.log" || exit 1
printf '%s\\n' "\${x#* }" >"$D/in"
`;

/**
 * Have the host start its CLI again. `$1` is the state directory; stdin is the
 * number of words in the CLI's whole argv for that start, on a line, those
 * words as `argvWords` writes them, and then the mark: every line left, for
 * the journal. The arguments are read a line at a time and the mark copied
 * whole, because a mark can be long (a resumed session's past). A host of
 * version `3` is given the words as they came; one of version `2` reads
 * `again` a word a line, so it is given that, and an argument of more than
 * one line is refused it rather than started as several. The CLI is sent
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
 * A host from before restarts (no `cli`) is refused rather than left to end
 * the Agent when its CLI is stopped, and one that would add the argv to its
 * own (no `version`) rather than started on two sessions' arguments. Like
 * `WRITE_SCRIPT`'s, no sentence here may say "is not running".
 */
export const RESTART_SCRIPT = `set -u
umask 077
D=$1
${PROCESS_START}
${TREE_FUNCTION}
${REAP_FUNCTION}
if [ ! -f "$D/pid" ] || [ -f "$D/exit" ] || ! alive "$D/pid"; then
  echo "the host in $D has ended or never started, so there is no CLI to start again" >&2; exit ${WRITE_EXIT.hostGone}
fi
[ -f "$D/cli" ] ||
  { echo "the host in $D cannot start its CLI again: it was started by a DevHub from before restarts" >&2; exit 1; }
[ -f "$D/cli.start" ] ||
  { echo "the host in $D cannot start its CLI again: it was started by a DevHub from before the CLI's start was recorded with its pid, so DevHub cannot tell its CLI from another process that has the pid since. Stop the Agent and start it again" >&2; exit 1; }
v=$(cat "$D/version" 2>/dev/null)
[ "$v" = 3 ] || [ "$v" = 2 ] ||
  { echo "the host in $D cannot start its CLI again: it was started by a DevHub from before a restart gave the CLI's whole argv. Stop the Agent and start it again" >&2; exit 1; }
[ ! -f "$D/again" ] || { echo "the CLI in $D is already being started again" >&2; exit 1; }
IFS= read -r n || { echo "the restart of $D carried nothing" >&2; exit 2; }
case $n in ''|*[!0-9]*) echo "the restart of $D carried no count of arguments" >&2; exit 2 ;; esac
rm -f "$D/again.new" "$D/again.mark" || exit 1
: >"$D/again.new" && chmod 600 "$D/again.new" || exit 1
i=0
while [ "$i" -lt "$n" ]; do
  IFS= read -r k || { echo "the restart of $D carried fewer arguments than $n" >&2; exit 2; }
  case $k in ''|*[!0-9]*) echo "the restart of $D carried an argument without its count of lines" >&2; exit 2 ;; esac
  if [ "$v" = 2 ]; then
    [ "$k" -eq 0 ] ||
      { echo "the host in $D cannot start its CLI again on an argument of more than one line: it was started by a DevHub from before restarts carried those. Stop the Agent and start it again" >&2; exit 1; }
  else
    printf '%s\\n' "$k" >>"$D/again.new" || exit 1
  fi
  j=0
  while [ "$j" -le "$k" ]; do
    IFS= read -r a || { echo "the restart of $D carried an argument cut short" >&2; exit 2; }
    printf '%s\\n' "$a" >>"$D/again.new" || exit 1
    j=$((j + 1))
  done
  i=$((i + 1))
done
cat >"$D/again.mark" || exit 1
[ -s "$D/again.mark" ] || { echo "the restart of $D carried no mark" >&2; exit 2; }
c=$(cat "$D/cli")
cs=$(cat "$D/cli.start")
same "$c" "$cs" ||
  { echo "the CLI in $D has ended, so there is no CLI to start again" >&2; exit 1; }
family=$(tree "$c")
# Each with its start, so that what is stopped after the grace is what was
# read here, and not a process given one of these pids since.
known=$(for p in $family; do printf '%s %s\\n' "$p" "$(started "$p")"; done)
case " $(echo $family) " in
  *" $c "*) ;;
  *) same "$c" "$cs" || { echo "the CLI in $D has ended, so there is no CLI to start again" >&2; exit 1; }
     echo "cannot read which processes the CLI in $D started: ps lists no process $c" >&2; exit 1 ;;
esac
mv -f "$D/again.new" "$D/again" || exit 1
{ same "$c" "$cs" && kill "$c"; } ||
  { rm -f "$D/again" "$D/again.mark"; echo "the CLI in $D could not be stopped to start it again" >&2; exit 1; }
# The CLI first, alone: stopped while it writes the mark, it finishes that
# (a cat of its own) before it ends, which a SIGTERM to the cat would cut.
waited=0
while [ -n "$(living "$c")" ] && [ "$waited" -lt ${REAP_GRACE_TENTHS} ]; do tick; done
reap $(printf '%s\\n' "$known" | while read -r p w; do same "$p" "$w" && printf '%s ' "$p"; done) || { echo "the CLI in $D was stopped, but not everything it started" >&2; exit ${REAP_EXIT.leftRunning}; }
`;

/** Everything DevHub has written to the host. `$1` is the state directory. */
export const SENT_LOG_SCRIPT = `D=$1
[ -d "$D" ] || { echo "there is no host state at $D" >&2; exit ${WRITE_EXIT.stateMissing}; }
[ -f "$D/in.log" ] || exit 0
exec cat -- "$D/in.log"
`;

/** How many bytes of `err` an ending carries. */
export const STDERR_TAIL_BYTES = 4096;

/**
 * How the host ended, and the end of its stderr. `$1` is the state directory.
 *
 * The first line is the verdict — `missing`, `running`, `vanished` or `exit
 * <what the host wrote>` — and everything after it is the tail of `err`.
 * `exit` is looked for again once the host is found gone: a host writes it
 * as its last act, so it can be written between the first look and the
 * check that the host is alive, and that host ended as it says, not
 * vanished.
 */
export const ENDING_SCRIPT = `D=$1
${PROCESS_START}
[ -d "$D" ] || { echo missing; exit 0; }
if [ -f "$D/exit" ]; then printf 'exit %s\\n' "$(cat "$D/exit")"
elif [ -f "$D/pid" ] && alive "$D/pid"; then echo running
elif [ -f "$D/exit" ]; then printf 'exit %s\\n' "$(cat "$D/exit")"
else echo vanished
fi
[ ! -f "$D/err" ] || exec tail -c ${STDERR_TAIL_BYTES} "$D/err"
`;
