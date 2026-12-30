/**
 * The Workspaces nothing holds, closed ("What holds a Workspace open",
 * `docs/window-and-pages.md`; the rule is `model/unheldWorkspaces.ts`). Read
 * off the model each time what is drawn changes, never at one close path.
 */

import type { WorkspaceSnapshot } from "../../model/appModel.js";
import { limitLength } from "../../model/amounts.js";
import type { Clock } from "../../model/clock.js";
import { ArmedTimers } from "./armedTimers.js";
import type { WorkspaceId } from "../../model/ids.js";
import { reasonOf } from "../../model/failure.js";
import { type Reason, reasonIn } from "../../model/refusal.js";

export const WORKSPACE_CLOSE_DELAY_MS = 60_000;

export type UnheldWorkspace = Pick<WorkspaceSnapshot, "id" | "label">;

export interface UnheldClosePorts {
	/** None closing. */
	readonly unheld: () => readonly UnheldWorkspace[];
	readonly close: (
		workspace: UnheldWorkspace,
	) => Promise<{ readonly problem?: Reason }>;
	/** For the log; `failed`: it did not close, and why, said to the person too. */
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

	observe(): void {
		const ids = new Set(this.ports.unheld().map((one) => one.id));
		for (const id of [...this.#failed])
			if (!ids.has(id)) this.#failed.delete(id);
		this.#armed.keep(new Set([...ids].filter((id) => !this.#failed.has(id))));
	}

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
