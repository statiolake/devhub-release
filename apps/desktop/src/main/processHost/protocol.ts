/**
 * What main and the process host say to each other. A stream's bytes come back
 * here, or go to and come from the ports that came with it, and are never
 * main's.
 */

import type { EventPort } from "../../ipc/eventPort.js";
import type {
	ChildOutcome,
	ChildRequest,
	OutputStream,
	CommandSpec,
} from "../terminal/childRun.js";
import type { OwnSshNews } from "../terminal/ownSsh.js";
import type { StreamEnds, StreamExit } from "../terminal/streamRun.js";

/**
 * By index among the transferred ports; for a link, the number the program
 * knows each by, one for each port in transfer order.
 */
export type StreamPorts =
	| {
			readonly sink?: number;
			readonly source?: number;
			readonly errSink?: number;
	  }
	| { readonly link: readonly number[] };

export type ToHost =
	| {
			readonly type: "run";
			readonly id: number;
			readonly request: ChildRequest;
	  }
	| { readonly type: "kill"; readonly id: number }
	/** The ports `ports` numbers are transferred with it, in that order. */
	| {
			readonly type: "stream";
			readonly id: number;
			readonly spawn: CommandSpec;
			readonly ports: StreamPorts;
	  }
	| { readonly type: "stream-kill"; readonly id: number };

export type FromHost =
	| {
			readonly type: "output";
			readonly id: number;
			readonly chunk: Uint8Array;
			readonly stream: OutputStream;
	  }
	| {
			readonly type: "ended";
			readonly id: number;
			readonly outcome: ChildOutcome;
	  }
	/** Said once its process group was told to end. */
	| { readonly type: "killed"; readonly id: number }
	/** `spawn` threw. */
	| { readonly type: "threw"; readonly id: number; readonly message: string }
	/** For one that came without a port. */
	| {
			readonly type: "stream-data";
			readonly id: number;
			readonly chunk: Uint8Array;
	  }
	| {
			readonly type: "stream-ended";
			readonly id: number;
			readonly exit: StreamExit;
	  }
	| OwnSshNews;

export type TransferredPort = NonNullable<
	StreamEnds["sink"] | StreamEnds["source"] | StreamEnds["errSink"]
>;

export function streamTransferOf(ends: StreamEnds): {
	readonly ports: StreamPorts;
	readonly transfer: readonly TransferredPort[];
} {
	if (ends.link !== undefined) {
		return {
			ports: { link: [...ends.link.keys()] },
			transfer: [...ends.link.values()],
		};
	}
	const transfer: TransferredPort[] = [];
	const indexOf = (port: TransferredPort | undefined) =>
		port === undefined ? undefined : transfer.push(port) - 1;
	const sink = indexOf(ends.sink);
	const source = indexOf(ends.source);
	const errSink = indexOf(ends.errSink);
	return {
		ports: {
			...(sink === undefined ? {} : { sink }),
			...(source === undefined ? {} : { source }),
			...(errSink === undefined ? {} : { errSink }),
		},
		transfer,
	};
}

/**
 * A number that names no port is main's own bug, and the stream is refused for
 * it rather than run with an end missing.
 */
export function streamEndsOf(
	numbers: StreamPorts,
	ports: readonly EventPort[],
): StreamEnds {
	const at = (index: number): EventPort => {
		const port = ports[index];
		if (port === undefined) {
			throw new Error(
				`a stream came with ${String(ports.length)} ports and named port ${String(index)}`,
			);
		}
		return port;
	};
	if ("link" in numbers) {
		if (numbers.link.length !== ports.length) {
			throw new Error(
				`a stream's link numbered ${String(numbers.link.length)} ports and came with ${String(ports.length)}`,
			);
		}
		return {
			link: new Map(numbers.link.map((number, index) => [number, at(index)])),
		};
	}
	return {
		...(numbers.sink === undefined ? {} : { sink: at(numbers.sink) }),
		...(numbers.source === undefined ? {} : { source: at(numbers.source) }),
		...(numbers.errSink === undefined ? {} : { errSink: at(numbers.errSink) }),
	};
}
