/**
 * One phone's event stream, written with backpressure.
 *
 * A phone that sleeps or walks out of Wi-Fi leaves its socket open until TCP
 * gives up, minutes later; everything written meanwhile waited in main's
 * heap. So each frame is written only while the socket's own buffer
 * (`writableLength`) is under `cap`. Past it the stream is congested, and
 * frames wait here instead, by what they are:
 *
 * - **Superseded.** What is the whole of something — a state
 *   (`ipc/calls.ts`), that the stream is alive — has a key; a newer one with
 *   the same key replaces the one waiting, so only the latest is sent when
 *   the socket drains.
 * - **Kept.** A frame with no key — a conversation's events, a restart, a
 *   sign-out — is a step nothing later repeats. It waits in order; but once
 *   what waits passes `cap` too, the stream is closed (`destroy`) rather than
 *   letting one of them go: the page opens it again by itself and attaches
 *   its conversations afresh (`web/link.ts`), which is how a phone gets what
 *   it missed.
 *
 * A stream congested for `stuckMs` with no drain is closed the same way. Each
 * close says why (`onClose`), for main's log.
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
	/** Bytes the socket may hold, and what may wait here, before congestion. */
	readonly cap: number;
	/** How long congestion may last with no drain before the stream is closed. */
	readonly stuckMs: number;
	/** The stream was closed for being stuck; why, in words. */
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
	 * Write `frame`, or hold it while congested. `key`: a newer frame with the
	 * same key supersedes it; absent, it must be delivered.
	 */
	send(frame: string, key?: string): void {
		if (this.#closed) return;
		if (!this.#congested()) {
			this.#sink.write(frame);
			if (this.#sink.writableLength > this.#options.cap) this.#congest();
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
		return (
			this.#waiting.length > 0 || this.#sink.writableLength > this.#options.cap
		);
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
