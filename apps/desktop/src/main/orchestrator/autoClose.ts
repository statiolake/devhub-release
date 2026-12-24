/**
 * The orchestrator's Workspaces whose work is done, put away (the person:
 * 「完了タスクは消して … ずっとのこっているので、消そう」). There is no 完了
 * lane: a managed Workspace that nothing about is open
 * (`doneWork.ts`) is closed by DevHub once it has stayed done for
 * `AUTO_CLOSE_DELAY_MS` (the orchestrator may be about to start its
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

import type { WorkspaceRepositoryWire } from "../../ipc/repositoryStatus.js";
import type { WorkspaceWire } from "../../ipc/appShell.js";
import { reasonOf } from "../../model/failure.js";
import type { SetTimer } from "./heldTimers.js";
import type { Reason } from "../../model/refusal.js";

export const AUTO_CLOSE_DELAY_MS = 60_000;

/** Apart from `Workspace`: one moment's facts about a done one that others hold (its tasks' lane, git, its Editor, its terminals), read for this check and dropped. */
export interface DoneWorkspace extends Pick<WorkspaceWire, "id" | "label"> {
	/** The person opened it (`pinned`): among their rows whatever is in it. */
	readonly pinned: boolean;
	/** The person's own agents in it. */
	readonly personAgents: number;
	/** The orchestrator's agents in it. */
	readonly managedAgents: number;
	/** An agent in it working, starting or awaiting an answer. */
	readonly busy: boolean;
	/** The files changed in its Editor and not saved, by name. */
	readonly unsaved: readonly string[];
	/** The programs running in the terminals the person opened in it, by name. */
	readonly programs: readonly string[];
	/** Its worktree, when it is one, as the last look saw it: `ahead` absent, no upstream to compare. */
	readonly worktree?: Pick<WorkspaceRepositoryWire, "branch" | "ahead">;
}

/** Why a done Workspace is not closed by itself; undefined: it is closed. */
export function tidyReason(workspace: DoneWorkspace): string | undefined {
	if (workspace.personAgents > 0) return "人のエージェントあり";
	if (workspace.pinned) return "人のサイドバーにある";
	if (workspace.busy) return "エージェントが動作中";
	if (workspace.unsaved.length > 0)
		return `エディタに保存していない変更あり（${firstOf(workspace.unsaved)}）`;
	if (workspace.programs.length > 0)
		return `ターミナルでプログラムが実行中（${firstOf(workspace.programs)}）`;
	return undefined;
}

/** The first names of a list, said short. */
function firstOf(names: readonly string[]): string {
	return `${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""}`;
}

/** Among the person's rows too (`sidebarWorkspaces`): theirs, never closed here. */
function onPersonsSide(workspace: DoneWorkspace): boolean {
	return workspace.pinned || workspace.personAgents > 0;
}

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
	readonly reasons: (reasons: ReadonlyMap<string, string>) => void;
	/** A line for `orchestrator events`. */
	readonly note: (line: string, event: Record<string, unknown>) => void;
	readonly setTimer: SetTimer;
}

/** The log line of a close: what went, and what stays on the branch. */
export function autoCloseLogLine(
	workspace: DoneWorkspace,
	closed: AutoClosed,
	delayMs = AUTO_CLOSE_DELAY_MS,
): string {
	if (closed.problem !== undefined)
		return `[workspace.auto_close_failed] ${workspace.label}: 完了したが閉じられなかった: ${closed.problem.message}`;
	const parts = [
		`[workspace.auto_closed] ${workspace.label}: 完了して ${String(delayMs / 1000)} 秒、閉じた`,
	];
	const gone = closed.discarded ?? [];
	if (gone.length > 0)
		parts.push(
			`未コミットの変更 ${String(gone.length)} 件を破棄 (${firstOf(gone)})`,
		);
	if (closed.kept !== undefined) parts.push(`フォルダ ${closed.kept} は残した`);
	const tree = workspace.worktree;
	if (tree?.ahead !== undefined && tree.ahead > 0)
		parts.push(
			`ブランチ ${tree.branch ?? "?"} に未 push のコミット ${String(tree.ahead)} 件 (ブランチは残る)`,
		);
	return parts.join("; ");
}

export class AutoCloser {
	readonly #pending = new Map<string, { cancel(): void }>();
	readonly #released = new Set<string>();
	/** Tried and refused: not tried again while it stays done. */
	readonly #failed = new Map<string, string>();
	#reasons: ReadonlyMap<string, string> = new Map();

	constructor(
		private readonly ports: AutoClosePorts,
		private readonly delayMs = AUTO_CLOSE_DELAY_MS,
	) {}

	/** The done Workspaces read again: each closable one armed, the rest said why. */
	observe(): void {
		const done = this.ports.done();
		const ids = new Set<string>(done.map((one) => one.id));
		for (const id of [...this.#failed.keys()])
			if (!ids.has(id)) this.#failed.delete(id);
		for (const id of [...this.#released])
			if (!ids.has(id)) this.#released.delete(id);
		const closable = new Set<string>();
		const reasons = new Map<string, string>();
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
		for (const [id, timer] of this.#pending)
			if (!closable.has(id)) {
				timer.cancel();
				this.#pending.delete(id);
			}
		for (const id of closable)
			if (!this.#pending.has(id))
				this.#pending.set(
					id,
					this.ports.setTimer(this.delayMs, () => {
						this.#pending.delete(id);
						void this.#closeIfStill(id);
					}),
				);
		if (!sameReasons(reasons, this.#reasons)) {
			this.#reasons = reasons;
			this.ports.reasons(reasons);
		}
	}

	/** The 要整理 reasons, by Workspace id. */
	reasons(): ReadonlyMap<string, string> {
		return this.#reasons;
	}

	/** Re-checked at the end of the delay: still done and closable, closed. */
	async #closeIfStill(id: string): Promise<void> {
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

function sameReasons(
	a: ReadonlyMap<string, string>,
	b: ReadonlyMap<string, string>,
): boolean {
	if (a.size !== b.size) return false;
	for (const [key, value] of a) if (b.get(key) !== value) return false;
	return true;
}
