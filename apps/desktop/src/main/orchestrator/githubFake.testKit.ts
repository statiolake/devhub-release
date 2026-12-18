/**
 * A GitHub that answers the orchestrator's GitHub source's GraphQL requests
 * (`githubItems.ts`) from what it holds — the search, items by URL, pull
 * requests' details, Projects — for the source's tests and the service's
 * tests that drive the source itself.
 */

import { ITEMS_PER_PAGE } from "./githubItems.js";

export const ME = "me";
export const REPO = { nameWithOwner: "acme/app" };
export const START = Date.parse("2026-11-05T00:00:00Z");

export function url(number: number, kind: "issues" | "pull") {
	return `https://github.com/acme/app/${kind}/${String(number)}`;
}

export interface Node {
	kind: "Issue" | "PullRequest";
	id: string;
	number: number;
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

export function node(one: Node) {
	const boards = {
		nodes: (one.boards ?? [{ ref: "acme/7" }]).map((board) => {
			const [owner, number] = board.ref.split("/");
			return {
				status:
					board.lane === null
						? null
						: {
								name: board.lane ?? "Todo",
								optionId: `opt-${board.lane ?? "Todo"}`,
							},
				project: {
					number: Number(number),
					title: `Board ${board.ref}`,
					owner: { login: owner },
				},
			};
		}),
	};
	return {
		__typename: one.kind,
		id: one.id,
		number: one.number,
		title: `#${String(one.number)}`,
		url:
			one.repo === undefined
				? url(one.number, one.kind === "Issue" ? "issues" : "pull")
				: `https://github.com/${one.repo}/${one.kind === "Issue" ? "issues" : "pull"}/${String(one.number)}`,
		state: one.state ?? "OPEN",
		isDraft: false,
		repository: one.repo === undefined ? REPO : { nameWithOwner: one.repo },
		assignees: {
			nodes: (one.assignees ?? [ME]).map((login) => ({ login })),
		},
		projectItems: boards,
		...(one.comments === undefined
			? {}
			: {
					comments: {
						totalCount: one.comments.count,
						nodes:
							one.comments.last === undefined
								? []
								: [
										{
											url: `${url(one.number, "issues")}#issuecomment-1`,
											body: one.comments.last.body,
											author: { login: one.comments.last.author },
										},
									],
					},
				}),
		...(one.noLinks === true
			? {}
			: {
					timelineItems: {
						nodes: [
							...(one.connected ?? []).map((link) => ({
								__typename: "ConnectedEvent",
								subject: { url: link },
							})),
							...(one.disconnected ?? []).map((link) => ({
								__typename: "DisconnectedEvent",
								subject: { url: link },
							})),
						],
					},
				}),
		...(one.kind === "PullRequest" && one.noLinks !== true
			? {
					closingIssuesReferences: {
						nodes: (one.closes ?? []).map((n) => ({ url: url(n, "issues") })),
					},
				}
			: {}),
		...(one.kind === "Issue"
			? {
					closedByPullRequestsReferences: {
						nodes: (one.linked ?? []).map((pull) => ({
							id: pull.id,
							number: pull.number,
							title: `PR ${String(pull.number)}`,
							url: url(pull.number, "pull"),
							state: pull.state ?? "OPEN",
							isDraft: false,
							repository: REPO,
						})),
					},
				}
			: {}),
	};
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
	/** The search's result, in order: paged by `ITEMS_PER_PAGE`, or by `pageSize`. */
	assigned: Node[];
	pageSize?: number;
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

export function answerFrom(
	github: GitHub,
	body: { query: string; variables: Record<string, unknown> },
) {
	const v = body.variables;
	const data: Record<string, unknown> = {
		viewer: { login: ME },
		rateLimit: {
			cost: 1,
			remaining: github.remaining ?? 4900,
			limit: 5000,
			resetAt: new Date(github.resetAt ?? START + 3_600_000).toISOString(),
		},
	};
	if ("q" in v) {
		const size = github.pageSize ?? ITEMS_PER_PAGE;
		const from = v["after"] === null ? 0 : Number(v["after"]);
		const page = github.assigned.slice(from, from + size);
		const more = from + size < github.assigned.length;
		data["search"] = {
			pageInfo: {
				hasNextPage: more,
				endCursor: more ? String(from + size) : null,
			},
			nodes: page.map(node),
		};
	}
	for (let index = 0; `o${String(index)}` in v; index += 1) {
		const ref = `${String(v[`o${String(index)}`])}/${String(v[`n${String(index)}`])}`;
		data[`p${String(index)}`] = (
			github.projects ?? ["acme/7", "corp/2"]
		).includes(ref)
			? { projectV2: { title: `Board ${ref}` } }
			: null;
	}
	for (let index = 0; `u${String(index)}` in v; index += 1) {
		const one = github.byUrl?.[String(v[`u${String(index)}`])];
		data[`l${String(index)}`] = one === undefined ? null : node(one);
	}
	// The next page of a pull request's review threads (`reviewThreadsQuery`).
	if (Array.isArray(v["pulls"]) && "after" in v && !("q" in v)) {
		data["pulls"] = (v["pulls"] as string[]).map((id) => ({
			id,
			reviewThreads: {
				pageInfo: { hasNextPage: false, endCursor: null },
				nodes: [
					{
						isResolved: false,
						comments: { nodes: [{ body: "[later] On the next page." }] },
						latest: { nodes: [{ author: { login: "reviewer" } }] },
					},
				],
			},
		}));
		return { data };
	}
	if (Array.isArray(v["pulls"]))
		data["pulls"] = (v["pulls"] as string[]).map((id) => {
			const one = github.details?.[id] ?? {};
			return {
				id,
				state: one.state ?? "OPEN",
				isDraft: false,
				reviewDecision: one.decision ?? null,
				...(one.additions === undefined ? {} : { additions: one.additions }),
				...(one.deletions === undefined ? {} : { deletions: one.deletions }),
				...(one.base === undefined ? {} : { baseRefName: one.base }),
				...(one.headRepo === undefined
					? {}
					: { headRepository: { nameWithOwner: one.headRepo } }),
				reviewThreads: {
					pageInfo:
						one.moreThreads === true
							? { hasNextPage: true, endCursor: "page-2" }
							: { hasNextPage: false, endCursor: null },
					nodes: [
						...Array.from({ length: one.unresolved ?? 0 }, (_, index) => ({
							isResolved: false,
							latest: {
								nodes: [
									{
										author: {
											login: index < (one.answered ?? 0) ? ME : "reviewer",
										},
									},
								],
							},
						})),
						{ isResolved: true },
					],
				},
				commits: {
					nodes: [
						{
							commit: {
								statusCheckRollup:
									one.checks === undefined ? null : { state: one.checks },
							},
						},
					],
				},
			};
		});
	return { data };
}
