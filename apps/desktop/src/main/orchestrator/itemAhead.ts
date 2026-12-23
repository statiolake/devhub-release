/**
 * An item as this source last read it, with the newer parts laid over it: its
 * pull request's details, which are asked for by themselves, and what somebody
 * else has learned of it since. GitHub's word on an item is kept once
 * (`main/shell/githubItemKeeper.ts`), and each part of it that was asked
 * later than this reading is the newer. What only this source reads (its
 * assignees, links, comments, whose turn a thread is) stays as read.
 */

import {
	isItemOpen,
	type KnownItem,
	type PullState,
	type PullSummary,
} from "../../model/github.js";
import type { ItemKnown, DatedPart } from "../shell/githubItemKeeper.js";
import type { PullReading } from "./githubReading.js";

/** A reading, and when GitHub was asked for it (ms since the epoch). */
export interface DatedReading<T> {
	readonly read: T;
	readonly askedAt: number;
}

/** `part`, where it was asked after `askedAt`. */
function newer<T>(
	part: DatedPart<T> | undefined,
	askedAt: number,
): T | undefined {
	return part !== undefined && part.at > askedAt ? part.said : undefined;
}

/**
 * `item` as it is now, by its pull request's `details` (undefined: unread)
 * and by what is `known` of it. A list of its Projects that is not all of
 * them says nothing here.
 */
export function itemAhead(
	{ read: item, askedAt }: DatedReading<KnownItem>,
	details: DatedReading<PullReading> | undefined,
	known: ItemKnown,
): KnownItem {
	const summary = newer(known.summary, askedAt);
	const boards = newer(known.boards, askedAt);
	const state =
		newer(known.summary, Math.max(askedAt, details?.askedAt ?? 0))?.state ??
		(details !== undefined && details.askedAt >= askedAt
			? details.read.state
			: item.state);
	const { stateReason, boardsUnread, ...rest } = item;
	const reason = summary === undefined ? stateReason : summary.stateReason;
	const whole = boards !== undefined && boards.boardsUnread === undefined;
	return {
		...rest,
		...(summary === undefined ? {} : { title: summary.title }),
		state,
		...(state !== "closed" || reason === undefined
			? {}
			: { stateReason: reason }),
		...(state === item.state || (isItemOpen(state) && isItemOpen(item.state))
			? {}
			: { stateAhead: true as const }),
		...(whole ? { boards: boards.boards } : {}),
		...(boardsUnread === undefined || whole ? {} : { boardsUnread }),
		...(details === undefined
			? {}
			: {
					pull: pullAhead(
						details.read.pull,
						newer(known.pull, details.askedAt),
					),
				}),
	};
}

function pullAhead(read: PullState, said: PullSummary | undefined): PullState {
	if (said === undefined) return read;
	const { review: _review, checks, head, ...rest } = read;
	// A verdict is of a commit: without which, it is not known to be news.
	const verdict = said.head === undefined ? { checks, head } : said;
	return {
		...rest,
		...(said.review === undefined ? {} : { review: said.review }),
		...(verdict.checks === undefined ? {} : { checks: verdict.checks }),
		...(verdict.head === undefined ? {} : { head: verdict.head }),
		...conversationsAhead(read, said),
	};
}

/**
 * How many conversations are unresolved, when all were counted. Whose turn
 * each is was not said: of fewer than were read, as many as there can be are
 * still taken to wait on the viewer; of more, the new ones are told by this
 * source's own next reading.
 */
function conversationsAhead(
	{ awaiting }: PullState,
	{ conversations }: PullSummary,
): Partial<PullState> {
	if (conversations.uncounted > 0) return {};
	return {
		conversations,
		...(awaiting === undefined
			? {}
			: { awaiting: Math.min(awaiting, conversations.unresolved) }),
	};
}
