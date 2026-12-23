/**
 * A program of this machine run to its end, for whatever is not a command of
 * a `Runtime`: `gh`, `pip`, `npm`, `ps`, `security`. It is `runBounded`, so
 * it is started by the process host and never on main's thread
 * (docs/process-model.md), and it always has a time limit.
 *
 * What a program said, and by which exit, is the caller's to read. What is
 * said here is a run that has no such end (`ProgramFailure`), by the
 * program's name. It never quotes what the program printed, which may be a
 * secret.
 */

import { megabytes } from "../../model/amounts.js";
import { basename } from "node:path";

import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { endedAs, endedWords } from "../../model/endedWords.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import { childEnvironmentMade } from "../shell/loginEnvironment.js";
import type { ExecResult } from "../runtime/runtime.js";
import { OperationDeadline, runBounded } from "./command.js";
import { CancellationToken, PortFailure } from "./ports.js";

export interface ProgramRun {
	readonly file: string;
	/** What it is called, where its file is not named so (npm is run by a Node). */
	readonly name?: string;
	readonly args: readonly string[];
	/** Absent: `childEnvironment()`, what any program DevHub starts here gets. */
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly cwd?: string;
	/** Absent: its stdin is closed. */
	readonly stdin?: string;
	/** The most it may take, from here to its last byte. */
	readonly timeoutMs: number;
	readonly cancel?: CancellationToken;
}

/** Why a program did not run to an end of its own. */
export type ProgramEnd =
	/** It is not there, or may not be run. */
	| "missing"
	/** It was stopped for its time. */
	| "timed-out"
	/** It was stopped because nobody waits for it. */
	| "cancelled"
	/** Any other: it could not be started, or printed too much, or left its input unread. */
	| "failed";

/** A program that did not run to an end of its own, in both readers' words. */
export class ProgramFailure extends Refusal {
	readonly end: ProgramEnd;

	constructor(end: ProgramEnd, reason: Reason, cause?: unknown) {
		super(reason.message, reason.shown, { cause });
		this.name = "ProgramFailure";
		this.end = end;
	}
}

/**
 * The most of each stream that is read. Far past what any of these print
 * (every process's command line is a few megabytes): a program that goes on
 * past it is stopped, and said to be, rather than read cut off.
 */
export const PROGRAM_OUTPUT_BYTES = 64 * 1024 * 1024;

export async function runToEnd(run: ProgramRun): Promise<ExecResult> {
	const name = run.name ?? basename(run.file);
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
				// The system's own error is the cause, for a caller with words
				// of its own for it.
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
	const { code, signal, stdout, stderr } = await runToEnd(run);
	if (code === 0) return stdout.toString("utf8");
	const name = run.name ?? basename(run.file);
	const said = programWhy(stderr.toString("utf8"));
	const why = said === "" ? "" : `: ${said}`;
	throw new ProgramFailure("failed", {
		message: `${name} ended with ${endedAs({ code, signal })}${why}`,
		shown: `${name} が失敗しました（${endedWords({ code, signal })}${why}）。`,
	});
}

/** A time limit as each reader is told it: whole minutes as minutes. */
function lengthOf(milliseconds: number): Reason {
	const seconds = milliseconds / 1000;
	return seconds >= 60 && seconds % 60 === 0
		? {
				message: `${String(seconds / 60)} min`,
				shown: `${String(seconds / 60)} 分`,
			}
		: { message: `${String(seconds)} s`, shown: `${String(seconds)} 秒` };
}

function stoppedForItsTime(name: string, timeoutMs: number): Reason {
	const limit = lengthOf(timeoutMs);
	return {
		message: `${name} did not end within ${limit.message} and was stopped`,
		shown: `${name} が ${limit.shown}以内に終わらなかったため、止めました。`,
	};
}

function tooMuch(name: string): ProgramFailure {
	const most = megabytes(PROGRAM_OUTPUT_BYTES);
	return new ProgramFailure("failed", {
		message: `${name} printed more than ${most} and was stopped`,
		shown: `${name} の出力が ${most} を超えたため、止めました。`,
	});
}
