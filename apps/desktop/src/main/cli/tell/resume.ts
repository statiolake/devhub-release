/**
 * A past session gone on with: one listed (`goOnWithSession`), or the latest of
 * a task's stopped Agent (`taskAgentToResume`, `goOnWithTaskAgent`). Whoever
 * asks says what is wanted and whose the Agent is (`ResumedBy`); what they are
 * answered, and the words the Agent is then told, are theirs.
 */

import { standing } from "../../standing.js";
import { cliNamed } from "../../../model/agentProfile.js";
import { ofWorktree } from "../../agent/conversation/resume.js";
import { workspaceHolding } from "../../../model/workspaceHolding.js";
import { keptOf, type PastSession } from "../../../model/pastSession.js";
import { taskMark } from "../../../model/orchestrationIds.js";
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
	modelKindProblem,
	type StartModel,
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
	| "switchedModel"
	| "workspaces"
>;

/**
 * What is chosen for the Agent that goes on. No profile: the one it ran as; no
 * model: the one the session ran on, or the profile's under another.
 */
export interface ResumeWanted
	extends Pick<StartFlags, "profile" | "model" | "name"> {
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
	/** Told what its start waits for, where that is the person's answer; absent: nobody waits. */
	readonly held?: AgentStart["held"];
	/**
	 * Refused unless they may end `agent`, broken and still holding the
	 * conversation: asked when nothing else is in the way.
	 */
	readonly mayEnd: (agent: Agent) => Promise<void>;
}

/** A session as it was found listed. */
export interface ListedSession extends SessionOfProfile {
	readonly where: SessionsWhere;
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
export interface ResumedAgent extends SessionOfProfile {
	readonly kind: "resumed";
	readonly agentId: AgentId;
	readonly model: string | undefined;
	/** The model the session ran on, when another profile's is taken over it. */
	readonly dropped?: string;
	readonly workspaceId: WorkspaceId | undefined;
	readonly root: string;
	readonly name: string | undefined;
	/** It is under the leader's management. */
	readonly managed: boolean;
	/** The task's Agent it goes on as, and the task it is bound to. */
	readonly was?: { readonly target: ResumeTarget; readonly task: Task };
}

export type Resumed = AlreadyRunning | ResumedAgent;

/** A task's Agent that can be gone on with, and what that takes. */
export interface StoppedTaskAgent extends Omit<RecordedRun, "kind"> {
	readonly kind: "stopped";
	readonly target: ResumeTarget;
	/** Its row, broken: ended before the conversation starts afresh. */
	readonly broken?: Agent;
}

const profileCalled = (ports: ResumePorts, id: string) =>
	ports.profiles().find((one) => one.id === id);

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
	if (runsWell(holder))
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
	const resumed = await resumeFound(ports, wanted, by, {
		where,
		profile,
		session: model === undefined ? rest : { ...rest, model },
		...(clone === undefined ? {} : { clone }),
	});
	return switched && ran !== undefined && ran !== model
		? { ...resumed, dropped: ran }
		: resumed;
}

/** Go on with `found`: the new agent. */
async function resumeFound(
	ports: ResumePorts,
	{ model: asked, name: called }: ResumeWanted,
	by: ResumedBy,
	found: ListedSession,
	/** Its task's bind, done first thing once the agent is there. */
	bind?: (agentId: AgentId) => Promise<void>,
	/** What its session is for (`starting`). */
	context?: SessionContext,
): Promise<ResumedAgent> {
	const { where, profile, session } = found;
	// From the orchestrator's side it goes on as a GUI agent, whatever it
	// was (the CLI resumes every session in the GUI); a profile with no
	// GUI is refused.
	const under = profileCalled(ports, profile);
	if (under === undefined)
		throw new Refusal(noProfile(profile, ports.profiles()));
	if (by.guiOnly && !leaderStarts(under))
		throw new Refusal(
			`${under.id} では続けられません: ${noGuiWords(under)}。GUI のあるプロファイルを ${NAME_THE_PROFILE}`,
		);
	// Its model: the one asked for, else the one it ran on (main reads
	// that from the session's record), else the profile's.
	if (asked !== undefined) {
		const problem = modelKindProblem(under.kind, under.id);
		if (problem !== undefined) throw new Refusal(problem);
	}
	// Chosen when asked for; else the one its record or its task carries
	// on (`session.model`), never shown as a choice.
	const agentId = await resumeWhere(
		ports,
		found,
		asked !== undefined
			? { name: asked, chosen: true }
			: session.model === undefined
				? undefined
				: { name: session.model, chosen: false },
		context,
		by.held,
	);
	await bind?.(agentId);
	const model = asked ?? session.model;
	// The name and the pairs it had go on with it, as the window gives
	// them back; --name is the caller's own.
	const name = called ?? session.agentName;
	if (name !== undefined) await ports.renameAgent(agentId, name);
	const meta = session.meta ?? {};
	// So does being under the orchestrator's management; and resumed
	// from the orchestrator's side, it is the orchestrator's.
	const managed = session.managed === true || by.manages;
	await takeUp(ports, agentId, managed, pairsOf(meta), by.record);
	const placed = workspaceHolding(ports.workspaces(), agentId);
	const root = placed?.root ?? sessionFolder(where, session) ?? "";
	return {
		kind: "resumed",
		agentId,
		session,
		profile,
		model,
		workspaceId: placed?.id,
		root,
		name,
		managed,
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
	{ where, profile, session, clone }: ListedSession,
	model?: StartModel,
	/** What its session is for (`starting`). */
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
				model,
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
				model,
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
		return ports.resumeSession(open.id, profile, here, model, context, held);
	const kind = await ports.pathKind(folder, machine);
	if (kind === "directory")
		return ports.resumeSessionIn(place, profile, here, model, context, held);
	const from = await goneFolderClone(ports, session.id, place, kind, clone);
	// Made again on its branch; one it never recorded is cut anew, named
	// after its folder (`shell/sessionWorktree.ts`).
	return ports.resumeSessionIn(
		{ machine, root: from.clone },
		profile,
		ofWorktree(session, { path: from.worktree }, false),
		model,
		context,
		held,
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
	{ machine, root: folder }: MachineFolder,
	kind: Exclude<FileKind, "directory">,
	/**
	 * The clone `--workspace` names, which the refusals below ask for:
	 * it is the one, whatever its folder is called.
	 */
	named?: string,
): Promise<WorktreeOfClone> {
	if (kind === "file")
		throw new ResumeRefused(
			{ kind: "folder_file", folder },
			`セッション ${session} が動いた ${folder} はいまはファイルなので、再開するフォルダがありません。`,
		);
	if (named !== undefined)
		return {
			clone: stripSlashes(named),
			worktree: worktreeFolderOf(named, folder) ?? folder,
		};
	// Gone: a DevHub worktree of a clone is made again, as the picker does.
	const clones = await ports.folders.clonesFor({ machine, root: folder });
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
				clones: clones.map(({ clone }) => clone),
			},
			`--workspace を付けてください: セッション ${session} が動いた ${folder} はもうなく、チェックアウトし直せるクローンが複数あります:\n${clones.map(({ clone }) => `  --workspace ${clone}`).join("\n")}`,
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
	const session = lastSession(agent);
	// Who runs its conversation now: its own row, or another open row
	// known to run the session (an earlier resume, Reopen Closed).
	const holder = holderOf(ports, target, session);
	// Open and well: nothing to resume. Its model cannot change while it
	// runs: what changes it is said too.
	// One that broke (a failure on its row, a Stop that did not finish)
	// is torn down below and its conversation started afresh.
	if (runsWell(holder)) return { kind: "running", agent: holder, task: target };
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
	const { run, obstacle } = recordedRun(agent);
	if (run === undefined)
		throw new ResumeRefused(
			obstacle,
			{
				no_session: `${token} のエージェント ${nameAndId(agent.name, agent.agentId)} は CLI がセッションを決める前に止まったので、続ける会話がありません。${START_ANEW} (agent new --task ${String(target.task.id)} …)。`,
				place_unknown: `${token} のエージェント ${nameAndId(agent.name, agent.agentId)} はフォルダかプロファイルなしで記録されたので、セッション ${session} をどこで続けるか分かりません。${START_ANEW} (agent new --task ${String(target.task.id)} …)。`,
				cli_unresumable: `${token} のエージェント ${agent.name} は ${cliNamed(agent.kind)} で動いていて、DevHub はそのセッションを再開できません。${START_ANEW}。`,
			}[obstacle.kind],
		);
	// --profile: the profile it goes on under, over the one it ran as.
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
				`${token} のエージェント ${agent.name} は ${run.kind} で、プロファイル '${picked.id}' は ${picked.kind} です。セッションは別の CLI では続けられません。${run.kind} のプロファイルで再開するか、${START_ANEW}。`,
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
		session: run.session,
		folder: run.folder,
		machine: run.machine,
		profileId,
		...(holder === undefined ? {} : { broken: holder }),
	};
}

/** Who runs a task agent's conversation now: its own row, or another open one known to run its session. */
function holderOf(
	ports: ResumePorts,
	{ live, agent }: ResumeTarget,
	session: SessionId | undefined,
): Agent | undefined {
	return (
		openAgent(ports, live) ??
		(session === undefined || agent.profileId === undefined
			? undefined
			: openAgent(
					ports,
					ports.knownSession(agent.profileId, session).liveAgentId,
				))
	);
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
	// What the board's pill reads (`taskAgentObstacle`) refuses this
	// resume in the same terms: a folder that is a file or of no one
	// clone in `workPlace`, a session its CLI no longer keeps below.
	// What it finds of the folder is the record's from now on
	// (`TaskAgent.folderGone`): the board's pill follows it.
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
	// Asked of the CLI by the id, never looked for in a listing: a
	// listing offers the newest few, and an older session is still the
	// CLI's to go on with. Asked again
	// now, whatever the record says (`TaskAgent.sessionGone`): a resume is
	// when it matters. Gone, the record says so, and the pill goes.
	if (!resting.after(await ports.sessionPresent(ran, profileId, session))) {
		ports.endedTaskAgents.sessionGone(agent.agentId, session);
		throw new ResumeRefused(
			{
				kind: "session_gone",
				cli: profileCalled(ports, profileId)?.displayName ?? profileId,
				folder: folder,
			},
			`${taskMark(task.id)} のエージェント ${agent.name} のセッション ${session} (${folder}${isThisMachine(machine) ? "" : `、${machineCalled(namesOfMachine(machine))}`}) は、CLI にもうありません (消されたか整理されました)。続ける会話がないので、${START_ANEW}。`,
		);
	}
	// Nothing in the way: what is left of it goes first — a broken row
	// running the session is stopped (its pane and CLI ended) — so the
	// conversation is started afresh on its session, never beside a
	// leftover of itself.
	if (broken !== undefined) {
		resting.after(await by.mayEnd(broken));
		// The person may have closed it before they answered.
		if (openAgent(ports, broken.id) !== undefined)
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
						path: gone.worktree,
						...(agent.branch === undefined ? {} : { branch: agent.branch }),
						present: false,
					},
				}),
		...keptOf(known),
		...(carried === undefined ? {} : { model: carried }),
	};
	// The same conversation is the same agent: it takes the old entry's
	// place on its task (`succeedTaskAgent`: never an entry beside it,
	// which would leave the old one 「再開できる」 and its role behind),
	// as part of its start (`starting`) before it is named, made managed
	// or tagged. A done task stays done: the work goes on under the open
	// task it is bound to.
	const started = await starting(ports, task, async (context, bind) => {
		const started = await resumeFound(
			ports,
			wanted,
			by,
			{ where, profile: profileId, session: resumed },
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

/**
 * Where a task agent goes on with `session`: its folder, open or not.
 * One that is not there is made again from the one clone it was a
 * worktree of, and refused, saying what is missing, when there is no
 * such clone (`goneFolderClone`). Asked before anything is opened.
 */
async function workPlace(
	ports: ResumePorts,
	folder: MachineFolder,
	session: SessionId,
	/** The clone `--workspace` named (`goneFolderClone`). */
	named?: string,
): Promise<{
	readonly where: SessionsWhere;
	/** The folder is gone: the clone and the worktree made again from it. */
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
		session,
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
