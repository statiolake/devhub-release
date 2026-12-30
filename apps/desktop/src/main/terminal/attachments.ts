/**
 * The ledger of who owns which view of a PTY.
 *
 * A *surface* is a semantic place a terminal lives (a pane of a Workspace's
 * layout, an Agent's); an *attachment* is one surface's live view of its PTY
 * (`ptyHost/ptyView.ts`), named by an unguessable handle and a generation.
 *
 * **Who owns an attachment is the (page, surface) pair.** Every terminal
 * surface of a window can be a component of the same page, so a page holds as
 * many attachments as it has terminal surfaces, and a second attach of the same
 * surface in the same page (a pooled surface remounting) supersedes only
 * itself.
 *
 * Detaching ends the view, which runs in the pty host (`main/ptyHost/`); the
 * PTY belongs to the machine's PTY server and survives untouched. That is what
 * makes a terminal outlive the window, the pty host, and the app.
 */

import {
	TERMINAL_PROTOCOL_VERSION,
	TerminalFailure,
	type TerminalAttachReceipt,
	type TerminalSize,
	newAttachmentId,
	type AttachedView,
	type AttachmentId,
	sameView,
} from "../../ipc/terminal.js";
import type { ViewEnd } from "../../ipc/terminalControl.js";
import type { PtyLaunch, PtyPlan } from "./pty.js";
import type { PtyViewSpec } from "../ptyHost/protocol.js";
import { CancellationToken, sameTarget, type TerminalTarget } from "./ports.js";
import type { AttachedClient } from "./tmuxClient.js";

export function surfaceOwnerKey(viewLabel: string, surfaceKey: string): string {
	return `${viewLabel}\u0000${surfaceKey}`;
}

export interface AttachSurfaceRequest {
	readonly target: TerminalTarget;
	readonly surfaceKey: string;
	readonly viewLabel: string;
	readonly size: TerminalSize;
	/** The client talks to the page there. */
	readonly route: HostedRoute;
}

export interface AttachContext extends AttachSurfaceRequest {
	/**
	 * The machine's stream to run if the host has none: a tmux client of the PTY
	 * session, before `-C` is put in (`controlLaunch`).
	 */
	readonly client: AttachedClient;
	/**
	 * `Runtime.ptyPlan` of this client's machine. `undefined`: it cannot say, and
	 * the attach is refused.
	 */
	readonly plan: (launch: PtyLaunch) => PtyPlan | undefined;
	/**
	 * The PTY's place in the pty host's pool, whose view is kept whatever is on
	 * screen (`ptyHost/host.ts`).
	 */
	readonly pool: string;
	readonly pty: PtyViewSpec;
}

/** Holding one is what makes an attach publishable. */
export interface AttachPermit {
	readonly cancel: CancellationToken;
	release(): void;
}

/**
 * Who a request is from, and the exact client it was handed. All of it must
 * match: a stale handle is refused, never resolved to whatever is current.
 */
export interface RequestIdentity extends AttachedView {
	readonly viewLabel: string;
}

/** `page`: an Electron `WebContents` in DevHub, opaque here. */
export interface HostedRoute {
	readonly page: object;
	readonly channelId: string;
}

export interface HostedOpen
	extends Omit<AttachSurfaceRequest, "target">,
		Pick<AttachContext, "pool" | "pty"> {
	readonly id: AttachmentId;
	readonly targetGeneration: number;
	/**
	 * The machine's stream, run on pipes if it is not running: one per
	 * `pty.stream` key, shared by every view of that machine's PTYs.
	 */
	readonly launch: PtyLaunch;
}

/**
 * The pty host as the ledger sees it (`main/ptyHost/client.ts`).
 *
 * `open` settles once the host has started the client, with the host's
 * generation; it rejects as `TerminalFailure` (`pty_unavailable`, or
 * `host_restarted` when the host ended first).
 */
export interface HostedPtys {
	/**
	 * False once the host kept ending and was given up on, until the person
	 * restarts the terminals (`PtyHostClient.restart`).
	 */
	readonly available: boolean;
	open(spec: HostedOpen): Promise<number>;
	stop(id: AttachmentId): void;
}

export interface AttachmentManagerOptions {
	readonly randomBytes: (count: number) => Uint8Array;
	/**
	 * Any `ViewEnd` but `detached`: the session it showed ended (its last shell
	 * exited, it was killed), or the person detached from it with tmux's own keys.
	 * What DevHub ends itself is not told here.
	 */
	readonly onEndedByItself?: (
		ended: Pick<AttachSurfaceRequest, "surfaceKey" | "target">,
	) => void;
	/** Absent, in a test of the ledger alone: every attach is refused. */
	readonly hosted?: HostedPtys;
}

interface InFlightAttach
	extends Pick<AttachSurfaceRequest, "viewLabel" | "target"> {
	readonly ownerKey: string;
	readonly cancel: CancellationToken;
}

class HostedEntry {
	#stopped = false;
	#ended = false;
	generation = 0;

	constructor(
		readonly id: AttachmentId,
		readonly surfaceKey: string,
		readonly viewLabel: string,
		readonly target: TerminalTarget,
		readonly targetGeneration: number,
		private readonly host: HostedPtys,
		private readonly plan: PtyPlan,
		private readonly gone: (entry: HostedEntry, reason: ViewEnd) => void,
	) {}

	get isEnded(): boolean {
		return this.#ended;
	}

	/** The ledger lets go at once. */
	stop(): void {
		if (this.#stopped) return;
		this.#stopped = true;
		if (!this.#ended) this.host.stop(this.id);
		this.gone(this, "detached");
	}

	/** As the host says it, or because the host itself has ended. */
	ended(reason: ViewEnd): void {
		if (this.#ended) return;
		this.#ended = true;
		this.plan.ended();
		if (this.#stopped) return;
		this.#stopped = true;
		this.gone(this, reason);
	}
}

export class AttachmentManager {
	private readonly attachments = new Map<AttachmentId, HostedEntry>();
	/** Until the host says it has ended, in the ledger or not. */
	private readonly hostedClients = new Map<AttachmentId, HostedEntry>();
	private readonly inFlight = new Map<number, InFlightAttach>();
	private nextAttachKey = 1;
	private readonly randomBytes: AttachmentManagerOptions["randomBytes"];
	private readonly onEndedByItself: AttachmentManagerOptions["onEndedByItself"];
	private readonly hosted: HostedPtys | undefined;
	private generation: number;

	constructor(options: AttachmentManagerOptions) {
		this.randomBytes = options.randomBytes;
		this.onEndedByItself = options.onEndedByItself;
		this.hosted = options.hosted;
		// Unguessable, so a generation from one run of the app is not a usable
		// capability in the next. Six bytes: still an exact integer.
		const seed = this.randomBytes(6);
		let value = 0;
		for (const byte of seed) value = value * 256 + byte;
		this.generation = (value % Number.MAX_SAFE_INTEGER) + 1;
	}

	get count(): number {
		return this.attachments.size;
	}

	/**
	 * An owner has one attach at a time, so an older attach by the same owner, or
	 * for the same terminal, is superseded here, before either can publish: its
	 * token is cancelled, so what it waits on stops, and no surface is handed a
	 * receipt for a client that has already been replaced. The superseded entry
	 * stays in the ledger until its permit is released, which is what gives its
	 * publisher a definitive stale answer instead of a timing-dependent lookup.
	 */
	beginAttach(
		target: TerminalTarget,
		surfaceKey: string,
		viewLabel: string,
		cancel: CancellationToken,
	): AttachPermit {
		cancel.check();
		const key = this.nextAttachKey;
		this.nextAttachKey += 1;
		const ownerKey = surfaceOwnerKey(viewLabel, surfaceKey);
		for (const inFlight of this.inFlight.values()) {
			if (
				inFlight.ownerKey === ownerKey ||
				sameTarget(inFlight.target, target)
			) {
				inFlight.cancel.cancel();
			}
		}
		const operation = cancel.child();
		this.inFlight.set(key, { ownerKey, viewLabel, target, cancel: operation });
		let released = false;
		return {
			cancel: operation,
			release: () => {
				if (released) return;
				released = true;
				this.inFlight.delete(key);
			},
		};
	}

	private isCurrent(permit: AttachPermit): boolean {
		if (permit.cancel.isCancelled) return false;
		for (const inFlight of this.inFlight.values()) {
			if (inFlight.cancel === permit.cancel) return true;
		}
		return false;
	}

	/**
	 * A surface that remounts, or that is opened in another page, replaces its own
	 * client and nobody else's, before its next one exists.
	 */
	private replaceSurface(surfaceKey: string): void {
		for (const existing of [...this.attachments.values()]) {
			if (existing.surfaceKey === surfaceKey) existing.stop();
		}
	}

	private finished(entry: HostedEntry, reason: ViewEnd): void {
		if (this.attachments.get(entry.id) === entry) {
			this.attachments.delete(entry.id);
		}
		if (reason !== "detached")
			this.onEndedByItself?.({
				surfaceKey: entry.surfaceKey,
				target: entry.target,
			});
	}

	/**
	 * The client is in the ledger from before the host is asked, so an end the
	 * host reports at any point finds it; an attach superseded while the host was
	 * starting it is stopped there and refused as stale.
	 */
	async attach(
		permit: AttachPermit,
		context: AttachContext,
	): Promise<TerminalAttachReceipt> {
		const hosted = this.hosted;
		if (hosted === undefined || !hosted.available)
			throw new TerminalFailure("pty_unavailable");
		if (!this.isCurrent(permit)) throw new TerminalFailure("stale_target");
		// What its machine refuses is the machine's (`terminalFailureFromPort`):
		// `pty_unavailable` is said of the pty host, and its pane says that
		// DevHub's terminals stopped.
		const plan = context.plan(controlLaunch(context.client, context.size));
		if (plan === undefined) throw new TerminalFailure("pty_unavailable");
		const route = context.route;
		this.replaceSurface(context.surfaceKey);
		const id = this.nextId();
		const targetGeneration = this.nextGeneration();
		const entry = new HostedEntry(
			id,
			context.surfaceKey,
			context.viewLabel,
			context.target,
			targetGeneration,
			hosted,
			plan,
			(gone, reason) => this.finished(gone, reason),
		);
		this.attachments.set(id, entry);
		this.hostedClients.set(id, entry);
		try {
			entry.generation = await hosted.open({
				id,
				surfaceKey: context.surfaceKey,
				viewLabel: context.viewLabel,
				targetGeneration,
				size: context.size,
				route,
				launch: plan.launch,
				pty: context.pty,
				pool: context.pool,
			});
		} catch (failure: unknown) {
			entry.ended("detached");
			this.hostedClients.delete(id);
			throw failure instanceof TerminalFailure
				? failure
				: new TerminalFailure("pty_unavailable", { cause: failure });
		}
		if (!this.isCurrent(permit)) {
			entry.stop();
			throw new TerminalFailure("stale_target");
		}
		if (entry.isEnded || this.attachments.get(id) !== entry) {
			// Its last message has said so to the page.
			throw new TerminalFailure("channel_closed");
		}
		return {
			schemaVersion: TERMINAL_PROTOCOL_VERSION,
			attachmentId: id,
			surfaceKey: context.surfaceKey,
			targetGeneration,
		};
	}

	hostedEnded(id: AttachmentId, reason: ViewEnd): void {
		const entry = this.hostedClients.get(id);
		if (entry === undefined) return;
		this.hostedClients.delete(id);
		entry.ended(reason);
	}

	/** The pty host's generation the client was started in. */
	hostedGeneration(id: AttachmentId): number | undefined {
		return this.attachments.get(id)?.generation;
	}

	/** Idempotent for the exact handle. */
	detach(identity: RequestIdentity): void {
		const existing = this.attachments.get(identity.attachmentId);
		if (!existing) return;
		if (!sameView(existing, identity)) {
			throw new TerminalFailure("wrong_attachment");
		}
		existing.stop();
	}

	/**
	 * A window closing, a page reloading: the only path that takes a page's
	 * surfaces as a group.
	 */
	detachView(viewLabel: string): void {
		for (const inFlight of this.inFlight.values()) {
			if (inFlight.viewLabel === viewLabel) inFlight.cancel.cancel();
		}
		for (const attachment of [...this.attachments.values()]) {
			if (attachment.viewLabel === viewLabel) attachment.stop();
		}
	}

	detachAll(): void {
		for (const inFlight of this.inFlight.values()) inFlight.cancel.cancel();
		for (const attachment of [...this.attachments.values()]) {
			attachment.stop();
		}
	}

	private nextId(): AttachmentId {
		return newAttachmentId(this.randomBytes);
	}

	private nextGeneration(): number {
		const generation = this.generation;
		this.generation =
			generation >= Number.MAX_SAFE_INTEGER ? 1 : generation + 1;
		return generation;
	}
}

/**
 * `-C` before `attach-session`, the rest (the socket, the config, the exact
 * session) as it was.
 */
export function controlArgv(args: readonly string[]): readonly string[] {
	const at = args.indexOf("attach-session");
	if (at < 0) throw new TerminalFailure("invalid_request");
	return [...args.slice(0, at), "-C", ...args.slice(at)];
}

export const controlLaunch = (
	client: AttachedClient,
	size: TerminalSize,
): PtyLaunch => ({
	...client,
	args: controlArgv(client.args),
	pipes: true,
	...size,
});
