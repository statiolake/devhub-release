/**
 * What holds a Workspace open, and the Workspaces nothing holds, closed
 * (`docs/window-and-pages.md`, "What holds a Workspace open").
 *
 * A Workspace stays open while one of these holds it:
 *
 * - it is Scratch, or the Orchestrator row's own Workspace: always;
 * - the person opened it (`pinned`): until the person closes it;
 * - the orchestrator holds it (`managed`): until its work is done, when
 *   the done sweep closes it or leaves it to the person
 *   (`main/orchestrator/autoClose.ts`);
 * - an agent is in it.
 *
 * Nothing else holds one: its terminals, its Editor and the buffers it
 * keeps over a restart, its browser tabs (shown or kept), its right area
 * and the window's region instances for it, comments and pins decorate a
 * Workspace and go with it. A Workspace held by none of these exists only
 * for the agents that were in it — one DevHub opened for a session resumed
 * by `devhub --tell agent resume`, or one the done sweep took off the
 * orchestrator's side (`release`) for the person's agents in it — and it
 * is drawn nowhere once they have gone (`sidebarWorkspaces`). It is closed
 * once it has stayed so for `UNHELD_CLOSE_DELAY_MS` (read again then: an
 * agent being started in it keeps it), its folder kept, as a worktree
 * always is unless someone asks for it to be removed; running terminals
 * end with it. Unsaved Editor buffers are not discarded: that close is
 * refused, said, and not tried again while it stays unheld.
 *
 * The rule is read off the projection each time it changes
 * (`AppController.projectionChanged`), never at one close path, so every
 * way the last agent goes (stopped by the person, by the orchestrator, by
 * a crash, closed from a report) reaches it.
 */

import { describeFailure } from "../../model/describeFailure.js";

export const UNHELD_CLOSE_DELAY_MS = 60_000;

/** A Workspace as the rule reads it. */
export interface HeldWorkspace {
	readonly id: string;
	readonly label: string;
	readonly pinned?: boolean | undefined;
	readonly managed?: boolean | undefined;
	readonly agents: readonly unknown[];
}

/** The Workspaces nothing holds open now, in the order given. */
export function unheldWorkspaces<W extends HeldWorkspace>(snapshot: {
	readonly workspaces: readonly W[];
	readonly scratchWorkspaceId: string;
	readonly orchestratorWorkspaceId?: string | undefined;
}): readonly W[] {
	return snapshot.workspaces.filter(
		(workspace) =>
			workspace.id !== snapshot.scratchWorkspaceId &&
			workspace.id !== snapshot.orchestratorWorkspaceId &&
			workspace.pinned !== true &&
			workspace.managed !== true &&
			workspace.agents.length === 0,
	);
}

export interface UnheldClosePorts {
	/** The Workspaces nothing holds now (`unheldWorkspaces`), none closing. */
	readonly unheld: () => readonly Pick<HeldWorkspace, "id" | "label">[];
	/** Close it, its folder kept; a refusal says why. */
	readonly close: (
		workspace: Pick<HeldWorkspace, "id" | "label">,
	) => Promise<{ readonly problem?: string }>;
	/** A line for the log; `failed`: it is said to the person too. */
	readonly note: (line: string, failed: boolean) => void;
	readonly setTimer: (ms: number, run: () => void) => { cancel(): void };
}

export class UnheldCloser {
	readonly #pending = new Map<string, { cancel(): void }>();
	/** Tried and refused: not tried again while it stays unheld. */
	readonly #failed = new Set<string>();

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
	async #closeIfStill(id: string): Promise<void> {
		const workspace = this.ports.unheld().find((one) => one.id === id);
		if (workspace === undefined) {
			this.observe();
			return;
		}
		const closed = await this.ports
			.close(workspace)
			.catch((error: unknown): { problem?: string } => ({
				problem: describeFailure(error),
			}));
		if (closed.problem === undefined)
			this.ports.note(
				`[workspace.unheld_closed] ${workspace.label}: エージェントがいなくなって ${String(this.delayMs / 1000)} 秒、どこからも保持されていないので閉じた`,
				false,
			);
		else {
			this.#failed.add(id);
			this.ports.note(
				`[workspace.unheld_close_failed] ${workspace.label}: エージェントがいなくなったが閉じられなかった: ${closed.problem}`,
				true,
			);
		}
		this.observe();
	}
}
