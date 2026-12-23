/**
 * The regions of the window's document main keeps state for per Workspace —
 * a page host (`pageHost`) and an Editor — each as an instance with an id of
 * its own (`RegionInstanceWire`).
 *
 * The window is one document, so the page that asks is the same web
 * contents for every region in it: `event.sender` no longer says which
 * Workspace's Editor saved its session. The instance does. Main makes one
 * when it decides the region exists (`sync`), the document mounts the
 * region for it, and every request of that region carries its id, every
 * push to it is addressed to it. Main ends it when it decides the region
 * goes, and ends every one when the document starts over (a reload, a crash):
 * what main kept for a Workspace (its Editor's buffers in hot exit, its
 * browser's tabs) is kept by Workspace, and the document mounted again gets
 * new instances of the same Workspaces.
 *
 * An instance has the few members of a web contents its owners used —
 * `id`, `send`, `isDestroyed`, `once("destroyed")` — so what was keyed by
 * a page is keyed by an instance without being written again.
 */

import type { WorkspaceId } from "../../model/ids.js";
import { type Pushed, type RegionKind, PAGE_REGIONS } from "../../ipc/calls.js";
import { EXTENSION_HOST_PORT_CHANNEL } from "../../ipc/extensionHostPages.js";
import type { StateOutbox } from "../pageStates.js";
import type { DocumentTarget } from "./documentOutbox.js";

/**
 * A request or message of a region main has ended (its Workspace closed, or
 * the document started over), sent before the document heard: late, not
 * wrong. It is not served (`pageIpc.ts`): the region that asked is going.
 * A region main never made is another matter, a bug, and is a failure.
 */
export class RegionGone extends Error {
	constructor(
		readonly kind: RegionKind,
		readonly id: number,
	) {
		super(`the ${kind} region ${String(id)} has gone from the window`);
		this.name = "RegionGone";
	}
}

/** The document its regions are told through. */
type RegionDocument = DocumentTarget & StateOutbox;

export class RegionInstance implements StateOutbox {
	private ended = false;
	private readonly endings: (() => void)[] = [];

	constructor(
		readonly id: number,
		readonly kind: RegionKind,
		readonly workspaceId: WorkspaceId,
		private readonly contents: () => RegionDocument | undefined,
	) {}

	/** A push to this instance alone: its id first, then the payload. */
	send(channel: string, ...args: unknown[]): void {
		if (this.ended) return;
		const contents = this.contents();
		if (contents === undefined || contents.isDestroyed()) return;
		contents.send(channel, this.id, ...args);
	}

	/** What its family pushes (`ipc/calls.ts`), to this instance alone. */
	tell<T>(push: Pushed<T>, value: NoInfer<T>): void {
		this.send(push.channel, value);
	}

	/** A state of its family (`pageStates.ts`), as this instance's stands when the turn ends. */
	state(channel: string, read: () => unknown): void {
		if (this.ended) return;
		this.contents()?.state(channel, read, this.id);
	}

	/** Its end of the extension hosts' mesh (`ExtensionHostEndWire`). */
	postPort(end: unknown, port: Electron.MessagePortMain): void {
		if (this.ended) return;
		const contents = this.contents();
		if (contents === undefined || contents.isDestroyed()) return;
		contents.postMessage(EXTENSION_HOST_PORT_CHANNEL, [this.id, end], [port]);
	}

	isDestroyed(): boolean {
		return this.ended;
	}

	once(_event: "destroyed", listener: () => void): void {
		if (this.ended) {
			listener();
			return;
		}
		this.endings.push(listener);
	}

	/** Main decided this region goes, or the document started over. */
	end(): void {
		if (this.ended) return;
		this.ended = true;
		for (const ending of this.endings.splice(0)) ending();
	}
}

/** Every instance of the window's regions, by id and by Workspace. */
export class RegionInstances {
	private next = 1;
	private readonly all = new Map<number, RegionInstance>();
	/** Every instance main ended, by id: what a late request names. */
	private readonly ended = new Map<number, RegionKind>();

	constructor(private readonly contents: () => RegionDocument | undefined) {}

	/**
	 * Make an instance for every Workspace of `kind` in `workspaceIds` that
	 * has none, and end the ones whose Workspace is not among them. Whether
	 * anything changed.
	 */
	sync(kind: RegionKind, workspaceIds: readonly WorkspaceId[]): boolean {
		const wanted = new Set(workspaceIds);
		let changed = false;
		for (const one of [...this.all.values()]) {
			if (one.kind !== kind || wanted.has(one.workspaceId)) continue;
			this.retire(one);
			changed = true;
		}
		for (const workspaceId of workspaceIds) {
			if (this.of(kind, workspaceId) !== undefined) continue;
			const id = this.next;
			this.next += 1;
			this.all.set(
				id,
				new RegionInstance(id, kind, workspaceId, this.contents),
			);
			changed = true;
		}
		return changed;
	}

	/**
	 * The document started over: every instance ends, and each Workspace
	 * that had one gets a new one, for the document mounted again.
	 */
	restart(): void {
		const kept = [...this.all.values()];
		for (const one of kept) this.retire(one);
		for (const kind of PAGE_REGIONS) {
			this.sync(
				kind,
				kept.filter((one) => one.kind === kind).map((one) => one.workspaceId),
			);
		}
	}

	private retire(one: RegionInstance): void {
		this.all.delete(one.id);
		this.ended.set(one.id, one.kind);
		one.end();
	}

	/**
	 * The instance a request named. One main ended is `RegionGone` (late);
	 * one main never made, or of another kind, is a bug.
	 */
	get(id: unknown, kind: RegionKind): RegionInstance {
		const one = typeof id === "number" ? this.all.get(id) : undefined;
		if (one !== undefined && one.kind === kind) return one;
		if (typeof id === "number" && this.ended.get(id) === kind)
			throw new RegionGone(kind, id);
		throw new Error(`there is no ${kind} region ${String(id)} in the window`);
	}

	of(kind: RegionKind, workspaceId: string): RegionInstance | undefined {
		for (const one of this.all.values()) {
			if (one.kind === kind && one.workspaceId === workspaceId) return one;
		}
		return undefined;
	}

	list(kind: RegionKind): readonly RegionInstance[] {
		return [...this.all.values()].filter((one) => one.kind === kind);
	}
}
