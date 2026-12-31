import { runsOnOf } from "../../../../model/agentModel.js";
import { ISSUES_TASK_BY_ASSIGN } from "../../../../model/verbCards.js";
import { type GitHubItem, gitHubItemUrl } from "../../../../model/github.js";
import {
	issueLinksIn,
	runsOnWords,
	checkGivenMeta,
	PROMPT_WHEN_READY,
} from "../words/agent.js";
import type { AgentProfileId } from "../../../../model/ids.js";
import { taskMark } from "../../../../model/orchestrationNumbers.js";
import { joined } from "../../../../model/japaneseSpacing.js";
import { namesOfMachine } from "../../../../model/machineId.js";
import { machineNote } from "../../../../model/machineName.js";
import { mustName } from "../words/start.js";
import { unnamed } from "../../../../model/startRules.js";
import {
	type TellPorts,
	type TellClock,
	type TellAnswer,
	type TellWorkspace,
	codeRepositoryOf,
} from "../ports.js";
import type { VerbTable, TellCall } from "../call.js";
import type { TellCommand } from "../command.js";
import { givenFlags } from "../line.js";
import {
	refuseSecondAgent,
	background,
	startInBackground,
	starting,
	putOn,
	waitSaid,
} from "../starts.js";
import {
	requiredProfile,
	startableProfile,
	requiredManaged,
	requiredFollowed,
	runsOnFits,
} from "../startProfile.js";
import { memberProblem } from "../words/task.js";
import { refuseMissing } from "../missing.js";
import { Refusal } from "../../../../model/refusal.js";
import {
	worktreeNameProblems,
	type WorkspacePlace,
	NOT_MAIN_CHECKOUT,
	type NotMain,
} from "../words/workspace.js";
import type { Task } from "../../../../model/tasks.js";
import { nameAndId } from "../../../../model/idNames.js";
import { rootOf } from "../words/session.js";
import { openForCaller } from "../openForCaller.js";

type Ports = Pick<
	TellPorts,
	| "taskStore"
	| "workspaces"
	| "closeAgent"
	| "createAgent"
	| "orchestrator"
	| "manageAgent"
	| "queueText"
	| "checkoutOf"
	| "checkoutAt"
	| "openWorkspace"
	| "startsAwaitingTrust"
	| "panes"
	| "setAgentMeta"
	| "profiles"
>;

/** What `agent new` and `devhub --agent` do, as the wait before it says (`shell/panesWait.ts`). */
export const STARTS_AN_AGENT = "エージェントを始める";

export function agentStartVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"agent-new"> {
	return {
		"agent-new": (command, call) => newAgent(ports, clock, call, command),
	};
}

async function agentWorkspace(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-new" }>,
	mainCheckout: boolean,
): Promise<TellWorkspace> {
	const prepared = call.prepared?.workspaceId;
	if (prepared !== undefined) {
		const found = ports.workspaces().find((one) => one.id === prepared);
		if (found === undefined)
			throw new Refusal(
				`この開始を準備したワークスペース (${prepared}) は、待ちに入ったあとで閉じられました。`,
			);
		return found;
	}
	const place = await call.place(command.workspace!);
	const branch = mainCheckout ? command.branch : undefined;
	if (place.kind === "workspace" && branch === undefined)
		return place.workspace;
	const { root, machine } = rootOf(place);
	const { workspace: opened } = await openForCaller(
		ports,
		call,
		{ root, machine },
		branch,
		branch === undefined ? undefined : command.worktreeName,
	);
	if (opened === undefined)
		throw new Refusal(
			branch === undefined
				? `${root} をワークスペースとして開けませんでした。`
				: `${root} の ${branch} の worktree を開けませんでした。`,
		);
	return opened;
}

/**
 * Undefined where it names nothing: that is refused where the start's place is
 * settled (`agentWorkspace`), after what is missing has been said.
 */
async function placeNamed(
	call: TellCall,
	name: string,
): Promise<WorkspacePlace | undefined> {
	try {
		return await call.place(name);
	} catch {
		return undefined;
	}
}

/**
 * Adds to `missing` what of the names a start must have
 * (`docs/orchestrator.md`, "The orchestrator names everything") it lacks or may
 * not have here. Answers whether the named Workspace is a clone's main
 * checkout.
 */
async function agentNaming(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-new" }>,
	missing: string[],
): Promise<boolean> {
	if (call.prepared?.workspaceId !== undefined) return false;
	const side = call.startSide();
	for (const one of unnamed(side, { agent: true }, { agent: command.name }))
		missing.push(mustName(one));
	worktreeNameProblems(command.worktreeName, missing);
	if (command.workspace === undefined) return false;
	const place = await placeNamed(call, command.workspace);
	if (place === undefined) return false;
	const { root } = rootOf(place);
	const given = givenFlags(command, ["branch", "worktreeName"]);
	if (given.length === 0 && side === "person") return false;
	const checkout = await mainCheckout(ports, place);
	if (checkout.kind !== "main") {
		if (given.length > 0)
			missing.push(
				`${given.join(" と ")} はクローンのメインのチェックアウトの worktree を指しますが、${root} はそうではありません (${NOT_MAIN_CHECKOUT[checkout.why]})。外してください`,
			);
		return false;
	}
	const left = unnamed(
		side,
		{ branch: true, worktree: true },
		{ branch: command.branch, worktree: command.worktreeName },
	);
	for (const one of left)
		missing.push(
			mustName(one, `${root} はクローンのメインのチェックアウトなので、`),
		);
	if (left.length === 0 && given.length === 1)
		missing.push(
			"--branch と --worktree-name は一緒に付けてください (worktree のブランチとフォルダです)",
		);
	return true;
}

async function mainCheckout(
	ports: Ports,
	place: WorkspacePlace,
): Promise<
	{ readonly kind: "main" } | { readonly kind: "not"; readonly why: NotMain }
> {
	const { root, machine } = rootOf(place);
	if (place.kind === "workspace") {
		if (place.workspace.scratch) return { kind: "not", why: "scratch" };
		if (place.workspace.orchestrator === true)
			return { kind: "not", why: "orchestrator" };
	}
	const answer =
		place.kind === "workspace"
			? await ports.checkoutOf(place.workspace.id)
			: await ports.checkoutAt(place);
	if (answer.kind === "unknown")
		throw new Refusal(
			`${joined(`${root}${machineNote(namesOfMachine(machine))}`, "が")}クローンのメインのチェックアウトか分からなかったので、何も始めていません: ${answer.reason}`,
		);
	return answer;
}

/**
 * Refuse a retry of a start whose caller gave up waiting for the person's trust
 * answer: it would be a second Agent once the person answers.
 */
function refuseAwaitingTrust(
	ports: Ports,
	workspace: TellWorkspace,
	profileId: AgentProfileId,
	name: string | undefined,
): void {
	const waiting = ports
		.startsAwaitingTrust()
		.find(
			({ agent }) =>
				agent.workspaceId === workspace.id &&
				(name === undefined
					? !agent.named && agent.profile.id === profileId
					: agent.named && agent.name === name),
		);
	if (waiting === undefined) return;
	throw new Refusal(
		`${workspace.root} での ${name === undefined ? `${profileId} エージェント` : `“${name}”`}の開始が、DevHub でマスターの信頼の答えを待っています (エージェント ${waiting.agent.id})。答えがあればそれが始まるので、これは始めていません。始まるのを待ってください (devhub --tell agent list の control が、始まるまでは launching、始まれば running です)。`,
	);
}

async function newAgent(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-new" }>,
): Promise<TellAnswer> {
	for (const pair of command.meta ?? []) checkGivenMeta(pair.key, pair.value);
	const missing: string[] = [];
	if (command.workspace === undefined)
		missing.push(
			`--workspace を付けてください: ${workspaceChoices(ports)} (devhub --tell workspace list で確かめられます)`,
		);
	const profile = requiredProfile(ports, clock, call, command.profile, missing);
	startableProfile(ports, clock, call, profile, command.task, missing);
	requiredManaged(call, command.managed, profile, command.task, missing);
	if (command.prompt !== undefined)
		requiredFollowed(profile, "--prompt", missing);
	runsOnFits(ports, profile, command, missing);
	const task = command.task === undefined ? undefined : call.task(command.task);
	const waits = waitSaid(ports, call, task);
	if (task !== undefined)
		memberProblem(ports.orchestrator.members, task, command.name, missing);
	// Not a start whose Workspace was settled before (`prepared`): one typed so
	// was refused here when typed, so the only one is DevHub's own 「閉じて開き直す」,
	// in the Workspace its stopped member ran in, the Issue's worktree.
	const issue =
		task === undefined ||
		!call.callerIsOrchestratorSide() ||
		call.prepared?.workspaceId !== undefined
			? undefined
			: task.issue;
	if (issue !== undefined)
		missing.push(await issueAssignInstead(call, task!, issue, command));
	const mainCheckout = await agentNaming(ports, call, command, missing);
	refuseSecondAgent(ports, issueLinksIn(command.meta), missing);
	refuseMissing(missing);
	// Settled now, held or not: only the agent's start waits for a slot.
	const openBefore = new Set(ports.workspaces().map((one) => one.id));
	const workspace = await agentWorkspace(ports, call, command, mainCheckout);
	const opened = openBefore.has(workspace.id)
		? ""
		: ` (このためにワークスペース ${workspace.id} として開きました。表示もフォーカスもしていません)`;
	refuseAwaitingTrust(ports, workspace, profile!.id, command.name);
	if (background(call, task)) {
		const accepted = startInBackground(ports, call, task!, command, {
			workspaceId: workspace.id,
		});
		return { ...accepted, message: `${accepted.message}${opened}${waits}` };
	}
	const asker = call.caller?.asker;
	if (asker !== undefined)
		await ports.panes.free(workspace.id, STARTS_AN_AGENT, asker);
	const managed = call.startsManaged(command);
	const { agentId, bound } = await starting(
		ports,
		task,
		async (context, bind) => {
			const agentId = await ports.createAgent(
				workspace.id,
				profile!.id,
				runsOnOf(command),
				command.name,
				context,
				asker?.held,
			);
			const bound = await putOn(ports, call, bind, agentId, task, {
				managed,
				meta: command.meta,
			});
			return { agentId, bound };
		},
	);
	if (command.prompt !== undefined)
		ports.queueText({
			agentId,
			text: call.bySpeaker(command.prompt, agentId),
		});
	return {
		message: `エージェント ${agentId} (${profile!.id}、${profile!.presentation.toUpperCase()}${runsOnWords(command)}) を ${workspace.root} で起動しています${opened}${bound === undefined ? "" : `。${taskMark(bound.number)} に付けました`}${command.prompt === undefined ? "" : `。${PROMPT_WHEN_READY}`}。${waits}`,
		data: {
			agentId,
			workspaceId: workspace.id,
			profile: profile!.id,
			model: command.model ?? profile!.model ?? null,
			effort: command.effort ?? profile!.effort ?? null,
			managed,
			task: bound?.id ?? null,
		},
	};
}

/**
 * The refusal of `agent new` for a task with an Issue. Its `--repo` and
 * `--workspace` are the code's, whatever repository the Issue is in.
 */
async function issueAssignInstead(
	call: TellCall,
	task: Task,
	item: GitHubItem,
	command: Extract<TellCommand, { verb: "agent-new" }>,
): Promise<string> {
	const issue = gitHubItemUrl(item);
	const place =
		command.workspace === undefined
			? undefined
			: await placeNamed(call, command.workspace);
	const space = place?.kind === "workspace" ? place.workspace : undefined;
	const repository = codeRepositoryOf(space);
	const code =
		space === undefined || repository === undefined
			? undefined
			: `${repository} --workspace ${space.id}`;
	const profile = command.profile ?? "<profile>";
	const head = `${taskMark(task.number)} は Issue ${issue} をリンクしています。メンバーは issue assign で始めてください (メンバーを付け、コードのリポジトリに worktree を作ります)`;
	if (code === undefined)
		return `${head}。--workspace ${command.workspace ?? "-"} はそのクローンではないので、コードのリポジトリを指定してください — devhub --tell issue assign ${issue} --task ${String(task.number)} --repo <作業するコードのリポジトリの GitHub URL> --branch <branch> --worktree-name <folder> --name <name> --profile ${profile} --action <id|none> --managed`;
	return `${head} — devhub --tell issue assign ${issue} --task ${String(task.number)} --repo ${code} --branch <branch> --worktree-name <folder> --name <name> --profile ${profile} --action <id|none> --managed (${ISSUES_TASK_BY_ASSIGN})`;
}

function workspaceChoices(ports: Ports): string {
	const all = ports.workspaces();
	return all.length === 0
		? "開いているものはありません (devhub --tell workspace open <path> で開けます)"
		: all
				.map((one) =>
					one.scratch ? `scratch (${one.id})` : nameAndId(one.name, one.id),
				)
				.join(", ");
}
