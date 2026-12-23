/**
 * `agent wait`: until one Agent, any of several or all of them are where the line
 * says.
 */

import type { Agent } from "../../../../model/agent.js";
import type { AgentStatus } from "../../../../model/agentStatus.js";
import { clockTime } from "../../../../model/clockTime.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import { type TellConversation } from "../conversation.js";
import type { TellMemory } from "../memory.js";
import type { VerbTable, TellCall } from "../call.js";
import { turnReadable } from "../../../../model/turns.js";
import { Refusal } from "../../../../model/refusal.js";
import type { AgentWaitUntil, TellCommand } from "../command.js";
import { callerKey } from "../caller.js";
import {
	entriesAfter,
	isAgentOutput,
	failureKey,
} from "../words/conversation.js";
import { requestView } from "../words/request.js";
import { newsLine, unfollowedTold } from "../words/agent.js";
import { liveAgents } from "../agents.js";

type Ports = Pick<TellPorts, "workspaces" | "drawn" | "conversation" | "moves">;

export function agentWaitVerbs(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
): VerbTable<"agent-wait" | "agent-wait-many"> {
	return {
		"agent-wait": (command, call) =>
			wait(
				ports,
				clock,
				call,
				command.agent,
				command.until,
				command.timeoutSeconds,
			),
		"agent-wait-many": (command, call) =>
			command.mode === "any"
				? waitAny(ports, clock, memory, call, command)
				: waitAll(ports, clock, call, command),
	};
}

async function requestCount(
	ports: Ports,
	agent: Agent,
): Promise<number | undefined> {
	if (agent.presentation !== "gui") return undefined;
	try {
		return (await ports.conversation(agent.id))?.requests().length;
	} catch {
		return undefined;
	}
}

/** When `agent`'s loop comes next: idle now is not done. */
async function loopOf(ports: Ports, agent: Agent): Promise<number | undefined> {
	if (agent.presentation !== "gui") return undefined;
	try {
		const loop = (await ports.conversation(agent.id))?.loopNow();
		return loop === undefined ||
			loop.paused !== undefined ||
			loop.ended !== undefined
			? undefined
			: loop.next;
	} catch {
		// Not read now: the state it is waited for is the Agent's own.
		return undefined;
	}
}

async function wait(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	name: string,
	until: "idle" | "waiting" | "any",
	timeoutSeconds: number,
): Promise<TellAnswer> {
	const { id } = awaitable(call.agent(name));
	const deadline = clock.now() + timeoutSeconds * 1000;
	for (;;) {
		const mark = ports.moves.mark();
		const agent = ports
			.workspaces()
			.flatMap((workspace) => workspace.agents)
			.find((each) => each.id === id);
		if (!agent)
			return {
				message: `エージェント ${id} はいなくなりました。`,
				data: { agentId: id, status: "gone", reached: true },
			};
		const { status, reached, requests } = await whereReached(
			ports,
			agent,
			until,
		);
		if (reached || clock.now() >= deadline) {
			const loop = await loopOf(ports, agent);
			return {
				message: `${agent.name} は ${status}${requests > 0 ? ` (開いている依頼 ${String(requests)} 件)` : ""}${reached ? "" : ` (${String(timeoutSeconds)} 秒たっても変わらず)`}。${loop === undefined ? "" : `繰り返しがあり、${clockTime(loop, clock.now())} にまた始まります。`}`,
				data: {
					agentId: id,
					status,
					requests,
					reached,
					...(loop === undefined ? {} : { loopAt: loop }),
				},
			};
		}
		await ports.moves.after(mark, [id], deadline - clock.now());
	}
}

/**
 * `agent`, if it can be waited for: one whose state is never known
 * (`turnReadable`) is refused at once, never waited for until the timeout.
 */
function awaitable(agent: Agent): Agent {
	if (turnReadable(agent)) return agent;
	throw new Refusal(
		`${unfollowedTold(`${agent.name} は待てません`)}待っていません。`,
	);
}

/** Whether `agent` is in the state `until` names: `agent wait`'s one rule. */
async function whereReached(
	ports: Ports,
	agent: Agent,
	until: AgentWaitUntil,
): Promise<{
	readonly status: AgentStatus;
	readonly reached: boolean;
	readonly requests: number;
}> {
	const { status } = ports.drawn(agent);
	const requests = (await requestCount(ports, agent)) ?? 0;
	const waiting = status === "waiting" || requests > 0;
	const idle = status === "idle" || status === "error";
	return {
		status,
		reached:
			until === "idle" ? idle : until === "waiting" ? waiting : idle || waiting,
		requests,
	};
}

/**
 * The Agents a `wait --any|--all` is about: the ones named, or every GUI
 * Agent but the caller (of `--workspace`, when given). One whose state is
 * never known is refused when named (`awaitable`).
 */
function waitTargets(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-wait-many" }>,
): readonly Agent[] {
	const self = call.caller?.agentId;
	if (command.agents.length > 0) {
		if (command.workspace !== undefined)
			throw new Refusal(
				"エージェントを名指すか --workspace を付けるか、どちらか一方にしてください (--workspace はその中のすべてのエージェントです)。",
			);
		const named = new Map<string, Agent>();
		for (const name of command.agents) {
			const agent = call.agent(name);
			if (agent.id === self)
				throw new Refusal("エージェントは自分自身を待てません。");
			named.set(agent.id, awaitable(agent));
		}
		return [...named.values()];
	}
	const pool =
		command.workspace === undefined
			? ports.workspaces().flatMap((workspace) => workspace.agents)
			: call.workspace(command.workspace).agents;
	const targets = pool.filter(
		(agent) => agent.id !== self && turnReadable(agent),
	);
	// The orchestrator waits on its board too, so it may wait with no
	// other agent to wait on.
	if (
		targets.length === 0 &&
		!(command.mode === "any" && call.callerIsOrchestrator())
	)
		throw new Refusal(
			`${command.workspace === undefined ? "" : `${command.workspace} に`}待てるほかの GUI エージェントはいません。`,
		);
	return targets;
}

/**
 * What `agent` has for this caller that it has not read (`TellMemory`):
 * output after its last read while the turn is over, a request it has not
 * been shown, a failure it has not been shown. Nothing: undefined.
 */
async function newsOf(
	ports: Ports,
	memory: TellMemory,
	call: TellCall,
	agent: Agent,
	until: AgentWaitUntil,
) {
	let conversation: TellConversation | undefined;
	try {
		conversation = await ports.conversation(agent.id);
	} catch {
		conversation = undefined;
	}
	if (conversation === undefined) return undefined;
	const seen = memory.seen(callerKey(call.caller), agent.id);
	const entries = conversation.entries();
	const unread = entriesAfter(entries, seen?.cursor).filter(isAgentOutput);
	const requests = conversation
		.requests()
		.filter((request) => seen?.requests.has(request.id) !== true);
	const failure = failureKey(agent, conversation);
	const newFailure = failure !== undefined && failure !== seen?.failure;
	// The conversation's own turn, not the Sidebar's status: that is read
	// a round later, and output streamed in the meantime is not the end.
	const turn = conversation.turn();
	const over = turn === "none" || turn === "broken";
	const reasons = [
		...(until !== "waiting" && over && unread.length > 0 ? ["output"] : []),
		...(until !== "idle" && requests.length > 0 ? ["request"] : []),
		...(until !== "waiting" && newFailure ? ["failure"] : []),
	];
	if (reasons.length === 0) return undefined;
	return {
		agentId: agent.id,
		name: agent.name,
		status: ports.drawn(agent).status,
		turn,
		reasons,
		unread: unread.length,
		since: seen?.cursor ?? null,
		cursor: entries.at(-1)?.id ?? null,
		requests: requests.map(requestView).map(({ id, kind, answerable }) => ({
			id,
			kind,
			answerable,
		})),
		failure: newFailure ? failure : null,
	};
}

async function waitAny(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-wait-many" }>,
): Promise<TellAnswer> {
	const targets = waitTargets(ports, call, command);
	const deadline = clock.now() + command.timeoutSeconds * 1000;
	for (;;) {
		const mark = ports.moves.mark();
		const live = liveAgents(ports);
		const ready: NonNullable<Awaited<ReturnType<typeof newsOf>>>[] = [];
		const gone: { agentId: string; name: string }[] = [];
		for (const target of targets) {
			const agent = live.get(target.id);
			if (agent === undefined) {
				gone.push({ agentId: target.id, name: target.name });
				continue;
			}
			const news = await newsOf(ports, memory, call, agent, command.until);
			if (news !== undefined) ready.push(news);
		}
		const reached = ready.length > 0 || gone.length > 0;
		if (reached || clock.now() >= deadline) {
			const lines = [
				...ready.map((one) => newsLine(one)),
				...gone.map(
					(one) => `${one.name} (${one.agentId}) はいなくなりました。`,
				),
			];
			return {
				message: reached
					? lines.join("\n")
					: `${String(command.timeoutSeconds)} 秒待ちましたが、${String(targets.length)} 体のどれにも新しいことはありません (until ${command.until})。`,
				data: {
					reached,
					mode: "any",
					until: command.until,
					ready,
					gone,
					agents: targets.map((target) => target.id),
				},
			};
		}
		await ports.moves.after(
			mark,
			targets.map((target) => target.id),
			deadline - clock.now(),
		);
	}
}

async function waitAll(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-wait-many" }>,
): Promise<TellAnswer> {
	const targets = waitTargets(ports, call, command);
	const deadline = clock.now() + command.timeoutSeconds * 1000;
	for (;;) {
		const mark = ports.moves.mark();
		const live = liveAgents(ports);
		const states = await Promise.all(
			targets.map(async (target) => {
				const agent = live.get(target.id);
				if (agent === undefined)
					return {
						agentId: target.id,
						name: target.name,
						status: "gone",
						requests: 0,
						reached: true,
					};
				return {
					agentId: agent.id,
					name: agent.name,
					...(await whereReached(ports, agent, command.until)),
				};
			}),
		);
		const reached = states.every((state) => state.reached);
		if (reached || clock.now() >= deadline)
			return {
				message: [
					...(reached
						? []
						: [
								`${String(command.timeoutSeconds)} 秒待ちましたが、まだそろっていません (until ${command.until}):`,
							]),
					...states.map(
						(state) =>
							`${state.reached ? " " : "-"} ${state.name} (${state.agentId}): ${state.status}${state.requests > 0 ? ` (開いている依頼 ${String(state.requests)} 件)` : ""}`,
					),
				].join("\n"),
				data: { reached, mode: "all", until: command.until, agents: states },
			};
		await ports.moves.after(
			mark,
			targets.map((target) => target.id),
			deadline - clock.now(),
		);
	}
}
