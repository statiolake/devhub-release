/**
 * One page's view of one PTY, in the pty host: the PTY's engine
 * (libghostty-vt), fed from the machine's stream (`pty/ptyServer.ts`,
 * `PtyStream`) — a snapshot first, then its output — and drawn to the page
 * as one pane filling the view, in the messages a page already draws
 * (`ipc/terminalControl.ts`). The page's keys, text, pastes and size go
 * back on the same stream, never through main.
 *
 * Nothing of tmux's is here: no key table, no copy mode, no status line.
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
import type { PtyEvent, PtySnapshot, PtyStream } from "../pty/ptyServer.js";
import { hostKeyTrace } from "./keyTrace.js";
import type { LibGhosttyVt, VtPane } from "./vt/libghosttyVt.js";

/** What the host drives a view by, whichever kind it is. */
export interface ViewClient {
	receive(message: PageToControl): void;
	/** Handed to a page: the whole picture is sent again. */
	adopt(): void;
	/** Its page is gone; it stays, fed, drawn nowhere. */
	orphan(): void;
	stop(): void;
}

export interface PtyViewOptions {
	readonly stream: PtyStream;
	readonly id: string;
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
/** The view's one pane, as the page names it. */
const PANE = 0;
const NODE_TIMERS = {
	set: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
	clear: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
};

export class PtyView implements ViewClient {
	readonly #o: PtyViewOptions;
	#engine: VtPane | undefined;
	#watch: { dispose(): void } | undefined;
	#clipboard: { dispose(): void } | undefined;
	/** Which watch is current: an older one's events are dropped. */
	#generation = 0;
	#cols: number;
	#rows: number;
	#title = "";
	#visible = true;
	#seq = 0;
	#acked = 0;
	#ackStall: unknown;
	#flushTimer: unknown;
	#dirty = false;
	#all = true;
	#lastCursor = "";
	/** Scrolled up into the history, by this many lines. */
	#scrolled = 0;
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
		this.#scrolled = 0;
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
			case "changed":
				this.#title = event.title;
				this.#postLayout();
				return;
			case "exited":
				this.#end("exited");
				return;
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
							summary: `The key ${name} cannot be sent to a terminal`,
						});
						continue;
					}
					keys.push(stroke);
				}
				this.#bottom();
				if (keys.length > 0)
					this.#o.stream.input(this.#o.id, { kind: "keys", keys });
				return;
			}
			case "bytes":
				if (message.bytes.length === 0) return;
				this.#o.stream.input(this.#o.id, {
					kind: "bytes",
					bytes: message.bytes,
				});
				return;
			case "paste":
				this.#bottom();
				this.#o.stream.input(this.#o.id, { kind: "paste", text: message.text });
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
			case "mouse": {
				// The wheel over a program that takes no mouse: the engine's own
				// history. Nothing else of the mouse is tmux's to take now.
				const up = /WheelUpPane$/u.test(message.key);
				const down = /WheelDownPane$/u.test(message.key);
				if (!up && !down) return;
				this.#scroll((up ? -1 : 1) * (message.lines ?? 1));
				return;
			}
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
			case "colors":
				this.#colors = message;
				this.#engine?.setColors(message);
				this.#all = true;
				this.#schedule();
				return;
			default:
				// A pane, a window, a menu, a picker: a single PTY has none.
				return;
		}
	}

	adopt(): void {
		if (this.#ended) return;
		this.#acked = this.#seq;
		this.#clearAckStall();
		this.receive({ kind: "visible", visible: true });
	}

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

	#scroll(lines: number): void {
		const engine = this.#engine;
		if (engine === undefined || engine.alternateScreen) return;
		const target = Math.min(
			engine.scrollbackRows,
			Math.max(0, this.#scrolled - lines),
		);
		if (target === this.#scrolled) return;
		engine.scroll(this.#scrolled - target);
		this.#scrolled = target;
		this.#all = true;
		this.#schedule();
	}

	#bottom(): void {
		if (this.#scrolled === 0) return;
		this.#engine?.scroll("bottom");
		this.#scrolled = 0;
		this.#all = true;
		this.#schedule();
	}

	#postLayout(): void {
		if (!this.#visible || this.#ended) return;
		const cols = this.#engine?.cols ?? this.#cols;
		const rows = this.#engine?.rows ?? this.#rows;
		this.#o.post({
			kind: "layout",
			cols,
			rows,
			session: "",
			windows: [
				{ id: 0, index: 0, name: this.#title, active: true, zoomed: false },
			],
			window: 0,
			panes: [
				{
					pane: PANE,
					x: 0,
					y: 0,
					width: cols,
					height: rows,
					active: true,
					synchronized: false,
				},
			],
			sessionPanes: [{ pane: PANE, window: 0, inMode: false }],
			client: "",
			prefixes: [],
			status: {
				shown: false,
				position: "bottom",
				justify: "left",
				left: [],
				right: [],
			},
			mouse: { on: false, root: [], copy: [] },
		});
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
			this.#awaitAck();
			return;
		}
		const frame = engine.read(this.#all);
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
			pane: PANE,
			frame,
			modes: modesOf(engine),
		});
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
