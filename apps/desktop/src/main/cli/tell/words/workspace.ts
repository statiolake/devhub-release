/**
 * A Workspace in an answer, and its folder.
 */

import { iso } from "./time.js";
import type { WorkspaceRepository } from "../../../../model/workspaceRepository.js";
import { type MachineFolder } from "../../../../model/machineId.js";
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
	anyUnresolved,
	conversationsText,
	stateSansDraft,
	type Checks,
} from "../../../../model/github.js";

type PullStanding = NonNullable<
	NonNullable<WorkspaceRepository["pullRequest"]>["pull"]
>;

/**
 * What a Workspace's branch is about on GitHub: the facts the Sidebar row's
 * tooltip shows (`rowDescription.ts`), nothing fetched for the command line.
 * Every field is there, null when DevHub does not know it.
 */
export interface TellReview {
	readonly issue: {
		readonly number: number;
		readonly title: string;
		readonly url: string;
		readonly state: "open" | "closed";
		readonly projects: readonly {
			readonly project: string;
			readonly lane: string | null;
		}[];
	} | null;
	readonly pullRequest: {
		readonly number: number;
		readonly title: string;
		readonly url: string;
		readonly state: "open" | "closed" | "merged";
		readonly draft: boolean;
		/** `none`: GitHub has no review decision. */
		readonly review: NonNullable<PullStanding["review"]> | "none";
	} | null;
	/** Null without a pull request. */
	readonly conversations: PullStanding["conversations"] | null;
	/**
	 * `passedOrSkipped` is what neither fails nor is pending: DevHub does not
	 * count passed apart from skipped or neutral. Null when nothing has reported
	 * on the head commit (or there is no pull request).
	 */
	readonly checks:
		| (Checks & {
				readonly passedOrSkipped: number;
		  })
		| null;
	/** The Issue the branch names, while GitHub has not answered about it. */
	readonly pendingIssue: number | null;
	/** Then `pullRequest` is null and does not say that there is none. */
	readonly pullRequestUnknown: boolean;
	readonly unavailable: string | null;
	/** When git and GitHub had both been asked about this Workspace. */
	readonly fetchedAt: string | null;
	/** Why GitHub's last look at it was incomplete: what is shown may be older. */
	readonly stale: string | null;
}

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
						state: stateSansDraft(pullRequest.state),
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
		fetchedAt: iso(age.readAt),
		stale: age.incomplete?.message ?? null,
	};
}

/** By the number alone: GitHub need not have answered. */
function branchIssue(
	repository: WorkspaceRepository | undefined,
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

export type WorkspacePlace =
	| { readonly kind: "workspace"; readonly workspace: TellWorkspace }
	/** A folder no workspace has open. */
	| (MachineFolder & { readonly kind: "folder" });

export function worktreeNameProblems(
	name: string | undefined,
	missing: string[],
): void {
	if (name === undefined) return;
	const problem = worktreeNameProblem(name);
	if (problem !== undefined) missing.push(problem);
}

export type NotMain =
	| Extract<CheckoutAnswer, { kind: "not" }>["why"]
	| "scratch"
	| "orchestrator";

export const NOT_MAIN_CHECKOUT: Readonly<Record<NotMain, string>> = {
	"no-repository": "git によればリポジトリではありません",
	worktree: "それ自体が worktree です",
	subfolder: "チェックアウトの最上位ではなく、中のフォルダです",
	bare: "bare リポジトリです",
	"no-origin": "リポジトリに origin のリモートがありません",
	scratch: `${SCRATCH_NAME} です`,
	orchestrator: "リーダーのワークスペースです",
};

/** A Workspace as `workspace list --json` and `workspace show --json` give it. */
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
		/**
		 * GitHub's answer, where `issue` above is only the URL the branch's number
		 * makes.
		 */
		github: tellReview(workspace),
	};
}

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
		review.conversations === null || !anyUnresolved(review.conversations)
			? undefined
			: conversationsText(review.conversations),
		review.checks === null
			? undefined
			: review.checks.state === "passing"
				? "CI passing"
				: `CI ${review.checks.state} (${String(review.checks.state === "failing" ? review.checks.failing : review.checks.pending)} of ${String(review.checks.total)})`,
	];
}

/** A draft in place of its state, which is `open` then. */
export function pullState(
	pull: Pick<NonNullable<TellReview["pullRequest"]>, "state" | "draft">,
): string {
	return pull.draft ? "draft" : pull.state;
}
