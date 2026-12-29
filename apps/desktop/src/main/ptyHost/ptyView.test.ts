/**
 * One page's view of one PTY (`ptyView.ts`), on the real engine and a
 * stream faked in memory: what the page is shown comes from the snapshot
 * and the output after it; its keys, bytes and size go back on the stream;
 * a resync or a new size starts again from a fresh snapshot; the PTY's end
 * ends the view.
 */

import type { Clock } from "../../model/clock.js";
import type { GridSize } from "../../model/geometry.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import { aPageId } from "../../model/ids.testKit.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
	INPUT_UNREACHED,
	type ControlToPage,
} from "../../ipc/terminalControl.js";
import { Refusal } from "../../model/refusal.js";
import type {
	PtyEvent,
	PtyInput,
	PtySnapshot,
	PtyStream,
} from "../pty/ptyServer.js";
import { PtyView } from "./ptyView.js";
import {
	PANE_STATE,
	PANE_STATE_FIELDS,
	restoreSequence,
} from "../pty/tmux/restore.js";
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
	readonly sized: GridSize[] = [];
	screen = "";
	size: GridSize = { cols: 20, rows: 4 };
	/** The screen is given as tmux's is (`restoreSequence`), a line for each row; else as it stands. */
	wraps = false;
	/** A full-screen program has the screen. */
	alternate = false;
	/** Its program has ended, with this status. */
	status: number | undefined;

	watch(
		_id: string,
		on: (event: PtyEvent) => void,
	): Promise<{ readonly snapshot: PtySnapshot; dispose(): void }> {
		this.watches.push(on);
		const { cols, rows } = this.size;
		const lines = this.screen
			.split("\r\n")
			.flatMap((line) =>
				!this.wraps
					? [line]
					: (line.match(new RegExp(`.{1,${String(cols)}}`, "gu")) ?? []).map(
							(row, at, all) =>
								`${at < all.length - 1 ? "W" : "-"} \x1b[32m${row}\x1b[39m`,
						),
			)
			.slice(-(this.historyLimit + rows));
		const fields = PANE_STATE_FIELDS.map(() => "");
		fields[PANE_STATE.width] = String(cols);
		fields[PANE_STATE.height] = String(rows);
		fields[PANE_STATE.cursorY] = String(rows - 1);
		if (this.status !== undefined) {
			fields[PANE_STATE.dead] = "1";
			fields[PANE_STATE.deadStatus] = String(this.status);
			fields[PANE_STATE.cursorY] = String(lines.length - 1);
			fields[PANE_STATE.modes + 2] = "1";
		}
		return Promise.resolve({
			snapshot: {
				...this.size,
				vt: enc(
					this.wraps ? restoreSequence(lines, fields) : lines.join("\r\n"),
				),
				facts: { title: "", command: "zsh", cwd: "/w/api" },
				alternate: this.alternate,
				history: Math.max(0, lines.length - rows),
				historyLimit: this.historyLimit,
			},
			dispose: () => undefined,
		});
	}
	subscribe(): { dispose(): void } {
		return { dispose: () => undefined };
	}
	historyLimit = 2000;
	/** Why nothing typed arrives, while it does not. */
	refuses: Error | undefined;
	input(_id: string, input: PtyInput): Promise<void> {
		if (this.refuses !== undefined) return Promise.reject(this.refuses);
		this.typed.push(input);
		return Promise.resolve();
	}
	resize(_id: string, size: GridSize): Promise<void> {
		this.sized.push(size);
		this.size = size;
		return Promise.resolve();
	}
	/** As the machine's stream does: to the current watch. */
	emit(event: PtyEvent): void {
		this.watches.at(-1)?.(event);
	}
}

/** A clock whose timers the test runs: a frame is drawn when the test says. */
class Frames implements Clock {
	private due: (() => void)[] = [];
	now = (): number => Date.now();
	after = (_ms: number, run: () => void): (() => void) => {
		this.due.push(run);
		return () => {
			this.due = this.due.filter((one) => one !== run);
		};
	};
	run(): void {
		for (const fn of this.due.splice(0)) fn();
	}
}

function view(stream = new FakeStream()) {
	const posted: ControlToPage[] = [];
	const ended: string[] = [];
	const frames = new Frames();
	const v = new PtyView({
		stream,
		id: aPageId("agent-1"),
		vt,
		cols: stream.size.cols,
		rows: stream.size.rows,
		post: (message) => posted.push(message),
		ended: (reason) => ended.push(reason),
		clock: frames,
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
		await nextMoment();
		frames.run();
		expect(posted[0]).toMatchObject({ kind: "layout", cols: 20, rows: 4 });
		expect(shown()).toContain("before");
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\r\nafter"),
		});
		frames.run();
		expect(shown()).toContain("after");
	});

	it("sends the page's keys, text and pastes on the stream, by what they are", async () => {
		const { v, stream } = view();
		await nextMoment();
		v.receive({ kind: "keys", keys: ["<CR>", "<C-c>", "a"] });
		v.receive({ kind: "paste", text: "two\nlines" });
		// Text no key carried (an IME's commit) is written as it reads.
		v.receive({ kind: "text", text: "日本" });
		expect(stream.typed).toEqual([
			{
				kind: "keys",
				keys: ["<CR>", "<C-c>", "a"],
			},
			{ kind: "paste", text: "two\nlines" },
			{ kind: "bytes", bytes: enc("日本") },
		]);
	});

	it("says once that what is typed does not arrive, and again after some has", async () => {
		const { v, stream, posted } = view();
		await nextMoment();
		const said = () => posted.filter((message) => message.kind === "failure");
		const press = async () => {
			v.receive({ kind: "keys", keys: ["a"] });
			await nextMoment();
		};
		stream.refuses = new Error("no room");
		await press();
		await press();
		expect(said()).toEqual([
			{ kind: "failure", summary: INPUT_UNREACHED, technical: "no room" },
		]);
		stream.refuses = undefined;
		await press();
		// One worded for the person is said in its words.
		stream.refuses = new Refusal("a NUL", "NUL は貼り付けられません。");
		v.receive({ kind: "paste", text: "\0" });
		await nextMoment();
		expect(said().slice(1)).toEqual([
			{ kind: "failure", summary: "NUL は貼り付けられません。" },
		]);
	});

	it("sizes the PTY to the view, then starts again from a snapshot at that size", async () => {
		const { v, stream, posted } = view();
		await nextMoment();
		v.receive({ kind: "resize", cols: 30, rows: 6 });
		await nextMoment();
		expect(stream.sized).toEqual([{ cols: 30, rows: 6 }]);
		expect(stream.watches).toHaveLength(2);
		expect(posted.filter((m) => m.kind === "layout").at(-1)).toMatchObject({
			cols: 30,
			rows: 6,
		});
	});

	it("keeps as much history as its PTY does", async () => {
		const stream = new FakeStream();
		stream.historyLimit = 3000;
		stream.screen = Array.from(
			{ length: 2500 },
			(_, i) => `line ${String(i)}`,
		).join("\r\n");
		const { v, frames, shown } = view(stream);
		await nextMoment();
		frames.run();
		v.receive({ kind: "wheel", lines: -2500 });
		expect(shown()).toContain("line 0");
	});

	it("keeps more once its PTY does, on what it is scrolled back to", async () => {
		const stream = new FakeStream();
		stream.wraps = true;
		stream.historyLimit = 100;
		const lines = Array.from({ length: 2500 }, (_, i) => `line ${String(i)}`);
		stream.screen = lines.join("\r\n");
		const { v, frames, shown } = view(stream);
		await nextMoment();
		frames.run();
		v.receive({ kind: "wheel", lines: -50 });
		/** The first row of the picture drawn last. */
		const top = () => {
			frames.run();
			v.receive({ kind: "ack", seq: Number.MAX_SAFE_INTEGER });
			return shown().at(-4);
		};
		const text = top();
		expect(text).toBe("line 2446");
		stream.historyLimit = 3000;
		stream.emit({ kind: "resync", id: aPageId("agent-1") });
		await nextMoment();
		expect(top()).toBe(text);
		v.receive({ kind: "wheel", lines: -2500 });
		expect(top()).toBe("line 0");
	});

	it("starts again from a fresh snapshot when the stream says output was dropped", async () => {
		const stream = new FakeStream();
		const { frames, shown } = view(stream);
		await nextMoment();
		stream.screen = "caught up";
		stream.emit({ kind: "resync", id: aPageId("agent-1") });
		await nextMoment();
		frames.run();
		expect(stream.watches).toHaveLength(2);
		expect(shown()).toContain("caught up");
	});

	it("reads what was under a full-screen program sized in it as it leaves, and draws nothing before", async () => {
		const stream = new FakeStream();
		stream.screen = "$ vim";
		const { v, frames, shown } = view(stream);
		await nextMoment();
		stream.alternate = true;
		stream.screen = "\x1b[?1049hthe file";
		v.receive({ kind: "resize", cols: 30, rows: 4 });
		await nextMoment();
		frames.run();
		v.receive({ kind: "ack", seq: Number.MAX_SAFE_INTEGER });
		expect(shown().at(-4)).toBe("the file");
		const before = shown().length;
		stream.alternate = false;
		stream.screen = "$ vim\r\n$ ";
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[?1049l\r\n$ "),
		});
		frames.run();
		expect(shown()).toHaveLength(before);
		await nextMoment();
		frames.run();
		expect(stream.watches).toHaveLength(3);
		expect(shown().slice(before, before + 2)).toEqual(["$ vim", "$"]);
	});

	it("asks for one size at a time: a drag's newest when the last is drawn, none between", async () => {
		const stream = new FakeStream();
		const answers: (() => void)[] = [];
		stream.resize = (_id, size) => {
			stream.sized.push(size);
			return new Promise((resolve) => {
				answers.push(() => {
					stream.size = size;
					resolve();
				});
			});
		};
		const { v } = view(stream);
		await nextMoment();
		for (let cols = 21; cols <= 60; cols++)
			v.receive({ kind: "resize", cols, rows: 4 });
		await nextMoment();
		expect(stream.sized).toEqual([{ cols: 21, rows: 4 }]);
		answers.shift()?.();
		await nextMoment();
		expect(stream.sized.slice(1)).toEqual([{ cols: 60, rows: 4 }]);
		answers.shift()?.();
		await nextMoment();
		expect(stream.sized).toHaveLength(2);
		// The first picture, and one at each size asked for.
		expect(stream.watches).toHaveLength(3);
		// The next size is asked for as any.
		v.receive({ kind: "resize", cols: 61, rows: 4 });
		expect(stream.sized.at(-1)).toEqual({ cols: 61, rows: 4 });
	});

	it("stays on the text it is scrolled back to when its size or its picture is new", async () => {
		const stream = new FakeStream();
		stream.wraps = true;
		// Every other line wraps, and otherwise at another width.
		const line = (n: number) =>
			`line ${String(n)}${n % 2 === 0 ? ` ${"wide ".repeat(8)}` : ""}`;
		const lines = (count: number) =>
			Array.from({ length: count }, (_, n) => line(n)).join("\r\n");
		stream.screen = lines(100);
		const { v, frames, posted } = view(stream);
		await nextMoment();
		frames.run();
		/** The first row on screen, and how far it is from the bottom. */
		const top = () => {
			frames.run();
			const frame = posted.filter((m) => m.kind === "pane").at(-1)?.frame;
			v.receive({ kind: "ack", seq: Number.MAX_SAFE_INTEGER });
			return [
				frame?.dirty
					.find((row) => row.y === 0)
					?.cells.join("")
					.trimEnd(),
				frame?.back,
			];
		};
		v.receive({ kind: "wheel", lines: -101 });
		const [text, back] = top();
		expect(back).toBe(101);
		expect(text).toMatch(/^line \d+$/u);
		v.receive({ kind: "resize", cols: 60, rows: 5 });
		await nextMoment();
		expect(top()[0]).toBe(text);
		v.receive({ kind: "resize", cols: 11, rows: 3 });
		await nextMoment();
		expect(top()[0]).toBe(text);
		// Output dropped while it was read: more of it under the view.
		stream.screen = lines(180);
		stream.emit({ kind: "resync", id: aPageId("agent-1") });
		await nextMoment();
		expect(top()[0]).toBe(text);
		// At the bottom it stays at the bottom.
		v.receive({ kind: "keys", keys: ["a"] });
		v.receive({ kind: "resize", cols: 20, rows: 4 });
		await nextMoment();
		expect(top()[1]).toBe(0);
	});

	it("stays there however far a new width moves it", async () => {
		const stream = new FakeStream();
		stream.wraps = true;
		stream.historyLimit = 50_000;
		stream.size = { cols: 40, rows: 4 };
		// The first half takes three rows a line at the new width, and the rest
		// one: thousands of rows from its share of the history.
		stream.screen = Array.from(
			{ length: 9000 },
			(_, n) => `line ${String(n)}${n < 4500 ? ` ${"w".repeat(25)}` : ""}`,
		).join("\r\n");
		const { v, frames, posted } = view(stream);
		await nextMoment();
		frames.run();
		const top = () => {
			frames.run();
			const frame = posted.filter((m) => m.kind === "pane").at(-1)?.frame;
			v.receive({ kind: "ack", seq: Number.MAX_SAFE_INTEGER });
			return frame?.dirty
				.find((row) => row.y === 0)
				?.cells.join("")
				.trimEnd();
		};
		v.receive({ kind: "wheel", lines: -4500 });
		const at = /^line \d+/u.exec(top() ?? "")?.[0];
		expect(at).toMatch(/^line 44\d\d$/u);
		v.receive({ kind: "resize", cols: 12, rows: 4 });
		await nextMoment();
		expect(top()?.startsWith(at ?? "none")).toBe(true);
	});

	it("gives the mouse to a program that asked for it, as it asked", async () => {
		const stream = new FakeStream();
		stream.screen = "\x1b[?1000h";
		const { v, frames, posted } = view(stream);
		await nextMoment();
		const at = { x: 0, y: 1, shift: false, alt: false, ctrl: false };
		const click = () => {
			v.receive({
				kind: "mouse",
				input: { ...at, action: "press", button: 0 },
			});
			return stream.typed.splice(0);
		};
		expect(click()).toEqual([{ kind: "bytes", bytes: enc('\x1b[M !"') }]);
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[?1006h"),
		});
		expect(click()).toEqual([{ kind: "bytes", bytes: enc("\x1b[<0;1;2M") }]);
		// What it did not ask for is not written.
		v.receive({ kind: "mouse", input: { ...at, action: "move", button: 0 } });
		expect(stream.typed).toEqual([]);
		// It lets go of the mouse, and draws nothing: the page hears of it.
		frames.run();
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[?1000l"),
		});
		frames.run();
		expect(posted.at(-1)).toMatchObject({ modes: { mouse: false } });
		expect(click()).toEqual([]);
	});

	it("turns the wheel into arrow keys for a full-screen program that took no mouse, unless it does not want them", async () => {
		const stream = new FakeStream();
		stream.screen = "\x1b[?1049h";
		const { v } = view(stream);
		await nextMoment();
		const wheel = (action: "wheel-up" | "wheel-down") => {
			v.receive({
				kind: "mouse",
				input: {
					x: 0,
					y: 0,
					shift: false,
					alt: false,
					ctrl: false,
					action,
					times: 2,
				},
			});
			return stream.typed.splice(0);
		};
		expect(wheel("wheel-up")).toEqual([
			{ kind: "keys", keys: ["<Up>", "<Up>"] },
		]);
		expect(wheel("wheel-down")).toEqual([
			{ kind: "keys", keys: ["<Down>", "<Down>"] },
		]);
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[?1007l"),
		});
		expect(wheel("wheel-up")).toEqual([]);
		// Read again, by a picture that does not say so: as it was.
		v.receive({ kind: "resize", cols: 30, rows: 5 });
		await nextMoment();
		expect(wheel("wheel-up")).toEqual([]);
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[?9h"),
		});
		stream.historyLimit = 100;
		stream.emit({ kind: "resync", id: aPageId("agent-1") });
		await nextMoment();
		v.receive({
			kind: "mouse",
			input: {
				x: 0,
				y: 0,
				shift: false,
				alt: false,
				ctrl: false,
				action: "press",
				button: 0,
			},
		});
		expect(stream.typed.splice(0)).toEqual([
			{ kind: "bytes", bytes: enc("\x1b[M !!") },
		]);
	});

	it("tells a program that asked as the keys come and go, after a re-read too, and no other", async () => {
		const { v, stream } = view();
		await nextMoment();
		const said = (focused: boolean) => {
			v.receive({ kind: "focus", focused });
			return stream.typed.splice(0);
		};
		const came = [{ kind: "bytes", bytes: enc("\x1b[I") }];
		const went = [{ kind: "bytes", bytes: enc("\x1b[O") }];
		expect([said(true), said(false)]).toEqual([[], []]);
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[?1004h"),
		});
		expect([said(true), said(true), said(false)]).toEqual([came, [], went]);
		v.receive({ kind: "resize", cols: 30, rows: 5 });
		await nextMoment();
		expect(stream.watches.length).toBeGreaterThan(1);
		expect(said(true)).toEqual(came);
		// Its page went with the keys; the next one has them.
		v.orphan();
		expect(stream.typed.splice(0)).toEqual(went);
		v.adopt();
		expect(said(true)).toEqual(came);
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[?1004l"),
		});
		expect(said(false)).toEqual([]);
	});

	it("stays with the last screen of a PTY kept after its program", async () => {
		const { stream, frames, shown, ended } = view();
		await nextMoment();
		stream.screen = "last words";
		stream.emit({
			kind: "exited",
			id: aPageId("agent-1"),
			exit: { code: 3, signal: null },
		});
		await nextMoment();
		frames.run();
		expect(ended).toEqual([]);
		expect(shown()).toContain("last words");
	});

	it("says how it ended right under what it wrote, and takes the mouse from it", async () => {
		const stream = new FakeStream();
		stream.wraps = true;
		stream.size = { cols: 40, rows: 6 };
		stream.status = 127;
		stream.screen = "sh: tool: not found\r\n";
		const { frames, shown, posted } = view(stream);
		await nextMoment();
		frames.run();
		const at = shown().indexOf("sh: tool: not found");
		expect(shown()[at + 1]?.replaceAll(" ", "")).toBe(
			"終了しました（終了コード127）",
		);
		expect(
			posted.flatMap((m) => (m.kind === "pane" ? [m.modes.mouse] : [])).at(-1),
		).toBe(false);
	});

	it("ends when its PTY does, and says why", async () => {
		const { v, stream, posted, ended } = view();
		await nextMoment();
		stream.emit({
			kind: "exited",
			id: aPageId("agent-1"),
			exit: { code: null, signal: null },
		});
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
		await nextMoment();
		frames.run();
		for (const m of posted)
			if (m.kind === "pane") v.receive({ kind: "ack", seq: m.seq });
		// Output pending on the timer, then the wheel: one frame, now, with
		// the output and the move in it.
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\r\nmore"),
		});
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
		await nextMoment();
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
		// At the top, a wheel up moves nothing: a frame says it was taken.
		v.receive({ kind: "wheel", lines: -1 });
		expect(moved()).toEqual([undefined]);
		// Output while it is up: the view stays where it was.
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\r\nmore\r\nand more"),
		});
		expect(moved().filter((one) => one !== undefined)).toEqual([]);
		// A key brings it down to the bottom: every row between, the output
		// that came meanwhile included.
		v.receive({ kind: "keys", keys: ["a"] });
		expect(moved()).toEqual([28]);
		// At the bottom, a wheel down moves nothing.
		v.receive({ kind: "wheel", lines: 5 });
		expect(moved()).toEqual([undefined]);
	});

	it("scrolls back to what Ctrl+L cleared", async () => {
		const stream = new FakeStream();
		stream.screen = "% ls\r\none\r\ntwo\r\n% ";
		const { v, frames, shown } = view(stream);
		await nextMoment();
		frames.run();
		// What zsh writes for Ctrl+L in a pane (`TERM=tmux-256color`).
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\x1b[H\x1b[J\x1b[0m\x1b[27m\x1b[24m\x1b[J% \x1b[K"),
		});
		frames.run();
		expect(shown().slice(-4)).toEqual(["%", "", "", ""]);
		v.receive({ kind: "wheel", lines: -4 });
		expect(shown().slice(-4)).toEqual(["% ls", "one", "two", "%"]);
	});

	it("says how many wheels each frame took, and sends the rows under the screen while it is scrolled back", async () => {
		const stream = new FakeStream();
		stream.screen = Array.from(
			{ length: 30 },
			(_, n) => `line ${String(n)}`,
		).join("\r\n");
		const { v, frames, posted } = view(stream);
		await nextMoment();
		frames.run();
		for (const m of posted)
			if (m.kind === "pane") v.receive({ kind: "ack", seq: m.seq });
		const frameAfter = (before: number) => {
			const fresh = posted.slice(before).filter((m) => m.kind === "pane");
			for (const m of fresh) v.receive({ kind: "ack", seq: m.seq });
			return fresh.at(-1)?.frame;
		};
		let before = posted.length;
		v.receive({ kind: "wheel", lines: -5 });
		const up = frameAfter(before);
		expect(up?.wheels).toBe(1);
		expect(up?.back).toBe(5);
		const text = (row: { cells: readonly string[] }) =>
			row.cells.join("").trimEnd();
		const rows = up?.rows ?? 0;
		const last = Number(
			text(up?.dirty.find((r) => r.y === rows - 1) ?? { cells: [] }).slice(5),
		);
		// The two rows under the screen, numbered on from its last.
		expect(up?.below?.map((row) => [row.y, text(row)])).toEqual([
			[rows, `line ${String(last + 1)}`],
			[rows + 1, `line ${String(last + 2)}`],
		]);
		// Back down to the last row: only the one row under it.
		before = posted.length;
		v.receive({ kind: "wheel", lines: 4 });
		expect(frameAfter(before)?.below).toHaveLength(1);
		before = posted.length;
		v.receive({ kind: "wheel", lines: 1 });
		const bottom = frameAfter(before);
		expect(bottom?.back).toBe(0);
		expect(bottom?.below).toBeUndefined();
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
		await nextMoment();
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

describe("the find bar's search of a terminal", () => {
	type Found = Extract<ControlToPage, { readonly kind: "found" }>;
	const find = (query: string, options: { word?: boolean } = {}) =>
		({
			kind: "find",
			query,
			caseSensitive: false,
			word: false,
			...options,
		}) as const;

	/** 60 rows of output, `needle` on every tenth, over a screen of 4. */
	async function searched() {
		const stream = new FakeStream();
		stream.screen = Array.from({ length: 60 }, (_, at) =>
			at % 10 === 0 ? `needle ${String(at)}` : `line ${String(at)}`,
		).join("\r\n");
		const all = view(stream);
		await nextMoment();
		all.frames.run();
		const last = () =>
			all.posted.filter((one): one is Found => one.kind === "found").at(-1);
		/** The search's slices, and the frames they ask for. */
		const ends = () => {
			for (let at = 0; at < 50; at++) {
				all.v.receive({ kind: "ack", seq: Number.MAX_SAFE_INTEGER });
				all.frames.run();
			}
			return last();
		};
		/** The view's first row, as the page was last told it. */
		const top = () =>
			all.posted
				.flatMap((one) => (one.kind === "pane" ? [one.frame.top ?? 0] : []))
				.at(-1) ?? 0;
		return { ...all, last, ends, top };
	}

	it("finds in the whole history, starts at the last match and brings it on screen", async () => {
		const { v, ends, top } = await searched();
		v.receive(find("NEEDLE"));
		expect(ends()).toEqual({
			kind: "found",
			total: 6,
			complete: true,
			current: { index: 5, start: { x: 0, y: 50 }, end: { x: 5, y: 50 } },
		});
		expect(top()).toBe(48);
	});

	it("steps to the previous and the next match, around the ends", async () => {
		const { v, ends, last, top } = await searched();
		v.receive(find("needle"));
		ends();
		v.receive({ kind: "find-step", delta: -1 });
		expect(last()?.current).toMatchObject({ index: 4, start: { y: 40 } });
		expect(top()).toBe(38);
		v.receive({ kind: "find-step", delta: 1 });
		v.receive({ kind: "find-step", delta: 1 });
		expect(last()?.current).toMatchObject({ index: 0, start: { y: 0 } });
		expect(top()).toBe(0);
	});

	it("looks again from where the bar opened as the query changes, not from its last match", async () => {
		const { v, ends } = await searched();
		v.receive(find("needle 1"));
		expect(ends()?.current?.start.y).toBe(10);
		v.receive(find("needle"));
		expect(ends()?.current?.start.y).toBe(50);
	});

	it("counts what the program writes meanwhile, the current match staying where it is", async () => {
		const { v, stream, ends, top } = await searched();
		v.receive(find("needle"));
		ends();
		v.receive({ kind: "find-step", delta: -1 });
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("\r\nneedle new"),
		});
		expect(ends()).toMatchObject({
			total: 7,
			current: { index: 4, start: { y: 40 } },
		});
		expect(top()).toBe(38);
	});

	it("searches in slices though the time of day is set back meanwhile", async () => {
		const { v, posted, frames, ends } = await searched();
		let day = Date.now();
		frames.now = () => (day -= 60_000);
		let passed = 0;
		const going = vi
			.spyOn(performance, "now")
			.mockImplementation(() => (passed += 1));
		try {
			v.receive(find("line"));
			expect(posted.filter((one) => one.kind === "found")).toMatchObject([
				{ complete: false },
			]);
			expect(ends()).toMatchObject({ total: 54, complete: true });
		} finally {
			going.mockRestore();
		}
	});

	it("says what a query does not find, and nothing more once the bar is closed", async () => {
		const { v, stream, posted, ends } = await searched();
		v.receive(find("needl", { word: true }));
		expect(ends()).toEqual({ kind: "found", total: 0, complete: true });
		v.receive(find(""));
		posted.length = 0;
		stream.emit({
			kind: "output",
			id: aPageId("agent-1"),
			bytes: enc("needl"),
		});
		expect(ends()).toBeUndefined();
	});

	it("comes back to the end for text an input method committed, as for a key", async () => {
		const { v, frames, posted } = await searched();
		v.receive({ kind: "wheel", lines: -10 });
		v.receive({ kind: "text", text: "日本" });
		frames.run();
		const back = posted.flatMap((one) =>
			one.kind === "pane" ? [one.frame.back] : [],
		);
		expect(back.slice(-2)).toEqual([10, 0]);
	});
});
