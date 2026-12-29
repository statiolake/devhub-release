/**
 * One child process, run to its close: the half of `runBounded` that touches
 * `child_process`.
 *
 * It is the same code in two places. In DevHub's main process it runs in the
 * process host (`main/processHost/`), a utility process whose only work is
 * this, because `spawn` is synchronous on the thread that calls it and on
 * Linux it forks: from main, with its hundreds of megabytes mapped, a spawn
 * held main's thread for about 8 ms, and main spawned tmux, git and the
 * Agents' host scripts several times a second (docs/process-model.md).
 * Anywhere else — the tests, the `devhub` CLI, the terminal bundle, main
 * before the host is up — it runs right here.
 *
 * What it does not do is decide anything about time: the deadline, the
 * cancellation and which failure wins are `runBounded`'s, which ends a run by
 * `kill`. That keeps the one rule set in one place, on main's side, whichever
 * process the child happens to be a child of.
 */

import type { ProgramEnded } from "../../model/endedWords.js";
import type { ExecOverflow } from "../runtime/runtime.js";
import { ownSshChild } from "./ownSsh.js";
import type { ChildProcess } from "node:child_process";

import { endGroup, spawnWithOwner } from "./endsWithOwner.js";
import { spawnThroughHub, type HubChild, type HubRoute } from "./hubChild.js";

/** A program to run, as plain data: it crosses to the process host as it is. */
export interface CommandSpec {
	readonly file: string;
	readonly args: readonly string[];
	/**
	 * Where to run it; `undefined`: `spawn`'s own default, wherever this
	 * process is. tmux always names one — its client's working directory must
	 * stay usable when a workspace's folder has been deleted.
	 */
	readonly cwd: string | undefined;
	readonly env: Readonly<Record<string, string | undefined>>;
	/**
	 * Run on a host through its hub (`hubChild.ts`) instead of as `file`:
	 * `file` and `args` are then not started.
	 */
	readonly hub?: HubRoute;
	/**
	 * Set when `file` is DevHub's own ssh: the host it goes to. Whoever starts
	 * it says so (`ownSsh.ts`).
	 */
	readonly ownSsh?: string;
}

/** A command run to its close, and what is kept of it. */
export interface ChildRequest extends CommandSpec {
	readonly stdin: Uint8Array | undefined;
	/** Kept of each stream; what is past it is as `overflow` says. */
	readonly stdoutBytes: number;
	readonly stderrBytes: number;
	/** `ExecOverflow`'s: the first byte of stdout past its cap ends the run with `overflow`, or is dropped. */
	readonly overflow: ExecOverflow["kind"];
	/** Whether the caller wants each chunk as it arrives (`onOutput`). */
	readonly streamOutput: boolean;
}

/** How a run ended. */
export type ChildOutcome =
	| (ProgramEnded & {
			readonly kind: "closed";
			readonly stdout: Uint8Array;
			readonly stderr: Uint8Array;
	  })
	/** It could not be started, or failed on its own (the `error` event). */
	| { readonly kind: "spawn-error"; readonly error: ChildError }
	/** It stopped reading its input before all of it was written, and closed as a success. */
	| { readonly kind: "stdin-error"; readonly error: ChildError }
	/** Its stdout went past its cap under `overflow: "fail"`. */
	| { readonly kind: "overflow" };

/** An `ErrnoException`, as data. */
export interface ChildError {
	readonly message: string;
	readonly code: string | undefined;
}

/** Which of a child's streams a chunk came on. */
export type OutputStream = "stdout" | "stderr";

/** A chunk as it arrives, and the stream it came on. */
export type OnOutput = (chunk: Uint8Array, stream: OutputStream) => void;

export interface ChildRun {
	readonly outcome: Promise<ChildOutcome>;
	/** End it, its process group with it. Nothing once it has ended. */
	kill(): void;
}

export interface ChildRunner {
	run(request: ChildRequest, onOutput?: OnOutput): ChildRun;
}

/** A child's error, as plain data: what crosses to the asker. */
export function childError(error: NodeJS.ErrnoException): ChildError {
	return { message: error.message, code: error.code };
}

/** Run one child here, in this process, ended with it. */
function spawnHere(request: ChildRequest): ChildProcess {
	const child = spawnWithOwner(
		{ ...request, what: "group" },
		request.stdin === undefined ? "ignore" : "pipe",
	);
	ownSshChild(request.ownSsh, child);
	return child;
}

export function runChildHere(
	request: ChildRequest,
	onOutput?: OnOutput,
): ChildRun {
	// Started with nothing of this process's open but its stdio
	// (`cleanSpawn.ts`): what it starts in turn — the tmux server — lives far
	// longer than this process's descriptors should.
	const child: ChildProcess | HubChild =
		request.hub === undefined
			? spawnHere(request)
			: spawnThroughHub(
					request.hub,
					request.stdin === undefined ? "none" : "pipe",
				);
	// Both are pipes by construction, three lines above. If they are not, the
	// child is not the child this function was asked to run and there is
	// nothing to read: say so rather than reading nothing for the whole budget
	// and calling it a timeout.
	const outPipe = child.stdout;
	const errPipe = child.stderr;
	if (outPipe === null || errPipe === null) {
		throw new Error("a bounded command was spawned without pipes to read");
	}
	let settled = false;
	let settle: (outcome: ChildOutcome) => void = () => undefined;
	const outcome = new Promise<ChildOutcome>((resolve) => {
		settle = resolve;
	});
	const terminate = () => {
		endGroup(child);
		child.kill("SIGKILL");
	};
	const finish = (ending: ChildOutcome) => {
		if (settled) return;
		settled = true;
		if (ending.kind !== "closed") terminate();
		settle(ending);
	};

	// A program that stops reading before its input is all written has not
	// been given what the caller handed it — and without a listener the EPIPE
	// that says so is an uncaught exception. It is held until the child
	// closes rather than answered at once: a program that refuses before it
	// reads (a host script that finds its host gone, and exits with the
	// status that says so) has answered for itself, and its status and stderr
	// are that answer. Which of the two arrived first is only how quickly the
	// child ran. Only a child that closes as a success with its input unread
	// is the `stdin-error`. After the run has settled (it was killed at its
	// deadline, say), `finish` ignores it: the settled answer already says why.
	//
	// Input of no bytes is nothing a program can leave unread, so the pipe is
	// closed with no write: a write of no bytes to a reader already gone is
	// refused like any other (EPIPE), and a script that takes no input and
	// had ended first would be called a failure by how quickly it ran.
	let unread: ChildError | undefined;
	if (request.stdin !== undefined) {
		child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
			unread ??= childError(error);
		});
		const input = Buffer.from(request.stdin);
		if (input.byteLength === 0) child.stdin?.end();
		else child.stdin?.end(input);
	}
	child.on("error", (error: NodeJS.ErrnoException) => {
		finish({ kind: "spawn-error", error: childError(error) });
	});
	const stdout: Buffer[] = [];
	const stderr: Buffer[] = [];
	let stdoutBytes = 0;
	let stderrBytes = 0;
	const capped = (
		chunks: Buffer[],
		seen: number,
		chunk: Buffer,
		cap: number,
	): number => {
		const total = seen + chunk.byteLength;
		if (seen >= cap) return total;
		if (total <= cap) {
			chunks.push(chunk);
			return total;
		}
		if (request.overflow === "fail") {
			finish({ kind: "overflow" });
			return total;
		}
		chunks.push(chunk.subarray(0, cap - seen));
		return total;
	};
	// Both streams, as they arrive, to a caller showing a long command's
	// progress — whole, before any cap: the cap bounds what is held here, and
	// what the caller keeps is the caller's business. Each says which it is,
	// for a caller that reads only one (ssh's banner is on stderr).
	outPipe.on("data", (chunk: Buffer) => {
		onOutput?.(chunk, "stdout");
		stdoutBytes = capped(stdout, stdoutBytes, chunk, request.stdoutBytes);
	});
	errPipe.on("data", (chunk: Buffer) => {
		onOutput?.(chunk, "stderr");
		if (request.overflow === "truncate") {
			stderrBytes = capped(stderr, stderrBytes, chunk, request.stderrBytes);
			return;
		}
		// It says why the run failed, and that is said last: its end is kept.
		stderr.push(chunk);
		stderrBytes += chunk.byteLength;
		while (stderrBytes - stderr[0]!.byteLength >= request.stderrBytes)
			stderrBytes -= stderr.shift()!.byteLength;
	});
	// `close` rather than `exit`: the drain is part of the same budget, so a
	// descendant holding a pipe open cannot be mistaken for completion.
	child.on("close", (code, signal) => {
		if (unread !== undefined && code === 0 && signal === null) {
			finish({ kind: "stdin-error", error: unread });
			return;
		}
		finish({
			kind: "closed",
			code,
			signal,
			stdout: Buffer.concat(stdout),
			stderr: Buffer.concat(stderr).subarray(-request.stderrBytes),
		});
	});
	return {
		outcome,
		kill: () => {
			if (settled) return;
			settled = true;
			terminate();
		},
	};
}

/** The runner of this process: children are its own. */
export const RUN_HERE: ChildRunner = { run: runChildHere };
