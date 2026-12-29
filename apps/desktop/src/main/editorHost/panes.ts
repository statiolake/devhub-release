/**
 * The Workspace's tree and an Editor page's windows (`docs/decisions/layout.md`,
 * step 4): a window is the page of a pane, owned by it. The tree makes
 * one through its page (`open`) and ends one through it (`close`); the page
 * says its windows (`report`), with what each is called and whether its
 * close would lose something.
 *
 * - **Held until the page listens.** The make that shows a Workspace's
 *   first window is what has its page made, so the ask comes before the
 *   page is ready. Asks are held for the Workspace until the page takes
 *   them (`take`); from then on each is sent at once.
 * - **Answered or failed, never lost.** Each ask waits for its answer. A
 *   page discarded to be made again (`pageRetired`) is asked again by the
 *   one made; a page that goes for good (`pageGone`) fails what it held,
 *   saying so.
 * - **The last word stands.** What a page last said of its windows stays
 *   the Workspace's while no page lives: a page is discarded only once it
 *   has sent everything, so nothing changes meanwhile.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { EditorWindow } from "../../model/editorSession.js";
import type {
	EditorPaneAnswerWire,
	EditorPaneAskWire,
	PlaceAsk,
} from "../../ipc/editor.js";

interface Waiting {
	readonly workspaceId: WorkspaceId;
	readonly ask: EditorPaneAskWire;
	readonly answered: (answer: EditorPaneAnswerWire) => void;
	readonly failed: (failure: Error) => void;
}

export class EditorPanes {
	private nextId = 1;
	/** Every ask not answered yet, by its id. */
	private readonly waiting = new Map<number, Waiting>();
	/** The Workspaces whose page has taken its asks and hears new ones. */
	private readonly listening = new Set<WorkspaceId>();
	/** What each Workspace's page last said of its windows. */
	private readonly reported = new Map<WorkspaceId, readonly EditorWindow[]>();

	constructor(
		private readonly send: (
			workspaceId: WorkspaceId,
			ask: EditorPaneAskWire,
		) => void,
	) {}

	/** Ask `workspaceId`'s page; settles with its answer. */
	ask(workspaceId: WorkspaceId, body: PlaceAsk): Promise<EditorPaneAnswerWire> {
		const ask: EditorPaneAskWire = { ...body, id: this.nextId++ };
		return new Promise((answered, failed) => {
			this.waiting.set(ask.id, { workspaceId, ask, answered, failed });
			if (this.listening.has(workspaceId)) this.send(workspaceId, ask);
		});
	}

	/** Whether an ask of `workspaceId`'s waits for its page. */
	asking(workspaceId: WorkspaceId): boolean {
		for (const one of this.waiting.values())
			if (one.workspaceId === workspaceId) return true;
		return false;
	}

	/** The page is ready: every ask it has not answered. From now on it listens. */
	take(workspaceId: WorkspaceId): readonly EditorPaneAskWire[] {
		this.listening.add(workspaceId);
		return [...this.waiting.values()]
			.filter((one) => one.workspaceId === workspaceId)
			.map((one) => one.ask);
	}

	/** The page answered ask `id`. An answer to no ask is the page's fault, said. */
	answer(
		workspaceId: WorkspaceId,
		id: number,
		answer: EditorPaneAnswerWire,
	): void {
		const one = this.waiting.get(id);
		if (one === undefined || one.workspaceId !== workspaceId)
			throw new Error(
				`the Editor answered pane ask ${String(id)}, which it was not asked`,
			);
		this.waiting.delete(id);
		one.answered(answer);
	}

	report(workspaceId: WorkspaceId, windows: readonly EditorWindow[]): void {
		this.reported.set(workspaceId, windows);
	}

	/** What `workspaceId`'s page last said of its windows; undefined when none has. */
	windows(workspaceId: WorkspaceId): readonly EditorWindow[] | undefined {
		return this.reported.get(workspaceId);
	}

	/** Discarded to be made again: the page made again is asked what this one was not answered. */
	pageRetired(workspaceId: WorkspaceId): void {
		this.listening.delete(workspaceId);
	}

	/** The page went for good (its Workspace closed): what it held fails, and its word goes. */
	pageGone(workspaceId: WorkspaceId): void {
		this.listening.delete(workspaceId);
		this.reported.delete(workspaceId);
		for (const [id, one] of [...this.waiting]) {
			if (one.workspaceId !== workspaceId) continue;
			this.waiting.delete(id);
			one.failed(
				new Error("the Editor page went before it answered about its windows"),
			);
		}
	}
}
