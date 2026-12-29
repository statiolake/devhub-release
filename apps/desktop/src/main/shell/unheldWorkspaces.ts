/**
 * The Workspaces nothing holds, closed. What holds one is the model's rule
 * (`model/unheldWorkspaces.ts`): once the last agent in a Workspace has gone,
 * it stays if it is among the person's rows of the Sidebar, and is closed if
 * it is not.
 *
 * Being the orchestrator's (`managed`) does not hold it: drawn only under
 * the Orchestrator row, it is closed like any other once its last agent has
 * gone, an open task whose stopped member ran there included (its resume
 * opens the folder again). One whose work is done is the done sweep's
 * (`main/orchestrator/autoClose.ts`), which closes it its own way (a
 * worktree made for that work removed) — the very last step differs, the rule does not; this
 * sweep leaves those to it (`FinishedWork.unheldCloser`).
 *
 * What of the person's stands in it is waited for: text not saved in its
 * Editor, or a program running in a terminal they opened
 * (`FinishedWork.personsStands`). Saved, dropped or ended, it is closed a
 * minute later.
 *
 * Nothing else holds one: its terminals at their prompt or an Agent's, its
 * Editor and the buffers it keeps over a restart, its browser tabs (shown or kept), its page host
 * and the window's region instances for it, comments and pins decorate a
 * Workspace and go with it. It is closed once it has stayed unheld for
 * `WORKSPACE_CLOSE_DELAY_MS` (read again then: an agent being started in it
 * keeps it), its folder kept, as a worktree always is unless someone asks
 * for it to be removed. A close refused is said, and not tried again while
 * it stays unheld.
 *
 * The rule is read off the model each time what is drawn changes
 * (`AppController.projectionChanged`), never at one close path, so every
 * way the last agent goes (stopped by the person, by the orchestrator, by
 * a crash, closed from a report) and every way a Workspace leaves the
 * person's rows (the person's close of one the orchestrator holds too,
 * which only unpins it) reaches it.
 */

import type { WorkspaceSnapshot } from "../../model/appModel.js";
import { limitLength } from "../../model/amounts.js";
import type { Clock } from "../../model/clock.js";
import { ArmedTimers } from "./armedTimers.js";
import type { WorkspaceId } from "../../model/ids.js";
import { reasonOf } from "../../model/failure.js";
import { type Reason, reasonIn } from "../../model/refusal.js";

/**
 * How long a Workspace whose reason to be open has gone stays so before
 * DevHub closes it, whichever of its closers does (this one, or the done
 * sweep of `main/orchestrator/autoClose.ts`).
 */
export const WORKSPACE_CLOSE_DELAY_MS = 60_000;

/** One to close, by what a line calls it. */
export type UnheldWorkspace = Pick<WorkspaceSnapshot, "id" | "label">;

export interface UnheldClosePorts {
	/** The Workspaces nothing holds now (`unheldWorkspaces`), none closing. */
	readonly unheld: () => readonly UnheldWorkspace[];
	/** Close it, its folder kept; a refusal says why. */
	readonly close: (
		workspace: UnheldWorkspace,
	) => Promise<{ readonly problem?: Reason }>;
	/** A line for the log; `failed`: it did not close, and why, said to the person too. */
	readonly note: (line: string, failed?: Reason) => void;
	readonly after: Clock["after"];
}

export class UnheldCloser {
	readonly #armed: ArmedTimers<WorkspaceId>;
	/** Tried and refused: not tried again while it stays unheld. */
	readonly #failed = new Set<WorkspaceId>();

	constructor(
		private readonly ports: UnheldClosePorts,
		private readonly delayMs = WORKSPACE_CLOSE_DELAY_MS,
	) {
		this.#armed = new ArmedTimers(
			(run) => this.ports.after(this.delayMs, run),
			(id) => void this.#closeIfStill(id),
		);
	}

	/** Read again: each unheld Workspace armed, every other disarmed. */
	observe(): void {
		const ids = new Set(this.ports.unheld().map((one) => one.id));
		for (const id of [...this.#failed])
			if (!ids.has(id)) this.#failed.delete(id);
		this.#armed.keep(new Set([...ids].filter((id) => !this.#failed.has(id))));
	}

	/** At the end of the delay: still unheld, closed. */
	async #closeIfStill(id: WorkspaceId): Promise<void> {
		const workspace = this.ports.unheld().find((one) => one.id === id);
		if (workspace === undefined) {
			this.observe();
			return;
		}
		const closed = await this.ports
			.close(workspace)
			.catch((error: unknown): { problem?: Reason } => ({
				problem: reasonOf(error),
			}));
		if (closed.problem === undefined)
			this.ports.note(
				`[workspace.unheld_closed] ${workspace.label}: エージェントがいなくなって ${limitLength(this.delayMs)}、人のサイドバーにないので閉じた`,
			);
		else {
			this.#failed.add(id);
			this.ports.note(
				`[workspace.unheld_close_failed] ${workspace.label}: エージェントがいなくなり人のサイドバーにもないが閉じられなかった: ${closed.problem.message}`,
				reasonIn(closed.problem, (why) => `${workspace.label}: ${why}`),
			);
		}
		this.observe();
	}
}
