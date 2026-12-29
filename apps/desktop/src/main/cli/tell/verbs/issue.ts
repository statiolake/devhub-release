/**
 * `issue`: an Agent started on an Issue or a pull request, and the actions it
 * can be started with.
 */

import { TASK_ISSUE } from "../../../../model/tasks.js";
import { issueLinksIn, checkGivenMeta } from "../words/agent.js";
import type { WorkspaceId } from "../../../../model/ids.js";
import { noIssueAction } from "../../../../model/configTables/agentActions.js";
import { mustName } from "../words/start.js";
import { unnamed } from "../../../../model/startRules.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import { type TellProfile } from "../../../shell/agentProfiles.js";
import { type IssueAssignRequest } from "../../../shell/issueAssignments.js";
import type { VerbTable, TellCall } from "../call.js";
import type { TellCommand } from "../command.js";
import { givenFlags } from "../line.js";
import {
	refuseSecondAgent,
	background,
	startInBackground,
	starting,
	startRecord,
	takeUp,
	waitSaid,
} from "../starts.js";
import {
	gitHubItemUrl,
	itemId,
	linkedItem,
	parseGitHubItemUrl,
	parseGitHubRepositoryUrl,
	repositoryUrl,
	sameRepositoryName,
	ITEM_URL_FORMS,
	REPOSITORY_URL_FORM,
} from "../../../../model/github.js";
import {
	trackerBranchProblem,
	issueActionChoices,
	crossRepository,
	trackerNote,
	promptSummary,
	NO_ACTION_DOES,
} from "../words/issue.js";
import { worktreeNameProblems } from "../words/workspace.js";
import { memberProblem, taskLine } from "../words/task.js";
import { taskMark, type TaskId } from "../../../../model/orchestrationIds.js";
import { isCardOf } from "../../../../model/cardTree.js";
import { ISSUE_LINK_KEY } from "../../../orchestrator/invariant.js";
import { refuseMissing } from "../missing.js";
import { turnReadable } from "../../../../model/turns.js";
import {
	requiredProfile,
	startableProfile,
	requiredManaged,
	modelFits,
	requiredFollowed,
} from "../startProfile.js";
import { codeRepositoryOf } from "../ports.js";
import { NO_ACTION } from "../../../../model/agentActions.js";

/** What `--root` is. */
const ROOT_WORKS = "--root はクローンそのもので作業します";

type Ports = Pick<
	TellPorts,
	| "issueActions"
	| "prepareIssue"
	| "assignIssue"
	| "closeAgent"
	| "orchestrator"
	| "taskStore"
	| "manageAgent"
	| "workspaces"
	| "queueText"
	| "profiles"
	| "setAgentMeta"
>;

export function issueVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"issue-assign" | "issue-actions"> {
	return {
		"issue-assign": (command, call) => assignIssue(ports, clock, call, command),
		"issue-actions": () => listIssueActions(ports),
	};
}

/** Assign Issue's actions: what `--action` takes, and what each says. */
function listIssueActions(ports: Ports): TellAnswer {
	const rows = ports.issueActions().map(({ id, display_name, template }) => ({
		id,
		label: display_name,
		template,
		summary: promptSummary(template),
	}));
	return {
		message: [
			...rows.map((row) => `${row.id}  ${row.label}  — ${row.summary}`),
			`${NO_ACTION}  (${NO_ACTION_DOES})`,
		].join("\n"),
		data: { actions: rows, none: NO_ACTION },
	};
}

async function assignIssue(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	command: Extract<TellCommand, { verb: "issue-assign" }>,
): Promise<TellAnswer> {
	// As `agent new`: every choice the window would make from settings or
	// from the first row is an argument, all checked before anything runs.
	for (const pair of command.meta ?? []) checkGivenMeta(pair.key, pair.value);
	const missing: string[] = [];
	const side = call.startSide();
	const managed = !command.editorOnly && call.startsManaged(command);
	// The code repository: `--repo`, else the one of the task's Workspace
	// (`--task`, never the caller's own filled in), else the Issue's own.
	const typed = parseGitHubItemUrl(command.url);
	const item = typed && ports.taskStore.presentItem(typed);
	if (item === undefined)
		missing.push(
			`${command.url} は GitHub の Issue や pull request の URL ではありません (${ITEM_URL_FORMS})`,
		);
	const repoTask = command.task;
	const repoUrl =
		command.repo ??
		(repoTask === undefined ? undefined : taskRepository(ports, repoTask)) ??
		(item === undefined ? undefined : repositoryUrl(item));
	const repository =
		repoUrl === undefined ? undefined : parseGitHubRepositoryUrl(repoUrl);
	if (repoUrl !== undefined && repository === undefined)
		missing.push(
			`--repo には GitHub リポジトリの URL (${REPOSITORY_URL_FORM}) を渡してください (${JSON.stringify(repoUrl)} ではなく)`,
		);
	// `--workspace`: the person names the clone; it must be one of the
	// code repository, or it is the wrong place, said so.
	const named =
		command.workspace === undefined
			? undefined
			: call.workspace(command.workspace);
	if (named !== undefined && repository !== undefined) {
		const its = parseGitHubRepositoryUrl(named.repository?.repositoryUrl ?? "");
		if (its === undefined || !sameRepositoryName(its, repository))
			missing.push(
				`--workspace ${command.workspace!} は ${named.repository?.repositoryUrl ?? "GitHub リポジトリなし"} の ${named.root} で、${repositoryUrl(repository)} のものではありません`,
			);
	}
	if (
		command.branch !== undefined &&
		item !== undefined &&
		repository !== undefined
	)
		trackerBranchProblem(command.branch, item, repository, missing);
	// From the leader's side the branch is named either way (`unnamed`).
	if (
		side === "person" &&
		command.branch === undefined &&
		command.place !== "root"
	)
		missing.push(
			`--branch <name> か --root を付けてください: --branch NAME は NAME の worktree (なければ作る) で、${ROOT_WORKS} (--branch があれば NAME に切り替え、なければそのまま)`,
		);
	let profile: TellProfile | undefined;
	let action: string | undefined;
	if (command.editorOnly) {
		const extra = [
			...givenFlags(command, ["profile", "action", "meta", "prompt", "name"]),
			// One field of two flags.
			...(command.managed === undefined ? [] : ["--managed/--unmanaged"]),
			...givenFlags(command, ["model"]),
		];
		if (extra.length > 0)
			missing.push(
				`${extra.join(", ")} はエージェントについてのもので、--editor-only はエージェントを始めません。外してください`,
			);
	} else {
		profile = requiredProfile(ports, clock, call, command.profile, missing);
		startableProfile(ports, clock, call, profile, command.task, missing);
		requiredManaged(
			call,
			command.managed,
			profile,
			command.task,
			missing,
			true,
		);
		modelFits(profile, command.model, missing);
		const actions = ports.issueActions();
		const choices = issueActionChoices(actions);
		if (command.action === undefined)
			missing.push(
				`--action <id> を付けてください: 新しいエージェントに最初に伝えることです。次から選んでください: ${choices}`,
			);
		else if (
			command.action !== NO_ACTION &&
			!actions.some((one) => one.id === command.action)
		)
			missing.push(
				`${noIssueAction(command.action)}--action は次から選んでください: ${choices}`,
			);
		else if (command.action !== NO_ACTION) action = command.action;
		const told = givenFlags({ ...command, action }, ["action", "prompt"]);
		if (told.length > 0) requiredFollowed(profile, told.join(" と "), missing);
	}
	worktreeNameProblems(command.worktreeName, missing);
	if (command.place === "root" && command.worktreeName !== undefined)
		missing.push(
			`--worktree-name は worktree の名前で、${ROOT_WORKS}。--worktree-name を外してください`,
		);
	for (const one of unnamed(
		side,
		{
			agent: !command.editorOnly,
			branch: true,
			worktree: command.place !== "root",
		},
		{
			agent: command.name,
			branch: command.branch,
			worktree: command.worktreeName,
		},
	))
		missing.push(mustName(one));
	if (managed && command.task === undefined)
		missing.push(
			"管理下で Issue を始めるには --task <id> を付けてください: この Issue のために作ったタスクです (task new --issue)",
		);
	if (command.editorOnly && command.task !== undefined)
		missing.push(
			"--task はエージェントを付けるもので、--editor-only はエージェントを始めません。どちらかを外してください",
		);
	const given =
		command.task === undefined ? undefined : call.task(command.task);
	// A task waiting in the plan is assigned all the same: its wait is said
	// with the answer, never a refusal (as
	// `agent resume`). Said when typed, once.
	const waits = waitSaid(ports, call, given);
	if (given !== undefined) {
		memberProblem(ports.orchestrator.members, given, command.name, missing);
		// A task's Issue is set when it is made: assign only what it is
		// for — its Issue, or one of that Issue's pull requests.
		if (item !== undefined && !isCardOf(given, item))
			missing.push(
				given.issue === undefined
					? `${taskMark(given.id)} には Issue がありません (${TASK_ISSUE})。${command.url} のタスクを作り (task new --title … --issue ${command.url})、そこで割り当ててください (作業は task bind で移せます)`
					: `${taskMark(given.id)} は ${gitHubItemUrl(given.issue)} のタスクで、${command.url} はその Issue でもその pull request でもありません (${TASK_ISSUE})。${command.url} の作業は別のタスクにしてください (task new --title … --issue <その Issue>)`,
			);
	}
	if (
		managed &&
		(command.meta ?? []).some(
			({ key, value }) =>
				key === ISSUE_LINK_KEY && linkedItem(value) !== (item && itemId(item)),
		)
	)
		missing.push(
			"管理下の Issue の開始では、--meta issue で項目を変えられません。外してください",
		);

	if (!command.editorOnly)
		refuseSecondAgent(
			ports,
			[command.url, ...issueLinksIn(command.meta)],
			missing,
		);
	refuseMissing(missing);
	// The clone, the fetch and the branch's folder are settled now, held or
	// not (a wrong `--repo` or `--branch` is refused here, as it would be
	// with a free slot): only the agent's start waits for a slot.
	const request: IssueAssignRequest = {
		item: typed!,
		repository: repository!,
		workspace: named?.id,
		branch: command.branch,
		...(command.worktreeName === undefined
			? {}
			: { worktreeName: command.worktreeName }),
		place: command.place,
		profile: profile?.id,
		action,
		editorOnly: command.editorOnly,
		...(command.name === undefined ? {} : { name: command.name.trim() }),
		offline: command.offline === true,
		...(managed ? { managed: true as const } : {}),
		...(command.model === undefined ? {} : { model: command.model }),
	};
	const prepared =
		call.prepared !== undefined && "place" in call.prepared
			? call.prepared
			: await ports.prepareIssue(request);
	const target = given;
	if (background(call, target)) {
		const accepted = startInBackground(ports, call, target!, command, prepared);
		return { ...accepted, message: `${accepted.message}${waits}` };
	}
	// Bound as part of its start (`starting`), before it is made managed
	// or tagged.
	const { assigned, task } = await starting(
		ports,
		target,
		async (context, bind) => {
			const assigned = await ports.assignIssue(
				request,
				prepared,
				context,
				call.caller?.asker?.held,
			);
			const made = assigned.agentId;
			const task =
				made === undefined || target === undefined
					? undefined
					: ports.orchestrator.board.taskRef(
							await bind(made, () =>
								ports.orchestrator.tasks.bindTask(target.id, made),
							),
						);
			if (assigned.agentId !== undefined)
				await takeUp(
					ports,
					assigned.agentId,
					managed,
					command.meta ?? [],
					startRecord(ports, call, "started"),
				);
			return { assigned, task };
		},
	);
	const workspace = ports
		.workspaces()
		.find((each) => each.id === assigned.workspaceId);
	// A tracker's Issue: the member is told where the code and the PR go.
	const code = workspace?.repository?.repositoryUrl;
	const tracker = crossRepository(item!, code)
		? trackerNote(item!, code!)
		: undefined;
	if (assigned.agentId !== undefined) {
		const leader =
			command.prompt !== undefined
				? call.bySpeaker(
						tracker === undefined
							? command.prompt
							: `${tracker}\n\n${command.prompt}`,
						assigned.agentId,
					)
				: tracker === undefined
					? undefined
					: call.bySpeaker(tracker, assigned.agentId);
		if (leader !== undefined && turnReadable(profile!))
			ports.queueText({ agentId: assigned.agentId, text: leader });
	}
	// Only the note is left for one that is never told anything: a start
	// with words of its own was refused before (`requiredFollowed`).
	const untold =
		tracker === undefined || profile === undefined || turnReadable(profile)
			? ""
			: ` このエージェントに DevHub は何も伝えられないので、次のことはマスターがターミナルで伝えてください: ${tracker}`;
	// Said, because it is the one thing about the branch that may be old.
	const stale =
		command.offline === true && assigned.origin === "on-disk"
			? " origin は fetch していません。このマシンにあるブランチから始めました。"
			: "";
	return {
		message:
			(assigned.agentId === undefined
				? `${command.url} のために ${workspace?.root ?? "ワークスペース"} を開きました。`
				: `エージェント ${assigned.agentId}${command.name === undefined ? "" : ` (${command.name.trim()})`} が ${workspace?.root ?? "そのワークスペース"} で ${command.url} に取りかかります (${task === undefined ? "タスクなし" : taskLine(task)})。`) +
			stale +
			untold +
			waits,
		data: { ...assigned, root: workspace?.root, task: task?.id ?? null },
	};
}

/**
 * The code repository a task's work is in: the GitHub URL of the
 * repository Workspace its agents work or worked in, when one is open.
 */
function taskRepository(ports: Ports, id: TaskId): string | undefined {
	const task = ports.taskStore.task(id);
	if (task === undefined) return undefined;
	const ids = new Set<WorkspaceId | undefined>(
		ports.orchestrator.members.agentsOf(task).map((one) => one.workspaceId),
	);
	return ports
		.workspaces()
		.filter((one) => ids.has(one.id))
		.map(codeRepositoryOf)
		.find((url) => url !== undefined);
}
