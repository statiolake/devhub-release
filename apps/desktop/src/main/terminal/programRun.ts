/**
 * A program of this machine run to its end, for whatever is not a command of a
 * `Runtime`: `gh`, `pip`, `npm`, `ps`, `security`. It always has a time limit.
 */

import type { CommandSpec } from "./childRun.js";
import { megabytes, limitLength } from "../../model/amounts.js";
import { basename } from "node:path";

import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { endedAs, endedWords, succeeded } from "../../model/endedWords.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import { childEnvironmentMade } from "../shell/loginEnvironment.js";
import type { ExecResult } from "../runtime/runtime.js";
import { OperationDeadline, runBounded } from "./command.js";
import { CancellationToken, PortFailure } from "./ports.js";

export interface ProgramRun extends Pick<CommandSpec, "file" | "args"> {
	/** Where its file is not named so (npm is run by a Node). */
	readonly name?: string;
	/** Absent: `childEnvironment()`. */
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly cwd?: string;
	/** Absent: its stdin is closed. */
	readonly stdin?: string;
	/** From here to its last byte. */
	readonly timeoutMs: number;
	readonly cancel?: CancellationToken;
}

export type ProgramEnd =
	/** It is not there, or may not be run. */
	| "missing"
	| "timed-out"
	| "cancelled"
	/** It could not be started, printed too much, or left its input unread. */
	| "failed";

/**
 * A program that did not run to an end of its own. It never quotes what the
 * program printed, which may be a secret (`programOutput` does, of its stderr).
 */
export class ProgramFailure extends Refusal {
	readonly end: ProgramEnd;

	constructor(end: ProgramEnd, reason: Reason, cause?: unknown) {
		super(reason.message, reason.shown, { cause });
		this.name = "ProgramFailure";
		this.end = end;
	}
}

/**
 * The most of each stream that is read. Far past what any of these print (every
 * process's command line is a few megabytes): a program that goes on past it is
 * stopped, rather than read cut off.
 */
export const PROGRAM_OUTPUT_BYTES = 64 * 1024 * 1024;

const calledIn = ({ name, file }: ProgramRun): string => name ?? basename(file);

export async function runToEnd(run: ProgramRun): Promise<ExecResult> {
	const name = calledIn(run);
	activityCounters.record(COUNTER.process(name));
	try {
		return await runBounded(
			{
				file: run.file,
				args: run.args,
				cwd: run.cwd,
				env: run.env ?? (await childEnvironmentMade()),
			},
			OperationDeadline.in(run.timeoutMs),
			run.cancel ?? new CancellationToken(),
			{
				stdoutBytes: PROGRAM_OUTPUT_BYTES,
				stderrBytes: PROGRAM_OUTPUT_BYTES,
				overflow: { kind: "fail", failure: () => tooMuch(name) },
			},
			run.stdin === undefined ? undefined : Buffer.from(run.stdin, "utf8"),
		);
	} catch (failure: unknown) {
		if (!(failure instanceof PortFailure)) throw failure;
		switch (failure.code) {
			case "timed_out":
				throw new ProgramFailure(
					"timed-out",
					stoppedForItsTime(name, run.timeoutMs),
				);
			case "cancelled":
				throw new ProgramFailure("cancelled", {
					message: `${name} was stopped: what asked for it was given up`,
					shown: `取りやめたため、${name} を止めました。`,
				});
			default:
				throw new ProgramFailure(
					failure.code === "unavailable" ? "missing" : "failed",
					failure.reason ?? {
						message: failure.technical ?? failure.message,
						shown: `${name} が入力を最後まで読まずに終わりました。`,
					},
					failure.cause,
				);
		}
	}
}

/**
 * What a program printed, for one whose every other end is a failure: its own
 * refusal is a `failed` too, with why it gave. Not for a program that prints a
 * secret (`programWhy` quotes its stderr).
 */
export async function programOutput(run: ProgramRun): Promise<string> {
	const ran = await runToEnd(run);
	if (succeeded(ran)) return ran.stdout.toString("utf8");
	const name = calledIn(run);
	const said = programWhy(ran.stderr);
	const why = said === "" ? "" : `: ${said}`;
	throw new ProgramFailure("failed", {
		message: `${name} ended with ${endedAs(ran)}${why}`,
		shown: `${name} が失敗しました（${endedWords(ran)}${why}）。`,
	});
}

function stoppedForItsTime(name: string, timeoutMs: number): Reason {
	return {
		message: `${name} did not end within ${limitLength(timeoutMs, "en")} and was stopped`,
		shown: `${name} が ${limitLength(timeoutMs)}以内に終わらなかったため、止めました。`,
	};
}

function tooMuch(name: string): ProgramFailure {
	const most = megabytes(PROGRAM_OUTPUT_BYTES);
	return new ProgramFailure("failed", {
		message: `${name} printed more than ${most} and was stopped`,
		shown: `${name} の出力が ${most} を超えたため、止めました。`,
	});
}
