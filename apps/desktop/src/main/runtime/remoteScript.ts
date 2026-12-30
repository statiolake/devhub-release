/**
 * How a script sent to another machine is composed, how much of its answer is
 * read, and what its end means.
 */

import {
	type ExecRequest,
	type ExecLimits,
	type ExecResult,
	RuntimeFileError,
	type StreamEnd,
} from "./runtime.js";
import { shellQuote, shellQuoteArgv } from "../../model/shellQuote.js";
import { programWhy, STDERR_KEPT } from "../../model/programSaid.js";
import { megabytes } from "../../model/amounts.js";
import { Refusal } from "../../model/refusal.js";
import { type MachineNames, machinePrefix } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import { portFailure, type PortFailure } from "../terminal/ports.js";
import { mustBeEnvironmentName } from "../../model/agentProfile.js";
import { errnoFromMessage } from "../../model/errnoSaid.js";

export const NOTHING_TO_RUN = "a runtime exec needs a program to run";

/**
 * Before every message DevHub composes into a remote script. A remote command
 * may well exit 127, and its own stderr may well say "not found"; neither can
 * say this, which is what tells "the program was not there" from "the program
 * ran and was unhappy" over a transport that only returns a number.
 */
export const SCRIPT_MARKER = "devhub-exec:";

/**
 * For an answer that is read whole: a longer one is refused, never read cut
 * short.
 */
export function wholeAnswer(stdoutBytes: number): ExecLimits {
	return {
		stdoutBytes,
		stderrBytes: STDERR_KEPT,
		overflow: {
			kind: "fail",
			failure: () => {
				const most = megabytes(stdoutBytes);
				return new Refusal(
					`a command DevHub ran answered with more than ${most}, the most it reads of this answer: it was stopped, and nothing of the answer was used`,
					`コマンドの答えが、DevHub の読む上限の ${most} を超えたため、止めました。答えは使っていません。`,
				);
			},
		},
	};
}

export const PROBE_LIMITS = wholeAnswer(1024 * 1024);

export const PROBE_TIMEOUT_MS = 20_000;

const stopsSaying = (why: string): string =>
	`{ echo ${shellQuote(`${SCRIPT_MARKER} ${why}`)} >&2; exit 127; }`;

/**
 * One remote command line, as one shell word.
 *
 * A working directory that is not there and a program that is not there both
 * end at `SCRIPT_MARKER` and exit 127, which is how `exec` gives the same
 * `unavailable` that `spawn`'s `ENOENT` gives locally.
 *
 * `cd -P` and not `cd`: `chdir`, which is what `spawn` does locally, resolves
 * symlinks, so `pwd` in the command is the physical path on both machines.
 *
 * The environment goes by `export K=V` and never by `ssh -o SendEnv`, which
 * needs the far end's `AcceptEnv` and produces a variable that silently does
 * not arrive.
 */
export function remoteScript(
	request: Pick<ExecRequest, "argv" | "cwd" | "env">,
): string {
	const program = request.argv[0];
	if (program === undefined) {
		throw new Error(NOTHING_TO_RUN);
	}
	const lines: string[] = [];
	if (request.cwd !== undefined) {
		lines.push(
			`cd -P -- ${shellQuote(request.cwd)} 2>/dev/null || ` +
				stopsSaying(`no directory ${request.cwd}`),
		);
	}
	for (const [key, value] of Object.entries(request.env ?? {})) {
		if (value === undefined) continue;
		mustBeEnvironmentName(key);
		lines.push(`export ${key}=${shellQuote(value)}`);
	}
	lines.push(
		`command -v -- ${shellQuote(program)} >/dev/null 2>&1 || ` +
			stopsSaying(`no program ${program}`),
	);
	lines.push(`exec ${shellQuoteArgv(request.argv)}`);
	return lines.join("\n");
}

export function saidFileError(
	path: string,
	result: ExecResult,
): RuntimeFileError {
	const said = programWhy(result.stderr);
	return new RuntimeFileError(path, errnoFromMessage(said) ?? said);
}

/** Only `SCRIPT_MARKER` counts. */
export function scriptRefusal(
	end: Pick<StreamEnd, "code" | "stderr">,
	names: MachineNames,
): PortFailure | undefined {
	if (end.code !== 127) return undefined;
	const said = new RegExp(
		`^.*${SCRIPT_MARKER} no (program|directory) (.*)$`,
		"mu",
	).exec(end.stderr.toString("utf8"));
	if (said === null) return undefined;
	const [message, what, name] = said;
	const on = machinePrefix(names);
	return portFailure("unavailable", {
		reason: {
			message,
			shown:
				what === "program"
					? `${joined(on, "PATH に")} ${name ?? ""} が見つかりません。インストールしてから、もう一度試してください。`
					: `${joined(on, "フォルダ")} ${name ?? ""} が見つかりません。`,
		},
	});
}
