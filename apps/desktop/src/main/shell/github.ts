/**
 * What GitHub is asked of a branch, a pull request and an Issue.
 *
 * The branches DevHub watches are read together (`readBranchStatuses`), asked
 * for here rather than through `gh`: the CLI's own queries fetch far more than
 * a title and a pull request's state, and this runs every minute.
 */

import {
	type GitHubItemKind,
	type IssueReference,
	type RepositoryReference,
	issueName,
	type GitHubItem,
	type ItemBoards,
	type ItemState,
	type ItemSummary,
	parseGitHubItemUrl,
	type KnownItem,
} from "../../model/github.js";
import { GitHubUnavailable } from "./githubHttp.js";
import type { ItemAsker, ItemKnown, ItemLearned } from "./githubItemKeeper.js";
import {
	BOARDS,
	boardsOf,
	PULL_SUMMARY,
	pullSummaryOf,
	restSummaryOf,
} from "./githubItemParts.js";
import { gitHubRest, repoPath, type GitHubRest } from "./githubRest.js";
import {
	type GraphQlError,
	postGraphQl,
	saysRateLimit,
	graphQlRefusal,
} from "./githubGraphQl.js";

/**
 * A workspace's checked-out branch, as GitHub names the things it is about.
 *
 * The branch is the subject and the Issue is optional, which is the opposite of
 * how this used to read. A branch always has a pull request question to ask —
 * *is there one out from here?* — and only some branches name an Issue.
 *
 * Two repositories, because in a fork they are two. The Issue and the pull
 * request live in `owner/repository` — `upstream`, where the work is discussed
 * — and the branch lives in `headOwner`'s copy of it, which is the person's own
 * fork. They are the same for everybody not working in a fork, and nothing
 * downstream of here branches on which case it is.
 */
export interface BranchReference {
	/** Where Issues and pull requests are numbered: `upstream`, or `origin`. */
	readonly owner: string;
	readonly repository: string;
	/** Who owns the branch — the fork, when the work is being done in one. */
	readonly headOwner: string;
	/** The short name, as git reports it: `feature/128-wip`, not a `refs/` path. */
	readonly branch: string;
	/**
	 * What that branch is called on the remote, which is what a pull request's
	 * head actually is.
	 *
	 * Usually the same string as `branch`, and the two are separate because
	 * "usually" is not "always": a branch pushed with `HEAD:release-2`, or one
	 * whose `branch.<name>.merge` was written by hand, has a different name at
	 * each end. Searching by the local name finds nothing for exactly the people
	 * who arranged that on purpose. It falls back to the local name for a branch
	 * with no push destination, which is what that branch will be called the
	 * first time anybody pushes it.
	 */
	readonly remoteBranch: string;
	/** The Issue the branch names, by DevHub's convention, when it names one. */
	readonly issueNumber?: number;
	/**
	 * Where that Issue is numbered when the branch names its repository — a
	 * tracker's (`owner/repo#128`, `issueFromBranch`). Absent: `owner` and
	 * `repository`, like the pull request.
	 */
	readonly issueIn?: RepositoryReference;
}

/**
 * What GitHub says a branch is about. Either half may be absent. The pull
 * request is the one out from the branch, whatever became of it: "this branch
 * has already landed" is the single most useful thing a row can say about a
 * branch nobody has deleted yet.
 */
export interface BranchStatus {
	readonly issue?: KnownItem;
	readonly pullRequest?: KnownItem;
}

/**
 * Which items a branch is about: what a look at it finds out. How each of them
 * stands is the item's own (`githubItemKeeper.ts`), whoever read it last.
 */
export interface BranchAbout {
	readonly issue?: GitHubItem;
	readonly pullRequest?: GitHubItem;
}

/**
 * What `about` comes to now, by what is known of its items, and when the
 * oldest of that was asked. Undefined while too little is known: a pull
 * request drawn without its reviews and CI would claim that nobody is waiting
 * on anything.
 */
export function branchStatusOf(
	{ issue, pullRequest }: BranchAbout,
	items: Pick<ItemAsker, "now">,
): { readonly status: BranchStatus; readonly asOf: number } | undefined {
	const issueNow = issue === undefined ? {} : items.now(issue);
	const pullNow = pullRequest === undefined ? {} : items.now(pullRequest);
	const issueKnown = issue && knownNow(issue, issueNow);
	const pullKnown = pullRequest && knownNow(pullRequest, pullNow);
	if (issue !== undefined && issueKnown === undefined) return undefined;
	if (pullRequest !== undefined && pullKnown?.pull === undefined)
		return undefined;
	return {
		status: {
			...(issueKnown === undefined ? {} : { issue: issueKnown }),
			...(pullKnown === undefined ? {} : { pullRequest: pullKnown }),
		},
		asOf: Math.min(
			...[issueNow.summary, issueNow.boards, pullNow.summary, pullNow.pull].map(
				(part) => part?.at ?? Infinity,
			),
		),
	};
}

/** `item` by the parts of it that are known; undefined while its summary is not. */
function knownNow(
	item: GitHubItem,
	{ summary, pull, boards }: ItemKnown,
): KnownItem | undefined {
	if (summary === undefined) return undefined;
	return {
		...item,
		...summary.said,
		...(boards?.said ?? { boards: [], boardsUnread: "partial" }),
		...(pull === undefined ? {} : { pull: pull.said }),
	};
}

/**
 * How many of a branch's pull requests are read.
 *
 * Only ever a handful: these are the pull requests whose *head* is this one
 * branch, and the ordinary answer is nought or one. A few are asked for so the
 * rule below has something to choose between when a branch has been reopened
 * onto a second pull request.
 */
const MAX_PULL_REQUESTS = 10;
/**
 * How long what only GraphQL says of a branch (its pull request's review
 * decision, conversations and CI verdict; its Issue's Projects lanes) is
 * trusted while REST sees nothing move: then it is read again regardless.
 * A thread resolved and a card moved on a Project do not move anything REST
 * can see, so this is how late those two can be.
 */
export const GRAPHQL_FLOOR_MS = 5 * 60_000;

/**
 * The most things one GraphQL request asks about. GitHub takes a hundred ids,
 * but ends a query that runs past ten seconds, and then none of them is
 * answered: few enough that it does not come to that, and each request more
 * is one point of the hour's five thousand.
 */
const NODES_PER_REQUEST = 10;

/** A pull request as REST's `pulls` list gives it: the fields read. */
interface RestPullRequest {
	/** What GraphQL knows it by. */
	readonly node_id: string;
	readonly number: number;
	readonly html_url: string;
	readonly title: string;
	/** `open` or `closed`; a merged one is closed with `merged_at`. */
	readonly state: string;
	readonly draft?: boolean;
	readonly merged_at?: string | null;
	readonly updated_at?: string;
	readonly head: {
		readonly sha: string;
		readonly ref: string;
		/** Null once a fork is gone. */
		readonly repo: {
			readonly name: string;
			readonly owner: { readonly login: string };
		} | null;
	};
}

/** An Issue as REST gives it: the fields read. */
interface RestIssue {
	readonly node_id: string;
	readonly number: number;
	readonly title: string;
	readonly state?: string;
	readonly html_url: string;
	/** There on a pull request, which GitHub numbers like an Issue. */
	readonly pull_request?: unknown;
}

/**
 * A pull request's head, as somewhere a branch can be fetched from.
 *
 * The branch and the repository it is in, always both. For most pull requests
 * the repository is the one the pull request is in and saying so twice is
 * harmless; for one out of a fork it is the whole of the difference between a
 * branch this clone can reach and one it cannot, and a caller handed only the
 * name would have to go and ask a second question to find out which case it
 * has.
 */
export interface PullRequestHead {
	readonly branch: string;
	readonly owner: string;
	readonly repository: string;
	/** Absent when GitHub did not say. */
	readonly state?: ItemState;
}

/**
 * Which of a branch's pull requests the row is about.
 *
 * A branch usually has nought or one, and then there is nothing to decide. It
 * has more when one was closed and another opened from the same head — a
 * rebase somebody gave up on, a pull request retargeted by closing and
 * reopening — and the rule is: **a live pull request outranks a finished one,
 * and among equals the most recently updated wins.**
 *
 * Live first because that is the one a person can still act on: a branch with
 * an abandoned pull request from March and an open one from this morning is a
 * branch with an open pull request, and saying "closed" because the closed one
 * was touched last would report the row as finished work that is still in
 * review. `orderBy: UPDATED_AT DESC` is what makes "among equals" decidable
 * without a second sort here, so the first match in either pass is the answer.
 */
function chosenPullRequest(
	nodes: readonly (RestPullRequest | null)[],
	headOwner: string,
): RestPullRequest | undefined {
	// The query matched on the branch's *name*, which is not an identity: an
	// open-source repository has a dozen pull requests from a dozen forks whose
	// branch is called `patch-1`, and only the one out of this workspace's own
	// remote is this row's. A fork that has since been deleted has no owner to
	// compare, and is nobody's.
	const present = nodes.filter(
		(node): node is RestPullRequest =>
			!!node &&
			node.head.repo?.owner.login.toLowerCase() === headOwner.toLowerCase(),
	);
	return (
		present.find((node) => node.state.toLowerCase() === "open") ?? present[0]
	);
}

/** Something REST showed that GraphQL knows more of. */
interface Seen {
	/** Its node id, which GraphQL is asked by. */
	readonly id: string;
	readonly item: GitHubItem;
	readonly summary: ItemSummary;
	/** What identifies the state REST showed it in: another, and it moved. */
	readonly stamp: string;
	/** `owner/name#7`, for what is said of it. */
	readonly where: string;
}

/** When the token last failed to read Projects; asked again after a while. */
let projectScopeMissingAt: number | undefined;
const PROJECT_SCOPE_RETRY_MS = 10 * 60_000;

/** For tests: forget that a token may not read Projects. */
export function resetProjectScope(): void {
	projectScopeMissingAt = undefined;
}

/** What one look at a branch came to. */
export interface BranchAnswer {
	readonly reference: BranchReference;
	/** What it is about; absent where GitHub gave too little to say. */
	readonly about?: BranchAbout;
	/** Why the look was incomplete; beside an `about`, some of it is from before. */
	readonly failure?: GitHubUnavailable;
}

/** What REST says of a branch: the pull request it is about, and the Issue it names. */
interface SeenBranch {
	readonly reference: BranchReference;
	readonly pull?: Seen;
	readonly issue?: Seen;
}

/**
 * What a branch is about: **REST first, GraphQL for what REST cannot say**
 * (`docs/orchestrator.md`, "What DevHub reads from GitHub").
 *
 * Asked every round (`cadence.repositoryPollMs`) with REST's conditional
 * requests, which cost nothing while nothing changed:
 * - the pull requests out from the branch, `GET /repos/{o}/{r}/pulls?head=
 *   {headOwner}:{remoteBranch}&state=all&sort=updated` — asked of the
 *   repository pull requests are numbered in, by the branch's name *on the
 *   remote*, and `head=` is the owner's too, so a fork's `patch-1` is not
 *   somebody else's `patch-1`. A pull request whose fork is gone has no head
 *   repository and is nobody's;
 * - the Issue it names, `GET /repos/{o}/{r}/issues/{n}` (title, state, URL);
 * - for an open pull request, what tells that its CI or reviews moved: its
 *   head commit's check runs and combined status.
 *
 * Asked of GraphQL only when one of those moved, or what it said is older
 * than the reader trusts (`GRAPHQL_FLOOR_MS` for a round): the pull request's
 * `reviewDecision` (required reviewers and CODEOWNERS are in it, which REST's
 * reviews are not), its review threads' `isResolved` (REST has no
 * resolution), and its head commit's `statusCheckRollup` — GitHub's own
 * verdict, `EXPECTED` from branch protection included, so it is never
 * recomputed here from REST's check runs; and the Issue's Projects lanes
 * (`readLanes`). Each is asked for the branches that are due together
 * (`readNodes`), by the node id REST gave.
 *
 * What each item is found to be is told to `items`; what is answered of a
 * branch is which items it is about. The answers come as they are known: first
 * those REST alone could give, then the rest. Every branch is answered once,
 * and one that GitHub refuses says so without holding the others up. What only
 * GraphQL says is trusted for `trustedMs` while REST sees nothing move.
 */
export async function* readBranchStatuses(
	references: readonly BranchReference[],
	token: string,
	{
		items,
		trustedMs = GRAPHQL_FLOOR_MS,
		rest = gitHubRest,
		now = Date.now(),
	}: {
		readonly items: ItemAsker;
		readonly trustedMs?: number;
		readonly rest?: GitHubRest;
		readonly now?: number;
	},
): AsyncGenerator<readonly BranchAnswer[], void> {
	const looks = await Promise.all(
		references.map((reference) =>
			seenBranch(reference, token, rest).catch((error: unknown) => {
				// Only GitHub's refusals are a branch's answer. Anything else is a
				// bug in DevHub, and goes on to the root handler.
				if (!(error instanceof GitHubUnavailable)) throw error;
				return error;
			}),
		),
	);
	items.learn(
		looks.flatMap((look) =>
			look instanceof GitHubUnavailable
				? []
				: [look.pull, look.issue].flatMap((seen) =>
						seen === undefined
							? []
							: [{ item: seen.item, at: now, summary: seen.summary }],
					),
		),
	);
	const isDue = (seen: Seen | undefined, part: "pull" | "boards") =>
		seen !== undefined &&
		items.isDue(seen.item, part, { stamp: seen.stamp, trustedMs, now });
	const pulls = new Map<string, Seen>();
	const issues = new Map<string, Seen>();
	const answered: BranchAnswer[] = [];
	const waiting: SeenBranch[] = [];
	for (const [index, look] of looks.entries()) {
		if (look instanceof GitHubUnavailable) {
			answered.push({ reference: references[index]!, failure: look });
			continue;
		}
		const { pull, issue } = look;
		const pullDue = isDue(pull, "pull");
		const issueDue = isDue(issue, "boards");
		if (pull !== undefined && pullDue) pulls.set(pull.id, pull);
		if (issue !== undefined && issueDue) issues.set(issue.id, issue);
		if (pullDue || issueDue) waiting.push(look);
		else answered.push(answerOf(look, new Map(), items));
	}
	if (answered.length > 0) yield answered;
	if (waiting.length === 0) return;
	const refused = new Map(
		(
			await Promise.all([
				readDetails([...pulls.values()], token, items, now),
				readLanes([...issues.values()], token, items, now),
			])
		).flatMap((one) => [...one]),
	);
	yield waiting.map((look) => answerOf(look, refused, items));
}

/** What REST says of `reference`. */
async function seenBranch(
	reference: BranchReference,
	token: string,
	rest: GitHubRest,
): Promise<SeenBranch> {
	const [pull, issue] = await Promise.all([
		seenPull(reference, token, rest),
		seenIssue(reference, token, rest),
	]);
	return {
		reference,
		...(pull === undefined ? {} : { pull }),
		...(issue === undefined ? {} : { issue }),
	};
}

/**
 * The pull request out from the branch; none is a fact and not a failure: it
 * is what every branch looks like before anybody opens one from it.
 */
async function seenPull(
	reference: BranchReference,
	token: string,
	rest: GitHubRest,
): Promise<SeenBranch["pull"]> {
	const repo = repoPath(reference.owner, reference.repository);
	const where = `${reference.owner}/${reference.repository}`;
	const head = `${reference.headOwner}:${reference.remoteBranch}`;
	let pulls;
	try {
		pulls = await rest.get(
			`${repo}/pulls?head=${encodeURIComponent(head)}&state=all&sort=updated&direction=desc&per_page=${String(MAX_PULL_REQUESTS)}`,
			token,
		);
	} catch (error: unknown) {
		if (error instanceof GitHubUnavailable && error.status === 404)
			throw new GitHubUnavailable(
				{
					message: `GitHub has no repository ${where}.`,
					shown: `GitHub に ${where} が見つかりません。非公開のリポジトリなら、サインインしているアカウントで開けるか確認してください。`,
				},
				{ status: 404 },
			);
		throw error;
	}
	if (!Array.isArray(pulls.body))
		throw new GitHubUnavailable({
			message: `GitHub did not list the pull requests of ${where}.`,
			shown: `${where} のプルリクエストを GitHub が返しませんでした。`,
		});
	const chosen = chosenPullRequest(
		pulls.body as (RestPullRequest | null)[],
		reference.headOwner,
	);
	if (chosen === undefined) return undefined;
	const stamps = [chosen.updated_at ?? "", chosen.head.sha];
	// A finished pull request's CI is not watched for movement: it is read
	// again once it is too old, which is enough for what nobody is waiting on.
	if (chosen.state.toLowerCase() === "open") {
		const commit = `${repo}/commits/${encodeURIComponent(chosen.head.sha)}`;
		const [runs, status] = await Promise.all([
			rest.get(`${commit}/check-runs?per_page=100`, token),
			rest.get(`${commit}/status`, token),
		]);
		stamps.push(runs.stamp, status.stamp);
	}
	return {
		id: chosen.node_id,
		item: itemAt(chosen.html_url, where),
		summary: restSummaryOf(chosen)!,
		stamp: stamps.join("|"),
		where: `${where}#${String(chosen.number)}`,
	};
}

/** The item REST's `html_url` is of: where it is now, whatever name it was asked by. */
function itemAt(htmlUrl: string, where: string): GitHubItem {
	const item = parseGitHubItemUrl(htmlUrl);
	if (item === undefined)
		throw new GitHubUnavailable({
			message: `GitHub answered ${where} with a URL that is not an item's: ${htmlUrl}`,
			shown: `${where} の URL として、GitHub が読み取れないものを返しました: ${htmlUrl}`,
		});
	return item;
}

/** The Issue the branch names; none when it names none. */
async function seenIssue(
	reference: BranchReference,
	token: string,
	rest: GitHubRest,
): Promise<SeenBranch["issue"]> {
	if (reference.issueNumber === undefined) return undefined;
	const { owner, repository } = reference.issueIn ?? reference;
	const where = issueName({
		owner,
		repository,
		number: reference.issueNumber,
	});
	const missing = () =>
		new GitHubUnavailable(
			{
				message: `GitHub has no issue ${where}.`,
				shown: `GitHub に ${where} という Issue はありません。`,
			},
			{ status: 404 },
		);
	let answer;
	try {
		answer = await rest.get(
			`${repoPath(owner, repository)}/issues/${String(reference.issueNumber)}`,
			token,
		);
	} catch (error: unknown) {
		if (error instanceof GitHubUnavailable && error.status === 404)
			throw missing();
		throw error;
	}
	const body = answer.body as Partial<RestIssue> | null;
	const summary = restSummaryOf(body);
	if (
		!body ||
		summary === undefined ||
		// The number is a pull request's: the branch names an Issue.
		body.pull_request !== undefined ||
		typeof body.number !== "number" ||
		typeof body.html_url !== "string"
	)
		throw missing();
	return {
		id: String(body.node_id),
		item: itemAt(body.html_url, where),
		summary,
		stamp: answer.stamp,
		where,
	};
}

/**
 * Which items a branch is about, or, where too little is known of them to say
 * how it stands, only why: what GraphQL just `refused` of them.
 */
function answerOf(
	{ reference, pull, issue }: SeenBranch,
	refused: ReadonlyMap<string, GitHubUnavailable>,
	items: ItemAsker,
): BranchAnswer {
	const about: BranchAbout = {
		...(issue === undefined ? {} : { issue: issue.item }),
		...(pull === undefined ? {} : { pullRequest: pull.item }),
	};
	const failure =
		(pull === undefined ? undefined : refused.get(pull.id)) ??
		(issue === undefined ? undefined : refused.get(issue.id));
	return {
		reference,
		...(branchStatusOf(about, items) === undefined ? {} : { about }),
		...(failure === undefined ? {} : { failure }),
	};
}

/** What GraphQL answered about one id: the thing, and what it complained of. */
interface NodeAnswer {
	readonly node: unknown;
	readonly errors: readonly GraphQlError[];
}

/**
 * `selection` of each of `asked`, by node id, `NODES_PER_REQUEST` a request.
 *
 * A request GitHub gave up on is asked again at once, each thing in it on its
 * own: asked together again the next round, the same things would run as long
 * and fail together again, every round. So only the one GitHub cannot answer
 * even alone goes without, and there is at most one request more for each.
 */
async function readNodes(
	asked: readonly Seen[],
	selection: string,
	token: string,
): Promise<readonly NodeRead[]> {
	const read: NodeRead[] = [];
	for (let at = 0; at < asked.length; at += NODES_PER_REQUEST) {
		const some = asked.slice(at, at + NODES_PER_REQUEST);
		const together = await askNodes(some, selection, token);
		read.push(
			...(some.length > 1 && together.every(([, answer]) => gaveUp(answer))
				? (
						await Promise.all(
							some.map((one) => askNodes([one], selection, token)),
						)
					).flat()
				: together),
		);
	}
	return read;
}

/** One thing asked about, and what GraphQL answered of it. */
type NodeRead = readonly [Seen, NodeAnswer | GitHubUnavailable];

/**
 * Whether GitHub gave up on the request `answer` came of: it answered with a
 * failure of its own, or with errors that name none of the things asked about.
 * Not a limit, nor a right the token lacks: asking for less changes neither.
 */
function gaveUp(answer: NodeAnswer | GitHubUnavailable): boolean {
	if (answer instanceof GitHubUnavailable) return (answer.status ?? 0) >= 500;
	return (
		answer.errors.some((one) => nodeNamed(one) === undefined) &&
		!answer.errors.some((one) => saysRateLimit(one) || saysScopeMissing(one))
	);
}

/** Which of the things asked about `error` names; undefined: none. */
function nodeNamed({ path }: GraphQlError): number | undefined {
	return path?.[0] === "nodes" && typeof path[1] === "number"
		? path[1]
		: undefined;
}

/**
 * `selection` of each of `some` in one request. An error names the node it is
 * about; one that names none is about all of them. A request that was refused,
 * or is held back by GraphQL's limit, is every one of its nodes' refusal.
 */
async function askNodes(
	some: readonly Seen[],
	selection: string,
	token: string,
): Promise<readonly NodeRead[]> {
	try {
		const answer = await postGraphQl<{
			/** What was asked for by id, in the order asked. */
			readonly nodes?: readonly unknown[] | null;
		}>(
			{
				query: `query($ids:[ID!]!){ nodes(ids:$ids){ ${selection} } }`,
				variables: { ids: some.map((seen) => seen.id) },
			},
			token,
		);
		const errors = answer.errors ?? [];
		return some.map((seen, index) => [
			seen,
			{
				node: answer.data?.nodes?.[index],
				errors: errors.filter((one) => (nodeNamed(one) ?? index) === index),
			},
		]);
	} catch (error: unknown) {
		if (!(error instanceof GitHubUnavailable)) throw error;
		return some.map((seen) => [seen, error] as const);
	}
}

/** Read what only GraphQL says of `pulls`; by id, those it refused. */
async function readDetails(
	pulls: readonly Seen[],
	token: string,
	items: ItemAsker,
	now: number,
): Promise<ReadonlyMap<string, GitHubUnavailable>> {
	const refused = new Map<string, GitHubUnavailable>();
	const learned: ItemLearned[] = [];
	for (const [pull, answer] of await readNodes(
		pulls,
		`... on PullRequest{ ${PULL_SUMMARY} }`,
		token,
	)) {
		try {
			if (answer instanceof GitHubUnavailable) throw answer;
			if (answer.errors.length > 0) throw graphQlRefusal(answer.errors);
			if (!answer.node) throw noPullRequest(pull.where);
			learned.push({
				item: pull.item,
				at: now,
				stamp: pull.stamp,
				pull: pullSummaryOf(answer.node, pull.where),
			});
		} catch (error: unknown) {
			if (!(error instanceof GitHubUnavailable)) throw error;
			refused.set(pull.id, error);
		}
	}
	items.learn(learned);
	return refused;
}

/**
 * Read the Projects (v2) lanes `issues` sit in; by id, those GitHub
 * refused to be asked about. A request of its own, because a token without
 * `read:project` makes `projectItems` an error that nulls the whole Issue,
 * and no pull request's details may be lost for want of a badge. An Issue
 * whose lanes GitHub will not show has none; a missing scope is remembered, so
 * that the request is not repeated every minute.
 */
async function readLanes(
	issues: readonly Seen[],
	token: string,
	items: ItemAsker,
	now: number,
): Promise<ReadonlyMap<string, GitHubUnavailable>> {
	const refused = new Map<string, GitHubUnavailable>();
	const scopeMissing = () =>
		projectScopeMissingAt !== undefined &&
		now - projectScopeMissingAt < PROJECT_SCOPE_RETRY_MS;
	const answers = scopeMissing()
		? issues.map((issue) => [issue, undefined] as const)
		: await readNodes(issues, `... on Issue{ ${BOARDS} }`, token);
	const learned: ItemLearned[] = [];
	for (const [issue, answer] of answers) {
		if (answer instanceof GitHubUnavailable) {
			refused.set(issue.id, answer);
			continue;
		}
		const errors = answer?.errors ?? [];
		if (errors.some(saysScopeMissing)) projectScopeMissingAt = now;
		else if (errors.some(saysRateLimit)) {
			refused.set(issue.id, graphQlRefusal(errors));
			continue;
		}
		// What came beside a complaint is not known to be all of it.
		const boards: ItemBoards = scopeMissing()
			? { boards: [], boardsUnread: "unreadable" }
			: errors.length > 0
				? { boards: [], boardsUnread: "partial" }
				: boardsOf(answer?.node);
		learned.push({ item: issue.item, at: now, stamp: issue.stamp, boards });
	}
	items.learn(learned);
	return refused;
}

/** Whether one of a 200's errors is that the token may not read Projects. */
function saysScopeMissing(error: GraphQlError): boolean {
	return (
		error.type === "INSUFFICIENT_SCOPES" ||
		/read:project|required scopes/iu.test(error.message ?? "")
	);
}

function noPullRequest(where: string): GitHubUnavailable {
	return new GitHubUnavailable(
		{
			message: `GitHub has no pull request ${where}.`,
			shown: `GitHub に ${where} というプルリクエストはありません。`,
		},
		{ status: 404 },
	);
}

/**
 * The branch a pull request is asking to merge.
 *
 * Asked once, when somebody assigns a pull request and wants a worktree for it
 * — not polled. The watcher's questions are about what changed since last time;
 * this one has a single answer that was fixed when the pull request was opened,
 * so it is its own small query rather than a field bolted onto a query that
 * runs every minute for every workspace.
 *
 * `headRefName` is the branch's name on whichever repository it lives in. For a
 * pull request from a fork that name is not on `origin` at all, and the failure
 * to check it out is git's to report: DevHub asking for a branch that is not
 * there says so, where inventing an empty branch of the same name would not.
 */
export async function readPullRequestHead(
	pullRequest: IssueReference,
	token: string,
	rest: GitHubRest = gitHubRest,
): Promise<PullRequestHead> {
	const where = issueName(pullRequest);
	let answer;
	try {
		answer = await rest.get(
			`${repoPath(pullRequest.owner, pullRequest.repository)}/pulls/${String(pullRequest.number)}`,
			token,
		);
	} catch (error: unknown) {
		if (error instanceof GitHubUnavailable && error.status === 404)
			throw noPullRequest(where);
		throw error;
	}
	const head = answer.body as Partial<RestPullRequest> | null;
	const branch = head?.head?.ref;
	if (branch === undefined || branch.length === 0) {
		throw new GitHubUnavailable({
			message: `GitHub did not say which branch ${where} is from.`,
			shown: `${where} がどのブランチからのものかを、GitHub が返しませんでした。`,
		});
	}
	// A head repository GitHub cannot name is a fork that has been deleted since
	// the pull request was opened. The pull request's own repository is the only
	// remaining candidate, and it is the one that is right for every pull request
	// that was not from a fork — which is nearly all of them.
	const state = restSummaryOf(head)?.state;
	return {
		branch,
		owner: head?.head?.repo?.owner.login ?? pullRequest.owner,
		repository: head?.head?.repo?.name ?? pullRequest.repository,
		...(state === undefined ? {} : { state }),
	};
}

/**
 * Which of GitHub's two numbered things each of `items` is: `pull` for a pull
 * request, `issue` for an Issue, `none` when GitHub has no such number there
 * (a reference whose repository was a guess: `model/issueReferences.ts`).
 *
 * Read off `issues/N`, which GitHub answers for both and marks a pull
 * request's with `pull_request` — the same URL a branch's look reads an
 * Issue at, so the client's conditional cache is one entry for both. A kind
 * never changes for a number, so a reader may keep the answer. A refusal
 * other than "no such number" (a rate limit, a network failure) is thrown:
 * the kinds are not known, and that is said.
 */
export async function readItemKinds(
	items: readonly IssueReference[],
	token: string,
	rest: Pick<GitHubRest, "get"> = gitHubRest,
): Promise<readonly (GitHubItemKind | "none")[]> {
	return Promise.all(
		items.map(async (item): Promise<GitHubItemKind | "none"> => {
			let answer;
			try {
				answer = await rest.get(
					`${repoPath(item.owner, item.repository)}/issues/${String(item.number)}`,
					token,
				);
			} catch (error: unknown) {
				// 410: an Issue deleted since; nothing to open either way.
				if (
					error instanceof GitHubUnavailable &&
					(error.status === 404 || error.status === 410)
				)
					return "none";
				throw error;
			}
			const body = answer.body as {
				readonly number?: unknown;
				readonly pull_request?: unknown;
			} | null;
			if (body?.number !== item.number)
				throw new GitHubUnavailable({
					message: `GitHub did not answer ${issueName(item)} as an Issue or a pull request.`,
					shown: `${issueName(item)} が Issue かプルリクエストかを、GitHub が返しませんでした。`,
				});
			return body.pull_request === undefined || body.pull_request === null
				? "issue"
				: "pull";
		}),
	);
}

/** What GraphQL answers of the branches linked to an Issue. */
interface LinkedBranches {
	readonly repository?: {
		readonly issue?: {
			readonly linkedBranches?: {
				readonly nodes?:
					| readonly ({
							readonly ref?: { readonly name?: string | null } | null;
					  } | null)[]
					| null;
			} | null;
		} | null;
	} | null;
}

/**
 * The branch GitHub says an Issue is being worked on.
 *
 * GitHub's own "linked branches" — what its Create a branch button records, and
 * what the Issue page shows in the development panel. It is a *record* somebody
 * made, which is why it is asked before any guessing at names: a branch linked
 * to the Issue is the branch for the Issue, whatever it is called.
 *
 * More than one is possible and the first is taken. GitHub lists them in the
 * order they were linked, and an Issue with two linked branches is one somebody
 * restarted; the newer one is not distinguishable here and the choice is
 * offered to the person anyway, as a row they can decline.
 *
 * Nothing is a perfectly ordinary answer: most Issues have no branch, which is
 * what the wizard's `feature/128-wip` exists for.
 */
export async function readIssueLinkedBranch(
	issue: IssueReference,
	token: string,
): Promise<string | undefined> {
	const answer = await postGraphQl<LinkedBranches>(
		{
			query: `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){ issue(number:$number){
    linkedBranches(first:10){ nodes{ ref{ name } } }
  } }
}`,
			variables: {
				owner: issue.owner,
				name: issue.repository,
				number: issue.number,
			},
		},
		token,
	);
	if (answer.errors?.length) throw graphQlRefusal(answer.errors);
	const nodes = answer.data?.repository?.issue?.linkedBranches?.nodes ?? [];
	for (const node of nodes) {
		const name = node?.ref?.name ?? undefined;
		if (name !== undefined && name.length > 0) return name;
	}
	return undefined;
}
