/**
 * The pty host's work, apart from the process it runs in (`entry.ts`), so it
 * can be driven by tests with fake children and fake ports.
 *
 * Every terminal DevHub shows is a view of one PTY (`ptyView.ts`), with its
 * engine, read from its machine's one stream (`pty/tmux/machineStream.ts`),
 * and runs here once main has resolved which PTY it shows: its news goes to
 * the page over the page's own port, and the page's requests come back the
 * same way. Main is on none of it: it keeps the ledger of who owns which view
 * (`terminal/attachments.ts`) and hears only that a view has started or
 * ended.
 *
 * What a page may touch is decided as main decided it: a request names the
 * surface, the attachment and its generation, and the page is the one whose
 * port it came in on, so a page can only reach the clients it was given.
 */

import type { EventPort } from "../../ipc/eventPort.js";
import { failureText } from "../../model/failure.js";
import { hostKeyTrace } from "./keyTrace.js";
import {
	TerminalFailure,
	type TerminalResult,
	type AttachmentId,
	sameView,
} from "../../ipc/terminal.js";
import type { PtyLaunch } from "../terminal/pty.js";
import {
	validateControlRequest,
	type ViewRequest,
	type ControlToPage,
	type ViewEnd,
} from "../../ipc/terminalControl.js";
import { PtyView } from "./ptyView.js";
import type { PtyInput, PtyStream } from "../pty/ptyServer.js";
import type { LibGhosttyVt } from "./vt/libghosttyVt.js";
import {
	type BroadcastSet,
	type FromPtyHost,
	type ViewOpenSpec,
	type PageToPtyHost,
	type PtyHostToPage,
	type PtyViewSpec,
	type ToPtyHost,
	isToldEvent,
} from "./protocol.js";

const PAGE_GONE = "the page is gone";

const ptyKey = (pty: PtyViewSpec): string => `${pty.stream}\u0000${pty.id}`;

/** A page's end of its port, as this process holds it (`MessagePortMain`). */
export type HostPort = EventPort<PtyHostToPage>;

interface Page {
	readonly port: HostPort;
	readonly viewLabel: string;
	closed: boolean;
}

export interface PtyHostOptions {
	readonly post: (message: FromPtyHost) => void;
	/** The pane engine, loaded once, at the first view. */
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
	/** Settles once the stream is up and says what changes (`machineStream.ts`). */
	readonly started: Promise<void>;
}

/** Which page a client is drawn on now, and the attachment it was given as. */
type PageBinding = Pick<
	ViewOpenSpec,
	"id" | "page" | "channelId" | "surfaceKey" | "viewLabel" | "targetGeneration"
>;

interface Control extends Pick<ViewOpenSpec, "surfaceKey"> {
	readonly client: PtyView;
	/**
	 * Its place in the pool, if it is pooled: it outlives its pages. One a
	 * second page opened on a PTY another page shows is not.
	 */
	readonly pool: string | undefined;
	binding: PageBinding | undefined;
}

function failureOf(failure: unknown): TerminalResult<void> {
	const wire =
		failure instanceof TerminalFailure
			? failure.toWire()
			: new TerminalFailure("internal").toWire();
	return { ok: false, error: wire };
}

/** A machine's PTY stream, and the views reading it. */
interface MachineStream {
	readonly stream: HostStream;
	readonly views: Set<PtyView>;
}

export class PtyHost {
	readonly #options: PtyHostOptions;
	readonly #pages = new Map<number, Page>();
	/** By the attachment each is bound as. */
	readonly #controls = new Map<AttachmentId, Control>();
	/** The opens waiting on the engine, and whether main let go of each since. */
	readonly #opening = new Map<AttachmentId, { stopped: boolean }>();
	/** Every pooled client, bound or not, by its pool key. */
	readonly #pool = new Map<string, Control>();
	/** Each machine's PTY stream, and the views reading it. */
	readonly #streams = new Map<string, MachineStream>();
	/** The machines main watches (`watch-machine`), by stream key. */
	readonly #watched = new Map<string, { dispose(): void }>();
	/** Each broadcasting PTY's set (`broadcast`), by `ptyKey`. */
	#broadcast: ReadonlyMap<string, BroadcastSet> = new Map();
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
			case "stop": {
				const control = this.#controls.get(message.id);
				if (control === undefined) {
					const opening = this.#opening.get(message.id);
					if (opening !== undefined) opening.stopped = true;
					return;
				}
				// A pooled view is let go of, not ended: the attachment is.
				if (control.pool !== undefined) this.#unbind(control);
				else control.client.stop();
				return;
			}
			case "watch-machine":
				this.#watchMachine(message.stream, message.launch);
				return;
			case "broadcast": {
				const sets = new Map<string, BroadcastSet>();
				for (const set of message.sets)
					for (const id of set.ids)
						sets.set(ptyKey({ id, stream: set.stream }), set);
				this.#broadcast = sets;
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
	 * A page's view: the pooled one for its PTY when there is one and no
	 * other page has it — handed over with the whole picture — else a new
	 * one, pooled if no other page has the PTY's. Its end is said to main.
	 */
	async #openControl(rid: number, spec: ViewOpenSpec): Promise<void> {
		const page = this.#pages.get(spec.page);
		const fail = (message: string) =>
			this.#options.post({ type: "open-failed", rid, message });
		if (page === undefined || page.closed) return fail(PAGE_GONE);
		const binding: PageBinding = {
			id: spec.id,
			page: spec.page,
			channelId: spec.channelId,
			surfaceKey: spec.surfaceKey,
			viewLabel: page.viewLabel,
			targetGeneration: spec.targetGeneration,
		};
		const pooled = this.#pool.get(spec.pool);
		if (pooled !== undefined && pooled.binding === undefined) {
			this.#bind(pooled, binding, spec.size);
			this.#options.post({ type: "opened", rid });
			return;
		}
		// Taken by another page (two windows on one Workspace): that page keeps
		// it, and this one gets a view of its own.
		const pool = pooled === undefined ? spec.pool : undefined;
		const opening = { stopped: false };
		this.#opening.set(spec.id, opening);
		const started = await this.#start({
			surfaceKey: spec.surfaceKey,
			size: spec.size,
			launch: spec.launch,
			pty: spec.pty,
			pool,
		});
		this.#opening.delete(spec.id);
		if (typeof started === "string") return fail(started);
		const { control, fresh } = started;
		if (page.closed || opening.stopped) {
			if (pool === undefined) control.client.stop();
			if (page.closed) return fail(PAGE_GONE);
			this.#options.post({ type: "opened", rid });
			this.#options.post({ type: "ended", id: spec.id, reason: "detached" });
			return;
		}
		// Taken by another page while the engine loaded: as one taken before.
		if (control.binding !== undefined) return this.#openControl(rid, spec);
		// One this open did not start — another open's, while the engine
		// loaded — is a pooled view with no page like any other: handed over
		// at this page's size, with the whole picture.
		this.#bind(control, binding, spec.size, !fresh);
		this.#options.post({ type: "opened", rid });
	}

	/**
	 * A view of `spec.pty`, pooled under `pool` if given; a string says why
	 * not. `fresh` is whether this call started it: false for the pooled
	 * view another open started while both waited on the engine, which may
	 * have a page by now or none.
	 */
	async #start(
		spec: Pick<ViewOpenSpec, "surfaceKey" | "size" | "launch" | "pty"> & {
			readonly pool: string | undefined;
		},
	): Promise<{ readonly control: Control; readonly fresh: boolean } | string> {
		let vt: LibGhosttyVt;
		try {
			this.#vt ??= this.#options.loadVt();
			vt = await this.#vt;
		} catch (failure: unknown) {
			this.#vt = undefined;
			return failureText(failure);
		}
		// Asked twice while the engine loaded: the first one's view is it.
		if (spec.pool !== undefined) {
			const already = this.#pool.get(spec.pool);
			if (already !== undefined) return { control: already, fresh: false };
		}
		// Filled in once the view exists; its callbacks run after that.
		const made: { control?: Control } = {};
		const post = (message: ControlToPage) => {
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
		const ended = (reason: ViewEnd) => {
			const control = made.control;
			if (control === undefined) return;
			const binding = control.binding;
			if (binding !== undefined) {
				control.binding = undefined;
				if (this.#controls.get(binding.id) === control) {
					this.#controls.delete(binding.id);
					this.#options.post({ type: "ended", id: binding.id, reason });
				}
			}
			if (
				control.pool !== undefined &&
				this.#pool.get(control.pool) === control
			)
				this.#pool.delete(control.pool);
		};
		const place = this.#streamOf(spec.pty.stream, spec.launch);
		if (typeof place === "string") return place;
		const { stream, views } = place;
		const view: PtyView = new PtyView({
			stream,
			id: spec.pty.id,
			typed: (input) => this.#typed(spec.pty, stream, input),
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
		const control: Control = {
			client: view,
			surfaceKey: spec.surfaceKey,
			pool: spec.pool,
			binding: undefined,
		};
		made.control = control;
		if (spec.pool !== undefined) this.#pool.set(spec.pool, control);
		return { control, fresh: true };
	}

	/**
	 * A machine's stream by its key, opened with `launch` if it is not open:
	 * one per machine, shared by every view of its PTYs and by main's watch.
	 * A string says why it could not open.
	 */
	#streamOf(key: string, launch: PtyLaunch): MachineStream | string {
		const open = this.#streams.get(key);
		if (open !== undefined) return open;
		const views = new Set<PtyView>();
		let stream: HostStream;
		try {
			stream = this.#options.openStream(launch, (reason) => {
				if (this.#streams.get(key)?.stream === stream)
					this.#streams.delete(key);
				for (const view of [...views]) view.streamEnded();
				const watch = this.#watched.get(key);
				if (watch === undefined) return;
				watch.dispose();
				this.#watched.delete(key);
				this.#options.post({ type: "machine-ended", stream: key, reason });
			});
		} catch (failure: unknown) {
			return failureText(failure);
		}
		const place = { stream, views };
		this.#streams.set(key, place);
		return place;
	}

	/**
	 * What the person typed in the view of `from`, written to it, and to
	 * every other PTY of its broadcast set when it is in one: all of them
	 * over the view's own stream, which is open while there is a view of it.
	 */
	async #typed(
		from: PtyViewSpec,
		stream: HostStream,
		input: PtyInput,
	): Promise<void> {
		const ids = this.#broadcast.get(ptyKey(from))?.ids ?? [from.id];
		await Promise.all(ids.map((id) => stream.input(id, input)));
	}

	/** Main's watch of a machine: its PTYs' endings, titles and bells. */
	#watchMachine(key: string, launch: PtyLaunch): void {
		if (this.#watched.has(key)) return;
		const place = this.#streamOf(key, launch);
		if (typeof place === "string") {
			this.#options.post({ type: "machine-ended", stream: key, reason: place });
			return;
		}
		const watch = place.stream.subscribe((event) => {
			if (isToldEvent(event))
				this.#options.post({ type: "pty-event", stream: key, event });
		});
		this.#watched.set(key, watch);
		// Up, and heard from: said after whatever it said while starting.
		void place.stream.started.then(() => {
			if (this.#watched.get(key) === watch)
				this.#options.post({
					type: "pty-event",
					stream: key,
					event: { kind: "watching" },
				});
		});
	}

	/** Draw `control` on a page from now on, with the whole picture. */
	#bind(
		control: Control,
		binding: PageBinding,
		size: ViewOpenSpec["size"],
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

	/** Whether a page has said that it drew what a view sent it. */
	#drawn = false;

	#ownedControl(page: Page, request: ViewRequest): PtyView {
		const control = this.#controls.get(request.attachmentId);
		const binding = control?.binding;
		if (
			control === undefined ||
			binding === undefined ||
			binding.id !== request.attachmentId ||
			this.#pages.get(binding.page) !== page ||
			!sameView(binding, { ...request, viewLabel: page.viewLabel })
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
					if (request.message.kind === "ack" && !this.#drawn) {
						this.#drawn = true;
						this.#options.post({ type: "drawn" });
					}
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
