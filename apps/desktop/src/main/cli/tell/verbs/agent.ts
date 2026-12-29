/**
 * `agent`, of one that is there: the list, how one stands, its name, its metadata,
 * and its stop and restart. The rest of the noun is by what is asked:
 * `agentStart.ts`, `agentTalk.ts` and `agentWait.ts`, and a stopped one's resume
 * in `agentResume.ts`.
 */

import { metaShown } from "../words/meta.js";
import { NO_AGENTS_RUN } from "../../../orchestrator/taskDeletion.js";
import {
	carriesMeta,
	pairsWords,
	nowManaged,
	controlOf,
	metaWords,
	type TellAgentStatus,
	invariantOf,
	statusLines,
	checkGivenMeta,
	switchedConversation,
	failureKey,
	statusFor,
} from "../words/agent.js";
import { isPermission } from "../../../../model/conversationReadings.js";
import { contextPercent, promptCacheLeft } from "../../../../model/usage.js";
import { openAgent } from "../agents.js";
import { claudeModel } from "../../../../model/agentModel.js";
import { shortId, nameAndId } from "../../../../model/idNames.js";
import type { Agent } from "../../../../model/agent.js";
import type {
	TellPorts,
	TellClock,
	TellAnswer,
	TellWorkspace,
} from "../ports.js";
import { readableConversation } from "../conversation.js";
import type { TellMemory } from "../memory.js";
import type { VerbTable, TellCall } from "../call.js";
import { iso } from "../words/time.js";
import { requestView } from "../words/request.js";
import { callerKey } from "../caller.js";
import { agentResume, type AgentResumePorts } from "./agentResume.js";
import { permitOverAgent } from "../othersAgents.js";
import { agentClosing } from "../../../pane/paneRights.js";
import { unreadOutput } from "../words/conversation.js";
import { Refusal } from "../../../../model/refusal.js";
import { turnReadable, terminalAgentRefusal } from "../../../../model/turns.js";
import type { AgentMetaPair } from "../../../../model/agentMeta.js";

type Ports = Pick<
	TellPorts,
	| "conversation"
	| "drawn"
	| "profileModel"
	| "manageAgent"
	| "orchestrator"
	| "panes"
	| "renameAgent"
	| "resetAgentName"
	| "restartAgent"
	| "setAgentMeta"
	| "closeAgent"
	| "switchProfile"
	| "workspaces"
> &
	AgentResumePorts;

export function agentVerbs(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
): VerbTable<
	| "agent-list"
	| "agent-show"
	| "agent-rename"
	| "agent-meta"
	| "agent-meta-show"
	| "agent-manage"
	| "agent-stop"
	| "agent-restart"
> {
	return {
		"agent-list": (command, call) =>
			listAgents(ports, clock, memory, call, command.workspace, command.meta),
		"agent-show": (command, call) =>
			status(ports, clock, memory, call, command.agent),
		"agent-rename": (command, call) =>
			rename(ports, call, command.agent, command.name),
		"agent-meta-show": (command, call) => metaOf(call, command.agent),
		"agent-meta": async (command, call) => {
			if (command.op === "set") checkGivenMeta(command.key, command.value);
			const { id } = call.agent(command.agent);
			await ports.setAgentMeta(
				id,
				command.key,
				command.op === "set" ? command.value : undefined,
			);
			return metaOf(call, id);
		},
		"agent-manage": (command, call) => manage(ports, call, command.agent),
		"agent-stop": (command, call) => closeAgent(ports, call, command.agent),
		"agent-restart": (command, call) =>
			command.profile === undefined
				? restartAgent(ports, call, command.agent)
				: switchProfile(ports, call, command.agent, command.profile),
	};
}

async function listAgents(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
	call: TellCall,
	workspace: string | undefined,
	meta: readonly AgentMetaPair[] = [],
): Promise<TellAnswer> {
	const workspaces =
		workspace === undefined ? ports.workspaces() : [call.workspace(workspace)];
	const rows = await Promise.all(
		workspaces.flatMap((each) =>
			each.agents
				.filter((agent) => carriesMeta(agent.meta, meta))
				.map((agent) => statusOf(ports, clock, memory, call, agent, each)),
		),
	);
	const now = clock.now();
	const lines = rows.map((row) =>
		[
			row.id,
			row.name,
			`${row.kind}/${row.presentation}`,
			row.statusSince === null
				? row.status
				: `${row.status} ${statusFor(row.statusSince, now)}`,
			row.unreadReason === null ? undefined : "unread",
			row.requests?.open.length
				? `${String(row.requests.open.length)} request(s)`
				: undefined,
			row.unread?.entries ? `${String(row.unread.entries)} new` : undefined,
			row.context?.percent === null || row.context === null
				? undefined
				: `ctx ${String(row.context.percent)}%`,
			row.failure === null ? undefined : "failed",
			`in ${row.workspace.name}`,
			row.model === null ? undefined : `model ${row.model}`,
			row.managed ? "managed" : undefined,
			metaWords(row.meta),
			row.activity === null ? undefined : `— ${row.activity}`,
		]
			.filter((part) => part !== undefined)
			.join("  "),
	);
	return {
		message:
			lines.length > 0
				? lines.join("\n")
				: meta.length > 0
					? `${pairsWords(meta)} を持つエージェントはいません。`
					: NO_AGENTS_RUN,
		data: { agents: rows },
	};
}

async function rename(
	ports: Ports,
	call: TellCall,
	name: string,
	to: string | undefined,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	if (to === undefined) await ports.resetAgentName(agent.id);
	else await ports.renameAgent(agent.id, to);
	const now = openAgent(ports, agent.id);
	return {
		message:
			to === undefined
				? `${agent.id} の名前を ${now?.name ?? "DevHub の表示名"} に戻しました。`
				: `${agent.id} の名前を ${to} にしました。`,
		data: { agentId: agent.id, name: now?.name ?? to ?? null },
	};
}

/** An agent's own key/value pairs, as they are now. */
function metaOf(call: TellCall, name: string): TellAnswer {
	const agent = call.agent(name);
	return {
		message: metaShown(agent.name, agent.meta),
		data: { agentId: agent.id, meta: agent.meta },
	};
}

/** `agent manage`. Never the orchestrator itself. */
async function manage(
	ports: Ports,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	if (agent.id === ports.orchestrator.orchestratorAgentId)
		throw new Refusal(
			"リーダーは自分の管理下には入りません (ほかを管理する側です)。",
		);
	if (!turnReadable(agent))
		throw new Refusal(
			`${terminalAgentRefusal(`agent manage ${agent.name} はできません`)}何も変えていません。`,
		);
	await permitOverAgent(
		ports,
		call,
		agent,
		(names) =>
			`エージェント${names}を Orchestrator の管理下に置く (リーダーが、あなたに聞かずに指示し、止め、閉じられるようになる)`,
	);
	await ports.manageAgent(agent.id);
	return {
		message: nowManaged(agent),
		data: { agentId: agent.id, managed: true },
	};
}

/** One Agent, as `agent show` and `agent list --json` give it. */
async function statusOf(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
	call: TellCall,
	agent: Agent,
	workspace: TellWorkspace,
): Promise<TellAgentStatus> {
	const conversation = await readableConversation(ports, agent);
	const { profile, reading } = agent;
	const { status, unread } = ports.drawn(agent);
	const now = clock.now();
	const times = memory.times(agent.id);
	const requests = conversation?.requests().map(requestView);
	const entries = conversation?.entries();
	const seen = memory.seen(callerKey(call.caller), agent.id);
	const usage = conversation?.usage();
	const cache = reading.promptCache ?? usage?.promptCache;
	const left = cache && promptCacheLeft(cache, now);
	const tokens = usage?.contextTokens;
	const window = usage?.contextWindow;
	const bound = ports.orchestrator.members.taskOf(agent.id);
	const task = bound && ports.orchestrator.board.taskRef(bound);
	return {
		task: task ?? null,
		id: agent.id,
		name: agent.name,
		kind: profile.kind,
		profile: profile.id,
		presentation: agent.presentation,
		meta: agent.meta,
		managed: agent.managed,
		model: claudeModel(profile) ?? null,
		chosenModel: profile.chosenModel ?? null,
		profileModel: ports.profileModel(profile.id) ?? null,
		workspace: {
			id: workspace.id,
			name: workspace.name,
			root: workspace.root,
		},
		status,
		unreadReason: unread ?? null,
		statusSince: iso(times?.since),
		lastActivityAt: iso(times?.activityAt),
		activity: reading.activity ?? null,
		asleep: reading.asleep === true,
		turn: conversation?.turn() ?? null,
		control: controlOf(agent),
		failure: failureKey(agent, conversation) ?? null,
		requests:
			requests === undefined
				? null
				: {
						questions: requests.filter((one) => one.answerable).length,
						permissions: requests.filter((one) => isPermission(one)).length,
						open: requests.map(({ id, kind, answerable, text }) => ({
							id,
							kind,
							answerable,
							text,
						})),
					},
		unread:
			entries === undefined
				? null
				: {
						entries: unreadOutput(entries, seen?.cursor).length,
						since: seen?.cursor ?? null,
						cursor: entries.at(-1)?.id ?? null,
					},
		context:
			usage === undefined || tokens === undefined
				? null
				: {
						tokens,
						window: window ?? null,
						percent: contextPercent(usage) ?? null,
					},
		promptCache:
			cache === undefined
				? null
				: {
						ttlSeconds: cache.ttlSeconds,
						expiresAt: iso(cache.expiresAt),
						cold: left === undefined ? null : left === 0,
						hitRatio: cache.hitRatio ?? null,
						misses: cache.misses,
						autoCompactAt: iso(cache.autoCompactAt),
					},
		invariant: invariantOf(ports.orchestrator.board.agentInTasks(agent.id)),
	};
}

async function status(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const state = await statusOf(
		ports,
		clock,
		memory,
		call,
		agent,
		call.workspaceOf(agent),
	);
	return {
		message: statusLines(state, clock.now()).join("\n"),
		data: state,
	};
}

async function closeAgent(
	ports: Ports,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	call.notSelf(agent, notItself("stop"));
	await permitOverAgent(ports, call, agent, agentClosing, "ends");
	const { status } = ports.drawn(agent);
	const stopped = await ports.closeAgent(agent.id);
	return {
		message: [
			`${nameAndId(agent.name, agent.id)} を止めました${stopped.retried ? " (失敗した停止のやり直し)" : ""}`,
			stopped.busy ? `。${status} だったので、していたことも止まりました` : "",
			"。",
			stopped.standing ?? "",
		].join(""),
		data: { agentId: agent.id, stopped: true, ...stopped },
	};
}

const notItself = (act: string) =>
	`エージェントは自分自身を ${act} できません。マスターかほかのエージェントに頼んでください。`;

const restarting = (names: string) => `エージェント${names}を再起動する`;

async function restartAgent(
	ports: Ports,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const { agent, status } = await toRestart(ports, call, name);
	const { busy } = await ports.restartAgent(agent.id);
	return {
		message: `${agent.name} のセッション (${agent.id}) を再起動しました${busy ? `。${status} だったので、その番も止まりました` : ""}。`,
		data: { agentId: agent.id, restarted: true, busy },
	};
}

/**
 * `agent restart <a> --profile <p>`: the switch of profile, Restart
 * Session from another profile of its CLI (`ports.switchProfile`), the
 * window's question taken as answered — a busy agent's turn stops with
 * it, as `agent stop`'s does. A task's agent that is not open is resumed
 * under the profile (`agent resume --profile`): the same one table
 * refuses what cannot be.
 */
async function switchProfile(
	ports: Ports,
	call: TellCall,
	name: string,
	profile: string,
): Promise<TellAnswer> {
	if (
		call.agentIdOf(name) === undefined &&
		ports.orchestrator.tasks.resumeTarget(name) !== undefined
	)
		return agentResume(ports, call, {
			verb: "agent-resume",
			session: name,
			profile,
		});
	const { agent, status } = await toRestart(ports, call, name);
	const switched = await ports.switchProfile(agent.id, call.profile(profile));
	const handle = shortId(agent.id);
	return {
		message: [
			`${agent.name} (${handle}) をプロファイル ${profile} で起動し直した`,
			switchedConversation(switched.conversation),
			switched.model === undefined
				? ""
				: `。モデルはプロファイルの ${switched.model}`,
			switched.dropped === undefined
				? ""
				: ` (前に --model で選んだ ${switched.dropped} は引き継がない)`,
			switched.busy ? `。${status} だったので、そのターンはここで止まった` : "",
			"。",
		].join(""),
		data: {
			agentId: agent.id,
			restarted: true,
			profile,
			busy: switched.busy,
			conversation: switched.conversation,
			...(switched.model === undefined ? {} : { model: switched.model }),
			...(switched.dropped === undefined ? {} : { dropped: switched.dropped }),
		},
	};
}

/** The Agent `name` names, which `call` may restart, and its status before that. */
async function toRestart(ports: Ports, call: TellCall, name: string) {
	const agent = call.agent(name);
	call.notSelf(agent, notItself("restart"));
	await permitOverAgent(ports, call, agent, restarting, "ends");
	return { agent, status: ports.drawn(agent).status };
}
