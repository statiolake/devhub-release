/**
 * A terminal whose shell runs in a container: the command its PTY runs, and
 * the question of what runs in front of it in there. The machine sees only
 * `docker` in front, idle shell or build alike, so the container is asked.
 */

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
 * (`PathMap.toToolchain`), and `mark` a word no other terminal has: what its
 * shell is found by in the container (`containerJobsArgv`).
 */
export function containerTerminalArgv(input: {
	readonly docker: string;
	readonly containerId: string;
	readonly user: string | undefined;
	readonly folder: string;
	readonly mark: string;
}): readonly string[] {
	return [
		input.docker,
		"exec",
		"-it",
		...(input.user === undefined ? [] : ["-u", input.user]),
		"-e",
		`${MARK}=${input.mark}`,
		"-w",
		input.folder,
		input.containerId,
		"/bin/sh",
		"-c",
		CONTAINER_SHELL_SCRIPT,
		"devhub-container-shell",
	];
}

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

/**
 * The command that asks what a container terminal runs in its container, from the terminal's own command line as `ps` gives it
 * (`containerTerminalArgv`), its `docker` behind an interpreter when that is a
 * script; undefined for any other command line.
 */
export function containerJobsArgv(line: string): readonly string[] | undefined {
	const read = new RegExp(
		`^(?:\\S+ )?(/.+?) exec -it (?:-u (\\S+) )?-e ${MARK}=(\\S+) -w .+? (\\S+) /bin/sh -c `,
		"u",
	).exec(line);
	if (read === null) return undefined;
	const [, docker = "", user, mark = "", container = ""] = read;
	return [
		docker,
		"exec",
		...(user === undefined ? [] : ["-u", user]),
		container,
		"/bin/sh",
		"-c",
		CONTAINER_JOBS_SCRIPT,
		"devhub-container-jobs",
		mark,
	];
}
