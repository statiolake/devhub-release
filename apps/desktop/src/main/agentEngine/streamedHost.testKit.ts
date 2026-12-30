/**
 * The fake host as main has that of an Agent on another machine: the engine
 * reads its journal as bytes, so main never asks for its lines.
 */

import type { ConversationHost } from "../agent/conversation/conversationHost.js";
import { NO_FORK, NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import type { ConversationServices } from "./engineAnswers.js";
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

/** What main answers for an Agent there; what is asked of this machine alone is refused. */
export function servicesElsewhere(
	host: () => ConversationHost,
	streams: () => HostRuntime,
): ConversationServices {
	const refuse = () => Promise.reject(new Error("not on this machine"));
	return {
		prepareHost: refuse,
		cli: refuse,
		cliStarted: () => undefined,
		mayWrite: async () => undefined,
		replaceHost: refuse,
		host,
		journal: async () => ({
			runtime: streams(),
			directory: "/home/user/.devhub/agents/a",
		}),
		goalJudge: NO_GOAL_JUDGE,
		codex: () => undefined,
		asides: NO_FORK,
	};
}

export class HostStreams implements HostRuntime {
	readonly names = { host: "the fake" };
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

	/** In two chunks, so that a line can straddle them. */
	#send(following: Following): void {
		const { bytes } = this.#host;
		if (following.sent >= bytes.byteLength) return;
		const rest = bytes.subarray(following.sent);
		const half = Math.floor(rest.byteLength / 2);
		following.sink.postMessage(rest.subarray(0, half));
		following.sink.postMessage(rest.subarray(half));
		following.sent = bytes.byteLength;
	}

	/** As when the process host dies. */
	lose(): void {
		this.all
			.at(-1)
			?.end(portFailure("failed", { technical: "the process host ended" }));
	}
}
