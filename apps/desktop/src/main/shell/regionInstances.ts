/**
 * The regions of the window's document main keeps state for per Workspace — a
 * page host (`pageHost`) and an Editor — each as an instance with an id of its
 * own (`docs/window-and-pages.md`, "One bridge, typed from the contract").
 *
 * The window is one document, so `event.sender` does not say which Workspace's
 * Editor saved its session: the instance does. What main keeps for a Workspace
 * (its Editor's buffers in hot exit, its browser's tabs) is kept by Workspace,
 * and outlives the instance.
 */

import type { WorkspaceId } from "../../model/ids.js";
import { type Pushed, type RegionKind, PAGE_REGIONS } from "../../ipc/calls.js";
import { EXTENSION_HOST_PORT_CHANNEL } from "../../ipc/extensionHostPages.js";
import type { StateOutbox } from "../pageStates.js";
import type { DocumentTarget } from "./documentOutbox.js";

/**
 * A request or message of a region main has ended, sent before the document
 * heard: late, not wrong.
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

export type RegionDocument = DocumentTarget & StateOutbox;

export class RegionInstance implements StateOutbox {
	private ended = false;
	private readonly endings: (() => void)[] = [];

	constructor(
		readonly id: number,
		readonly kind: RegionKind,
		readonly workspaceId: WorkspaceId,
		private readonly contents: () => RegionDocument | undefined,
	) {}

	private shown(): RegionDocument | undefined {
		const contents = this.ended ? undefined : this.contents();
		return contents?.isDestroyed() === false ? contents : undefined;
	}

	send(channel: string, ...args: unknown[]): void {
		this.shown()?.send(channel, this.id, ...args);
	}

	tell<T>(push: Pushed<T>, value: NoInfer<T>): void {
		this.send(push.channel, value);
	}

	state(channel: string, read: () => unknown): void {
		this.shown()?.state(channel, read, this.id);
	}

	postPort(end: unknown, port: Electron.MessagePortMain): void {
		this.shown()?.postMessage(
			EXTENSION_HOST_PORT_CHANNEL,
			[this.id, end],
			[port],
		);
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

	end(): void {
		if (this.ended) return;
		this.ended = true;
		for (const ending of this.endings.splice(0)) ending();
	}
}

export class RegionInstances {
	private next = 1;
	private readonly all = new Map<number, RegionInstance>();
	/** Every instance main ended, by id: what a late request names. */
	private readonly ended = new Map<number, RegionKind>();

	constructor(private readonly contents: () => RegionDocument | undefined) {}

	/** Whether anything changed. */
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

	get(id: unknown, kind: RegionKind): RegionInstance {
		const one = typeof id === "number" ? this.all.get(id) : undefined;
		if (one !== undefined && one.kind === kind) return one;
		if (typeof id === "number" && this.ended.get(id) === kind)
			throw new RegionGone(kind, id);
		throw new Error(`there is no ${kind} region ${String(id)} in the window`);
	}

	of(kind: RegionKind, workspaceId: WorkspaceId): RegionInstance | undefined {
		for (const one of this.all.values()) {
			if (one.kind === kind && one.workspaceId === workspaceId) return one;
		}
		return undefined;
	}

	list(kind: RegionKind): readonly RegionInstance[] {
		return [...this.all.values()].filter((one) => one.kind === kind);
	}
}
