/**
 * One page's view of one PTY, in the pty host: the PTY's engine
 * (libghostty-vt), fed from the machine's stream (`pty/ptyServer.ts`,
 * `PtyStream`) — a snapshot first, then its output — and drawn to the page
 * as one terminal filling the view (`ipc/terminalControl.ts`). The page's keys, text, pastes and size go
 * back on the same stream, never through main.
 *
 * Nothing of tmux's is here: no key table, no copy mode, no status line.
 * DevHub's selection is copied here (`copy`), from every row the engine
 * keeps, so a selection that went past the screen is copied whole.
 * The mouse is the program's when it asked for it, and a full-screen one
 * that did not is scrolled by the wheel with the arrow keys (`#mouse`). Over
 * any other the wheel scrolls the engine's own history (`VtPane.scroll`),
 * which the snapshot carries; a key brings the view back down to where the
 * program writes.
 */

import type { PtyId } from "../../model/ptyId.js";
import {
	BELOW_ROWS,
	INPUT_UNREACHED,
	type ControlToPage,
	type MouseInput,
	type PageToControl,
	type PaneModes,
	type ViewEnd,
	type EngineColors,
} from "../../ipc/terminalControl.js";
import { failureStack, failureText } from "../../model/failure.js";
import { traceKeyName } from "../../model/keyTrace.js";
import { Refusal } from "../../model/refusal.js";
import type {
	PtyEvent,
	PtyInput,
	PtySnapshot,
	PtyStream,
	PtySize,
} from "../pty/ptyServer.js";
import {
	selectedText,
	type Rows,
	type Selection,
} from "../../model/terminalSelection.js";
import { PtyFind, type Timers } from "./ptyFind.js";
import { viewPlace, keptRow } from "./keptPlace.js";
import { hostKeyTrace } from "./keyTrace.js";
import { mouseReport } from "./mouseReport.js";
import type { LibGhosttyVt, VtPane } from "./vt/libghosttyVt.js";

export interface PtyViewOptions extends PtySize {
	readonly stream: PtyStream;
	readonly id: PtyId;
	/**
	 * Where what the person types here is written: this PTY, and with it
	 * every other its tab broadcasts to (`PtyHost`, `broadcast`). Absent:
	 * this PTY alone. Settles as `PtyStream.input` does, for them all.
	 */
	readonly typed?: (input: PtyInput) => Promise<void>;
	readonly vt: LibGhosttyVt;
	readonly post: (message: ControlToPage) => void;
	readonly ended: (reason: ViewEnd) => void;
	readonly frameMs?: number;
	readonly timers?: Timers;
}

/**
 * The modes DevHub goes by that a snapshot does not say, as tmux does not
 * know them: presses alone (9), the keyboard coming and going (1004) and the
 * wheel as arrows (1007). They are kept from the picture before.
 */
const UNSAID_MODES = [9, 1004, 1007] as const;

/** How many frames a page may be behind before the next waits for it. */
const MAX_UNACKED = 4;
/** How long it is waited for: past it the page has lost count. */
const ACK_STALL_MS = 1000;
const NODE_TIMERS = {
	set: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
	clear: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
};

export class PtyView {
	readonly #o: PtyViewOptions;
	#engine: VtPane | undefined;
	/** The history `#engine` was opened to keep, which it has for its life. */
	#keeps = 0;
	/**
	 * The picture `#engine` began from was a full-screen program's, which has
	 * nothing of the screen and the history under it (`captureWords`).
	 */
	#overUnread = false;
	#watch: { dispose(): void } | undefined;
	#clipboard: { dispose(): void } | undefined;
	/** Which watch is current: an older one's events are dropped. */
	#generation = 0;
	#cols: number;
	#rows: number;
	/** A size is on its way to the PTY (`#sized`). */
	#sizing = false;
	#visible = true;
	/** Its pane has the keys. */
	#focused = false;
	#seq = 0;
	#acked = 0;
	#ackStall: unknown;
	#flushTimer: unknown;
	#dirty = false;
	#all = true;
	/** The cursor and the modes the last frame said: a frame can be that alone. */
	#lastSaid = "";
	/** Rows the view moved through the history since the last frame (`VtFrame.scrolled`). */
	#moved = 0;
	/** `wheel` messages taken since the last frame (`VtFrame.wheels`). */
	#wheels = 0;
	#colors: EngineColors | undefined;
	/** The find bar's search, while it has a query. */
	#find: PtyFind | undefined;
	#ended = false;
	/** Input did not arrive, and that was said; it is again once some has. */
	#unreached = false;

	constructor(options: PtyViewOptions) {
		this.#o = options;
		this.#cols = options.cols;
		this.#rows = options.rows;
		this.#clipboard = options.stream.subscribe((event) => {
			if (event.kind === "clipboard" && this.#visible && !this.#ended)
				this.#o.post({ kind: "clipboard", text: event.text });
		});
		void this.#start();
	}

	async #start(): Promise<void> {
		const snapshot = await this.#resync();
		if (snapshot === undefined || this.#ended) return;
		// The view's size is the PTY's from now on; a snapshot at another
		// size is read again once tmux has reflowed it.
		if (snapshot.cols !== this.#cols || snapshot.rows !== this.#rows)
			await this.#sized();
	}

	/** Watch again from a fresh snapshot: the engine starts over from it. */
	async #resync(): Promise<PtySnapshot | undefined> {
		const generation = ++this.#generation;
		this.#watch?.dispose();
		this.#watch = undefined;
		let watched: Awaited<ReturnType<PtyStream["watch"]>>;
		try {
			watched = await this.#o.stream.watch(this.#o.id, (event) => {
				if (generation === this.#generation) this.#event(event);
			});
		} catch (failure: unknown) {
			// The stream did not carry the PTY: the page asks for a view again,
			// and that attach is answered with what is wrong, if it still is.
			if (generation === this.#generation) {
				console.warn(
					`[devhub] the PTY ${this.#o.id} cannot be watched:`,
					failureStack(failure),
				);
				this.#end("stream_ended");
			}
			return undefined;
		}
		if (this.#ended || generation !== this.#generation) {
			watched.dispose();
			return undefined;
		}
		this.#watch = watched;
		const { snapshot } = watched;
		const before = this.#engine;
		const place = before === undefined ? undefined : viewPlace(before);
		const kept = this.#keeps === snapshot.historyLimit ? before : undefined;
		const unsaid = UNSAID_MODES.map((mode) => before?.mode(mode));
		if (kept === undefined) before?.dispose();
		const engine =
			kept ??
			this.#o.vt.open(snapshot.cols, snapshot.rows, snapshot.historyLimit);
		this.#keeps = snapshot.historyLimit;
		this.#overUnread = snapshot.alternate;
		if (this.#colors !== undefined) engine.setColors(this.#colors);
		this.#engine = engine;
		engine.resize(snapshot.cols, snapshot.rows);
		engine.reset();
		// Before the picture: what the program wrote since is in it.
		UNSAID_MODES.forEach((mode, index) => {
			const on = unsaid[index];
			if (on !== undefined)
				engine.write(
					new TextEncoder().encode(`\x1b[?${String(mode)}${on ? "h" : "l"}`),
				);
		});
		engine.write(snapshot.vt);
		// Scrolled back, it stays on what the person reads.
		if (place !== undefined && !engine.alternateScreen) {
			// An engine keeps its history by the page, and may have let go of a
			// little at the top that the picture has.
			const gone = snapshot.history + snapshot.rows - engine.screenRows;
			engine.scroll(
				keptRow(place, snapshot) - Math.max(0, gone) - engine.viewport.top,
			);
		}
		this.#find?.renumbered(
			place === undefined ? 0 : engine.viewport.top - place.top,
		);
		// A fresh picture: no move of the view to glide from.
		this.#moved = 0;
		this.#all = true;
		this.#dirty = true;
		this.#postLayout();
		this.#schedule();
		return snapshot;
	}

	/**
	 * Size the PTY to the view, then read it as tmux reflowed it. One size at
	 * a time: a size the view gets meanwhile (a divider dragged across many
	 * columns) waits, and the newest is taken when this one is drawn, so
	 * those between are never asked for.
	 */
	async #sized(): Promise<void> {
		if (this.#sizing) return;
		this.#sizing = true;
		try {
			let cols: number;
			let rows: number;
			do {
				cols = this.#cols;
				rows = this.#rows;
				await this.#o.stream.resize(this.#o.id, { cols, rows });
				if (this.#ended) return;
				await this.#resync();
			} while (!this.#ended && (cols !== this.#cols || rows !== this.#rows));
		} finally {
			this.#sizing = false;
		}
	}

	#event(event: PtyEvent): void {
		switch (event.kind) {
			case "output":
				this.#wrote(event.bytes);
				this.#dirty = true;
				if (this.#unread) void this.#resync();
				else this.#schedule();
				return;
			case "resync":
				void this.#resync();
				return;
			case "exited":
				// How it ended is said of a PTY that stays after its program
				// (`PtyExit`): its last screen is read, with what had not come.
				if (event.exit.status !== undefined || event.exit.signal !== undefined)
					void this.#resync();
				else this.#end("exited");
				return;
			// What it is called is main's to publish (`pane/treeLayout.ts`).
			case "changed":
			case "bell":
			case "clipboard":
				return;
		}
	}

	/**
	 * The full-screen program has left the screen to what was under it, which
	 * the engine never had: it is read before anything is drawn (`#flush`).
	 */
	get #unread(): boolean {
		return this.#overUnread && this.#engine?.alternateScreen === false;
	}

	#wrote(bytes: Uint8Array): void {
		const engine = this.#engine;
		if (engine === undefined) return;
		const before = this.#find === undefined ? undefined : engine.viewport;
		engine.write(bytes);
		if (before === undefined) return;
		// Scrolled back, the view stays on its text: it moves among the rows
		// only as the oldest leave the history.
		this.#find?.wrote(before.back > 0 ? engine.viewport.top - before.top : 0);
	}

	receive(message: PageToControl): void {
		if (this.#ended) return;
		switch (message.kind) {
			case "keys": {
				hostKeyTrace.add(
					"pty-host",
					`pty ${this.#o.id} keys ${message.keys.map(traceKeyName).join(" ")}`,
				);
				this.#bottom();
				this.#typed({ kind: "keys", keys: message.keys });
				return;
			}
			case "text":
				if (message.text.length === 0) return;
				this.#bottom();
				this.#typed({
					kind: "bytes",
					bytes: new TextEncoder().encode(message.text),
				});
				return;
			case "mouse":
				this.#mouse(message.input);
				return;
			case "paste":
				this.#bottom();
				this.#typed({ kind: "paste", text: message.text });
				return;
			case "resize":
				if (message.cols === this.#cols && message.rows === this.#rows) return;
				this.#cols = message.cols;
				this.#rows = message.rows;
				void this.#sized();
				return;
			case "wheel":
				hostKeyTrace.add(
					"pty-host",
					`pty ${this.#o.id}: wheel ${String(message.lines)} lines`,
				);
				this.#wheels += 1;
				this.#scroll(message.lines);
				// One that moved nothing is said too: the page counts them.
				if (this.#wheels > 0) this.#flushNow();
				return;
			case "visible":
				this.#visible = message.visible;
				if (message.visible) {
					this.#all = true;
					this.#postLayout();
					this.#schedule();
				}
				return;
			case "focus":
				this.#focus(message.focused);
				return;
			case "ack":
				this.#acked = Math.max(this.#acked, message.seq);
				this.#clearAckStall();
				this.#schedule();
				return;
			case "copy":
				this.#copy(message.selection);
				return;
			case "find":
				this.#finds(message);
				return;
			case "find-step":
				this.#find?.step(message.delta);
				return;
			case "colors":
				this.#colors = message;
				this.#engine?.setColors(message);
				this.#all = true;
				this.#schedule();
				return;
		}
	}

	/**
	 * What the person typed here (a key, text, a paste): the one place it
	 * is written to a PTY, so the one place a broadcast fans it out.
	 */
	#typed(input: PtyInput): void {
		if (this.#o.typed === undefined) this.#write(input);
		else this.#told(this.#o.typed(input));
	}

	/** Written to this PTY alone. */
	#write(input: PtyInput): void {
		this.#told(this.#o.stream.input(this.#o.id, input));
	}

	/**
	 * What the person did here and its program did not get is said here, once
	 * until some arrives again: a key held down fails many times a second.
	 */
	#told(input: Promise<void>): void {
		input.then(
			() => {
				this.#unreached = false;
			},
			(failure: unknown) => {
				if (this.#unreached || this.#ended) return;
				this.#unreached = true;
				this.#o.post({
					kind: "failure",
					...(failure instanceof Refusal
						? { summary: failure.shown }
						: {
								summary: INPUT_UNREACHED,
								technical: failureText(failure),
							}),
				});
			},
		);
	}

	/**
	 * The mouse to the program, written to this PTY alone: where the pointer
	 * is in this view is nothing to the others of its tab. A full-screen
	 * program that did not ask for it (`less`, `man`) gets the wheel as the
	 * arrow keys, a row each, unless it turned that off (xterm's alternate
	 * scroll, 1007, on until it does).
	 */
	#mouse(input: MouseInput): void {
		const engine = this.#engine;
		if (engine === undefined) return;
		const tracking = trackingOf(engine);
		if (tracking > 0) {
			const bytes = mouseReport(input, {
				tracking,
				sgr: engine.mode(1006),
				utf8: engine.mode(1005),
			});
			if (bytes !== undefined) this.#write({ kind: "bytes", bytes });
			return;
		}
		if ("times" in input && engine.alternateScreen && engine.mode(1007))
			this.#write({
				kind: "keys",
				keys: Array.from({ length: input.times }, () => ARROW[input.action]),
			});
	}

	/**
	 * The keyboard came to this pane or went: said to the program if it asked
	 * (1004; vim reads its files again by it), and to this PTY alone, as one
	 * pane has the keys however many a tab types into.
	 */
	#focus(focused: boolean): void {
		if (focused === this.#focused) return;
		this.#focused = focused;
		if (this.#engine?.mode(1004) === true)
			this.#write({
				kind: "bytes",
				bytes: new TextEncoder().encode(focused ? "\x1b[I" : "\x1b[O"),
			});
	}

	/** Handed to a page: the whole picture is sent again. */
	adopt(): void {
		if (this.#ended) return;
		this.#acked = this.#seq;
		this.#clearAckStall();
		this.receive({ kind: "visible", visible: true });
	}

	/** Its page is gone; it stays, fed, drawn nowhere. */
	orphan(): void {
		if (this.#ended) return;
		this.receive({ kind: "visible", visible: false });
		this.#focus(false);
		this.#find?.end();
		this.#find = undefined;
		this.#acked = this.#seq;
		this.#clearAckStall();
	}

	stop(): void {
		if (!this.#ended) this.#focus(false);
		this.#end("detached");
	}

	/** The stream it watched ended under it; why is main's to hear (`machine-ended`). */
	streamEnded(): void {
		this.#end("stream_ended");
	}

	/**
	 * DevHub's selection to the clipboard: its text read from every row the
	 * engine keeps (`screenRows`), so the rows the view scrolled past are
	 * copied as the rows on the screen are, by the page's own reading of a
	 * selection (`selectedText`: a soft wrap joined, trailing blanks dropped).
	 */
	#copy(selection: Selection): void {
		const engine = this.#engine;
		if (engine === undefined || this.#ended) return;
		const text = selectedText(selection, screenRows(engine));
		if (text !== "") this.#o.post({ kind: "clipboard", text });
	}

	#finds({
		query,
		caseSensitive,
		word,
	}: Extract<PageToControl, { readonly kind: "find" }>): void {
		const before = this.#find;
		before?.end();
		this.#find = undefined;
		if (query === "") return;
		const engine = this.#engine;
		this.#find = new PtyFind(
			{
				engine: () => this.#engine,
				rows: screenRows,
				post: this.#o.post,
				scroll: (lines) => {
					this.#scroll(lines);
				},
				timers: this.#timers(),
				now: () => performance.now(),
			},
			query,
			{ caseSensitive, word },
			before?.origin ??
				(engine === undefined
					? Number.MAX_SAFE_INTEGER
					: engine.viewport.top + engine.rows - 1),
		);
	}

	/** The view moved by `lines` (down positive), as far as the history goes. */
	#scroll(lines: number | "bottom"): void {
		const engine = this.#engine;
		if (engine === undefined || engine.alternateScreen) return;
		const before = engine.viewport.top;
		engine.scroll(lines);
		const moved = engine.viewport.top - before;
		if (moved === 0) return;
		this.#moved += moved;
		this.#all = true;
		// The person's own motion, not output to gather: drawn now, not
		// after the frame timer (which a loaded machine also runs late).
		this.#flushNow();
	}

	/** The frame now, the timer's with it: a frame the page waits on. */
	#flushNow(): void {
		this.#clearFlushTimer();
		this.#flush();
	}

	#clearFlushTimer(): void {
		if (this.#flushTimer === undefined) return;
		this.#timers().clear(this.#flushTimer);
		this.#flushTimer = undefined;
	}

	#bottom(): void {
		if (this.#engine === undefined || this.#engine.viewport.back === 0) return;
		this.#scroll("bottom");
	}

	#postLayout(): void {
		if (!this.#visible || this.#ended) return;
		const cols = this.#engine?.cols ?? this.#cols;
		const rows = this.#engine?.rows ?? this.#rows;
		this.#o.post({ kind: "layout", cols, rows });
	}

	#timers(): NonNullable<PtyViewOptions["timers"]> {
		return this.#o.timers ?? NODE_TIMERS;
	}

	#schedule(): void {
		if (this.#flushTimer !== undefined || this.#ended) return;
		this.#flushTimer = this.#timers().set(() => {
			this.#flushTimer = undefined;
			this.#flush();
		}, this.#o.frameMs ?? 4);
	}

	#flush(): void {
		const engine = this.#engine;
		if (!this.#visible || this.#ended || engine === undefined) return;
		if (this.#unread) return;
		if (!(this.#dirty || this.#all || this.#wheels > 0)) return;
		if (this.#seq - this.#acked >= MAX_UNACKED) {
			if (this.#moved !== 0)
				hostKeyTrace.add(
					"pty-host",
					`pty ${this.#o.id}: a scroll waits for the page: frames to ${String(this.#acked)} of ${String(this.#seq)} acknowledged`,
				);
			this.#awaitAck();
			return;
		}
		// The rows under the screen, while it is scrolled back: when the view
		// moved, and while they are near enough the bottom to be the
		// program's live rows (`VtFrame.below`); history further up does
		// not change under the view.
		const back = engine.viewport.back;
		const below =
			back > 0 && (this.#all || (this.#dirty && back < this.#rows + BELOW_ROWS))
				? engine.rowsBelow(BELOW_ROWS)
				: undefined;
		const read = engine.read(this.#all || below !== undefined);
		const frame = {
			...read,
			...(this.#moved === 0 ? {} : { scrolled: this.#moved }),
			...(below === undefined ? {} : { below }),
			...(this.#wheels === 0 ? {} : { wheels: this.#wheels }),
		};
		this.#moved = 0;
		this.#wheels = 0;
		this.#dirty = false;
		this.#all = false;
		const modes = modesOf(engine);
		const said = JSON.stringify([frame.cursor, modes]);
		if (
			frame.dirty.length === 0 &&
			frame.styles.length === 0 &&
			frame.wheels === undefined &&
			said === this.#lastSaid
		)
			return;
		this.#lastSaid = said;
		this.#o.post({
			kind: "pane",
			seq: ++this.#seq,
			frame,
			modes,
		});
		if (frame.scrolled !== undefined)
			hostKeyTrace.add(
				"pty-host",
				`pty ${this.#o.id}: frame ${String(this.#seq)} scrolled ${String(frame.scrolled)} posted (${String(frame.dirty.length)} rows)`,
			);
	}

	#awaitAck(): void {
		if (this.#ackStall !== undefined || this.#ended) return;
		const waitingFor = this.#seq;
		this.#ackStall = this.#timers().set(() => {
			this.#ackStall = undefined;
			if (this.#ended || this.#acked >= waitingFor) return;
			hostKeyTrace.add(
				"pty-host",
				`pty ${this.#o.id}: the page acknowledged no frame for ${String(ACK_STALL_MS)} ms: sending on`,
			);
			this.#acked = this.#seq;
			this.#schedule();
		}, ACK_STALL_MS);
	}

	#clearAckStall(): void {
		if (this.#ackStall === undefined) return;
		this.#timers().clear(this.#ackStall);
		this.#ackStall = undefined;
	}

	#end(reason: ViewEnd): void {
		if (this.#ended) return;
		this.#ended = true;
		this.#generation += 1;
		this.#find?.end();
		this.#clearAckStall();
		this.#clearFlushTimer();
		this.#watch?.dispose();
		this.#clipboard?.dispose();
		this.#engine?.dispose();
		this.#engine = undefined;
		this.#o.post({ kind: "ended", reason });
		this.#o.ended(reason);
	}
}

/** The mouse reports the program asked for: the widest it set, 0 none. */
function trackingOf(vt: VtPane): number {
	return [1003, 1002, 1000, 9].find((mode) => vt.mode(mode)) ?? 0;
}

function modesOf(vt: VtPane): PaneModes {
	return { mouse: trackingOf(vt) > 0, alternateScreen: vt.alternateScreen };
}

/** The wheel to a full-screen program that did not ask for the mouse. */
const ARROW = { "wheel-up": "<Up>", "wheel-down": "<Down>" } as const;

/** Every row the engine keeps, history first, as a selection reads rows: each row read once. */
export function screenRows(engine: VtPane): Rows {
	const read = new Map<number, ReturnType<VtPane["screenRow"]>>();
	const row = (y: number) => {
		if (!read.has(y)) read.set(y, engine.screenRow(y));
		return read.get(y);
	};
	return {
		width: engine.cols,
		height: engine.screenRows,
		cell: (x, y) => row(y)?.cells[x] ?? " ",
		wrapped: (y) => row(y)?.wrapped ?? false,
	};
}
