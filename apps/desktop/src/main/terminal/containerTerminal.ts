/**
 * A terminal whose shell runs in a container: the command its PTY runs, and
 * the question of what runs in front of it in there. The machine sees only
 * `docker` in front, idle shell or build alike, so the container is asked.
 */

import { asRecord } from "../../model/record.js";
import { machineScript } from "../runtime/machineScript.js";

/**
 * A container terminal as it was made: all that is needed to ask the
 * container about it. The PTY keeps it (`PtySpec.context`), so nothing reads
 * it back from a command line.
 */
export interface ContainerTerminal {
	/** `docker`, as the machine resolved it. */
	readonly docker: string;
	readonly containerId: string;
	/** Who it runs as; absent, the container's own default. */
	readonly user?: string;
	/** A word no other terminal has: what its shell is found by in the container. */
	readonly mark: string;
}

/** `terminal` as its window's option keeps it, across DevHubs (`readContainerTerminal`). */
export function containerTerminalText(terminal: ContainerTerminal): string {
	return JSON.stringify(terminal);
}

/** `containerTerminalText`'s text, read; undefined when it does not say what one is. */
export function readContainerTerminal(
	text: string,
): ContainerTerminal | undefined {
	let said: Record<string, unknown> | undefined;
	try {
		said = asRecord(JSON.parse(text));
	} catch {
		return undefined;
	}
	const { docker, containerId, user, mark } = said ?? {};
	return typeof docker === "string" &&
		typeof containerId === "string" &&
		typeof mark === "string" &&
		(user === undefined || typeof user === "string")
		? { docker, containerId, mark, ...(user === undefined ? {} : { user }) }
		: undefined;
}

/** The variable that marks a container terminal's shell, and all it starts. */
const MARK = "DEVHUB_TERMINAL";

/**
 * The script the container terminal's `docker exec` runs: the shell of the
 * user it runs as (`getent passwd`, by uid), else `/bin/sh`. A user whose
 * shell is `nologin` or `false` (a service account) gets `/bin/sh` too, since
 * a person who asked for a terminal wants one. One argv word, with no part of
 * it from anywhere but here.
 */
export const CONTAINER_SHELL_SCRIPT =
	's=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7); ' +
	'case "$s" in ""|*/nologin|*/false) s=/bin/sh;; esac; ' +
	'[ -x "$s" ] || s=/bin/sh; exec "$s"';

/**
 * The command of a container terminal's tmux window: `docker exec -it [-u
 * <user>] -e DEVHUB_TERMINAL=<mark> -w <folder> <id> /bin/sh -c <script>`, with `docker` as the
 * machine resolved it. tmux runs it on the machine (this Mac, or the host
 * over ssh), so nothing is needed of the container: no tmux, no DevHub.
 * `folder` is the Workspace's folder as the container names it
 * (`PathMap.toToolchain`).
 */
export function containerTerminalArgv(
	terminal: ContainerTerminal,
	folder: string,
): readonly string[] {
	return [
		terminal.docker,
		"exec",
		"-it",
		...asUser(terminal),
		"-e",
		`${MARK}=${terminal.mark}`,
		"-w",
		folder,
		terminal.containerId,
		...machineScript(CONTAINER_SHELL_SCRIPT, [], "devhub-container-shell"),
	];
}

/** `docker exec`'s words for who it runs as; `user` undefined: the container's own. */
export const asUser = ({
	user,
}: {
	readonly user?: string | undefined;
}): readonly string[] => (user === undefined ? [] : ["-u", user]);

/**
 * Prints the command line of what runs in front of the terminal marked `$1`,
 * then on a second line that of a job Ctrl-Z stopped there, when there is one
 * (`TerminalJobs`); nothing when it finds no such terminal. The terminal's shell leads a session with a
 * terminal (`stat`: session, `tty_nr`); of those with the mark it is the one
 * that started first (`starttime`), since what it starts has the mark too, a
 * tmux's panes included. `/proc` and POSIX `sh`, `tr` and `grep`: a container
 * need not have `ps`.
 */
const CONTAINER_JOBS_SCRIPT = `first=; front=; tty=; stopped=
for d in /proc/[0-9]*; do
  { read -r stat < "$d/stat"; } 2>/dev/null || continue
  pid=\${d#/proc/}
  set -- "$1" \${stat##*) }
  [ "$5" = "$pid" ] && [ "$6" != 0 ] || continue
  { tr '\\0' '\\n' < "$d/environ" | grep -qxF "${MARK}=$1"; } 2>/dev/null || continue
  [ -z "$first" ] || [ "\${21}" -lt "$first" ] || continue
  first=\${21}; front=$7; tty=$6
done
[ "\${front:-0}" -gt 0 ] || exit 1
for d in /proc/[0-9]*; do
  { read -r stat < "$d/stat"; } 2>/dev/null || continue
  set -- \${stat##*) }
  [ "$1" = T ] && [ "$5" = "$tty" ] || continue
  if [ -z "$stopped" ] || [ "$3" = "\${d#/proc/}" ]; then stopped=\${d#/proc/}; fi
done
for pid in $front $stopped; do
  tr '\\0\\n' '  ' < "/proc/$pid/cmdline" && echo
done`;

/** The command that asks the container what `terminal` runs in it. */
export function containerJobsArgv(
	terminal: ContainerTerminal,
): readonly string[] {
	return [
		terminal.docker,
		"exec",
		...asUser(terminal),
		terminal.containerId,
		...machineScript(
			CONTAINER_JOBS_SCRIPT,
			[terminal.mark],
			"devhub-container-jobs",
		),
	];
}
