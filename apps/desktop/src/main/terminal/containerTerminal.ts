/**
 * A terminal whose shell runs in a container, and what runs in front of it in
 * there (`docs/container-workspaces.md`, "Both shells").
 */

import { asRecord } from "../../model/record.js";
import { machineScript } from "../runtime/machineScript.js";

/** All that is needed to ask the container about a terminal, as it was made. */
export interface ContainerTerminal {
	/** As the machine resolved it. */
	readonly docker: string;
	readonly containerId: string;
	/** Absent, the container's own default. */
	readonly user?: string;
	/** A word no other terminal has: what its shell is found by in the container. */
	readonly mark: string;
}

/** As the window's option keeps it, across DevHubs. */
export function containerTerminalText(terminal: ContainerTerminal): string {
	return JSON.stringify(terminal);
}

/** Undefined when `text` does not say what one is. */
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
 * The shell of the user it runs as, else `/bin/sh`: for a user whose shell is
 * `nologin` or `false` (a service account) too, since a person who asked for a
 * terminal wants one.
 */
export const CONTAINER_SHELL_SCRIPT =
	's=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7); ' +
	'case "$s" in ""|*/nologin|*/false) s=/bin/sh;; esac; ' +
	'[ -x "$s" ] || s=/bin/sh; exec "$s"';

/**
 * Nothing is needed of the container: no tmux, no DevHub. `folder` is the
 * Workspace's as the container names it (`PathMap.toToolchain`).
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

/** `docker exec`'s words for who it runs as. */
export const asUser = ({
	user,
}: {
	readonly user?: string | undefined;
}): readonly string[] => (user === undefined ? [] : ["-u", user]);

/**
 * Prints the command line of what runs in front of the terminal marked `$1`,
 * then on a second line that of a job Ctrl-Z stopped there, when there is one;
 * nothing when it finds no such terminal.
 *
 * The terminal's shell leads a session with a terminal (`stat`: session,
 * `tty_nr`); of those with the mark it is the one that started first
 * (`starttime`), since what it starts has the mark too, a tmux's panes
 * included. `/proc` and POSIX `sh`, `tr` and `grep`: a container need not have
 * `ps`.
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
