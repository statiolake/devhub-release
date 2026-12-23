/**
 * The host of an Agent on another machine, as main has it: the fake one,
 * whose journal the engine reads as bytes on a stream main starts there
 * (`runtime`). The engine follows it itself, so main never asks for its lines.
 */

import { Buffer } from "node:buffer";
import { FakeHost } from "../agent/conversation/fakeHost.testKit.js";
import type { HostRuntime } from "../agent/conversation/hostLink.js";
import type { StreamEnd, StreamRequest } from "../runtime/runtime.js";
import { portFailure } from "../terminal/ports.js";
import type { StreamSink } from "../terminal/streamRun.js";

interface Following {
	readonly fromOffset: number;
	readonly sink: StreamSink;
	readonly end: (outcome: StreamEnd | Error) => void;
	sent: number;
}

/** Streams of the journal of `host`, to the port each is told to send to. */
export class HostStreams implements HostRuntime {
	readonly names = { host: "the fake" };
	/** Every stream main started on this machine, from the offset it asked. */
	readonly all: Following[] = [];
	readonly #host: FakeHost;

	constructor(host: FakeHost) {
		this.#host = host;
		host.onPrint = () => {
			for (const following of this.all) this.#send(following);
		};
		host.lines = () => {
			throw new Error("main does not follow the journal in this test");
		};
	}

	exec(): Promise<never> {
		return Promise.reject(new Error("no command in this test"));
	}

	spawnStream(request: StreamRequest) {
		const { sink } = request;
		if (sink === undefined)
			throw new Error("main reads no journal itself in this test");
		let settle: (end: StreamEnd) => void = () => undefined;
		let fail: (error: Error) => void = () => undefined;
		const ended = new Promise<StreamEnd>((resolve, reject) => {
			settle = resolve;
			fail = reject;
		});
		const fromOffset = Number(request.argv[5]);
		let over = false;
		const following: Following = {
			fromOffset,
			sink,
			// As `STREAM_SCRIPT`'s `tail` does: from the newline before the offset.
			sent: Math.max(0, fromOffset - 1),
			end: (outcome) => {
				if (over) return;
				over = true;
				following.sent = Number.POSITIVE_INFINITY;
				sink.postMessage(null);
				sink.close();
				if (outcome instanceof Error) fail(outcome);
				else settle(outcome);
			},
		};
		this.all.push(following);
		request.cancel.onCancelled(() =>
			following.end({
				code: null,
				signal: "SIGTERM",
				stderr: Buffer.alloc(0),
			}),
		);
		this.#send(following);
		return {
			stdout: (async function* () {})(),
			ended,
			kill: () => undefined,
		};
	}

	/** What the journal has that this stream has not sent yet, in two chunks, so a line can straddle them. */
	#send(following: Following): void {
		const { bytes } = this.#host;
		if (following.sent >= bytes.byteLength) return;
		const rest = bytes.subarray(following.sent);
		const half = Math.floor(rest.byteLength / 2);
		following.sink.postMessage(rest.subarray(0, half));
		following.sink.postMessage(rest.subarray(half));
		following.sent = bytes.byteLength;
	}

	/** The newest stream's process ended under it (a process host that died). */
	lose(): void {
		this.all
			.at(-1)
			?.end(portFailure("failed", { technical: "the process host ended" }));
	}
}
