/**
 * The link of `StreamEnds.link`: several ports over one program's stdin and
 * stdout. How it frames them and how it ends: `docs/extensions.md`, "The duplex
 * stream".
 */

import type { EventPort } from "../../ipc/eventPort.js";
import {
	encodeLinkFrame,
	LinkFrameError,
	LinkFrameReader,
} from "../../ipc/frames.js";

/** A link's ports, by the number the program knows each by. */
export type StreamLinkPorts = ReadonlyMap<number, EventPort>;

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
			if (frame.kind === "end") {
				this.#open.delete(frame.port);
				port.close();
				this.#maybeEndStdin();
			} else {
				port.postMessage(frame.message);
			}
		}
	}

	/**
	 * The program's stdout is over. Answers with why when it ended inside a
	 * frame, which is not a fault by itself (`StreamFault`, `cut-off`).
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
			bytes = encodeLinkFrame({ kind: "message", port: number, message });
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
			this.#stdin.write(encodeLinkFrame({ kind: "end", port: number }));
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
