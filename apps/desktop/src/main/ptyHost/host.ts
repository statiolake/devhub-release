/**
 * The pty host's work, apart from the process it runs in (`entry.ts`), so it
 * can be driven by tests with fake children and fake ports.
 *
 * Every terminal client DevHub shows — a tmux control client on pipes, its
 * panes' engines, its popups' PTYs — runs here once main has resolved which
 * session it attaches to: its news goes to the page over the page's own port,
 * and the page's requests come back the same way. Main is on none of it: it
 * keeps the ledger of who owns which client (`terminal/attachments.ts`) and
 * hears only that a client has started or ended.
 *
 * What a page may touch is decided as main decided it: a request names the
 * surface, the attachment and its generation, and the page is the one whose
 * port it came in on, so a page can only reach the clients it was given.
 */

import { hostKeyTrace } from "./keyTrace.js";
import { TerminalFailure, type TerminalResult } from "../../ipc/terminal.js";
import type { PtyFactory, PtyLaunch } from "../terminal/pty.js";
import {
	validateControlRequest,
	type ControlRequest,
} from "../../ipc/terminalControl.js";
import { ControlClient, type ControlProcess } from "./control/controlClient.js";
import type { LibGhosttyVt } from "./vt/libghosttyVt.js";
import type {
	FromPtyHost,
	OpenSpec,
	PageToPtyHost,
	WarmSpec,
	PtyHostToPage,
	ToPtyHost,
} from "./protocol.js";

/** A page's end of its port, as this process holds it (`MessagePortMain`). */
export interface HostPort {
	postMessage(message: PtyHostToPage): void;
	on(event: "message", listener: (event: { data: unknown }) => void): void;
	on(event: "close", listener: () => void): void;
	start(): void;
	close(): void;
}

interface Page {
	readonly port: HostPort;
	readonly viewLabel: string;
	closed: boolean;
}

export interface PtyHostOptions {
	readonly post: (message: FromPtyHost) => void;
	/** A popup's PTY (`control/popup.ts`). */
	readonly spawn: PtyFactory;
	/** A tmux control client's child, on pipes. */
	readonly spawnPipes: (launch: PtyLaunch) => ControlProcess;
	/** The pane engine, loaded once, at the first control client. */
	readonly loadVt: () => Promise<LibGhosttyVt>;
}

/** Which page a client is drawn on now, and the attachment it was given as. */
interface Binding {
	readonly id: string;
	readonly page: number;
	readonly channelId: string;
	readonly surfaceKey: string;
	readonly viewLabel: string;
	readonly targetGeneration: number;
}

interface Control {
	readonly client: ControlClient;
	readonly surfaceKey: string;
	/** Its place in the pool, if it is pooled: it outlives its pages. */
	readonly pool: string | undefined;
	binding: Binding | undefined;
	/** The Neovims its panes run, so a page that comes later hears of them. */
	readonly sockets: Map<number, { socket: string; cols: number; rows: number }>;
}

function failureOf(failure: unknown): TerminalResult<void> {
	const wire =
		failure instanceof TerminalFailure
			? failure.toWire()
			: new TerminalFailure("internal").toWire();
	return { ok: false, error: wire };
}

export class PtyHost {
	readonly #options: PtyHostOptions;
	readonly #pages = new Map<number, Page>();
	/** By the attachment each is bound as. */
	readonly #controls = new Map<string, Control>();
	/** Every pooled client, bound or not, by its pool key. */
	readonly #pool = new Map<string, Control>();
	#vt: Promise<LibGhosttyVt> | undefined;

	constructor(options: PtyHostOptions) {
		this.#options = options;
	}

	get clientCount(): number {
		const all = new Set([...this.#controls.values(), ...this.#pool.values()]);
		return all.size;
	}

	receive(message: ToPtyHost, ports: readonly HostPort[] = []): void {
		switch (message.type) {
			case "page": {
				const port = ports[0];
				if (port === undefined) return;
				this.#addPage(message.page, message.viewLabel, port);
				return;
			}
			case "page-gone":
				this.#pageGone(message.page);
				return;
			case "open":
				void this.#openControl(message.rid, message.spec);
				return;
			case "warm":
				void this.#warm(message.rid, message.spec);
				return;
			case "cool":
				this.#pool.get(message.pool)?.client.stop();
				return;
			case "stop": {
				const control = this.#controls.get(message.id);
				if (control === undefined) return;
				// A pooled client is let go of, not ended: the attachment is.
				if (control.pool !== undefined) this.#unbind(control);
				else control.client.stop();
				return;
			}
			case "key-trace":
				this.#options.post({
					type: "key-trace",
					rid: message.rid,
					entries: hostKeyTrace.entries(),
				});
				return;
		}
	}

	/** Every client ends; used when the process is told to go. */
	stopAll(): void {
		const all = new Set([...this.#controls.values(), ...this.#pool.values()]);
		for (const control of all) control.client.stop();
	}

	#addPage(page: number, viewLabel: string, port: HostPort): void {
		this.#pageGone(page);
		const entry: Page = { port, viewLabel, closed: false };
		this.#pages.set(page, entry);
		port.on("message", ({ data }) => {
			this.#fromPage(entry, data as PageToPtyHost);
		});
		port.on("close", () => {
			if (this.#pages.get(page) === entry) this.#pageGone(page);
		});
		port.start();
	}

	/** A page that is gone takes its clients with it, as a closed view did in main. */
	#pageGone(page: number): void {
		const entry = this.#pages.get(page);
		if (entry === undefined) return;
		this.#pages.delete(page);
		entry.closed = true;
		for (const control of [...this.#controls.values()]) {
			if (control.binding?.page !== page) continue;
			if (control.pool !== undefined) this.#unbind(control, false);
			else control.client.stop();
		}
		entry.port.close();
	}

	/**
	 * A page's client: the pooled one for its session when there is one and
	 * no other page has it — handed over with the whole picture — else a new
	 * one, pooled if it has a pool key. Its end is said to main.
	 */
	async #openControl(rid: number, spec: OpenSpec): Promise<void> {
		const page = this.#pages.get(spec.page);
		const fail = (message: string) =>
			this.#options.post({ type: "open-failed", rid, message });
		if (page === undefined || page.closed) return fail("the page is gone");
		const binding: Binding = {
			id: spec.id,
			page: spec.page,
			channelId: spec.channelId,
			surfaceKey: spec.surfaceKey,
			viewLabel: page.viewLabel,
			targetGeneration: spec.targetGeneration,
		};
		const pooled =
			spec.pool === undefined ? undefined : this.#pool.get(spec.pool);
		if (pooled !== undefined && pooled.binding === undefined) {
			this.#bind(pooled, binding, spec.size);
			this.#options.post({ type: "opened", rid });
			return;
		}
		// Taken by another page (two windows on one Workspace): that page keeps
		// it, and this one gets a client of its own, as before the pool.
		const pool = pooled === undefined ? spec.pool : undefined;
		const started = await this.#start({
			surfaceKey: spec.surfaceKey,
			size: spec.size,
			launch: spec.launch,
			...(spec.popupLaunch === undefined
				? {}
				: { popupLaunch: spec.popupLaunch }),
			pool,
		});
		if (typeof started === "string") return fail(started);
		if (started.binding !== undefined)
			return fail("another page took it first");
		if (page.closed) {
			if (pool === undefined) started.client.stop();
			return fail("the page is gone");
		}
		this.#bind(started, binding, spec.size, false);
		this.#options.post({ type: "opened", rid });
	}

	/** A pooled client with no page: started now if there is none. */
	async #warm(rid: number, spec: WarmSpec): Promise<void> {
		if (this.#pool.has(spec.pool)) {
			this.#options.post({ type: "opened", rid });
			return;
		}
		const started = await this.#start({ ...spec, pool: spec.pool });
		if (typeof started === "string") {
			this.#options.post({ type: "open-failed", rid, message: started });
			return;
		}
		started.client.orphan();
		this.#options.post({ type: "opened", rid });
	}

	/** A client and its child, pooled under `pool` if given; a string says why not. */
	async #start(spec: {
		readonly surfaceKey: string;
		readonly size: OpenSpec["size"];
		readonly launch: OpenSpec["launch"];
		readonly popupLaunch?: OpenSpec["popupLaunch"];
		readonly pool: string | undefined;
	}): Promise<Control | string> {
		const { spawnPipes, loadVt } = this.#options;
		let vt: LibGhosttyVt;
		try {
			this.#vt ??= loadVt();
			vt = await this.#vt;
		} catch (failure: unknown) {
			this.#vt = undefined;
			return failure instanceof Error ? failure.message : String(failure);
		}
		// Asked twice while the engine loaded: the first one's client is it.
		if (spec.pool !== undefined) {
			const already = this.#pool.get(spec.pool);
			if (already !== undefined) return already;
		}
		let child: ControlProcess;
		try {
			child = spawnPipes(spec.launch);
		} catch (failure: unknown) {
			return failure instanceof Error ? failure.message : String(failure);
		}
		const popupLaunch = spec.popupLaunch;
		// Filled in once the client exists; its callbacks run after that.
		const made: { control?: Control } = {};
		const client = new ControlClient({
			process: child,
			vt,
			...(popupLaunch === undefined
				? {}
				: {
						popup: (cols: number, rows: number) =>
							this.#options.spawn({
								...popupLaunch,
								cols,
								rows,
								pixelWidth: 0,
								pixelHeight: 0,
							}),
					}),
			cols: spec.size.cols,
			rows: spec.size.rows,
			socket: (pane, socket, cols, rows) => {
				const control = made.control;
				if (control === undefined) return;
				control.sockets.set(pane, { socket, cols, rows });
				this.#announce(control, pane);
			},
			post: (message) => {
				const binding = made.control?.binding;
				if (binding === undefined) return;
				const page = this.#pages.get(binding.page);
				if (page === undefined || page.closed) return;
				page.port.postMessage({
					type: "control",
					channelId: binding.channelId,
					attachmentId: binding.id,
					last: message.kind === "ended",
					message,
				});
			},
			ended: (reason) => {
				const control = made.control;
				if (control === undefined) return;
				const exit = reason === "detached" ? "detached" : "eof";
				const binding = control.binding;
				if (binding !== undefined) {
					control.binding = undefined;
					if (this.#controls.get(binding.id) === control) {
						this.#controls.delete(binding.id);
						this.#options.post({ type: "ended", id: binding.id, reason: exit });
					}
				}
				if (
					control.pool !== undefined &&
					this.#pool.get(control.pool) === control
				) {
					this.#pool.delete(control.pool);
					this.#options.post({
						type: "pool-ended",
						pool: control.pool,
						surfaceKey: control.surfaceKey,
						reason: exit,
					});
				}
			},
		});
		const control: Control = {
			client,
			surfaceKey: spec.surfaceKey,
			pool: spec.pool,
			binding: undefined,
			sockets: new Map(),
		};
		made.control = control;
		if (spec.pool !== undefined) this.#pool.set(spec.pool, control);
		return control;
	}

	/** Draw `control` on a page from now on, with the whole picture. */
	#bind(
		control: Control,
		binding: Binding,
		size: OpenSpec["size"],
		handedOver = true,
	): void {
		control.binding = binding;
		this.#controls.set(binding.id, control);
		if (handedOver) {
			control.client.receive({
				kind: "resize",
				cols: size.cols,
				rows: size.rows,
			});
			control.client.adopt();
		}
		for (const pane of control.sockets.keys()) this.#announce(control, pane);
	}

	/**
	 * Its page let go of a pooled client: the attachment ends — said to main
	 * and, if it is still there, to the page — and the client stays, drawn
	 * nowhere, for the next page.
	 */
	#unbind(control: Control, tellPage = true): void {
		const binding = control.binding;
		if (binding === undefined) return;
		control.binding = undefined;
		if (this.#controls.get(binding.id) === control)
			this.#controls.delete(binding.id);
		const page = this.#pages.get(binding.page);
		if (tellPage && page !== undefined && !page.closed) {
			page.port.postMessage({
				type: "control",
				channelId: binding.channelId,
				attachmentId: binding.id,
				last: true,
				message: { kind: "ended", reason: "detached" },
			});
		}
		control.client.orphan();
		this.#options.post({ type: "ended", id: binding.id, reason: "detached" });
	}

	/** Tell main of a Neovim in a pane of a client that is on a page. */
	#announce(control: Control, pane: number): void {
		const binding = control.binding;
		const socket = control.sockets.get(pane);
		if (binding === undefined || socket === undefined) return;
		this.#options.post({
			type: "nvim-socket",
			surfaceKey: binding.surfaceKey,
			page: binding.page,
			pane,
			socket: socket.socket,
			cols: socket.cols,
			rows: socket.rows,
		});
	}

	#ownedControl(page: Page, request: ControlRequest): ControlClient {
		const control = this.#controls.get(request.attachmentId);
		const binding = control?.binding;
		if (
			control === undefined ||
			binding === undefined ||
			binding.id !== request.attachmentId ||
			this.#pages.get(binding.page) !== page ||
			binding.surfaceKey !== request.surfaceKey ||
			binding.viewLabel !== page.viewLabel ||
			binding.targetGeneration !== request.targetGeneration
		) {
			throw new TerminalFailure("wrong_attachment");
		}
		return control.client;
	}

	#fromPage(page: Page, message: PageToPtyHost): void {
		if (page.closed) return;
		let result: TerminalResult<void>;
		try {
			switch (message.type) {
				case "control": {
					const request = validateControlRequest(message.request);
					this.#ownedControl(page, request).receive(request.message);
					break;
				}
				default:
					throw new TerminalFailure("invalid_request");
			}
			result = { ok: true, value: undefined };
		} catch (failure: unknown) {
			result = failureOf(failure);
		}
		page.port.postMessage({ type: "reply", rid: message.rid, result });
	}
}
