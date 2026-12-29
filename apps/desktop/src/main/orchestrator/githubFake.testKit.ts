/**
 * A GitHub that answers the orchestrator's GitHub source's GraphQL requests
 * (`githubItems.ts`) from what it holds — the search, items by URL, pull
 * requests' details, Projects — for the source's tests and the service's
 * tests that drive the source itself. The query is run against the schema
 * the simulated runs' GitHub has (`test/fakeGitHub`), so an answer holds the
 * fields that were asked for and no other.
 */

import { itemAt } from "../../model/github.testKit.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSchema, graphqlSync } from "graphql";
import { githubQuery } from "./githubQuery.js";

export const ME = "me";
export const REPO = { nameWithOwner: "acme/app" };
export const START = Date.parse("2026-11-05T00:00:00Z");

/** The commit every pull request ends on. */
export const HEAD = "c0ffee0".padEnd(40, "0");

export function url(number: number, kind: "issues" | "pull") {
	return `https://github.com/acme/app/${kind}/${String(number)}`;
}

export interface Node {
	kind: "Issue" | "PullRequest";
	id: string;
	number: number;
	/** Else `#<number>`. */
	title?: string;
	state?: string;
	assignees?: string[];
	/** The Projects it is on (`owner/number`), each with its lane. */
	boards?: { ref: string; lane?: string | null }[];
	linked?: { id: string; number: number; state?: string }[];
	/** For a pull request: the Issues it closes (`Fixes #n`), by number. */
	closes?: number[];
	/** Development links: the other side's URL. */
	connected?: string[];
	/** Development links taken off later (a DisconnectedEvent after the connect). */
	disconnected?: string[];
	/** GitHub gave no link fields (a partial answer). */
	noLinks?: true;
	/** Its repository's `owner/name` (else acme/app): a tracker's, say. */
	repo?: string;
	/** Its conversation comments: how many, and the last one's author and words. */
	comments?: { count: number; last?: { author: string; body: string } };
}

/** What GitHub knows, as its schema says it: a query's answer is read out of these. */
export const schema = buildSchema(
	readFileSync(
		join(__dirname, "../../../test/fakeGitHub/schema.graphql"),
		"utf8",
	),
);

const WHOLE = { hasNextPage: false, hasPreviousPage: false, endCursor: null };

/** Of a connection's `all`, those the query takes. */
function taken<T>(all: readonly T[], { first, last }: Taking): readonly T[] {
	if (first !== undefined) return all.slice(0, first);
	return last === undefined ? all : all.slice(-last);
}
interface Taking {
	readonly first?: number;
	readonly last?: number;
}

function itemUrl(one: Node): string {
	const kind = one.kind === "Issue" ? "issues" : "pull";
	return one.repo === undefined
		? url(one.number, kind)
		: `https://github.com/${one.repo}/${kind}/${String(one.number)}`;
}

/** The Issue or pull request at `link`, as far as a link to it is asked. */
const linkedTo = (link: string) => ({
	__typename: link.includes("/pull/") ? "PullRequest" : "Issue",
	url: link,
});

/** What GitHub holds of `one`. */
function itemHeld(
	one: Node,
	details: Details = {},
): Readonly<Record<string, unknown>> {
	const links = one.noLinks !== true;
	const last = one.comments?.last;
	const held = {
		__typename: one.kind,
		id: one.id,
		number: one.number,
		title: one.title ?? `#${String(one.number)}`,
		url: itemUrl(one),
		state: details.state ?? one.state ?? "OPEN",
		repository: { nameWithOwner: one.repo ?? REPO.nameWithOwner },
		assignees: {
			nodes: (one.assignees ?? [ME]).map((login) => ({ login })),
		},
		projectItems: {
			pageInfo: WHOLE,
			nodes: (one.boards ?? [{ ref: "acme/7" }]).map((board) => {
				const [owner, number] = board.ref.split("/");
				const lane = board.lane === undefined ? "Todo" : board.lane;
				return {
					fieldValueByName: ({ name }: { readonly name: string }) =>
						name !== "Status" || lane === null
							? null
							: {
									__typename: "ProjectV2ItemFieldSingleSelectValue",
									name: lane,
									optionId: `opt-${lane}`,
								},
					project: {
						number: Number(number),
						title: `Board ${board.ref}`,
						owner: { __typename: "Organization", login: owner },
					},
				};
			}),
		},
		comments:
			one.comments === undefined
				? null
				: {
						totalCount: one.comments.count,
						nodes:
							last === undefined
								? []
								: [
										{
											url: `${url(one.number, "issues")}#issuecomment-1`,
											body: last.body,
											author: { login: last.author },
										},
									],
					},
		timelineItems: links
			? {
					pageInfo: WHOLE,
					nodes: [
						...(one.connected ?? []).map((link) => ({
							__typename: "ConnectedEvent",
							subject: linkedTo(link),
						})),
						...(one.disconnected ?? []).map((link) => ({
							__typename: "DisconnectedEvent",
							subject: linkedTo(link),
						})),
					],
				}
			: null,
	};
	if (one.kind === "Issue")
		return {
			...held,
			blockedBy: { pageInfo: WHOLE, nodes: [] },
			closedByPullRequestsReferences: {
				pageInfo: WHOLE,
				nodes: (one.linked ?? []).map((pull) => itemHeld(asPull(pull))),
			},
		};
	const { unresolved = 0, answered = 0 } = details;
	const threads = [
		...Array.from({ length: unresolved }, (_, index) => ({
			isResolved: false,
			by: index < answered ? ME : "reviewer",
			body: "",
		})),
		{ isResolved: true, by: "reviewer", body: "" },
		...(details.moreThreads === true
			? [
					{
						isResolved: false,
						by: "reviewer",
						body: "[later] On the next page.",
					},
				]
			: []),
	];
	// The first page ends before the thread `moreThreads` adds.
	const firstPage = unresolved + 1;
	return {
		...held,
		isDraft: false,
		closingIssuesReferences: links
			? {
					pageInfo: WHOLE,
					nodes: (one.closes ?? []).map((n) => linkedTo(url(n, "issues"))),
				}
			: null,
		reviewDecision: details.decision,
		additions: details.additions,
		deletions: details.deletions,
		baseRefName: details.base,
		headRepository:
			details.headRepo === undefined
				? null
				: { nameWithOwner: details.headRepo },
		reviewThreads: ({ after }: { readonly after?: string | null }) => {
			const more = typeof after !== "string" && threads.length > firstPage;
			return {
				totalCount: threads.length,
				pageInfo: { hasNextPage: more, endCursor: more ? "page-2" : null },
				nodes: (typeof after === "string"
					? threads.slice(firstPage)
					: threads.slice(0, firstPage)
				).map((thread) => ({
					isResolved: thread.isResolved,
					comments: (take: Taking) => ({
						nodes: taken(
							[{ body: thread.body, author: { login: thread.by } }],
							take,
						),
					}),
				})),
			};
		},
		commits: {
			nodes: [
				{
					commit: {
						oid: HEAD,
						statusCheckRollup:
							details.checks === undefined
								? null
								: {
										state: details.checks,
										contexts: {
											totalCount: 1,
											checkRunCountsByState: [
												{ state: details.checks, count: 1 },
											],
											statusContextCountsByState: [],
										},
									},
					},
				},
			],
		},
	};
}

const asPull = (pull: NonNullable<Node["linked"]>[number]): Node => ({
	kind: "PullRequest",
	title: `PR ${String(pull.number)}`,
	...pull,
});

/** `one` as an answer to the source's own question of an item gives it. */
export function node(one: Node) {
	const at = itemUrl(one);
	const { data } = answerFrom(
		{ assigned: [], byUrl: { [at]: one } },
		githubQuery({ linked: [itemAt(at)] }),
	);
	return data["l0"] as Record<string, unknown>;
}

export interface Details {
	/** Its state as the live node says it (else OPEN). */
	state?: string;
	decision?: string;
	unresolved?: number;
	/** Of `unresolved`, how many end on a comment of ours (the viewer's). */
	answered?: number;
	checks?: string;
	additions?: number;
	deletions?: number;
	base?: string;
	/** `owner/name` of the head's repository. */
	headRepo?: string;
	/** Its review threads go on past the first page: one more unresolved thread there. */
	moreThreads?: true;
}

/** What GitHub holds; the fake answers each request from it. */
export interface GitHub {
	/** The search's result, in order: paged by what is asked, or by `pageSize`. */
	assigned: Node[];
	pageSize?: number;
	/** How many the search says there are, when it gives fewer (its first 1,000). */
	counted?: number;
	/** Items read by URL. */
	byUrl?: Record<string, Node>;
	details?: Record<string, Details>;
	/** Projects GitHub has; any other is answered as nothing. */
	projects?: string[];
	remaining?: number;
	resetAt?: number;
	/** Throw instead of answering; a string is the error's words. */
	failing?: boolean | string;
	/**
	 * Throw on every other request for a page after the first, with these
	 * words: each page reads on its retry, and the pass never ends error-free.
	 */
	flakyLater?: string;
	/** Requests for a later page so far (`flakyLater`'s count). */
	laterAsked?: number;
}

/** What GitHub answers to `body`: what its query asks for, and nothing else. */
export function answerFrom(
	github: GitHub,
	body: { query: string; variables: Record<string, unknown> },
): { data: Record<string, unknown> } {
	const items = [...github.assigned, ...Object.values(github.byUrl ?? {})];
	const pulls = [
		...items.filter((one) => one.kind === "PullRequest"),
		...items.flatMap((one) => (one.linked ?? []).map(asPull)),
	];
	const { data, errors } = graphqlSync({
		schema,
		source: body.query,
		variableValues: body.variables,
		rootValue: {
			viewer: { login: ME },
			rateLimit: {
				cost: 1,
				remaining: github.remaining ?? 4900,
				limit: 5000,
				resetAt: new Date(github.resetAt ?? START + 3_600_000).toISOString(),
			},
			search: (asked: {
				readonly first: number;
				readonly after?: string | null;
			}) => {
				const from = Number(asked.after ?? 0);
				const to = from + (github.pageSize ?? asked.first);
				const more = to < github.assigned.length;
				return {
					issueCount: github.counted ?? github.assigned.length,
					pageInfo: { hasNextPage: more, endCursor: more ? String(to) : null },
					nodes: github.assigned.slice(from, to).map((one) => itemHeld(one)),
				};
			},
			repositoryOwner: ({ login }: { readonly login: string }) => ({
				__typename: "Organization",
				login,
				projectV2: ({ number }: { readonly number: number }) => {
					const ref = `${login}/${String(number)}`;
					return (github.projects ?? ["acme/7", "corp/2"]).includes(ref)
						? {
								title: `Board ${ref}`,
								url: `https://github.com/orgs/${login}/projects/${String(number)}`,
							}
						: null;
				},
			}),
			resource: ({ url: at }: { readonly url: string }) => {
				const one = github.byUrl?.[at];
				return one === undefined ? null : itemHeld(one);
			},
			nodes: ({ ids }: { readonly ids: readonly string[] }) =>
				ids.map((id) => {
					const one = pulls.find((pull) => pull.id === id);
					return one === undefined ? null : itemHeld(one, github.details?.[id]);
				}),
		},
	});
	if (errors !== undefined || data == null)
		throw new Error(
			`the fake GitHub cannot answer this query: ${(errors ?? []).map(String).join("; ")}`,
		);
	// As it comes off the wire: plain objects.
	return { data: JSON.parse(JSON.stringify(data)) as Record<string, unknown> };
}
