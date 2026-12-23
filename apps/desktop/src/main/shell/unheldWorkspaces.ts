/**
 * What holds a Workspace open, and the Workspaces nothing holds, closed
 * (`docs/window-and-pages.md`, "What holds a Workspace open").
 *
 * The rule (the person: 「人側のサイドバーに表示されているなら残し、もうされて
 * ないなら閉じる」): once the last agent in a Workspace has gone, it stays if
 * it is among the person's rows of the Sidebar, and is closed if it is not.
 * Whether it is among them is the Sidebar's own fact
 * (`sidebarWorkspaces(...).rows`: the person opened it, `pinned`, or an
 * agent of theirs is in it), read here, never restated. So a Workspace
 * stays open while one of these holds it:
 *
 * - it is Scratch, or the Orchestrator row's own Workspace: always;
 * - it is among the person's rows: until the person closes it;
 * - an agent is in it.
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
 * `UNHELD_CLOSE_DELAY_MS` (read again then: an agent being started in it
 * keeps it), its folder kept, as a worktree always is unless someone asks
 * for it to be removed. A close refused is said, and not tried again while
 * it stays unheld.
 *
 * The rule is read off the projection each time it changes
 * (`AppController.projectionChanged`), never at one close path, so every
 * way the last agent goes (stopped by the person, by the orchestrator, by
 * a crash, closed from a report) and every way a Workspace leaves the
 * person's rows (the person's close of one the orchestrator holds too,
 * which only unpins it) reaches it.
 */

import type { WorkspaceSnapshot } from "../../model/appModel.js";
import type { WorkspaceId } from "../../model/ids.js";
import {
	sidebarWorkspaces,
	type SidedAgent,
	type SidedWorkspace,
} from "../../model/sidebarOrder.js";
import { reasonOf } from "../../model/failure.js";
import { type Reason, reasonIn } from "../../model/refusal.js";

export const UNHELD_CLOSE_DELAY_MS = 60_000;

/** Of a Workspace's snapshot, what the rule reads: what the Sidebar draws it by. */
export interface HeldWorkspace
	extends SidedWorkspace,
		Pick<WorkspaceSnapshot, "label"> {
	readonly agents: readonly SidedAgent[];
}

/** The Workspaces nothing holds open now, in the order given. */
export function unheldWorkspaces<W extends HeldWorkspace>(snapshot: {
	readonly workspaces: readonly W[];
	readonly scratchWorkspaceId: string;
	readonly orchestratorWorkspaceId?: string | undefined;
}): readonly W[] {
	const sides = sidebarWorkspaces(snapshot);
	const held = new Set<W>([sides.scratch, ...sides.rows]);
	if (sides.orchestrator !== undefined) held.add(sides.orchestrator);
	return snapshot.workspaces.filter(
		(workspace) => !held.has(workspace) && workspace.agents.length === 0,
	);
}

export interface UnheldClosePorts {
	/** The Workspaces nothing holds now (`unheldWorkspaces`), none closing. */
	readonly unheld: () => readonly Pick<HeldWorkspace, "id" | "label">[];
	/** Close it, its folder kept; a refusal says why. */
	readonly close: (
		workspace: Pick<HeldWorkspace, "id" | "label">,
	) => Promise<{ readonly problem?: Reason }>;
	/** A line for the log; `failed`: it did not close, and why, said to the person too. */
	readonly note: (line: string, failed?: Reason) => void;
	readonly setTimer: (ms: number, run: () => void) => { cancel(): void };
}

export class UnheldCloser {
	readonly #pending = new Map<WorkspaceId, { cancel(): void }>();
	/** Tried and refused: not tried again while it stays unheld. */
	readonly #failed = new Set<WorkspaceId>();

	constructor(
		private readonly ports: UnheldClosePorts,
		private readonly delayMs = UNHELD_CLOSE_DELAY_MS,
	) {}

	/** Read again: each unheld Workspace armed, every other disarmed. */
	observe(): void {
		const ids = new Set(this.ports.unheld().map((one) => one.id));
		for (const id of [...this.#failed])
			if (!ids.has(id)) this.#failed.delete(id);
		for (const [id, timer] of this.#pending)
			if (!ids.has(id)) {
				timer.cancel();
				this.#pending.delete(id);
			}
		for (const id of ids)
			if (!this.#pending.has(id) && !this.#failed.has(id))
				this.#pending.set(
					id,
					this.ports.setTimer(this.delayMs, () => {
						this.#pending.delete(id);
						void this.#closeIfStill(id);
					}),
				);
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
				`[workspace.unheld_closed] ${workspace.label}: エージェントがいなくなって ${String(this.delayMs / 1000)} 秒、人のサイドバーにないので閉じた`,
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
