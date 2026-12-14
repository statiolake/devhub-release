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
		expect(stream.typed).toEqual([
			{
				kind: "keys",
				keys: [strokeOf("Enter"), strokeOf("C-c"), strokeOf("a")],
			},
			{ kind: "bytes", bytes: enc("\u001b[A") },
			{ kind: "paste", text: "two\nlines" },
		]);
		expect(strokeOf("Enter")).toMatchObject({ key: { name: "CR" } });
		expect(strokeOf("C-c")).toMatchObject({ ctrl: true, key: { char: "c" } });
		// A key that is no key is said, never sent as something else.
		expect(posted).toContainEqual({
			kind: "failure",
			summary: "The key NoSuchKey cannot be sent to a terminal",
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
});
