/**
 * A bare profile's `quick_text` step (`docs/orchestrator.md`, "quick_text
 * steps"): one process, under one deadline (`QUICK_ASK_TIMEOUT_MS`). What its
 * CLI is told and how its output is read are `bareOneShot.ts`'s.
 */

import { lastSaid } from "../../model/restartBudget.js";
import { stderrEnd } from "../../model/programSaid.js";
import { limitLength } from "../../model/amounts.js";
import type { ProgramRan } from "../../model/endedWords.js";
import { KILL_GRACE_MS } from "../process/lineProcess.js";
import { failureText } from "../../model/failure.js";
import { endGroup, spawnWithOwner } from "../terminal/endsWithOwner.js";
import type { MachineCommand } from "../runtime/runtime.js";

export interface OneShotRun extends MachineCommand {
	readonly cwd: string;
	/** Then closed (a CLI reads it to its end). */
	readonly input: string;
	readonly timeoutMs: number;
}

/** More is not a short answer. */
export const ONE_SHOT_STDOUT_MAX = 4 * 1024 * 1024;

/**
 * Rejects — with the program and the reason, never the question or the
 * environment — when it could not be started, or was stopped: at
 * `run.timeoutMs`, or past `ONE_SHOT_STDOUT_MAX`.
 */
export function runOneShot(run: OneShotRun): Promise<ProgramRan> {
	return new Promise((resolve, reject) => {
		const child = spawnWithOwner({ ...run, what: "group" }, "pipe");
		let stdout = "";
		let stderr = "";
		let failed: Error | undefined;
		let settled = false;
		const withLast = (why: Error) =>
			new Error(`${why.message}${lastSaid(stderr)}`);
		const stop = (why: Error) => {
			if (failed !== undefined) return;
			failed = why;
			child.kill();
			setTimeout(() => {
				// Its pipes may be held by a process it started (a wrapper's
				// child), which goes with it, or by one that left its group: then
				// `close` never comes, and the run ends here anyway.
				if (!settled) endGroup(child);
				child.stdout?.destroy();
				child.stderr?.destroy();
				settle(() => {
					reject(withLast(why));
				});
			}, KILL_GRACE_MS);
		};
		const settle = (outcome: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			outcome();
		};
		const deadline = setTimeout(() => {
			stop(
				new Error(
					`${run.file} did not answer within ${limitLength(run.timeoutMs, "en")}`,
				),
			);
		}, run.timeoutMs);
		child.on("error", (error) => {
			settle(() => {
				reject(
					new Error(`${run.file} could not be started: ${failureText(error)}`),
				);
			});
		});
		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			if (failed !== undefined) return;
			stdout += chunk;
			if (stdout.length > ONE_SHOT_STDOUT_MAX)
				stop(
					new Error(
						`${run.file} wrote more than ${String(ONE_SHOT_STDOUT_MAX)} characters: not a short answer`,
					),
				);
		});
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			stderr = stderrEnd(stderr, chunk);
		});
		child.on("close", (code, signal) => {
			settle(() => {
				if (failed !== undefined) {
					reject(withLast(failed));
					return;
				}
				resolve({ stdout, stderr, code, signal });
			});
		});
		child.stdin?.on("error", (error) => {
			// It stopped reading (most often: it already ended). Its exit is
			// what is judged; this is said with its last words.
			stderr = stderrEnd(
				stderr,
				`\n(${run.file} stopped reading its stdin: ${failureText(error)})`,
			);
		});
		child.stdin?.end(run.input);
	});
}
