/**
 * A program DevHub keeps for a while and speaks to in lines over its pipes:
 * a CLI asked for its account's limits (`main/shell/usageReaders.ts`), the
 * helper that switches the input source (`main/shell/inputSourceHelper.ts`).
 * One end of it is said once, and fails whoever waits for an answer.
 */

import { basename } from "node:path";
import { createInterface } from "node:readline";
import { programSaid } from "../../model/programSaid.js";
import { endedAs, endedWords } from "../../model/endedWords.js";
import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import type { MachineCommand } from "../runtime/runtime.js";
import { endGroup, spawnWithOwner } from "../terminal/endsWithOwner.js";
import { spawnFailure } from "../terminal/ports.js";

/** A program spoken to in lines, one each way. */
export interface LineProcess {
	/** One line: a string as it is, an object as its JSON. */
	send(message: object | string): void;
	/** Every line the program writes on stdout, in order. */
	onLine(listener: (line: string) => void): void;
	/**
	 * Aborted once the program is gone — every line it wrote delivered — or
	 * could not start, with the sentence why as its reason: a `ProcessEnded`
	 * once it has exited. A signal rather than a promise, so that an end
	 * nobody is waiting on at that moment is still read, and never unhandled.
	 */
	readonly ended: AbortSignal;
	/** Send it nothing more: its stdin is closed. Idempotent. */
	closeInput(): void;
	/** Stop it. Idempotent. */
	kill(): void;
}

/** A program's end: its exit code, or `null` for a signal. */
export class ProcessEnded extends Refusal {
	constructor(
		message: string,
		readonly code: number | null,
		shown?: string,
	) {
		super(message, shown);
		this.name = "ProcessEnded";
	}
}

/** A program's own words inside DevHub's sentence, named as the program's. */
export function saidBy(who: string, words: string): string {
	return `（${who}: ${words}）`;
}

/**
 * How long after its exit a program's stdout may stay open (a child of its
 * own holding it) before its end is said all the same.
 */
const CLOSE_GRACE_MS = 1_000;

/** How much of stderr a failure quotes: the end is where a reason is. */
export const STDERR_TAIL = 2048;

/** How long a killed process has to go before it is killed hard. */
export const KILL_GRACE_MS = 5_000;

export function spawnLineProcess(
	command: MachineCommand,
	cwd: string,
): LineProcess {
	const child = spawnWithOwner({ ...command, cwd, what: "group" }, "pipe");
	const ended = new AbortController();
	let stderr = "";
	const name = basename(command.file);
	const end = (why: string, shown: string, code?: number | null) => {
		if (ended.signal.aborted) return;
		const said = programSaid(stderr);
		const message = said === "" ? why : `${why}: ${said}`;
		const told = `${shown}${said === "" ? "" : saidBy(name, said)}。`;
		ended.abort(
			code === undefined
				? new Refusal(message, told)
				: new ProcessEnded(message, code, told),
		);
	};
	child.on("error", (error) => {
		if (!ended.signal.aborted) ended.abort(spawnFailure(command.file, error));
	});
	// Said once stdout has closed too, so every line has been delivered
	// first: a program read whole (Antigravity's) is read to its end.
	const exited = (code: number | null, signal: NodeJS.Signals | null) => {
		end(
			`${command.file} stopped (${endedAs({ code, signal })})`,
			`${name} が終了しました（${endedWords({ code, signal })}）`,
			code,
		);
	};
	child.on("close", exited);
	child.on("exit", (code, signal) => {
		const timer = setTimeout(() => {
			exited(code, signal);
		}, CLOSE_GRACE_MS);
		(timer as unknown as { unref?: () => void }).unref?.();
	});
	child.stdin.on("error", (error) => {
		end(
			`${command.file} stopped reading: ${failureText(error)}`,
			`${name} が入力を受け付けなくなりました`,
		);
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		stderr = (stderr + chunk).slice(-STDERR_TAIL);
	});
	const lines = createInterface({ input: child.stdout });
	return {
		send(message) {
			const line =
				typeof message === "string" ? message : JSON.stringify(message);
			child.stdin.write(`${line}\n`);
		},
		onLine(listener) {
			lines.on("line", listener);
		},
		ended: ended.signal,
		closeInput() {
			child.stdin.end();
		},
		kill() {
			child.stdin.end();
			child.kill();
			// A CLI that does not go on SIGTERM is not left behind.
			if (child.exitCode === null && child.signalCode === null) {
				const timer = setTimeout(() => {
					if (child.exitCode === null && child.signalCode === null) {
						endGroup(child);
					}
				}, KILL_GRACE_MS);
				(timer as unknown as { unref?: () => void }).unref?.();
			}
		},
	};
}

/**
 * Requests a process answers by id, and the one rule for their failure: when
 * the process ends, or says something that cannot be read, every request
 * waiting fails with that reason, and so does every request after it.
 */
export class PendingRequests<Answer> {
	readonly #waiting = new Map<
		string,
		{
			readonly resolve: (answer: Answer) => void;
			readonly reject: (failure: unknown) => void;
		}
	>();
	readonly #broken = new AbortController();
	readonly ended = this.#broken.signal;

	constructor(child: LineProcess) {
		if (child.ended.aborted) this.fail(child.ended.reason);
		child.ended.addEventListener("abort", () => {
			this.fail(child.ended.reason);
		});
	}

	wait(id: string): Promise<Answer> {
		if (this.ended.aborted) return Promise.reject(this.ended.reason as Error);
		return new Promise((resolve, reject) => {
			this.#waiting.set(id, { resolve, reject });
		});
	}

	/** Answer `id`; a request never asked is a failure. */
	answer(id: string, answer: Answer): void {
		const waiting = this.#waiting.get(id);
		if (waiting === undefined) {
			this.fail(
				new Error(`the program answered ${id}, which DevHub did not ask`),
			);
			return;
		}
		this.#waiting.delete(id);
		waiting.resolve(answer);
	}

	fail(failure: unknown): void {
		if (!this.ended.aborted) this.#broken.abort(failure);
		for (const waiting of this.#waiting.values()) {
			waiting.reject(this.ended.reason);
		}
		this.#waiting.clear();
	}
}
