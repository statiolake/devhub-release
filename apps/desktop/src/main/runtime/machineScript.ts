/**
 * How a script of DevHub's with values in it is run on a machine, wherever
 * it runs (`Runtime.exec`, a stream, `RemoteShellRuntime.sh`): its text is
 * the same every time, and each value is an argument the script reads as
 * `"$1"`, `"$2"`. A value is never written into the text: there it is read
 * by the shell, and a name with a quote or a `$(…)` in it would be run. Its
 * environment is the request's (`ExecRequest.env`).
 */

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

/** How a command that failed ended, in numbers: its exit, or its signal. */
export function exitOf(
	result: Pick<ExecResult, "code"> & Partial<Pick<ExecResult, "signal">>,
): string {
	return result.code === null
		? `signal ${result.signal ?? "?"}`
		: `exit ${String(result.code)}`;
}

/** Why a command failed: the line of its stderr that says it, else how it ended. */
export function whyFailed(
	result: Pick<ExecResult, "code" | "stderr"> &
		Partial<Pick<ExecResult, "signal">>,
): string {
	return programWhy(result.stderr.toString("utf8")) || exitOf(result);
}
