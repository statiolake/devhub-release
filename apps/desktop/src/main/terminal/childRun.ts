/**
 * One child process, run to its close: the half of `runBounded` that touches
 * `child_process`, and decides nothing about time.
 *
 * For DevHub's main process it runs in the process host (`main/processHost/`,
 * whose `client.ts` says why). Anywhere else (the tests, main before the host
 * is up) it runs right here.
 */

import type { ProgramBytes } from "../../model/endedWords.js";
import type { ExecOverflow } from "../runtime/runtime.js";
import { ownSshChild } from "./ownSsh.js";
import type { ChildProcess } from "node:child_process";

import type { ProgramStart } from "./cleanSpawn.js";
import { endGroup, spawnWithOwner } from "./endsWithOwner.js";
import { spawnThroughHub, type HubChild, type HubRoute } from "./hubChild.js";
import { succeeded } from "../../model/endedWords.js";

/** Plain data: it crosses to the process host as it is. */
export interface CommandSpec extends ProgramStart {
	/**
	 * `undefined`: `spawn`'s own default, wherever this process is. tmux always
	 * names one (`tmuxClient.ts` says why).
	 */
	readonly cwd: string | undefined;
	/** Set, `file` and `args` are not started. */
	readonly hub?: HubRoute;
	/** Set when `file` is DevHub's own ssh: the host it goes to (`ownSsh.ts`). */
	readonly ownSsh?: string;
}

export interface ChildRequest extends CommandSpec {
	readonly stdin: Uint8Array | undefined;
	/** Kept of each stream. */
	readonly stdoutBytes: number;
	readonly stderrBytes: number;
	/**
	 * `ExecOverflow`'s: the first byte of stdout past its cap ends the run, or is
	 * dropped.
	 */
	readonly overflow: ExecOverflow["kind"];
	readonly streamOutput: boolean;
}

export type ChildOutcome =
	| (ProgramBytes & { readonly kind: "closed" })
	/** The `error` event: it could not be started, or failed on its own. */
	| { readonly kind: "spawn-error"; readonly error: ChildError }
	/** It closed as a success before all of its input was read. */
	| { readonly kind: "stdin-error"; readonly error: ChildError }
	| { readonly kind: "overflow" };

/** An `ErrnoException`, as data. */
export interface ChildError {
	readonly message: string;
	readonly code: string | undefined;
}

export type OutputStream = "stdout" | "stderr";

export type OnOutput = (chunk: Uint8Array, stream: OutputStream) => void;

export interface ChildRun {
	readonly outcome: Promise<ChildOutcome>;
	/** Its process group ends with it. Nothing once it has ended. */
	kill(): void;
}

export interface ChildRunner {
	run(request: ChildRequest, onOutput?: OnOutput): ChildRun;
}

export function childError(error: NodeJS.ErrnoException): ChildError {
	return { message: error.message, code: error.code };
}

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
	const child: ChildProcess | HubChild =
		request.hub === undefined
			? spawnHere(request)
			: spawnThroughHub(
					request.hub,
					request.stdin === undefined ? "none" : "pipe",
				);
	// Both are pipes by construction. If they are not, there is nothing to read:
	// say so rather than reading nothing for the whole budget and calling it a
	// timeout.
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

	// A program that stops reading before its input is all written has not been
	// given what the caller handed it, and without a listener the EPIPE that says
	// so is an uncaught exception. It is held until the child closes rather than
	// answered at once: a program that refuses before it reads (a host script that
	// finds its host gone) has answered for itself with its status and stderr.
	// Which of the two arrived first is only how quickly the child ran.
	//
	// Input of no bytes is nothing a program can leave unread, so the pipe is
	// closed with no write: a write of no bytes to a reader already gone is
	// refused like any other (EPIPE), and a script that takes no input and had
	// ended first would be called a failure by how quickly it ran.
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
	// Whole, before any cap: the cap bounds what is held here, and what the caller
	// keeps is the caller's business.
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
		// It says why the run failed, and that is said last.
		stderr.push(chunk);
		stderrBytes += chunk.byteLength;
		while (stderrBytes - stderr[0]!.byteLength >= request.stderrBytes)
			stderrBytes -= stderr.shift()!.byteLength;
	});
	// `close` rather than `exit`: a descendant holding a pipe open cannot be
	// mistaken for completion.
	child.on("close", (code, signal) => {
		if (unread !== undefined && succeeded({ code })) {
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

export const RUN_HERE: ChildRunner = { run: runChildHere };
