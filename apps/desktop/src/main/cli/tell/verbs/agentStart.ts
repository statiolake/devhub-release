/**
 * `agent new`: an Agent started, in the Workspace the line names.
 */

import { joined } from "../../../../model/japaneseSpacing.js";
import { namesOfMachine } from "../../../../model/machineId.js";
import { machineNote } from "../../../../model/machineName.js";
import { NAME_FROM_LEADER, checkGivenMeta } from "../words/agent.js";
import type {
	TellPorts,
	TellClock,
	TellAnswer,
	TellWorkspace,
} from "../ports.js";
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
	requiredProfile,
	requiredGui,
	memberRefused,
	requiredManaged,
	requiredFollowed,
	modelFits,
} from "../startProfile.js";
import { waitingWords, sameMemberProblem, roleOf } from "../words/task.js";
import { taskIssue } from "../words/issue.js";
import { ISSUE_LINK_KEY } from "../../../orchestrator/invariant.js";
import { refuseMissing } from "../missing.js";
import { Refusal } from "../../../../model/refusal.js";
import {
	worktreeNameProblems,
	type WorkspacePlace,
	NOT_MAIN_CHECKOUT,
	type NotMain,
} from "../words/workspace.js";
import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";

type Ports = Pick<
	TellPorts,
	| "workspaces"
	| "createAgent"
	| "orchestrator"
	| "manageAgent"
	| "queueText"
	| "checkoutOf"
	| "checkoutAt"
	| "openWorkspace"
	| "startsAwaitingTrust"
	| "setAgentMeta"
	| "profiles"
>;

export function agentStartVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"agent-new"> {
	return {
		"agent-new": (command, call) => newAgent(ports, clock, call, command),
	};
}

/**
 * The Workspace a new agent starts in: the one named, or, in a clone's
 * main checkout, the worktree of `--branch` in the folder
 * `--worktree-name` (required there from the orchestrator's side:
 * `agentNaming`). A start that was held settled it when it was typed; it is
 * read back, and one that closed since is a failure of the launch.
 */
async function agentWorkspace(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-new" }>,
	/** `agentNaming`'s answer: the named Workspace is a clone's main checkout. */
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
	// A clone's main checkout with `--branch`: the worktree is made from
	// the clone's folder, which need not be open as a Workspace itself.
	// A folder nobody has open, otherwise: opened as `workspace open`
	// opens one (unfocused, nothing run in it), and the agent starts
	// there. The start then asks the person's trust as any start does.
	const { root, machine } =
		place.kind === "workspace" ? place.workspace : place;
	const id = await ports.openWorkspace(
		root,
		machine,
		branch,
		startsFromOrchestratorSide(call) ? "orchestrator" : "person",
		branch === undefined ? undefined : command.worktreeName,
	);
	const opened = ports.workspaces().find((each) => each.id === id);
	if (opened === undefined)
		throw new Refusal(
			branch === undefined
				? `${root} をワークスペースとして開けませんでした。`
				: `${root} の ${branch} の worktree を開けませんでした。`,
		);
	return opened;
}

/**
 * `agent new`'s names, which the orchestrator's side gives every one of
 * (docs/orchestrator.md, "Managed agents"): `--name`, and in a clone's
 * main checkout the worktree's `--branch` and `--worktree-name` (DevHub
 * makes up neither). Anywhere else the two are refused: the Workspace is
 * the worktree already. Answers whether the named Workspace is a clone's
 * main checkout (`mainCheckout`), asked of git only when a flag or the
 * orchestrator's side depends on it; a start prepared when it was typed
 * is not asked again.
 */
async function agentNaming(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-new" }>,
	missing: string[],
): Promise<boolean> {
	if (call.prepared?.workspaceId !== undefined) return false;
	const orchestratorSide = startsFromOrchestratorSide(call);
	if (orchestratorSide && command.name === undefined)
		missing.push(NAME_FROM_LEADER);
	worktreeNameProblems(command.worktreeName, missing);
	if (command.workspace === undefined) return false;
	let place: WorkspacePlace;
	try {
		place = await call.place(command.workspace);
	} catch {
		// What names nothing is refused where the start's place is settled
		// (`agentWorkspace`), after what is missing has been said.
		return false;
	}
	const workspace = place.kind === "workspace" ? place.workspace : place;
	const given = [
		command.branch === undefined ? undefined : "--branch",
		command.worktreeName === undefined ? undefined : "--worktree-name",
	].filter((one) => one !== undefined);
	if (given.length === 0 && !orchestratorSide) return false;
	const checkout = await mainCheckout(ports, place);
	if (checkout.kind !== "main") {
		if (given.length > 0)
			missing.push(
				`${given.join(" と ")} はクローンのメインのチェックアウトの worktree を指しますが、${workspace.root} はそうではありません (${NOT_MAIN_CHECKOUT[checkout.why]})。外してください`,
			);
		return false;
	}
	if (orchestratorSide) {
		if (command.branch === undefined)
			missing.push(
				`クローンのメインのチェックアウト ${workspace.root} では、リーダーの側からは --branch <branch> を付けてください: エージェントはチェックアウトそのものではなく、そのブランチの worktree (まだなければ origin の既定から作ります) で作業します`,
			);
		if (command.worktreeName === undefined)
			missing.push(
				`${workspace.root} では、リーダーの側からは --worktree-name <folder> を付けてください: クローンの隣に作る worktree のフォルダ名で、あなたが決めます`,
			);
	} else if (given.length === 1)
		missing.push(
			"--branch と --worktree-name は一緒に付けてください (worktree のブランチとフォルダです)",
		);
	return true;
}

/**
 * Is `workspace` a clone's main checkout? The one decision `agent new`'s
 * `--branch` and `--worktree-name` rest on, asked of git on the
 * Workspace's machine (`TellPorts.checkoutOf`, `readCheckout`). The
 * Scratch and the orchestrator's Workspace never are. git that did not
 * answer is thrown with its reason, never read as "no repository".
 */
async function mainCheckout(
	ports: Ports,
	place: WorkspacePlace,
): Promise<
	{ readonly kind: "main" } | { readonly kind: "not"; readonly why: NotMain }
> {
	const workspace = place.kind === "workspace" ? place.workspace : place;
	if (place.kind === "workspace") {
		if (place.workspace.scratch) return { kind: "not", why: "scratch" };
		if (place.workspace.orchestrator === true)
			return { kind: "not", why: "orchestrator" };
	}
	const answer =
		place.kind === "workspace"
			? await ports.checkoutOf(place.workspace.id)
			: await ports.checkoutAt(place.root, place.machine);
	if (answer.kind === "unknown")
		throw new Refusal(
			`${joined(`${workspace.root}${machineNote(namesOfMachine(workspace.machine))}`, "が")}クローンのメインのチェックアウトか分からなかったので、何も始めていません: ${answer.reason}`,
		);
	return answer;
}

/**
 * Refuse a start that is the same as one waiting on the person's trust
 * answer — the same name, or with none the same profile, in the same
 * Workspace: a retry of a start whose caller gave up waiting, which
 * would be a second Agent once the person answers. Said with the id the
 * first one will have, so the caller can wait for it instead.
 */
function refuseAwaitingTrust(
	ports: Ports,
	workspace: TellWorkspace,
	profileId: string,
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
	// Every choice named: nothing here falls back on a setting or on the
	// first of a list, because an agent calling this must get the same
	// thing whatever the person's settings say. Checked before anything is
	// done, so a refusal changes nothing.
	for (const pair of command.meta ?? []) checkGivenMeta(pair.key, pair.value);
	const missing: string[] = [];
	if (command.workspace === undefined)
		missing.push(
			`--workspace を付けてください: ${workspaceChoices(ports)} (devhub --tell workspace list で確かめられます)`,
		);
	const profile = requiredProfile(ports, clock, call, command.profile, missing);
	requiredGui(call, profile, missing);
	memberRefused(ports, clock, call, profile, command.task, missing);
	requiredManaged(call, command.managed, profile, command.task, missing);
	if (command.prompt !== undefined)
		requiredFollowed(profile, "--prompt", missing);
	modelFits(profile, command.model, missing);
	const task = command.task === undefined ? undefined : call.task(command.task);
	if (task?.state.kind === "done")
		missing.push(
			`%${String(task.id)} は完了しています。新しい作業は開いているタスクに付けてください (task new)`,
		);
	// A task waiting in the plan is started on all the same: its wait is
	// said with the answer, never a refusal
	// (as `agent resume`). Said when typed, once: one given past the slots
	// and carried out now is not said again.
	const waits = task === undefined || call.background ? "" : waitingWords(task);
	// Read again when a held start is carried out: the task's agents now.
	if (task !== undefined) sameMemberProblem(task, command.name, missing);
	// From the orchestrator's side a task's Issue is started the one way
	// that links it and makes its worktree: `issue assign`. Not a start
	// whose Workspace was settled before (`prepared`): one typed so was
	// refused here when typed, so the only one is DevHub's own
	// 「閉じて開き直す」, in the Workspace its stopped member ran in — the
	// Issue's worktree, made already.
	const issue =
		task === undefined ||
		!startsFromOrchestratorSide(call) ||
		call.prepared?.workspaceId !== undefined
			? undefined
			: taskIssue(task);
	if (issue !== undefined)
		missing.push(issueAssignInstead(ports, task!, issue, command));
	const mainCheckout = await agentNaming(ports, call, command, missing);
	refuseSecondAgent(
		ports,
		(command.meta ?? [])
			.filter((pair) => pair.key === ISSUE_LINK_KEY)
			.map((pair) => pair.value),
		missing,
	);
	refuseMissing(missing);
	// Everything that can be settled before the agent exists is settled
	// now, held or not (the worktree and its branch, from the
	// orchestrator's side): only the agent's start waits for a slot.
	// From the orchestrator's side an agent never works in a clone's main
	// checkout: a repository workspace is replaced by a worktree of its own
	// (made, or the one there already), of the --branch in the folder
	// --worktree-name the caller gave.
	const openBefore = new Set(ports.workspaces().map((one) => one.id));
	const workspace = await agentWorkspace(ports, call, command, mainCheckout);
	// Opened for this start (a folder given by its path, or a worktree
	// made): said in the answer, never done silently.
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
	// Bound as part of its start: from its creation to its bind it is the
	// task's (`beginStart`), and it is bound before anything else is done
	// to it — never a managed agent with no task, not for one reading.
	const { agentId, bound } = await starting(ports, task, async (context) => {
		const agentId = await ports.createAgent(
			workspace.id,
			profile!.id,
			command.model,
			command.name,
			context,
		);
		const bound =
			task === undefined
				? undefined
				: ports.orchestrator.board.taskWire(
						ports.orchestrator.tasks.bindTask(
							task.id,
							[agentId],
							roleOf(command.role),
						),
					);
		// Started from the orchestrator's side, it is the orchestrator's,
		// whatever it was asked (a held start carried out by DevHub
		// included).
		if (command.managed === true || call.callerIsOrchestratorSide())
			await ports.manageAgent(agentId);
		await tag(
			ports,
			agentId,
			command.meta ?? [],
			startRecord(ports, call, "started"),
		);
		return { agentId, bound };
	});
	if (command.prompt !== undefined)
		ports.queueText(agentId, call.bySpeaker(command.prompt, agentId));
	return {
		message: `エージェント ${agentId} (${profile!.id}、${profile!.presentation.toUpperCase()}${command.model === undefined ? "" : `、モデル ${command.model}`}) を ${workspace.root} で起動しています${opened}${bound === undefined ? "" : `。%${String(bound.id)} に付けました`}${command.prompt === undefined ? "" : "。準備ができたらプロンプトを伝えます"}。${waits}`,
		data: {
			agentId,
			workspaceId: workspace.id,
			profile: profile!.id,
			model: command.model ?? profile!.model ?? null,
			managed: command.managed === true,
			task: bound?.id ?? null,
		},
	};
}

/**
 * The refusal of `agent new` for a task with an Issue: the `issue assign`
 * to run instead. Its `--repo` and `--workspace` are the code repository
 * the task's work is in — the `--workspace` given and its repository,
 * whatever repository the Issue is in (a tracker's Issue is worked on in
 * a code repository). A secondary member is assigned the pull request: an
 * item has one agent (`startRefusal`), and the Issue's is the primary one.
 */
function issueAssignInstead(
	ports: Ports,
	task: TaskWire,
	issue: string,
	command: Extract<TellCommand, { verb: "agent-new" }>,
): string {
	const space =
		command.workspace === undefined
			? undefined
			: ports
					.workspaces()
					.find(
						(one) =>
							one.id === command.workspace ||
							one.root === command.workspace ||
							one.name === command.workspace,
					);
	const code =
		space === undefined ||
		space.scratch ||
		space.orchestrator === true ||
		space.repository?.repositoryUrl === undefined
			? undefined
			: `${space.repository.repositoryUrl} --workspace ${space.id}`;
	const profile = command.profile ?? "<profile>";
	const secondary = command.role === "secondary";
	const item = secondary ? "<その PR の URL>" : issue;
	const role = secondary
		? "。副担当は PR に付けます: Issue のエージェントは 1 体だけです"
		: "";
	const head = `%${String(task.id)} は Issue ${issue} をリンクしています。メンバーは issue assign で始めてください (メンバーを付け、コードのリポジトリに worktree を作ります${role})`;
	if (code === undefined)
		return `${head}。--workspace ${command.workspace ?? "-"} はそのクローンではないので、コードのリポジトリを指定してください — devhub --tell issue assign ${item} --task ${String(task.id)} ${secondary ? "--secondary" : "--primary"} --repo <作業するコードのリポジトリの GitHub URL> --branch <branch> --worktree-name <folder> --name <name> --profile ${profile} --action <id|none> --managed`;
	return `${head} — devhub --tell issue assign ${item} --task ${String(task.id)} ${secondary ? "--secondary" : "--primary"} --repo ${code} --branch <branch> --worktree-name <folder> --name <name> --profile ${profile} --action <id|none> --managed (リーダーの側からは、Issue のあるタスクを agent new で始めません)`;
}

/** The workspaces a `--workspace` can name, for a refusal. */
function workspaceChoices(ports: Ports): string {
	const all = ports.workspaces();
	return all.length === 0
		? "開いているものはありません (devhub --tell workspace open <path> で開けます)"
		: all
				.map((one) =>
					one.scratch ? `scratch (${one.id})` : `${one.name} (${one.id})`,
				)
				.join(", ");
}
