/**
 * What the GitHub source asks: the GraphQL of one request — the search's
 * page, the linked items by URL, the pull requests' details, the registered
 * Projects — and of the further pages of one pull request's review threads.
 * When it is asked, and what of, is `githubItems.ts`'s; what the answer says
 * is read in `githubReading.ts`.
 */

import { gitHubItemUrl, type GitHubItem } from "../../model/github.js";
import { STATUS_FIELD } from "../../model/projectStatus.js";
import { RATE_LIMIT, type GraphQlBody } from "../shell/githubGraphQl.js";
import { GITHUB_PAGE } from "../shell/githubHttp.js";
import { BOARDS, HEAD_COMMIT } from "../shell/githubItemParts.js";
import type { ProjectReference } from "../../model/projectRef.js";

/** The viewer's open cards, as the search and a Project's list both say it. */
export const MINE_OPEN = "is:open assignee:@me";
/** The population, as GitHub's search says it. */
export const SEARCH_QUERY = `${MINE_OPEN} archived:false`;

/** How many connected items an item's links are read for. */
export const MAX_ITEM_LINKS = 10;
/** An Issue's blockers read with it; one past it leaves the list unjudged. */
export const MAX_BLOCKED_BY = 20;

/** Which item an event of the Development box is about. */
const SUBJECT = "subject{ ... on Issue{ url } ... on PullRequest{ url } }";

/**
 * The Issues and pull requests GitHub's Development box connects to an item,
 * and disconnects again: the events in order, so a relation whose last
 * event is a DisconnectedEvent is dropped (`linksOf`).
 */
const CONNECTED = `timelineItems(itemTypes:[CONNECTED_EVENT, DISCONNECTED_EVENT], last:${String(MAX_ITEM_LINKS)}){ pageInfo{ hasPreviousPage }
        nodes{ __typename ... on ConnectedEvent{ ${SUBJECT} } ... on DisconnectedEvent{ ${SUBJECT} } } }`;

const BLOCKED_BY = `blockedBy(first:${String(MAX_BLOCKED_BY)}){ pageInfo{ hasNextPage } nodes{ id url title state } }`;

/** An item's last conversation comment and how many it has (comment events). */
const COMMENTS = `comments(last:1){ totalCount nodes{ url body author{ login } } }`;

/** What an Issue and a pull request are both read with. */
const EITHER_FIELDS = `id number title url state updatedAt repository{ nameWithOwner } ${COMMENTS}
      assignees(first:10){ nodes{ login } }
      ${CONNECTED} ${BOARDS}`;

const ITEM_FIELDS = `__typename
    ... on Issue{ ${EITHER_FIELDS} stateReason
      closedByPullRequestsReferences(first:5, includeClosedPrs:true){ pageInfo{ hasNextPage }
        nodes{ id number title url state isDraft repository{ nameWithOwner } } }
      ${BLOCKED_BY} }
    ... on PullRequest{ ${EITHER_FIELDS} isDraft
      closingIssuesReferences(first:10){ pageInfo{ hasNextPage } nodes{ url } } }`;

/** What every request asks besides: who the token is, and what is left of its budget. */
const ALWAYS = `viewer{ login } ${RATE_LIMIT}`;

/** A page of a pull request's review threads: what each one tells. */
const REVIEW_THREADS = `totalCount pageInfo{ hasNextPage endCursor } nodes{ isResolved comments(first:1){ nodes{ body } } latest: comments(last:1){ nodes{ author{ login } } } }`;

/**
 * A pull request's details, whole: one shape whoever reads them (a pass,
 * a read on demand) and whether workflows are configured or not, so a
 * fact a reader uses is never missing from details that were read. With
 * what the Workspaces' rows say of it (`PULL_STANDING`), the threads read
 * with whose turn each is.
 */
const PULL_DETAILS = `id url state isDraft reviewDecision additions deletions
    baseRefName headRepository{ nameWithOwner } headRefName author{ login }
    reviewThreads(first:${String(GITHUB_PAGE)}){ ${REVIEW_THREADS} }
    ${HEAD_COMMIT}`;

/** The next page of pull request `id`'s review threads, after `after`. */
export function reviewThreadsQuery(id: string, after: string): GraphQlBody {
	return {
		query: `query($pulls:[ID!]!,$after:String){
  ${ALWAYS}
  pulls: nodes(ids:$pulls){ ... on PullRequest{ id reviewThreads(first:${String(GITHUB_PAGE)}, after:$after){ ${REVIEW_THREADS} } } }
}`,
		variables: { pulls: [id], after },
	};
}

/** What one request asks: any of the search's page, and the extras. */
export interface GitHubAsk {
	/** The search's page: where it starts (null: the first). */
	readonly search?: { readonly after: string | null };
	/** The registered Projects to look at (title, or that there is none). */
	readonly boards?: readonly ProjectReference[];
	/** Linked items, read by URL. */
	readonly linked?: readonly GitHubItem[];
	/** Pull request node ids, for their details. */
	readonly pulls?: readonly string[];
	/** GitHub refused `blockedBy` once: the Issues are read without it. */
	readonly noBlockedBy?: true;
}

/** The answer's field for the `index`th registered Project asked of. */
export function boardAlias(index: number): string {
	return `p${String(index)}`;
}

/** The answer's field for the `index`th linked item asked for. */
export function linkedAlias(index: number): string {
	return `l${String(index)}`;
}

/** The one request of a tick. */
export function githubQuery(ask: GitHubAsk): GraphQlBody {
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
			`search(type:ISSUE, query:$q, first:${String(GITHUB_PAGE)}, after:$after){
    issueCount pageInfo{ hasNextPage endCursor } nodes{ ${ITEM} } }`,
		);
	}
	for (const [index, board] of (ask.boards ?? []).entries()) {
		const at = String(index);
		declarations.push(`$o${at}:String!`, `$n${at}:Int!`);
		variables[`o${at}`] = board.owner;
		variables[`n${at}`] = board.number;
		selections.push(
			`${boardAlias(index)}: repositoryOwner(login:$o${at}){ ... on ProjectV2Owner{ projectV2(number:$n${at}){ title url field(name:"${STATUS_FIELD}"){ ... on ProjectV2SingleSelectField{ options{ id name } } } } } }`,
		);
	}
	for (const [index, item] of (ask.linked ?? []).entries()) {
		const at = String(index);
		declarations.push(`$u${at}:URI!`);
		variables[`u${at}`] = gitHubItemUrl(item);
		selections.push(`${linkedAlias(index)}: resource(url:$u${at}){ ${ITEM} }`);
	}
	if ((ask.pulls ?? []).length > 0) {
		declarations.push("$pulls:[ID!]!");
		variables["pulls"] = ask.pulls;
		selections.push(
			`pulls: nodes(ids:$pulls){ ... on PullRequest{ ${PULL_DETAILS} } }`,
		);
	}
	const query = `query${declarations.length === 0 ? "" : `(${declarations.join(",")})`}{
  ${ALWAYS}
  ${selections.join("\n  ")}
}`;
	return { query, variables };
}
