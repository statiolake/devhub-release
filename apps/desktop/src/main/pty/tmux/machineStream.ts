/**
 * The PTY server's stream half on tmux (`../ptyServer.ts`, `PtyStream`):
 * one control client per machine, attached to the session every PTY is a
 * window of (`devhub-pty`), carrying every watched PTY's output, its end,
 * its title, its bell and its clipboard to the views in the pty host, and
 * their keys back, with no round trip through main.
 *
 * - Output is tmux's `%output %N`, routed by pane to DevHub's id for the
 *   PTY (the window's `@devhub-pty`). A pane nothing watches is paused for
 *   this client (`refresh-client -A %N:pause`): an Agent writing in a
 *   Workspace nobody looks at costs nothing on the wire. Never `off`: with
 *   every client's output off, tmux stops reading the pane, and its program
 *   stands still at its next write.
 * - A watch starts with a snapshot (`restore.ts`): the pane's state and its
 *   capture, read in order on this one connection, so the output that came
 *   before the capture's answer is in it and is dropped, and what came after
 *   is appended — nothing lost or doubled.
 * - Its end is the session's `pane-died` hook, said as a `%message` the
 *   moment it happens, for a PTY kept after its exit; one that goes with
 *   its program is its window closing (`%window-close`).
 * - A pane that writes faster than it is read is paused by tmux
 *   (`pause-after`): while it is watched it is continued, and its watchers
 *   told to resync.
 *
 * Never a layout of tmux's: every window is the size DevHub gives it
 * (`window-size manual`), and nothing of tmux's is drawn.
 */

import type { GridSize } from "../../../model/geometry.js";
import { ptyGone } from "../../terminal/ports.js";
import { ptyIdWritten, type PtyId } from "../../../model/ptyId.js";
import { joinBytes } from "../../../model/joinBytes.js";
import { type TmuxId } from "../../../model/tmuxWindowLayout.js";
import {
	PASTE_BUFFER_PREFIX,
	PTY_BELL_MESSAGE,
	PTY_DIED_MESSAGE,
	PTY_FACTS,
	PTY_OPTION,
	PTY_WRITTEN,
	ptyEnd,
} from "./names.js";
import { failureText } from "../../../model/failure.js";
import { Listeners } from "../../../model/listeners.js";
import {
	ControlParser,
	tmuxCommandLine,
	quoteData,
	type ControlEvent,
} from "./tmuxControl.js";
import type {
	PtyEvent,
	PtyInput,
	PtySnapshot,
	PtyStream,
	PtyWatch,
} from "../ptyServer.js";
import { captureWords, paneSnapshot, PANE_STATE_FIELDS } from "./restore.js";
import { sendsFor, filledIn } from "./input.js";
import type { PageFacts } from "../../../model/pageLabel.js";
import { FIELD_SEPARATOR } from "../../terminal/command.js";
import { resizeWindow } from "../../terminal/tmuxWords.js";

/** The control client's child, on pipes (`ptyHost/host.ts` starts it). */
export interface StreamProcess {
	write(text: string): void;
	onData(listener: (bytes: Uint8Array) => void): void;
	onExit(listener: (code?: number) => void): void;
	kill(): void;
}

export interface MachineStreamOptions {
	readonly process: StreamProcess;
	/** It ended: tmux exited, the session ended, or the connection did. */
	readonly ended: (reason: string) => void;
	/** Seconds behind before tmux pauses a pane (`pause-after`). */
	readonly pauseAfterSeconds?: number;
	/** Something tmux said that DevHub did not ask for: never dropped. */
	readonly anomaly: (text: string) => void;
}

/** The subscription that says a PTY's title, program in front or folder changed. */
const FACTS = "devhub-pty-facts";
const FACTS_FORMAT = [PTY_FACTS.command, PTY_FACTS.cwd, PTY_FACTS.title].join(
	FIELD_SEPARATOR,
);

/** `FACTS_FORMAT`'s value, read. */
function readFacts(value: string): PageFacts {
	const [command = "", cwd = "", ...title] = value.split(FIELD_SEPARATOR);
	return { command, cwd, title: title.join(FIELD_SEPARATOR) };
}
/**
 * The subscription that says a PTY wrote: its window's last activity (to
 * the second) and where its screen stands, which move as it writes.
 */
const WROTE = "devhub-pty-wrote";
const WROTE_FORMAT = `#{window_activity}:${PTY_WRITTEN}`;
const PANES_FORMAT = `#{pane_id}${FIELD_SEPARATOR}#{window_id}${FIELD_SEPARATOR}#{${PTY_OPTION}}`;

interface Placed {
	readonly pane: TmuxId;
	readonly window: TmuxId;
}

interface PaneWatcher {
	readonly on: (event: PtyEvent) => void;
	/** Until its snapshot is taken: its output is in the capture. */
	syncing: boolean;
	/** Output after the capture's answer, while syncing. */
	after: Uint8Array[] | undefined;
}

type Reply = Pick<
	Extract<ControlEvent, { readonly type: "reply" }>,
	"ok" | "lines"
>;

export class TmuxMachineStream implements PtyStream {
	readonly #o: MachineStreamOptions;
	readonly #parser = new ControlParser();
	readonly #replies: ((reply: Reply) => void)[] = [];
	readonly #byId = new Map<PtyId, Placed>();
	readonly #byPane = new Map<TmuxId, PtyId>();
	readonly #byWindow = new Map<TmuxId, PtyId>();
	readonly #watchers = new Map<PtyId, Set<PaneWatcher>>();
	readonly #subscribers = new Listeners<(event: PtyEvent) => void>();
	/** Ids whose end was said: a window that closes after is not said again. */
	readonly #exited = new Set<PtyId>();
	/** Ids this stream knew and whose PTY went: what is typed to one has no one to reach. */
	readonly #went = new Set<PtyId>();
	#reading: Promise<void> | undefined;
	#ended = false;
	readonly #started: Promise<void>;

	constructor(options: MachineStreamOptions) {
		this.#o = options;
		options.process.onData((bytes) => {
			this.#parser.feed(bytes, (event) => {
				this.#event(event);
			});
		});
		options.process.onExit(() => {
			this.#end("exited");
		});
		this.#started = this.#start();
	}

	get ended(): boolean {
		return this.#ended;
	}

	/**
	 * Settles once the stream is up: subscribed, and every PTY there is
	 * read. From then on it says what changes on the machine's PTYs.
	 */
	get started(): Promise<void> {
		return this.#started;
	}

	async watch(id: PtyId, on: (event: PtyEvent) => void): Promise<PtyWatch> {
		await this.#started;
		let placed = this.#byId.get(id);
		if (placed === undefined) {
			await this.#readPanes();
			placed = this.#byId.get(id);
		}
		if (placed === undefined || this.#ended) throw ptyGone(id);
		const watcher: PaneWatcher = { on, syncing: true, after: undefined };
		const watchers = this.#watchers.get(id) ?? new Set<PaneWatcher>();
		this.#watchers.set(id, watchers);
		watchers.add(watcher);
		const dispose = () => {
			watchers.delete(watcher);
			if (watchers.size > 0 || this.#watchers.get(id) !== watchers) return;
			this.#watchers.delete(id);
			const still = this.#byId.get(id);
			if (still !== undefined) void this.#output(still.pane, "pause");
		};
		try {
			const snapshot = await this.#snapshot(placed.pane, watcher);
			return { snapshot, dispose };
		} catch (failure: unknown) {
			dispose();
			throw failure;
		}
	}

	subscribe(on: (event: PtyEvent) => void): { dispose(): void } {
		return { dispose: this.#subscribers.add(on) };
	}

	async input(id: PtyId, input: PtyInput): Promise<void> {
		if (this.#ended) return;
		// A PTY made a moment ago (a pane split in a broadcasting tab, and
		// a key right after) is one this stream has not read yet: it is
		// read, in the order asked, and what was typed is its.
		const placed = this.#byId.get(id) ?? (await this.#placed(id));
		if (this.#hasEnded(id)) return;
		if (placed === undefined) throw new Error(`no PTY ${id} is running`);
		const target = `%${String(placed.pane)}`;
		// Written at once, in order: a key typed after a paste reaches the
		// program after it, never inside it.
		const sent: Promise<Reply>[] = [];
		for (const words of sendsFor(input, "line")) {
			const filled = filledIn(words, target);
			const last = filled.at(-1);
			// A paste's text is data: quoted as data, line breaks and all.
			sent.push(
				filled[0] === "set-buffer" && last !== undefined
					? this.#command(filled.slice(0, -1), last)
					: this.#command(filled),
			);
		}
		const refused = (await Promise.all(sent)).find((reply) => !reply.ok);
		if (refused === undefined || this.#hasEnded(id)) return;
		// Refused as its pane went, which this stream may not have heard yet.
		await this.#readPanes();
		if (this.#hasEnded(id)) return;
		throw new Error(refused.lines.join(" ") || "tmux did not say why");
	}

	/** Whether what is typed to `id` has nobody to reach: it went, or all did. */
	#hasEnded(id: PtyId): boolean {
		return this.#ended || this.#went.has(id);
	}

	resize(id: PtyId, size: GridSize): Promise<void> {
		const placed = this.#byId.get(id);
		if (placed === undefined || this.#ended) return Promise.resolve();
		return this.#command(resizeWindow(`@${String(placed.window)}`, size)).then(
			() => undefined,
		);
	}

	/** Detach and end. */
	stop(): void {
		if (this.#ended) return;
		try {
			this.#o.process.write("detach-client\n");
		} catch {
			// Already gone.
		}
		this.#end("detached");
		this.#o.process.kill();
	}

	async #start(): Promise<void> {
		await this.#command([
			"refresh-client",
			"-f",
			`pause-after=${String(this.#o.pauseAfterSeconds ?? 2)}`,
		]);
		await this.#command([
			"refresh-client",
			"-B",
			`${FACTS}:%*:${FACTS_FORMAT}`,
		]);
		await this.#command([
			"refresh-client",
			"-B",
			`${WROTE}:%*:${WROTE_FORMAT}`,
		]);
		await this.#readPanes();
	}

	/**
	 * Where a PTY this stream has not read is: after the reading under way,
	 * which may have asked before it was made, and one more asked now.
	 */
	async #placed(id: PtyId): Promise<Placed | undefined> {
		await this.#started;
		await this.#reading;
		if (!this.#byId.has(id)) await this.#readPanes();
		return this.#byId.get(id);
	}

	/** Which pane and window each PTY is, read again; one at a time. */
	#readPanes(): Promise<void> {
		this.#reading ??= (async () => {
			try {
				const listed = await this.#command([
					"list-panes",
					"-s",
					"-F",
					PANES_FORMAT,
				]);
				if (!listed.ok || this.#ended) return;
				const seen = new Set<PtyId>();
				for (const line of listed.lines) {
					const [paneText, windowText, mark] = line.split(FIELD_SEPARATOR);
					const id = ptyIdWritten(mark);
					const pane = Number(paneText?.slice(1));
					const window = Number(windowText?.slice(1));
					if (id === undefined || !(pane >= 0) || !(window >= 0)) continue;
					seen.add(id);
					const before = this.#byId.get(id);
					if (before !== undefined && before.pane !== pane)
						this.#byPane.delete(before.pane);
					this.#byId.set(id, { pane, window });
					this.#byPane.set(pane, id);
					this.#byWindow.set(window, id);
					if (before === undefined && !this.#watchers.has(id))
						void this.#output(pane, "pause");
					if (before === undefined) {
						// An id is used again (a page brought back, an Agent started
						// again): what was said of the one that went is not of this.
						this.#went.delete(id);
						this.#exited.delete(id);
						this.#tell({ kind: "placed", id });
					}
				}
				for (const [id, placed] of [...this.#byId]) {
					if (seen.has(id)) continue;
					this.#gone(id, placed);
				}
			} finally {
				this.#reading = undefined;
			}
		})();
		return this.#reading;
	}

	/** Its output to this client, or not: only what someone watches comes. */
	async #output(pane: TmuxId, to: "pause" | "continue"): Promise<void> {
		const reply = await this.#command([
			"refresh-client",
			"-A",
			`%${String(pane)}:${to}`,
		]);
		if (!reply.ok && !this.#ended)
			this.#o.anomaly(
				`tmux did not ${to} pane %${String(pane)}: ${reply.lines.join(" ")}`,
			);
	}

	async #snapshot(pane: TmuxId, watcher: PaneWatcher): Promise<PtySnapshot> {
		watcher.syncing = true;
		watcher.after = undefined;
		const target = `%${String(pane)}`;
		// Continued in the same order as the reads: output from here on
		// comes, and what came before the capture's answer is in it.
		void this.#output(pane, "continue");
		const state = await this.#command([
			"display-message",
			"-p",
			"-t",
			target,
			PANE_STATE_FIELDS.join(FIELD_SEPARATOR),
		]);
		if (!state.ok) throw new Error(state.lines.join(" ") || "no such pane");
		const fields = (state.lines[0] ?? "").split(FIELD_SEPARATOR);
		const capture = await this.#command(captureWords(target, fields), () => {
			watcher.after = [];
		});
		if (!capture.ok) throw new Error(capture.lines.join(" ") || "no capture");
		const snapshot = paneSnapshot(capture.lines, fields);
		// Set by the capture's answer, which TypeScript cannot see.
		const after = (watcher.after as Uint8Array[] | undefined) ?? [];
		const vt = joinBytes([snapshot.vt, ...after]);
		watcher.after = undefined;
		watcher.syncing = false;
		return { ...snapshot, vt };
	}

	#event(event: ControlEvent): void {
		switch (event.type) {
			case "reply":
				if (event.own) this.#replies.shift()?.(event);
				else if (!event.ok)
					this.#o.anomaly(`tmux refused a command: ${event.lines.join(" ")}`);
				return;
			case "output": {
				const id = this.#byPane.get(event.pane);
				if (id === undefined) return;
				for (const watcher of this.#watchers.get(id) ?? []) {
					if (watcher.syncing) {
						watcher.after?.push(event.data);
						continue;
					}
					watcher.on({ kind: "output", id, bytes: event.data });
				}
				return;
			}
			case "pause": {
				const id = this.#byPane.get(event.pane);
				if (id === undefined || !this.#watchers.has(id)) return;
				void this.#output(event.pane, "continue");
				this.#emit(id, { kind: "resync", id });
				return;
			}
			case "window-add":
			case "unlinked-window-add":
				void this.#readPanes();
				return;
			case "window-close":
			case "unlinked-window-close": {
				const id = this.#byWindow.get(event.window);
				const placed = id === undefined ? undefined : this.#byId.get(id);
				if (id !== undefined && placed !== undefined) this.#gone(id, placed);
				return;
			}
			case "message": {
				const words = event.text.split(" ");
				const id = ptyIdWritten(words[1]);
				if (words[0] === PTY_DIED_MESSAGE && id !== undefined) {
					this.#exited.add(id);
					this.#emit(id, {
						kind: "exited",
						id,
						exit: ptyEnd(words[2], words[3]),
					});
					return;
				}
				if (words[0] === PTY_BELL_MESSAGE && id !== undefined) {
					this.#emit(id, { kind: "bell", id });
					return;
				}
				if (event.text !== "") this.#o.anomaly(`tmux said: ${event.text}`);
				return;
			}
			case "subscription-changed": {
				if (event.pane === undefined) return;
				const id = this.#byPane.get(event.pane);
				if (event.name === WROTE) {
					if (id !== undefined) this.#tell({ kind: "wrote", id });
					return;
				}
				if (event.name !== FACTS) return;
				if (id !== undefined)
					this.#emit(id, {
						kind: "changed",
						id,
						facts: readFacts(event.value),
					});
				return;
			}
			case "exit":
				this.#end(event.reason.length > 0 ? event.reason : "detached");
				return;
			case "other":
				if (event.line.startsWith("%paste-buffer-changed ")) {
					const name = event.line.slice("%paste-buffer-changed ".length);
					if (!name.startsWith(PASTE_BUFFER_PREFIX)) void this.#clipboard(name);
				}
				return;
			default:
				return;
		}
	}

	/**
	 * A buffer a program made (OSC 52, with `set-clipboard` on): tmux would
	 * have set the outside terminal's clipboard, so DevHub sets the system's.
	 */
	async #clipboard(name: string): Promise<void> {
		const [setting, buffer] = await Promise.all([
			this.#command(["display-message", "-p", "#{set-clipboard}"]),
			this.#command(["show-buffer", "-b", name]),
		]);
		if (!setting.ok || !buffer.ok || this.#ended) return;
		if ((setting.lines[0] ?? "off") === "off") return;
		const event: PtyEvent = {
			kind: "clipboard",
			text: buffer.lines.join("\n"),
		};
		this.#subscribers.tell(event);
	}

	/** A PTY's window is gone: its end, said once, and its place forgotten. */
	#gone(id: PtyId, placed: Placed): void {
		this.#byId.delete(id);
		this.#went.add(id);
		if (this.#byPane.get(placed.pane) === id) this.#byPane.delete(placed.pane);
		if (this.#byWindow.get(placed.window) === id)
			this.#byWindow.delete(placed.window);
		if (this.#exited.delete(id)) return;
		this.#emit(id, { kind: "exited", id, exit: { code: null, signal: null } });
	}

	/** Said to the subscribers only: nothing a view of the PTY draws. */
	#tell(event: PtyEvent): void {
		this.#subscribers.tell(event);
	}

	#emit(id: PtyId, event: PtyEvent): void {
		for (const watcher of this.#watchers.get(id) ?? []) watcher.on(event);
		this.#subscribers.tell(event);
	}

	#command(words: readonly string[], data?: string): Promise<Reply>;
	#command(words: readonly string[], answered?: () => void): Promise<Reply>;
	#command(
		words: readonly string[],
		extra?: string | (() => void),
	): Promise<Reply> {
		if (this.#ended) return Promise.resolve({ ok: false, lines: [] });
		const answered = typeof extra === "function" ? extra : undefined;
		const data = typeof extra === "string" ? extra : undefined;
		return new Promise((resolve) => {
			this.#replies.push((reply) => {
				answered?.();
				resolve(reply);
			});
			try {
				const line = tmuxCommandLine(words);
				this.#o.process.write(
					data === undefined ? `${line}\n` : `${line} ${quoteData(data)}\n`,
				);
			} catch (failure: unknown) {
				this.#replies.pop();
				resolve({
					ok: false,
					lines: [failureText(failure)],
				});
			}
		});
	}

	#end(reason: string): void {
		if (this.#ended) return;
		this.#ended = true;
		for (const resolve of this.#replies.splice(0))
			resolve({ ok: false, lines: [] });
		this.#watchers.clear();
		this.#subscribers.clear();
		this.#o.ended(reason);
	}
}
