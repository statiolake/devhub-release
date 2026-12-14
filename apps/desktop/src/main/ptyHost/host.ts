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
import { PtyView, type ViewClient } from "./ptyView.js";
import type { PtyStream } from "../pty/ptyServer.js";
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
	/**
	 * A machine's PTY stream (`pty/tmux/machineStream.ts`), its child on
	 * pipes: one per stream key, shared by every view of its PTYs.
	 */
	readonly openStream: (
		launch: PtyLaunch,
		ended: (reason: string) => void,
	) => HostStream;
}

/** A machine's stream as the host keeps it. */
export interface HostStream extends PtyStream {
	stop(): void;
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
	readonly client: ViewClient;
	readonly surfaceKey: string;
	/** Its place in the pool, if it is pooled: it outlives its pages. */
	readonly pool: string | undefined;
	binding: Binding | undefined;
}

type ControlClientPost = ConstructorParameters<typeof ControlClient>[0]["post"];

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
	/** Each machine's PTY stream, and the views reading it. */
	readonly #streams = new Map<
		string,
		{ readonly stream: HostStream; readonly views: Set<PtyView> }
	>();
	/** The machines main watches (`watch-machine`), by stream key. */
	readonly #watched = new Map<string, { dispose(): void }>();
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
			case "watch-machine":
				this.#watchMachine(message.stream, message.launch);
				return;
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
		for (const { stream } of [...this.#streams.values()]) stream.stop();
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
			...(spec.pty === undefined ? {} : { pty: spec.pty }),
			pool,
			shown: true,
		});
		if (typeof started === "string") return fail(started);
		const { control, fresh } = started;
		if (control.binding !== undefined)
			return fail("another page took it first");
		if (page.closed) {
			if (pool === undefined) control.client.stop();
			return fail("the page is gone");
		}
		// One this open did not start — warmed while the engine loaded — is
		// a pooled client with no page like any other: handed over at this
		// page's size, with the whole picture.
		this.#bind(control, binding, spec.size, !fresh);
		this.#options.post({ type: "opened", rid });
	}

	/** A pooled client with no page: started now if there is none. */
	async #warm(rid: number, spec: WarmSpec): Promise<void> {
		if (this.#pool.has(spec.pool)) {
			this.#options.post({ type: "opened", rid });
			return;
		}
		const started = await this.#start({
			...spec,
			pool: spec.pool,
			shown: false,
		});
		if (typeof started === "string") {
			this.#options.post({ type: "open-failed", rid, message: started });
			return;
		}
		this.#options.post({ type: "opened", rid });
	}

	/**
	 * A client and its child, pooled under `pool` if given; a string says why
	 * not. `fresh` is whether this call started it: false for the pooled
	 * client another call started while both waited on the engine, which
	 * may have a page by now or none. One started with no page to show it
	 * (`shown` false) is unshown from its first moment, so no later step
	 * unshows a client a page was handed meanwhile.
	 */
	async #start(spec: {
		readonly surfaceKey: string;
		readonly size: OpenSpec["size"];
		readonly launch: OpenSpec["launch"];
		readonly popupLaunch?: OpenSpec["popupLaunch"];
		readonly pty?: OpenSpec["pty"];
		readonly pool: string | undefined;
		readonly shown: boolean;
	}): Promise<{ readonly control: Control; readonly fresh: boolean } | string> {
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
			if (already !== undefined) return { control: already, fresh: false };
		}
		// Filled in once the client exists; its callbacks run after that.
		const made: { control?: Control } = {};
		const post = (message: Parameters<ControlClientPost>[0]) => {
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
		};
		const ended = (reason: string) => {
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
		};
		let client: ViewClient;
		if (spec.pty !== undefined) {
			const pty = spec.pty;
			const place = this.#streamOf(pty.stream, spec.launch);
			if (typeof place === "string") return place;
			const { stream, views } = place;
			const view: PtyView = new PtyView({
				stream,
				id: pty.id,
				vt,
				cols: spec.size.cols,
				rows: spec.size.rows,
				post,
				ended: (reason) => {
					views.delete(view);
					ended(reason);
				},
			});
			views.add(view);
			client = view;
		} else {
			let child: ControlProcess;
			try {
				child = spawnPipes(spec.launch);
			} catch (failure: unknown) {
				return failure instanceof Error ? failure.message : String(failure);
			}
			const popupLaunch = spec.popupLaunch;
			client = new ControlClient({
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
				post,
				ended,
			});
		}
		const control: Control = {
			client,
			surfaceKey: spec.surfaceKey,
			pool: spec.pool,
			binding: undefined,
		};
		made.control = control;
		if (spec.pool !== undefined) this.#pool.set(spec.pool, control);
		if (!spec.shown) client.orphan();
		return { control, fresh: true };
	}

	/**
	 * A machine's stream by its key, opened with `launch` if it is not open:
	 * one per machine, shared by every view of its PTYs and by main's watch.
	 * A string says why it could not open.
	 */
	#streamOf(
		key: string,
		launch: PtyLaunch,
	): { readonly stream: HostStream; readonly views: Set<PtyView> } | string {
		const open = this.#streams.get(key);
		if (open !== undefined) return open;
		const views = new Set<PtyView>();
		let stream: HostStream;
		try {
			stream = this.#options.openStream(launch, (reason) => {
				if (this.#streams.get(key)?.stream === stream)
					this.#streams.delete(key);
				for (const view of [...views]) view.streamEnded(reason);
				const watch = this.#watched.get(key);
				if (watch === undefined) return;
				watch.dispose();
				this.#watched.delete(key);
				this.#options.post({ type: "machine-ended", stream: key, reason });
			});
		} catch (failure: unknown) {
			return failure instanceof Error ? failure.message : String(failure);
		}
		const place = { stream, views };
		this.#streams.set(key, place);
		return place;
	}

	/** Main's watch of a machine: its PTYs' endings, titles and bells. */
	#watchMachine(key: string, launch: PtyLaunch): void {
		if (this.#watched.has(key)) return;
		const place = this.#streamOf(key, launch);
		if (typeof place === "string") {
			this.#options.post({ type: "machine-ended", stream: key, reason: place });
			return;
		}
		this.#watched.set(
			key,
			place.stream.subscribe((event) => {
				if (
					event.kind === "exited" ||
					event.kind === "changed" ||
					event.kind === "bell"
				)
					this.#options.post({ type: "pty-event", stream: key, event });
			}),
		);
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

	#ownedControl(page: Page, request: ControlRequest): ViewClient {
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
