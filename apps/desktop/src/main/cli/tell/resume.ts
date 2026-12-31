/**
 * Going on with a past session. What whoever asks is answered, and the words
 * the Agent is then told, are theirs.
 */

import { resumedMeta } from "../../../model/ownSessions.js";
import { standing } from "../../standing.js";
import { cliNamed, GUI_PROFILE } from "../../../model/agentProfile.js";
import { ofWorktree } from "../../agent/conversation/resume.js";
import { workspaceHolding } from "../../../model/workspaceHolding.js";
import { keptOf, type PastSession } from "../../../model/pastSession.js";
import { taskMark } from "../../../model/orchestrationNumbers.js";
import { memberInTheWay, lastSession } from "../../../model/taskAgents.js";
import { openAgent } from "./agents.js";
import { NAME_THE_PROFILE } from "./line.js";
import { leaderStarts } from "../../../model/startRules.js";
import { joined } from "../../../model/japaneseSpacing.js";
import {
	namesOfMachine,
	isThisMachine,
	type MachineFolder,
} from "../../../model/machineId.js";
import { machineCalled } from "../../../model/machineName.js";
import type { SessionId, AgentId, WorkspaceId } from "../../../model/ids.js";
import type { Agent } from "../../../model/agent.js";

import {
	carriedOver,
	chosenOver,
	droppedOf,
	namesOf,
	type RunsOn,
	runsOnOf,
	runsOnProblems,
	type StartRunsOn,
} from "../../../model/agentModel.js";
import { type AgentMeta, pairsOf } from "../../../model/agentMeta.js";
import { stripSlashes } from "../../../model/pathNames.js";
import { Refusal } from "../../../model/refusal.js";
import {
	ResumeRefused,
	isFolderObstacle,
	recordedRun,
	type RecordedRun,
	START_ANEW,
	NOT_RESUMED,
	NO_SESSION_YET,
	NOT_IN_ANOTHER_CLI,
} from "../../../model/resumeObstacle.js";
import {
	worktreeFolderOf,
	type WorktreeOfClone,
} from "../../../model/worktrees.js";
import type { Task } from "../../../model/tasks.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import type { AgentStart } from "../../../model/paneCommands.js";
import type { ResumeTarget } from "../../orchestrator/taskPlan.js";
import type { StartFlags } from "./command.js";
import type { TellPorts } from "./ports.js";
import type { FileKind } from "../../runtime/runtime.js";
import { starting, takeUp } from "./starts.js";
import { runsWell } from "./words/agent.js";
import { noProfile, noGuiWords } from "./words/profile.js";
import {
	type SessionOfProfile,
	sessionFolder,
	type SessionsWhere,
	rootOf,
} from "./words/session.js";
import { nameAndId } from "../../../model/idNames.js";

export type ResumePorts = Pick<
	TellPorts,
	| "folders"
	| "knownSession"
	| "manageAgent"
	| "orchestrator"
	| "endedTaskAgents"
	| "pathKind"
	| "profiles"
	| "renameAgent"
	| "resumeSession"
	| "resumeSessionIn"
	| "sessionPresent"
	| "setAgentMeta"
	| "closeAgent"
	| "switchedOver"
	| "workspaces"
>;

/**
 * What is chosen for the Agent that goes on. No profile: the one it ran as; no
 * model or effort: what the session ran on, or the profile's under another.
 */
export interface ResumeWanted
	extends Pick<StartFlags, "profile" | "model" | "effort" | "name"> {
	/** The clone its folder is made again from, where the folder is gone. */
	readonly clone?: string;
}

export interface ResumedBy {
	readonly guiOnly: boolean;
	readonly manages: boolean;
	readonly record: AgentMeta;
	/** Absent: nobody waits. */
	readonly held?: AgentStart["held"];
	/**
	 * Refused unless they may end `agent`, broken and still holding the
	 * conversation: asked when nothing else is in the way.
	 */
	readonly mayEnd: (agent: Agent) => Promise<void>;
}

export interface ListedSession extends SessionOfProfile {
	readonly where: SessionsWhere;
	readonly clone?: string;
}

/** An open Agent runs it already: nothing is started or told. */
export interface AlreadyRunning {
	readonly kind: "running";
	readonly agent: Agent;
	/** The task it is on, when it was asked for by it. */
	readonly task?: ResumeTarget;
	readonly session?: SessionId;
}

export interface ResumedAgent extends SessionOfProfile {
	readonly kind: "resumed";
	readonly agentId: AgentId;
	/** Over its profile's own, as far as DevHub names it. */
	readonly runsOn: RunsOn;
	/** What the session ran on, where another profile's is taken over it. */
	readonly dropped: RunsOn;
	readonly workspaceId: WorkspaceId | undefined;
	readonly root: string;
	readonly name: string | undefined;
	readonly managed: boolean;
	/** The task's Agent it goes on as, and the task it is bound to. */
	readonly was?: { readonly target: ResumeTarget; readonly task: Task };
}

export type Resumed = AlreadyRunning | ResumedAgent;

export interface StoppedTaskAgent extends Omit<RecordedRun, "kind"> {
	readonly kind: "stopped";
	readonly target: ResumeTarget;
	/** Its row, broken. */
	readonly broken?: Agent;
}

const profileCalled = (ports: ResumePorts, id: string) =>
	ports.profiles().find((one) => one.id === id);

export async function goOnWithSession(
	ports: ResumePorts,
	{ where, profile, session, clone }: ListedSession,
	wanted: ResumeWanted,
	by: ResumedBy,
): Promise<Resumed> {
	// A row that broke is tried again by the start itself (`AskedAgents.held`).
	const holder = openAgent(ports, session.liveAgentId);
	if (runsWell(holder))
		return { kind: "running", agent: holder, session: session.id };
	const switched = wanted.profile !== undefined;
	// The listing shows it once, under the first of them: which one goes on with
	// it is the caller's.
	if (wanted.profile === undefined) {
		const kind = profileCalled(ports, profile)?.kind;
		const same = ports
			.profiles()
			.filter((one) => one.kind === kind)
			.map((one) => one.id);
		if (same.length > 1)
			throw new Refusal(
				`--profile を付けてください: セッション ${session.id} は ${kind ?? "?"} のセッションで、${same.join(", ")} のどれもが ${kind ?? "それ"} を動かします (devhub --tell profile list で確かめられます)`,
			);
	}
	return resumeFound(ports, wanted, by, {
		where,
		profile,
		session,
		switched,
		...(clone === undefined ? {} : { clone }),
	});
}

async function resumeFound(
	ports: ResumePorts,
	wanted: ResumeWanted,
	by: ResumedBy,
	found: ListedSession & {
		/** Under another profile than it ran as: that one's model and effort. */
		readonly switched: boolean;
	},
	bind?: (agentId: AgentId) => Promise<void>,
	context?: SessionContext,
): Promise<ResumedAgent> {
	const { where, profile } = found;
	const { meta: kept, ...rest } = found.session;
	const meta = resumedMeta(kept ?? {});
	const session = { ...rest, meta };
	const under = profileCalled(ports, profile);
	if (under === undefined)
		throw new Refusal(noProfile(profile, ports.profiles()));
	if (by.guiOnly && !leaderStarts(under))
		throw new Refusal(
			`${under.id} では続けられません: ${noGuiWords(under)}。${GUI_PROFILE}を ${NAME_THE_PROFILE}`,
		);
	const problems = runsOnProblems(under, wanted, ports.profiles());
	if (problems.length > 0) throw new Refusal(problems.join("\n"));
	const over: StartRunsOn = {
		...(found.switched
			? ports.switchedOver(profile)
			: carriedOver(under.kind, runsOnOf(session))),
		...chosenOver(wanted),
	};
	const agentId = await resumeWhere(
		ports,
		{ ...found, session },
		over,
		context,
		by.held,
	);
	await bind?.(agentId);
	const runsOn = namesOf(over);
	const name = wanted.name ?? session.agentName;
	if (name !== undefined) await ports.renameAgent(agentId, name);
	const managed = session.managed === true || by.manages;
	await takeUp(ports, agentId, managed, pairsOf(meta), by.record);
	const placed = workspaceHolding(ports.workspaces(), agentId);
	const root = placed?.root ?? sessionFolder(where, session) ?? "";
	return {
		kind: "resumed",
		agentId,
		session,
		profile,
		runsOn,
		dropped: found.switched
			? droppedOf(
					// What was asked for in its place is said with the rest of the ask.
					runsOnOf({
						model: wanted.model === undefined ? session.model : undefined,
						effort: wanted.effort === undefined ? session.effort : undefined,
					}),
					runsOn,
				)
			: {},
		workspaceId: placed?.id,
		root,
		name,
		managed,
	};
}

/**
 * Start the new Agent on `session` where it belongs: the listed Workspace, its
 * worktree, or its own folder, opened unfocused when no Workspace has it open;
 * a worktree that is gone is checked out again.
 */
async function resumeWhere(
	ports: ResumePorts,
	{ where, profile, session, clone }: ListedSession,
	over: StartRunsOn,
	context?: SessionContext,
	held?: AgentStart["held"],
): Promise<AgentId> {
	const workspace =
		where.kind === "workspace"
			? where.workspace
			: where.kind === "all"
				? where.base
				: undefined;
	if (session.worktree !== undefined || session.resumableHere) {
		if (
			workspace !== undefined &&
			(where.kind !== "all" || session.worktree !== undefined)
		)
			return ports.resumeSession(
				workspace.id,
				profile,
				session,
				over,
				context,
				held,
			);
		if (
			where.kind === "folder" &&
			(session.worktree !== undefined ||
				(await ports.pathKind(where.root, where.machine)) === "directory")
		)
			return ports.resumeSessionIn(
				where,
				profile,
				session,
				over,
				context,
				held,
			);
	}
	const { machine } = rootOf(where);
	const folder = sessionFolder(where, session);
	if (folder === undefined)
		throw new Refusal(
			`セッション ${session.id} はどのフォルダで動いたか分かりません。--workspace <path> を付けて、そこで再開してください。`,
		);
	const here = { ...session, resumableHere: true, worktree: undefined };
	const place = { machine, root: folder };
	const open = ports.folders.openAt(place);
	if (open !== undefined)
		return ports.resumeSession(open.id, profile, here, over, context, held);
	const kind = await ports.pathKind(folder, machine);
	if (kind === "directory")
		return ports.resumeSessionIn(place, profile, here, over, context, held);
	const from = await goneFolderClone(ports, session.id, place, kind, clone);
	return ports.resumeSessionIn(
		{ machine, root: from.clone },
		profile,
		ofWorktree(session, { path: from.worktree }, false),
		over,
		context,
		held,
	);
}

/**
 * The one clone a folder that is not there (`kind`, as `pathKind` said it) is a
 * worktree of, to be checked out again from.
 */
async function goneFolderClone(
	ports: ResumePorts,
	sessionId: SessionId,
	{ machine, root: folder }: MachineFolder,
	kind: Exclude<FileKind, "directory">,
	/** The clone `--workspace` names: it is the one, whatever its folder is called. */
	named?: string,
): Promise<WorktreeOfClone> {
	if (kind === "file")
		throw new ResumeRefused(
			{ kind: "folder_file", folder },
			`セッション ${sessionId} が動いた ${folder} はいまはファイルなので、再開するフォルダがありません。`,
		);
	if (named !== undefined)
		return {
			clone: stripSlashes(named),
			worktree: worktreeFolderOf(named, folder) ?? folder,
		};
	const clones = await ports.folders.clonesFor({ machine, root: folder });
	if (clones.length === 0)
		throw new ResumeRefused(
			{ kind: "clone_unknown", folder, clones: [] },
			`セッション ${sessionId} が動いた ${folder} ${joined("は", machineCalled(namesOfMachine(machine), "にもうなく"))}、DevHub が見つけられるクローン (開いているワークスペースのリポジトリか、その隣の ${folder.slice(0, folder.lastIndexOf("_") + 1) || "<clone>_"} のような名前のフォルダ) の worktree でもないので、チェックアウトし直せません。あるクローンの worktree だったなら --workspace <clone> を付けてください。`,
		);
	if (clones.length > 1)
		throw new ResumeRefused(
			{
				kind: "clone_unknown",
				folder,
				clones: clones.map(({ clone }) => clone),
			},
			`--workspace を付けてください: セッション ${sessionId} が動いた ${folder} はもうなく、チェックアウトし直せるクローンが複数あります:\n${clones.map(({ clone }) => `  --workspace ${clone}`).join("\n")}`,
		);
	return clones[0]!;
}

/**
 * What going on with a task's stopped Agent takes, or who runs its conversation
 * already. `profile`: another of its CLI's to go on under.
 */
export function taskAgentToResume(
	ports: ResumePorts,
	target: ResumeTarget,
	profile?: string,
): AlreadyRunning | StoppedTaskAgent {
	const { task } = target;
	const token = taskMark(task.number);
	const agent = target.agent;
	const sessionId = lastSession(agent);
	const holder = holderOf(ports, target, sessionId);
	if (runsWell(holder)) return { kind: "running", agent: holder, task: target };
	const inTheWay = memberInTheWay(
		task,
		(id) => openAgent(ports, id) !== undefined,
		agent.agentId,
	);
	if (inTheWay !== undefined) throw new Refusal(`${inTheWay}。`);
	// A task waiting in the plan is resumed all the same (`docs/orchestrator.md`,
	// "A gate never refuses a start or a resume").
	const recorded = recordedRun(agent);
	if (recorded.kind === "refused")
		throw new ResumeRefused(
			recorded.refusal,
			{
				no_session: `${token} のエージェント ${nameAndId(agent.name, agent.agentId)} は ${NO_SESSION_YET}。${START_ANEW} (agent new --task ${String(target.task.number)} …)。`,
				place_unknown: `${token} のエージェント ${nameAndId(agent.name, agent.agentId)} はフォルダかプロファイルなしで記録されたので、セッション ${sessionId} をどこで続けるか分かりません。${START_ANEW} (agent new --task ${String(target.task.number)} …)。`,
				cli_unresumable: `${token} のエージェント ${agent.name} は ${cliNamed(agent.kind)} で動いていて、${NOT_RESUMED}。${START_ANEW}。`,
			}[recorded.refusal.kind],
		);
	const run = recorded.value;
	let { profileId } = run;
	if (profile !== undefined) {
		const picked = profileCalled(ports, profile);
		if (picked === undefined)
			throw new Refusal(noProfile(profile, ports.profiles()));
		if (picked.kind !== run.kind)
			throw new ResumeRefused(
				{
					kind: "profile_cli_mismatch",
					profile: picked.id,
					ran: run.kind,
					runs: picked.kind,
				},
				`${token} のエージェント ${agent.name} は ${run.kind} で、プロファイル '${picked.id}' は ${picked.kind} です (${NOT_IN_ANOTHER_CLI})。${run.kind} のプロファイルで再開するか、${START_ANEW}。`,
			);
		profileId = picked.id;
	} else if (!ports.profiles().some((one) => one.id === profileId))
		throw new ResumeRefused(
			{ kind: "profile_gone", profile: profileId },
			`${token} のエージェント ${agent.name} のプロファイル '${agent.profileId}' はもう設定にありません。新しいエージェントを始めるか、--profile を付けて再開してください。`,
		);
	return {
		kind: "stopped",
		target,
		sessionId: run.sessionId,
		folder: run.folder,
		machine: run.machine,
		profileId,
		...(holder === undefined ? {} : { broken: holder }),
	};
}

/**
 * Who runs a task agent's conversation now: its own row, or another open one
 * known to run its session (an earlier resume, Reopen Closed).
 */
function holderOf(
	ports: ResumePorts,
	{ live, agent }: ResumeTarget,
	sessionId: SessionId | undefined,
): Agent | undefined {
	return (
		openAgent(ports, live) ??
		(sessionId === undefined || agent.profileId === undefined
			? undefined
			: openAgent(
					ports,
					ports.knownSession(agent.profileId, sessionId).liveAgentId,
				))
	);
}

export async function goOnWithTaskAgent(
	ports: ResumePorts,
	stopped: StoppedTaskAgent,
	wanted: ResumeWanted,
	by: ResumedBy,
): Promise<ResumedAgent> {
	const o = ports.orchestrator;
	const {
		target,
		sessionId: session,
		folder,
		machine,
		profileId,
		broken,
	} = stopped;
	const { agent } = target;
	const ran = { machine, root: folder };
	let { task } = stopped.target;
	// Its conversation at rest, or on a row that broke: it may have been gone
	// on with elsewhere, or tried again, while its folder and its CLI were
	// read or the person asked.
	const resting = standing(() => {
		const holder = holderOf(ports, target, session);
		if (runsWell(holder))
			throw new Refusal(
				`${nameAndId(holder.name, holder.id)} は、確認を待つあいだに動き出しました。再開するものはなく、何もしていません。`,
			);
		return holder;
	});
	let place: Awaited<ReturnType<typeof workPlace>>;
	try {
		place = resting.after(await workPlace(ports, ran, session, wanted.clone));
	} catch (error: unknown) {
		if (error instanceof ResumeRefused && isFolderObstacle(error.obstacle))
			ports.endedTaskAgents.folderGone(agent.agentId, folder, error.obstacle);
		throw error;
	}
	ports.endedTaskAgents.folderGone(agent.agentId, folder, undefined);
	const { where, gone } = place;
	if (!resting.after(await ports.sessionPresent(ran, profileId, session))) {
		ports.endedTaskAgents.sessionGone(agent.agentId, session);
		throw new ResumeRefused(
			{
				kind: "session_gone",
				cli: profileCalled(ports, profileId)?.displayName ?? profileId,
				folder: folder,
			},
			`${taskMark(task.number)} のエージェント ${agent.name} のセッション ${session} (${folder}${isThisMachine(machine) ? "" : `、${machineCalled(namesOfMachine(machine))}`}) は、CLI にもうありません (消されたか整理されました)。続ける会話がないので、${START_ANEW}。`,
		);
	}
	// A broken row running the session is stopped first, so the conversation is
	// started afresh, never beside a leftover of itself.
	if (broken !== undefined) {
		resting.after(await by.mayEnd(broken));
		// The person may have closed it before they answered.
		if (openAgent(ports, broken.id) !== undefined)
			await ports.closeAgent(broken.id);
	}
	const known = ports.knownSession(profileId, session);
	const resumed: PastSession = {
		id: session,
		title: agent.name,
		updatedAt: undefined,
		cwd: folder,
		branch: agent.branch,
		resumableHere: gone === undefined,
		...(gone === undefined
			? {}
			: {
					worktree: {
						path: gone.worktree,
						...(agent.branch === undefined ? {} : { branch: agent.branch }),
						present: false,
					},
				}),
		...keptOf(known),
		...runsOnOf(agent),
		...runsOnOf(known),
	};
	// A done task stays done: the work goes on under the open task it is bound to.
	const started = await starting(ports, task, async (context, bind) => {
		const started = await resumeFound(
			ports,
			wanted,
			by,
			{
				where,
				profile: profileId,
				session: resumed,
				switched: profileId !== agent.profileId,
			},
			async (agentId) => {
				task = await bind(agentId, () =>
					o.tasks.succeedTaskAgent(task.id, agent.agentId, agentId),
				);
			},
			context,
		);
		if (wanted.name === undefined && agent.named === true)
			await ports.renameAgent(started.agentId, agent.name);
		return started;
	});
	return { ...started, was: { target, task } };
}

/** Where a task agent goes on with `session`. Asked before anything is opened. */
async function workPlace(
	ports: ResumePorts,
	folder: MachineFolder,
	sessionId: SessionId,
	named?: string,
): Promise<{
	readonly where: SessionsWhere;
	readonly gone?: WorktreeOfClone;
}> {
	const { machine } = folder;
	const open = ports.folders.openAt(folder);
	if (open !== undefined)
		return { where: { kind: "workspace", workspace: open } };
	const root = stripSlashes(folder.root);
	const kind = await ports.pathKind(root, machine);
	if (kind === "directory") return { where: { kind: "folder", root, machine } };
	const gone = await goneFolderClone(
		ports,
		sessionId,
		{ machine, root },
		kind,
		named,
	);
	const openClone = ports.folders.openAt({ machine, root: gone.clone });
	return {
		where:
			openClone !== undefined
				? { kind: "workspace", workspace: openClone }
				: { kind: "folder", root: gone.clone, machine },
		gone,
	};
}
