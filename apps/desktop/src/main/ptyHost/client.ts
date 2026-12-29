/**
 * Main's side of the pty host (`host.ts`, `entry.ts`): the utility process,
 * each page's port to it, and the ledger's view of it (`HostedPtys`).
 *
 * Main resolves which PTY a surface shows and keeps who owns which view
 * (`terminal/attachments.ts`); the host runs the view and its data path with
 * the page directly. A page gets a `MessagePort` to the host the first time
 * it attaches a view there (`TERMINAL_PORT_CHANNEL`), one per page per
 * host; what the view and the page say to each other never passes main.
 *
 * **When the host is gone.** Its views end with it, and so do the machines'
 * streams it ran — the kernel ends each stream's control client with the
 * host that started it (`devhub-exec-clean --die-with`,
 * `ptyHost/entry.ts`), as its pipes closing alone did not always; the PTYs
 * are the tmux server's and are not touched. A start it had not answered fails as `host_restarted`, every
 * client it held is ended in the ledger, and every page that had a port to it
 * is told (`TERMINAL_CALLS.onRestarted`), so its surfaces show that they are
 * reconnecting and attach again; the next start starts a new host. A host
 * that keeps dying is given up on (`process/supervised.ts`): `available` is
 * false and attaches are refused as `pty_unavailable`. There is no other
 * place for a terminal to run, so each surface says so itself and offers
 * "Restart Terminals" (`restart`), which forgets those deaths and has a new
 * host started for the surfaces to attach to again.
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

/** The pty host as its client talks to it. */
export type PtyHostProcess = HelperProcess<ToPtyHost, FromPtyHost>;

export type PtyHostLauncher = HelperLauncher<ToPtyHost, FromPtyHost>;

/** A page as the client reaches it: Electron's `WebContents` in DevHub. */
export interface HostedPage extends DocumentTarget {
	readonly id: number;
}

export const PTY_HOST_ENTRY = helperEntry("ptyHost");

/** The pty host as an Electron utility process. */
export const electronPtyHostLauncher: PtyHostLauncher = utilityProcess(
	PTY_HOST_ENTRY,
	HELPERS.ptyHost.serviceName,
);

export interface PtyHostClientOptions {
	readonly launch: PtyHostLauncher;
	/** A new pair of entangled ports; Electron's `MessageChannelMain` in DevHub. */
	readonly channel?: () => Pick<Electron.MessageChannelMain, "port1" | "port2">;
	/** A terminal is drawn: each host's first. */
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
	/** Started by whatever needs it next: each surface attaches again by itself. */
	readonly #host: SupervisedProcess<ToPtyHost, FromPtyHost>;
	readonly #ports = new Map<HostedPage, PagePort>();
	readonly #ownSsh = OWN_SSH.teller();
	readonly #pending = new Map<
		number,
		{ resolve: () => void; reject: (failure: TerminalFailure) => void }
	>();
	/** Every client the host of this generation was asked to start and has not ended. */
	readonly #clients = new Set<AttachmentId>();
	readonly #ended = new Listeners<
		(id: AttachmentId, reason: ViewEnd) => void
	>();
	/** The machines watched in the host of this generation (`watchMachine`). */
	readonly #watching = new Set<string>();
	#broadcast: readonly BroadcastSet[] = [];
	readonly #ptyEvents = new Listeners<
		(stream: string, event: MachinePtyEvent) => void
	>();
	readonly #machineEnded = new Listeners<
		(stream: string, reason: string) => void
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
	 * Start the host now, ahead of the first attach: at launch it starts
	 * while the window's pages load, instead of after the first terminal
	 * has asked for its client (about 100 ms, more on a busy machine, on
	 * the way to the first terminal drawn).
	 */
	warm(): void {
		if (this.available) this.#host.ensure();
	}

	get generation(): number {
		return this.#host.generation;
	}

	/**
	 * Hear a machine's PTYs' endings, titles and bells (`onPtyEvent`) while
	 * its stream is open; `onMachineEnded` says when it is not any more
	 * (it ended, or the host did), and then it is watched again by asking
	 * again. Asking for one watched is nothing.
	 */
	watchMachine(stream: string, launch: PtyLaunch): void {
		if (!this.available || this.#watching.has(stream)) return;
		this.#watching.add(stream);
		this.#host.ensure().postMessage({ type: "watch-machine", stream, launch });
	}

	/**
	 * Which PTYs receive each other's typing now (a tab that broadcasts):
	 * the whole of it, said again to a host started later.
	 */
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

	#unwatched(stream: string, reason: string): void {
		if (!this.#watching.delete(stream)) return;
		this.#machineEnded.tell(stream, reason);
	}

	/** A client the host held has ended, as the host said or because it did. */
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

	/** The pty host's key trace (`keyTrace.ts`); none when it is not running. */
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
				// Said in the log and on the surface: the host's own words are
				// the only thing that names why (a module it could not load, a
				// program that would not start, a page it did not know).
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

	/**
	 * A host's end: its requests and clients fail, and its pages are told, so
	 * that they attach again. At quit nothing attaches again: only what waits
	 * for an answer is told.
	 */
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

	/** The page's number in the host of now, its port handed out if it has none to it. */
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

	/** The page went away: its port, and with it its clients in the host. */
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

	/**
	 * "Restart Terminals": whatever host there is ends (its clients with it,
	 * each page told as for any end), its past deaths are forgotten, and the
	 * next attach starts a new one. The tmux sessions are untouched: the
	 * surfaces attach to them again, as after a host that ended by itself.
	 */
	restart(): void {
		this.#host.restart();
	}

	/** Quit: the host goes, and its clients with it; the sessions stay. */
	dispose(): void {
		this.#host.dispose();
	}
}
