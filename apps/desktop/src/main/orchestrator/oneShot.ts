/**
 * A bare profile's `quick_text` step, run as its CLI's own one-shot mode
 * (statiolake/project-items#361; `docs/orchestrator.md`, "quick_text
 * steps"): one process per question — the question in on stdin, the answer
 * out on stdout — with no pane, host, app-server handshake, row or
 * injection queue around it. What its CLI is told (`oneShotArgs`) and how
 * its output is read (`oneShotReply`) are `bare.ts`'s, beside what a bare
 * GUI session is told; this module only runs the process, under one
 * deadline (`QUICK_ASK_TIMEOUT_MS`), and says why when it fails: it could
 * not start, it outran the deadline, it wrote more than a reply, or its
 * exit (by `oneShotReply`).
 *
 * A step on a profile that is not bare is a GUI session as before
 * (`quickAsk.ts`): only a bare profile, which needs no tool and no
 * conversation, is run so.
 */

import { spawn } from "node:child_process";
import type { OneShotExit } from "../agent/conversation/bare.js";

/** One one-shot run: the whole command, where it runs, and its stdin. */
export interface OneShotRun {
	readonly file: string;
	readonly args: readonly string[];
	readonly env: Readonly<Record<string, string>>;
	readonly cwd: string;
	/** Written to stdin, which is then closed (a CLI reads it to its end). */
	readonly input: string;
	readonly timeoutMs: number;
}

/** The most of stdout a reply may be: more is not a short answer. */
export const ONE_SHOT_STDOUT_MAX = 4 * 1024 * 1024;

/** How much of stderr a failure quotes: the end is where a reason is. */
const STDERR_TAIL = 2048;

/** How long a process told to stop has before it is killed hard. */
const KILL_GRACE_MS = 5_000;

/** How a run is started (a test's fake). */
export type OneShotSpawn = typeof spawn;

/**
 * Run `run` to its end: its output and exit. Rejects — with the program and
 * the reason, never the question or the environment — when it could not be
 * started, did not end within `run.timeoutMs` (it is stopped), or wrote more
 * than `ONE_SHOT_STDOUT_MAX` (it is stopped).
 */
export function runOneShot(
	run: OneShotRun,
	start: OneShotSpawn = spawn,
): Promise<OneShotExit> {
	return new Promise((resolve, reject) => {
		const child = start(run.file, [...run.args], {
			cwd: run.cwd,
			env: { ...run.env },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let failed: Error | undefined;
		let settled = false;
		const stop = (why: Error) => {
			if (failed !== undefined) return;
			failed = why;
			child.kill();
			setTimeout(() => {
				if (child.exitCode === null && child.signalCode === null)
					child.kill("SIGKILL");
				// Its pipes may be held by a process it started (a wrapper's
				// child), so `close` may never come: the run ends here anyway.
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
					`${run.file} did not answer within ${String(run.timeoutMs / 1000)} s`,
				),
			);
		}, run.timeoutMs);
		child.on("error", (error) => {
			settle(() => {
				reject(new Error(`${run.file} could not be started: ${error.message}`));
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
			stderr = (stderr + chunk).slice(-STDERR_TAIL);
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
			stderr =
				`${stderr}\n(${run.file} stopped reading its stdin: ${error.message})`.slice(
					-STDERR_TAIL,
				);
		});
		child.stdin?.end(run.input);
	});
}
