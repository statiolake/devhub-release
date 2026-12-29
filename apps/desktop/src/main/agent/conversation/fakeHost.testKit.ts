/**
 * An Agent's host with none of its processes: `FakeHost`, the journal, the
 * input log and the ending a conversation is held on, and `FakeMachine`, the
 * same host behind the commands a real `HostLink` runs. What the CLI says is
 * the test's (`onWrite`, `print`); the host's own rules are the real one's,
 * and `conversationHost.suite.ts` holds all of them to it.
 */

import { textOrJson } from "../../../model/jsonValue.js";
import { anExecResult } from "../../runtime/runtime.testKit.js";
import { loopTurn } from "../../../model/waiting.testKit.js";
import { Buffer } from "node:buffer";
import type {
	ByteStream,
	ExecRequest,
	ExecResult,
	StreamEnd,
	StreamRequest,
} from "../../runtime/runtime.js";
import type { CancellationToken } from "../../terminal/ports.js";
import { type ConversationHost, SLEEP_MARK } from "./conversationHost.js";
import { HostLinkFailure } from "./hostFailure.js";
import {
	LINK_COMMAND,
	writtenRecord,
	type HostRuntime,
	type JournalLine,
	type LastActivity,
	type SentRecord,
} from "./hostLink.js";
import {
	overMark,
	overOf,
	type HostEnding,
	type HostOver,
} from "./hostOver.js";
import { STREAM_EXIT, WRITE_EXIT } from "./hostScript.js";

/** What work a host has ended is refused with. */
export const hostGone = () =>
	new HostLinkFailure("host_gone", "the host has ended", undefined);

export class FakeHost implements ConversationHost {
	/** The lines of the journal; `bytes` is the file. */
	readonly journal: JournalLine[] = [];
	readonly inLog: SentRecord[] = [];
	#bytes = Buffer.alloc(0);
	#ending: HostEnding | undefined;
	readonly #waiting = new Set<() => void>();
	/** How often the streams were lost: one that started before the last is. */
	#losses = 0;
	/** Called with each line the CLI is written; a scripted CLI answers through `print`. */
	onWrite: (line: string) => void = () => undefined;
	/** Called for a restart, after the mark is in the journal as the real host puts it. */
	onRestart: (args: readonly string[]) => void = () => undefined;
	readonly restarts: {
		args: readonly string[];
		mark: readonly string[];
	}[] = [];
	/** Called when the journal has grown: a machine's streams of it. */
	onPrint: () => void = () => undefined;
	/** The next restart fails. */
	refuseRestart = false;
	/** The next `lines` stream fails after this many lines, once. */
	failAfter: number | undefined;
	/** The next write fails, or the next of a message. */
	refuseWrite: boolean | "message" = false;
	/** Writes return a turn of the event loop after the CLI has taken them, as a real exec does. */
	slowWrites = false;

	/** The journal as the file holds it. */
	get bytes(): Buffer {
		return this.#bytes;
	}

	/** How the host ended; undefined while it runs. */
	get ending(): HostEnding | undefined {
		return this.#ending;
	}

	/** The streams following now fail, as those of a machine that stopped answering do. */
	lose(): void {
		this.#losses += 1;
		this.#wake();
	}

	/** The CLI prints `value`: a line as it is, or a message. */
	print(value: unknown): void {
		const line = textOrJson(value);
		this.#bytes = Buffer.concat([this.#bytes, Buffer.from(`${line}\n`)]);
		if (line !== "")
			this.journal.push({ line, offset: this.#bytes.byteLength });
		this.onPrint();
		this.#wake();
	}

	/** The program ends, and with it the host. */
	end(ending: HostEnding = { kind: "vanished", stderrTail: "" }): void {
		this.#ending = ending;
		this.#wake();
	}

	#wake(): void {
		for (const wake of this.#waiting) wake();
		this.#waiting.clear();
	}

	async *lines(
		fromOffset: number,
		cancel: CancellationToken,
		following?: () => void,
	): AsyncGenerator<JournalLine> {
		const losses = this.#losses;
		// Following at once, as `tail` is from past 0; there is none for a host that is over.
		if (fromOffset > 0 && this.#ending === undefined) following?.();
		let reached = fromOffset;
		let delivered = 0;
		const lost = () =>
			new HostLinkFailure("stream_lost", "the fake stream dropped", reached);
		while (!cancel.isCancelled) {
			const next = this.journal.find((each) => each.offset > reached);
			if (next !== undefined) {
				if (this.failAfter !== undefined && delivered === this.failAfter) {
					this.failAfter = undefined;
					throw lost();
				}
				delivered += 1;
				reached = next.offset;
				yield next;
				continue;
			}
			if (losses !== this.#losses) throw lost();
			if (this.#ending !== undefined) return;
			await new Promise<void>((resolve) => {
				this.#waiting.add(resolve);
				cancel.onCancelled(resolve);
			});
		}
	}

	async write(line: string, afterOffset: number, at: number): Promise<void> {
		await Promise.resolve();
		if (this.#ending !== undefined) throw hostGone();
		if (
			this.refuseWrite === true ||
			(this.refuseWrite === "message" && line.includes('"type":"user"'))
		) {
			this.refuseWrite = false;
			throw hostGone();
		}
		this.inLog.push({ afterOffset, at, line });
		this.onWrite(line);
		if (this.slowWrites) await loopTurn();
	}

	async restart(
		args: readonly string[],
		mark: readonly string[],
	): Promise<void> {
		await Promise.resolve();
		if (this.refuseRestart) {
			this.refuseRestart = false;
			throw new HostLinkFailure(
				"write_failed",
				"the fake host did not start its CLI again",
				undefined,
			);
		}
		this.restarts.push({ args, mark });
		// In place, or for one that is over a host in its place (`hostOn`).
		this.#ending = undefined;
		for (const line of mark) this.print(line);
		this.onRestart(args);
	}

	/** The marks of each time the CLI was put to sleep. */
	readonly sleeps: (readonly string[])[] = [];

	/** The next sleep fails as a host that could not stop its CLI does. */
	refuseSleep = false;
	/** The next sleep stops the CLI, but says something it started is still running. */
	leaveRunning = false;
	/** How long ago, in seconds, the journal last changed (`lastActivity`). */
	age: number | undefined;

	async sleep(mark: readonly string[]): Promise<void> {
		await Promise.resolve();
		if (this.#ending !== undefined) throw hostGone();
		if (this.refuseSleep) {
			this.refuseSleep = false;
			throw new HostLinkFailure(
				"write_failed",
				"the fake host did not stop its CLI",
				undefined,
			);
		}
		this.sleeps.push(mark);
		for (const line of mark) this.print(line);
		if (this.leaveRunning) {
			this.leaveRunning = false;
			throw new HostLinkFailure(
				"left_running",
				"these processes it started are still running after SIGKILL: 4242",
				undefined,
			);
		}
	}

	/**
	 * DevHub's idle record as the host keeps it (`markIdle`): the offset, and
	 * how many seconds ago it names. `elapse` ages it with the journal.
	 */
	idle: { offset: number; ageSeconds: number } | undefined;
	/** Each `markIdle`: the journal offset, and how long ago. */
	readonly marks: { offset: number; ago: number }[] = [];

	async lastActivity(): Promise<LastActivity> {
		return { journalAgeSeconds: this.age ?? 0, idle: this.idle };
	}

	async markIdle(offset: number, ago: number): Promise<void> {
		await Promise.resolve();
		this.marks.push({ offset, ago });
		this.idle = { offset, ageSeconds: ago };
	}

	/**
	 * `seconds` pass on the host while no DevHub follows it: its records age,
	 * and so does the journal, unless something wrote to it since (`age`).
	 */
	elapse(seconds: number): void {
		this.age = (this.age ?? 0) + seconds;
		if (this.idle !== undefined)
			this.idle = {
				...this.idle,
				ageSeconds: this.idle.ageSeconds + seconds,
			};
	}

	async keep(line: string, afterOffset: number, at: number): Promise<void> {
		this.inLog.push({ afterOffset, at, line });
	}

	async sentLog(): Promise<readonly SentRecord[]> {
		return [...this.inLog];
	}

	async journalSize(): Promise<number> {
		return this.#bytes.byteLength;
	}

	async over(again: boolean): Promise<HostOver> {
		await Promise.resolve();
		if (this.#ending === undefined) return "running";
		return this.sayOver(overMark(this.#ending), again);
	}

	/** `OVER_SCRIPT` given the line `mark`: the one place here that says when it is said. */
	sayOver(mark: string, again: boolean): HostOver {
		if (this.#ending === undefined) return "running";
		const last = this.journal.at(-1)?.line ?? "";
		if (!again && (last === SLEEP_MARK || overOf(last) !== undefined))
			return "known";
		this.print(mark);
		return "said";
	}
}

/**
 * A machine for a real `HostLink`, with a `FakeHost` on it: every command it
 * is asked to run is that host's answer, in the form the script gives it,
 * unless `refuse` names a failure for it; the journal a stream of its bytes.
 */
export class FakeMachine implements HostRuntime {
	readonly names = { host: "the fake" };
	readonly host = new FakeHost();
	readonly #streams: {
		readonly flow: () => void;
		readonly end: (end: StreamEnd) => void;
	}[] = [];
	/** Every command asked, by its name in `LINK_COMMAND`. */
	readonly asked: LinkCommand[] = [];
	/**
	 * What the next commands meet instead of an answer: a failure, or a
	 * promise that settles when the test says.
	 */
	refuse: (what: LinkCommand) => Promise<never> | undefined = () => undefined;
	/** How many streams of the journal were started. */
	streams = 0;
	/** New streams neither follow nor fail, as an ssh slow to connect, until `loseStreams`. */
	holdStreams = false;

	constructor() {
		this.host.onPrint = () => {
			for (const stream of this.#streams) stream.flow();
		};
	}

	/** Every stream now fails, as one whose ssh went away does. */
	loseStreams(): void {
		for (const stream of this.#streams.splice(0))
			stream.end({
				code: 255,
				signal: null,
				stderr: Buffer.from("ssh: connection lost\n"),
			});
	}

	/** The host is over: every stream ends as `STREAM_SCRIPT` does then. */
	endHost(): void {
		this.host.end();
		for (const stream of this.#streams.splice(0)) stream.end(HOST_OVER);
	}

	exec(request: ExecRequest): Promise<ExecResult> {
		// `sh -c <script> <name> <directory> <arguments>`
		const [, , , name, , ...args] = request.argv;
		const what = (Object.keys(LINK_COMMAND) as LinkCommand[]).find(
			(each) => LINK_COMMAND[each] === name,
		);
		if (what === undefined)
			throw new Error(`a link runs no command named ${String(name)}`);
		this.asked.push(what);
		return (
			this.refuse(what) ??
			this.#answer(
				what,
				args,
				Buffer.from(request.stdin ?? "").toString("utf8"),
			).then(
				(stdout) => anExecResult({ stdout }),
				(failure: unknown) => {
					if (!(failure instanceof HostLinkFailure)) throw failure;
					return anExecResult({
						code: failure.code === "host_gone" ? WRITE_EXIT.hostGone : 1,
						stderr: `${failure.message}\n`,
					});
				},
			)
		);
	}

	async #answer(
		what: LinkCommand,
		args: readonly string[],
		stdin: string,
	): Promise<string | Buffer> {
		const { host } = this;
		switch (what) {
			case "write":
			case "keep": {
				const [, offset, at, line] = /^(\d+)@(\d+) (.*)\n$/u.exec(stdin)!;
				await host[what](line!, Number(offset), Number(at));
				return "";
			}
			case "sentLog":
				return host.inLog
					.map((each) => writtenRecord(each.line, each.afterOffset, each.at!))
					.join("");
			case "journalSize":
				return `${String(host.bytes.byteLength)}\n`;
			case "journalEnd":
				return host.bytes.subarray(Number(args[0]) - 1);
			case "lastActivity": {
				const { journalAgeSeconds: journalAge, idle } =
					await host.lastActivity();
				return `${String(journalAge)}\n${idle === undefined ? "" : `${String(idle.offset)} ${String(idle.ageSeconds)}\n`}`;
			}
			case "markIdle":
				await host.markIdle(Number(args[0]), Number(args[1]));
				return "";
			case "ending":
				if (host.ending === undefined) return "running\n";
				return `${host.ending.kind === "exited" ? `exit ${String(host.ending.code)}` : host.ending.kind === "host_failed" ? "exit host" : "vanished"}\n${host.ending.stderrTail}`;
			case "over": {
				const said = host.sayOver(stdin.slice(0, -1), args[0] === "again");
				return said === "said" ? "" : `${said}\n`;
			}
			case "restart": {
				if (host.ending !== undefined) throw hostGone();
				const { argv, rest } = argvRead(stdin);
				await host.restart(argv.slice(1), rest.split("\n").slice(0, -1));
				return "";
			}
			case "replace":
			case "unreplace":
				throw new Error(`this machine has no pane to start a host in: ${what}`);
		}
	}

	spawnStream(request: StreamRequest): ByteStream {
		this.streams += 1;
		// As `STREAM_SCRIPT` does: from the newline before the offset, and no
		// `tail` at all for a host that is over.
		const from = Number(request.argv[5]);
		const over = this.host.ending !== undefined;
		const held = this.holdStreams;
		const chunks: Buffer[] = [];
		let sent = Math.max(0, from - 1);
		let wake: (() => void) | undefined;
		let ending = false;
		let settle: (end: StreamEnd) => void = () => undefined;
		const ended = new Promise<StreamEnd>((resolve) => (settle = resolve));
		const end = (outcome: StreamEnd) => {
			ending = true;
			settle(outcome);
			wake?.();
		};
		const stream = {
			flow: () => {
				if (over || held) return;
				chunks.push(this.host.bytes.subarray(sent));
				sent = this.host.bytes.byteLength;
				wake?.();
			},
			end,
		};
		if (over) queueMicrotask(() => stream.end(HOST_OVER));
		else this.#streams.push(stream);
		stream.flow();
		const kill = () => {
			const at = this.#streams.indexOf(stream);
			if (at >= 0) this.#streams.splice(at, 1);
			if (!ending)
				end({ code: null, signal: "SIGTERM", stderr: Buffer.alloc(0) });
		};
		request.cancel.onCancelled(kill);
		return {
			stdout: (async function* () {
				for (;;) {
					const chunk = chunks.shift();
					if (chunk !== undefined) {
						if (chunk.byteLength > 0) yield chunk;
						continue;
					}
					if (ending) return;
					await new Promise<void>((resolve) => (wake = resolve));
				}
			})(),
			ended,
			kill,
		};
	}
}

/** An argv with its count before it, as `argvWords` writes one to the host, and what follows it. */
export function argvRead(text: string): {
	readonly argv: readonly string[];
	readonly rest: string;
} {
	const lines = text.split("\n");
	const argv = Array.from({ length: Number(lines.shift()) }, () =>
		lines.splice(0, Number(lines.shift()) + 1).join("\n"),
	);
	return { argv, rest: lines.join("\n") };
}

export type LinkCommand = keyof typeof LINK_COMMAND;

const HOST_OVER: StreamEnd = {
	code: STREAM_EXIT.hostOver,
	signal: null,
	stderr: Buffer.alloc(0),
};
