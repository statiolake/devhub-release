/**
 * The orchestrator's Workspaces whose work is done, put away (the person:
 * 「完了タスクは消して … ずっとのこっているので、消そう」). There is no 完了
 * lane: a managed Workspace that nothing about is open
 * (`doneWork.ts`) is closed by DevHub once it has stayed done for
 * `WORKSPACE_CLOSE_DELAY_MS` (the orchestrator may be about to start its
 * follow-up).
 *
 * Its folder goes with it only where it is a worktree DevHub made for the
 * orchestrator's side and a task's agent ran there (`FinishedWork`): what is in
 * such a one does not keep it (the person: 「未コミットの変更が
 * あるといってもオーケストレーターやエージェントが作ったものなのでいらん
 * はず。サイドバーに出てないやつは削除して閉じよう」). Uncommitted and
 * untracked files are the agents' leftovers and are discarded — the log
 * says which — and unpushed commits stay on the branch, which removing a
 * worktree keeps. Any other folder is kept, and the person is told where it
 * is: what is in it may be theirs.
 *
 * What keeps the Workspace open: an agent in it at work, starting or
 * awaiting an answer (it is not done for long); text typed in its Editor and
 * not saved, which is the person's whoever made the folder (an Agent writes
 * files, never a buffer), so a close asks about it and none is made by the
 * clock until it is saved or dropped; a program running in a terminal the
 * person opened, theirs in the same way (a shell at its prompt loses nothing,
 * and what an Agent opened ends with its work); or its being among the person's rows
 * too — the person opened it (`pinned`) or their own agents
 * are in it (「人側のサイドバーに表示されているなら残し」). Such a one is never
 * closed here: with no managed agent left it leaves the orchestrator's side
 * and stays the person's (`main/shell/unheldWorkspaces.ts` closes it, its
 * folder kept, once it is on neither side and its last agent has gone).
 * Those stay in 待機 marked 要整理, with the reason (`tidyReason`).
 */

import { firstOf } from "../../model/cutText.js";
import { sameMap } from "../../model/sameMap.js";
import { countedWords, limitLength } from "../../model/amounts.js";
import type { WorkspaceId } from "../../model/ids.js";
import { ArmedTimers } from "../shell/armedTimers.js";
import { WORKSPACE_CLOSE_DELAY_MS } from "../shell/unheldWorkspaces.js";
import {
	onPersonsSide,
	tidyReason,
	type DoneWorkspace,
} from "../../model/doneWorkspace.js";
import { reasonOf } from "../../model/failure.js";
import type { Clock } from "../../model/clock.js";
import { UNCOMMITTED, UNPUSHED } from "../../model/closeInspection.js";
import type { Reason } from "../../model/refusal.js";
import type { BoardWire } from "./boardWire.js";

/** What a close came to. */
export interface AutoClosed {
	/** Why it did not close; undefined: it closed. */
	readonly problem?: Reason;
	/** The uncommitted and untracked paths discarded with the worktree. */
	readonly discarded?: readonly string[];
	/** Its folder, when it was kept. */
	readonly kept?: string;
}

export interface AutoClosePorts {
	/** The managed Workspaces in the done state now. */
	readonly done: () => readonly DoneWorkspace[];
	/** Close it, its worktree removed with whatever is in it, or its folder kept. */
	readonly close: (workspace: DoneWorkspace) => Promise<AutoClosed>;
	/** Off the orchestrator's side (a mixed one with no managed agent left). */
	readonly release: (workspace: DoneWorkspace) => void;
	/** The reasons changed: 要整理 on its row. */
	readonly reasons: BoardWire["setTidy"];
	/** A line for `orchestrator events`. */
	readonly note: (line: string, event: Record<string, unknown>) => void;
	readonly after: Clock["after"];
}

/** The log line of a close: what went, and what stays on the branch. */
export function autoCloseLogLine(
	workspace: DoneWorkspace,
	closed: AutoClosed,
	delayMs = WORKSPACE_CLOSE_DELAY_MS,
): string {
	if (closed.problem !== undefined)
		return `[workspace.auto_close_failed] ${workspace.label}: 完了したが閉じられなかった: ${closed.problem.message}`;
	const parts = [
		`[workspace.auto_closed] ${workspace.label}: 完了して ${limitLength(delayMs)}、閉じた`,
	];
	const gone = closed.discarded ?? [];
	if (gone.length > 0)
		parts.push(
			`${countedWords(UNCOMMITTED, gone.length)}を破棄 (${firstOf(gone)})`,
		);
	if (closed.kept !== undefined) parts.push(`フォルダ ${closed.kept} は残した`);
	const tree = workspace.worktree;
	if (tree?.ahead)
		parts.push(
			`ブランチ ${tree.branch ?? "?"} に ${countedWords(UNPUSHED, tree.ahead)} (ブランチは残る)`,
		);
	return parts.join("; ");
}

export class AutoCloser {
	readonly #armed: ArmedTimers<WorkspaceId>;
	readonly #released = new Set<WorkspaceId>();
	/** Tried and refused: not tried again while it stays done. */
	readonly #failed = new Map<WorkspaceId, string>();
	#reasons: ReadonlyMap<WorkspaceId, string> = new Map();

	constructor(
		private readonly ports: AutoClosePorts,
		private readonly delayMs = WORKSPACE_CLOSE_DELAY_MS,
	) {
		this.#armed = new ArmedTimers(
			(run) => this.ports.after(this.delayMs, run),
			(id) => void this.#closeIfStill(id),
		);
	}

	/** The done Workspaces read again: each closable one armed, the rest said why. */
	observe(): void {
		const done = this.ports.done();
		const ids = new Set<WorkspaceId>(done.map((one) => one.id));
		for (const id of [...this.#failed.keys()])
			if (!ids.has(id)) this.#failed.delete(id);
		for (const id of [...this.#released])
			if (!ids.has(id)) this.#released.delete(id);
		const closable = new Set<WorkspaceId>();
		const reasons = new Map<WorkspaceId, string>();
		for (const workspace of done) {
			if (onPersonsSide(workspace) && workspace.managedAgents === 0) {
				if (!this.#released.has(workspace.id)) {
					this.#released.add(workspace.id);
					this.ports.release(workspace);
				}
				continue;
			}
			const failed = this.#failed.get(workspace.id);
			const reason =
				tidyReason(workspace) ??
				(failed === undefined ? undefined : `閉じられなかった: ${failed}`);
			if (reason !== undefined) reasons.set(workspace.id, reason);
			else closable.add(workspace.id);
		}
		this.#armed.keep(closable);
		if (!sameMap(reasons, this.#reasons)) {
			this.#reasons = reasons;
			this.ports.reasons(reasons);
		}
	}

	/** The 要整理 reasons, by Workspace id. */
	reasons(): ReadonlyMap<WorkspaceId, string> {
		return this.#reasons;
	}

	/** Re-checked at the end of the delay: still done and closable, closed. */
	async #closeIfStill(id: WorkspaceId): Promise<void> {
		const workspace = this.ports.done().find((one) => one.id === id);
		if (workspace === undefined || tidyReason(workspace) !== undefined) {
			this.observe();
			return;
		}
		const closed: AutoClosed = await this.ports.close(workspace).catch(
			(error: unknown): AutoClosed => ({
				problem: reasonOf(error),
			}),
		);
		if (closed.problem !== undefined)
			this.#failed.set(id, closed.problem.shown);
		this.ports.note(autoCloseLogLine(workspace, closed, this.delayMs), {
			type:
				closed.problem === undefined
					? "workspace.auto_closed"
					: "workspace.auto_close_failed",
			workspace: workspace.id,
			label: workspace.label,
			...(closed.discarded === undefined
				? {}
				: { discarded: closed.discarded }),
			...(closed.kept === undefined ? {} : { kept: closed.kept }),
		});
		this.observe();
	}
}
