/**
 * What the layout tree asks an Editor page about its windows (`PlaceAsk`), held
 * and sent as the opens are (`opens.ts`). Each ask is answered, or fails with
 * the page: one that a discarded page did not answer is asked of the page made
 * again.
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
	private readonly waiting = new Map<number, Waiting>();
	private readonly listening = new Set<WorkspaceId>();
	/**
	 * As its page last said them, which stands while none lives: a page is
	 * discarded only once it has sent everything.
	 */
	private readonly reported = new Map<WorkspaceId, readonly EditorWindow[]>();

	constructor(
		private readonly send: (
			workspaceId: WorkspaceId,
			ask: EditorPaneAskWire,
		) => void,
	) {}

	ask(workspaceId: WorkspaceId, body: PlaceAsk): Promise<EditorPaneAnswerWire> {
		const ask: EditorPaneAskWire = { ...body, id: this.nextId++ };
		return new Promise((answered, failed) => {
			this.waiting.set(ask.id, { workspaceId, ask, answered, failed });
			if (this.listening.has(workspaceId)) this.send(workspaceId, ask);
		});
	}

	asking(workspaceId: WorkspaceId): boolean {
		for (const one of this.waiting.values())
			if (one.workspaceId === workspaceId) return true;
		return false;
	}

	take(workspaceId: WorkspaceId): readonly EditorPaneAskWire[] {
		this.listening.add(workspaceId);
		return [...this.waiting.values()]
			.filter((one) => one.workspaceId === workspaceId)
			.map((one) => one.ask);
	}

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

	windows(workspaceId: WorkspaceId): readonly EditorWindow[] | undefined {
		return this.reported.get(workspaceId);
	}

	pageRetired(workspaceId: WorkspaceId): void {
		this.listening.delete(workspaceId);
	}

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
