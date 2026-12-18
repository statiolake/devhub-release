/**
 * The orchestrator's Workspaces whose work is done, put away (the person:
 * 「完了タスクは消して … ずっとのこっているので、消そう」). There is no 完了
 * lane: a managed Workspace that nothing about is open (`laneOf`'s
 * `closed`) is closed by DevHub once it has stayed done for
 * `AUTO_CLOSE_DELAY_MS` (the orchestrator may be about to start its
 * follow-up), its worktree removed.
 *
 * What is in the worktree does not keep it (the person: 「未コミットの変更が
 * あるといってもオーケストレーターやエージェントが作ったものなのでいらん
 * はず。サイドバーに出てないやつは削除して閉じよう」): uncommitted and
 * untracked files are the agents' leftovers and are discarded — the log
 * says which — and unpushed commits stay on the branch, which removing a
 * worktree keeps. What keeps it: an agent in it at work, starting or
 * awaiting an answer (it is not done for long), or its being among the
 * person's rows too — the person opened it (`pinned`) or their own agents
 * are in it (「人側のサイドバーに表示されているなら残し」). Such a one is never
 * closed here: with no managed agent left it leaves the orchestrator's side
 * and stays the person's (`main/shell/unheldWorkspaces.ts` closes it, its
 * folder kept, once it is on neither side and its last agent has gone).
 * Those stay in 待機 marked 要整理, with the reason (`tidyReason`).
 */

import { describeFailure } from "../../model/describeFailure.js";

export const AUTO_CLOSE_DELAY_MS = 60_000;

/** A managed Workspace in the done state, as the check reads it. */
export interface DoneWorkspace {
	readonly id: string;
	readonly label: string;
	/** The person opened it (`pinned`): among their rows whatever is in it. */
	readonly pinned: boolean;
	/** The person's own agents in it. */
	readonly personAgents: number;
	/** The orchestrator's agents in it. */
	readonly managedAgents: number;
	/** An agent in it working, starting or awaiting an answer. */
	readonly busy: boolean;
	/** Its worktree, when it is one: as the last look saw it. */
	readonly worktree?: {
		readonly branch?: string;
		/** Commits its upstream lacks; undefined: no upstream to compare. */
		readonly ahead?: number;
	};
}

/** Why a done Workspace is not closed by itself; undefined: it is closed. */
export function tidyReason(workspace: DoneWorkspace): string | undefined {
	if (workspace.personAgents > 0) return "人のエージェントあり";
	if (workspace.pinned) return "人のサイドバーにある";
	if (workspace.busy) return "エージェントが動作中";
	return undefined;
}

/** Among the person's rows too (`sidebarWorkspaces`): theirs, never closed here. */
function onPersonsSide(workspace: DoneWorkspace): boolean {
	return workspace.pinned || workspace.personAgents > 0;
}

/** What a close came to. */
export interface AutoClosed {
	/** Why it did not close; undefined: it closed. */
	readonly problem?: string;
	/** The uncommitted and untracked paths discarded with the worktree. */
	readonly discarded?: readonly string[];
}

export interface AutoClosePorts {
	/** The managed Workspaces in the done state now. */
	readonly done: () => readonly DoneWorkspace[];
	/** Close it, its worktree removed and whatever is in it discarded. */
	readonly close: (workspace: DoneWorkspace) => Promise<AutoClosed>;
	/** Off the orchestrator's side (a mixed one with no managed agent left). */
	readonly release: (workspace: DoneWorkspace) => void;
	/** The reasons changed: 要整理 on its row. */
	readonly reasons: (reasons: ReadonlyMap<string, string>) => void;
	/** A line for `orchestrator events`. */
	readonly note: (line: string, event: Record<string, unknown>) => void;
	readonly setTimer: (ms: number, run: () => void) => { cancel(): void };
}

/** The log line of a close: what went, and what stays on the branch. */
export function closedLine(
	workspace: DoneWorkspace,
	closed: AutoClosed,
	delayMs = AUTO_CLOSE_DELAY_MS,
): string {
	if (closed.problem !== undefined)
		return `[workspace.auto_close_failed] ${workspace.label}: 完了したが閉じられなかった: ${closed.problem}`;
	const parts = [
		`[workspace.auto_closed] ${workspace.label}: 完了して ${String(delayMs / 1000)} 秒、閉じた`,
	];
	const discarded = closed.discarded ?? [];
	if (discarded.length > 0)
		parts.push(
			`未コミットの変更 ${String(discarded.length)} 件を破棄 (${discarded.slice(0, 3).join(", ")}${discarded.length > 3 ? ", …" : ""})`,
		);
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
		const ids = new Set(done.map((one) => one.id));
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
				problem: describeFailure(error),
			}),
		);
		if (closed.problem !== undefined) this.#failed.set(id, closed.problem);
		this.ports.note(closedLine(workspace, closed, this.delayMs), {
			type:
				closed.problem === undefined
					? "workspace.auto_closed"
					: "workspace.auto_close_failed",
			workspace: workspace.id,
			label: workspace.label,
			...(closed.discarded === undefined
				? {}
				: { discarded: closed.discarded }),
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
