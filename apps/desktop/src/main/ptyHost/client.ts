/**
 * Main's side of the pty host (`host.ts`, `entry.ts`): the utility process,
 * each page's port to it, and the ledger's view of it (`HostedPtys`).
 *
 * A page gets a `MessagePort` to the host the first time it attaches a view
 * there (`TERMINAL_PORT_CHANNEL`), one per page per host; what the view and the
 * page say to each other never passes main. What follows a host's end is
 * `docs/terminal-mode.md`'s, "When the pty host ends".
 */

import { sameJson } from "../../model/jsonValue.js";
import type { DocumentTarget } from "../shell/documentOutbox.js";
import { HELPERS } from "../process/helpers.js";
import { Listeners } from "../../model/listeners.js";
import type { KeyTraceEntry } from "../../model/keyTrace.js";
import { startupTrace } from "../diagnostics/startupTrace.js";
import {
	TERMINAL_CALLS,
	TERMINAL_PORT_CHANNEL,
	TerminalFailure,
	type AttachmentId,
} from "../../ipc/terminal.js";
import type { ViewEnd } from "../../ipc/terminalControl.js";
import { electron } from "../electron.js";
import {
	helperEntry,
	SupervisedProcess,
	utilityProcess,
	type HelperLauncher,
	type HelperProcess,
	type ProcessEnd,
} from "../process/supervised.js";
import type { HostedOpen, HostedPtys } from "../terminal/attachments.js";
import { OWN_SSH } from "../terminal/ownSsh.js";
import type { PtyLaunch } from "../terminal/pty.js";
import type {
	BroadcastSet,
	FromPtyHost,
	MachinePtyEvent,
	ToPtyHost,
} from "./protocol.js";

export type PtyHostProcess = HelperProcess<ToPtyHost, FromPtyHost>;

export type PtyHostLauncher = HelperLauncher<ToPtyHost, FromPtyHost>;

/** Electron's `WebContents` in DevHub. */
export interface HostedPage extends DocumentTarget {
	readonly id: number;
}

export const PTY_HOST_ENTRY = helperEntry("ptyHost");

export const electronPtyHostLauncher: PtyHostLauncher = utilityProcess(
	PTY_HOST_ENTRY,
	HELPERS.ptyHost.serviceName,
);

export interface PtyHostClientOptions {
	readonly launch: PtyHostLauncher;
	/** Electron's `MessageChannelMain` in DevHub. */
	readonly channel?: () => Pick<Electron.MessageChannelMain, "port1" | "port2">;
	readonly drawn?: () => void;
	readonly log?: (line: string) => void;
	readonly now?: () => number;
}

export interface PagePort {
	readonly generation: number;
	readonly page: number;
}

export class PtyHostClient implements HostedPtys {
	readonly #options: PtyHostClientOptions;
	readonly #host: SupervisedProcess<ToPtyHost, FromPtyHost>;
	readonly #ports = new Map<HostedPage, PagePort>();
	readonly #ownSsh = OWN_SSH.teller();
	readonly #pending = new Map<
		number,
		{ resolve: () => void; reject: (failure: TerminalFailure) => void }
	>();
	/** Asked of the host of this generation, and not ended. */
	readonly #clients = new Set<AttachmentId>();
	readonly #ended = new Listeners<
		(id: AttachmentId, reason: ViewEnd) => void
	>();
	/** By stream key, in the host of this generation. */
	readonly #watching = new Set<string>();
	#broadcast: readonly BroadcastSet[] = [];
	readonly #ptyEvents = new Listeners<
		(stream: string, event: MachinePtyEvent) => void
	>();
	readonly #machineEnded = new Listeners<
		(stream: string, reason: string) => void
	>();
	readonly #configRefused = new Listeners<
		(stream: string, line: string) => void
	>();
	#nextRequest = 1;
	#nextPage = 1;

	constructor(options: PtyHostClientOptions) {
		this.#options = options;
		this.#host = new SupervisedProcess<ToPtyHost, FromPtyHost>({
			name: "pty host",
			launch: () => {
				startupTrace("pty-host:launch");
				return options.launch();
			},
			follows: {
				again: "its terminals attach again, to a new one",
				givenUp: "no new one is started until the terminals are restarted",
			},
			started: (host) => {
				if (this.#broadcast.length > 0)
					host.postMessage({ type: "broadcast", sets: this.#broadcast });
			},
			received: (message) => this.#receive(message),
			ended: (end) => this.#hostEnded(end),
			log: options.log,
			now: options.now,
		});
	}

	get available(): boolean {
		return this.#host.available;
	}

	/**
	 * Start the host while the window's pages load, not once the first terminal
	 * has asked for its client: about 100 ms of the way to the first terminal
	 * drawn, more on a busy machine.
	 */
	warm(): void {
		if (this.available) this.#host.ensure();
	}

	get generation(): number {
		return this.#host.generation;
	}

	/**
	 * Hear a machine's PTYs (`onPtyEvent`) while its stream is open. Once
	 * `onMachineEnded` has said that it is not, it is watched again by asking
	 * again. Asking for one watched is nothing.
	 */
	watchMachine(stream: string, launch: PtyLaunch): void {
		if (!this.available || this.#watching.has(stream)) return;
		this.#watching.add(stream);
		this.#host.ensure().postMessage({ type: "watch-machine", stream, launch });
	}

	setBroadcast(sets: readonly BroadcastSet[]): void {
		if (sameJson(sets, this.#broadcast)) return;
		this.#broadcast = sets;
		// With no host there is no view to type in: it is said when one starts.
		this.#host.running?.postMessage({ type: "broadcast", sets });
	}

	onPtyEvent(
		listener: (stream: string, event: MachinePtyEvent) => void,
	): () => void {
		return this.#ptyEvents.add(listener);
	}

	onMachineEnded(
		listener: (stream: string, reason: string) => void,
	): () => void {
		return this.#machineEnded.add(listener);
	}

	/** `config-refused` (`protocol.ts`). */
	onConfigRefused(
		listener: (stream: string, line: string) => void,
	): () => void {
		return this.#configRefused.add(listener);
	}

	#unwatched(stream: string, reason: string): void {
		if (!this.#watching.delete(stream)) return;
		this.#machineEnded.tell(stream, reason);
	}

	onEnded(listener: (id: AttachmentId, reason: ViewEnd) => void): () => void {
		return this.#ended.add(listener);
	}

	#log(line: string): void {
		(this.#options.log ?? ((text: string) => console.warn(text)))(line);
	}

	readonly #traces = new Map<
		number,
		(entries: readonly KeyTraceEntry[]) => void
	>();

	/** None when it is not running. */
	keyTrace(timeoutMs = 2000): Promise<readonly KeyTraceEntry[]> {
		const host = this.#host.running;
		if (host === undefined) return Promise.resolve([]);
		const rid = this.#nextRequest++;
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.#traces.delete(rid);
				resolve([]);
			}, timeoutMs);
			this.#traces.set(rid, (entries) => {
				clearTimeout(timer);
				resolve(entries);
			});
			host.postMessage({ type: "key-trace", rid });
		});
	}

	#receive(message: FromPtyHost): void {
		switch (message.type) {
			case "key-trace": {
				const done = this.#traces.get(message.rid);
				this.#traces.delete(message.rid);
				done?.(message.entries);
				return;
			}
			case "opened": {
				const pending = this.#pending.get(message.rid);
				this.#pending.delete(message.rid);
				pending?.resolve();
				return;
			}
			case "drawn":
				this.#options.drawn?.();
				return;
			case "open-failed": {
				const pending = this.#pending.get(message.rid);
				this.#pending.delete(message.rid);
				// The host's own words are the only thing that names why (a module it
				// could not load, a program that would not start, a page it did not
				// know).
				this.#log(
					`[devhub] pty host could not open a terminal client: ${message.message}`,
				);
				pending?.reject(
					new TerminalFailure("pty_unavailable", {
						summary: "ターミナルを表示できませんでした。",
						cause: new Error(message.message),
					}),
				);
				return;
			}
			case "pty-event":
				this.#ptyEvents.tell(message.stream, message.event);
				return;
			case "config-refused":
				this.#configRefused.tell(message.stream, message.line);
				return;
			case "own-ssh":
				this.#ownSsh.heard(message);
				return;
			case "machine-ended":
				this.#unwatched(message.stream, message.reason);
				return;
			case "ended":
				if (!this.#clients.delete(message.id)) return;
				this.#ended.tell(message.id, message.reason);
				return;
		}
	}

	/** At quit nothing attaches again: only what waits for an answer is told. */
	#hostEnded(end: ProcessEnd): void {
		this.#ownSsh.gone();
		const quitting = end.how === "disposed";
		if (!quitting)
			for (const stream of [...this.#watching])
				this.#unwatched(stream, "the pty host ended");
		const pending = [...this.#pending.values()];
		this.#pending.clear();
		// A client whose start is refused here leaves `#clients` by it.
		for (const request of pending)
			request.reject(new TerminalFailure("host_restarted"));
		const clients = [...this.#clients];
		this.#clients.clear();
		const pages = [...this.#ports.entries()];
		this.#ports.clear();
		if (quitting) return;
		for (const id of clients) {
			this.#ended.tell(id, "detached");
		}
		const { generation } = this.#host;
		for (const [page, port] of pages) {
			if (port.generation !== generation || page.isDestroyed()) continue;
			page.send(TERMINAL_CALLS.onRestarted.channel, { generation });
		}
	}

	/** The page's number in the host of now. */
	#pageIn(host: PtyHostProcess, page: HostedPage): number {
		const known = this.#ports.get(page);
		if (known?.generation === this.#host.generation) return known.page;
		if (known !== undefined)
			host.postMessage({ type: "page-gone", page: known.page });
		const channel =
			this.#options.channel ?? (() => new electron.MessageChannelMain());
		const { port1, port2 } = channel();
		const id = this.#nextPage++;
		host.postMessage({ type: "page", page: id, viewLabel: String(page.id) }, [
			port1,
		]);
		// Before the attach's answer: the page has the port by the time it
		// learns that a client is on it.
		const { generation } = this.#host;
		page.postMessage(TERMINAL_PORT_CHANNEL, { generation }, [port2]);
		this.#ports.set(page, { generation, page: id });
		return id;
	}

	open(spec: HostedOpen): Promise<number> {
		if (!this.available) {
			return Promise.reject(new TerminalFailure("host_restarted"));
		}
		const page = spec.route.page as HostedPage;
		if (page.isDestroyed()) {
			return Promise.reject(new TerminalFailure("channel_closed"));
		}
		const host = this.#host.ensure();
		const { generation } = this.#host;
		const pageId = this.#pageIn(host, page);
		const rid = this.#nextRequest++;
		const { route, ...view } = spec;
		this.#clients.add(spec.id);
		return new Promise<number>((resolve, reject) => {
			this.#pending.set(rid, {
				resolve: () => resolve(generation),
				reject: (failure) => {
					this.#clients.delete(spec.id);
					reject(failure);
				},
			});
			host.postMessage({
				type: "open",
				rid,
				spec: { ...view, page: pageId, channelId: route.channelId },
			});
		});
	}

	stop(id: AttachmentId): void {
		if (!this.#clients.has(id)) return;
		this.#host.running?.postMessage({ type: "stop", id });
	}

	pageGone(page: HostedPage): void {
		const known = this.#ports.get(page);
		if (known === undefined) return;
		this.#ports.delete(page);
		if (known.generation === this.#host.generation) {
			this.#host.running?.postMessage({
				type: "page-gone",
				page: known.page,
			});
		}
	}

	restart(): void {
		this.#host.restart();
	}

	dispose(): void {
		this.#host.dispose();
	}
}
