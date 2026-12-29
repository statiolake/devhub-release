/**
 * The person's deletion of a task (docs/orchestrator.md, "Deleting a task"):
 * 「タスクを削除」 and 「タスクとワークツリーを削除」, on the board's
 * right-click and as `delete_task` / `delete_task_and_worktree`.
 *
 * What is asked before anything is done, in words: the task, the agents
 * stopped, each worktree removed or kept with what is left in it (counts:
 * changed files, commits not pushed, commits no branch has), its branch
 * kept. Work left in a worktree to be removed refuses the plain deletion: the
 * only way on is the forced choice, which names what is lost.
 *
 * Asked in the window's quick pick (`docs/native-picker.md`), the row that
 * keeps everything first, so Return on the question as it opens deletes
 * nothing. Pure, so what the person is asked is tested without a window.
 */

import { taskTag, type TitledTask } from "../../model/orchestrationIds.js";
import { type QuestionRow, CANCEL_ROW } from "../questions/questions.js";
import {
	LOOSE_COMMITS,
	UNCOMMITTED,
	UNPUSHED,
	looseCommitsWords,
} from "../../model/closeInspection.js";
import type { WorktreeLeftovers } from "./taskWorktrees.js";
import { countedWords } from "../../model/amounts.js";

export const NO_AGENTS_RUN = "動いているエージェントはありません。";

/** A worktree that stays, and why. */
export interface KeptWorktree {
	readonly root: string;
	readonly reason: string;
}
const DISCARD_LABEL = "変更を破棄して削除";

export interface DeletionAsk {
	readonly task: TitledTask;
	/** The task's agents open now: stopped first. */
	readonly agents: readonly string[];
	/** Its worktrees: removed with it, each as read now (「タスクとワークツリーを削除」), or kept, by their roots. */
	readonly worktrees:
		| { readonly removed: readonly WorktreeLeftovers[] }
		| { readonly stay: readonly string[] };
	/** Folders its agents ran in that are not removed, and why. */
	readonly kept: readonly KeptWorktree[];
}

/** One answer of the question. Only `delete` deletes. */
export interface DeletionRow extends QuestionRow<"cancel" | "delete"> {
	readonly english: string;
}

/** What the confirm says, and its rows. */
export interface DeletionConfirm {
	readonly message: string;
	readonly detail: string;
	/** Its rows, the one that keeps everything first. */
	readonly rows: readonly DeletionRow[];
	/** The deleting row discards what is left in the worktrees. */
	readonly discards: boolean;
}

function worktreeLine(worktree: WorktreeLeftovers): string {
	const facts = [
		...(worktree.branch === undefined
			? []
			: [`ブランチ ${worktree.branch} は残す`]),
		...(worktree.changed > 0
			? [countedWords(UNCOMMITTED, worktree.changed)]
			: []),
		...(worktree.ahead > 0 ? [countedWords(UNPUSHED, worktree.ahead)] : []),
		...(worktree.loose > 0
			? [countedWords(LOOSE_COMMITS, worktree.loose)]
			: []),
	];
	return `・${worktree.root}${facts.length === 0 ? "" : `（${facts.join("、")}）`}`;
}

/** The confirm for `ask`. */
export function deletionConfirm(ask: DeletionAsk): DeletionConfirm {
	const name = taskTag(ask.task);
	const message =
		"removed" in ask.worktrees
			? `${name}とワークツリーを削除しますか？`
			: `${name}を削除しますか？`;
	const lines: string[] = [];
	lines.push(
		ask.agents.length === 0
			? NO_AGENTS_RUN
			: `先にエージェントを止めます: ${ask.agents.join("、")}`,
	);
	const removed = "removed" in ask.worktrees ? ask.worktrees.removed : [];
	if ("removed" in ask.worktrees) {
		lines.push("", "削除するワークツリー（git worktree remove）:");
		lines.push(...removed.map(worktreeLine));
	} else if (ask.worktrees.stay.length > 0) {
		lines.push("", "ワークツリーは残します:");
		lines.push(...ask.worktrees.stay.map((root) => `・${root}`));
	}
	if (ask.kept.length > 0) {
		lines.push("", "削除しないフォルダ:");
		lines.push(...ask.kept.map((one) => `・${one.root}（${one.reason}）`));
	}
	lines.push(
		"",
		"ブランチは削除しません。Issue や PR も GitHub にそのまま残ります。",
	);
	const held = removed.filter((one) => one.left.length > 0);
	if (held.length > 0) {
		const changed = held.reduce((sum, one) => sum + one.changed, 0);
		const ahead = held.reduce((sum, one) => sum + one.ahead, 0);
		const loose = held.reduce((sum, one) => sum + one.loose, 0);
		lines.push(
			"",
			"ワークツリーに作業が残っているので、このままでは削除できません。",
			...(changed > 0
				? [
						`「${DISCARD_LABEL}」を選ぶと、${countedWords(UNCOMMITTED, changed)}が失われます。`,
					]
				: []),
			...(ahead > 0
				? [
						`${countedWords(UNPUSHED, ahead)}はブランチに残りますが、どこにも push されていません。`,
					]
				: []),
			...(loose > 0 ? [looseCommitsWords(loose)] : []),
		);
		return {
			message,
			detail: lines.join("\n"),
			rows: [
				CANCEL_ROW,
				{
					word: "delete",
					label: DISCARD_LABEL,
					english: "Discard Changes and Delete",
					destroys: true,
				},
			],
			discards: true,
		};
	}
	return {
		message,
		detail: lines.join("\n"),
		rows: [
			CANCEL_ROW,
			{ word: "delete", label: "削除", english: "Delete", destroys: true },
		],
		discards: false,
	};
}
