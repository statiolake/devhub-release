/**
 * What the person is asked before a task is deleted (docs/orchestrator.md,
 * "Deleting a task"). Pure, so it is tested without a window.
 */

import { taskTag, type TitledTask } from "../../model/orchestrationNumbers.js";
import { type QuestionRow, CANCEL_ROW } from "../questions/questions.js";
import { looseCommitsWords } from "../../model/closeInspection.js";
import {
	LOOSE_COMMITS,
	UNCOMMITTED,
	UNPUSHED,
} from "../../model/workAtRisk.js";
import type { WorktreeLeftovers } from "./taskWorktrees.js";
import { countedWords } from "../../model/amounts.js";

export const NO_AGENTS_RUN = "動いているエージェントはありません。";

export interface KeptWorktree {
	readonly root: string;
	readonly reason: string;
}
const DISCARD_LABEL = "変更を破棄して削除";

export interface DeletionAsk {
	readonly task: TitledTask;
	/** Open now: stopped first. */
	readonly agents: readonly string[];
	/** Each as read now where it goes, and by its root where it stays. */
	readonly worktrees:
		| {
				readonly kind: "removed";
				readonly removed: readonly WorktreeLeftovers[];
		  }
		| { readonly kind: "stay"; readonly roots: readonly string[] };
	/** Folders its agents ran in that are not removed. */
	readonly kept: readonly KeptWorktree[];
}

/** Only `delete` deletes. */
export interface DeletionRow extends QuestionRow<"cancel" | "delete"> {
	readonly english: string;
}

export interface DeletionConfirm {
	readonly message: string;
	readonly detail: string;
	/** The one that keeps everything first. */
	readonly rows: readonly DeletionRow[];
	/** By the deleting row: what is left in the worktrees. */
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

export function deletionConfirm(ask: DeletionAsk): DeletionConfirm {
	const name = taskTag(ask.task);
	const message =
		ask.worktrees.kind === "removed"
			? `${name}とワークツリーを削除しますか？`
			: `${name}を削除しますか？`;
	const lines: string[] = [];
	lines.push(
		ask.agents.length === 0
			? NO_AGENTS_RUN
			: `先にエージェントを止めます: ${ask.agents.join("、")}`,
	);
	const removed = ask.worktrees.kind === "removed" ? ask.worktrees.removed : [];
	if (ask.worktrees.kind === "removed") {
		lines.push("", "削除するワークツリー（git worktree remove）:");
		lines.push(...removed.map(worktreeLine));
	} else if (ask.worktrees.roots.length > 0) {
		lines.push("", "ワークツリーは残します:");
		lines.push(...ask.worktrees.roots.map((root) => `・${root}`));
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
