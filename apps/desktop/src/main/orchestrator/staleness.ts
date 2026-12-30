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
 * Whether an open task may no longer match reality, worked out by DevHub itself
 * from what it already reads, with no tokens spent.
 *
 * It only marks: no event is sent for it, and closing the task is the
 * completion evaluator's (`docs/orchestrator.md`, "Completion").
 */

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
