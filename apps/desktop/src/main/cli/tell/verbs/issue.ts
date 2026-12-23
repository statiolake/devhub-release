/**
 * `issue`: an Agent started on an Issue or a pull request, and the actions it
 * can be started with.
 */

import { NAME_FROM_LEADER, checkGivenMeta } from "../words/agent.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import { type TellProfile } from "../../../shell/agentProfiles.js";
import { type IssueAssignRequest } from "../../../shell/issueAssignments.js";
import type { VerbTable, TellCall } from "../call.js";
import type { TellCommand } from "../command.js";
import {
	startsFromOrchestratorSide,
	refuseSecondAgent,
	background,
	startInBackground,
	starting,
	startRecord,
	tag,
} from "../starts.js";
import {
	parseGitHubItemUrl,
	parseGitHubRepositoryUrl,
	sameRepositoryName,
	gitHubUrlKey,
	repositoryUrl,
	gitHubItemKey,
	gitHubItemUrl,
} from "../../../../model/github.js";
import {
	trackerBranchProblem,
	issueActionChoices,
	NO_ACTION,
	crossRepository,
	trackerNote,
	promptSummary,
} from "../words/issue.js";
import { worktreeNameProblems } from "../words/workspace.js";
import {
	waitingWords,
	sameMemberProblem,
	roleOf,
	taskLine,
} from "../words/task.js";
import { ISSUE_LINK_KEY } from "../../../orchestrator/invariant.js";
import { refuseMissing } from "../missing.js";
import { turnReadable } from "../../../../model/turns.js";
import {
	requiredProfile,
	requiredGui,
	memberRefused,
	requiredManaged,
	modelFits,
	requiredFollowed,
} from "../startProfile.js";

type Ports = Pick<
	TellPorts,
	| "issueActions"
	| "prepareIssue"
	| "assignIssue"
	| "orchestrator"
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
			`${NO_ACTION}  (エージェントを始めて何も伝えない)`,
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
	const managed =
		!command.editorOnly &&
		(command.managed === true || call.callerIsOrchestratorSide());
	// The code repository: `--repo`, else the one of the task's Workspace
	// (`--task`, never the caller's own filled in), else the Issue's own.
	const item = parseGitHubItemUrl(command.url);
	if (item === undefined)
		missing.push(
			`${command.url} は GitHub の Issue や pull request の URL ではありません`,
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
			`--repo には GitHub リポジトリの URL (https://github.com/OWNER/NAME) を渡してください (${JSON.stringify(repoUrl)} ではなく)`,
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
	if (command.branch === undefined && command.place !== "root")
		missing.push(
			"--branch <name> か --root を付けてください: --branch NAME は NAME の worktree (なければ作る) で、--root はクローンそのもので作業します (--branch があれば NAME に切り替え、なければそのまま)",
		);
	let profile: TellProfile | undefined;
	let action: string | undefined;
	if (command.editorOnly) {
		const extra = [
			command.profile === undefined ? undefined : "--profile",
			command.action === undefined ? undefined : "--action",
			command.meta === undefined ? undefined : "--meta",
			command.prompt === undefined ? undefined : "--prompt",
			command.name === undefined ? undefined : "--name",
			command.managed === undefined ? undefined : "--managed/--unmanaged",
			command.model === undefined ? undefined : "--model",
		].filter((flag) => flag !== undefined);
		if (extra.length > 0)
			missing.push(
				`${extra.join(", ")} はエージェントについてのもので、--editor-only はエージェントを始めません。外してください`,
			);
	} else {
		profile = requiredProfile(ports, clock, call, command.profile, missing);
		requiredGui(call, profile, missing);
		memberRefused(ports, clock, call, profile, command.task, missing);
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
				`'${command.action}' という Issue のアクションはありません。--action は次から選んでください: ${choices}`,
			);
		else if (command.action !== NO_ACTION) action = command.action;
		const told = [
			action === undefined ? undefined : "--action",
			command.prompt === undefined ? undefined : "--prompt",
		].filter((flag) => flag !== undefined);
		if (told.length > 0) requiredFollowed(profile, told.join(" と "), missing);
	}
	// A managed Issue start names the branch, the
	// worktree's folder and the agent (docs/orchestrator.md, "Managed
	// agents"). Nothing is derived from the Issue or the branch.
	worktreeNameProblems(command.worktreeName, missing);
	if (command.place === "root" && command.worktreeName !== undefined)
		missing.push(
			"--worktree-name は worktree の名前で、--root はクローンそのもので作業します。--worktree-name を外してください",
		);
	if (managed || (command.editorOnly && startsFromOrchestratorSide(call))) {
		if (command.branch === undefined && command.place === "root")
			missing.push(
				"リーダーの側からは --root でも --branch <branch> を付けてください: クローンを切り替えるブランチで、あなたが決めます",
			);
		if (command.place !== "root" && command.worktreeName === undefined)
			missing.push(
				"リーダーの側からは --worktree-name <folder> を付けてください: クローンの隣に作る worktree のフォルダ名で、あなたが決めます (DevHub は Issue やブランチから決めません)",
			);
		if (!command.editorOnly && command.name === undefined)
			missing.push(NAME_FROM_LEADER);
	}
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
	if (given?.state.kind === "done")
		missing.push(
			`%${String(given.id)} は完了しています。新しい作業は開いているタスクに付けてください`,
		);
	// A task waiting in the plan is assigned all the same: its wait is said
	// with the answer, never a refusal (as
	// `agent resume`). Said when typed, once.
	const waits =
		given === undefined || call.background ? "" : waitingWords(given);
	if (given !== undefined) {
		sameMemberProblem(given, command.name, missing);
		// A task's Issue is set when it is made: assign only what it is
		// for — its Issue, or one of that Issue's pull requests.
		const key = gitHubUrlKey(command.url);
		const own = [
			...(given.issue === undefined ? [] : [given.issue]),
			...(given.pulls ?? []),
		];
		if (key !== undefined && !own.some((item) => gitHubItemKey(item) === key))
			missing.push(
				given.issue === undefined
					? `%${String(given.id)} には Issue がありません。タスクの Issue は作るときにだけ決まります。${command.url} のタスクを作り (task new --title … --issue ${command.url})、そこで割り当ててください (作業は task bind で移せます)`
					: `%${String(given.id)} は ${gitHubItemUrl(given.issue)} のタスクで、${command.url} はその Issue でもその pull request でもありません。タスクの Issue は変わりません。${command.url} の作業は別のタスクにしてください (task new --title … --issue <その Issue>)`,
			);
	}
	if (
		managed &&
		(command.meta ?? []).some(
			({ key, value }) =>
				key === ISSUE_LINK_KEY &&
				gitHubUrlKey(value) !== gitHubUrlKey(command.url),
		)
	)
		missing.push(
			"管理下の Issue の開始では、--meta issue で項目を変えられません。外してください",
		);

	if (!command.editorOnly)
		refuseSecondAgent(
			ports,
			[
				command.url,
				...(command.meta ?? [])
					.filter((pair) => pair.key === ISSUE_LINK_KEY)
					.map((pair) => pair.value),
			],
			missing,
		);
	refuseMissing(missing);
	// The clone, the fetch and the branch's folder are settled now, held or
	// not (a wrong `--repo` or `--branch` is refused here, as it would be
	// with a free slot): only the agent's start waits for a slot.
	const request: IssueAssignRequest = {
		url: command.url,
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
	const { assigned, task } = await starting(ports, target, async (context) => {
		const assigned = await ports.assignIssue(request, prepared, context);
		const task =
			assigned.agentId === undefined || target === undefined
				? undefined
				: ports.orchestrator.board.taskWire(
						ports.orchestrator.tasks.bindTask(
							target.id,
							[assigned.agentId],
							roleOf(command.role),
						),
					);
		if (assigned.agentId !== undefined && managed)
			await ports.manageAgent(assigned.agentId);
		if (assigned.agentId !== undefined)
			await tag(
				ports,
				assigned.agentId,
				command.meta ?? [],
				startRecord(ports, call, "started"),
			);
		return { assigned, task };
	});
	const workspace = ports
		.workspaces()
		.find((each) => each.id === assigned.workspaceId);
	// A tracker's Issue: the member is told where the code and the PR go.
	const code = workspace?.repository?.repositoryUrl;
	const tracker = crossRepository(command.url, code)
		? trackerNote(command.url, code!)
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
			ports.queueText(assigned.agentId, leader);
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
 * repository Workspace its agents are in, when there is one.
 */
function taskRepository(ports: Ports, id: number): string | undefined {
	const task = ports.orchestrator.board
		.taskWires()
		.find((one) => one.id === id);
	if (task === undefined) return undefined;
	const ids = new Set(task.agents.map((one) => one.agentId));
	const space = ports
		.workspaces()
		.find(
			(one) =>
				!one.scratch &&
				one.orchestrator !== true &&
				one.repository?.repositoryUrl !== undefined &&
				one.agents.some((agent) => ids.has(agent.id)),
		);
	return space?.repository?.repositoryUrl;
}
