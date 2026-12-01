/**
 * Several ports over one program's stdin and stdout: the link of
 * `StreamRequest.link`, framed by `ipc/frames.ts`.
 *
 * It runs where the stream's child runs (the process host, in main), so
 * main never touches a byte of it. Each port's messages are written to the
 * program's stdin as frames, and each frame the program writes to stdout goes
 * to the port it names.
 *
 * How a link ends:
 * - a port closed here sends that port's `end`; an `end` from the program
 *   closes the port here;
 * - once every port is closed, from either side, the program's stdin is
 *   closed: the link's "closing the source closes stdin", which is how a far
 *   program learns that DevHub let go;
 * - the program's stdout over closes every port still open.
 *
 * A frame that breaks `frames.ts`'s rules, or one naming a port the link does
 * not have, is a fault: the stream is ended and says why (`StreamFault`). A frame for a port this side already closed is not: the program
 * may have written it before the `end` reached it, and it is dropped.
 */

import {
	encodeLinkFrame,
	LinkFrameError,
	LinkFrameReader,
} from "../../ipc/frames.js";

/**
 * One port of a link, used both ways: Electron's `MessagePortMain`, or a
 * test's adapter of one.
 */
export interface LinkPort {
	postMessage(message: unknown): void;
	on(event: "message", listener: (event: { data: unknown }) => void): unknown;
	on(event: "close", listener: () => void): unknown;
	start(): void;
	close(): void;
}

/** A link's ports, by the number the program knows each by. */
export type StreamLinkPorts = ReadonlyMap<number, LinkPort>;

/** The program's stdin, as the link writes it. */
export interface LinkStdin {
	write(bytes: Uint8Array): void;
	end(): void;
}

export class StreamLink {
	readonly #ports: StreamLinkPorts;
	readonly #open = new Set<number>();
	readonly #stdin: LinkStdin;
	readonly #fault: (reason: string) => void;
	readonly #reader = new LinkFrameReader();
	#over = false;

	/** `fault` ends the stream with its reason; the link is over after it. */
	constructor(
		ports: StreamLinkPorts,
		stdin: LinkStdin,
		fault: (reason: string) => void,
	) {
		this.#ports = ports;
		this.#stdin = stdin;
		this.#fault = fault;
		for (const [number, port] of ports) {
			this.#open.add(number);
			port.on("message", ({ data }) => this.#send(number, data));
			port.on("close", () => this.#closedHere(number));
		}
		if (ports.size === 0) stdin.end();
		for (const port of ports.values()) port.start();
	}

	/** Bytes the program wrote to stdout. */
	received(chunk: Uint8Array): void {
		if (this.#over) return;
		let frames;
		try {
			frames = this.#reader.push(chunk);
		} catch (error: unknown) {
			if (!(error instanceof LinkFrameError)) throw error;
			this.#faulted(`the program broke the link's framing: ${error.message}`);
			return;
		}
		for (const frame of frames) {
			const port = this.#ports.get(frame.port);
			if (port === undefined) {
				this.#faulted(
					`the program wrote to link port ${String(frame.port)}, which the link does not have`,
				);
				return;
			}
			if (!this.#open.has(frame.port)) continue;
			if ("end" in frame) {
				this.#open.delete(frame.port);
				port.close();
				this.#maybeEndStdin();
			} else {
				port.postMessage(frame.message);
			}
		}
	}

	/**
	 * The program's stdout is over: no port will hear from it again. Says so
	 * when it ended inside a frame, which is not a fault by itself — a
	 * connection that dropped, or a kill, ends there too (`StreamFault`).
	 */
	finished(): string | undefined {
		if (this.#over) return undefined;
		this.#over = true;
		const cutOff = this.#reader.pendingBytes;
		this.#closeAll();
		return cutOff > 0
			? `the program's stdout ended inside a link frame (${String(cutOff)} bytes of it)`
			: undefined;
	}

	#send(number: number, message: unknown): void {
		if (this.#over || !this.#open.has(number)) return;
		let bytes: Uint8Array;
		try {
			bytes = encodeLinkFrame({ port: number, message });
		} catch (error: unknown) {
			if (!(error instanceof LinkFrameError)) throw error;
			this.#faulted(error.message);
			return;
		}
		this.#stdin.write(bytes);
	}

	#closedHere(number: number): void {
		if (!this.#open.delete(number)) return;
		if (!this.#over) {
			this.#stdin.write(encodeLinkFrame({ port: number, end: true }));
		}
		this.#maybeEndStdin();
	}

	#maybeEndStdin(): void {
		if (this.#open.size === 0) this.#stdin.end();
	}

	#faulted(reason: string): void {
		this.#over = true;
		this.#closeAll();
		this.#fault(reason);
	}

	#closeAll(): void {
		const open = [...this.#open];
		this.#open.clear();
		for (const number of open) this.#ports.get(number)?.close();
		this.#stdin.end();
	}
}
