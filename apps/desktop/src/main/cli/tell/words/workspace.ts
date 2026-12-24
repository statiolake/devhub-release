/**
 * A Workspace in an answer, and its folder.
 */

import { type MachineId } from "../../../../model/machineId.js";
import {
	worktreeNameProblem,
	worktreeOf,
} from "../../../../model/worktrees.js";
import type { CheckoutAnswer } from "../../../shell/gitReadings.js";
import { SCRATCH_NAME } from "../../../../model/windowTitles.js";
import type { TellWorkspace } from "../ports.js";
import {
	gitHubItemUrl,
	isItemOpen,
	issueFromBranch,
	issueUrl,
} from "../../../../model/github.js";
import type { WorkspaceRepositoryWire } from "../../../../ipc/repositoryStatus.js";

/** How the pull request out from a branch stands, as GitHub last answered. */
type PullStanding = NonNullable<
	NonNullable<WorkspaceRepositoryWire["pullRequest"]>["pull"]
>;

/**
 * What a Workspace's branch is about on GitHub: the facts the Sidebar row's
 * tooltip shows (`rowDescription.ts`), from the same projection
 * (`RepositoryStatusWire`) and nothing fetched for the command line. A
 * stable shape: every field is there, null when DevHub does not know it.
 */
export interface TellReview {
	/** The Issue the branch names, as GitHub last answered. */
	readonly issue: {
		readonly number: number;
		readonly title: string;
		readonly url: string;
		readonly state: "open" | "closed";
		/** The Projects boards it is on and its lane (Status) on each. */
		readonly projects: readonly {
			readonly project: string;
			readonly lane: string | null;
		}[];
	} | null;
	/** The pull request out from the branch (the live one, if several). */
	readonly pullRequest: {
		readonly number: number;
		readonly title: string;
		readonly url: string;
		readonly state: "open" | "closed" | "merged";
		readonly draft: boolean;
		/** GitHub's review decision; `none` when it has none. */
		readonly review: NonNullable<PullStanding["review"]> | "none";
	} | null;
	/**
	 * Its review conversations nobody has resolved. `uncounted`: threads past
	 * the page the count was read from (nought under a hundred), so
	 * `unresolved` is then a lower bound. Null without a pull request.
	 */
	readonly conversations: PullStanding["conversations"] | null;
	/**
	 * Its CI on the head commit: GitHub's rollup verdict, and how many of
	 * `total` checks fail and have not finished. `passedOrSkipped` is the rest:
	 * DevHub does not count passed apart from skipped or neutral. Null when
	 * nothing has reported on that commit (or there is no pull request).
	 */
	readonly checks: {
		readonly state: NonNullable<PullStanding["checks"]>["state"];
		readonly total: number;
		readonly failing: number;
		readonly pending: number;
		readonly passedOrSkipped: number;
	} | null;
	/** The branch names this Issue, and GitHub has not answered about it yet. */
	readonly pendingIssue: number | null;
	/** GitHub has not answered yet what is out from the branch: `pullRequest` is null. */
	readonly pullRequestUnknown: boolean;
	/** Why DevHub cannot say what the branch is about (GitHub's or git's words). */
	readonly unavailable: string | null;
	/** When git and GitHub had both been asked about this Workspace. */
	readonly fetchedAt: string | null;
	/** Why GitHub's last look at it was incomplete, if it was: what is shown may be older. */
	readonly stale: string | null;
}

/** `TellReview` of one Workspace. */
export function tellReview({
	repository,
	repositoryAge: age,
}: Pick<TellWorkspace, "repository" | "repositoryAge">): TellReview {
	const issue = repository?.issue;
	const pullRequest = repository?.pullRequest;
	const pull = pullRequest?.pull;
	const checks = pull?.checks;
	return {
		issue:
			issue === undefined
				? null
				: {
						number: issue.number,
						title: issue.title,
						url: gitHubItemUrl(issue),
						state: isItemOpen(issue.state) ? "open" : "closed",
						projects: issue.boards.map(({ title, ref, lane }) => ({
							project: title ?? ref,
							lane,
						})),
					},
		pullRequest:
			pullRequest === undefined
				? null
				: {
						number: pullRequest.number,
						title: pullRequest.title,
						url: gitHubItemUrl(pullRequest),
						state: pullRequest.state === "draft" ? "open" : pullRequest.state,
						draft: pullRequest.state === "draft",
						review: pull?.review ?? "none",
					},
		conversations: pull === undefined ? null : { ...pull.conversations },
		checks:
			checks === undefined
				? null
				: {
						state: checks.state,
						total: checks.total,
						failing: checks.failing,
						pending: checks.pending,
						passedOrSkipped: Math.max(
							0,
							checks.total - checks.failing - checks.pending,
						),
					},
		pendingIssue: repository?.pending?.number ?? null,
		pullRequestUnknown: repository?.pullRequestUnknown === true,
		unavailable: repository?.unavailable?.reason.message ?? null,
		fetchedAt:
			age.readAt === undefined ? null : new Date(age.readAt).toISOString(),
		stale: age.incomplete?.message ?? null,
	};
}

/** The Issue its branch names, by the number alone: GitHub need not have answered. */
function branchIssue(
	repository: WorkspaceRepositoryWire | undefined,
): string | undefined {
	const named =
		repository?.branch === undefined
			? undefined
			: issueFromBranch(repository.branch);
	// A tracker's Issue is numbered where the branch says; a bare number
	// where the checkout numbers its Issues.
	const numbered = named?.in ?? repository?.issueRepository;
	return named === undefined || numbered === undefined
		? undefined
		: issueUrl({ ...numbered, number: named.number });
}

/** What `--workspace` names (`TellCall.place`). */
export type WorkspacePlace =
	| { readonly kind: "workspace"; readonly workspace: TellWorkspace }
	/** A folder no workspace has open. */
	| {
			readonly kind: "folder";
			readonly root: string;
			readonly machine: MachineId;
	  };

/** `--worktree-name`'s problem, when one is given, onto `missing`. */
export function worktreeNameProblems(
	name: string | undefined,
	missing: string[],
): void {
	if (name === undefined) return;
	const problem = worktreeNameProblem(name);
	if (problem !== undefined) missing.push(problem);
}

/** Why a Workspace is not a clone's main checkout: git's answer, or DevHub's own. */
export type NotMain =
	| Extract<CheckoutAnswer, { kind: "not" }>["why"]
	| "scratch"
	| "orchestrator";

/** `NotMain`, as `agent new` refuses it. */
export const NOT_MAIN_CHECKOUT: Readonly<Record<NotMain, string>> = {
	"no-repository": "git によればリポジトリではありません",
	worktree: "それ自体が worktree です",
	subfolder: "チェックアウトの最上位ではなく、中のフォルダです",
	bare: "bare リポジトリです",
	"no-origin": "リポジトリに origin のリモートがありません",
	scratch: `${SCRATCH_NAME} です`,
	orchestrator: "リーダーのワークスペースです",
};

/** A Workspace as `workspace list --json` and `workspace show --json` give it: one schema. */
export function workspaceRow(workspace: TellWorkspace) {
	const { repository } = workspace;
	return {
		id: workspace.id,
		name: workspace.name,
		root: workspace.root,
		machine: workspace.machine,
		scratch: workspace.scratch,
		orchestrator: workspace.orchestrator,
		managed: workspace.managed,
		selected: workspace.selected,
		branch: repository?.branch,
		worktreeOf: worktreeOf(repository),
		repositoryUrl: repository?.repositoryUrl,
		issue: branchIssue(repository),
		agents: workspace.agents.map((agent) => agent.id),
		/** `issue` above is the URL the branch's number makes; this is GitHub's answer. */
		github: tellReview(workspace),
	};
}

export function conversationsText(conversations: {
	readonly unresolved: number;
	readonly uncounted: number;
}): string {
	const { unresolved, uncounted } = conversations;
	const count = uncounted > 0 ? `${String(unresolved)}+` : String(unresolved);
	return `未解決の会話 ${count} 件`;
}

/** The row's GitHub facts, short, for the `workspace list` list. */
export function reviewFacts(
	workspace: TellWorkspace,
): readonly (string | undefined)[] {
	const review = tellReview(workspace);
	const pr = review.pullRequest;
	return [
		review.issue !== null
			? `Issue #${String(review.issue.number)} ${review.issue.state}`
			: review.pendingIssue !== null
				? `Issue #${String(review.pendingIssue)} (GitHub に問い合わせ中)`
				: branchIssue(workspace.repository),
		pr === null ? undefined : `PR #${String(pr.number)} ${pullState(pr)}`,
		review.conversations === null || review.conversations.unresolved === 0
			? undefined
			: conversationsText(review.conversations),
		review.checks === null
			? undefined
			: review.checks.state === "passing"
				? "CI passing"
				: `CI ${review.checks.state} (${String(review.checks.state === "failing" ? review.checks.failing : review.checks.pending)} of ${String(review.checks.total)})`,
	];
}

/** A pull request's state in a word: a draft is said for one, which `--json` says beside an open state. */
export function pullState(
	pull: Pick<NonNullable<TellReview["pullRequest"]>, "state" | "draft">,
): string {
	return pull.draft ? "draft" : pull.state;
}
