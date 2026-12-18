/**
 * One page's view of one PTY (`ptyView.ts`), on the real engine and a
 * stream faked in memory: what the page is shown comes from the snapshot
 * and the output after it; its keys, bytes and size go back on the stream;
 * a resync or a new size starts again from a fresh snapshot; the PTY's end
 * ends the view.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { ControlToPage } from "../../ipc/terminalControl.js";
import type {
	PtyEvent,
	PtyInput,
	PtySize,
	PtySnapshot,
	PtyStream,
} from "../pty/ptyServer.js";
import { PtyView, strokeOf } from "./ptyView.js";
import { LibGhosttyVt } from "./vt/libghosttyVt.js";

const WASM = fileURLToPath(
	new URL("../../../vendor/libghostty-vt/ghostty-vt.wasm", import.meta.url),
);

let vt: LibGhosttyVt;
beforeAll(async () => {
	vt = await LibGhosttyVt.load(readFileSync(WASM));
});

const enc = (text: string) => new TextEncoder().encode(text);

/** One PTY's stream, in memory: what was watched, typed and sized. */
class FakeStream implements PtyStream {
	readonly watches: ((event: PtyEvent) => void)[] = [];
	readonly typed: PtyInput[] = [];
	readonly sized: PtySize[] = [];
	screen = "";
	size: PtySize = { cols: 20, rows: 4 };

	watch(
		_id: string,
		on: (event: PtyEvent) => void,
	): Promise<{ readonly snapshot: PtySnapshot; dispose(): void }> {
		this.watches.push(on);
		return Promise.resolve({
			snapshot: {
				...this.size,
				vt: enc(this.screen),
				facts: { title: "", command: "zsh", cwd: "/w/api" },
				alternate: false,
				history: 0,
			},
			dispose: () => undefined,
		});
	}
	subscribe(): { dispose(): void } {
		return { dispose: () => undefined };
	}
	input(_id: string, input: PtyInput): void {
		this.typed.push(input);
	}
	resize(_id: string, size: PtySize): Promise<void> {
		this.sized.push(size);
		this.size = size;
		return Promise.resolve();
	}
	/** As the machine's stream does: to the current watch. */
	emit(event: PtyEvent): void {
		this.watches.at(-1)?.(event);
	}
}

/** Timers the test runs: a frame is drawn when the test says. */
class Frames {
	private due: (() => void)[] = [];
	set = (fn: () => void): unknown => {
		this.due.push(fn);
		return fn;
	};
	clear = (handle: unknown): void => {
		this.due = this.due.filter((fn) => fn !== handle);
	};
	run(): void {
		for (const fn of this.due.splice(0)) fn();
	}
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function view(stream = new FakeStream()) {
	const posted: ControlToPage[] = [];
	const ended: string[] = [];
	const frames = new Frames();
	const v = new PtyView({
		stream,
		id: "agent-1",
		vt,
		cols: stream.size.cols,
		rows: stream.size.rows,
		post: (message) => posted.push(message),
		ended: (reason) => ended.push(reason),
		timers: frames,
	});
	/** Every row of text the page was sent, last frame's last. */
	const shown = () =>
		posted.flatMap((message) =>
			message.kind === "pane"
				? message.frame.dirty.map((row) => row.cells.join("").trimEnd())
				: [],
		);
	return { v, stream, posted, ended, frames, shown };
}

describe("a PTY's view in the pty host", () => {
	it("shows the snapshot, then the output after it", async () => {
		const stream = new FakeStream();
		stream.screen = "before";
		const { frames, posted, shown } = view(stream);
		await settle();
		frames.run();
		expect(posted[0]).toMatchObject({ kind: "layout", cols: 20, rows: 4 });
		expect(shown()).toContain("before");
		stream.emit({ kind: "output", id: "agent-1", bytes: enc("\r\nafter") });
		frames.run();
		expect(shown()).toContain("after");
	});

	it("sends the page's keys, bytes and pastes on the stream, by what they are", async () => {
		const { v, stream, posted } = view();
		await settle();
		v.receive({ kind: "keys", keys: ["Enter", "C-c", "a", "NoSuchKey"] });
		v.receive({ kind: "bytes", bytes: enc("\u001b[A") });
		v.receive({ kind: "paste", text: "two\nlines" });
		// Text no key carried (an IME's commit) is written as it reads.
		v.receive({ kind: "text", text: "日本" });
		expect(stream.typed).toEqual([
			{
				kind: "keys",
				keys: [strokeOf("Enter"), strokeOf("C-c"), strokeOf("a")],
			},
			{ kind: "bytes", bytes: enc("\u001b[A") },
			{ kind: "paste", text: "two\nlines" },
			{ kind: "bytes", bytes: enc("日本") },
		]);
		expect(strokeOf("Enter")).toMatchObject({ key: { name: "CR" } });
		expect(strokeOf("C-c")).toMatchObject({ ctrl: true, key: { char: "c" } });
		// A key that is no key is said, never sent as something else.
		expect(posted).toContainEqual({
			kind: "failure",
			summary: "キー NoSuchKey はターミナルに送れません。",
		});
	});

	it("sizes the PTY to the view, then starts again from a snapshot at that size", async () => {
		const { v, stream, posted } = view();
		await settle();
		v.receive({ kind: "resize", cols: 30, rows: 6 });
		await settle();
		expect(stream.sized).toEqual([{ cols: 30, rows: 6 }]);
		expect(stream.watches).toHaveLength(2);
		expect(posted.filter((m) => m.kind === "layout").at(-1)).toMatchObject({
			cols: 30,
			rows: 6,
		});
	});

	it("starts again from a fresh snapshot when the stream says output was dropped", async () => {
		const stream = new FakeStream();
		const { frames, shown } = view(stream);
		await settle();
		stream.screen = "caught up";
		stream.emit({ kind: "resync", id: "agent-1" });
		await settle();
		frames.run();
		expect(stream.watches).toHaveLength(2);
		expect(shown()).toContain("caught up");
	});

	it("ends when its PTY does, and says why", async () => {
		const { v, stream, posted, ended } = view();
		await settle();
		stream.emit({ kind: "exited", id: "agent-1", exit: { status: 0 } });
		expect(ended).toEqual(["exited"]);
		expect(posted.at(-1)).toEqual({ kind: "ended", reason: "exited" });
		v.receive({ kind: "keys", keys: ["a"] });
		expect(stream.typed).toEqual([]);
	});

	it("draws a wheel's scroll at once, not after the frame timer", async () => {
		const stream = new FakeStream();
		stream.screen = Array.from(
			{ length: 30 },
			(_, n) => `line ${String(n)}`,
		).join("\r\n");
		const { v, frames, posted } = view(stream);
		await settle();
		frames.run();
		for (const m of posted)
			if (m.kind === "pane") v.receive({ kind: "ack", seq: m.seq });
		// Output pending on the timer, then the wheel: one frame, now, with
		// the output and the move in it.
		stream.emit({ kind: "output", id: "agent-1", bytes: enc("\r\nmore") });
		const before = posted.length;
		v.receive({ kind: "wheel", lines: -3 });
		const fresh = posted.slice(before);
		expect(
			fresh.flatMap((m) => (m.kind === "pane" ? [m.frame.scrolled] : [])),
		).toEqual([-3]);
		frames.run();
		expect(posted.slice(before + fresh.length)).toEqual([]);
	});

	it("scrolls its own history by the wheel, says how far each frame moved, and comes back down for a key, however much was written meanwhile", async () => {
		const stream = new FakeStream();
		stream.screen = Array.from(
			{ length: 30 },
			(_, n) => `line ${String(n)}`,
		).join("\r\n");
		const { v, frames, posted } = view(stream);
		await settle();
		frames.run();
		/** The moves of the frames since the last ask, each acknowledged. */
		let seen = posted.length;
		const moved = () => {
			frames.run();
			const fresh = posted.slice(seen);
			seen = posted.length;
			return fresh.flatMap((m) => {
				if (m.kind !== "pane") return [];
				v.receive({ kind: "ack", seq: m.seq });
				return [m.frame.scrolled];
			});
		};
		v.receive({ kind: "wheel", lines: -3 });
		expect(moved()).toEqual([-3]);
		// Past the top: as far as the history goes, and said so.
		v.receive({ kind: "wheel", lines: -100 });
		expect(moved()).toEqual([-23]);
		// At the top, a wheel up moves nothing, and nothing is sent.
		v.receive({ kind: "wheel", lines: -1 });
		expect(moved()).toEqual([]);
		// Output while it is up: the view stays where it was.
		stream.emit({
			kind: "output",
			id: "agent-1",
			bytes: enc("\r\nmore\r\nand more"),
		});
		expect(moved().filter((one) => one !== undefined)).toEqual([]);
		// A key brings it down to the bottom: every row between, the output
		// that came meanwhile included.
		v.receive({ kind: "keys", keys: ["a"] });
		expect(moved()).toEqual([28]);
		// At the bottom, a wheel down moves nothing.
		v.receive({ kind: "wheel", lines: 5 });
		expect(moved()).toEqual([]);
	});

	it("copies a selection from every row the engine keeps: the rows the view scrolled past too", async () => {
		const stream = new FakeStream();
		// 30 lines on a screen of 4, and a line that wraps across two rows.
		stream.screen = [
			...Array.from({ length: 30 }, (_, n) => `line ${String(n)}`),
			"abcdefghijklmnopqrstuvwxyz",
			"end",
		].join("\r\n");
		const { v, frames, posted } = view(stream);
		await settle();
		frames.run();
		const tops = () =>
			posted.flatMap((m) => (m.kind === "pane" ? [m.frame.top] : []));
		// The screen's first row in the engine's: 33 rows kept, 4 on screen.
		expect(tops().at(-1)).toBe(29);
		for (const m of posted)
			if (m.kind === "pane") v.receive({ kind: "ack", seq: m.seq });
		v.receive({ kind: "wheel", lines: -10 });
		frames.run();
		expect(tops().at(-1)).toBe(19);
		const before = posted.length;
		// From "line 2" (far above the screen) to the wrapped line's end
		// (below it): one clipboard, every row between, the wrap joined.
		v.receive({
			kind: "copy",
			selection: {
				anchor: { x: 0, y: 2 },
				head: { x: 5, y: 31 },
				unit: "cell",
			},
		});
		const copied = posted
			.slice(before)
			.flatMap((m) => (m.kind === "clipboard" ? [m.text] : []));
		expect(copied).toEqual([
			[
				...Array.from({ length: 28 }, (_, n) => `line ${String(n + 2)}`),
				"abcdefghijklmnopqrstuvwxyz",
			].join("\n"),
		]);
	});
});
