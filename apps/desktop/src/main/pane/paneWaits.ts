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

import { leaves, type WorkspaceLayout } from "../../model/layoutTree.js";

/** A marker to remove, on the machine it was made on. */
export interface PaneWait {
	readonly marker: string;
	readonly machine: string;
}

export class PaneWaits {
	/** Each Workspace's waited panes: pane → who waits on it. */
	private readonly waits = new Map<string, Map<string, PaneWait[]>>();

	/** A command waits on `pane` of `workspaceId`. */
	wait(workspaceId: string, pane: string, wait: PaneWait): void {
		const byPane = this.waits.get(workspaceId) ?? new Map<string, PaneWait[]>();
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
			layout === undefined ? [] : leaves(layout).map((one) => one.id),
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
