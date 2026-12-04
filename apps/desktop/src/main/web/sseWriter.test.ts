/**
 * A phone's stream under backpressure, over a fake socket whose buffer the
 * test fills and drains: superseded pushes keep only the latest, a
 * conversation's steps are never dropped (the stream closes instead), a stuck
 * stream closes, and heartbeats wait.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { type SseSink, SseWriter, sseFrame } from "./sseWriter.js";

class FakeSocket implements SseSink {
	writableLength = 0;
	readonly written: string[] = [];
	destroyed = false;
	#drain: (() => void)[] = [];
	/** Whether writes stay in the buffer (a phone not reading). */
	stalled = false;

	write(chunk: string): boolean {
		this.written.push(chunk);
		if (this.stalled) this.writableLength += chunk.length;
		return !this.stalled;
	}

	once(_event: "drain", listener: () => void): unknown {
		this.#drain.push(listener);
		return this;
	}

	destroy(): void {
		this.destroyed = true;
	}

	/** The phone read everything. */
	drain(): void {
		this.stalled = false;
		this.writableLength = 0;
		for (const listener of this.#drain.splice(0)) listener();
	}
}

const CAP = 100;

function writer(socket: FakeSocket, closes: string[] = []) {
	return new SseWriter(socket, {
		cap: CAP,
		stuckMs: 30_000,
		onClose: (why) => closes.push(why),
	});
}

afterEach(() => {
	vi.useRealTimers();
});

describe("a phone's stream", () => {
	it("frames a push from JSON made once", () => {
		expect(sseFrame("snapshot", '{"a":1}')).toBe(
			'data: {"channel":"snapshot","payload":{"a":1}}\n\n',
		);
		expect(JSON.parse(sseFrame("x", "null").slice(6))).toEqual({
			channel: "x",
			payload: null,
		});
	});

	it("writes straight through while the socket keeps up", () => {
		const socket = new FakeSocket();
		const stream = writer(socket);
		stream.send("a", "snapshot");
		stream.send("b");
		stream.comment("alive");
		expect(socket.written).toEqual(["a", "b", ": alive\n\n"]);
	});

	it("keeps only the latest of a superseded push while congested, in order with the rest", () => {
		const socket = new FakeSocket();
		socket.stalled = true;
		const stream = writer(socket);
		stream.send("x".repeat(CAP + 1), "snapshot");
		// Congested now: these wait.
		stream.send("snap-1", "snapshot");
		stream.send("event-1");
		stream.send("snap-2", "snapshot");
		stream.send("board-1", "board");
		stream.comment("alive");
		expect(socket.written).toHaveLength(1);
		expect(stream.waiting).toBe(3);
		socket.drain();
		expect(socket.written.slice(1)).toEqual(["event-1", "snap-2", "board-1"]);
		expect(stream.waiting).toBe(0);
		expect(socket.destroyed).toBe(false);
	});

	it("closes the stream rather than drop a conversation's step", () => {
		const socket = new FakeSocket();
		socket.stalled = true;
		const closes: string[] = [];
		const stream = writer(socket, closes);
		stream.send("x".repeat(CAP + 1));
		stream.send("e".repeat(60));
		expect(socket.destroyed).toBe(false);
		stream.send("e".repeat(60));
		expect(socket.destroyed).toBe(true);
		expect(closes).toEqual([expect.stringContaining("never dropped")]);
		expect(stream.closed).toBe(true);
		// Superseded pushes alone never close it: only the latest is held.
		const quiet = new FakeSocket();
		quiet.stalled = true;
		const snapshots = writer(quiet);
		for (let i = 0; i < 100; i += 1) snapshots.send("s".repeat(60), "snapshot");
		expect(quiet.destroyed).toBe(false);
	});

	it("closes a stream that stays congested with no drain", () => {
		vi.useFakeTimers();
		const socket = new FakeSocket();
		socket.stalled = true;
		const closes: string[] = [];
		const stream = writer(socket, closes);
		stream.send("x".repeat(CAP + 1), "snapshot");
		vi.advanceTimersByTime(29_999);
		expect(socket.destroyed).toBe(false);
		vi.advanceTimersByTime(1);
		expect(socket.destroyed).toBe(true);
		expect(closes).toEqual([expect.stringContaining("congested for 30 s")]);
		stream.send("late");
		expect(socket.written).toHaveLength(1);
	});

	it("is not closed for being stuck once it drains", () => {
		vi.useFakeTimers();
		const socket = new FakeSocket();
		socket.stalled = true;
		const stream = writer(socket);
		stream.send("x".repeat(CAP + 1), "snapshot");
		vi.advanceTimersByTime(20_000);
		socket.drain();
		vi.advanceTimersByTime(60_000);
		expect(socket.destroyed).toBe(false);
		stream.send("after");
		expect(socket.written.at(-1)).toBe("after");
	});
});
