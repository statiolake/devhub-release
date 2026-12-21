/**
 * The person's deletion of a task (docs/orchestrator.md, "Deleting a task"):
 * 「タスクを削除」 and 「タスクとワークツリーを削除」, on the board's
 * right-click and as `delete_task` / `delete_task_and_worktree`.
 *
 * What is asked before anything is done, in words: the task, the agents
 * stopped, each worktree removed or kept with what is left in it (counts:
 * changed files, commits not pushed), its branch kept. Work left in a
 * worktree to be removed refuses the plain deletion: the only way on is
 * the forced choice, which names what is lost.
 *
 * Asked in the window's quick pick (`docs/native-picker.md`), the row that
 * keeps everything first, so Return on the question as it opens deletes
 * nothing. Pure, so what the person is asked is tested without a window.
 */

/** A worktree of the task, as read now. */
export interface DeletedWorktree {
	readonly root: string;
	readonly branch?: string;
	/** Files changed, added or untracked (`git status` lines). */
	readonly changed: number;
	/** Commits its branch is ahead of its upstream. */
	readonly ahead: number;
}

export interface DeletionAsk {
	readonly task: { readonly id: number; readonly title: string };
	/** The task's agents open now: stopped first. */
	readonly agents: readonly string[];
	/** Whether its worktrees go too (「タスクとワークツリーを削除」). */
	readonly removeWorktrees: boolean;
	/** Its worktrees: removed when `removeWorktrees`, else kept. */
	readonly worktrees: readonly DeletedWorktree[];
	/** Folders its agents ran in that are not removed, and why. */
	readonly kept: readonly { readonly root: string; readonly why: string }[];
}

/** One answer of the question, in the quick pick's terms. */
export interface DeletionRow {
	readonly label: string;
	readonly english: string;
}

/** What the confirm says, and which of its rows does what. */
export interface DeletionConfirm {
	readonly message: string;
	readonly detail: string;
	/** Its rows, the one that keeps everything first. */
	readonly rows: readonly DeletionRow[];
	/** The row that deletes; every other answer (Escape too) cancels. */
	readonly deleteId: number;
	/** The deleting row discards what is left in the worktrees. */
	readonly discards: boolean;
}

const CANCEL_ROW: DeletionRow = { label: "キャンセル", english: "Cancel" };

/** Whether a worktree holds anything a removal would lose or leave behind. */
export function holdsWork(worktree: {
	readonly changed: number;
	readonly ahead: number;
}): boolean {
	return worktree.changed > 0 || worktree.ahead > 0;
}

function worktreeLine(worktree: DeletedWorktree): string {
	const facts = [
		...(worktree.branch === undefined
			? []
			: [`ブランチ ${worktree.branch} は残す`]),
		...(worktree.changed > 0
			? [`コミットしていない変更 ${String(worktree.changed)} 件`]
			: []),
		...(worktree.ahead > 0
			? [`push していないコミット ${String(worktree.ahead)} 件`]
			: []),
	];
	return `・${worktree.root}${facts.length === 0 ? "" : ` (${facts.join("、")})`}`;
}

/** The confirm for `ask`. */
export function deletionConfirm(ask: DeletionAsk): DeletionConfirm {
	const name = `%${String(ask.task.id)}「${ask.task.title}」`;
	const lines: string[] = [];
	lines.push(
		ask.agents.length === 0
			? "動いているエージェントはありません。"
			: `先にエージェントを止めます: ${ask.agents.join("、")}`,
	);
	if (ask.removeWorktrees) {
		lines.push("", "削除するワークツリー (git worktree remove):");
		lines.push(...ask.worktrees.map(worktreeLine));
	} else if (ask.worktrees.length > 0) {
		lines.push("", "ワークツリーは残します:");
		lines.push(...ask.worktrees.map((one) => `・${one.root}`));
	}
	if (ask.kept.length > 0) {
		lines.push("", "削除しないフォルダ:");
		lines.push(...ask.kept.map((one) => `・${one.root} (${one.why})`));
	}
	lines.push(
		"",
		"ブランチは削除しません。Issue や pull request も GitHub にそのまま残ります。",
	);
	const held = ask.removeWorktrees ? ask.worktrees.filter(holdsWork) : [];
	if (held.length > 0) {
		const changed = held.reduce((sum, one) => sum + one.changed, 0);
		const ahead = held.reduce((sum, one) => sum + one.ahead, 0);
		lines.push(
			"",
			"ワークツリーに作業が残っているので、このままでは削除できません。",
			...(changed > 0
				? [
						`「変更を破棄して削除」を選ぶと、コミットしていない変更 ${String(changed)} 件が失われます。`,
					]
				: []),
			...(ahead > 0
				? [
						`push していないコミット ${String(ahead)} 件はブランチに残りますが、どこにも push されていません。`,
					]
				: []),
		);
		return {
			message: ask.removeWorktrees
				? `${name} とワークツリーを削除しますか？`
				: `${name} を削除しますか？`,
			detail: lines.join("\n"),
			rows: [
				CANCEL_ROW,
				{ label: "変更を破棄して削除", english: "Discard Changes and Delete" },
			],
			deleteId: 1,
			discards: true,
		};
	}
	return {
		message: ask.removeWorktrees
			? `${name} とワークツリーを削除しますか？`
			: `${name} を削除しますか？`,
		detail: lines.join("\n"),
		rows: [CANCEL_ROW, { label: "削除", english: "Delete" }],
		deleteId: 1,
		discards: false,
	};
}
