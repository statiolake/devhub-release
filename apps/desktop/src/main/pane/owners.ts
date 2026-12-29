/**
 * Who opened each pane, and whom the person let have one: DevHub's own
 * record (`docs/decisions/layout.md`), kept in the user-data directory so
 * it outlives DevHub restarting while the panes run on. A pane with no
 * record is the person's, and nobody else has used it.
 */

import {
	pageIdWritten,
	type PageId,
	type PaneOfWorkspace,
} from "../../model/pageId.js";
import { agentIdWritten, type WorkspaceId } from "../../model/ids.js";
import { isStringList } from "../../model/record.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
	recordForm,
} from "../storage/jsonFile.js";
import { named } from "../../model/cutText.js";
import type { PaneActor } from "./paneCall.js";
import { type KeptValue, KeptFile } from "../storage/keptFile.js";

/** Whose a pane is, when it is not the person's: an Agent's, or a program's outside DevHub. */
export type Owner = Exclude<PaneActor, { readonly kind: "person" }>;

/** Whose what `actor` opens is; undefined: the person's. */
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

/** `ownerText` read again; a name that is no Agent's id is a program's label. */
function ownerRead(text: string): Owner {
	const at = text.indexOf(":");
	const name = text.slice(at + 1);
	const agentId =
		text.slice(0, at) === "agent" ? agentIdWritten(name) : undefined;
	return agentId === undefined
		? { kind: "external", label: name }
		: { kind: "agent", agentId };
}

/** Whose a pane is, as the record has it. */
export interface PaneOwner {
	readonly workspaceId: WorkspaceId;
	/** Absent: the person's. */
	readonly owner?: Owner;
	/** Who else may act there, as the person said. */
	readonly granted?: readonly Owner[];
	/** Not the person alone has used it (`PaneOwners.usedByOthers`). */
	readonly usedByOthers?: true;
}

/** By pane. */
export type OwnedPanes = Map<PageId, PaneOwner>;

export class PaneOwners {
	constructor(private readonly panes: KeptValue<OwnedPanes>) {}

	/**
	 * The record did not read, or not whole: the terminals of `held` are not
	 * known to be the person's alone, so none of them is.
	 */
	unread(held: readonly PaneOfWorkspace[]): void {
		for (const { workspaceId, pane } of held) this.markUsed(workspaceId, pane);
	}

	owner(pane: PageId): Owner | undefined {
		return this.panes.value.get(pane)?.owner;
	}

	/** Whether `who` may act in `pane`: it opened it, or was let. */
	allows(pane: PageId, who: Owner): boolean {
		return (
			sameOwner(this.panes.value.get(pane)?.owner, who) ||
			this.granted(pane, who)
		);
	}

	/**
	 * Whether the person let `who` act in `pane` (`pane share`, "this pane"
	 * to a question): what running something there needs, its own pane
	 * included (`PaneRights.mayAct`).
	 */
	granted(pane: PageId, who: Owner): boolean {
		return (this.panes.value.get(pane)?.granted ?? []).some((one) =>
			sameOwner(one, who),
		);
	}

	setOwner(workspaceId: WorkspaceId, pane: PageId, owner: Owner): void {
		this.panes.value.set(pane, {
			...this.panes.value.get(pane),
			workspaceId,
			owner,
		});
		this.panes.changedAtOnce();
	}

	/**
	 * Whether anything but the person's own hand has started a command in
	 * terminal `pane` or sent it input: what runs there is then not known to
	 * be the person's (`PersonProof`), for as long as the terminal is there.
	 */
	usedByOthers(pane: PageId): boolean {
		return this.panes.value.get(pane)?.usedByOthers === true;
	}

	markUsed(workspaceId: WorkspaceId, pane: PageId): void {
		if (this.usedByOthers(pane)) return;
		this.panes.value.set(pane, {
			...this.panes.value.get(pane),
			workspaceId,
			usedByOthers: true,
		});
		this.panes.changedAtOnce();
	}

	grant(workspaceId: WorkspaceId, pane: PageId, who: Owner): void {
		if (this.granted(pane, who)) return;
		const entry = this.panes.value.get(pane);
		this.panes.value.set(pane, {
			...entry,
			workspaceId,
			granted: [...(entry?.granted ?? []), who],
		});
		this.panes.changedAtOnce();
	}

	forget(pane: PageId): void {
		if (this.panes.value.delete(pane)) this.panes.changedAtOnce();
	}

	/**
	 * The pages the Workspace's tree holds now, shown or covered
	 * (`PaneLayout.held`): the records of the rest go.
	 */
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

const FORM = recordForm(1, "panes");

/** What `PaneOwners.unread` means to the person. */
const NOT_ALONE =
	"いま開いているターミナルは、エージェントも使ったかもしれないものとして扱うため、そこで実行した devhub をマスターのものとは確かめられません（新しいターミナルなら確かめられます）";

/** `pane-owners.json`, at `path`. */
export function paneOwnersFile(path: string): KeptFile<OwnedPanes> {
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

/** A pane's record as the file has it, its owners as `ownerText`. */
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

function decode(value: unknown, leaveOut: LeaveOut): OwnedPanes {
	const panes = FORM.body(value) as Record<string, Partial<StoredOwner> | null>;
	return new Map(
		eachRead(
			Object.entries(panes),
			leaveOut,
			([mark]) => `ペーン ${named(mark)} の記録`,
			([mark, entry]) => {
				const pane = pageIdWritten(mark);
				if (
					pane === undefined ||
					typeof entry?.workspaceId !== "string" ||
					(entry.owner !== undefined && typeof entry.owner !== "string") ||
					(entry.granted !== undefined && !isStringList(entry.granted)) ||
					(entry.usedByOthers !== undefined && entry.usedByOthers !== true)
				)
					throw new JsonShapeRefused(
						"it is not a workspace, an owner, who else may act there and whether another used it",
					);
				const { owner, granted, ...rest } = entry as StoredOwner;
				return [
					pane,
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
