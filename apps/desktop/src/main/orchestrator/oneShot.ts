/**
 * A bare profile's `quick_text` step, run as its CLI's own one-shot mode
 * (`docs/orchestrator.md`, "quick_text
 * steps"): one process per question — the question in on stdin, the answer
 * out on stdout — with no pane, host, app-server handshake, row or
 * injection queue around it. What its CLI is told (`oneShotArgs`) and how
 * its output is read (`oneShotReply`) are `bareOneShot.ts`'s, beside what a bare
 * GUI session is told; this module only runs the process, under one
 * deadline (`QUICK_ASK_TIMEOUT_MS`), and says why when it fails: it could
 * not start, it outran the deadline, it wrote more than a reply, or its
 * exit (by `oneShotReply`).
 *
 * A step on a profile that is not bare is a GUI session as before
 * (`quickAsk.ts`): only a bare profile, which needs no tool and no
 * conversation, is run so.
 */

import { stderrEnd } from "../../model/programSaid.js";
import { limitLength } from "../../model/amounts.js";
import type { ProgramRan } from "../../model/endedWords.js";
import { KILL_GRACE_MS } from "../process/lineProcess.js";
import { failureText } from "../../model/failure.js";
import { endGroup, spawnWithOwner } from "../terminal/endsWithOwner.js";
import type { MachineCommand } from "../runtime/runtime.js";

/** One one-shot run: the whole command, where it runs, and its stdin. */
export interface OneShotRun extends MachineCommand {
	readonly cwd: string;
	/** Written to stdin, which is then closed (a CLI reads it to its end). */
	readonly input: string;
	readonly timeoutMs: number;
}

/** The most of stdout a reply may be: more is not a short answer. */
export const ONE_SHOT_STDOUT_MAX = 4 * 1024 * 1024;

/**
 * Run `run` to its end: its output and exit. Rejects — with the program and
 * the reason, never the question or the environment — when it could not be
 * started, did not end within `run.timeoutMs` (it is stopped), or wrote more
 * than `ONE_SHOT_STDOUT_MAX` (it is stopped).
 */
export function runOneShot(run: OneShotRun): Promise<ProgramRan> {
	return new Promise((resolve, reject) => {
		const child = spawnWithOwner({ ...run, what: "group" }, "pipe");
		let stdout = "";
		let stderr = "";
		let failed: Error | undefined;
		let settled = false;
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
					reject(new Error(`${why.message}${tail()}`));
				});
			}, KILL_GRACE_MS);
		};
		const settle = (outcome: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			outcome();
		};
		const tail = () => {
			const said = stderr.trim();
			return said === "" ? "" : `: ${said}`;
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
					reject(new Error(`${failed.message}${tail()}`));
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
