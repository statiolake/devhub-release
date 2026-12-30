/**
 * An item as this source last read it, with the newer parts laid over it
 * (docs/orchestrator.md, "How an item stands is kept once"): its pull request's
 * details, which are asked for by themselves, and what somebody else has
 * learned of it since.
 */

import {
	type KnownItem,
	type PullState,
	type PullSummary,
	standsSame,
} from "../../model/github.js";
import type { ItemKnown, DatedPart } from "../shell/githubItemKeeper.js";
import type { PullReading } from "./githubReading.js";

function newer<T>(
	part: DatedPart<T> | undefined,
	askedAt: number,
): T | undefined {
	return part !== undefined && part.at > askedAt ? part.said : undefined;
}

/** A list of its Projects that is not all of them says nothing here. */
export function itemAhead(
	{ said: item, at: askedAt }: DatedPart<KnownItem>,
	details: DatedPart<PullReading> | undefined,
	known: ItemKnown,
): KnownItem {
	const summary = newer(known.summary, askedAt);
	const boards = newer(known.boards, askedAt);
	const state =
		newer(known.summary, Math.max(askedAt, details?.at ?? 0))?.state ??
		(details !== undefined && details.at >= askedAt
			? details.said.state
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
		...(standsSame(state, item.state) ? {} : { stateAhead: true as const }),
		...(whole ? { boards: boards.boards } : {}),
		...(boardsUnread === undefined || whole ? {} : { boardsUnread }),
		...(details === undefined
			? {}
			: {
					pull: pullAhead(details.said.pull, newer(known.pull, details.at)),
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
