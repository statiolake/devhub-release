/**
 * The parts of an item only GraphQL says (`githubItemKeeper.ts`): what is
 * asked for, and how the answer is read. One selection and one reading of
 * each, whoever sends the request, so that two askers' answers compare.
 */

import { STATUS_FIELD } from "../../model/projectStatus.js";
import type {
	Checks,
	Conversations,
	ItemBoard,
	ItemBoards,
	ItemState,
	ItemSummary,
	PullSummary,
} from "../../model/github.js";
import { GitHubUnavailable } from "./githubHttp.js";

/**
 * How many of a pull request's review threads are read to count the unresolved
 * ones, oldest first. GitHub's own ceiling for one page; more is rare, and
 * paging through the rest would be a second request per branch per minute.
 */
const MAX_REVIEW_THREADS = 100;

/** The head commit and GitHub's verdict on it. */
export const HEAD_COMMIT = `commits(last:1){ nodes{ commit{ oid statusCheckRollup{
      state
      contexts{ totalCount checkRunCountsByState{ state count } statusContextCountsByState{ state count } }
    } } } }`;

/** What `pullSummaryOf` reads. */
export const PULL_SUMMARY = `reviewDecision
    reviewThreads(first:${String(MAX_REVIEW_THREADS)}){ totalCount nodes{ isResolved } }
    ${HEAD_COMMIT}`;

/** How many Projects an item's lanes are read on. */
const MAX_ITEM_PROJECTS = 20;

/** What `boardsOf` reads: the Projects an item is on, an archived card left out. */
export const BOARDS = `projectItems(first:${String(MAX_ITEM_PROJECTS)}, includeArchived:false){ pageInfo{ hasNextPage } nodes{
        status: fieldValueByName(name:"${STATUS_FIELD}"){ ... on ProjectV2ItemFieldSingleSelectValue{ name color } }
        project{ number title owner{ ... on Organization{ login } ... on User{ login } } } } }`;

/** A pull request node as `PULL_SUMMARY` answers it. */
interface GraphQlPull {
	/** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or null. */
	readonly reviewDecision?: string | null;
	/** Absent only when GitHub did not answer the field it was asked for. */
	readonly reviewThreads?: {
		readonly totalCount?: number;
		readonly nodes?: readonly ({ readonly isResolved: boolean } | null)[];
	} | null;
	/** The head commit, alone. Absent only when GitHub did not answer it. */
	readonly commits?: {
		readonly nodes: readonly ({
			readonly commit: {
				readonly oid?: string;
				readonly statusCheckRollup: GraphQlCheckRollup | null;
			} | null;
		} | null)[];
	} | null;
}

interface GraphQlStateCount {
	readonly state: string;
	readonly count: number;
}

interface GraphQlCheckRollup {
	/** GitHub's `StatusState`: `SUCCESS`, `FAILURE`, `ERROR`, `PENDING` or `EXPECTED`. */
	readonly state: string;
	readonly contexts?: {
		readonly totalCount: number;
		readonly checkRunCountsByState: readonly GraphQlStateCount[] | null;
		readonly statusContextCountsByState: readonly GraphQlStateCount[] | null;
	} | null;
}

/**
 * How `pull` (`where`) stands. Throws `GitHubUnavailable` where the answer
 * lacks what it was asked: without its conversations or its CI, a pull
 * request would claim that nobody is waiting on anything.
 */
export function pullSummaryOf(pull: unknown, where: string): PullSummary {
	const node = pull as GraphQlPull;
	const head = node.commits?.nodes[0]?.commit?.oid;
	const checks = checkSummary(node, where);
	return {
		conversations: conversationCount(node, where),
		...reviewOf(node.reviewDecision),
		...(checks === undefined ? {} : { checks }),
		...(head === undefined ? {} : { head }),
	};
}

/** GitHub's review decision in the row's words; nothing when it has none. */
function reviewOf(
	decision: string | null | undefined,
): Pick<PullSummary, "review"> {
	switch (decision) {
		case "APPROVED":
			return { review: "approved" };
		case "CHANGES_REQUESTED":
			return { review: "changes_requested" };
		case "REVIEW_REQUIRED":
			return { review: "review_required" };
		default:
			return {};
	}
}

/**
 * How many of a pull request's review threads are still open, from the page of
 * them the query read.
 *
 * A pull request GitHub answered without the threads it was asked for is a
 * failure and not a zero: nought is a claim that nobody is waiting, and the
 * answer did not say that.
 */
function conversationCount(node: GraphQlPull, where: string): Conversations {
	const threads = node.reviewThreads;
	if (!threads?.nodes || threads.totalCount === undefined) {
		throw new GitHubUnavailable({
			message: `GitHub did not list the review conversations of ${where}.`,
			shown: `${where} のレビューの会話を GitHub が返しませんでした。`,
		});
	}
	// A null in the page is a thread GitHub would not show this token, which
	// is a thread not counted rather than one counted as resolved.
	const read = threads.nodes.filter(
		(thread): thread is { readonly isResolved: boolean } => thread !== null,
	);
	return {
		unresolved: read.filter((thread) => !thread.isResolved).length,
		uncounted: Math.max(0, threads.totalCount - read.length),
	};
}

/**
 * The rollup's own verdict, as one of the three `Checks` says: something
 * failed, something has not finished or not started, or all that reported
 * passed.
 */
const CHECK_VERDICT: Readonly<Record<string, Checks["state"]>> = {
	SUCCESS: "passing",
	FAILURE: "failing",
	ERROR: "failing",
	PENDING: "pending",
	EXPECTED: "pending",
};

/**
 * Which verdict each state a check run or a commit status can be in counts
 * toward. The two enums share some names (`FAILURE`, `PENDING`) and mean the
 * same by them, so one table reads both. A state not listed — passed, skipped,
 * neutral, stale — asks nothing of anybody and is counted only in the total.
 */
const CHECK_COUNTED_AS: Readonly<
	Record<string, "failing" | "pending" | undefined>
> = {
	FAILURE: "failing",
	ERROR: "failing",
	CANCELLED: "failing",
	TIMED_OUT: "failing",
	STARTUP_FAILURE: "failing",
	ACTION_REQUIRED: "failing",
	PENDING: "pending",
	EXPECTED: "pending",
	QUEUED: "pending",
	IN_PROGRESS: "pending",
	WAITING: "pending",
};

/**
 * What the pull request's CI says, from the rollup on its head commit.
 *
 * A pull request answered without its commits is a failure, as one without its
 * threads is: "no checks" is a claim, and the answer did not make it. A rollup
 * GitHub answered with a verdict this does not know is a failure too — a
 * verdict drawn as some other verdict would be a badge that lies.
 */
function checkSummary(node: GraphQlPull, where: string): Checks | undefined {
	const rollup = node.commits?.nodes[0]?.commit?.statusCheckRollup;
	if (!node.commits || (rollup && !rollup.contexts)) {
		throw new GitHubUnavailable({
			message: `GitHub did not list the head commit of ${where}.`,
			shown: `${where} の最新のコミットを GitHub が返しませんでした。`,
		});
	}
	if (!rollup) return undefined;
	const state = CHECK_VERDICT[rollup.state.toUpperCase()];
	if (!state) {
		throw new GitHubUnavailable({
			message: `GitHub said the CI of ${where} is ${rollup.state}, which DevHub does not know.`,
			shown: `${where} の CI の状態を DevHub が読み取れません（${rollup.state}）。`,
		});
	}
	const counts = [
		...(rollup.contexts?.checkRunCountsByState ?? []),
		...(rollup.contexts?.statusContextCountsByState ?? []),
	];
	const counted = (verdict: "failing" | "pending") =>
		counts
			.filter(
				(count) => CHECK_COUNTED_AS[count.state.toUpperCase()] === verdict,
			)
			.reduce((sum, count) => sum + count.count, 0);
	return {
		state,
		total: rollup.contexts?.totalCount ?? 0,
		failing: counted("failing"),
		pending: counted("pending"),
	};
}

/** An item node's Projects as `BOARDS` answers them. */
interface GraphQlBoards {
	readonly pageInfo?: { readonly hasNextPage?: boolean } | null;
	readonly nodes?:
		| readonly ({
				readonly project?: {
					readonly number?: number;
					readonly title?: string | null;
					readonly owner?: { readonly login?: string } | null;
				} | null;
				readonly status?: {
					readonly name?: string | null;
					readonly color?: string | null;
				} | null;
		  } | null)[]
		| null;
}

/** What is known of an item's Projects while GitHub has not answered them. */
export const BOARDS_UNREAD: ItemBoards = {
	boards: [],
	boardsUnread: "partial",
};

/**
 * The Projects `item` is on, with its lane on each. `partial` where GitHub did
 * not answer them, cut the list short, or gave a card on a Project the token
 * cannot read.
 */
export function boardsOf(item: unknown): ItemBoards {
	const items = (item as { projectItems?: GraphQlBoards | null } | null)
		?.projectItems;
	if (!items?.nodes) return BOARDS_UNREAD;
	const boards = items.nodes.map((one): ItemBoard | undefined => {
		const project = one?.project;
		const owner = project?.owner?.login;
		const number = project?.number;
		if (owner === undefined || number === undefined || number <= 0)
			return undefined;
		const lane = one?.status?.name ?? null;
		const color = one?.status?.color ?? undefined;
		return {
			ref: `${owner}/${String(number)}`,
			...(typeof project?.title === "string" ? { title: project.title } : {}),
			lane,
			...(lane === null || color === undefined ? {} : { color }),
		};
	});
	const whole =
		items.pageInfo?.hasNextPage !== true &&
		boards.every((board) => board !== undefined);
	return {
		boards: boards.filter((board) => board !== undefined),
		...(whole ? {} : { boardsUnread: "partial" as const }),
	};
}

/** An item's summary as either API spells it: the fields read, not checked. */
interface SaidSummary {
	readonly nodeId: unknown;
	readonly title: unknown;
	/** REST's `open`/`closed`, GraphQL's `OPEN`/`CLOSED`/`MERGED`. */
	readonly state: unknown;
	readonly draft: unknown;
	/** Whether it was merged, where `state` does not say. */
	readonly merged: boolean;
	/** `not_planned`, `NOT_PLANNED`. */
	readonly stateReason: unknown;
}

/** The one reading of a state, whichever API's word it is. */
function stateOf(said: string, draft: boolean, merged: boolean): ItemState {
	const word = said.toLowerCase();
	if (word === "merged" || (word === "closed" && merged)) return "merged";
	if (word === "closed") return "closed";
	return draft ? "draft" : "open";
}

/** Undefined for an answer that is not of an item. */
function summaryOf(said: SaidSummary): ItemSummary | undefined {
	const { nodeId, title, state } = said;
	if (
		typeof nodeId !== "string" ||
		typeof title !== "string" ||
		typeof state !== "string"
	)
		return undefined;
	const now = stateOf(state, said.draft === true, said.merged);
	const reason =
		typeof said.stateReason === "string"
			? said.stateReason.toLowerCase()
			: undefined;
	return {
		nodeId,
		title,
		state: now,
		...(now === "closed" &&
		(reason === "completed" ||
			reason === "not_planned" ||
			reason === "duplicate")
			? { stateReason: reason }
			: {}),
	};
}

/** How an item stands, as REST says it (`/issues/N`, `/pulls/N`, an entry of `/pulls`). */
export function restSummaryOf(body: unknown): ItemSummary | undefined {
	const item = body as Readonly<Record<string, unknown>> | null;
	return summaryOf({
		nodeId: item?.["node_id"],
		title: item?.["title"],
		state: item?.["state"],
		draft: item?.["draft"],
		merged: Boolean(item?.["merged_at"]),
		stateReason: item?.["state_reason"],
	});
}

/** The fields of an item's node `nodeSummaryOf` reads: `id title state`, `isDraft` of a pull request, `stateReason` of an Issue. */
export function nodeSummaryOf(node: unknown): ItemSummary | undefined {
	const item = node as Readonly<Record<string, unknown>> | null;
	return summaryOf({
		nodeId: item?.["id"],
		title: item?.["title"],
		state: item?.["state"],
		draft: item?.["isDraft"],
		merged: false,
		stateReason: item?.["stateReason"],
	});
}

/** `state` and `isDraft` of a pull request's node, where no more of it was asked. */
export function nodeStateOf(node: {
	readonly state?: unknown;
	readonly isDraft?: unknown;
}): ItemState | undefined {
	return typeof node.state === "string"
		? stateOf(node.state, node.isDraft === true, false)
		: undefined;
}
