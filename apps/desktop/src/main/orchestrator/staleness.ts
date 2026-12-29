import {
	type GitHubItem,
	type GitHubItemId,
	ITEM_KIND_WORDS,
	ITEM_STATE_WORDS,
	type KnownItem,
	distinctItems,
	isItemOpen,
	issueName,
	itemId,
} from "../../model/github.js";
/**
 * Whether an open task may no longer match reality, worked out by DevHub
 * itself from what it already reads —
 * the GitHub poll's items and the agents' Workspace pull requests — with no
 * tokens spent:
 *
 * - **a linked pull request merged or closed**;
 * - **a linked Issue closed**.
 *
 * It only marks: the task is not changed, and no event is sent for it. The
 * board shows a quiet chip with the reasons; closing the task is the
 * completion evaluator's (`docs/orchestrator.md`, "Completion").
 *
 * Pure: what was read comes in, what is no longer open goes out.
 */

/** What a task with these links may be stale for now, in link order: its items that are no longer open. */
export function staleItems(
	links: readonly GitHubItem[],
	item: (id: GitHubItemId) => KnownItem | undefined,
): readonly KnownItem[] {
	return distinctItems(links).flatMap((link) => {
		const read = item(itemId(link));
		return read === undefined || isItemOpen(read.state) ? [] : [read];
	});
}

/** One of them in a line, as the board says it. */
export function staleWords(item: KnownItem): string {
	return `${ITEM_KIND_WORDS[item.kind]} ${issueName(item)} は${ITEM_STATE_WORDS[item.state]}`;
}
