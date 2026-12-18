/**
 * The GitHub source: the items — Issues and pull requests alike — the
 * invariant (`invariant.ts`) is read off. Read with GraphQL; what it writes
 * — an Issue's "blocked by" (`writeBlockedBy`), for the sync of the plan's
 * dependencies (`OrchestratorService`, `model/issueDependencies.ts`), and a
 * workflow's Project placement (`changeWorkflowPlacement`) — is written
 * with REST, a budget apart from GraphQL's (`docs/orchestrator.md`, "What
 * DevHub reads from GitHub"). An
 * Issue is read with its blockers (`blockedBy`, `MAX_BLOCKED_BY`): what
 * the sync reads, on every reading.
 *
 * **What is read.** The population is asked of GitHub directly: one search,
 * `is:open assignee:@me archived:false` (`SEARCH_QUERY`, 100 a page — one
 * page, as a rule), giving each open Issue and pull request assigned to the
 * viewer with its state, assignees and the Projects it is on (its
 * `projectItems`, each with its lane, the Status field). An item is in the
 * population when one of those is a registered Project (`[orchestrator.github]
 * projects`); an item on several is one item, with a lane on each. An Issue
 * and a pull request are one thing here, an **item**: a pull request is an
 * item as an Issue is, whether or not an Issue goes with it. No Project is
 * read in full: a Project of thousands of cards (Done, closed) costs
 * nothing more than one of ten.
 *
 * **Projects only add the population.** With no Project registered nothing
 * is searched — the population is empty, and known so once a pass is in —
 * and everything else is read as ever: the items the open tasks link, and
 * their pull requests' details. DevHub works without a Project; one
 * registered makes the items assigned to the viewer on it candidate tasks.
 *
 * The items the open tasks link (`linked`) that the search did not give —
 * closed, merged, not assigned to the viewer — are read by URL
 * (`resource(url:)`, `MAX_LINKED_ITEMS` a batch, `linkedBatches` a pass),
 * so a task's merged pull request or closed Issue is seen (staleness, a
 * gate met). Every capped list (these, the pull requests' details) is
 * read fairly (`fairPick`): never read first, then the
 * least recently read, ties at random.
 *
 * **Read on demand, transparently.** Conceptually DevHub reads GitHub every
 * time; the passes and what they keep only make that rarer. So a linked
 * item the passes have not read — never, or not again for `UNREAD_PASSES`
 * passes — is due a read now (`due`): the loop reads it on demand as it
 * sweeps the tasks (`readNow`, as an operation does), each at most once a
 * pass, `MAX_LINKED_ITEMS` a pass in all, never two at once for one card.
 * So is a pull request a task links whose details are not cached (the
 * passes read open ones' only): its details are kept whatever its state
 * while a task links it, and ones older than its item in another state
 * are a miss (`#detailsOf`). "Not read" is only a read in flight.
 * The rate limit holds them until its reset (said, `held`); a read that
 * was tried and failed is what the loop raises, with GitHub's words —
 * never being unread alone.
 *
 * For each item, its pull request — a pull request item's own, an Issue's
 * the one that closes it (the open one, else the latest) — with the review
 * decision, unresolved conversations and checks (`nodes(ids:)` for at most
 * `MAX_WATCHED_PULLS` open pull requests the last pass named): read once a
 * pass, with its first page, never with every page.
 *
 * **One request per tick**, never two in flight, no `gh` subcommands (the
 * token is `gh auth token`'s, read as the Workspace watcher reads it, and the
 * request goes through the same client, `postGraphQl`). A **pass** is the
 * search's pages (one, as a rule), the first carrying the extras — the pull
 * request details, the linked items, and a look at each registered Project
 * (its title, or that GitHub has no such Project) — and the population is
 * known once its last page is read. With no Project registered a pass is
 * its extras alone: one request, and no search. Only when the pass found
 * what the extras did not cover yet (at launch: the pull requests just
 * named) does one request of extras alone follow it. So a pass is about
 * one request.
 *
 * **Never silently unread.** Until the population is known, `state()` says
 * what is being read (`reading`: the search, and its page), and every
 * complaint names where it is from (`problem`: `Project acme/7: …`,
 * `searching: …`, `pull request details: …`, GitHub's own words) — a
 * Project GitHub answers as nothing (no such owner, no such Project, one the
 * token cannot see) included, and a missing `read:project` scope (which
 * `projectItems` needs) says how to add it.
 *
 * **The interval** is between passes: a pass's further pages, and the one
 * request of extras, follow the last answer at once (still one at a time);
 * a complete pass waits `[orchestrator.github] interval`. Either only ever
 * backs off (`nextDelay`): slower as `remaining` falls (mid-pass too: then
 * at the interval's pace), paused until `resetAt` when it is low, doubling
 * after a failure. A pass has a bounded number of requests, so nothing
 * here asks again and again at once.
 *
 * **It says nothing itself**: no event comes from here. What it read is
 * state (`items`), and the invariant reads it on every poll (`polled`).
 *
 * **The mode does not reach it.** It reads while there is an orchestrator,
 * whatever the mode: off pauses what DevHub does, not what it reads
 * (`docs/orchestrator.md`, "Modes"), so the board stays current while off
 * and the turn-on acts on fresh facts. Stopping (no orchestrator) forgets.
 */

import { CARD_GONE_TYPES, CardGoneError } from "./cardGone.js";
import {
	parseInterval,
	parseProjectRef,
} from "../../model/orchestratorSettings.js";
import { describeFailure } from "../../model/describeFailure.js";
import { parseGitHubItemUrl } from "../../model/github.js";
import type { GraphQlError } from "../shell/github.js";
import { repoPath, type RestAnswer } from "../shell/githubRest.js";
import {
	GitHubFreshness,
	type FreshnessRound,
	type TrackedItem,
} from "./githubFreshness.js";
import type { EventItem } from "./events.js";
import type { PollPace } from "../shell/pollCadence.js";
import {
	issueUrlKey,
	type ItemComments,
	type ItemFacts,
	type PullFacts,
} from "./invariant.js";
import type { WorkflowPlacementChange } from "../../model/projectWorkflow.js";

// --- what is read --------------------------------------------------------------

/** A pull request an Issue names as closing it, or a pull request item itself. */
export interface ItemPull {
	readonly id: string;
	readonly item: EventItem;
	readonly state: "OPEN" | "CLOSED" | "MERGED";
	readonly draft: boolean;
}

/** A Project an item is on, and its lane there. */
export interface ItemBoard {
	/** `owner/number`, as GitHub names it. */
	readonly ref: string;
	readonly title?: string;
	/** The Status field's option; null when none is set. */
	readonly lane: string | null;
}

/** An Issue blocking another, as GitHub gave it. */
export interface ItemBlocker {
	readonly id: string;
	readonly url: string;
	readonly title?: string;
	readonly open: boolean;
}

/**
 * One "blocked by" relation to put on GitHub or take off: the blocked
 * Issue's URL and its blocker's.
 */
export interface BlockedByWrite {
	readonly kind: "add" | "remove";
	readonly blocked: string;
	readonly blocker: string;
}

/** A lane of a registered Project: its Status field's option. */
export interface LaneOption {
	readonly id: string;
	readonly name: string;
}

/** One item (Issue or pull request) as read. */
export interface ReadItem {
	readonly kind: "issue" | "pr";
	/** Its node id. */
	readonly id: string;
	readonly item: EventItem;
	readonly state: "OPEN" | "CLOSED" | "MERGED";
	readonly draft: boolean;
	readonly assignees: readonly string[];
	/**
	 * GitHub's `updatedAt`: moved by a comment, a review, a thread, a label,
	 * an assignee, a push (a `changed:` gate reads it).
	 */
	readonly updatedAt?: string;
	/** An Issue closed: why (`stateReason`, lower case), when GitHub says. */
	readonly stateReason?: "completed" | "not_planned" | "duplicate";
	/**
	 * Its conversation comments (not review threads): how many, and the
	 * last — whether the viewer wrote it is told with the viewer
	 * (`#factsOf`).
	 */
	readonly comments?: ReadComments;
	/**
	 * The URLs of the items it is related to, as GitHub says: an Issue's
	 * closing pull requests, a pull request's closing Issues (`Fixes #n`
	 * included), and either side's Development connections still standing
	 * (a disconnect drops one). A task's card tree is built from them
	 * (`model/cardTree.ts`).
	 */
	readonly links?: readonly string[];
	/**
	 * `links` is not known in full: GitHub did not answer one of its link
	 * fields, or cut it short. Why, in words.
	 */
	readonly linksUnknown?: string;
	/**
	 * An Issue's blockers (GitHub's "blocked by"), when GitHub gave the list
	 * in full; absent otherwise (a pull request, an answer without it, one
	 * cut short), so nothing is judged from part of it.
	 */
	readonly blockedBy?: readonly ItemBlocker[];
	/** Every Project it is on (registered or not), with its lane on each. */
	readonly boards: readonly ItemBoard[];
	/**
	 * `boards` is not all of them: GitHub did not answer its Projects (a
	 * scope missing), cut the list short (more than `MAX_ITEM_PROJECTS`), or
	 * gave a card on a Project the token cannot read. Its being on no
	 * registered Project is then not known.
	 */
	readonly boardsPartial?: true;
}

/** A pull request's review state. */
export interface PullDetails {
	readonly id: string;
	readonly state: "OPEN" | "CLOSED" | "MERGED";
	readonly draft: boolean;
	readonly reviewDecision: string | null;
	readonly unresolved: number;
	/** The login of each unresolved thread's last comment's author (null: unknown). */
	readonly lastAuthors: readonly (string | null)[];
	/** The head commit's rollup: SUCCESS, FAILURE, ERROR, PENDING, EXPECTED. */
	readonly checks: string | null;
	/** The head commit's oid, when read. */
	readonly head?: string;
	/** Its diff, in lines: two scalar fields in the same query, free. */
	readonly additions?: number;
	readonly deletions?: number;
	/** The branch it is to merge into. */
	readonly base?: string;
	/** `owner/name` of the repository its head is in: a fork's, or its own. */
	readonly headRepo?: string;
	readonly headBranch?: string;
	/** Its author's login; null: none (a deleted account), never the viewer. */
	readonly author: string | null;
	/** The markers of its unresolved threads read so far (`threadsAfter`). */
	readonly commentMarkers: readonly string[];
	/**
	 * Where its review threads go on past the page read (more than
	 * `ITEMS_PER_PAGE`): the threads' facts (`unresolved`, `lastAuthors`,
	 * `commentMarkers`) are not whole. Details so are a miss (`#detailsOf`),
	 * and a read on demand pages through the rest (`readNow`).
	 */
	readonly threadsAfter?: string;
}

export interface RateLimit {
	readonly cost: number;
	readonly remaining: number;
	readonly limit: number;
	/** ms since the epoch. */
	readonly resetAt: number;
}

/** One answer, parsed. */
export interface GitHubReading {
	readonly viewer: string;
	readonly rateLimit?: RateLimit;
	/** The search's page, when it was asked. */
	readonly search?: {
		readonly items: readonly ReadItem[];
		readonly next: string | null;
	};
	/** The linked items read by URL, by the URL asked (as asked). */
	readonly linked: ReadonlyMap<string, ReadItem>;
	/** The registered Projects looked at: their titles. */
	readonly titles: ReadonlyMap<string, string>;
	/** And their lanes, the Status field's options (absent: no such field). */
	readonly lanes: ReadonlyMap<string, readonly LaneOption[]>;
	readonly pulls: ReadonlyMap<string, PullDetails>;
	/** GitHub's complaints that did not stop the answer (a Project it cannot read). */
	readonly problems: readonly string[];
}

// --- the query -------------------------------------------------------------------

/** The population, as GitHub's search says it. */
export const SEARCH_QUERY = "is:open assignee:@me archived:false";
/** One page of the search. */
export const ITEMS_PER_PAGE = 100;
/** How many pull requests have their details read in a request. */
export const MAX_WATCHED_PULLS = 50;
/** How many linked items outside the search are read by URL in a request. */
export const MAX_LINKED_ITEMS = 20;
/** How many connected items an item's links are read for. */
export const MAX_ITEM_LINKS = 10;
/** An Issue's blockers read with it; one past it leaves the list unjudged. */
export const MAX_BLOCKED_BY = 20;
/** How many Projects an item's lanes are read on. */
export const MAX_ITEM_PROJECTS = 20;
/**
 * How many batches of `MAX_LINKED_ITEMS` one pass may read at most, while
 * the rate limit is healthy (`linkedBatches`). A batch costs about one
 * point (GitHub's cost: one request per connection asked per parent —
 * assignees, closing references, timeline, projectItems: 4 an item, 80 a
 * batch, /100), so five batches cost a pass about 4 points more.
 */
export const MAX_LINKED_BATCHES = 5;
/**
 * Passes after which a linked item read once and not read again by a pass
 * (the cap, GitHub's errors) is stale: due a read on demand (`due`).
 */
export const UNREAD_PASSES = 3;
/** How long an on-demand read of one card (`readNow`) may take. */
export const READ_NOW_TIMEOUT_MS = 20_000;

/**
 * `n` of `candidates`, fairly: the ones never read first, then the least
 * recently read (oldest `readAt`); ties broken by `random`.
 */
export function fairPick(
	candidates: readonly string[],
	readAt: ReadonlyMap<string, number>,
	n: number,
	random: () => number,
): string[] {
	return candidates
		.map((one) => ({ one, at: readAt.get(one), tie: random() }))
		.sort((a, b) =>
			a.at === b.at
				? a.tie - b.tie
				: a.at === undefined
					? -1
					: b.at === undefined
						? 1
						: a.at - b.at,
		)
		.slice(0, Math.max(0, n))
		.map(({ one }) => one);
}

/**
 * How many `MAX_LINKED_ITEMS` batches a pass reads for `uncovered` items:
 * one, and more (up to `MAX_LINKED_BATCHES`) only while the rate limit is
 * known and at least half left — the same share `nextDelay` reads the
 * rest of a pass at once by.
 */
export function linkedBatches(
	uncovered: number,
	rate: RateLimit | undefined,
): number {
	const wanted = Math.max(1, Math.ceil(uncovered / MAX_LINKED_ITEMS));
	if (rate === undefined || rate.limit <= 0) return 1;
	if (rate.remaining / rate.limit < 0.5) return 1;
	return Math.min(MAX_LINKED_BATCHES, wanted);
}

/**
 * The linked items the passes have not read — never, or not again for
 * `UNREAD_PASSES` passes — and the ones of them to read on demand now
 * (`GitHubItemSource.due`).
 */
export interface LinkedDue {
	/**
	 * To read now (`readNow`): not in flight, not tried this pass, at most
	 * `MAX_LINKED_ITEMS` a pass in all. Empty while `held`.
	 */
	readonly read: readonly string[];
	/** Every one unread or stale now, read now or not. */
	readonly unread: readonly string[];
	/** Why none is read now: the rate limit, and when it resets. */
	readonly held?: string;
}

const BOARDS = `projectItems(first:${String(MAX_ITEM_PROJECTS)}, includeArchived:false){ pageInfo{ hasNextPage } nodes{
        status: fieldValueByName(name:"Status"){ ... on ProjectV2ItemFieldSingleSelectValue{ name } }
        project{ number title owner{ ... on Organization{ login } ... on User{ login } } } } }`;

/**
 * The Issues and pull requests GitHub's Development box connects to an item,
 * and disconnects again: the events in order, so a relation whose last
 * event is a DisconnectedEvent is dropped (`linksOf`).
 */
const CONNECTED = `timelineItems(itemTypes:[CONNECTED_EVENT, DISCONNECTED_EVENT], last:${String(MAX_ITEM_LINKS)}){ pageInfo{ hasPreviousPage }
        nodes{ __typename ... on ConnectedEvent{ subject{ ... on Issue{ url } ... on PullRequest{ url } } }
          ... on DisconnectedEvent{ subject{ ... on Issue{ url } ... on PullRequest{ url } } } } }`;

const BLOCKED_BY = `blockedBy(first:${String(MAX_BLOCKED_BY)}){ pageInfo{ hasNextPage } nodes{ id url title state } }`;

/** An item's last conversation comment and how many it has (comment events). */
const COMMENTS = `comments(last:1){ totalCount nodes{ url body author{ login } } }`;

const ITEM_FIELDS = `__typename
    ... on Issue{ id number title url state stateReason updatedAt repository{ nameWithOwner } ${COMMENTS}
      assignees(first:10){ nodes{ login } }
      closedByPullRequestsReferences(first:5, includeClosedPrs:true){ pageInfo{ hasNextPage }
        nodes{ id number title url state isDraft repository{ nameWithOwner } } }
      ${BLOCKED_BY}
      ${CONNECTED} ${BOARDS} }
    ... on PullRequest{ id number title url state isDraft updatedAt repository{ nameWithOwner } ${COMMENTS}
      assignees(first:10){ nodes{ login } }
      closingIssuesReferences(first:10){ pageInfo{ hasNextPage } nodes{ url } }
      ${CONNECTED} ${BOARDS} }`;

/** A page of a pull request's review threads: what each one tells. */
const REVIEW_THREADS = `pageInfo{ hasNextPage endCursor } nodes{ isResolved comments(first:1){ nodes{ body } } latest: comments(last:1){ nodes{ author{ login } } } }`;

/**
 * A pull request's details, whole: one shape whoever reads them (a pass,
 * a read on demand) and whether workflows are configured or not, so a
 * fact a reader uses is never missing from details that were read
 * (statiolake/project-items#171).
 */
const PULL_DETAILS = `id state isDraft reviewDecision additions deletions
    baseRefName headRepository{ nameWithOwner } headRefName author{ login }
    reviewThreads(first:${String(ITEMS_PER_PAGE)}){ ${REVIEW_THREADS} }
    commits(last:1){ nodes{ commit{ oid statusCheckRollup{ state } } } }`;

/** The next page of pull request `id`'s review threads, after `after`. */
export function reviewThreadsQuery(
	id: string,
	after: string,
): { readonly query: string; readonly variables: Record<string, unknown> } {
	return {
		query: `query($pulls:[ID!]!,$after:String){
  viewer{ login }
  rateLimit{ cost remaining limit resetAt }
  pulls: nodes(ids:$pulls){ ... on PullRequest{ id reviewThreads(first:${String(ITEMS_PER_PAGE)}, after:$after){ ${REVIEW_THREADS} } } }
}`,
		variables: { pulls: [id], after },
	};
}

/** What one request asks: any of the search's page, and the extras. */
export interface GitHubAsk {
	/** The search's page: where it starts (null: the first). */
	readonly search?: { readonly after: string | null };
	/** The registered Projects to look at (title, or that there is none). */
	readonly boards?: readonly {
		readonly owner: string;
		readonly number: number;
	}[];
	/** Linked items' URLs, read by URL. */
	readonly linked?: readonly string[];
	/** Pull request node ids, for their details. */
	readonly pulls?: readonly string[];
	/** GitHub refused `blockedBy` once: the Issues are read without it. */
	readonly noBlockedBy?: true;
}

/** The one request of a tick. */
export function githubQuery(ask: GitHubAsk): {
	readonly query: string;
	readonly variables: Record<string, unknown>;
} {
	const declarations: string[] = [];
	const selections: string[] = [];
	const variables: Record<string, unknown> = {};
	const ITEM =
		ask.noBlockedBy === true
			? ITEM_FIELDS.replace(BLOCKED_BY, "")
			: ITEM_FIELDS;
	if (ask.search !== undefined) {
		declarations.push("$q:String!", "$after:String");
		variables["q"] = SEARCH_QUERY;
		variables["after"] = ask.search.after;
		selections.push(
			`search(type:ISSUE, query:$q, first:${String(ITEMS_PER_PAGE)}, after:$after){
    pageInfo{ hasNextPage endCursor } nodes{ ${ITEM} } }`,
		);
	}
	for (const [index, board] of (ask.boards ?? []).entries()) {
		const at = String(index);
		declarations.push(`$o${at}:String!`, `$n${at}:Int!`);
		variables[`o${at}`] = board.owner;
		variables[`n${at}`] = board.number;
		selections.push(
			`p${at}: repositoryOwner(login:$o${at}){ ... on ProjectV2Owner{ projectV2(number:$n${at}){ title field(name:"Status"){ ... on ProjectV2SingleSelectField{ options{ id name } } } } } }`,
		);
	}
	for (const [index, url] of (ask.linked ?? []).entries()) {
		const at = String(index);
		declarations.push(`$u${at}:URI!`);
		variables[`u${at}`] = url;
		selections.push(`l${at}: resource(url:$u${at}){ ${ITEM} }`);
	}
	if ((ask.pulls ?? []).length > 0) {
		declarations.push("$pulls:[ID!]!");
		variables["pulls"] = ask.pulls;
		selections.push(
			`pulls: nodes(ids:$pulls){ ... on PullRequest{ ${PULL_DETAILS} } }`,
		);
	}
	const query = `query${declarations.length === 0 ? "" : `(${declarations.join(",")})`}{
  viewer{ login }
  rateLimit{ cost remaining limit resetAt }
  ${selections.join("\n  ")}
}`;
	return { query, variables };
}

// --- parsing ---------------------------------------------------------------------

type Json = Record<string, unknown>;

function record(value: unknown): Json | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Json)
		: undefined;
}

function nodes(value: unknown): Json[] {
	const list = record(value)?.["nodes"];
	return Array.isArray(list)
		? list.flatMap((one) => {
				const node = record(one);
				return node === undefined ? [] : [node];
			})
		: [];
}

/** An Issue's URL as REST names it, or a refusal to write by anything else. */
function issueOfUrl(url: string): {
	readonly owner: string;
	readonly repository: string;
	readonly number: number;
} {
	const item = parseGitHubItemUrl(url);
	if (item?.kind !== "issue") throw new Error(`Not a GitHub Issue: ${url}`);
	return item;
}

function str(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function num(value: unknown): number {
	return typeof value === "number" ? value : 0;
}

function login(value: unknown): string | undefined {
	return str(record(value)?.["login"]);
}

function itemOf(node: Json): EventItem {
	return {
		repo: str(record(node["repository"])?.["nameWithOwner"]) ?? "",
		number: num(node["number"]),
		...(str(node["title"]) === undefined ? {} : { title: str(node["title"])! }),
		...(str(node["url"]) === undefined ? {} : { url: str(node["url"])! }),
	};
}

function itemState(value: unknown): "OPEN" | "CLOSED" | "MERGED" {
	const state = str(value)?.toUpperCase();
	return state === "MERGED" ? "MERGED" : state === "CLOSED" ? "CLOSED" : "OPEN";
}

function boardsOf(node: Json): ItemBoard[] {
	return nodes(node["projectItems"]).flatMap((one): ItemBoard[] => {
		const project = record(one["project"]);
		const owner = login(project?.["owner"]);
		const number = num(project?.["number"]);
		if (owner === undefined || number <= 0) return [];
		const title = str(project?.["title"]);
		return [
			{
				ref: `${owner}/${String(number)}`,
				...(title === undefined ? {} : { title }),
				lane: str(record(one["status"])?.["name"]) ?? null,
			},
		];
	});
}

/** An Issue's `blockedBy`, when the answer holds all of it. */
function blockedByOf(node: Json): { readonly blockedBy?: ItemBlocker[] } {
	const list = record(node["blockedBy"]);
	if (list === undefined || !Array.isArray(list["nodes"])) return {};
	if (record(list["pageInfo"])?.["hasNextPage"] === true) return {};
	return {
		blockedBy: nodes(list).flatMap((one) => {
			const id = str(one["id"]);
			const url = str(one["url"]);
			const title = str(one["title"]);
			return id === undefined || url === undefined
				? []
				: [
						{
							id,
							url,
							...(title === undefined ? {} : { title }),
							open: str(one["state"]) === "OPEN",
						},
					];
		}),
	};
}

/**
 * Whether `boardsOf` is every Project the item is on: the list answered,
 * not cut short, and each card's Project readable.
 */
function boardsInFull(node: Json): boolean {
	const items = record(node["projectItems"]);
	if (items === undefined || !Array.isArray(items["nodes"])) return false;
	if (record(items["pageInfo"])?.["hasNextPage"] === true) return false;
	return (items["nodes"] as unknown[]).every((one) => {
		const project = record(record(one)?.["project"]);
		return (
			login(project?.["owner"]) !== undefined && num(project?.["number"]) > 0
		);
	});
}

/** The URLs an item is one unit with, and whether they are all known. */
function linksOf(
	node: Json,
	issue: boolean,
): { links: string[]; linksUnknown?: string } {
	const closing = issue
		? "closedByPullRequestsReferences"
		: "closingIssuesReferences";
	const missing: string[] = [];
	const field = (name: string): Json[] => {
		const value = record(node[name]);
		if (value === undefined) missing.push(`${name} unread`);
		else if (
			record(value["pageInfo"])?.["hasNextPage"] === true ||
			// `last:` cuts the earlier events off: a relation they made may
			// stand unseen, so the list is not known in full.
			record(value["pageInfo"])?.["hasPreviousPage"] === true
		)
			missing.push(`${name} cut short`);
		return nodes(value);
	};
	// The Development box's events in order: the last one about a subject
	// says whether it is connected now.
	const connected = new Map<string, boolean>();
	for (const one of field("timelineItems")) {
		const url = str(record(one["subject"])?.["url"]);
		if (url === undefined) continue;
		connected.delete(url);
		connected.set(url, str(one["__typename"]) !== "DisconnectedEvent");
	}
	const urls = [
		...field(closing).map((one) => str(one["url"])),
		...[...connected].flatMap(([url, on]) => (on ? [url] : [])),
	].flatMap((url) => (url === undefined ? [] : [url]));
	return {
		links: [...new Set(urls)],
		...(missing.length === 0
			? {}
			: {
					linksUnknown: `GitHub did not give its links in full (${missing.join(", ")})`,
				}),
	};
}

/** An item's comments as read, before the viewer is known (`ItemComments`). */
export interface ReadComments {
	readonly count: number;
	readonly last?: Omit<NonNullable<ItemComments["last"]>, "mine">;
}

/** An item's comments, when GitHub gave them. */
function commentsOf(node: Json): { comments?: ReadComments } {
	const comments = record(node["comments"]);
	const count = comments?.["totalCount"];
	if (typeof count !== "number") return {};
	const last = nodes(comments)[0];
	const body = str(last?.["body"]) ?? "";
	return {
		comments: {
			count,
			...(last === undefined
				? {}
				: {
						last: {
							...(str(last["url"]) === undefined
								? {}
								: { url: str(last["url"])! }),
							...(login(record(last["author"]) ?? {}) === undefined
								? {}
								: { author: login(record(last["author"]) ?? {})! }),
							devhub: /^\s*\[[\w-]+\]/u.test(body),
						},
					}),
		},
	};
}

/** An Issue or a pull request node, as read; undefined for anything else. */
export function parseItem(node: Json | undefined): ReadItem | undefined {
	if (node === undefined) return undefined;
	const type = str(node["__typename"]);
	const id = str(node["id"]);
	if (id === undefined || (type !== "Issue" && type !== "PullRequest"))
		return undefined;
	return {
		kind: type === "Issue" ? "issue" : "pr",
		id,
		item: itemOf(node),
		state: itemState(node["state"]),
		draft: node["isDraft"] === true,
		assignees: nodes(node["assignees"]).flatMap((one) => {
			const name = login(one);
			return name === undefined ? [] : [name];
		}),
		...commentsOf(node),
		...linksOf(node, type === "Issue"),
		...blockedByOf(node),
		boards: boardsOf(node),
		...(str(node["updatedAt"]) === undefined
			? {}
			: { updatedAt: str(node["updatedAt"])! }),
		...(() => {
			const reason = str(node["stateReason"])?.toLowerCase();
			return reason === "completed" ||
				reason === "not_planned" ||
				reason === "duplicate"
				? { stateReason: reason as "completed" | "not_planned" | "duplicate" }
				: {};
		})(),
		...(boardsInFull(node) ? {} : { boardsPartial: true as const }),
	};
}

export function parseDetails(node: Json): PullDetails | undefined {
	const id = str(node["id"]);
	if (id === undefined) return undefined;
	const commit = record(nodes(node["commits"])[0]?.["commit"]);
	const rollup = record(commit?.["statusCheckRollup"]);
	const threads = threadsOf(node["reviewThreads"]);
	const base = str(node["baseRefName"]);
	const headRepo = str(record(node["headRepository"])?.["nameWithOwner"]);
	const headBranch = str(node["headRefName"]);
	const author = str(record(node["author"])?.["login"]);
	return {
		id,
		state: itemState(node["state"]),
		draft: node["isDraft"] === true,
		reviewDecision: str(node["reviewDecision"]) ?? null,
		unresolved: threads.unresolved,
		lastAuthors: threads.lastAuthors,
		commentMarkers: threads.commentMarkers,
		...(threads.after === undefined ? {} : { threadsAfter: threads.after }),
		author: author ?? null,
		checks: str(rollup?.["state"])?.toUpperCase() ?? null,
		...(str(commit?.["oid"]) === undefined
			? {}
			: { head: str(commit?.["oid"])! }),
		...(typeof node["additions"] === "number"
			? { additions: node["additions"] }
			: {}),
		...(typeof node["deletions"] === "number"
			? { deletions: node["deletions"] }
			: {}),
		...(base === undefined ? {} : { base }),
		...(headRepo === undefined ? {} : { headRepo }),
		...(headBranch === undefined ? {} : { headBranch }),
	};
}

/** What a page of review threads tells (`REVIEW_THREADS`). */
interface ThreadsPage {
	readonly unresolved: number;
	/** Who wrote each unresolved thread's last comment (null: a deleted account). */
	readonly lastAuthors: readonly (string | null)[];
	/** The bracketed markers at the start of lines of the unresolved threads' first comments. */
	readonly commentMarkers: readonly string[];
	/** Where the threads go on (a next page); absent: the last page. */
	readonly after?: string;
}

function threadsOf(value: unknown): ThreadsPage {
	const unresolved = nodes(value).filter((one) => one["isResolved"] === false);
	const pageInfo = record(record(value)?.["pageInfo"]);
	const after =
		pageInfo?.["hasNextPage"] === true ? str(pageInfo["endCursor"]) : undefined;
	return {
		unresolved: unresolved.length,
		lastAuthors: unresolved.map(
			(one) =>
				str(record(nodes(one["latest"])[0]?.["author"])?.["login"]) ?? null,
		),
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
				[...body.matchAll(/^\s*((?:\[[\w-]+\]\s*)+)/gmu)].flatMap(
					(line) => line[1]?.match(/\[[\w-]+\]/gu) ?? [],
				),
			),
		),
	];
}

/** Details with the next page of their review threads laid on. */
export function withThreadsPage(
	details: PullDetails,
	page: ThreadsPage,
): PullDetails {
	const { threadsAfter: _read, ...rest } = details;
	return {
		...rest,
		unresolved: details.unresolved + page.unresolved,
		lastAuthors: [...details.lastAuthors, ...page.lastAuthors],
		commentMarkers: [
			...new Set([...details.commentMarkers, ...page.commentMarkers]),
		],
		...(page.after === undefined ? {} : { threadsAfter: page.after }),
	};
}

/** The page of review threads a `reviewThreadsQuery` answer holds. */
export function parseThreadsPage(
	answer: { readonly data?: unknown },
	id: string,
): ThreadsPage | undefined {
	const list = record(answer.data)?.["pulls"];
	const node = Array.isArray(list) ? record(list[0]) : undefined;
	if (node === undefined || str(node["id"]) !== id) return undefined;
	if (record(node["reviewThreads"]) === undefined) return undefined;
	return threadsOf(node["reviewThreads"]);
}

/** What a missing `read:project` scope is fixed with. */
export const PROJECT_SCOPE_HINT =
	"run `gh auth refresh -s read:project` (Projects need the read:project scope)";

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
	const at = typeof head === "string" ? /^([pl])(\d+)$/u.exec(head) : null;
	const board = at?.[1] === "p" ? asked.boards[Number(at[2])] : undefined;
	const link = at?.[1] === "l" ? asked.linked[Number(at[2])] : undefined;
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
		...(scope ? [PROJECT_SCOPE_HINT] : []),
	].join(" — ");
}

/** An answer, as the source reads it. Throws only when it has no data at all. */
export function parseReading(
	answer: {
		readonly data?: unknown;
		readonly errors?: readonly GraphQlError[] | null;
	},
	asked: AskedNames & { readonly search: boolean },
): GitHubReading {
	const data = record(answer.data);
	const errors = answer.errors ?? [];
	const problems = errors.map((one) => problemOf(one, asked));
	const viewer = login(data?.["viewer"]);
	if (data === undefined || viewer === undefined)
		throw new Error(
			problems.length > 0
				? problems.join("; ")
				: "GitHub answered without data.",
		);
	const rate = record(data["rateLimit"]);
	const titles = new Map<string, string>();
	const lanes = new Map<string, readonly LaneOption[]>();
	for (const [index, board] of asked.boards.entries()) {
		const at = `p${String(index)}`;
		const project = record(record(data[at])?.["projectV2"]);
		if (project !== undefined) {
			titles.set(board, str(project["title"]) ?? board);
			const options = record(project["field"])?.["options"];
			if (Array.isArray(options))
				lanes.set(
					board,
					(options as unknown[]).flatMap((one): LaneOption[] => {
						const option = record(one as Json);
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
	const linked = new Map<string, ReadItem>();
	for (const [index, url] of asked.linked.entries()) {
		const item = parseItem(record(data[`l${String(index)}`]));
		if (item !== undefined) linked.set(url, item);
	}
	let search: GitHubReading["search"];
	if (asked.search) {
		const found = record(data["search"]);
		const pageInfo = record(found?.["pageInfo"]);
		search = {
			items: nodes(found).flatMap((node) => {
				const item = parseItem(node);
				return item === undefined ? [] : [item];
			}),
			next:
				pageInfo?.["hasNextPage"] === true
					? (str(pageInfo["endCursor"]) ?? null)
					: null,
		};
	}
	const pulls = new Map<string, PullDetails>();
	for (const one of Array.isArray(data["pulls"]) ? data["pulls"] : []) {
		const node = record(one);
		const details = node === undefined ? undefined : parseDetails(node);
		if (details !== undefined) pulls.set(details.id, details);
	}
	return {
		viewer,
		...(rate === undefined
			? {}
			: {
					rateLimit: {
						cost: num(rate["cost"]),
						remaining: num(rate["remaining"]),
						limit: num(rate["limit"]) || 5000,
						resetAt: Date.parse(str(rate["resetAt"]) ?? "") || 0,
					},
				}),
		...(search === undefined ? {} : { search }),
		linked,
		titles,
		lanes,
		pulls,
		problems,
	};
}

// --- facts -----------------------------------------------------------------------

const FAILING = new Set([
	"FAILURE",
	"ERROR",
	"CANCELLED",
	"TIMED_OUT",
	"STARTUP_FAILURE",
	"ACTION_REQUIRED",
]);

/** A pull request's review decision, as a fact says it. */
export function reviewWord(
	decision: string | null,
): NonNullable<PullFacts["review"]> {
	switch (decision) {
		case "APPROVED":
			return "approved";
		case "CHANGES_REQUESTED":
			return "changes_requested";
		case "REVIEW_REQUIRED":
			return "review_required";
		default:
			return "none";
	}
}

/** A checks rollup, as a fact says it. */
function checksWord(rollup: string | null): NonNullable<PullFacts["checks"]> {
	if (rollup === null) return "none";
	if (rollup === "SUCCESS") return "passing";
	if (FAILING.has(rollup)) return "failing";
	return "pending";
}

function same(a: string | undefined, b: string): boolean {
	return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

/**
 * `comments` with whether the viewer wrote the last one: its author's login
 * is the viewer's. That is all GitHub tells — the person typing it and an
 * agent posting with their token are the same author — so nothing else
 * (its words) is guessed from.
 */
function commentsAs(comments: ReadComments, viewer: string): ItemComments {
	const last = comments.last;
	return {
		count: comments.count,
		...(last === undefined
			? {}
			: { last: { ...last, mine: same(last.author, viewer) } }),
	};
}

/** A pull request card's own identity and state. */
function pullOf(item: ReadItem): ItemPull | undefined {
	if (item.kind === "pr")
		return {
			id: item.id,
			item: item.item,
			state: item.state,
			draft: item.draft,
		};
	return undefined;
}

/** The registered ref an item's Project is, if any (owners match in any case). */
function registeredRef(
	board: ItemBoard,
	registered: readonly string[],
): string | undefined {
	return registered.find(
		(ref) => ref.toLowerCase() === board.ref.toLowerCase(),
	);
}

/** An item's URL key (`issueUrlKey`), as agents' links are matched. */
function keyOf(item: ReadItem): string {
	return item.item.url === undefined ? "" : issueUrlKey(item.item.url);
}

// --- the interval ----------------------------------------------------------------

/** The most a failure backs off to. */
export const MAX_BACKOFF_MS = 15 * 60_000;

/**
 * How long until the next tick: the base, slower as the rate limit runs
 * down, paused until it resets when it is low; never faster than the base —
 * except mid-pass (`midPass`), when the rest of the pass is asked at once
 * while the rate limit is healthy (at least half left) and nothing failed.
 */
export function nextDelay(
	baseMs: number,
	rate: RateLimit | undefined,
	now: number,
	failures = 0,
	midPass = false,
): { readonly ms: number; readonly why: string } {
	if (failures > 0)
		return {
			ms: Math.min(MAX_BACKOFF_MS, baseMs * 2 ** Math.min(failures, 10)),
			why: `backing off after ${String(failures)} failure(s)`,
		};
	const atOnce = { ms: 0, why: "reading the rest of the pass" };
	if (rate === undefined)
		return midPass ? atOnce : { ms: baseMs, why: "base interval" };
	const floor = Math.max(100, rate.cost * 20);
	if (rate.remaining <= floor && rate.resetAt > now)
		return {
			ms: Math.max(baseMs, rate.resetAt - now + 5_000),
			why: `rate limit low (${String(rate.remaining)} left): paused until it resets`,
		};
	const share = rate.limit > 0 ? rate.remaining / rate.limit : 1;
	const factor = share < 0.1 ? 4 : share < 0.25 ? 2 : share < 0.5 ? 1.5 : 1;
	if (midPass && factor === 1) return atOnce;
	return {
		ms: Math.round(baseMs * factor),
		why:
			factor === 1
				? "base interval"
				: `rate limit at ${String(Math.round(share * 100))}%: ${String(factor)}× slower`,
	};
}

/** Whether the rate limit is low enough that polling waits for its reset. */
function rateLimited(rate: RateLimit | undefined, now: number): boolean {
	return (
		rate !== undefined &&
		rate.remaining <= Math.max(100, rate.cost * 20) &&
		rate.resetAt > now
	);
}

// --- the poller ------------------------------------------------------------------

export interface GitHubSourcePorts {
	/** `[orchestrator.github]` now. */
	readonly settings: () => {
		readonly projects: readonly string[];
		readonly interval: string;
	};
	/** The item URLs managed agents are linked to (meta `issue=`). */
	readonly linked?: () => readonly string[];
	/** The token, or why there is none (said once). */
	readonly token: () => Promise<
		{ readonly token: string } | { readonly problem: string }
	>;
	readonly post: (
		body: { readonly query: string; readonly variables: unknown },
		token: string,
	) => Promise<{
		readonly data?: unknown;
		readonly errors?: readonly GraphQlError[] | null;
	}>;
	readonly setTimer: (ms: number, run: () => void) => { cancel(): void };
	/**
	 * GitHub's REST API, conditionally (`githubRest.ts`): with it, what moved
	 * is found by REST (`githubFreshness.ts`) and read again at once, and a
	 * pass is skipped while REST says nothing moved (`PASS_FLOOR_MS`).
	 * Without it, every pass is read at the interval.
	 */
	readonly rest?: {
		get(
			path: string,
			token: string,
			options?: { readonly pages?: number },
		): Promise<RestAnswer>;
		/** A write (`GitHubRest.write`): GitHub's answer, or a refusal thrown. */
		write(
			method: "POST" | "PATCH" | "DELETE",
			path: string,
			token: string,
			body?: unknown,
		): Promise<unknown>;
	};
	/** The REST round's least interval (`FRESH_MS`). */
	readonly freshMs?: number;
	/**
	 * What blind waits are armed on — REST's rounds and the passes' own
	 * interval — stretched while nobody is looking
	 * (`main/shell/pollCadence.ts`); `setTimer` when not given. A wake (REST
	 * saw something move) and a read's timeout are never on it.
	 */
	readonly pace?: PollPace;
	/** A poll has been read: what `items` gives may have moved. */
	readonly polled?: () => void;
	/** How it stands (`state()`) moved. */
	readonly changed?: () => void;
	readonly now?: () => number;
	/** Breaks ties between items equally due (`fairPick`): `Math.random`. */
	readonly random?: () => number;
	readonly log?: (line: string) => void;
}

/**
 * How the source stands: `active` polls; `idle` (no orchestrator) has
 * forgotten it. A Project registered or not, it is the same.
 */
export type GitHubPolling = "active" | "idle";

/** How the last request went: answered, failed, or still out. */
export type GitHubPollOutcome = "ok" | "failed" | "in_flight";

/** A registered Project, with the title GitHub gave it. */
export interface ProjectSeen {
	readonly ref: string;
	readonly title?: string;
}

/**
 * The longest a pass is skipped while REST says nothing moved: what REST
 * cannot see (a review thread resolved, a card moved on a Project REST's
 * filter missed) is this late at worst.
 */
export const PASS_FLOOR_MS = 10 * 60_000;
/** The least time between two passes' first requests when REST wakes one. */
export const MIN_PASS_GAP_MS = 15_000;

export class GitHubItemSource {
	#mode: GitHubPolling = "idle";
	/** REST's change detection, when there is a REST client. */
	readonly #freshness: GitHubFreshness | undefined;
	/**
	 * Items read again because REST saw them move (`refresh`), by URL key:
	 * the latest word on them until a pass reads them again.
	 */
	#refreshed = new Map<string, ReadItem>();
	/** The refreshes queued or in flight, one after another. */
	#refreshing: Promise<void> | undefined;
	/** When the pass under way sent its first request; when the last complete one did. */
	#passStartAt: number | undefined;
	#lastPassAt: number | undefined;
	/** REST woke a pass while a request was out. */
	#wakeDue = false;
	/** A pass was woken (REST, or DevHub's own write): it is not skipped. */
	#woken = false;
	/** What the last pass was asked with (`#askedNow`): a change is a pass. */
	#passAsked: string | undefined;
	#inFlight: Promise<void> | undefined;
	#timer: { cancel(): void } | undefined;
	#failures = 0;
	#rate: RateLimit | undefined;
	#viewer: string | undefined;
	/** The last complete search: the population's candidates (`#found`). */
	#complete: readonly ReadItem[] | undefined;
	/**
	 * The registered Projects `#complete` was read under (`#projectsKey`):
	 * its items' Projects are filtered by them, so it holds for those alone.
	 */
	#completeFor: string | undefined;
	/** The pass being read, page by page. */
	#partial: ReadItem[] = [];
	/** The registered Projects the pass under way is read under. */
	#partialFor: string | undefined;
	#after: string | null = null;
	/** Pages of the pass under way read so far; 0 between passes. */
	#page = 0;
	/** The pass just completed found what its extras did not cover. */
	#extrasDue = false;
	/** Linked items read by URL, by their URL key. */
	#linkedItems = new Map<string, ReadItem>();
	/** What the last extras asked: linked URL keys, pull request ids. */
	#askedLinked = new Set<string>();
	#askedPulls = new Set<string>();
	#titles = new Map<string, string>();
	#pulls = new Map<string, PullDetails>();
	#problem: string | undefined;
	/** When GitHub began failing: the first error since the last read that worked. */
	#problemAt: number | undefined;
	/**
	 * Since when the first complete pass has been on its way, and the last
	 * error said meanwhile: a page that reads does not clear it, so a pass
	 * that fails at a later page each time is still a first pass failing.
	 * Gone once a pass is complete, or forgotten.
	 */
	#firstPass: { readonly since: number; readonly problem?: string } | undefined;
	/** When the last request was sent. */
	#lastAt: number | undefined;
	#outcome: GitHubPollOutcome | undefined;
	#nextAt: number | undefined;
	/** The tick armed is a blind one, on the pace: it may come after `#nextAt`. */
	#paced = false;
	/** When each linked item (URL key) was last read, by URL. */
	#linkedReadAt = new Map<string, number>();
	/** When each pull request's details (node id) were last read. */
	#pullReadAt = new Map<string, number>();
	/**
	 * When each item (URL key) was last read, by any path (a search page,
	 * by URL, on demand, a refresh): what its pull request's details are
	 * weighed against (`#detailsOf`).
	 */
	#itemReadAt = new Map<string, number>();
	/** Complete passes so far; and each linked key's pass it was last read at, or first missed at. */
	#passes = 0;
	#linkedPass = new Map<string, number>();
	/**
	 * Cards read on demand (`readNow`), by URL key: the latest word on them
	 * until a pass reads them again (by URL, or found by the search).
	 */
	#onDemand = new Map<string, ReadItem>();
	/** The on-demand reads in flight, by URL key: one request a card. */
	#readingNow = new Map<string, Promise<ItemFacts | undefined>>();
	/** The pass (`#passes`) each card (URL key) was last read on demand at, read or not. */
	#triedAt = new Map<string, number>();
	/** The linked items the request out asks (URL keys). */
	#askingLinked = new Set<string>();
	/** Who the token is, as the last on-demand read was answered. */
	#onDemandViewer: string | undefined;

	constructor(private readonly ports: GitHubSourcePorts) {
		const rest = ports.rest;
		this.#freshness =
			rest === undefined
				? undefined
				: new GitHubFreshness({
						rest,
						token: () => ports.token(),
						tracked: () => this.#tracked(),
						boards: () => this.#boardRefs(),
						refresh: (urls) => this.refresh(urls),
						wake: () => {
							this.#wake();
						},
						setTimer: (ms, run) => ports.setTimer(ms, run),
						...(ports.pace === undefined ? {} : { pace: ports.pace }),
						...(ports.now === undefined ? {} : { now: ports.now }),
						...(ports.log === undefined ? {} : { log: ports.log }),
						changed: () => ports.changed?.(),
						...(ports.freshMs === undefined ? {} : { freshMs: ports.freshMs }),
					});
	}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	/**
	 * Poll while there is an orchestrator, a Project registered or not, in
	 * every mode; else stop and forget.
	 */
	follow(active: boolean): void {
		if (active === (this.#mode === "active")) return;
		if (!active) {
			this.stop();
			return;
		}
		this.#mode = "active";
		this.#freshness?.start();
		this.#schedule(0);
		this.ports.changed?.();
	}

	/** Stop and forget. */
	stop(): void {
		const was = this.#mode;
		this.#mode = "idle";
		this.#freshness?.stop();
		this.#timer?.cancel();
		this.#timer = undefined;
		this.#paced = false;
		this.#viewer = undefined;
		this.#forget();
		this.#failures = 0;
		this.#problem = undefined;
		this.#problemAt = undefined;
		this.#nextAt = undefined;
		if (was !== "idle") this.ports.changed?.();
	}

	#forget(): void {
		this.#complete = undefined;
		this.#completeFor = undefined;
		this.#partialFor = undefined;
		this.#firstPass = undefined;
		this.#partial = [];
		this.#after = null;
		this.#page = 0;
		this.#extrasDue = false;
		this.#linkedItems = new Map();
		this.#askedLinked = new Set();
		this.#askedPulls = new Set();
		this.#titles = new Map();
		this.#pulls = new Map();
		this.#linkedReadAt = new Map();
		this.#pullReadAt = new Map();
		this.#itemReadAt = new Map();
		this.#passes = 0;
		this.#linkedPass = new Map();
		this.#onDemand = new Map();
		this.#triedAt = new Map();
		this.#askingLinked = new Set();
		this.#refreshed = new Map();
		this.#passStartAt = undefined;
		this.#lastPassAt = undefined;
	}

	/** For `orchestrator status` and the board: how the source stands. */
	state(): {
		readonly mode: GitHubPolling;
		readonly running: boolean;
		/** When the last request was sent. */
		readonly lastAt?: number;
		/** How it went. */
		readonly lastOutcome?: GitHubPollOutcome;
		/** When the next request is to be sent; never before `lastAt`. */
		readonly nextAt?: number;
		readonly rateLimit?: RateLimit;
		/** REST's last round of change detection (`GitHubFreshness`). */
		readonly restPoll?: FreshnessRound;
		/** What went wrong at the last poll, and where (`Project acme/7: …`). */
		readonly problem?: string;
		/** Since when that has been so. */
		readonly problemAt?: number;
		/** Until the population is known: what is being read (the search, its page). */
		readonly reading?: string;
		/** The open items assigned to the viewer on the Projects, once read in full. */
		readonly assigned?: number;
		/** The registered Projects, with the titles GitHub gave. */
		readonly projects: readonly ProjectSeen[];
	} {
		const items = this.#mode === "idle" ? undefined : this.items();
		const reading =
			this.#mode === "idle" || items !== undefined
				? undefined
				: this.#boardRefs().length === 0
					? "the cards the tasks link (no Project registered: nothing is searched; the first pass is not done: card events wait for it)"
					: `searching the open items assigned to me, page ${String(this.#page + 1)} (the first full pass is not done: card events wait for it)`;
		const nextAt =
			this.#nextAt === undefined || this.#outcome === "in_flight"
				? undefined
				: Math.max(this.#nextAt, this.#lastAt ?? this.#nextAt);
		return {
			mode: this.#mode,
			running: this.#mode === "active",
			...(this.#lastAt === undefined ? {} : { lastAt: this.#lastAt }),
			...(this.#outcome === undefined ? {} : { lastOutcome: this.#outcome }),
			...(nextAt === undefined ? {} : { nextAt }),
			...(this.#rate === undefined ? {} : { rateLimit: this.#rate }),
			...(() => {
				const restPoll = this.#freshness?.lastRound();
				return restPoll === undefined ? {} : { restPoll };
			})(),
			...(() => {
				// REST's change detection failing is said beside the pass's own
				// problem: passes are then read at the interval, as without it.
				const problem = [this.#problem, this.#freshness?.problem()]
					.filter((one) => one !== undefined)
					.join("; ");
				return problem === ""
					? {}
					: {
							problem,
							...(this.#problemAt === undefined
								? {}
								: { problemAt: this.#problemAt }),
						};
			})(),
			...(reading === undefined ? {} : { reading }),
			...(items === undefined
				? {}
				: {
						assigned: items.filter(
							(one) =>
								one.state === "open" &&
								one.assignedToMe &&
								one.projects.length > 0,
						).length,
					}),
			projects: this.#boardRefs().map((ref) => {
				const title = this.#titles.get(ref);
				return { ref, ...(title === undefined ? {} : { title }) };
			}),
		};
	}

	/**
	 * The population as last read — the open items assigned to the viewer on
	 * a registered Project, with their lane on each and their pull request —
	 * and the items managed agents are linked to outside it (closed,
	 * unassigned, or on no registered Project: `projects` empty). Undefined
	 * until the first pass is in (`#found`). With no Project registered the
	 * population is empty: the linked items alone.
	 */
	items(): readonly ItemFacts[] | undefined {
		const viewer = this.#viewer;
		const relevant = this.#relevant();
		if (relevant === undefined || viewer === undefined)
			return relevant === undefined ? undefined : [];
		return relevant.map(({ item, projects }) =>
			this.#factsOf(item, projects, viewer),
		);
	}

	/**
	 * The cards read on demand (`readNow`), as facts: what an operation
	 * needs, whether or not the first complete pass is in (`items` is
	 * undefined until then) and whatever the polling is doing.
	 */
	onDemandItems(): readonly ItemFacts[] {
		const viewer = this.#viewer ?? this.#onDemandViewer;
		if (viewer === undefined) return [];
		const refs = this.#boardRefs();
		return [...this.#onDemand.values()].map((item) =>
			this.#factsOf(item, this.#projectsOf(item, refs), viewer),
		);
	}

	#projectsOf(
		item: ReadItem,
		refs: readonly string[],
	): { project: string; lane: string | null }[] {
		return item.boards.flatMap((board) => {
			const ref = registeredRef(board, refs);
			return ref === undefined
				? []
				: [
						{
							project: ref,
							lane: board.lane,
						},
					];
		});
	}

	#factsOf(
		item: ReadItem,
		projects: readonly {
			project: string;
			lane: string | null;
		}[],
		viewer: string,
	): ItemFacts {
		{
			const pull = pullOf(item);
			const mine = item.assignees.some((name) => same(name, viewer));
			const related = [...new Set((item.links ?? []).map(issueUrlKey))];
			return {
				item: item.item,
				kind: item.kind,
				state:
					item.state === "OPEN"
						? "open"
						: item.state === "MERGED"
							? "merged"
							: "closed",
				assignedToMe: mine,
				...(related.length === 0 ? {} : { related }),
				...(item.linksUnknown === undefined
					? {}
					: { relatedUnknown: true as const }),
				...(item.assignees.length === 0 ? {} : { assignees: item.assignees }),
				...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
				...(item.stateReason === undefined
					? {}
					: { stateReason: item.stateReason }),
				projects,
				...(item.boardsPartial === true
					? { projectsPartial: true as const }
					: {}),
				...(pull === undefined ? {} : { pull: this.#pullFacts(pull, viewer) }),
				nodeId: item.id,
				...(item.blockedBy === undefined ? {} : { blockedBy: item.blockedBy }),
				...(item.comments === undefined
					? {}
					: { comments: commentsAs(item.comments, viewer) }),
				...this.#restSignals(item),
			};
		}
	}

	/** What REST says of `item` beyond this reading (`RestSignals`). */
	#restSignals(item: ReadItem): Pick<ItemFacts, "conflict" | "asked"> {
		const signals = this.#freshness?.signals(item.item.repo, item.item.number);
		// Absent while REST has not read it: unread, not false.
		return {
			...(signals?.conflict === undefined || item.kind !== "pr"
				? {}
				: { conflict: signals.conflict }),
			...(signals?.asked === undefined ? {} : { asked: signals.asked }),
		};
	}

	/**
	 * The items `items` gives, as read, with their registered Projects: the
	 * searched ones on a registered Project, and the linked ones (searched,
	 * or read by URL). Undefined until the first pass is in (`#found`).
	 */
	#relevant():
		| readonly {
				readonly item: ReadItem;
				readonly projects: readonly {
					project: string;
					lane: string | null;
				}[];
		  }[]
		| undefined {
		const refs = this.#boardRefs();
		const found = this.#found();
		if (this.#viewer === undefined || found === undefined) return undefined;
		const linked = this.#linked();
		const out = new Map<
			string,
			{
				item: ReadItem;
				projects: { project: string; lane: string | null }[];
			}
		>();
		const add = (item: ReadItem, asked = false) => {
			if (out.has(item.id)) return;
			const projects = item.boards.flatMap((board) => {
				const ref = registeredRef(board, refs);
				return ref === undefined
					? []
					: [
							{
								project: ref,
								lane: board.lane,
							},
						];
			});
			if (projects.length === 0 && !asked && !linked.has(keyOf(item))) return;
			out.set(item.id, { item, projects });
		};
		// What a read on demand, or a refresh, found is newer than the search's.
		const newest = (key: string, item: ReadItem) =>
			this.#onDemand.get(key) ?? this.#refreshed.get(key) ?? item;
		for (const item of found) add(newest(keyOf(item), item));
		const searched = this.#searchedKeys();
		for (const [key, item] of this.#linkedItems)
			if (linked.has(key) && !searched.has(key)) add(newest(key, item));
		// A card an operation read on demand counts even before its link is
		// written (`task link`, a gate's task): it was asked for.
		for (const item of this.#onDemand.values()) add(item, true);
		return [...out.values()];
	}

	/**
	 * A pull request's details as cached, unless they are older than its
	 * item and say another state: then they are of the pull request as it
	 * was (open, before a merge), never laid over what was read since —
	 * absent, a miss read again at once (`due`). Read in the same answer
	 * (a tie), the details are the live node and stand.
	 */
	#detailsOf(pull: ItemPull): PullDetails | undefined {
		const details = this.#pulls.get(pull.id);
		// Threads past the page read are not whole: a miss, paged through.
		if (details?.threadsAfter !== undefined) return undefined;
		if (details === undefined || details.state === pull.state) return details;
		const itemAt =
			pull.item.url === undefined
				? undefined
				: this.#itemReadAt.get(issueUrlKey(pull.item.url));
		const detailsAt = this.#pullReadAt.get(pull.id);
		return itemAt !== undefined &&
			(detailsAt === undefined || itemAt > detailsAt)
			? undefined
			: details;
	}

	#pullFacts(pull: ItemPull, viewer: string): PullFacts {
		const details = this.#detailsOf(pull);
		const state = details?.state ?? pull.state;
		return {
			number: pull.item.number,
			...(pull.item.url === undefined ? {} : { url: pull.item.url }),
			state:
				state === "MERGED"
					? "merged"
					: state === "CLOSED"
						? "closed"
						: (details?.draft ?? pull.draft)
							? "draft"
							: "open",
			// Its details not read yet (they come with the request after the
			// search's last page, `#extrasDue`): unread, never none.
			...(details === undefined
				? {}
				: {
						review: reviewWord(details.reviewDecision),
						unresolved: details.unresolved,
						// The threads waiting on us: the last word not ours.
						awaiting: details.lastAuthors.filter(
							(one) => one === null || !same(one, viewer),
						).length,
						checks: checksWord(details.checks),
					}),
			...(details?.head === undefined ? {} : { head: details.head }),
			...(pull.item.title === undefined ? {} : { title: pull.item.title }),
			...(details?.additions === undefined
				? {}
				: { additions: details.additions }),
			...(details?.deletions === undefined
				? {}
				: { deletions: details.deletions }),
			...(details?.base === undefined ? {} : { base: details.base }),
			...(details?.headRepo === undefined
				? {}
				: { headRepo: details.headRepo }),
			...(details?.headBranch === undefined
				? {}
				: { headBranch: details.headBranch }),
			// Details read are whole: a deleted author is not the viewer.
			...(details === undefined
				? {}
				: {
						authoredByMe:
							details.author !== null && same(details.author, viewer),
						commentMarkers: details.commentMarkers,
					}),
		};
	}

	#boardRefs(): string[] {
		return this.ports
			.settings()
			.projects.filter((ref) => parseProjectRef(ref) !== undefined);
	}

	/** The registered Projects as one key: which set a search was read under. */
	#projectsKey(): string {
		return JSON.stringify(
			this.#boardRefs()
				.map((ref) => ref.trim().toLowerCase())
				.sort(),
		);
	}

	/** The items managed agents are linked to: URL key → URL. */
	#linked(): Map<string, string> {
		const out = new Map<string, string>();
		for (const url of this.ports.linked?.() ?? [])
			if (/^https?:\/\//u.test(url.trim()))
				out.set(issueUrlKey(url), url.trim());
		return out;
	}

	#searchedKeys(): Set<string> {
		return new Set((this.#found() ?? []).map(keyOf));
	}

	/**
	 * What the population is read from: the last complete search; with no
	 * Project registered, nothing searched — empty, known once a pass is in
	 * (its linked items read). Undefined until then.
	 */
	#found(): readonly ReadItem[] | undefined {
		if (this.#boardRefs().length === 0)
			return this.#passes > 0 ? [] : undefined;
		// A search read under other Projects is not this population: unknown
		// until one is read under these (`#read` lets the old one go).
		return this.#completeFor === this.#projectsKey()
			? this.#complete
			: undefined;
	}

	#random(): number {
		return (this.ports.random ?? Math.random)();
	}

	/** Linked items the last complete search did not give, by URL key: all of them. */
	#uncovered(): Map<string, string> {
		const searched = this.#searchedKeys();
		return new Map([...this.#linked()].filter(([key]) => !searched.has(key)));
	}

	/**
	 * The uncovered items this pass reads by URL: never read first, then the
	 * least recently read, ties at random (`fairPick`) — `linkedBatches`
	 * batches of `MAX_LINKED_ITEMS`, so none is starved by the cap.
	 */
	#linkedToRead(): string[] {
		const uncovered = this.#uncovered();
		const picked = fairPick(
			[...uncovered.keys()],
			this.#linkedReadAt,
			MAX_LINKED_ITEMS * linkedBatches(uncovered.size, this.#rate),
			() => this.#random(),
		);
		return picked.map((key) => uncovered.get(key)!);
	}

	/** Open pull requests that are observed as cards in their own right. */
	#watchedPulls(): string[] {
		const ids = new Set<string>();
		for (const { item } of this.#relevant() ?? []) {
			const pull = pullOf(item);
			if (pull !== undefined && pull.state === "OPEN") ids.add(pull.id);
		}
		return [...ids];
	}

	/** An item as last read (`#relevant`'s newest), by URL key, read by any path. */
	#itemOf(key: string): ReadItem | undefined {
		return (
			this.#onDemand.get(key) ??
			this.#refreshed.get(key) ??
			this.#linkedItems.get(key) ??
			(this.#found() ?? []).find((one) => keyOf(one) === key)
		);
	}

	/**
	 * The pull requests the open tasks link, as read, by URL key: their
	 * details are kept whatever their state (a merged one's included), and
	 * one with none is a miss (`due`).
	 */
	#taskPulls(): Map<string, ItemPull> {
		const out = new Map<string, ItemPull>();
		for (const key of this.#linked().keys()) {
			const item = this.#itemOf(key);
			const pull = item === undefined ? undefined : pullOf(item);
			if (pull !== undefined) out.set(key, pull);
		}
		return out;
	}

	/** The ones whose details this pass reads: `MAX_WATCHED_PULLS`, fairly. */
	#pullsToRead(): string[] {
		return fairPick(
			this.#watchedPulls(),
			this.#pullReadAt,
			MAX_WATCHED_PULLS,
			() => this.#random(),
		);
	}

	/**
	 * The linked items the passes have not read, and the ones of them due a
	 * read on demand now: never read, or read once and not read again for
	 * `UNREAD_PASSES` passes (stale). The loop reads `read` as it sweeps the
	 * tasks (`readNow`), and raises only a read that failed. Undefined while
	 * not polling (idle).
	 * A pull request a task links whose details are not cached (never read,
	 * or older than its item: `#detailsOf`) is a miss as its item is,
	 * searched or not, merged or open: every fact a reader uses is read
	 * through.
	 * Before the first complete pass nothing is due while that pass is on its
	 * way; once GitHub has erred on it, the linked items never read are,
	 * each read for its own answer.
	 */
	due(): LinkedDue | undefined {
		if (this.#mode !== "active") return undefined;
		const known = this.#found() !== undefined;
		const candidates = new Map(known ? this.#uncovered() : this.#linked());
		const unread: string[] = [];
		const keys: string[] = [];
		for (const [key, url] of candidates) {
			const read = this.#linkedReadAt.has(key) || this.#onDemand.has(key);
			const since = this.#linkedPass.get(key);
			const stale =
				read &&
				known &&
				since !== undefined &&
				this.#passes - since >= UNREAD_PASSES;
			if (read && !stale) continue;
			unread.push(url);
			keys.push(key);
		}
		const linked = this.#linked();
		for (const [key, pull] of this.#taskPulls()) {
			if (keys.includes(key) || this.#detailsOf(pull) !== undefined) continue;
			const url = linked.get(key)!;
			candidates.set(key, url);
			unread.push(url);
			keys.push(key);
		}
		if (unread.length === 0) return { read: [], unread };
		const rate = this.#rate;
		const now = this.#now();
		if (rate !== undefined && rateLimited(rate, now))
			return {
				read: [],
				unread,
				held: `GitHub の rate limit: 残り ${String(rate.remaining)}/${String(rate.limit)} points、${new Date(rate.resetAt).toISOString()} にリセット (その後に読む)`,
			};
		// The first pass on its way reads them itself, only once it erred;
		// and the request of extras that follows a pass at once (`#passDone`)
		// reads what it never asked before any is read on demand.
		if ((!known && this.#firstPass?.problem === undefined) || this.#extrasDue)
			return { read: [], unread };
		const left =
			MAX_LINKED_ITEMS -
			[...this.#triedAt.values()].filter((pass) => pass === this.#passes)
				.length;
		const open = keys.filter(
			(key) =>
				!this.#readingNow.has(key) &&
				this.#triedAt.get(key) !== this.#passes &&
				// The request out asks it.
				!this.#askingLinked.has(key),
		);
		return {
			read: fairPick(open, this.#linkedReadAt, left, () => this.#random()).map(
				(key) => candidates.get(key)!,
			),
			unread,
		};
	}

	/**
	 * The next tick in `ms`. A pass's own interval is a blind wait (`paced`),
	 * on the pace; `#nextAt` is when it is due unstretched, the soonest it
	 * can come.
	 */
	#schedule(ms: number, paced = false): void {
		this.#timer?.cancel();
		this.#nextAt = this.#now() + ms;
		this.#paced = paced && this.ports.pace !== undefined;
		const run = (): void => {
			this.#timer = undefined;
			this.#paced = false;
			void this.tick();
		};
		this.#timer =
			paced && this.ports.pace !== undefined
				? this.ports.pace.after(ms, run)
				: this.ports.setTimer(ms, run);
	}

	#say(problem: string | undefined): void {
		if (problem !== undefined && problem !== this.#problem)
			this.ports.log?.(`[devhub] orchestrator GitHub items: ${problem}`);
		// The failing is one from its first error to the next read that
		// works, whatever words each error has (a request id or a time in
		// them differs every pass): its escalation's hour runs from its start.
		this.#problemAt =
			problem === undefined ? undefined : (this.#problemAt ?? this.#now());
		this.#problem = problem;
		if (problem !== undefined && this.#firstPass !== undefined)
			this.#firstPass = { ...this.#firstPass, problem };
	}

	/**
	 * Read one card (Issue or pull request) by URL now, for an operation
	 * that needs its facts and finds it unread (`docs/orchestrator.md`, "One
	 * controlling Issue"): the same fields as the linked read (`ITEM`), kept like
	 * one (`items` gives it from now on, until a pass reads it again;
	 * `onDemandItems` even before the first complete pass). Independent of
	 * the polling: it reads before the first pass, or not started.
	 * Concurrent reads of one card share one request; it gives up after
	 * `READ_NOW_TIMEOUT_MS`. Throws, with GitHub's words, when the facts
	 * cannot be had: no token, the rate limit exhausted (with its reset),
	 * GitHub's error, not found or no access, the timeout. Gives the card's
	 * facts.
	 */
	/**
	 * GitHub's "blocked by" relations written, with REST (`POST` / `DELETE
	 * /repos/{o}/{r}/issues/{n}/dependencies/blocked_by`), one request a
	 * change, after the blocker's REST id (`GET …/issues/{n}`, conditional);
	 * the dependency sync's own writes (`OrchestratorService`, "Dependencies
	 * and GitHub's blocked-by"), rate-limited there. Refused whole, thrown,
	 * when none can be sent (no REST client, no token); otherwise each
	 * change GitHub refused, or that could not be sent, with its words.
	 */
	async writeBlockedBy(
		changes: readonly BlockedByWrite[],
	): Promise<readonly { readonly at: number; readonly reason: string }[]> {
		if (changes.length === 0) return [];
		const rest = this.ports.rest;
		if (rest === undefined)
			throw new Error("GitHub's REST client is not available to write with.");
		const credentials = await this.ports.token();
		if ("problem" in credentials) throw new Error(credentials.problem);
		const token = credentials.token;
		const refused: { at: number; reason: string }[] = [];
		for (const [at, change] of changes.entries()) {
			try {
				const blocked = issueOfUrl(change.blocked);
				const blocker = issueOfUrl(change.blocker);
				const read = await rest.get(
					`${repoPath(blocker.owner, blocker.repository)}/issues/${String(blocker.number)}`,
					token,
				);
				const id = record(read.body)?.["id"];
				if (typeof id !== "number")
					throw new Error(`GitHub gave no id for ${change.blocker}.`);
				const path = `${repoPath(blocked.owner, blocked.repository)}/issues/${String(blocked.number)}/dependencies/blocked_by`;
				if (change.kind === "add")
					await rest.write("POST", path, token, { issue_id: id });
				else await rest.write("DELETE", `${path}/${String(id)}`, token);
			} catch (error: unknown) {
				refused.push({ at, reason: describeFailure(error) });
			}
		}
		// DevHub's own write: read back by a pass soon, not left to whether
		// REST's watches see it move.
		if (refused.length < changes.length) this.#wake();
		return refused;
	}

	/** Reconcile a Project entry point without replacing another person's assignment. */
	async changeWorkflowPlacement(
		url: string,
		project: string,
		change: WorkflowPlacementChange,
	): Promise<void> {
		await this.#placeWorkflow(url, project, change);
		// DevHub's own write: read back by a pass soon, not left to whether
		// REST's watches see the card move.
		this.#wake();
	}

	async #placeWorkflow(
		url: string,
		project: string,
		change: WorkflowPlacementChange,
	): Promise<void> {
		const ref = parseProjectRef(project);
		if (ref === undefined)
			throw new Error(`Invalid GitHub Project: ${project}`);
		const target = issueOfUrl(url);
		const rest = this.ports.rest;
		if (rest === undefined)
			throw new Error("GitHub's REST client is not available to write with.");
		const credentials = await this.ports.token();
		if ("problem" in credentials) throw new Error(credentials.problem);
		const token = credentials.token;
		// The verification is one GraphQL read: REST cannot list an Issue's
		// Project items (only a Project's), nor say a Project owner's kind
		// without a 404 to tell it.
		const answer = await this.ports.post(
			{
				query: `query($issue:URI!, $owner:String!, $number:Int!){
			 viewer { id login }
			 owner:repositoryOwner(login:$owner){ __typename ... on ProjectV2Owner{
			  projectV2(number:$number){ id }
			 }}
			 issue:resource(url:$issue){ ... on Issue{
			  id state assignees(first:100){totalCount nodes{id login}}
			  projectItems(first:100, includeArchived:false){pageInfo{hasNextPage} nodes{
			   id fullDatabaseId project{id}
			   status:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name optionId}}
			  }}
			 }}
			}`,
				variables: { issue: url, owner: ref.owner, number: ref.number },
			},
			token,
		);
		if ((answer.errors?.length ?? 0) > 0)
			throw new Error(answer.errors?.map((one) => one.message).join("; "));
		const initial = record(answer.data);
		const viewerRecord = record(initial?.["viewer"]);
		const viewer = str(viewerRecord?.["id"]);
		const login = str(viewerRecord?.["login"]);
		const issue = record(initial?.["issue"]);
		const issueId = str(issue?.["id"]);
		const owner = record(initial?.["owner"]);
		const ownerKind =
			owner?.["__typename"] === "Organization"
				? "orgs"
				: owner?.["__typename"] === "User"
					? "users"
					: undefined;
		const board = record(owner?.["projectV2"]);
		const projectId = str(board?.["id"]);
		if (
			issueId === undefined ||
			issue?.["state"] !== "OPEN" ||
			projectId === undefined ||
			ownerKind === undefined
		)
			throw new Error(
				`Could not read an open Issue and its Project (${project}).`,
			);
		const assignees = record(issue["assignees"]);
		const assigned = nodes(assignees);
		if (
			viewer === undefined ||
			login === undefined ||
			assignees?.["totalCount"] !== assigned.length
		)
			throw new Error("The Issue's assignees could not be verified.");
		const items = record(issue["projectItems"]);
		const existing = nodes(items).find(
			(one) => str(record(one["project"])?.["id"]) === projectId,
		);
		if (
			existing === undefined &&
			record(items?.["pageInfo"])?.["hasNextPage"] !== false
		)
			throw new Error("The Issue's Project membership could not be verified.");
		const status = record(existing?.["status"]);
		const lane = str(status?.["name"]) ?? null;
		const byLogin = new Map(
			assigned.flatMap((one) => {
				const name = str(one["login"]);
				return name === undefined ? [] : [[name.toLowerCase(), name] as const];
			}),
		);
		if (byLogin.size !== assigned.length)
			throw new Error("The Issue's assignees could not be verified.");
		if (
			(existing !== undefined) !== change.onProject ||
			lane !== change.expected.lane ||
			change.expected.assignees.length !== byLogin.size ||
			change.expected.assignees.some((one) => !byLogin.has(one.toLowerCase()))
		)
			throw new Error(
				"The Issue placement changed before the workflow update.",
			);
		if (assigned.some((one) => str(one["id"]) !== viewer)) {
			throw new Error("The Issue is assigned to someone else.");
		}
		const wantedLane = change.entry.lane;
		const wanted =
			change.entry.assign_to_me === true ? [login] : [...byLogin.values()];
		const additions = wanted.filter((name) => !byLogin.has(name.toLowerCase()));
		const projectPath = `/${ownerKind}/${encodeURIComponent(ref.owner)}/projectsV2/${String(ref.number)}`;
		// The Status field and its option, as REST numbers them: REST's own
		// ids for REST's own write.
		let fieldId: number | undefined;
		let optionId: string | undefined;
		if (wantedLane !== undefined && wantedLane !== lane) {
			const fields = await rest.get(
				`${projectPath}/fields?per_page=100`,
				token,
			);
			const field = (Array.isArray(fields.body) ? fields.body : [])
				.map(record)
				.find(
					(one) =>
						one?.["name"] === "Status" && one["data_type"] === "single_select",
				);
			fieldId = typeof field?.["id"] === "number" ? field["id"] : undefined;
			const options = Array.isArray(field?.["options"])
				? (field["options"] as unknown[]).map(record)
				: [];
			const named = options.filter((one) => {
				const name = one?.["name"];
				return (
					(typeof name === "string" ? name : str(record(name)?.["raw"])) ===
					wantedLane
				);
			});
			optionId = named.length === 1 ? str(named[0]?.["id"]) : undefined;
			if (fieldId === undefined || optionId === undefined)
				throw new Error(
					`No unique Status option "${String(wantedLane)}" in ${project}.`,
				);
		}
		const issuePath = `${repoPath(target.owner, target.repository)}/issues/${String(target.number)}`;
		let item: number | undefined =
			existing === undefined
				? undefined
				: Number(existing["fullDatabaseId"] ?? Number.NaN);
		if (item === undefined) {
			const added = record(
				await rest.write("POST", `${projectPath}/items`, token, {
					type: "Issue",
					owner: target.owner,
					repo: target.repository,
					number: target.number,
				}),
			);
			item = typeof added?.["id"] === "number" ? added["id"] : undefined;
			if (item === undefined)
				throw new Error("GitHub did not return a Project item id.");
		}
		if (fieldId !== undefined && !Number.isSafeInteger(item))
			throw new Error("GitHub did not give the Project item's id.");
		if (fieldId !== undefined) {
			const patched = record(
				await rest.write(
					"PATCH",
					`${projectPath}/items/${String(item)}`,
					token,
					{
						fields: [{ id: fieldId, value: optionId }],
					},
				),
			);
			// GraphQL's database id taken for REST's item id: the answer says
			// whether it was the same item.
			const node = str(patched?.["node_id"]);
			const known = str(existing?.["id"]);
			if (node !== undefined && known !== undefined && node !== known)
				throw new Error(
					`GitHub moved Project item ${node}, not the Issue's ${known}.`,
				);
		}
		// REST assigns by login and silently leaves out whom it will not
		// assign: its answer is checked, never trusted.
		if (additions.length > 0) {
			const after = record(
				await rest.write("POST", `${issuePath}/assignees`, token, {
					assignees: additions,
				}),
			);
			const now = new Set(
				(Array.isArray(after?.["assignees"]) ? after["assignees"] : []).flatMap(
					(one) => {
						const name = str(record(one)?.["login"]);
						return name === undefined ? [] : [name.toLowerCase()];
					},
				),
			);
			const missed = additions.filter((name) => !now.has(name.toLowerCase()));
			if (missed.length > 0)
				throw new Error(
					`GitHub did not assign ${missed.join(", ")} (no access to the repository?).`,
				);
		}
	}

	/**
	 * Why the Issues are read without their blockers, once GitHub refused
	 * the field (an API without issue dependencies): the sync then has
	 * nothing to read, and says so (`OrchestratorService`). Undefined: read.
	 */
	blockedByProblem(): string | undefined {
		return this.#blockedByRefused;
	}

	#blockedByRefused: string | undefined;

	#withoutBlockedBy(ask: GitHubAsk): GitHubAsk {
		return this.#blockedByRefused === undefined
			? ask
			: { ...ask, noBlockedBy: true };
	}

	/**
	 * An answer refusing `blockedBy` (an undefined field fails the whole
	 * request): read without it from now on, for this session, and said —
	 * the next request reads everything else again.
	 */
	#watchBlockedBy(answer: {
		readonly errors?: readonly GraphQlError[] | null;
	}): void {
		if (this.#blockedByRefused !== undefined) return;
		const refused = (answer.errors ?? []).find((one) =>
			/blockedBy/u.test(one.message ?? ""),
		);
		if (refused === undefined) return;
		this.#blockedByRefused = `GitHub refused an Issue's blockedBy (${refused.message ?? "no words"}): Issues are read without it, and the plan's dependencies are not synced with GitHub's blocked-by`;
		this.ports.log?.(`[devhub] orchestrator: ${this.#blockedByRefused}`);
	}

	readNow(url: string): Promise<ItemFacts | undefined> {
		const key = issueUrlKey(url);
		const running = this.#readingNow.get(key);
		if (running !== undefined) return running;
		const reading = this.#readOne(url.trim(), key);
		this.#readingNow.set(key, reading);
		this.#triedAt.set(key, this.#passes);
		const done = () => {
			if (this.#readingNow.get(key) === reading) this.#readingNow.delete(key);
		};
		reading.then(done, done);
		return reading;
	}

	async #readOne(url: string, key: string): Promise<ItemFacts | undefined> {
		// Independent of the polling: before the first complete pass,
		// or not started, it reads with the same token all the same.
		await Promise.resolve();
		const now = this.#now();
		const rate = this.#rate;
		if (rate !== undefined && rateLimited(rate, now))
			throw new Error(
				`GitHub rate limit: ${String(rate.remaining)}/${String(rate.limit)} points left, resets at ${new Date(rate.resetAt).toISOString()}`,
			);
		const credentials = await this.ports.token();
		if ("problem" in credentials) throw new Error(credentials.problem);
		let timer: { cancel(): void } | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = this.ports.setTimer(READ_NOW_TIMEOUT_MS, () => {
				reject(
					new Error(
						`GitHub did not answer within ${String(READ_NOW_TIMEOUT_MS / 1000)} s`,
					),
				);
			});
		});
		let answer: Awaited<ReturnType<GitHubSourcePorts["post"]>>;
		try {
			answer = await Promise.race([
				this.ports
					.post(
						githubQuery(this.#withoutBlockedBy({ linked: [url] })),
						credentials.token,
					)
					.then((one) => {
						this.#watchBlockedBy(one);
						return one;
					}),
				timeout,
			]);
		} finally {
			timer?.cancel();
		}
		const reading = parseReading(answer, {
			search: false,
			boards: [],
			linked: [url],
		});
		this.#rate = reading.rateLimit ?? this.#rate;
		// A token changed is said first: what another account cannot see is
		// not a card gone.
		if (this.#viewer !== undefined && !same(this.#viewer, reading.viewer))
			throw new Error(
				`GitHub answered as ${reading.viewer}, not ${this.#viewer}: the token changed`,
			);
		const item = reading.linked.get(url);
		if (item === undefined) {
			// Definitive only when GitHub answered the card itself as nothing
			// (null, not a node DevHub could not parse) with no error but "not
			// found" or "forbidden"; anything else may pass.
			const node = record(answer.data)?.["l0"];
			const gone =
				(node === null || node === undefined) &&
				(answer.errors ?? []).every((one) =>
					CARD_GONE_TYPES.includes(one.type ?? ""),
				);
			const words =
				reading.problems.length > 0
					? reading.problems.join("; ")
					: `GitHub answered no such Issue or pull request (not found, or not one this token can read): ${url}`;
			throw gone ? new CardGoneError(url, words) : new Error(words);
		}
		// A pull request is read with its details, whatever its state: what
		// the workflow's facts, the news and the board read of it.
		const pull = pullOf(item);
		if (pull !== undefined) {
			const detailAnswer = await this.ports.post(
				githubQuery({ pulls: [pull.id] }),
				credentials.token,
			);
			const details = parseReading(detailAnswer, {
				search: false,
				boards: [],
				linked: [],
			});
			this.#rate = details.rateLimit ?? this.#rate;
			if (!same(details.viewer, reading.viewer))
				throw new Error(
					"The GitHub viewer changed while reading pull request details.",
				);
			let detail = details.pulls.get(pull.id);
			if (detail === undefined || details.problems.length > 0)
				throw new Error(
					details.problems.join("; ") ||
						"GitHub did not return the current pull request details.",
				);
			// More review threads than a page: read on to the last, so the
			// details are whole (`threadsAfter`).
			while (detail.threadsAfter !== undefined) {
				const answer = await this.ports.post(
					reviewThreadsQuery(pull.id, detail.threadsAfter),
					credentials.token,
				);
				const page = parseThreadsPage(answer, pull.id);
				if (page === undefined)
					throw new Error(
						(answer.errors ?? [])
							.map((one) => one.message ?? "")
							.filter((one) => one !== "")
							.join("; ") ||
							"GitHub did not return the next page of the pull request's review threads.",
					);
				detail = withThreadsPage(detail, page);
			}
			this.#pulls.set(pull.id, detail);
		}
		const readAt = this.#now();
		this.#onDemandViewer = reading.viewer;
		this.#onDemand.set(key, item);
		this.#linkedReadAt.set(key, readAt);
		// Read in one go: the item and its details are of the same moment.
		this.#itemReadAt.set(key, readAt);
		if (pull !== undefined) this.#pullReadAt.set(pull.id, readAt);
		if (this.#linkedPass.has(key)) this.#linkedPass.set(key, this.#passes);
		if (this.#linkedItems.has(key)) this.#linkedItems.set(key, item);
		this.ports.polled?.();
		const found = (list: readonly ItemFacts[] | undefined) =>
			list?.find(
				(one) =>
					one.item.url !== undefined && issueUrlKey(one.item.url) === key,
			);
		return found(this.items()) ?? found(this.onDemandItems());
	}

	/** One request. Never two at once; none unless active. */
	async tick(): Promise<void> {
		if (this.#refreshing !== undefined) await this.#refreshing;
		if (this.#mode !== "active" || this.#inFlight !== undefined) return;
		const base = parseInterval(this.ports.settings().interval) ?? 90_000;
		// REST says nothing moved since the last pass began: the pass is not
		// needed, until the floor says to read regardless.
		const now = this.#now();
		if (
			this.#page === 0 &&
			!this.#extrasDue &&
			this.#found() !== undefined &&
			this.#lastPassAt !== undefined &&
			now - this.#lastPassAt < PASS_FLOOR_MS &&
			!this.#woken &&
			this.#passAsked === this.#askedNow() &&
			!this.#unreadYet() &&
			this.#freshness?.quiet(this.#lastPassAt) === true
		) {
			this.#schedule(nextDelay(base, this.#rate, now).ms, true);
			this.ports.changed?.();
			return;
		}
		this.#lastAt = now;
		if (this.#found() === undefined && this.#firstPass === undefined)
			this.#firstPass = { since: now };
		this.#outcome = "in_flight";
		this.#nextAt = undefined;
		this.ports.changed?.();
		const reading = this.#read();
		this.#inFlight = reading;
		try {
			await reading;
			this.#failures = 0;
			this.#outcome = "ok";
		} catch (error) {
			this.#failures += 1;
			this.#outcome = "failed";
			this.#say(describeFailure(error));
		} finally {
			this.#inFlight = undefined;
		}
		// Stopped meanwhile: no next tick.
		if (this.#mode !== "active") {
			this.ports.changed?.();
			return;
		}
		const delay = nextDelay(
			base,
			this.#rate,
			this.#now(),
			this.#failures,
			this.#page > 0 || this.#extrasDue,
		);
		const woken = this.#wakeDue && this.#failures === 0;
		this.#schedule(
			woken ? Math.min(delay.ms, MIN_PASS_GAP_MS) : delay.ms,
			!woken,
		);
		this.#wakeDue = false;
		this.ports.changed?.();
	}

	/**
	 * REST saw the population move: a full pass soon — `MIN_PASS_GAP_MS`
	 * after the last request at the soonest, and never sooner than a low rate
	 * limit allows.
	 */
	#wake(): void {
		if (this.#mode !== "active") return;
		this.#woken = true;
		if (this.#inFlight !== undefined) {
			this.#wakeDue = true;
			return;
		}
		const now = this.#now();
		if (rateLimited(this.#rate, now)) return;
		const at = Math.max(now, (this.#lastAt ?? 0) + MIN_PASS_GAP_MS);
		// A paced tick may be later than `#nextAt` (stretched): a wake is
		// not, so it takes the sooner of the two, unstretched.
		if (this.#nextAt === undefined || at < this.#nextAt || this.#paced)
			this.#schedule(Math.min(at, this.#nextAt ?? at) - now);
	}

	/**
	 * The registered Projects: a pass asked with others is not the latest
	 * word (a Project just registered is only a baseline to REST).
	 */
	#askedNow(): string {
		return JSON.stringify(this.#boardRefs());
	}

	/**
	 * Whether something a pass would read has never been read: a linked item
	 * outside the search (linked since the last pass), or a watched pull
	 * request's details. REST does not watch what was never read, so no pass
	 * is skipped for it.
	 */
	#unreadYet(): boolean {
		return (
			this.#watchedPulls().some((id) => !this.#pullReadAt.has(id)) ||
			[...this.#uncovered().keys()].some(
				(key) => !this.#linkedReadAt.has(key) && !this.#onDemand.has(key),
			)
		);
	}

	/** The items REST watches: every one `items` gives, by its URL. */
	#tracked(): TrackedItem[] {
		return (this.#relevant() ?? []).flatMap(({ item }) =>
			item.item.url === undefined || !item.item.repo.includes("/")
				? []
				: [
						{
							kind: item.kind,
							url: item.item.url,
							repo: item.item.repo,
							number: item.item.number,
							open: item.state === "OPEN",
						},
					],
		);
	}

	/**
	 * Read these items again, now — REST saw them move: one request of them
	 * by URL (`resource(url:)`), with the details of the open pull requests
	 * among them. Kept as the latest word on each until a pass reads it again.
	 * Queued behind any request out (one at a time); a failure is said like a
	 * pass's, and the next pass reads them anyway.
	 */
	refresh(urls: readonly string[]): Promise<void> {
		const run = async (): Promise<void> => {
			if (this.#inFlight !== undefined) await this.#inFlight;
			if (this.#mode !== "active" || urls.length === 0) return;
			const credentials = await this.ports.token();
			if ("problem" in credentials) throw new Error(credentials.problem);
			const keys = new Set(urls.map(issueUrlKey));
			const pulls = (this.#relevant() ?? []).flatMap(({ item }) => {
				const pull = pullOf(item);
				return pull !== undefined &&
					pull.state === "OPEN" &&
					keys.has(keyOf(item))
					? [pull.id]
					: [];
			});
			const answer = await this.ports.post(
				githubQuery(
					this.#withoutBlockedBy({
						linked: urls,
						...(pulls.length === 0 ? {} : { pulls }),
					}),
				),
				credentials.token,
			);
			this.#watchBlockedBy(answer);
			if (this.#mode !== "active") return;
			const reading = parseReading(answer, {
				search: false,
				boards: [],
				linked: [...urls],
			});
			this.#rate = reading.rateLimit ?? this.#rate;
			if (reading.problems.length > 0) this.#say(reading.problems.join("; "));
			if (this.#viewer !== undefined && !same(this.#viewer, reading.viewer))
				return;
			const readAt = this.#now();
			for (const [url, item] of reading.linked) {
				const key = issueUrlKey(url);
				this.#refreshed.set(key, item);
				this.#onDemand.delete(key);
				this.#linkedReadAt.set(key, readAt);
				this.#itemReadAt.set(key, readAt);
				if (this.#linkedItems.has(key)) this.#linkedItems.set(key, item);
			}
			for (const [id, details] of reading.pulls) {
				this.#pulls.set(id, details);
				this.#pullReadAt.set(id, readAt);
			}
			this.ports.polled?.();
		};
		const queued = (this.#refreshing ?? Promise.resolve())
			.then(run)
			.catch((error: unknown) => {
				this.#say(`reading what moved: ${describeFailure(error)}`);
			});
		this.#refreshing = queued;
		void queued.finally(() => {
			if (this.#refreshing === queued) this.#refreshing = undefined;
		});
		return queued;
	}

	/**
	 * What this tick asks: the pass's next page, or its extras alone — a
	 * pass's own with no Project registered (nothing to search).
	 */
	#ask(registered: readonly string[]): GitHubAsk {
		if (this.#page > 0) return { search: { after: this.#after } };
		const extras: GitHubAsk = {
			boards: registered.map((ref) => parseProjectRef(ref)!),
			linked: this.#linkedToRead(),
			pulls: this.#pullsToRead(),
		};
		return this.#extrasDue || registered.length === 0
			? extras
			: { search: { after: null }, ...extras };
	}

	async #read(): Promise<void> {
		// A promise from the first line on: `tick` holds it as the one in flight.
		await Promise.resolve();
		const registered = this.#boardRefs();
		const credentials = await this.ports.token();
		if ("problem" in credentials) throw new Error(credentials.problem);
		// The registered Projects changed: a search read under others is
		// theirs (let go, never reused if they come back), and a pass under
		// way starts again under these.
		const key = this.#projectsKey();
		if (this.#completeFor !== undefined && this.#completeFor !== key) {
			this.#complete = undefined;
			this.#completeFor = undefined;
		}
		if (this.#page > 0 && this.#partialFor !== key) {
			this.#partial = [];
			this.#after = null;
			this.#page = 0;
		}
		// A pass begins: its first page, or with no Project its extras.
		const starts = this.#page === 0 && !this.#extrasDue;
		const ask = this.#ask(registered);
		const asked = {
			search: ask.search !== undefined,
			boards: ask.boards === undefined ? [] : registered,
			linked: ask.linked ?? [],
		};
		if (starts) {
			this.#partialFor = key;
			this.#passStartAt = this.#now();
			this.#passAsked = this.#askedNow();
			this.#woken = false;
		}
		this.#askingLinked = new Set(asked.linked.map(issueUrlKey));
		let answer: Awaited<ReturnType<GitHubSourcePorts["post"]>>;
		try {
			answer = await this.ports.post(
				githubQuery(this.#withoutBlockedBy(ask)),
				credentials.token,
			);
		} finally {
			this.#askingLinked = new Set();
		}
		this.#watchBlockedBy(answer);
		// Stopped while it was asked: what it says is nobody's.
		if (this.#mode === "idle") return;
		const reading = parseReading(answer, asked);
		this.#say(
			reading.problems.length === 0 ? undefined : reading.problems.join("; "),
		);
		this.#rate = reading.rateLimit ?? this.#rate;
		this.#apply(reading, ask, starts);
	}

	/** `starts`: the request began a pass (`#read`). */
	#apply(reading: GitHubReading, ask: GitHubAsk, starts: boolean): void {
		if (this.#viewer !== undefined && !same(this.#viewer, reading.viewer)) {
			this.ports.log?.(
				`[devhub] orchestrator GitHub items: the viewer is ${reading.viewer} now, not ${this.#viewer}`,
			);
			this.#forget();
			this.#viewer = reading.viewer;
			return;
		}
		this.#viewer = reading.viewer;
		const extras = ask.boards !== undefined;
		if (extras) {
			this.#extrasDue = false;
			for (const [ref, title] of reading.titles) this.#titles.set(ref, title);
			// The linked items read now are the latest word on them; the ones
			// not asked this time keep what was last read (a fair share is read
			// each pass: `#linkedToRead`). One linked no more is let go below.
			const readAt = this.#now();
			for (const [url, item] of reading.linked) {
				const key = issueUrlKey(url);
				this.#onDemand.delete(key);
				this.#refreshed.delete(key);
				this.#linkedItems.set(key, item);
				this.#linkedReadAt.set(key, readAt);
				this.#itemReadAt.set(key, readAt);
				this.#linkedPass.set(key, this.#passes);
			}
			this.#askedLinked = new Set((ask.linked ?? []).map(issueUrlKey));
			this.#askedPulls = new Set(ask.pulls ?? []);
			for (const [id, details] of reading.pulls) {
				this.#pulls.set(id, details);
				this.#pullReadAt.set(id, readAt);
			}
		}
		const page = reading.search;
		if (page !== undefined) {
			this.#partial.push(...page.items);
			const pageAt = this.#now();
			for (const item of page.items) this.#itemReadAt.set(keyOf(item), pageAt);
			if (page.next !== null) {
				this.#after = page.next;
				this.#page += 1;
			} else {
				this.#complete = this.#partial;
				this.#completeFor = this.#partialFor;
				this.#partial = [];
				// The search is the latest word on everything it gave again.
				for (const item of this.#complete) {
					this.#onDemand.delete(keyOf(item));
					this.#refreshed.delete(keyOf(item));
				}
				this.#passDone();
			}
		} else if (starts) this.#passDone(); // no Project: the pass was its extras
		// Details are let go once nothing needs them: neither a pull request
		// the passes watch (open) nor one a task links, whatever its state.
		const kept = new Set([
			...this.#watchedPulls(),
			...[...this.#taskPulls().values()].map((pull) => pull.id),
		]);
		for (const id of [...this.#pulls.keys()])
			if (!kept.has(id)) this.#pulls.delete(id);
		for (const id of [...this.#pullReadAt.keys()])
			if (!kept.has(id)) this.#pullReadAt.delete(id);
		// Linked items: one linked no more, or found by the search, let go; one
		// newly uncovered starts counting its passes unread now.
		if (this.#found() !== undefined) {
			const uncovered = this.#uncovered();
			for (const key of [...this.#linkedItems.keys()])
				if (!uncovered.has(key)) this.#linkedItems.delete(key);
			for (const key of [...this.#linkedPass.keys()])
				if (!uncovered.has(key)) this.#linkedPass.delete(key);
			for (const key of uncovered.keys())
				if (!this.#linkedPass.has(key)) this.#linkedPass.set(key, this.#passes);
			const held = new Set([
				...this.#linked().keys(),
				...this.#searchedKeys(),
				...this.#partial.map(keyOf),
				...this.#onDemand.keys(),
				...this.#refreshed.keys(),
			]);
			for (const key of [...this.#itemReadAt.keys()])
				if (!held.has(key)) this.#itemReadAt.delete(key);
		}
		this.ports.polled?.();
	}

	/**
	 * A pass complete: the search's last page read, or with no Project
	 * registered its extras (`#found`).
	 */
	#passDone(): void {
		this.#firstPass = undefined;
		this.#lastPassAt = this.#passStartAt;
		this.#after = null;
		this.#page = 0;
		this.#passes += 1;
		// What the extras never read yet (at launch: what the pass just
		// named): one request of them follows. Ones read before wait their
		// fair turn at the next pass.
		this.#extrasDue =
			this.#watchedPulls().some(
				(id) => !this.#askedPulls.has(id) && !this.#pullReadAt.has(id),
			) ||
			[...this.#uncovered().keys()].some(
				(key) => !this.#askedLinked.has(key) && !this.#linkedReadAt.has(key),
			);
	}
}
