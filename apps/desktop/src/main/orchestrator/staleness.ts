import {
	gitHubUrlKey,
	isItemOpen,
	issueName,
	ITEM_STATE_WORDS,
	type KnownItem,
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
 * Pure: the facts come in, the reasons go out.
 */

/** Why a task may be stale. */
export interface StaleReason {
	readonly kind: "pr_merged" | "pr_closed" | "issue_closed";
	/** `acme/app#9`. */
	readonly ref: string;
	readonly url: string;
}

/** Every reason a task with these links may be stale now, in link order. */
export function staleReasons(
	links: readonly string[],
	item: (urlKey: string) => KnownItem | undefined,
): StaleReason[] {
	const reasons: StaleReason[] = [];
	const seen = new Set<string>();
	for (const link of links) {
		const key = gitHubUrlKey(link);
		if (key === undefined || seen.has(key)) continue;
		seen.add(key);
		const read = item(key);
		if (read === undefined || isItemOpen(read.state)) continue;
		reasons.push({
			kind:
				read.kind === "issue"
					? "issue_closed"
					: read.state === "merged"
						? "pr_merged"
						: "pr_closed",
			ref: issueName(read),
			url: link.trim(),
		});
	}
	return reasons;
}

/** A reason in a line, as the board says it. */
export function staleWords(reason: StaleReason): string {
	switch (reason.kind) {
		case "pr_merged":
			return `PR ${reason.ref} は${ITEM_STATE_WORDS.merged}`;
		case "pr_closed":
			return `PR ${reason.ref} は${ITEM_STATE_WORDS.closed}`;
		case "issue_closed":
			return `Issue ${reason.ref} は${ITEM_STATE_WORDS.closed}`;
	}
}
