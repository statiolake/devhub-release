/**
 * Who opened each pane, and whom the person let have one: DevHub's own
 * record (`docs/decisions/layout.md`), kept in the user-data directory so
 * it outlives DevHub restarting while the panes run on. A pane with no
 * record is the person's.
 */

import { JsonShapeRefused } from "../storage/jsonFile.js";

export interface OwnersFile {
	readonly version: 1;
	readonly panes: Readonly<
		Record<
			string,
			{
				readonly workspaceId: string;
				/** `agent:<id>` or `external:<label>`; absent: the person's. */
				readonly owner?: string;
				/** Who else may act there, as the person said. */
				readonly granted?: readonly string[];
			}
		>
	>;
}

export interface OwnersStore {
	read(): OwnersFile | undefined;
	write(file: OwnersFile): void;
}

type Entry = OwnersFile["panes"][string];

export class PaneOwners {
	private readonly panes = new Map<string, Entry>();

	constructor(private readonly store?: OwnersStore) {
		for (const [id, entry] of Object.entries(store?.read()?.panes ?? {}))
			this.panes.set(id, entry);
	}

	owner(pane: string): string | undefined {
		return this.panes.get(pane)?.owner;
	}

	/** Whether `who` may act in `pane`: it opened it, or was let. */
	allows(pane: string, who: string): boolean {
		const entry = this.panes.get(pane);
		return entry?.owner === who || (entry?.granted ?? []).includes(who);
	}

	/**
	 * Whether the person let `who` act in `pane` (`pane share`, "this pane"
	 * to a question): what running something there needs, its own pane
	 * included (`PaneService.mayAct`).
	 */
	granted(pane: string, who: string): boolean {
		return (this.panes.get(pane)?.granted ?? []).includes(who);
	}

	setOwner(workspaceId: string, pane: string, owner: string): void {
		this.panes.set(pane, { workspaceId, owner });
		this.save();
	}

	grant(workspaceId: string, pane: string, who: string): void {
		const entry = this.panes.get(pane);
		if ((entry?.granted ?? []).includes(who)) return;
		this.panes.set(pane, {
			workspaceId,
			...(entry?.owner === undefined ? {} : { owner: entry.owner }),
			granted: [...(entry?.granted ?? []), who],
		});
		this.save();
	}

	forget(pane: string): void {
		if (this.panes.delete(pane)) this.save();
	}

	/** The Workspace's panes now: the records of the rest go. */
	keepOnly(workspaceId: string, live: readonly string[]): void {
		const keep = new Set(live);
		let changed = false;
		for (const [id, entry] of this.panes)
			if (entry.workspaceId === workspaceId && !keep.has(id)) {
				this.panes.delete(id);
				changed = true;
			}
		if (changed) this.save();
	}

	private save(): void {
		this.store?.write({ version: 1, panes: Object.fromEntries(this.panes) });
	}
}

export const NO_OWNERS: OwnersFile = { version: 1, panes: {} };

/** `pane-owners.json`, read; throws `JsonShapeRefused` on anything else. */
export function decodeOwnersFile(value: unknown): OwnersFile {
	const record = value as Partial<OwnersFile> | null;
	if (
		typeof record !== "object" ||
		record === null ||
		record.version !== 1 ||
		typeof record.panes !== "object" ||
		record.panes === null
	)
		throw new JsonShapeRefused(
			"it is not DevHub's record of who opened which pane",
		);
	for (const entry of Object.values(record.panes))
		if (
			typeof entry?.workspaceId !== "string" ||
			(entry.owner !== undefined && typeof entry.owner !== "string") ||
			(entry.granted !== undefined &&
				(!Array.isArray(entry.granted) ||
					entry.granted.some((one) => typeof one !== "string")))
		)
			throw new JsonShapeRefused(
				"a pane's record is not a workspace, an owner and who else may act there",
			);
	return record as OwnersFile;
}
