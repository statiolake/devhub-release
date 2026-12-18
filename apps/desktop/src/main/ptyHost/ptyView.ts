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
 * The wheel over a program that takes no mouse scrolls the engine's own
 * history (`VtPane.scroll`), which the snapshot carries; a key brings the
 * view back down to where the program writes.
 */

import type {
	ControlToPage,
	PageToControl,
	PaneModes,
} from "../../ipc/terminalControl.js";
import type { KeyStroke } from "../pane/ports.js";
import type {
	PtyEvent,
	PtyInput,
	PtySnapshot,
	PtyStream,
} from "../pty/ptyServer.js";
import {
	selectedText,
	type Rows,
	type Selection,
} from "../../ipc/terminalSelection.js";
import { hostKeyTrace } from "./keyTrace.js";
import type { LibGhosttyVt, VtPane } from "./vt/libghosttyVt.js";

export interface PtyViewOptions {
	readonly stream: PtyStream;
	readonly id: string;
	/**
	 * Where what the person types here is written: this PTY, and with it
	 * every other its tab broadcasts to (`PtyHost`, `broadcast`). Absent:
	 * this PTY alone.
	 */
	readonly typed?: (input: PtyInput) => void;
	readonly vt: LibGhosttyVt;
	readonly cols: number;
	readonly rows: number;
	readonly post: (message: ControlToPage) => void;
	readonly ended: (reason: string) => void;
	readonly frameMs?: number;
	/** Lines of history the engine keeps. */
	readonly scrollback?: number;
	readonly timers?: {
		set(fn: () => void, ms: number): unknown;
		clear(handle: unknown): void;
	};
}

const MAX_UNACKED = 4;
/** As the control client's (`ACK_STALL_MS`): a page that lost count. */
const ACK_STALL_MS = 1000;
const NODE_TIMERS = {
	set: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
	clear: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
};

export class PtyView {
	readonly #o: PtyViewOptions;
	#engine: VtPane | undefined;
	#watch: { dispose(): void } | undefined;
	#clipboard: { dispose(): void } | undefined;
	/** Which watch is current: an older one's events are dropped. */
	#generation = 0;
	#cols: number;
	#rows: number;
	#visible = true;
	#seq = 0;
	#acked = 0;
	#ackStall: unknown;
	#flushTimer: unknown;
	#dirty = false;
	#all = true;
	#lastCursor = "";
	/** Rows the view moved through the history since the last frame (`VtFrame.scrolled`). */
	#moved = 0;
	#colors:
		| { foreground: number; background: number; palette?: readonly number[] }
		| undefined;
	#ended = false;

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
			if (generation === this.#generation)
				this.#end(failure instanceof Error ? failure.message : String(failure));
			return undefined;
		}
		if (this.#ended || generation !== this.#generation) {
			watched.dispose();
			return undefined;
		}
		this.#watch = watched;
		const { snapshot } = watched;
		const engine =
			this.#engine ??
			this.#o.vt.open(snapshot.cols, snapshot.rows, this.#o.scrollback ?? 2000);
		if (this.#colors !== undefined) engine.setColors(this.#colors);
		this.#engine = engine;
		engine.resize(snapshot.cols, snapshot.rows);
		engine.reset();
		engine.write(snapshot.vt);
		// A fresh picture: no move of the view to glide from.
		this.#moved = 0;
		this.#all = true;
		this.#dirty = true;
		this.#postLayout();
		this.#schedule();
		return snapshot;
	}

	/** Size the PTY to the view, then read it as tmux reflowed it. */
	async #sized(): Promise<void> {
		await this.#o.stream.resize(this.#o.id, {
			cols: this.#cols,
			rows: this.#rows,
		});
		if (!this.#ended) await this.#resync();
	}

	#event(event: PtyEvent): void {
		switch (event.kind) {
			case "output":
				this.#engine?.write(event.bytes);
				this.#dirty = true;
				this.#schedule();
				return;
			case "resync":
				void this.#resync();
				return;
			case "exited":
				this.#end("exited");
				return;
			// What it is called is main's to publish (`pane/treeLayout.ts`).
			case "changed":
			case "bell":
			case "clipboard":
				return;
		}
	}

	receive(message: PageToControl): void {
		if (this.#ended) return;
		switch (message.kind) {
			case "keys": {
				hostKeyTrace.add(
					"pty-host",
					`pty ${this.#o.id} keys ${message.keys.join(" ")}`,
				);
				const keys: KeyStroke[] = [];
				for (const name of message.keys) {
					const stroke = strokeOf(name);
					if (stroke === undefined) {
						this.#o.post({
							kind: "failure",
							summary: `キー ${name} はターミナルに送れません。`,
						});
						continue;
					}
					keys.push(stroke);
				}
				this.#bottom();
				if (keys.length > 0) this.#typed({ kind: "keys", keys });
				return;
			}
			case "text":
				if (message.text.length === 0) return;
				this.#typed({
					kind: "bytes",
					bytes: new TextEncoder().encode(message.text),
				});
				return;
			// A mouse report: where the pointer is in this view, so this
			// program's alone.
			case "bytes":
				if (message.bytes.length === 0) return;
				this.#o.stream.input(this.#o.id, {
					kind: "bytes",
					bytes: message.bytes,
				});
				return;
			case "paste":
				this.#bottom();
				this.#typed({ kind: "paste", text: message.text });
				return;
			case "resize":
				if (
					message.cols <= 0 ||
					message.rows <= 0 ||
					(message.cols === this.#cols && message.rows === this.#rows)
				)
					return;
				this.#cols = message.cols;
				this.#rows = message.rows;
				void this.#sized();
				return;
			case "wheel":
				// The wheel over a program that takes no mouse: the engine's
				// own history.
				hostKeyTrace.add(
					"pty-host",
					`pty ${this.#o.id}: wheel ${String(message.lines)} lines`,
				);
				this.#scroll(message.lines);
				return;
			case "visible":
				this.#visible = message.visible;
				if (message.visible) {
					this.#all = true;
					this.#postLayout();
					this.#schedule();
				}
				return;
			case "ack":
				this.#acked = Math.max(this.#acked, message.seq);
				this.#clearAckStall();
				this.#schedule();
				return;
			case "copy":
				this.#copy(message.selection);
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
		if (this.#o.typed !== undefined) this.#o.typed(input);
		else this.#o.stream.input(this.#o.id, input);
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
		this.#acked = this.#seq;
		this.#clearAckStall();
	}

	stop(): void {
		this.#end("detached");
	}

	/** The stream it watched ended under it. */
	streamEnded(reason: string): void {
		this.#end(reason);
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
		if (this.#flushTimer !== undefined) {
			this.#timers().clear(this.#flushTimer);
			this.#flushTimer = undefined;
		}
		this.#flush();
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
		if (!(this.#dirty || this.#all)) return;
		if (this.#seq - this.#acked >= MAX_UNACKED) {
			if (this.#moved !== 0)
				hostKeyTrace.add(
					"pty-host",
					`pty ${this.#o.id}: a scroll waits for the page: frames to ${String(this.#acked)} of ${String(this.#seq)} acknowledged`,
				);
			this.#awaitAck();
			return;
		}
		const read = engine.read(this.#all);
		const frame = this.#moved === 0 ? read : { ...read, scrolled: this.#moved };
		this.#moved = 0;
		this.#dirty = false;
		this.#all = false;
		const cursor = JSON.stringify(frame.cursor);
		if (
			frame.dirty.length === 0 &&
			frame.styles.length === 0 &&
			cursor === this.#lastCursor
		)
			return;
		this.#lastCursor = cursor;
		this.#o.post({
			kind: "pane",
			seq: ++this.#seq,
			frame,
			modes: modesOf(engine),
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

	#end(reason: string): void {
		if (this.#ended) return;
		this.#ended = true;
		this.#generation += 1;
		this.#clearAckStall();
		if (this.#flushTimer !== undefined) {
			this.#timers().clear(this.#flushTimer);
			this.#flushTimer = undefined;
		}
		this.#watch?.dispose();
		this.#clipboard?.dispose();
		this.#engine?.dispose();
		this.#engine = undefined;
		this.#o.post({ kind: "ended", reason });
		this.#o.ended(reason);
	}
}

function modesOf(vt: VtPane): PaneModes {
	const mouse = vt.mode(1003)
		? 1003
		: vt.mode(1002)
			? 1002
			: vt.mode(1000)
				? 1000
				: vt.mode(9)
					? 9
					: 0;
	return {
		mouse,
		sgrMouse: vt.mode(1006),
		bracketedPaste: vt.mode(2004),
		focusEvents: vt.mode(1004),
		alternateScreen: vt.alternateScreen,
	};
}

/** The page's key names (`controlKeys.ts`) by DevHub's own (`KeyStroke`). */
const NAMES: Readonly<Record<string, string>> = {
	Enter: "CR",
	Escape: "Esc",
	BSpace: "BS",
	DC: "Del",
	IC: "Insert",
	PPage: "PageUp",
	NPage: "PageDown",
	Tab: "Tab",
	Up: "Up",
	Down: "Down",
	Left: "Left",
	Right: "Right",
	Home: "Home",
	End: "End",
	...Object.fromEntries(
		Array.from({ length: 12 }, (_, i) => [
			`F${String(i + 1)}`,
			`F${String(i + 1)}`,
		]),
	),
};

/**
 * A key the page named (`C-a`, `M-S-Up`, `Enter`, `;`) as a stroke; the
 * page names keys as it did for tmux's tables, and the PTY's input says
 * which key it is.
 */
export function strokeOf(name: string): KeyStroke | undefined {
	let rest = name;
	let ctrl = false;
	let alt = false;
	let shift = false;
	for (;;) {
		const mod = /^([CMS])-(.+)$/u.exec(rest);
		if (mod === null) break;
		if (mod[1] === "C") ctrl = true;
		else if (mod[1] === "M") alt = true;
		else shift = true;
		rest = mod[2] ?? "";
	}
	if (rest === "BTab") {
		shift = true;
		rest = "Tab";
	}
	const named = NAMES[rest];
	const key =
		named !== undefined
			? { name: named }
			: rest === "Space"
				? { char: " " }
				: [...rest].length === 1
					? { char: rest }
					: undefined;
	if (key === undefined) return undefined;
	return { spelled: name, ctrl, alt, shift, key };
}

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
