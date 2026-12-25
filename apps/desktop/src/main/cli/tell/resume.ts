/**
 * A past session gone on with: one listed (`goOnWithSession`), or the latest of
 * a task's stopped Agent (`taskAgentToResume`, `goOnWithTaskAgent`). Whoever
 * asks says what is wanted and whose the Agent is (`ResumedBy`); what they are
 * answered, and the words the Agent is then told, are theirs.
 */

import { taskMark } from "../../../model/orchestrationIds.js";
import { memberInTheWay } from "../../../model/taskAgents.js";
import { openAgent } from "./agents.js";
import { leaderStarts } from "../../../model/startRules.js";
import { joined } from "../../../model/japaneseSpacing.js";
import {
	namesOfMachine,
	isThisMachine,
	type MachineId,
} from "../../../model/machineId.js";
import { machineCalled } from "../../../model/machineName.js";
import type { SessionId, AgentId } from "../../../model/ids.js";
import type { Agent } from "../../../model/agent.js";
import { isFollowedKind } from "../../../model/agentProfile.js";
import {
	modelKindProblem,
	type StartModel,
} from "../../../model/agentModel.js";
import type { AgentMeta } from "../../../model/agentMeta.js";
import { stripSlashes } from "../../../model/pathNames.js";
import { Refusal } from "../../../model/refusal.js";
import {
	ResumeRefused,
	isFolderObstacle,
} from "../../../model/resumeObstacle.js";
import { worktreeFolderOf } from "../../../model/worktrees.js";
import type { Task } from "../../../model/tasks.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import type { ResumeTarget } from "../../orchestrator/taskPlan.js";
import type { TellPorts } from "./ports.js";
import { type PastSession } from "../../agent/conversation/sessionReading.js";
import { starting, tag } from "./starts.js";
import { brokenRow } from "./words/agent.js";
import { noProfile, noGuiWords } from "./words/profile.js";
import { sessionFolder, type SessionsWhere } from "./words/session.js";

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
	| "switchedModel"
	| "workspaces"
>;

/** What is chosen for the Agent that goes on. */
export interface ResumeWanted {
	/** The profile it goes on under; none: the one it ran as. */
	readonly profile?: string;
	/** None: the one the session ran on, or the profile's under another. */
	readonly model?: string;
	readonly name?: string;
	/** The clone its folder is made again from, where the folder is gone. */
	readonly clone?: string;
}

/** Whose the Agent that goes on is, as whoever asks for it was read. */
export interface ResumedBy {
	/** It goes on in the GUI alone: what the leader's side or DevHub starts. */
	readonly guiOnly: boolean;
	/** It is under the leader's management from then on. */
	readonly manages: boolean;
	/** What DevHub records on it (`startRecord`). */
	readonly record: AgentMeta;
	/**
	 * Refused unless they may end `agent`, broken and still holding the
	 * conversation: asked when nothing else is in the way.
	 */
	readonly mayEnd: (agent: Agent) => Promise<void>;
}

/** A session as it was found listed. */
export interface ListedSession {
	readonly where: SessionsWhere;
	readonly profile: string;
	readonly session: PastSession;
	/** The clone that was named beside it, for a session whose folder is gone. */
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

/** A new Agent goes on with it. */
export interface ResumedAgent {
	readonly kind: "resumed";
	readonly agentId: AgentId;
	readonly session: PastSession;
	readonly profile: string;
	readonly model: string | undefined;
	/** The model the session ran on, when another profile's is taken over it. */
	readonly dropped?: string;
	readonly workspaceId: string | undefined;
	readonly root: string;
	readonly name: string | undefined;
	/** The task's Agent it goes on as, and the task it is bound to. */
	readonly was?: { readonly target: ResumeTarget; readonly task: Task };
}

export type Resumed = AlreadyRunning | ResumedAgent;

/** A task's Agent that can be gone on with, and what that takes. */
export interface StoppedTaskAgent {
	readonly kind: "stopped";
	readonly target: ResumeTarget;
	readonly task: Task;
	readonly session: SessionId;
	readonly folder: string;
	readonly machine: MachineId;
	/** The profile it goes on under. */
	readonly profileId: string;
	/** Its row, broken: ended before the conversation starts afresh. */
	readonly broken?: Agent;
}

/** Go on with a past session, as it was found listed. */
export async function goOnWithSession(
	ports: ResumePorts,
	{ where, profile, session, clone }: ListedSession,
	wanted: ResumeWanted,
	by: ResumedBy,
): Promise<Resumed> {
	// An open Agent is on it: two CLIs never write one record. A row that
	// broke is tried again by the start itself (`AskedAgents.held`).
	const holder = openAgent(ports, session.liveAgentId);
	if (holder !== undefined && !brokenRow(holder))
		return { kind: "running", agent: holder, session: session.id };
	// `--profile` names the profile it goes on under, and so its model, as
	// a switch of profile does (`agent restart --profile`): the profile's
	// (`switchedModel`), never the one the session ran on, unless
	// `--model` names one.
	const switched = wanted.profile !== undefined && wanted.model === undefined;
	const { model: ran, ...rest } = session;
	const model = switched ? ports.switchedModel(profile) : ran;
	// Two profiles of one kind both list the session (the listing shows it
	// once, under the first): which one goes on with it is the caller's.
	if (wanted.profile === undefined) {
		const kind = ports.profiles().find((one) => one.id === profile)?.kind;
		const same = ports
			.profiles()
			.filter((one) => one.kind === kind)
			.map((one) => one.id);
		if (same.length > 1)
			throw new Refusal(
				`--profile を付けてください: セッション ${session.id} は ${kind ?? "?"} のセッションで、${same.join(", ")} のどれもが ${kind ?? "それ"} を動かします (devhub --tell profile list で確かめられます)`,
			);
	}
	const resumed = await resumeFound(
		ports,
		wanted,
		by,
		where,
		profile,
		model === undefined ? rest : { ...rest, model },
		undefined,
		undefined,
		clone,
	);
	return switched && ran !== undefined && ran !== model
		? { ...resumed, dropped: ran }
		: resumed;
}

/** Go on with `session`, listed `where`, as `profile`: the new agent. */
async function resumeFound(
	ports: ResumePorts,
	{ model: asked, name: called }: ResumeWanted,
	by: ResumedBy,
	where: SessionsWhere,
	profile: string,
	session: PastSession,
	/** Its task's bind, done first thing once the agent is there. */
	bind?: (agentId: AgentId) => void,
	/** What its session is for (`starting`). */
	context?: SessionContext,
	/** The clone `--workspace` named, for a session whose folder is gone. */
	clone?: string,
): Promise<ResumedAgent> {
	// From the orchestrator's side it goes on as a GUI agent, whatever it
	// was (the CLI resumes every session in the GUI); a profile with no
	// GUI is refused.
	if (by.guiOnly) {
		const one = ports.profiles().find((each) => each.id === profile);
		if (one !== undefined && !leaderStarts(one))
			throw new Refusal(
				`${one.id} では続けられません: ${noGuiWords(one)}。GUI のあるプロファイルを --profile で指定してください (devhub --tell profile list)。`,
			);
	}
	// Its model: the one asked for, else the one it ran on (main reads
	// that from the session's record), else the profile's.
	if (asked !== undefined) {
		const kind =
			ports.profiles().find((one) => one.id === profile)?.kind ?? "?";
		const problem = modelKindProblem(kind, profile);
		if (problem !== undefined) throw new Refusal(problem);
	}
	// Chosen when asked for; else the one its record or its task carries
	// on (`session.model`), never shown as a choice.
	const agentId = await resumeWhere(
		ports,
		where,
		profile,
		session,
		asked !== undefined
			? { name: asked, chosen: true }
			: session.model === undefined
				? undefined
				: { name: session.model, chosen: false },
		context,
		clone,
	);
	bind?.(agentId);
	const model = asked ?? session.model;
	// The name and the pairs it had go on with it, as the window gives
	// them back; --name is the caller's own.
	const name = called ?? session.agentName;
	if (name !== undefined) await ports.renameAgent(agentId, name);
	const meta = session.meta ?? {};
	// So does being under the orchestrator's management; and resumed
	// from the orchestrator's side, it is the orchestrator's.
	if (session.managed === true || by.manages) await ports.manageAgent(agentId);
	await tag(
		ports,
		agentId,
		Object.entries(meta).map(([key, value]) => ({ key, value })),
		by.record,
	);
	const placed = ports
		.workspaces()
		.find((each) => each.agents.some((one) => one.id === agentId));
	const root =
		placed?.root ??
		session.worktree?.root ??
		sessionFolder(where, session) ??
		"";
	return {
		kind: "resumed",
		agentId,
		session,
		profile,
		model,
		workspaceId: placed?.id,
		root,
		name,
	};
}

/**
 * Start the new Agent on `session` where it belongs: the listed
 * workspace, its worktree (opened, or checked out again), or its own
 * folder — opened unfocused when no workspace has it open, and its
 * worktree checked out again when it was one that is gone.
 */
async function resumeWhere(
	ports: ResumePorts,
	where: SessionsWhere,
	profile: string,
	session: PastSession,
	model?: StartModel,
	/** What its session is for (`starting`). */
	context?: SessionContext,
	/** The clone `--workspace` named, for a session whose folder is gone. */
	clone?: string,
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
				model,
				context,
			);
		if (
			where.kind === "folder" &&
			(session.worktree !== undefined ||
				(await ports.pathKind(where.root, where.machine)) === "directory")
		)
			return ports.resumeSessionIn(
				where.root,
				where.machine,
				profile,
				session,
				model,
				context,
			);
	}
	const machine =
		where.kind === "workspace" ? where.workspace.machine : where.machine;
	const folder = sessionFolder(where, session);
	if (folder === undefined)
		throw new Refusal(
			`セッション ${session.id} はどのフォルダで動いたか分かりません。--workspace <path> を付けて、そこで再開してください。`,
		);
	const here = { ...session, resumableHere: true, worktree: undefined };
	const open = ports.folders.openAt(folder, machine);
	if (open !== undefined)
		return ports.resumeSession(open.id, profile, here, model, context);
	const kind = await ports.pathKind(folder, machine);
	if (kind === "directory")
		return ports.resumeSessionIn(
			folder,
			machine,
			profile,
			here,
			model,
			context,
		);
	const from = await goneFolderClone(
		ports,
		session.id,
		folder,
		machine,
		kind,
		clone,
	);
	// Made again on its branch; one it never recorded is cut anew, named
	// after its folder (`shell/sessionWorktree.ts`).
	return ports.resumeSessionIn(
		from.root,
		machine,
		profile,
		{
			...session,
			resumableHere: false,
			worktree: {
				root: from.worktree,
				...(session.branch === undefined ? {} : { branch: session.branch }),
				present: false,
			},
		},
		model,
		context,
	);
}

/**
 * The one clone a folder that is not there (`kind`, as `pathKind` said
 * it) is a worktree of, to be checked out again from; refused, saying
 * what is missing, when it is a file now, or no clone or more than one
 * could make it again.
 */
async function goneFolderClone(
	ports: ResumePorts,
	session: SessionId,
	folder: string,
	machine: MachineId,
	kind: "file" | "absent",
	/**
	 * The clone `--workspace` names, which the refusals below ask for:
	 * it is the one, whatever its folder is called.
	 */
	named?: string,
): Promise<{ readonly root: string; readonly worktree: string }> {
	if (kind === "file")
		throw new ResumeRefused(
			{ kind: "folder_file", folder },
			`セッション ${session} が動いた ${folder} はいまはファイルなので、再開するフォルダがありません。`,
		);
	if (named !== undefined)
		return {
			root: stripSlashes(named),
			worktree: worktreeFolderOf(named, folder) ?? folder,
		};
	// Gone: a DevHub worktree of a clone is made again, as the picker does.
	const clones = await ports.folders.clonesFor(folder, machine);
	if (clones.length === 0)
		throw new ResumeRefused(
			{ kind: "clone_unknown", folder, clones: [] },
			`セッション ${session} が動いた ${folder} ${joined("は", machineCalled(namesOfMachine(machine), "にもうなく"))}、DevHub が見つけられるクローン (開いているワークスペースのリポジトリか、その隣の ${folder.slice(0, folder.lastIndexOf("_") + 1) || "<clone>_"} のような名前のフォルダ) の worktree でもないので、チェックアウトし直せません。あるクローンの worktree だったなら --workspace <clone> を付けてください。`,
		);
	if (clones.length > 1)
		throw new ResumeRefused(
			{
				kind: "clone_unknown",
				folder,
				clones: clones.map((clone) => clone.root),
			},
			`--workspace を付けてください: セッション ${session} が動いた ${folder} はもうなく、チェックアウトし直せるクローンが複数あります:\n${clones.map((clone) => `  --workspace ${clone.root}`).join("\n")}`,
		);
	return clones[0]!;
}

/**
 * A task's stopped Agent, on its latest session in its own folder: who runs its
 * conversation already, or what going on with it takes (`goOnWithTaskAgent`);
 * refused with what is missing (`ResumeRefused`). `profile`: another of its
 * CLI's to go on under.
 */
export function taskAgentToResume(
	ports: ResumePorts,
	target: ResumeTarget,
	profile?: string,
): AlreadyRunning | StoppedTaskAgent {
	const { task } = target;
	const token = taskMark(task.id);
	const agent = target.agent;
	const session = agent.sessions.at(-1);
	// Who runs its conversation now: its own row, or another open row
	// known to run the session (an earlier resume, Reopen Closed).
	const holderId =
		target.live ??
		(session === undefined || agent.profileId === undefined
			? undefined
			: ports.knownSession(agent.profileId, session).liveAgentId);
	const holder = openAgent(ports, holderId);
	// Open and well: nothing to resume. Its model cannot change while it
	// runs: what changes it is said too.
	// One that broke (a failure on its row, a Stop that did not finish)
	// is torn down below and its conversation started afresh.
	if (holder !== undefined && !brokenRow(holder))
		return { kind: "running", agent: holder, task: target };
	// It goes on as the task's member, so never beside the one at it now.
	const inTheWay = memberInTheWay(
		task,
		(id) => openAgent(ports, id) !== undefined,
		agent.agentId,
	);
	if (inTheWay !== undefined) throw new Refusal(`${inTheWay}。`);
	// A task waiting in the plan is resumed all the same: its wait is said
	// with the answer, never a refusal (a
	// resume refused for a gate left the leader stuck; how gates are used
	// is reviewed by the master later).
	// Resumable is one fact: the CLI's session id, a CLI that resumes, a
	// profile of that CLI and a folder that is there or made again. Each
	// one missing is an obstacle of the one table, said in the person's
	// words (`obstacleSaid`) and in the program's.
	if (session === undefined)
		throw new ResumeRefused(
			{ kind: "no_session", agent: agent.name },
			`${token} のエージェント ${agent.name} (${agent.agentId}) は CLI がセッションを決める前に止まったので、続ける会話がありません。新しいエージェントを始めてください (agent new --task ${String(target.task.id)} …)。`,
		);
	if (
		agent.folder === undefined ||
		agent.machine === undefined ||
		agent.profileId === undefined
	)
		throw new ResumeRefused(
			{ kind: "place_unknown", agent: agent.name },
			`${token} のエージェント ${agent.name} (${agent.agentId}) はフォルダかプロファイルなしで記録されたので、セッション ${session} をどこで続けるか分かりません。新しいエージェントを始めてください (agent new --task ${String(target.task.id)} …)。`,
		);
	if (!isFollowedKind(agent.kind))
		throw new ResumeRefused(
			{ kind: "cli_unresumable", cli: agent.kind ?? "この CLI" },
			`${token} のエージェント ${agent.name} は ${agent.kind ?? "CLI"} で動いていて、DevHub はそのセッションを再開できません。新しいエージェントを始めてください。`,
		);
	// --profile: the profile it goes on under, over the one it ran as.
	let profileId = agent.profileId;
	if (profile !== undefined) {
		const picked = ports.profiles().find((one) => one.id === profile);
		if (picked === undefined)
			throw new Refusal(noProfile(profile, ports.profiles()));
		if (picked.kind !== agent.kind)
			throw new ResumeRefused(
				{
					kind: "profile_cli_mismatch",
					profile: picked.id,
					ran: agent.kind ?? "?",
					runs: picked.kind,
				},
				`${token} のエージェント ${agent.name} は ${agent.kind ?? "CLI"} で、プロファイル '${picked.id}' は ${picked.kind} です。セッションは別の CLI では続けられません。${agent.kind ?? "同じ種類"} のプロファイルで再開するか、新しいエージェントを始めてください。`,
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
		task,
		session,
		folder: agent.folder,
		machine: agent.machine,
		profileId,
		...(holder === undefined ? {} : { broken: holder }),
	};
}

/**
 * Go on with a task's stopped Agent, bound to the task again: the one act of
 * `agent resume %12`, of `agent restart --profile` on one that is not open, of
 * the person's Resume on the board, and of the loop's words to a member that
 * stopped.
 */
export async function goOnWithTaskAgent(
	ports: ResumePorts,
	stopped: StoppedTaskAgent,
	wanted: ResumeWanted,
	by: ResumedBy,
): Promise<ResumedAgent> {
	const o = ports.orchestrator;
	const { target, session, folder, machine, profileId, broken } = stopped;
	const { agent } = target;
	let { task } = stopped;
	// What the board's pill reads (`taskAgentObstacle`) refuses this
	// resume in the same terms: a folder that is a file or of no one
	// clone in `workPlace`, a session its CLI no longer keeps below.
	// What it finds of the folder is the record's from now on
	// (`TaskAgent.folderGone`): the board's pill follows it.
	let place: Awaited<ReturnType<typeof workPlace>>;
	try {
		place = await workPlace(ports, folder, machine, session, wanted.clone);
	} catch (error: unknown) {
		if (error instanceof ResumeRefused && isFolderObstacle(error.obstacle))
			ports.endedTaskAgents.folderGone(agent.agentId, folder, error.obstacle);
		throw error;
	}
	ports.endedTaskAgents.folderGone(agent.agentId, folder, undefined);
	const { where, gone } = place;
	// Asked of the CLI by the id, never looked for in a listing: a
	// listing offers the newest few, and an older session is still the
	// CLI's to go on with. Asked again
	// now, whatever the record says (`TaskAgent.sessionGone`): a resume is
	// when it matters. Gone, the record says so, and the pill goes.
	if (!(await ports.sessionPresent(folder, machine, profileId, session))) {
		ports.endedTaskAgents.sessionGone(agent.agentId, session);
		throw new ResumeRefused(
			{
				kind: "session_gone",
				cli:
					ports.profiles().find((one) => one.id === profileId)?.displayName ??
					profileId,
				folder: folder,
			},
			`${taskMark(task.id)} のエージェント ${agent.name} のセッション ${session} (${folder}${isThisMachine(machine) ? "" : `、${machineCalled(namesOfMachine(machine))}`}) は、CLI にもうありません (消されたか整理されました)。続ける会話がないので、新しいエージェントを始めてください。`,
		);
	}
	// Nothing in the way: what is left of it goes first — a broken row
	// running the session is stopped (its pane and CLI ended) — so the
	// conversation is started afresh on its session, never beside a
	// leftover of itself.
	if (broken !== undefined) {
		await by.mayEnd(broken);
		await ports.closeAgent(broken.id);
	}
	// The session as DevHub keeps it: what the record says, with the
	// pairs, management and model kept under the session.
	const known = ports.knownSession(profileId, session);
	// The model it ran on, when its session's record has none: the task's —
	// carried on with the session, not chosen. Under another profile
	// than the one it ran as, that profile's model instead: a switch of
	// profile is one of model too.
	const switched = profileId !== agent.profileId;
	const carried = switched
		? ports.switchedModel(profileId)
		: (known.model ?? agent.model);
	// A removed worktree is made again on the branch the task's record
	// names (`sessionWorktree`).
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
						root: gone.worktree,
						...(agent.branch === undefined ? {} : { branch: agent.branch }),
						present: false,
					},
				}),
		...(known.meta === undefined || Object.keys(known.meta).length === 0
			? {}
			: { meta: known.meta }),
		...(known.managed === true ? { managed: true as const } : {}),
		...(carried === undefined ? {} : { model: carried }),
	};
	// The same conversation is the same agent: it takes the old entry's
	// place on its task (`succeedTaskAgent`: never an entry beside it,
	// which would leave the old one 「再開できる」 and its role behind),
	// as part of its start (`starting`) before it is named, made managed
	// or tagged. A done task stays done: the work goes on under the open
	// task it is bound to.
	const started = await starting(ports, task, async (context) => {
		const started = await resumeFound(
			ports,
			wanted,
			by,
			where,
			profileId,
			resumed,
			(agentId) => {
				task = o.tasks.succeedTaskAgent(task.id, agent.agentId, agentId);
			},
			context,
		);
		if (wanted.name === undefined && agent.named === true)
			await ports.renameAgent(started.agentId, agent.name);
		return started;
	});
	return { ...started, was: { target, task } };
}

/**
 * Where a task agent goes on with `session`: its folder, open or not.
 * One that is not there is made again from the one clone it was a
 * worktree of, and refused, saying what is missing, when there is no
 * such clone (`goneFolderClone`). Asked before anything is opened.
 */
async function workPlace(
	ports: ResumePorts,
	folder: string,
	machine: MachineId,
	session: SessionId,
	/** The clone `--workspace` named (`goneFolderClone`). */
	named?: string,
): Promise<{
	readonly where: SessionsWhere;
	/** The folder is gone: the clone and the worktree made again from it. */
	readonly gone?: { readonly root: string; readonly worktree: string };
}> {
	const open = ports.folders.openAt(folder, machine);
	if (open !== undefined)
		return { where: { kind: "workspace", workspace: open } };
	const root = stripSlashes(folder);
	const kind = await ports.pathKind(root, machine);
	if (kind === "directory") return { where: { kind: "folder", root, machine } };
	const clone = await goneFolderClone(
		ports,
		session,
		root,
		machine,
		kind,
		named,
	);
	const openClone = ports.folders.openAt(clone.root, machine);
	return {
		where:
			openClone !== undefined
				? { kind: "workspace", workspace: openClone }
				: { kind: "folder", root: clone.root, machine },
		gone: clone,
	};
}
