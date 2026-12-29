/**
 * What main and the process host say to each other (`client.ts`, `entry.ts`).
 *
 * Plain data both ways, numbered by the run: main asks for a child and may
 * end it; the host says what came out of it and how it ended. A stream is a
 * child with no end in sight (`terminal/streamRun.ts`): its bytes come back
 * here, or go to and come from the ports that came with `stream`, and are
 * never main's. Which port is which is numbered on one side and read back on
 * the other by the two functions at the end.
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
 * Which of a `stream`'s transferred ports is which (`StreamEnds`): the index
 * of its sink and of its source among them, or, for a link, the number the
 * program knows each by, one for each port in transfer order.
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
	/** With the ports `ports` numbers, transferred with it, in that order. */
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
	/** A `kill` or `stream-kill` was carried out: its process group was told to end. */
	| { readonly type: "killed"; readonly id: number }
	/** The host could not start the run at all (`spawn` threw). */
	| { readonly type: "threw"; readonly id: number; readonly message: string }
	/** A stream's bytes, for one that came without a port. */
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

/** A port that goes to the host with a stream: its sink, source or link port. */
export type TransferredPort = NonNullable<
	StreamEnds["sink"] | StreamEnds["source"] | StreamEnds["errSink"]
>;

/** A stream's ends as ports to transfer, and which of them is which. */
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
 * The ends a `stream` came with, from its transferred ports. Main numbers
 * them (`streamTransferOf`); a number that names no port is main's own bug, and
 * the stream is refused for it rather than run with an end missing.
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
