/**
 * The `devhub` commands waiting on a pane (`docs/decisions/layout.md`,
 * "A pane holds a stack"): `devhub <file>` typed in a terminal opens an
 * Editor window over that terminal and waits, as an editor run in a
 * terminal does, until the window's pane is gone from its Workspace's
 * tree — closed (`:q`, `:wq`), its pane closed, its Workspace's layout
 * lost. Then the marker the command watches is to be removed.
 *
 * Kept for this run of DevHub only: a command that waits notices a DevHub
 * that went away and ends by itself.
 */

import type { PageId } from "../../model/pageId.js";
import { machineId } from "../../model/machineId.js";
import { allPanes, type WorkspaceLayout } from "../../model/layoutShape.js";
import { runtimeById } from "../runtime/registry.js";
import type { MachineId } from "../../model/machineId.js";

/**
 * A command that waits: the marker it watches, on the machine it runs on.
 * That machine is the one its request came from, whatever Workspace the file
 * opens in, and two machines may use one path.
 */
export interface PaneWait {
	readonly marker: string;
	readonly machine: MachineId;
}

/** Tell the command its wait is over: the marker is removed, where it waits. */
export async function endWait({ marker, machine }: PaneWait): Promise<void> {
	await runtimeById(machineId(machine)).removeTree(marker);
}

export class PaneWaits {
	/** Each Workspace's waited panes: pane → who waits on it. */
	private readonly waits = new Map<string, Map<PageId, PaneWait[]>>();

	/** A command waits on `pane` of `workspaceId`. */
	wait(workspaceId: string, pane: PageId, wait: PaneWait): void {
		const byPane = this.waits.get(workspaceId) ?? new Map<PageId, PaneWait[]>();
		byPane.set(pane, [...(byPane.get(pane) ?? []), wait]);
		this.waits.set(workspaceId, byPane);
	}

	/**
	 * The Workspace's tree is now `layout` (undefined: it has none): the
	 * waits on panes it no longer shows, each answered once.
	 */
	changed(
		workspaceId: string,
		layout: WorkspaceLayout | undefined,
	): readonly PaneWait[] {
		const byPane = this.waits.get(workspaceId);
		if (byPane === undefined) return [];
		const shown = new Set(
			layout === undefined ? [] : allPanes(layout).map((one) => one.id),
		);
		const over: PaneWait[] = [];
		for (const [pane, waits] of [...byPane]) {
			if (shown.has(pane)) continue;
			byPane.delete(pane);
			over.push(...waits);
		}
		if (byPane.size === 0) this.waits.delete(workspaceId);
		return over;
	}
}
