/**
 * `agent`, of one that is there: the list, how one stands, its name, its metadata,
 * and its stop and restart. The rest of the noun is by what is asked:
 * `agentStart.ts`, `agentTalk.ts` and `agentWait.ts`, and a stopped one's resume
 * in `agentResume.ts`.
 */

import { timeLength } from "../../../../model/amounts.js";
import type { Agent } from "../../../../model/agent.js";
import type {
	TellPorts,
	TellClock,
	TellAnswer,
	TellWorkspace,
} from "../ports.js";
import { type TellConversation } from "../conversation.js";
import type { TellMemory } from "../memory.js";
import type { VerbTable, TellCall } from "../call.js";
import { iso } from "../words/time.js";
import {
	metaWords,
	type TellAgentStatus,
	invariantOf,
	statusLines,
	checkGivenMeta,
	switchedConversation,
	agentRow,
	type TellAgentRow,
} from "../words/agent.js";
import { requestView } from "../words/request.js";
import { callerKey } from "../caller.js";
import { agentResume, type AgentResumePorts } from "./agentResume.js";
import { permitOver } from "../othersAgents.js";
import { agentClosing } from "../../../pane/paneRights.js";
import {
	failureKey,
	entriesAfter,
	isAgentOutput,
} from "../words/conversation.js";
import { Refusal } from "../../../../model/refusal.js";
import { turnReadable, terminalAgentRefusal } from "../../../../model/turns.js";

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
	meta: readonly { readonly key: string; readonly value: string }[] = [],
): Promise<TellAnswer> {
	const workspaces =
		workspace === undefined ? ports.workspaces() : [call.workspace(workspace)];
	const rows = await Promise.all(
		workspaces.flatMap((each) =>
			each.agents
				.filter((agent) =>
					meta.every((pair) => agent.meta[pair.key] === pair.value),
				)
				.map(async (agent) => {
					const row = agentRow(ports, agent);
					const state = await statusOf(
						ports,
						clock,
						memory,
						call,
						agent,
						row,
						each,
					);
					return {
						...row,
						workspace: each.scratch ? "Scratch" : each.name,
						requests: state.requests?.open.length,
						state,
					};
				}),
		),
	);
	const now = clock.now();
	const lines = rows.map(({ state, ...row }) =>
		[
			row.id,
			row.name,
			`${row.kind}/${row.presentation}`,
			state.statusSince === null
				? row.status
				: `${row.status} for ${timeLength(now - Date.parse(state.statusSince), { language: "en" })}`,
			row.unread === undefined ? undefined : "unread",
			row.requests ? `${String(row.requests)} request(s)` : undefined,
			state.unread?.entries ? `${String(state.unread.entries)} new` : undefined,
			state.context?.percent === null || state.context === null
				? undefined
				: `ctx ${String(state.context.percent)}%`,
			state.failure === null ? undefined : "failed",
			`in ${row.workspace}`,
			row.model === undefined ? undefined : `model ${row.model}`,
			row.managed ? "managed" : undefined,
			metaWords(row.meta),
			row.activity === undefined ? undefined : `— ${row.activity}`,
		]
			.filter((part) => part !== undefined)
			.join("  "),
	);
	return {
		message:
			lines.length > 0
				? lines.join("\n")
				: meta.length > 0
					? `${meta.map((pair) => `${pair.key}=${pair.value}`).join(" ")} を持つエージェントはいません。`
					: "動いているエージェントはありません。",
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
	const now = ports
		.workspaces()
		.flatMap((workspace) => workspace.agents)
		.find((one) => one.id === agent.id);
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
	const entries = Object.entries(agent.meta);
	return {
		message:
			entries.length === 0
				? `${agent.name} にはメタデータがありません。`
				: entries.map(([key, value]) => `${key}=${value}`).join("\n"),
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
	await permitOver(
		ports,
		call,
		[agent],
		(names) =>
			`エージェント${names}を Orchestrator の管理下に置く (リーダーが、あなたに聞かずに指示し、止め、閉じられるようになる)`,
	);
	await ports.manageAgent(agent.id);
	return {
		message: `${agent.name} (${agent.id}) を Orchestrator の管理下に置きました。`,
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
	row: TellAgentRow,
	workspace: TellWorkspace,
): Promise<TellAgentStatus> {
	let conversation: TellConversation | undefined;
	try {
		conversation =
			agent.presentation === "gui"
				? await ports.conversation(agent.id)
				: undefined;
	} catch {
		conversation = undefined;
	}
	const now = clock.now();
	const times = memory.times(agent.id);
	const requests = conversation?.requests().map(requestView);
	const entries = conversation?.entries();
	const seen = memory.seen(callerKey(call.caller), agent.id);
	const usage = conversation?.usage();
	const cache = row.promptCache ?? usage?.promptCache;
	const tokens = usage?.contextTokens;
	const window = usage?.contextWindow;
	const bound = ports.orchestrator.members.taskOf(agent.id);
	const task = bound && ports.orchestrator.board.taskWire(bound);
	return {
		task:
			task === undefined
				? null
				: {
						id: task.id,
						title: task.title,
						state: task.state,
					},
		agentId: agent.id,
		name: agent.name,
		kind: row.kind,
		profile: row.profileId,
		presentation: row.presentation,
		meta: row.meta,
		managed: row.managed,
		model: row.model ?? null,
		chosenModel: row.chosenModel ?? null,
		profileModel: row.profileModel ?? null,
		workspace: {
			id: workspace.id,
			name: workspace.scratch ? "Scratch" : workspace.name,
			root: workspace.root,
		},
		status: row.status,
		statusSince: iso(times?.since),
		lastActivityAt: iso(times?.activityAt),
		activity: row.activity ?? null,
		asleep: row.asleep === true,
		turn: conversation?.turn() ?? null,
		control: row.controlState,
		failure: failureKey(agent, conversation) ?? null,
		requests:
			requests === undefined
				? null
				: {
						questions: requests.filter((one) => one.answerable).length,
						permissions: requests.filter((one) => !one.answerable).length,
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
						entries: entriesAfter(entries, seen?.cursor).filter(isAgentOutput)
							.length,
						since: seen?.cursor ?? null,
						cursor: entries.at(-1)?.id ?? null,
					},
		context:
			tokens === undefined
				? null
				: {
						tokens,
						window: window ?? null,
						percent:
							window === undefined || window === 0
								? null
								: Math.round((tokens / window) * 100),
					},
		promptCache:
			cache === undefined
				? null
				: {
						ttlSeconds: cache.ttlSeconds,
						expiresAt: iso(cache.expiresAt),
						cold: cache.expiresAt === undefined ? null : cache.expiresAt <= now,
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
		agentRow(ports, agent),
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
	call.notSelf(agent, "stop");
	await permitOver(ports, call, [agent], agentClosing, "ends");
	const { status } = ports.drawn(agent);
	const stopped = await ports.closeAgent(agent.id);
	return {
		message: [
			`${agent.name} (${agent.id}) を止めました${stopped.retried ? " (失敗した停止のやり直し)" : ""}`,
			stopped.busy ? `。${status} だったので、していたことも止まりました` : "",
			"。",
			stopped.standing ?? "",
		].join(""),
		data: { agentId: agent.id, stopped: true, ...stopped },
	};
}

const restarting = (names: string) => `エージェント${names}を再起動する`;

async function restartAgent(
	ports: Ports,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	call.notSelf(agent, "restart");
	await permitOver(ports, call, [agent], restarting, "ends");
	const { status } = ports.drawn(agent);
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
	const agent = call.agent(name);
	call.notSelf(agent, "restart");
	await permitOver(ports, call, [agent], restarting, "ends");
	const { status } = ports.drawn(agent);
	const switched = await ports.switchProfile(agent.id, profile);
	const handle = agent.id.slice(0, 8);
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
