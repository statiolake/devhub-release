/**
 * What the starts of an Agent share: `agent new`, `issue assign` and `agent
 * resume` (`verbs/`), and a pane's (`pane split --kind agent`). Who may start one with what, how a task's goes through
 * `run_background`, and what is recorded on the Agent it made.
 */

import { cardOf } from "../../../model/verbCards.js";
import type { AgentId } from "../../../model/ids.js";
import { taskMark } from "../../../model/orchestrationIds.js";
import { openAgents } from "./agents.js";
import type { TellPorts, TellAnswer } from "./ports.js";
import { type StartCommand, TellCall } from "./call.js";
import { STARTED_BY_KEY, UNMANAGED_IS_THE_PERSONS } from "./words/agent.js";
import {
	contextWords,
	type SessionContext,
	memberContext,
} from "../../orchestrator/sessionContext.js";
import type { Task } from "../../../model/tasks.js";
import { parseGitHubItemUrl } from "../../../model/github.js";
import { PARENT_KEY } from "../../../model/ownSessions.js";
import type { AgentMeta, AgentMetaPair } from "../../../model/agentMeta.js";
import { Refusal } from "../../../model/refusal.js";
import { startRefusal } from "../../orchestrator/invariant.js";
import type { StartHow } from "../../pane/paneCall.js";

type Ports = Pick<TellPorts, "orchestrator" | "setAgentMeta" | "workspaces">;

/**
 * Add to `missing` the refusal of a start on an item an agent is on
 * already (`startRefusal`). Part of every start's validation, so it runs
 * before the start is held for a slot and again when a held one is carried
 * out.
 */
export function refuseSecondAgent(
	ports: Ports,
	links: readonly (string | undefined)[],
	missing: string[],
): void {
	const agents = openAgents(ports);
	for (const link of links) {
		const item = link === undefined ? undefined : parseGitHubItemUrl(link);
		const refusal = item === undefined ? undefined : startRefusal(agents, item);
		if (refusal !== undefined && !missing.includes(refusal))
			missing.push(refusal);
	}
}

/**
 * Whose an Agent `call` starts is, as DevHub records it (`PARENT_KEY`): the
 * main leader's when a leader (it or a fork) starts or resumes it, else the
 * starting Agent's own; nobody's when the person or a program outside does.
 * `agent list --meta parent=<id>` finds them by it, and `agent stop` and
 * `pane close` go by it (`AppModel.agentIsOf`), so nobody states it
 * (`checkGivenMeta`). A session resumed by no leader keeps whose it was.
 */
function parentFor(
	ports: Pick<Ports, "orchestrator">,
	call: TellCall,
	how: StartHow,
): AgentId | undefined {
	if (call.asker() === "leader") return ports.orchestrator.orchestratorAgentId;
	return how === "started" ? call.caller?.agentId : undefined;
}

/**
 * What every start (a new agent, an Issue's, a session gone on with) puts on
 * its agent, after its task's bind and in this order: the leader's
 * management, every pair of `meta`, then what DevHub records.
 */
export async function takeUp(
	ports: Pick<TellPorts, "manageAgent" | "setAgentMeta">,
	agentId: AgentId,
	managed: boolean,
	meta: readonly AgentMetaPair[],
	record: AgentMeta,
): Promise<void> {
	if (managed) await ports.manageAgent(agentId);
	for (const pair of meta)
		await ports.setAgentMeta(agentId, pair.key, pair.value);
	for (const [key, value] of Object.entries(record))
		await ports.setAgentMeta(agentId, key, value);
}

/** What DevHub records on an Agent `call` starts: whose it is, and who started it. */
export function startRecord(
	ports: Pick<Ports, "orchestrator">,
	call: TellCall,
	how: StartHow,
): AgentMeta {
	const parent = parentFor(ports, call, how);
	const by = startedBy(call);
	return {
		...(parent === undefined ? {} : { [PARENT_KEY]: parent }),
		...(by === undefined ? {} : { [STARTED_BY_KEY]: by }),
	};
}

/**
 * The same for one started in a pane being made (`pane split --kind agent`),
 * which has no `--managed`: the orchestrator's side starts none this way.
 */
export function paneStartRecord(
	ports: Pick<Ports, "orchestrator">,
	call: TellCall,
	how: StartHow,
): AgentMeta {
	if (call.callerIsOrchestratorSide())
		throw new Refusal(
			`${UNMANAGED_IS_THE_PERSONS}。pane ではそれを付けられないので、何も始めていません。devhub --tell agent new --managed --task <t> … で始めてください (devhub --tell help agent)。`,
		);
	return startRecord(ports, call, how);
}

/**
 * Who started it, for the board and the log (`contextWords`): settled when
 * the start is typed, since its caller's turn may be over when it is
 * carried out.
 */
function startedBy(call: TellCall): string | undefined {
	if (call.background) return call.startedBy;
	const at = call.acting;
	return at === undefined
		? undefined
		: `${call.caller?.agentId ?? "?"} ${contextWords(at.context, at)}`;
}

/**
 * Run a start of an agent for `task` (none: one whose task is found once
 * the agent is there) inside `Members.beginStart`: the agent
 * it makes is never read untasked before the start binds it.
 */
export async function starting<T>(
	ports: Ports,
	task: Task | undefined,
	start: (context: SessionContext | undefined) => Promise<T>,
): Promise<T> {
	const end = ports.orchestrator.members.beginStart(task?.id);
	try {
		// What its session is for, said by the start that makes it: the
		// one fact its launch reads (`DEVHUB_CONTEXT`), whatever else is
		// starting at the same time.
		return await start(task === undefined ? undefined : memberContext(task));
	} finally {
		end();
	}
}

/**
 * Whether a start of `task` goes through `run_background` rather than
 * running here: an open task's, from anyone but a start being carried
 * out already. Every such start goes the same way, slots free or not.
 */
export function background(call: TellCall, task: Task | undefined): boolean {
	return task !== undefined && !call.background;
}

/**
 * The start, handed to `run_background`: accepted at once, carried out
 * whole when its limit allows (`runStart`). The reply is the same
 * whether a slot was free or not: nothing outside observes the limiter.
 */
export function startInBackground(
	ports: Ports,
	call: TellCall,
	task: Task,
	command: StartCommand["command"],
	prepared?: StartCommand["prepared"],
): TellAnswer {
	const by = startedBy(call);
	ports.orchestrator.memberWords.runBackground(task.id, {
		command,
		...(prepared === undefined ? {} : { prepared }),
		...(call.caller === undefined ? {} : { caller: call.caller }),
		...(by === undefined ? {} : { startedBy: by }),
		asker: call.asker(),
	});
	const id = String(task.id);
	const mark = taskMark(task.id);
	return {
		message: `開始しました: DevHub が ${mark} の ${cardOf(command.verb)!.spelled} を実行し、エージェントは起動しだい ${mark} に付きます。${mark} は処理中です (エージェントは task show ${id} で分かります)。`,
		data: { started: true, task: task.id },
	};
}
