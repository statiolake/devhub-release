/**
 * Who opened each pane, and whom the person let have one: DevHub's own
 * record (`docs/decisions/layout.md`), kept in the user-data directory so
 * it outlives DevHub restarting while the panes run on. A pane with no
 * record is the person's, and nobody else has used it.
 */

import { JsonShapeRefused, recordForm } from "../storage/jsonFile.js";
import { type KeptValue, KeptFile } from "../storage/keptFile.js";

/** Whose a pane is, as the record has it. */
export interface PaneOwner {
	readonly workspaceId: string;
	/** `agent:<id>` or `external:<label>`; absent: the person's. */
	readonly owner?: string;
	/** Who else may act there, as the person said. */
	readonly granted?: readonly string[];
	/** Not the person alone has used it (`PaneOwners.usedByOthers`). */
	readonly usedByOthers?: true;
}

/** By pane. */
export type OwnedPanes = Map<string, PaneOwner>;

export class PaneOwners {
	constructor(private readonly panes: KeptValue<OwnedPanes>) {}

	owner(pane: string): string | undefined {
		return this.panes.value.get(pane)?.owner;
	}

	/** Whether `who` may act in `pane`: it opened it, or was let. */
	allows(pane: string, who: string): boolean {
		const entry = this.panes.value.get(pane);
		return entry?.owner === who || (entry?.granted ?? []).includes(who);
	}

	/**
	 * Whether the person let `who` act in `pane` (`pane share`, "this pane"
	 * to a question): what running something there needs, its own pane
	 * included (`PaneRights.mayAct`).
	 */
	granted(pane: string, who: string): boolean {
		return (this.panes.value.get(pane)?.granted ?? []).includes(who);
	}

	setOwner(workspaceId: string, pane: string, owner: string): void {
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
	usedByOthers(pane: string): boolean {
		return this.panes.value.get(pane)?.usedByOthers === true;
	}

	markUsed(workspaceId: string, pane: string): void {
		if (this.usedByOthers(pane)) return;
		this.panes.value.set(pane, {
			...this.panes.value.get(pane),
			workspaceId,
			usedByOthers: true,
		});
		this.panes.changedAtOnce();
	}

	grant(workspaceId: string, pane: string, who: string): void {
		const entry = this.panes.value.get(pane);
		if ((entry?.granted ?? []).includes(who)) return;
		this.panes.value.set(pane, {
			...entry,
			workspaceId,
			granted: [...(entry?.granted ?? []), who],
		});
		this.panes.changedAtOnce();
	}

	forget(pane: string): void {
		if (this.panes.value.delete(pane)) this.panes.changedAtOnce();
	}

	/**
	 * The pages the Workspace's tree holds now, shown or covered
	 * (`PaneLayout.held`): the records of the rest go.
	 */
	keepOnly(workspaceId: string, held: readonly string[]): void {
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
		empty: new Map<string, PaneOwner>(),
		decode,
		text: (panes) => FORM.text(Object.fromEntries(panes)),
		lost: "どのペーンもマスターのものとして扱います",
	});
}

function decode(value: unknown): OwnedPanes {
	const panes = FORM.body(value) as Record<string, Partial<PaneOwner> | null>;
	for (const entry of Object.values(panes))
		if (
			typeof entry?.workspaceId !== "string" ||
			(entry.owner !== undefined && typeof entry.owner !== "string") ||
			(entry.granted !== undefined &&
				(!Array.isArray(entry.granted) ||
					entry.granted.some((one) => typeof one !== "string"))) ||
			(entry.usedByOthers !== undefined && entry.usedByOthers !== true)
		)
			throw new JsonShapeRefused(
				"a pane's record is not a workspace, an owner, who else may act there and whether another used it",
			);
	return new Map(Object.entries(panes as Record<string, PaneOwner>));
}
