/**
 * How a script of DevHub's with values in it is run on a machine, wherever
 * it runs (`Runtime.exec`, a stream, `RemoteShellRuntime.sh`): its text is
 * the same every time, and each value is an argument the script reads as
 * `"$1"`, `"$2"`. A value is never written into the text: there it is read
 * by the shell, and a name with a quote or a `$(…)` in it would be run. Its
 * environment is the request's (`ExecRequest.env`).
 */

import { endedAs } from "../../model/endedWords.js";
import type { ExecResult } from "./runtime.js";
import { programWhy } from "../../model/programSaid.js";

/**
 * The argv of `script` with `args`. `name` is its `$0`: what a process
 * listing shows it as, and what a script that looks for its own kind finds.
 */
export function machineScript(
	script: string,
	args: readonly string[] = [],
	name = "sh",
): string[] {
	return ["/bin/sh", "-c", script, name, ...args];
}

/** What `stat` says of a file: in GNU's and busybox's spelling, and in BSD's. */
const STAT = {
	/** Epoch seconds. */
	mtime: ["%Y", "%m"],
	size: ["%s", "%z"],
	path: ["%n", "%N"],
} as const;

/**
 * The command that writes `fields` of each of `files` (as the script names
 * them: `"$1"`, `"$@"`), a line each, on any machine. It has no single quote,
 * so it can stand between them.
 */
export function statOf(
	fields: readonly (keyof typeof STAT)[],
	files: string,
): string {
	const [gnu, bsd] = [0, 1].map((at) =>
		fields.map((field) => STAT[field][at]).join(" "),
	);
	return `stat -c "${gnu}" -- ${files} 2>/dev/null || stat -f "${bsd}" -- ${files}`;
}

/** A script's answer about `path` that is none of the words it has. */
export function unknownAnswer(word: string, path: string): Error {
	return new Error(`the machine answered "${word}" about ${path}`);
}

/** Why a command failed: the line of its stderr that says it, else how it ended. */
export function whyFailed(
	result: Pick<ExecResult, "code" | "stderr"> &
		Partial<Pick<ExecResult, "signal">>,
): string {
	return programWhy(result.stderr) || endedAs(result);
}

/**
 * What a script of DevHub's own runs in, where it calls nothing but the
 * system's programs (`sh`, `ps`, `tail`, `awk`): where macOS and Linux keep
 * them, and NixOS, which has them in its current system. It needs neither the
 * login shell's answer nor anything of the environment DevHub was started in.
 */
export const SYSTEM_ENVIRONMENT: Readonly<Record<string, string>> =
	Object.freeze({
		PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin",
	});

/**
 * `every_process -o …`: `ps` of every process on the machine, its columns as
 * asked. BusyBox's lists every process and refuses `-A`; any other without it
 * lists only this terminal's, so which it is is asked, not tried: a `ps -A`
 * that failed for another reason would be taken for a machine with next to
 * nothing running.
 */
export const EVERY_PROCESS_FUNCTION = `every_process() {
  case $(ps --help 2>&1) in
    *BusyBox*) ps "$@" ;;
    *) ps -A "$@" ;;
  esac
}`;
