/**
 * A look at a branch, told as what the row is to say: the stand-ins for
 * `readBranchStatuses` hand out whole statuses, and this has the items' keeper
 * learn them, as the real look does.
 */

import type { BranchAbout, BranchStatus } from "./github.js";
import type { ItemAsker } from "./githubItemKeeper.js";

/** `status` learned by `items` as asked at `at`: what the branch is about. */
export function learnedFrom(
	{ issue, pullRequest }: BranchStatus,
	items: ItemAsker,
	at: number,
): BranchAbout {
	for (const known of [issue, pullRequest]) {
		if (known === undefined) continue;
		const { nodeId, title, state, stateReason, boards, boardsUnread, pull } =
			known;
		items.learn([
			{
				item: known,
				at,
				summary: {
					nodeId,
					title,
					state,
					...(stateReason === undefined ? {} : { stateReason }),
				},
				boards: {
					boards,
					...(boardsUnread === undefined ? {} : { boardsUnread }),
				},
				...(pull === undefined ? {} : { pull }),
			},
		]);
	}
	return {
		...(issue === undefined ? {} : { issue }),
		...(pullRequest === undefined ? {} : { pullRequest }),
	};
}
