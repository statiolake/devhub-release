/**
 * `agent resume`: a past session running again, by its task, by the Agent it was
 * or by its own id (`../resume.ts`), as its caller asks for it.
 */

import { sessionListed } from "../../../../model/pastSession.js";
import { isOfDevhub } from "../caller.js";
import { taskMark } from "../../../../model/orchestrationIds.js";
import { shortId } from "../../../../model/idNames.js";
import { agentClosing } from "../../../pane/paneRights.js";
import type { Plan } from "../../../../model/plan.js";
import { Refusal } from "../../../../model/refusal.js";
import { type CommandOf, type VerbTable, TellCall } from "../call.js";
import { permitOver } from "../othersAgents.js";
import type { TellPorts, TellAnswer } from "../ports.js";
import {
	type AlreadyRunning,
	goOnWithSession,
	goOnWithTaskAgent,
	type ListedSession,
	type Resumed,
	type ResumedBy,
	type ResumePorts,
	taskAgentToResume,
} from "../resume.js";
import { background, startInBackground, startRecord } from "../starts.js";
import {
	metaWords,
	pickedWords,
	PROMPT_WHEN_READY,
	sendLine,
} from "../words/agent.js";
import { matchSession, noSuchSession, rootOf } from "../words/session.js";
import { waitingWords } from "../words/task.js";
import { pastSessions, sessionsWhere } from "./session.js";

export type AgentResumePorts = ResumePorts &
	Pick<
		TellPorts,
		"panes" | "pastSessions" | "pastSessionsIn" | "queueText" | "setSessionMeta"
	>;

type ResumeCommand = CommandOf<"agent-resume">;

export function agentResumeVerbs(
	ports: AgentResumePorts,
): VerbTable<"agent-resume"> {
	return {
		"agent-resume": (command, call) => agentResume(ports, call, command),
	};
}

/** Whose the Agent `call` goes on with is. */
function resumedBy(
	ports: Pick<TellPorts, "orchestrator" | "panes">,
	call: TellCall,
): ResumedBy {
	return {
		guiOnly: call.callerIsOrchestratorSide(),
		manages: call.callerIsOrchestratorSide(),
		record: startRecord(ports, call, "resumed"),
		mayEnd: (agent) => permitOver(ports, call, [agent], agentClosing, "ends"),
	};
}

/** `agent resume`: a task's Agent, or else a session by its id. */
export async function agentResume(
	ports: AgentResumePorts,
	call: TellCall,
	command: ResumeCommand,
): Promise<TellAnswer> {
	const { profile, model, name, prompt } = command;
	const wanted = {
		...(profile === undefined ? {} : { profile }),
		...(model === undefined ? {} : { model }),
		...(name === undefined ? {} : { name }),
	};
	const target = ports.orchestrator.tasks.resumeTarget(command.session);
	let resumed: Resumed;
	if (target === undefined)
		resumed = await goOnWithSession(
			ports,
			await sessionToResume(ports, call, command),
			wanted,
			resumedBy(ports, call),
		);
	else {
		const found = taskAgentToResume(ports, target, profile);
		// A prompt starts a turn: the resume goes through `run_background`
		// (opening the conversation alone, to read it, never waits).
		if (
			found.kind === "stopped" &&
			prompt !== undefined &&
			background(call, found.task)
		) {
			const { message, data } = startInBackground(
				ports,
				call,
				found.task,
				command,
			);
			return {
				message: `${message}${waitingWords(ports.orchestrator.tasks.plan(), found.task)}`,
				data,
			};
		}
		resumed =
			found.kind === "running"
				? found
				: await goOnWithTaskAgent(
						ports,
						found,
						// `--workspace` beside a task's Agent names the clone its
						// folder is made again from.
						command.workspace === undefined
							? wanted
							: {
									...wanted,
									clone: await namedRoot(ports, call, command.workspace),
								},
						resumedBy(ports, call),
					);
	}
	// Told what it was resumed with, once it is ready; one that ran already is
	// told nothing.
	if (resumed.kind === "resumed" && prompt !== undefined)
		ports.queueText(resumed.agentId, call.bySpeaker(prompt, resumed.agentId));
	return resumedAnswer(resumed, command, ports.orchestrator.tasks.plan());
}

/** What came of it, for the command line that asked. */
function resumedAnswer(
	resumed: Resumed,
	command: ResumeCommand,
	plan: Plan,
): TellAnswer {
	if (resumed.kind === "running") return runningAlready(resumed, command);
	const { agentId, session, profile, model, dropped, root, name, was } =
		resumed;
	const meta = session.meta ?? {};
	const goesOn = `エージェント ${agentId} (${profile}${model === undefined ? "" : `、モデル ${model}`}) が ${root} で ${JSON.stringify(sessionListed(session))} (${session.id}) を続けます${Object.keys(meta).length === 0 ? "" : ` (${metaWords(meta) ?? ""})`}。${dropped === undefined ? "" : `セッションが動いていたモデル ${dropped} は引き継がず、プロファイル ${profile} のモデル${model === undefined ? "" : ` ${model} `}で動きます。`}`;
	const data = {
		agentId,
		session: session.id,
		profile,
		workspaceId: resumed.workspaceId ?? null,
		root,
		name: name ?? null,
		meta,
		managed: session.managed === true,
		model: model ?? null,
		...(dropped === undefined ? {} : { dropped }),
	};
	if (was === undefined) return { message: goesOn, data };
	const { pick, agent } = was.target;
	return {
		message: `${pickedWords(pick, "を再開")}${goesOn}\n${taskMark(was.task.id)} のエージェント ${agent.name} (前は ${agent.agentId}) として会話に戻りました。${command.prompt === undefined ? "" : `${PROMPT_WHEN_READY}。`}${waitingWords(plan, was.task)}`,
		data: { ...data, task: was.task.id, was: agent.agentId },
	};
}

/** The answer where an Agent runs the conversation already, and what to use instead. */
function runningAlready(
	{ agent, task, session }: AlreadyRunning,
	command: ResumeCommand,
): TellAnswer {
	const handle = shortId(agent.id);
	const of =
		task === undefined
			? ""
			: `${pickedWords(task.pick, "は開いている")}${taskMark(task.task.id)} の`;
	const unused = [
		command.prompt === undefined ? undefined : "--prompt",
		command.name === undefined ? undefined : "--name",
		command.profile === undefined ? undefined : "--profile",
		command.model === undefined ? undefined : "--model",
	].filter((flag) => flag !== undefined);
	return {
		message: `${of}エージェント ${agent.name} (${handle}) は起動中で、再開するものはない。${unused.length === 0 ? "" : `付けた ${unused.join("、")} は使わず、何も伝えていない。`}話しかけるには ${sendLine(handle)} を使う。プロファイルを替えるには devhub --tell agent restart ${handle} --profile <プロファイル> (同じ会話のまま、同じ CLI のプロファイルに切り替わる: devhub --tell profile list)。モデルを替えるには devhub --tell agent stop ${handle} で止めてから、devhub --tell agent resume ${handle} --model <モデル> で再開する。`,
		data: {
			agentId: agent.id,
			...(task === undefined ? { session } : { task: task.task.id }),
			alreadyRunning: true,
		},
	};
}

/**
 * The session `agent resume` names, and where it was listed: where
 * `--workspace` says, or the caller's workspace and then
 * every folder's sessions (`session list --all`).
 */
async function sessionToResume(
	ports: AgentResumePorts,
	call: TellCall,
	command: ResumeCommand,
): Promise<ListedSession> {
	const explicit = command.workspace !== undefined || isOfDevhub(call.caller);
	let named: string | undefined;
	if (explicit) {
		const where = await sessionsWhere(ports, call, command);
		const { sessions } = await pastSessions(
			ports,
			call,
			where,
			command.profile,
		);
		const found = matchSession(sessions, command.session);
		if (found !== undefined) return { where, ...found };
		// Not listed there: a session of a worktree of it that is gone —
		// which is what a refusal asks --workspace <clone> for — is
		// looked up everywhere, and made again from that clone.
		if (command.workspace !== undefined && where.kind !== "all")
			named = rootOf(where).root;
	}
	const where = await sessionsWhere(ports, call, { all: true });
	const { sessions } = await pastSessions(ports, call, where, command.profile);
	const found = matchSession(sessions, command.session);
	if (found !== undefined)
		return {
			where,
			...found,
			...(named === undefined ? {} : { clone: named }),
		};
	const everywhere = `${call.callerMachine()} の各フォルダの最新のもの`;
	throw new Refusal(
		named !== undefined
			? noSuchSession(
					command.session,
					[named, everywhere],
					`devhub --tell session list --workspace ${named}`,
				)
			: noSuchSession(
					command.session,
					["ここ", everywhere],
					"devhub --tell session list --all",
					"確かめるか、古いものなら --workspace <path> を付けてください",
				),
	);
}

/** The folder `--workspace` names: an open Workspace's, or a path's. */
async function namedRoot(
	ports: AgentResumePorts,
	call: TellCall,
	workspace: string,
): Promise<string> {
	const where = await sessionsWhere(ports, call, { workspace });
	return rootOf(where).root;
}
