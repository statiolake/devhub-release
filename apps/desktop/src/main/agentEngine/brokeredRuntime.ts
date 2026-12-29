/**
 * The machine of an Agent on another machine, as the conversation engine
 * reaches it: main's runtime of it, at one remove.
 *
 * The engine follows that Agent's journal itself, with the same `HostLink`
 * an Agent on this machine has; only what needs the machine is main's. A
 * stream (`spawnStream`) is started by main's runtime — the `ssh -T` it
 * composes, the session slot it holds, its refusals — in the process host,
 * and its bytes come here over a port of their own (`StreamRequest.sink`), so
 * that main brokers the stream and never reads it. How it ended comes from
 * main, which is where the refusal is decided. A command (`exec`: the end of
 * the journal of a host that is over) is main's and answered as data.
 */

import type { ConversationEngineOptions } from "./engine.js";
import { KeptChunks } from "../terminal/keptChunks.js";
import { bufferOf } from "../../model/bytes.js";
import { Buffer } from "node:buffer";

import type { AgentId } from "../../model/ids.js";
import type { HostRuntime } from "../agent/conversation/hostLink.js";
import type {
	ByteStream,
	ExecRequest,
	ExecResult,
	StreamEnd,
	StreamRequest,
} from "../runtime/runtime.js";
import type { EngineQuestion, ExecAnswer } from "./protocol.js";
import type { HeardPort } from "../../ipc/eventPort.js";
import type { MachineNames } from "../../model/machineName.js";

interface Flowing {
	/** Its bytes; they end when the port says so or closes, or the stream failed. */
	readonly chunks: KeptChunks<Buffer>;
	readonly settle: (end: StreamEnd) => void;
	readonly fail: (error: Error) => void;
}

/** Every brokered stream of one engine, by the number it gave main. */
export class StreamBroker {
	readonly #post: ConversationEngineOptions["post"];
	readonly #streams = new Map<number, Flowing>();
	#next = 1;

	constructor(post: ConversationEngineOptions["post"]) {
		this.#post = post;
	}

	/** A stream of `agentId`'s machine, started by main. */
	open(agentId: AgentId, request: StreamRequest): ByteStream {
		if (request.source !== undefined || request.link !== undefined) {
			// Main gives the engine's streams a port for their bytes alone; a
			// stream that writes its program's stdin is not brokered.
			throw new Error("a brokered stream carries no stdin: `source` or `link`");
		}
		const stream = this.#next++;
		let settle: (end: StreamEnd) => void = () => undefined;
		let fail: (error: Error) => void = () => undefined;
		const ended = new Promise<StreamEnd>((resolve, reject) => {
			settle = resolve;
			fail = reject;
		});
		// Read a moment later by the caller, as `ByteStream` says.
		ended.then(
			() => undefined,
			() => undefined,
		);
		const flowing: Flowing = {
			chunks: new KeptChunks(),
			settle,
			fail,
		};
		this.#streams.set(stream, flowing);
		this.#post({
			type: "stream-open",
			stream,
			agentId,
			argv: request.argv,
			...(request.cwd === undefined ? {} : { cwd: request.cwd }),
			...(request.env === undefined ? {} : { env: request.env }),
		});
		let killed = false;
		const kill = () => {
			if (killed || !this.#streams.has(stream)) return;
			killed = true;
			this.#post({ type: "stream-cancel", stream });
		};
		request.cancel.onCancelled(kill);
		return { stdout: flowing.chunks.read(), ended, kill };
	}

	/** The port a stream's bytes come on, from main. */
	port(stream: number, port: HeardPort): void {
		const flowing = this.#streams.get(stream);
		if (flowing === undefined) {
			port.close();
			return;
		}
		port.on("message", ({ data }) => {
			if (data === null) {
				flowing.chunks.end();
				port.close();
				return;
			}
			flowing.chunks.add(bufferOf(data as Uint8Array));
		});
		// A process host that ended takes its end of the port with it.
		port.on("close", () => flowing.chunks.end());
		port.start();
	}

	/** How a stream ended, from main: its end, or why there was none. */
	ended(stream: number, outcome: StreamEnd | Error): void {
		const flowing = this.#streams.get(stream);
		if (flowing === undefined) return;
		this.#streams.delete(stream);
		if (outcome instanceof Error) {
			// No more bytes will come that mean anything: the reader is told why.
			flowing.chunks.end();
			flowing.fail(outcome);
		} else {
			flowing.settle(outcome);
		}
	}
}

/** `agentId`'s machine, as main reaches it, for its `HostLink` here. */
export function brokeredRuntime(
	agentId: AgentId,
	names: MachineNames,
	streams: StreamBroker,
	ask: (question: EngineQuestion) => Promise<unknown>,
): HostRuntime {
	return {
		names,
		spawnStream: (request) => streams.open(agentId, request),
		async exec(request: ExecRequest): Promise<ExecResult> {
			const answer = (await ask({
				kind: "exec",
				argv: request.argv,
				...(request.cwd === undefined ? {} : { cwd: request.cwd }),
				...(request.env === undefined ? {} : { env: request.env }),
				...(request.stdin === undefined ? {} : { stdin: request.stdin }),
				timeoutMs: request.deadline.budgetMs,
				stdoutBytes: request.limits.stdoutBytes,
				stderrBytes: request.limits.stderrBytes,
				overflow: request.limits.overflow.kind,
			})) as ExecAnswer;
			if (answer.kind === "overflow") {
				const { overflow } = request.limits;
				throw overflow.kind === "fail"
					? overflow.failure()
					: new Error("a command main ran for the engine overflowed");
			}
			return {
				code: answer.code,
				signal: answer.signal,
				stdout: bufferOf(answer.stdout),
				stderr: bufferOf(answer.stderr),
			};
		},
	};
}
