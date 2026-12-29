/**
 * Files main opens in a Workspace's Editor (`docs/editor.md` "Opening a file
 * from outside"): `devhub <file>`, the Review tab's エディタで開く, a
 * conversation's file link, the Orchestrator's escalations. Main never edits
 * the page's session; it hands the page an open and the page carries it out
 * with the session's `openPath`.
 *
 * - **Held until the page listens.** The open that shows a Workspace's
 *   エディタ tab for the first time is what creates its page, so it arrives
 *   before the page has a session. Each open is kept for its Workspace until
 *   the page takes them (`take`, once it has its controller); from then on
 *   an open is sent to it at once.
 * - **`--wait`.** An open with a wait marker is followed until the page says
 *   its file is closed — no window shows its buffer any more, or the buffer
 *   was unloaded or wiped (`:q`, `:wq`, `:x`, `ZZ`, `:bd`). Then the marker
 *   is removed on the machine that waits and the waiting `devhub` returns.
 *   A page that goes (its Workspace closed, its view ended) ends every wait
 *   it held: nothing waits on an editor that is not there.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { PaneWait } from "../pane/paneWaits.js";
import type { EditorOpenWire, EditorOpensWire } from "../../ipc/editor.js";

export class EditorOpens {
	/** Opens not taken yet, by Workspace. */
	private readonly pending = new Map<WorkspaceId, EditorOpenWire[]>();
	/** The Workspaces whose page has taken its opens and hears new ones. */
	private readonly listening = new Set<WorkspaceId>();
	/** Each Workspace's waited files: path → who waits on it. */
	private readonly waits = new Map<WorkspaceId, Map<string, PaneWait[]>>();

	/**
	 * An open for `workspaceId`'s page. Answers whether it is to be sent now
	 * (the page listens); otherwise it is held for `take`.
	 */
	open(
		workspaceId: WorkspaceId,
		open: EditorOpenWire,
		wait: PaneWait | undefined,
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

	/**
	 * The page is ready: every held open, and every file still waited on
	 * (a page loaded again follows them anew). From now on it listens.
	 */
	take(workspaceId: WorkspaceId): EditorOpensWire {
		const opens = this.pending.get(workspaceId) ?? [];
		this.pending.delete(workspaceId);
		this.listening.add(workspaceId);
		return {
			opens,
			waited: [...(this.waits.get(workspaceId)?.keys() ?? [])],
		};
	}

	/** The page says a waited file is closed: who waited for it. */
	closed(workspaceId: WorkspaceId, path: string): readonly PaneWait[] {
		const byPath = this.waits.get(workspaceId);
		const markers = byPath?.get(path) ?? [];
		byPath?.delete(path);
		if (byPath?.size === 0) this.waits.delete(workspaceId);
		return markers;
	}

	/**
	 * The page was discarded to be made again when its Workspace is shown
	 * (`main/shell/livePages.ts`): opens are held for it again, and its
	 * waits go on — the page made again follows them (`take`).
	 */
	pageRetired(workspaceId: WorkspaceId): void {
		this.listening.delete(workspaceId);
	}

	/** The page went: it hears nothing more, and every marker it held is to be removed. */
	pageGone(workspaceId: WorkspaceId): readonly PaneWait[] {
		this.listening.delete(workspaceId);
		const markers = [...(this.waits.get(workspaceId)?.values() ?? [])].flat();
		this.waits.delete(workspaceId);
		return markers;
	}
}
