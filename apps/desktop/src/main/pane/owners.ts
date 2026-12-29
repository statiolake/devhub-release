/**
 * Who opened each pane, and whom the person let have one: DevHub's own
 * record (`docs/decisions/layout.md`), kept in the user-data directory so
 * it outlives DevHub restarting while the panes run on. A pane with no
 * record is the person's, and nobody else has used it.
 */

import { pageIdWritten, type PageId } from "../../model/pageId.js";
import type { WorkspaceId } from "../../model/ids.js";
import { isStringList } from "../../model/record.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
	recordForm,
} from "../storage/jsonFile.js";
import { named } from "../../model/cutText.js";
import { type KeptValue, KeptFile } from "../storage/keptFile.js";

/** Whose a pane is, as the record has it. */
export interface PaneOwner {
	readonly workspaceId: WorkspaceId;
	/** `agent:<id>` or `external:<label>`; absent: the person's. */
	readonly owner?: string;
	/** Who else may act there, as the person said. */
	readonly granted?: readonly string[];
	/** Not the person alone has used it (`PaneOwners.usedByOthers`). */
	readonly usedByOthers?: true;
}

/** By pane. */
export type OwnedPanes = Map<PageId, PaneOwner>;

export class PaneOwners {
	constructor(private readonly panes: KeptValue<OwnedPanes>) {}

	owner(pane: PageId): string | undefined {
		return this.panes.value.get(pane)?.owner;
	}

	/** Whether `who` may act in `pane`: it opened it, or was let. */
	allows(pane: PageId, who: string): boolean {
		const entry = this.panes.value.get(pane);
		return entry?.owner === who || (entry?.granted ?? []).includes(who);
	}

	/**
	 * Whether the person let `who` act in `pane` (`pane share`, "this pane"
	 * to a question): what running something there needs, its own pane
	 * included (`PaneRights.mayAct`).
	 */
	granted(pane: PageId, who: string): boolean {
		return (this.panes.value.get(pane)?.granted ?? []).includes(who);
	}

	setOwner(workspaceId: WorkspaceId, pane: PageId, owner: string): void {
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

	grant(workspaceId: WorkspaceId, pane: PageId, who: string): void {
		const entry = this.panes.value.get(pane);
		if ((entry?.granted ?? []).includes(who)) return;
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

/** `pane-owners.json`, at `path`. */
export function paneOwnersFile(path: string): KeptFile<OwnedPanes> {
	return new KeptFile(path, {
		empty: new Map(),
		decode,
		text: (panes) => FORM.text(Object.fromEntries(panes)),
		lost: "どのペーンもマスターのものとして扱います",
		lostSome: "そのペーンはマスターのものとして扱います。",
	});
}

function decode(value: unknown, leaveOut: LeaveOut): OwnedPanes {
	const panes = FORM.body(value) as Record<string, Partial<PaneOwner> | null>;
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
				return [pane, entry as PaneOwner];
			},
		),
	);
}
