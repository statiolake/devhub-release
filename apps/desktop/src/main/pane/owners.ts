/**
 * Who opened the page of each pane, and whom the person let have one: DevHub's own record
 * (`docs/terminal-permission.md`), which outlives a restart of DevHub, as the
 * panes do.
 */

import {
	type AgentId,
	isId,
	type PageId,
	readId,
	type WorkspaceId,
} from "../../model/ids.js";
import { isRecord, isStringList } from "../../model/record.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
	recordForm,
} from "../storage/jsonFile.js";
import { named } from "../../model/cutText.js";
import type { PaneActor } from "./paneCall.js";
import { type KeptValue, KeptFile } from "../storage/keptFile.js";

/** When it is not the person's. */
export type Owner = Exclude<PaneActor, { readonly kind: "person" }>;

/** Of what `actor` opens; undefined: the person's. */
export const ownerOf = (actor: PaneActor): Owner | undefined =>
	actor.kind === "person" ? undefined : actor;

export function sameOwner(
	one: Owner | undefined,
	other: Owner | undefined,
): boolean {
	return one === undefined || other === undefined
		? one === other
		: ownerText(one) === ownerText(other);
}

/** `owner` as the file and `pane list --json` have it. */
export const ownerText = (owner: Owner): string =>
	owner.kind === "agent" ? `agent:${owner.agentId}` : `external:${owner.label}`;

/** A name that is no Agent's id is a program's label. */
function ownerRead(text: string): Owner {
	const at = text.indexOf(":");
	const name = text.slice(at + 1);
	const agentId =
		text.slice(0, at) === "agent" ? readId<AgentId>(name) : undefined;
	return agentId === undefined
		? { kind: "external", label: name }
		: { kind: "agent", agentId };
}

export interface PaneOwner {
	readonly workspaceId: WorkspaceId;
	/** Absent: the person's. */
	readonly owner?: Owner;
	/** As the person said. */
	readonly granted?: readonly Owner[];
	/** `PaneOwners.usedByOthers`. */
	readonly usedByOthers?: true;
}

/** By page: it is the same one wherever it is shown. */
export type OwnedPages = Map<PageId, PaneOwner>;

export class PaneOwners {
	constructor(private readonly panes: KeptValue<OwnedPages>) {}

	/**
	 * The record did not read, or not whole: `terminals`, a Workspace's,
	 * are not known to be the person's alone, so none of them is.
	 */
	unread(workspaceId: WorkspaceId, terminals: readonly PageId[]): void {
		for (const pageId of terminals) this.markUsed(workspaceId, pageId);
	}

	owner(pageId: PageId): Owner | undefined {
		return this.panes.value.get(pageId)?.owner;
	}

	/** It opened it, or was let. */
	allows(pageId: PageId, who: Owner): boolean {
		return (
			sameOwner(this.panes.value.get(pageId)?.owner, who) ||
			this.granted(pageId, who)
		);
	}

	/**
	 * The person let them (`pane share`, "this pane" to a question): what running
	 * something there needs, its own pane included.
	 */
	granted(pageId: PageId, who: Owner): boolean {
		return (this.panes.value.get(pageId)?.granted ?? []).some((one) =>
			sameOwner(one, who),
		);
	}

	setOwner(workspaceId: WorkspaceId, pageId: PageId, owner: Owner): void {
		this.panes.value.set(pageId, {
			...this.panes.value.get(pageId),
			workspaceId,
			owner,
		});
		this.panes.changedAtOnce();
	}

	/**
	 * Whether anything but the person's own hand has started a command in
	 * terminal `pageId` or sent it input: what runs there is then not known to be
	 * the person's (`PersonProof`), for as long as the terminal is there.
	 */
	usedByOthers(pageId: PageId): boolean {
		return this.panes.value.get(pageId)?.usedByOthers === true;
	}

	markUsed(workspaceId: WorkspaceId, pageId: PageId): void {
		if (this.usedByOthers(pageId)) return;
		this.panes.value.set(pageId, {
			...this.panes.value.get(pageId),
			workspaceId,
			usedByOthers: true,
		});
		this.panes.changedAtOnce();
	}

	grant(workspaceId: WorkspaceId, pageId: PageId, who: Owner): void {
		if (this.granted(pageId, who)) return;
		const entry = this.panes.value.get(pageId);
		this.panes.value.set(pageId, {
			...entry,
			workspaceId,
			granted: [...(entry?.granted ?? []), who],
		});
		this.panes.changedAtOnce();
	}

	forget(pageId: PageId): void {
		if (this.panes.value.delete(pageId)) this.panes.changedAtOnce();
	}

	/** The records of the pages the Workspace's tree no longer holds go. */
	keepOnly(workspaceId: WorkspaceId, held: readonly PageId[]): void {
		const keep = new Set(held);
		let changed = false;
		for (const [id, entry] of this.panes.value)
			if (entry.workspaceId === workspaceId && !keep.has(id)) {
				this.panes.value.delete(id);
				changed = true;
			}
		if (changed) this.panes.changedAtOnce();
	}
}

const FORM = recordForm(3, "panes");

/** To the person (`PaneOwners.unread`). */
const NOT_ALONE =
	"いま開いているターミナルは、エージェントも使ったかもしれないものとして扱うため、そこで実行した devhub をマスターのものとは確かめられません（新しいターミナルなら確かめられます）";

export function paneOwnersFile(path: string): KeptFile<OwnedPages> {
	return new KeptFile(path, {
		empty: new Map(),
		decode,
		text: (panes) =>
			FORM.text(
				Object.fromEntries([...panes].map(([id, one]) => [id, stored(one)])),
			),
		lost: `どのペーンもマスターのものとして扱います。ただし、${NOT_ALONE}`,
		lostSome: `そのペーンはマスターのものとして扱います。ただし、${NOT_ALONE}。`,
	});
}

interface StoredOwner extends Omit<PaneOwner, "owner" | "granted"> {
	readonly owner?: string;
	readonly granted?: readonly string[];
}

function stored({
	workspaceId,
	owner,
	granted,
	usedByOthers,
}: PaneOwner): StoredOwner {
	return {
		workspaceId,
		...(owner === undefined ? {} : { owner: ownerText(owner) }),
		...(granted === undefined ? {} : { granted: granted.map(ownerText) }),
		...(usedByOthers === undefined ? {} : { usedByOthers }),
	};
}

function decode(value: unknown, leaveOut: LeaveOut): OwnedPages {
	// Of panes by the ids they had: what runs in them still is taken in under
	// new ones, as another's (`TreeLayoutHost.takenIn`).
	if (isRecord(value) && value["version"] === 1) return new Map();
	const panes = FORM.body(value) as Record<string, Partial<StoredOwner> | null>;
	return new Map(
		eachRead(
			Object.entries(panes),
			leaveOut,
			([mark]) => `ペーン ${named(mark)} の記録`,
			([mark, entry]) => {
				if (
					!isId<PageId>(mark) ||
					!isId<WorkspaceId>(entry?.workspaceId) ||
					(entry.owner !== undefined && typeof entry.owner !== "string") ||
					(entry.granted !== undefined && !isStringList(entry.granted)) ||
					(entry.usedByOthers !== undefined && entry.usedByOthers !== true)
				)
					throw new JsonShapeRefused(
						"it is not a workspace, an owner, who else may act there and whether another used it",
					);
				const { owner, granted, ...rest } = entry as StoredOwner;
				return [
					mark,
					{
						...rest,
						...(owner === undefined ? {} : { owner: ownerRead(owner) }),
						...(granted === undefined
							? {}
							: { granted: granted.map(ownerRead) }),
					},
				];
			},
		),
	);
}
