/**
 * What GitHub answered, parsed (`githubQuery.ts` asks it): the items, the
 * pull requests' details, the registered Projects' titles and lanes, the
 * rate limit, and GitHub's complaints in words. It keeps nothing and judges
 * nothing.
 */

import { gitHubRefused } from "../shell/githubHttp.js";
import { asRecord } from "../../model/record.js";
import { PROJECT_SCOPE_FIX } from "../../model/projectStatus.js";
import { holdOn } from "../../model/githubBudget.js";
import { parseProjectRef } from "../../model/projectRef.js";
import {
	type GitHubItem,
	issueName,
	type ItemState,
	type KnownItem,
	linkKey,
	parseGitHubItemUrl,
	type PullState,
	type PullSummary,
} from "../../model/github.js";
import { type GraphQlError, saysRateLimit } from "../shell/githubGraphQl.js";
import {
	GitHubUnavailable,
	limitReached,
	gitHubBudgets,
} from "../shell/githubHttp.js";
import {
	boardsOf,
	nodeStateOf,
	nodeSummaryOf,
	pullSummaryOf,
} from "../shell/githubItemParts.js";
import { Refusal } from "../../model/refusal.js";
import { boardAlias, linkedAlias } from "./githubQuery.js";

/** The marker DevHub's comments open with: `[tag]`. */
const MARKER = String.raw`\[[\w-]+\]`;
/** A comment that opens with one. */
const MARKED = new RegExp(String.raw`^\s*${MARKER}`, "u");
/** Each line that opens with some, and those. */
const MARKED_LINES = new RegExp(String.raw`^\s*((?:${MARKER}\s*)+)`, "gmu");
const MARKERS = new RegExp(MARKER, "gu");

/** A lane of a registered Project: its Status field's option. */
export interface LaneOption {
	readonly id: string;
	readonly name: string;
}

/**
 * One answer of a pull request's details, asked by its node id: how it stood
 * then and its own part (`KnownItem.pull`).
 */
export interface PullReading {
	readonly nodeId: string;
	/** Which pull request it is, by the URL it gave. */
	readonly item: GitHubItem;
	readonly state: ItemState;
	readonly pull: PullState;
	/**
	 * Where its review threads go on past the page read (more than
	 * `ITEMS_PER_PAGE`): what `pull` says of them (`conversations`,
	 * `awaiting`, `commentMarkers`) is not whole. A reading so is a miss
	 * (`KnownItems.detailsOf`), and a read on demand pages through the rest
	 * (`readNow`).
	 */
	readonly threadsAfter?: string;
}

/** One answer, parsed. */
export interface GitHubReading {
	readonly viewer: string;
	/** The search's page, when it was asked. */
	readonly search?: {
		readonly items: readonly KnownItem[];
		readonly next: string | null;
		/** How many the whole search has, by GitHub's count. */
		readonly count?: number;
	};
	/** The linked items read by URL, by the URL asked (as asked). */
	readonly linked: ReadonlyMap<string, KnownItem>;
	/** The registered Projects looked at: their titles. */
	readonly titles: ReadonlyMap<string, string>;
	/** And their lanes, the Status field's options (absent: no such field). */
	readonly lanes: ReadonlyMap<string, readonly LaneOption[]>;
	readonly pulls: ReadonlyMap<string, PullReading>;
	/** GitHub's complaints that did not stop the answer (a Project it cannot read). */
	readonly problems: readonly string[];
	/** One of them is its rate limit's. */
	readonly limited: boolean;
}

// --- parsing ---------------------------------------------------------------------

export function nodes(value: unknown): Record<string, unknown>[] {
	const list = asRecord(value)?.["nodes"];
	return Array.isArray(list)
		? list.flatMap((one) => {
				const node = asRecord(one);
				return node === undefined ? [] : [node];
			})
		: [];
}

/**
 * What GitHub answered in place of what was asked, in its own words (`said`);
 * `limited`: its rate limit's refusal.
 */
export function githubRefused(
	said: readonly string[],
	limited: boolean,
): Error {
	const words = said.join("; ");
	if (limited)
		return limitReached(
			words,
			holdOn(gitHubBudgets().graphql, Date.now())?.until,
		);
	return new Refusal(words, gitHubRefused(words));
}

/** An Issue's URL as REST names it, or a refusal to write by anything else. */
export function issueOfUrl(url: string): {
	readonly owner: string;
	readonly repository: string;
	readonly number: number;
} {
	const item = parseGitHubItemUrl(url);
	if (item?.kind !== "issue")
		throw new Refusal(
			`Not a GitHub Issue: ${url}`,
			`${url} は GitHub の Issue ではありません。`,
		);
	return item;
}

export function str(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

export function login(value: unknown): string | undefined {
	return str(asRecord(value)?.["login"]);
}

/** Which item `node` is, by its URL. */
function itemIn(node: Record<string, unknown>): GitHubItem | undefined {
	return parseGitHubItemUrl(str(node["url"]) ?? "");
}

/** Whether two logins are one account; undefined (a deleted one) is nobody. */
export function sameLogin(a: string | undefined, b: string): boolean {
	return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

/** An Issue's `blockedBy`, when the answer holds all of it. */
function blockedByOf(
	node: Record<string, unknown>,
): Pick<KnownItem, "blockedBy"> {
	const list = asRecord(node["blockedBy"]);
	if (list === undefined || !Array.isArray(list["nodes"])) return {};
	if (asRecord(list["pageInfo"])?.["hasNextPage"] === true) return {};
	const blockedBy = nodes(list).map((one) => {
		const item = itemIn(one);
		const summary = nodeSummaryOf(one);
		return item && summary && { ...item, ...summary };
	});
	return blockedBy.every((one) => one !== undefined) ? { blockedBy } : {};
}

/** The keys of the items an item is one unit with, and whether they are all known. */
function linksOf(
	node: Record<string, unknown>,
	issue: boolean,
): Pick<KnownItem, "related" | "relatedUnknown"> {
	const closing = issue
		? "closedByPullRequestsReferences"
		: "closingIssuesReferences";
	const missing: string[] = [];
	const field = (name: string): Record<string, unknown>[] => {
		const value = asRecord(node[name]);
		if (value === undefined) missing.push(`${name} unread`);
		else if (
			asRecord(value["pageInfo"])?.["hasNextPage"] === true ||
			// `last:` cuts the earlier events off: a relation they made may
			// stand unseen, so the list is not known in full.
			asRecord(value["pageInfo"])?.["hasPreviousPage"] === true
		)
			missing.push(`${name} cut short`);
		return nodes(value);
	};
	// The Development box's events in order: the last one about a subject
	// says whether it is connected now.
	const connected = new Map<string, boolean>();
	for (const one of field("timelineItems")) {
		const url = str(asRecord(one["subject"])?.["url"]);
		if (url === undefined) continue;
		connected.delete(url);
		connected.set(url, str(one["__typename"]) !== "DisconnectedEvent");
	}
	const urls = [
		...field(closing).map((one) => str(one["url"])),
		...[...connected].flatMap(([url, on]) => (on ? [url] : [])),
	].flatMap((url) => (url === undefined ? [] : [url]));
	return {
		related: [...new Set(urls.map(linkKey))],
		...(missing.length === 0
			? {}
			: {
					relatedUnknown: `GitHub did not give its links in full (${missing.join(", ")})`,
				}),
	};
}

/**
 * An item's comments, when GitHub gave them. That the viewer wrote the last
 * one is its author's login alone: the person typing it and an agent posting
 * with their token are the same author to GitHub.
 */
function commentsOf(
	node: Record<string, unknown>,
	viewer: string,
): Pick<KnownItem, "comments"> {
	const comments = asRecord(node["comments"]);
	const count = comments?.["totalCount"];
	if (typeof count !== "number") return {};
	const last = nodes(comments)[0];
	const body = str(last?.["body"]) ?? "";
	const url = str(last?.["url"]);
	const author = login(last?.["author"]);
	return {
		comments: {
			count,
			...(last === undefined
				? {}
				: {
						last: {
							...(url === undefined ? {} : { url }),
							...(author === undefined ? {} : { author }),
							devhub: MARKED.test(body),
							mine: sameLogin(author, viewer),
						},
					}),
		},
	};
}

/**
 * An Issue or a pull request node, as `viewer` reads it; undefined for
 * anything else. Without its pull request's own part, which is asked for by
 * itself (`parseDetails`).
 */
export function parseItem(
	node: Record<string, unknown> | undefined,
	viewer: string,
): KnownItem | undefined {
	if (node === undefined) return undefined;
	const type = str(node["__typename"]);
	const item = itemIn(node);
	const summary = nodeSummaryOf(node);
	if (
		item === undefined ||
		summary === undefined ||
		(type !== "Issue" && type !== "PullRequest")
	)
		return undefined;
	const updatedAt = str(node["updatedAt"]);
	const assignees = nodes(node["assignees"]).flatMap((one) => login(one) ?? []);
	return {
		...item,
		...summary,
		assignees,
		assignedToMe: assignees.some((one) => sameLogin(one, viewer)),
		...commentsOf(node, viewer),
		...linksOf(node, type === "Issue"),
		...blockedByOf(node),
		...boardsOf(node),
		...(updatedAt === undefined ? {} : { updatedAt }),
	};
}

/**
 * A pull request's details; undefined where the answer lacks a part of what
 * was asked, which is then not read, never none.
 */
export function parseDetails(
	node: Record<string, unknown>,
	viewer: string,
): PullReading | undefined {
	const nodeId = str(node["id"]);
	const item = itemIn(node);
	const state = nodeStateOf(node);
	if (nodeId === undefined || item === undefined || state === undefined)
		return undefined;
	const said = pullSummaryIn(node, item);
	if (said === undefined) return undefined;
	const threads = threadsOf(node["reviewThreads"], viewer);
	const base = str(node["baseRefName"]);
	const headRepo = str(asRecord(node["headRepository"])?.["nameWithOwner"]);
	const headBranch = str(node["headRefName"]);
	const { additions, deletions } = node;
	return {
		nodeId,
		item,
		state,
		pull: {
			...said,
			awaiting: threads.awaiting,
			commentMarkers: threads.commentMarkers,
			// A deleted account is not the viewer.
			authoredByMe: sameLogin(login(node["author"]), viewer),
			...(typeof additions === "number" ? { additions } : {}),
			...(typeof deletions === "number" ? { deletions } : {}),
			...(base === undefined ? {} : { base }),
			...(headRepo === undefined ? {} : { headRepo }),
			...(headBranch === undefined ? {} : { headBranch }),
		},
		...(threads.after === undefined ? {} : { threadsAfter: threads.after }),
	};
}

/** `pullSummaryOf`, or nothing where the answer lacks a part of it. */
function pullSummaryIn(
	node: Record<string, unknown>,
	item: GitHubItem,
): PullSummary | undefined {
	try {
		return pullSummaryOf(node, issueName(item));
	} catch (error: unknown) {
		if (error instanceof GitHubUnavailable) return undefined;
		throw error;
	}
}

/** What a page of review threads tells (`REVIEW_THREADS`). */
interface ThreadsPage {
	/** How many threads are on it. */
	readonly count: number;
	readonly unresolved: number;
	/** The unresolved ones whose last comment is not the viewer's (a deleted account's is not). */
	readonly awaiting: number;
	/** The bracketed markers at the start of lines of the unresolved threads' first comments. */
	readonly commentMarkers: readonly string[];
	/** Where the threads go on (a next page); absent: the last page. */
	readonly after?: string;
}

function threadsOf(value: unknown, viewer: string): ThreadsPage {
	const unresolved = nodes(value).filter((one) => one["isResolved"] === false);
	const pageInfo = asRecord(asRecord(value)?.["pageInfo"]);
	const after =
		pageInfo?.["hasNextPage"] === true ? str(pageInfo["endCursor"]) : undefined;
	return {
		count: nodes(value).length,
		unresolved: unresolved.length,
		awaiting: unresolved.filter(
			(one) => !sameLogin(login(nodes(one["latest"])[0]?.["author"]), viewer),
		).length,
		// A thread is opened by its first comment; one GitHub answers with no
		// body has no markers.
		commentMarkers: markersOf(
			unresolved.map((one) => str(nodes(one["comments"])[0]?.["body"]) ?? ""),
		),
		...(after === undefined ? {} : { after }),
	};
}

function markersOf(bodies: readonly string[]): readonly string[] {
	return [
		...new Set(
			bodies.flatMap((body) =>
				[...body.matchAll(MARKED_LINES)].flatMap(
					(line) => line[1]?.match(MARKERS) ?? [],
				),
			),
		),
	];
}

/** Details with the next page of their review threads laid on. */
export function withThreadsPage(
	details: PullReading,
	page: ThreadsPage,
): PullReading {
	const { threadsAfter: _read, pull, ...rest } = details;
	const { unresolved, uncounted } = pull.conversations;
	return {
		...rest,
		pull: {
			...pull,
			conversations: {
				unresolved: unresolved + page.unresolved,
				uncounted: Math.max(0, uncounted - page.count),
			},
			awaiting: (pull.awaiting ?? 0) + page.awaiting,
			commentMarkers: [
				...new Set([...(pull.commentMarkers ?? []), ...page.commentMarkers]),
			],
		},
		...(page.after === undefined ? {} : { threadsAfter: page.after }),
	};
}

/** The page of review threads a `reviewThreadsQuery` answer holds. */
export function parseThreadsPage(
	answer: { readonly data?: unknown },
	id: string,
	viewer: string,
): ThreadsPage | undefined {
	const list = asRecord(answer.data)?.["pulls"];
	const node = Array.isArray(list) ? asRecord(list[0]) : undefined;
	if (node === undefined || str(node["id"]) !== id) return undefined;
	if (asRecord(node["reviewThreads"]) === undefined) return undefined;
	return threadsOf(node["reviewThreads"], viewer);
}

/** What a missing `read:project` scope is fixed with. */
export const MISSING_SCOPE_FIX = `${PROJECT_SCOPE_FIX} (Projects need the read:project scope)`;

/** What the request asked, by the names its answer's fields carry. */
export interface AskedNames {
	/** The registered Projects looked at (`p0` is the first). */
	readonly boards: readonly string[];
	/** The linked items' URLs (`l0` is the first). */
	readonly linked: readonly string[];
}

/**
 * One of GitHub's complaints, saying where it is from: the Project its
 * `path` names (`p0`), the search, a linked item (`l0`), the pull request
 * details, or the whole request.
 */
export function problemOf(error: GraphQlError, asked: AskedNames): string {
	const head = error.path?.[0];
	const board = asked.boards.find((_, index) => head === boardAlias(index));
	const link = asked.linked.find((_, index) => head === linkedAlias(index));
	const where =
		board !== undefined
			? `Project ${board}`
			: link !== undefined
				? `linked item ${link}`
				: head === "search"
					? "searching"
					: head === "pulls"
						? "pull request details"
						: undefined;
	const scope =
		error.type === "INSUFFICIENT_SCOPES" ||
		/read:project/u.test(error.message ?? "");
	const message = error.message ?? error.type ?? "an error without a message";
	return [
		where === undefined ? `GitHub: ${message}` : `${where}: ${message}`,
		...(scope ? [MISSING_SCOPE_FIX] : []),
	].join(" — ");
}

/**
 * An answer, as the source reads it. Throws when it has no data at all, or
 * not the search it was asked: nothing found is an answer, no search is not.
 */
export function parseReading(
	answer: {
		readonly data?: unknown;
		readonly errors?: readonly GraphQlError[] | null;
	},
	asked: AskedNames & { readonly search: boolean },
): GitHubReading {
	const data = asRecord(answer.data);
	const errors = answer.errors ?? [];
	const problems = errors.map((one) => problemOf(one, asked));
	const limited = errors.some(saysRateLimit);
	const viewer = login(data?.["viewer"]);
	if (data === undefined || viewer === undefined)
		throw problems.length > 0
			? githubRefused(problems, limited)
			: new Refusal(
					"GitHub answered without data.",
					"GitHub からの応答に中身がありませんでした。",
				);
	const found = asRecord(data["search"]);
	if (asked.search && found === undefined)
		throw problems.length > 0
			? githubRefused(problems, limited)
			: new Refusal(
					"GitHub answered without the search's result.",
					"GitHub からの応答に検索の結果がありませんでした。",
				);
	const titles = new Map<string, string>();
	const lanes = new Map<string, readonly LaneOption[]>();
	for (const [index, board] of asked.boards.entries()) {
		const at = boardAlias(index);
		const project = asRecord(asRecord(data[at])?.["projectV2"]);
		if (project !== undefined) {
			titles.set(board, str(project["title"]) ?? board);
			const options = asRecord(project["field"])?.["options"];
			if (Array.isArray(options))
				lanes.set(
					board,
					(options as unknown[]).flatMap((one): LaneOption[] => {
						const option = asRecord(one as Record<string, unknown>);
						const id = str(option?.["id"]);
						const name = str(option?.["name"]);
						return id === undefined || name === undefined ? [] : [{ id, name }];
					}),
				);
			continue;
		}
		// Said only when GitHub did not: an owner it does not know, or a
		// Project the token cannot see, is answered as nothing at all.
		if (!errors.some((one) => one.path === undefined || one.path[0] === at))
			problems.push(
				`Project ${board}: GitHub answered no such Project (no owner ${JSON.stringify(parseProjectRef(board)?.owner ?? board)}, or no Project ${String(parseProjectRef(board)?.number ?? "")} this token can read)`,
			);
	}
	const linked = new Map<string, KnownItem>();
	for (const [index, url] of asked.linked.entries()) {
		const item = parseItem(asRecord(data[linkedAlias(index)]), viewer);
		if (item !== undefined) linked.set(url, item);
	}
	let search: GitHubReading["search"];
	if (asked.search) {
		const pageInfo = asRecord(found?.["pageInfo"]);
		search = {
			items: nodes(found).flatMap((node) => {
				const item = parseItem(node, viewer);
				return item === undefined ? [] : [item];
			}),
			next:
				pageInfo?.["hasNextPage"] === true
					? (str(pageInfo["endCursor"]) ?? null)
					: null,
			...(typeof found?.["issueCount"] === "number"
				? { count: found["issueCount"] }
				: {}),
		};
	}
	const pulls = new Map<string, PullReading>();
	for (const one of Array.isArray(data["pulls"]) ? data["pulls"] : []) {
		const node = asRecord(one);
		const details = node === undefined ? undefined : parseDetails(node, viewer);
		if (details !== undefined) pulls.set(details.nodeId, details);
	}
	return {
		viewer,
		...(search === undefined ? {} : { search }),
		linked,
		titles,
		lanes,
		pulls,
		problems,
		limited,
	};
}
