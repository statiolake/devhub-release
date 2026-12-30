/**
 * One phone's event stream, written with backpressure (`docs/web-ui.md`, "How
 * the page reaches DevHub").
 *
 * A phone that sleeps or walks out of Wi-Fi leaves its socket open until TCP
 * gives up, minutes later: what was written meanwhile would all wait in main's
 * heap.
 */
import { limitLength } from "../../model/amounts.js";

/** The socket side of a stream: what `ServerResponse` gives. */
export interface SseSink {
	readonly writableLength: number;
	write(chunk: string): boolean;
	once(event: "drain", listener: () => void): unknown;
	destroy(): void;
}

export interface SseWriterOptions {
	/** Bytes the socket may hold, and as many again may wait here. */
	readonly cap: number;
	/** How long congestion may last with no drain before the stream is closed. */
	readonly stuckMs: number;
	/** Why it was closed for being stuck, in words, for main's log. */
	readonly onClose: (why: string) => void;
}

export class SseWriter {
	readonly #sink: SseSink;
	readonly #options: SseWriterOptions;
	/** What waits while congested, in order; a key is at most once. */
	#waiting: {
		readonly key: string | undefined;
		readonly frame: string;
		readonly bytes: number;
	}[] = [];
	#waitingBytes = 0;
	#draining = false;
	#stuck: ReturnType<typeof setTimeout> | undefined;
	#closed = false;

	constructor(sink: SseSink, options: SseWriterOptions) {
		this.#sink = sink;
		this.#options = options;
	}

	get closed(): boolean {
		return this.#closed;
	}

	/** How many frames wait for the socket. */
	get waiting(): number {
		return this.#waiting.length;
	}

	/**
	 * Written, or held while congested. `key`: a newer frame with the same key
	 * supersedes it. Absent, it is a step nothing later repeats (a conversation's
	 * events, a sign-out), and must be delivered.
	 */
	send(frame: string, key?: string): void {
		if (this.#closed) return;
		if (!this.#congested()) {
			this.#sink.write(frame);
			if (this.#overCap()) this.#congest();
			return;
		}
		if (key !== undefined) {
			const index = this.#waiting.findIndex((one) => one.key === key);
			if (index >= 0) {
				this.#waitingBytes -= this.#waiting[index]!.bytes;
				this.#waiting.splice(index, 1);
			}
		}
		const bytes = Buffer.byteLength(frame);
		this.#waiting.push({ key, frame, bytes });
		this.#waitingBytes += bytes;
		if (key === undefined && this.#waitingBytes > this.#options.cap)
			this.#close(
				`${String(this.#waitingBytes)} bytes waited for a socket that would not take them, and the next was a conversation's step, which is never dropped`,
			);
	}

	/** The stream ended: nothing more is written, nothing is said. */
	stop(): void {
		this.#closed = true;
		this.#clear();
	}

	#congested(): boolean {
		return this.#waiting.length > 0 || this.#overCap();
	}

	#overCap(): boolean {
		return this.#sink.writableLength > this.#options.cap;
	}

	#congest(): void {
		if (!this.#draining) {
			this.#draining = true;
			this.#sink.once("drain", () => {
				this.#draining = false;
				this.#drain();
			});
		}
		this.#stuck ??= setTimeout(() => {
			this.#stuck = undefined;
			this.#close(
				`congested for ${limitLength(this.#options.stuckMs, "en")} with no drain (${String(this.#sink.writableLength)} bytes unsent)`,
			);
		}, this.#options.stuckMs);
	}

	#drain(): void {
		if (this.#closed) return;
		if (this.#stuck !== undefined) clearTimeout(this.#stuck);
		this.#stuck = undefined;
		while (
			this.#waiting.length > 0 &&
			this.#sink.writableLength <= this.#options.cap
		) {
			const next = this.#waiting.shift()!;
			this.#waitingBytes -= next.bytes;
			this.#sink.write(next.frame);
		}
		if (this.#congested()) this.#congest();
	}

	#close(why: string): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#clear();
		this.#options.onClose(why);
		this.#sink.destroy();
	}

	#clear(): void {
		if (this.#stuck !== undefined) clearTimeout(this.#stuck);
		this.#stuck = undefined;
		this.#waiting = [];
		this.#waitingBytes = 0;
	}
}
