import { type Result, ok, refused } from "../../model/result.js";
/**
 * The pty host's work, apart from the process it runs in (`entry.ts`), so that
 * tests drive it with fake streams and fake ports: every view of a PTY
 * (`ptyView.ts`), on its machine's one stream, and which page each is drawn on.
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

/** Electron's `MessagePortMain`. */
export type HostPort = EventPort<PtyHostToPage>;

interface Page {
	readonly port: HostPort;
	readonly viewLabel: string;
	/** It is gone, and out of `#pages`: for what held it across a wait. */
	closed: boolean;
}

export interface PtyHostOptions {
	readonly post: (message: FromPtyHost) => void;
	/** Asked for at the first view, and once. */
	readonly loadVt: () => Promise<LibGhosttyVt>;
	readonly openStream: (
		launch: PtyLaunch,
		ended: (reason: string) => void,
		configRefused: (line: string) => void,
	) => HostStream;
}

export interface HostStream extends PtyStream {
	stop(): void;
	readonly started: Promise<void>;
}

/** Which page a view is drawn on now, and the attachment it was given as. */
type PageBinding = Pick<
	ViewOpenSpec,
	"id" | "page" | "channelId" | "surfaceKey" | "viewLabel" | "targetGeneration"
>;

interface Control extends Pick<ViewOpenSpec, "surfaceKey"> {
	readonly client: PtyView;
	/**
	 * Its place in the pool, if it is pooled: it outlives its pages. One a second
	 * page opened on a PTY another page shows is not.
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
	/** Bound or not, by pool key. */
	readonly #pool = new Map<string, Control>();
	/** By stream key. */
	readonly #streams = new Map<string, MachineStream>();
	/** Main's (`watch-machine`), by stream key. */
	readonly #watched = new Map<string, { dispose(): void }>();
	/** By `ptyKey`, for each PTY in one. */
	#broadcast: ReadonlyMap<string, BroadcastSet> = new Map();
	#vt: Promise<LibGhosttyVt> | undefined;

	constructor(options: PtyHostOptions) {
		this.#options = options;
	}

	#clients(): ReadonlySet<Control> {
		return new Set([...this.#controls.values(), ...this.#pool.values()]);
	}

	get clientCount(): number {
		return this.#clients().size;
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

	stopAll(): void {
		for (const control of this.#clients()) control.client.stop();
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

	/** Its pooled clients stay, drawn nowhere; the others end. */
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
	 * A page's view: the pooled one for its PTY when there is one and no other
	 * page has it, else a new one, pooled if no other page has the PTY's.
	 */
	async #openControl(rid: number, spec: ViewOpenSpec): Promise<void> {
		const page = this.#pages.get(spec.page);
		const fail = (message: string) =>
			this.#options.post({ type: "open-failed", rid, message });
		if (page === undefined) return fail(PAGE_GONE);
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
		if (started.kind === "refused") return fail(started.refusal);
		const { control, fresh } = started.value;
		if (page.closed || opening.stopped) {
			if (pool === undefined) control.client.stop();
			if (page.closed) return fail(PAGE_GONE);
			this.#options.post({ type: "opened", rid });
			this.#options.post({ type: "ended", id: spec.id, reason: "detached" });
			return;
		}
		// Taken by another page while the engine loaded.
		if (control.binding !== undefined) return this.#openControl(rid, spec);
		// One this open did not start (another open's, while the engine loaded) is
		// a pooled view like any other.
		this.#bind(control, binding, spec.size, !fresh);
		this.#options.post({ type: "opened", rid });
	}

	/**
	 * `fresh`: this call started it, and not
	 * another open that waited on the engine too, whose page it may have by now.
	 */
	async #start(
		spec: Pick<ViewOpenSpec, "surfaceKey" | "size" | "launch" | "pty"> & {
			readonly pool: string | undefined;
		},
	): Promise<Result<{ readonly control: Control; readonly fresh: boolean }>> {
		let vt: LibGhosttyVt;
		try {
			this.#vt ??= this.#options.loadVt();
			vt = await this.#vt;
		} catch (failure: unknown) {
			this.#vt = undefined;
			return refused(failureText(failure));
		}
		if (spec.pool !== undefined) {
			const already = this.#pool.get(spec.pool);
			if (already !== undefined) return ok({ control: already, fresh: false });
		}
		// Filled in once the view exists; its callbacks run after that.
		const made: { control?: Control } = {};
		const post = (message: ControlToPage) => {
			const binding = made.control?.binding;
			if (binding !== undefined) this.#tell(binding, message);
		};
		const ended = (reason: ViewEnd) => {
			const control = made.control;
			if (control === undefined) return;
			const taken = this.#takeBinding(control);
			if (taken?.held === true)
				this.#options.post({ type: "ended", id: taken.binding.id, reason });
			if (
				control.pool !== undefined &&
				this.#pool.get(control.pool) === control
			)
				this.#pool.delete(control.pool);
		};
		const place = this.#streamOf(spec.pty.stream, spec.launch);
		if (place.kind === "refused") return place;
		const { stream, views } = place.value;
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
		return ok({ control, fresh: true });
	}

	/**
	 * A machine's stream, opened with `launch` if it is not open.
	 */
	#streamOf(key: string, launch: PtyLaunch): Result<MachineStream> {
		const open = this.#streams.get(key);
		if (open !== undefined) return ok(open);
		const views = new Set<PtyView>();
		let stream: HostStream;
		try {
			stream = this.#options.openStream(
				launch,
				(reason) => {
					if (this.#streams.get(key)?.stream === stream)
						this.#streams.delete(key);
					for (const view of [...views]) view.streamEnded();
					const watch = this.#watched.get(key);
					if (watch === undefined) return;
					watch.dispose();
					this.#watched.delete(key);
					this.#options.post({ type: "machine-ended", stream: key, reason });
				},
				(line) => {
					this.#options.post({ type: "config-refused", stream: key, line });
				},
			);
		} catch (failure: unknown) {
			return refused(failureText(failure));
		}
		const place = { stream, views };
		this.#streams.set(key, place);
		return ok(place);
	}

	/**
	 * Written to every PTY of the view's broadcast set: over the view's own
	 * stream, which is open while there is a view of it.
	 */
	async #typed(
		from: PtyViewSpec,
		stream: HostStream,
		input: PtyInput,
	): Promise<void> {
		const ids = this.#broadcast.get(ptyKey(from))?.ids ?? [from.id];
		await Promise.all(ids.map((id) => stream.input(id, input)));
	}

	#watchMachine(key: string, launch: PtyLaunch): void {
		if (this.#watched.has(key)) return;
		const place = this.#streamOf(key, launch);
		if (place.kind === "refused") {
			this.#options.post({
				type: "machine-ended",
				stream: key,
				reason: place.refusal,
			});
			return;
		}
		const watch = place.value.stream.subscribe((event) => {
			if (isToldEvent(event))
				this.#options.post({ type: "pty-event", stream: key, event });
		});
		this.#watched.set(key, watch);
		// Up, and heard from: said after whatever it said while starting.
		void place.value.stream.started.then(() => {
			if (this.#watched.get(key) === watch)
				this.#options.post({
					type: "pty-event",
					stream: key,
					event: { kind: "watching" },
				});
		});
	}

	/**
	 * `handedOver`: the view was there before the page, which gets the whole
	 * picture.
	 */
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

	/** `held`: that attachment was still this control's. */
	#takeBinding(control: Control) {
		const { binding } = control;
		if (binding === undefined) return undefined;
		control.binding = undefined;
		const held = this.#controls.get(binding.id) === control;
		if (held) this.#controls.delete(binding.id);
		return { binding, held };
	}

	/**
	 * Its page let go of a pooled client: the attachment ends, and the client
	 * stays for the next page.
	 */
	#unbind(control: Control, tellPage = true): void {
		const taken = this.#takeBinding(control);
		if (taken === undefined) return;
		const { binding } = taken;
		if (tellPage) this.#tell(binding, { kind: "ended", reason: "detached" });
		control.client.orphan();
		this.#options.post({ type: "ended", id: binding.id, reason: "detached" });
	}

	#tell(binding: PageBinding, message: ControlToPage): void {
		this.#pages.get(binding.page)?.port.postMessage({
			type: "control",
			channelId: binding.channelId,
			attachmentId: binding.id,
			last: message.kind === "ended",
			message,
		});
	}

	/** A page has said that it drew what a view sent it. */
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
