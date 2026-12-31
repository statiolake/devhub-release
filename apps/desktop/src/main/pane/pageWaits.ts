/**
 * The `devhub` commands waiting on a page (`docs/panes.md`, "A stack: a
 * page over a pane's").
 *
 * Kept for this run of DevHub only: a command that waits notices a DevHub that
 * went away and ends by itself.
 */

import { type PageId, type WorkspaceId } from "../../model/ids.js";
import {
	allPanes,
	pagesHeld,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import { runtimeById } from "../runtime/registry.js";
import type { MachineId } from "../../model/machineId.js";

/**
 * The marker the command watches, on the machine it runs on: that its request
 * came from, whatever Workspace the file opens in, and two machines may use one
 * path.
 */
export interface PageWait {
	readonly marker: string;
	readonly machine: MachineId;
}

/** The command ends as its marker goes. */
export async function endWait({ marker, machine }: PageWait): Promise<void> {
	await runtimeById(machine).removeTree(marker);
}

export class PageWaits {
	private readonly waits = new Map<WorkspaceId, Map<PageId, PageWait[]>>();

	wait(workspaceId: WorkspaceId, pageId: PageId, wait: PageWait): void {
		const byPage = this.waits.get(workspaceId) ?? new Map<PageId, PageWait[]>();
		byPage.set(pageId, [...(byPage.get(pageId) ?? []), wait]);
		this.waits.set(workspaceId, byPage);
	}

	/**
	 * The Workspace's tree is now `layout`: the waits on pages no pane of it
	 * holds, each answered once.
	 */
	changed(
		workspaceId: WorkspaceId,
		layout: WorkspaceLayout | undefined,
	): readonly PageWait[] {
		const byPage = this.waits.get(workspaceId);
		if (byPage === undefined) return [];
		const held = new Set(allPanes(layout).flatMap(pagesHeld));
		const over: PageWait[] = [];
		for (const [pageId, waits] of [...byPage]) {
			if (held.has(pageId)) continue;
			byPage.delete(pageId);
			over.push(...waits);
		}
		if (byPage.size === 0) this.waits.delete(workspaceId);
		return over;
	}
}
