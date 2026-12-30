/**
 * Files main opens in a Workspace's Editor, and the `--wait`s on them
 * (`docs/editor.md` "Opening a file from outside").
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { PageWait } from "../pane/pageWaits.js";
import type { EditorOpenWire, EditorOpensWire } from "../../ipc/editor.js";

export class EditorOpens {
	private readonly pending = new Map<WorkspaceId, EditorOpenWire[]>();
	/** The Workspaces whose page has taken its opens and hears new ones. */
	private readonly listening = new Set<WorkspaceId>();
	/** Who waits on each path. */
	private readonly waits = new Map<WorkspaceId, Map<string, PageWait[]>>();

	/** Whether it is to be sent now; else it is held for `take`. */
	open(
		workspaceId: WorkspaceId,
		open: EditorOpenWire,
		wait: PageWait | undefined,
	): boolean {
		if (wait !== undefined) {
			const byPath = this.waits.get(workspaceId) ?? new Map();
			byPath.set(open.path, [...(byPath.get(open.path) ?? []), wait]);
			this.waits.set(workspaceId, byPath);
		}
		if (this.listening.has(workspaceId)) return true;
		this.pending.set(workspaceId, [
			...(this.pending.get(workspaceId) ?? []),
			open,
		]);
		return false;
	}

	take(workspaceId: WorkspaceId): EditorOpensWire {
		const opens = this.pending.get(workspaceId) ?? [];
		this.pending.delete(workspaceId);
		this.listening.add(workspaceId);
		return {
			opens,
			waited: [...(this.waits.get(workspaceId)?.keys() ?? [])],
		};
	}

	closed(workspaceId: WorkspaceId, path: string): readonly PageWait[] {
		const byPath = this.waits.get(workspaceId);
		const markers = byPath?.get(path) ?? [];
		byPath?.delete(path);
		if (byPath?.size === 0) this.waits.delete(workspaceId);
		return markers;
	}

	/**
	 * Discarded to be made again: its waits go on, followed by the page made
	 * again.
	 */
	pageRetired(workspaceId: WorkspaceId): void {
		this.listening.delete(workspaceId);
	}

	pageGone(workspaceId: WorkspaceId): readonly PageWait[] {
		this.listening.delete(workspaceId);
		const markers = [...(this.waits.get(workspaceId)?.values() ?? [])].flat();
		this.waits.delete(workspaceId);
		return markers;
	}
}
