/**
 * What GitHub is asked of a branch, a pull request and an Issue, and not
 * through `gh`: the CLI's own queries fetch far more than a title and a pull
 * request's state, and this runs every minute.
 */

import { ok, refused, type Result } from "../../model/result.js";
import type { WorkspaceRepository } from "../../model/workspaceRepository.js";
import type { BranchKnown } from "./branchReadings.js";
import {
	type BranchIssue,
	isPullRead,
	type GitHubItemKind,
	type IssueReference,
	issueName,
	type GitHubItem,
	type ItemBoards,
	type ItemState,
	type ItemSummary,
	parseGitHubItemUrl,
	type KnownItem,
	repositoryName,
	sameLogin,
	type RepositoryReference,
} from "../../model/github.js";
import { GitHubUnavailable, isNotThere } from "./githubHttp.js";
import type {
	ItemAsker,
	ItemKnown,
	ItemLearned,
	AskedPart,
} from "./githubItemKeeper.js";
import {
	BOARDS,
	boardsOf,
	PULL_SUMMARY,
	pullSummaryOf,
	restSummaryOf,
	BOARDS_UNREAD,
} from "./githubItemParts.js";
import {
	checkStamps,
	gitHubRest,
	itemPath,
	repoPath,
	type GitHubRest,
} from "./githubRest.js";
import {
	type GraphQlError,
	postGraphQl,
	saysRateLimit,
	saysScopeMissing,
	graphQlRefusal,
} from "./githubGraphQl.js";

/**
 * A workspace's checked-out branch, as GitHub names the things it is about. The
 * pull request is numbered in `owner/repository`, and so is an Issue the branch
 * names by its number alone; the branch itself lives in `headOwner`'s copy of
 * it, which is another repository only in a fork.
 */
export interface BranchReference extends RepositoryReference {
	readonly headOwner: string;
	/** The short name, as git reports it: `feature/128-wip`, not a `refs/` path. */
	readonly branch: string;
	/** `RepositoryFacts.pushBranch`, or the local name where there is none. */
	readonly remoteBranch: string;
	readonly issue?: BranchIssue;
}

/** What GitHub says a branch is about. Either half may be absent. */
export type BranchStatus = Pick<WorkspaceRepository, "issue" | "pullRequest">;

/**
 * Which items a branch is about: what a look at it finds out. How each of them
 * stands is the item's own (`githubItemKeeper.ts`), whoever read it last.
 */
export interface BranchAbout {
	readonly issue?: GitHubItem;
	readonly pullRequest?: GitHubItem;
}

/**
 * What `about` comes to now, by what is known of its items, and when the oldest
 * of that was asked. Undefined while too little is known: a pull request waits
 * for its reviews and CI (`pullSummaryOf` says why).
 */
export function branchStatusOf(
	{ issue, pullRequest }: BranchAbout,
	items: Pick<ItemAsker, "now">,
): Required<Pick<BranchKnown, "status" | "asOf">> | undefined {
	const issueNow = issue === undefined ? {} : items.now(issue);
	const pullNow = pullRequest === undefined ? {} : items.now(pullRequest);
	const issueKnown = issue && knownNow(issue, issueNow);
	const pullKnown = pullRequest && knownNow(pullRequest, pullNow);
	if (issue !== undefined && issueKnown === undefined) return undefined;
	if (pullRequest !== undefined && !isPullRead(pullKnown)) return undefined;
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

function knownNow(
	item: GitHubItem,
	{ summary, pull, boards }: ItemKnown,
): KnownItem | undefined {
	if (summary === undefined) return undefined;
	return {
		...item,
		...summary.said,
		...(boards?.said ?? BOARDS_UNREAD),
		...(pull === undefined ? {} : { pull: pull.said }),
	};
}

/**
 * Only so that `chosenPullRequest` has something to choose between: the
 * ordinary answer is nought or one.
 */
const MAX_PULL_REQUESTS = 10;
/**
 * How old what only GraphQL says of a branch may be while REST sees nothing
 * move. A thread resolved and a card moved on a Project move nothing REST can
 * see, so this is how late those two can be.
 */
export const GRAPHQL_FLOOR_MS = 5 * 60_000;

/**
 * The most things one GraphQL request asks about (`docs/orchestrator.md`, "What
 * it costs").
 */
const NODES_PER_REQUEST = 10;

/** A pull request as REST's `pulls` list gives it: the fields read. */
interface RestPullRequest {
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
 * A pull request's head, as somewhere a branch can be fetched from: out of a
 * fork, its repository is not the one the pull request is in.
 */
export interface PullRequestHead extends RepositoryReference {
	readonly branch: string;
	readonly state?: ItemState;
}

/**
 * Which of a branch's pull requests the row is about
 * (`WorkspaceRepository.pullRequest`), of a list that begins with the most
 * recently updated. A live one first, because that is the one a person can
 * still act on: a branch with an abandoned pull request from March and an open
 * one from this morning is still in review, whichever was touched last.
 */
function chosenPullRequest(
	nodes: readonly (RestPullRequest | null)[],
	headOwner: string,
): RestPullRequest | undefined {
	// A fork that has since been deleted has no owner to compare, and its pull
	// request is nobody's.
	const present = nodes.filter(
		(node): node is RestPullRequest =>
			!!node && sameLogin(node.head.repo?.owner.login, headOwner),
	);
	return (
		present.find((node) => node.state.toLowerCase() === "open") ?? present[0]
	);
}

/** Something REST showed that GraphQL knows more of. */
interface Seen {
	readonly item: GitHubItem;
	readonly summary: ItemSummary;
	/** What identifies the state REST showed it in: another, and it moved. */
	readonly stamp: string;
	/** `owner/name#7`, for what is said of it. */
	readonly where: string;
}

/** When the token last failed to read Projects (`readLanes`). */
let projectScopeMissingAt: number | undefined;
const PROJECT_SCOPE_RETRY_MS = 10 * 60_000;

/** For tests. */
export function resetProjectScope(): void {
	projectScopeMissingAt = undefined;
}

export interface BranchAnswer {
	readonly reference: BranchReference;
	/** Absent where GitHub gave too little to say. */
	readonly about?: BranchAbout;
	/** Why the look was incomplete; beside an `about`, some of it is from before. */
	readonly failure?: GitHubUnavailable;
}

interface SeenBranch {
	readonly reference: BranchReference;
	readonly pull?: Seen;
	readonly issue?: Seen;
}

/**
 * What each branch is about: every one is looked at with REST, and GraphQL is
 * asked only for what REST saw move, or what it said longer than `trustedMs`
 * ago (`docs/orchestrator.md`, "What DevHub reads from GitHub"). What each item
 * is found to be is told to `items`.
 *
 * The answers come as they are known: first those REST alone could give, then
 * the rest. Every branch is answered once, and one that GitHub refuses says so
 * without holding the others up.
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
	const isDue = (seen: Seen | undefined, part: AskedPart) =>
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
		if (pull !== undefined && pullDue) pulls.set(pull.summary.nodeId, pull);
		if (issue !== undefined && issueDue)
			issues.set(issue.summary.nodeId, issue);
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
 * The pull request out from the branch, asked for by the owner of the branch
 * too: a fork's `patch-1` is not somebody else's `patch-1`. None is a fact and
 * not a failure: it is what every branch looks like before anybody opens one
 * from it.
 */
async function seenPull(
	reference: BranchReference,
	token: string,
	rest: GitHubRest,
): Promise<SeenBranch["pull"]> {
	const repo = repoPath(reference.owner, reference.repository);
	const where = repositoryName(reference);
	const head = `${reference.headOwner}:${reference.remoteBranch}`;
	let pulls;
	try {
		pulls = await rest.get(
			`${repo}/pulls?head=${encodeURIComponent(head)}&state=all&sort=updated&direction=desc&per_page=${String(MAX_PULL_REQUESTS)}`,
			token,
		);
	} catch (error: unknown) {
		if (isNotThere(error))
			throw notThere(
				`GitHub has no repository ${where}.`,
				`GitHub に ${where} が見つかりません。非公開のリポジトリなら、サインインしているアカウントで開けるか確認してください。`,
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
	if (chosen.state.toLowerCase() === "open")
		stamps.push(
			...(await checkStamps(
				(path) => rest.get(path, token),
				repo,
				chosen.head.sha,
			)),
		);
	return {
		item: itemAt(chosen.html_url, where),
		summary: restSummaryOf(chosen)!,
		stamp: stamps.join("|"),
		where: issueName({ ...reference, number: chosen.number }),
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

async function seenIssue(
	reference: BranchReference,
	token: string,
	rest: GitHubRest,
): Promise<SeenBranch["issue"]> {
	if (reference.issue === undefined) return undefined;
	const { number, in: { owner, repository } = reference } = reference.issue;
	const where = issueName({ owner, repository, number });
	const missing = () =>
		notThere(
			`GitHub has no issue ${where}.`,
			`GitHub に ${where} という Issue はありません。`,
		);
	let answer;
	try {
		answer = await rest.get(
			itemPath("issues", { owner, repository, number }),
			token,
		);
	} catch (error: unknown) {
		if (isNotThere(error)) throw missing();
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
		(pull === undefined ? undefined : refused.get(pull.summary.nodeId)) ??
		(issue === undefined ? undefined : refused.get(issue.summary.nodeId));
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
 * `selection` of each of `asked`, by node id, `NODES_PER_REQUEST` a request;
 * what a request GitHub gave up on held is asked again, each alone
 * (`docs/orchestrator.md`, "What it costs").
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
type NodeRead = readonly [Seen, Result<NodeAnswer, GitHubUnavailable>];

/**
 * Whether GitHub gave up on the request `answer` came of: it answered with a
 * failure of its own, or with errors that name none of the things asked about.
 * Not a limit, nor a right the token lacks: asking for less changes neither.
 */
function gaveUp(answer: Result<NodeAnswer, GitHubUnavailable>): boolean {
	if (answer.kind === "refused") return (answer.refusal.status ?? 0) >= 500;
	const { errors } = answer.value;
	return (
		errors.some((one) => nodeNamed(one) === undefined) &&
		!errors.some((one) => saysRateLimit(one) || saysScopeMissing(one))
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
				variables: { ids: some.map((seen) => seen.summary.nodeId) },
			},
			token,
		);
		const errors = answer.errors ?? [];
		return some.map((seen, index) => [
			seen,
			ok({
				node: answer.data?.nodes?.[index],
				errors: errors.filter((one) => (nodeNamed(one) ?? index) === index),
			}),
		]);
	} catch (error: unknown) {
		if (!(error instanceof GitHubUnavailable)) throw error;
		return some.map((seen) => [seen, refused(error)] as const);
	}
}

/** Read what only GraphQL says of `pulls`; by id, those it refused. */
async function readDetails(
	pulls: readonly Seen[],
	token: string,
	items: ItemAsker,
	now: number,
): Promise<ReadonlyMap<string, GitHubUnavailable>> {
	const refusals = new Map<string, GitHubUnavailable>();
	const learned: ItemLearned[] = [];
	for (const [pull, answer] of await readNodes(
		pulls,
		`... on PullRequest{ ${PULL_SUMMARY} }`,
		token,
	)) {
		try {
			if (answer.kind === "refused") throw answer.refusal;
			const { node, errors } = answer.value;
			if (errors.length > 0) throw graphQlRefusal(errors);
			if (!node) throw noPullRequest(pull.where);
			learned.push({
				item: pull.item,
				at: now,
				stamp: pull.stamp,
				pull: pullSummaryOf(node, pull.where),
			});
		} catch (error: unknown) {
			if (!(error instanceof GitHubUnavailable)) throw error;
			refusals.set(pull.summary.nodeId, error);
		}
	}
	items.learn(learned);
	return refusals;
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
	const refusals = new Map<string, GitHubUnavailable>();
	const scopeMissing = () =>
		projectScopeMissingAt !== undefined &&
		now - projectScopeMissingAt < PROJECT_SCOPE_RETRY_MS;
	const answers = scopeMissing()
		? issues.map((issue) => [issue, undefined] as const)
		: await readNodes(issues, `... on Issue{ ${BOARDS} }`, token);
	const learned: ItemLearned[] = [];
	for (const [issue, answer] of answers) {
		if (answer?.kind === "refused") {
			refusals.set(issue.summary.nodeId, answer.refusal);
			continue;
		}
		const errors = answer?.value.errors ?? [];
		if (errors.some(saysScopeMissing)) projectScopeMissingAt = now;
		else if (errors.some(saysRateLimit)) {
			refusals.set(issue.summary.nodeId, graphQlRefusal(errors));
			continue;
		}
		// What came beside a complaint is not known to be all of it.
		const boards: ItemBoards = scopeMissing()
			? { boards: [], boardsUnread: "unreadable" }
			: errors.length > 0
				? BOARDS_UNREAD
				: boardsOf(answer?.value.node);
		learned.push({ item: issue.item, at: now, stamp: issue.stamp, boards });
	}
	items.learn(learned);
	return refusals;
}

/** What was asked for is not on GitHub, or not for this account: said of it by name. */
function notThere(message: string, shown: string): GitHubUnavailable {
	return new GitHubUnavailable({ message, shown }, { status: 404 });
}

function noPullRequest(where: string): GitHubUnavailable {
	return notThere(
		`GitHub has no pull request ${where}.`,
		`GitHub に ${where} というプルリクエストはありません。`,
	);
}

/**
 * The branch a pull request is asking to merge, by its name on whichever
 * repository it lives in: for one from a fork that name is not on `origin` at
 * all. Asked once, when somebody wants a worktree for it.
 */
export async function readPullRequestHead(
	pullRequest: IssueReference,
	token: string,
	rest: GitHubRest = gitHubRest,
): Promise<PullRequestHead> {
	const where = issueName(pullRequest);
	let answer;
	try {
		answer = await rest.get(itemPath("pulls", pullRequest), token);
	} catch (error: unknown) {
		if (isNotThere(error)) throw noPullRequest(where);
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
 * Which of GitHub's two numbered things each of `items` is; `none` when GitHub
 * has no such number there (a reference whose repository was a guess:
 * `model/issueReferences.ts`).
 *
 * Read at the URL a branch's look reads an Issue at, so the client's
 * conditional cache is one entry for both. A refusal other than "no such
 * number" (a rate limit, a network failure) is thrown: the kinds are not known,
 * and that is said.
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
				answer = await rest.get(itemPath("issues", item), token);
			} catch (error: unknown) {
				if (isNotThere(error)) return "none";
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

export const LINKED_BRANCHES_QUERY = `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){ issue(number:$number){
    linkedBranches(first:10){ nodes{ ref{ name } } }
  } }
}`;

/**
 * The branch GitHub says an Issue is being worked on: its own "linked
 * branches", which its Create a branch button records and the Issue page shows
 * in the development panel.
 *
 * More than one is possible, where somebody restarted the work, and the first
 * is taken: the newer one is not distinguishable here, and the choice is
 * offered to the person anyway, as a row they can decline.
 */
export async function readIssueLinkedBranch(
	issue: IssueReference,
	token: string,
): Promise<string | undefined> {
	const answer = await postGraphQl<LinkedBranches>(
		{
			query: LINKED_BRANCHES_QUERY,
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
