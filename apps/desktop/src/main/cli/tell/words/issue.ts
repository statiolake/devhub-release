/**
 * An Issue in an answer, the repository its work is in, and what is asked of an
 * Agent that starts on one.
 */

import {
	issueName,
	branchNamesIssue,
	type GitHubItem,
	type RepositoryReference,
	sameRepositoryName,
	parseGitHubItemUrl,
	parseGitHubRepositoryUrl,
	repositoryName,
	gitHubItemUrl,
} from "../../../../model/github.js";
import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";
import type { IssueAction } from "../ports.js";

/** `--action none`: start the agent and tell it nothing. */
export const NO_ACTION = "none";

/** The task's controlling Issue's URL; undefined: a task with no Issue. */
export function taskIssue(task: TaskWire): string | undefined {
	return task.issue && gitHubItemUrl(task.issue);
}

/** The Issue's repository is not the code repository (a tracker's Issue). */
export function crossRepository(
	issue: string,
	codeRepositoryUrl: string | undefined,
): boolean {
	const tracker = parseGitHubItemUrl(issue);
	const code = parseGitHubRepositoryUrl(codeRepositoryUrl ?? "");
	return (
		tracker !== undefined &&
		code !== undefined &&
		!sameRepositoryName(tracker, code)
	);
}

/** What a member on a tracker's Issue is told: where the code and the PR go. */
export function trackerNote(issue: string, codeRepositoryUrl: string): string {
	const item = parseGitHubItemUrl(issue)!;
	const tracker = repositoryName(item);
	const number = String(item.number);
	const its = parseGitHubRepositoryUrl(codeRepositoryUrl);
	const code = its === undefined ? codeRepositoryUrl : repositoryName(its);
	return `Issue ${issue} はトラッカーのリポジトリ ${tracker} にあります。コードの変更と pull request はコードのリポジトリ ${code} (この worktree) に置いてください。pull request では Issue を #${number} ではなく ${tracker}#${number} (または URL) と完全な形で参照してください。ブランチ名も完全な形 (${tracker}#${number}) で Issue を指します。DevHub はそれでこの worktree の Issue を読むので、ブランチ名を変えるときも残してください (${number} だけだと ${code}#${number} と読まれます)。`;
}

/**
 * A tracker's Issue started in another repository's clone (`issue assign
 * --repo`): its `--branch` must name it in full (`issueName`), because
 * the branch is how DevHub reads a worktree's Issue (`issueFromBranch`), and
 * a bare number there is the code repository's own Issue of that number.
 * A pull request is its head branch, whatever it is called, and an Issue in
 * the code repository itself needs no repository in its branch.
 */
export function trackerBranchProblem(
	branch: string,
	item: GitHubItem,
	code: RepositoryReference,
	missing: string[],
): void {
	if (item.kind !== "issue" || sameRepositoryName(item, code)) return;
	if (branchNamesIssue(branch, item, code)) return;
	const mark = issueName(item);
	missing.push(
		`--branch ${branch} に ${mark} が入っていません。別のリポジトリの Issue のための ${code.owner}/${code.repository} のブランチは、DevHub が worktree の Issue を読めるよう完全な形で指します (番号だけだと ${code.owner}/${code.repository} 自身の Issue です)。${mark} を入れてください。例: --branch feature/${mark}-<短い説明>`,
	);
}

/**
 * What `--action` takes, said in a refusal: each action's id, label and
 * the gist of its wording, then `none` — so the refusal alone is enough
 * to choose (`issue actions` lists the same).
 */
export function issueActionChoices(actions: readonly IssueAction[]): string {
	return [
		...actions.map(
			(one) =>
				`${one.id} (${one.display_name}: ${promptSummary(one.template)})`,
		),
		`${NO_ACTION} (エージェントを始めて何も伝えない)`,
	].join("; ");
}

/** A template's first line that says something, for a listing. */
export function promptSummary(template: string): string {
	const line =
		template
			.split("\n")
			.map((each) => each.trim())
			.find((each) => each.length > 0) ?? "";
	return [...line].length > 80 ? `${[...line].slice(0, 79).join("")}…` : line;
}
