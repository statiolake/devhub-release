/**
 * What the starts of an Agent share: `agent new`, `issue assign`, `agent
 * resume`, and a pane's (`pane split --kind agent`).
 */

import { cardOf } from "../../../model/verbCards.js";
import type { AgentId } from "../../../model/ids.js";
import { taskMark } from "../../../model/orchestrationNumbers.js";
import { openAgents } from "./agents.js";
import type { TellPorts, TellAnswer } from "./ports.js";
import { type StartCommand, TellCall } from "./call.js";
import type { TellCaller } from "./caller.js";
import { STARTED_BY_KEY, UNMANAGED_IS_THE_PERSONS } from "./words/agent.js";
import { waitingWords } from "./words/task.js";
import {
	contextWords,
	type SessionContext,
	memberContext,
} from "../../orchestrator/sessionContext.js";
import type { Task } from "../../../model/tasks.js";
import { parseGitHubItemUrl } from "../../../model/github.js";
import { PARENT_KEY } from "../../../model/ownSessions.js";
import type { AgentMeta, AgentMetaPair } from "../../../model/agentMeta.js";
import { failureText, reasonOf } from "../../../model/failure.js";
import { Refusal } from "../../../model/refusal.js";
import { startRefusal } from "../../orchestrator/invariant.js";
import type { StartHow } from "../../pane/paneCall.js";

type Ports = Pick<TellPorts, "orchestrator" | "setAgentMeta" | "workspaces">;

/** Run before a start is held for a slot, and again when it is carried out. */
export function refuseSecondAgent(
	ports: Pick<TellPorts, "taskStore" | "workspaces">,
	links: readonly (string | undefined)[],
	missing: string[],
): void {
	const agents = openAgents(ports);
	for (const link of links) {
		const item = link === undefined ? undefined : parseGitHubItemUrl(link);
		const refusal =
			item === undefined
				? undefined
				: startRefusal(agents, ports.taskStore.presentItem(item));
		if (refusal !== undefined && !missing.includes(refusal))
			missing.push(refusal);
	}
}

/**
 * Whose an Agent `call` starts is, as DevHub records it (`PARENT_KEY`): the
 * main leader's when a leader (it or a fork) starts or resumes it, else the
 * starting Agent's own; nobody's when the person or a program outside does. A
 * session resumed by no leader keeps whose it was.
 */
function parentFor(
	ports: Pick<Ports, "orchestrator">,
	call: TellCall,
	how: StartHow,
): AgentId | undefined {
	if (call.asker() === "leader") return ports.orchestrator.orchestratorAgentId;
	return how === "started" ? call.caller?.agentId : undefined;
}

/** What every start puts on its agent, after its task's bind. */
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

export async function putOn(
	ports: Pick<TellPorts, "manageAgent" | "orchestrator" | "setAgentMeta">,
	call: TellCall,
	bind: BindStarted,
	agentId: AgentId,
	task: Task | undefined,
	{
		managed,
		meta = [],
	}: {
		readonly managed: boolean;
		readonly meta: readonly AgentMetaPair[] | undefined;
	},
): Promise<Task | undefined> {
	const bound =
		task &&
		(await bind(agentId, () =>
			ports.orchestrator.tasks.bindTask(task.id, agentId),
		));
	await takeUp(
		ports,
		agentId,
		managed,
		meta,
		startRecord(ports, call, "started"),
	);
	return bound;
}

/** What DevHub records on an Agent `call` starts: whose it is, and who started it. */
export function startRecord(
	ports: Pick<Ports, "orchestrator">,
	call: TellCall,
	how: StartHow,
): AgentMeta {
	const parentId = parentFor(ports, call, how);
	const by = startedBy(ports, call);
	return {
		...(parentId === undefined ? {} : { [PARENT_KEY]: parentId }),
		...(by === undefined ? {} : { [STARTED_BY_KEY]: by }),
	};
}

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
 * Settled when the start is typed: its caller's turn may be over when it is
 * carried out.
 */
function startedBy(
	ports: Pick<Ports, "orchestrator">,
	call: TellCall,
): string | undefined {
	if (call.background) return call.startedBy;
	const at = call.acting;
	return at === undefined
		? undefined
		: `${call.caller?.agentId ?? "?"} ${contextWords(at.context, ports.orchestrator.marks, at)}`;
}

/**
 * Puts the agent a start made on its task, by `onto`; closed again, saying why,
 * where the task is over or has its member by then.
 */
type BindStarted = <B>(agentId: AgentId, onto: () => B) => Promise<B>;

/**
 * Run a start of an agent for `task` (none: one whose task is found once the
 * agent is there) inside `Members.beginStart`.
 */
export async function starting<T>(
	ports: Pick<TellPorts, "closeAgent" | "orchestrator" | "workspaces">,
	task: Task | undefined,
	start: (context: SessionContext | undefined, bind: BindStarted) => Promise<T>,
): Promise<T> {
	const before = new Set(openAgents(ports).map((one) => one.id));
	const bind: BindStarted = async (agentId, onto) => {
		try {
			return onto();
		} catch (failure: unknown) {
			const why = reasonOf(failure);
			if (before.has(agentId)) throw failure;
			const left = await ports.closeAgent(agentId).then(
				() => "始めたエージェントは閉じました。",
				(error: unknown) =>
					`始めたエージェント ${agentId} は閉じられず、残っています (${failureText(error)})。agent stop で止めてください。`,
			);
			throw new Refusal(`${why.message} ${left}`, `${why.shown} ${left}`);
		}
	};
	const end = ports.orchestrator.members.beginStart(task?.id);
	try {
		return await start(
			task === undefined ? undefined : memberContext(task),
			bind,
		);
	} finally {
		end();
	}
}

/**
 * Whether a start of `task` goes through `run_background`: every one does,
 * slots free or not, but the one being carried out already.
 */
export function background(call: TellCall, task: Task | undefined): boolean {
	return task !== undefined && !call.background;
}

/**
 * Said with the answer to a start as it is typed, not again when it is carried
 * out.
 */
export function waitSaid(
	ports: Ports,
	call: TellCall,
	task: Task | undefined,
): string {
	return task !== undefined && background(call, task)
		? waitingWords(ports.orchestrator.tasks.plan(), task)
		: "";
}

function answered({ asker: _asker, ...caller }: TellCaller): TellCaller {
	return caller;
}

/** `docs/orchestrator.md`, "Concurrency: `run_background`": one reply. */
export function startInBackground(
	ports: Ports,
	call: TellCall,
	task: Task,
	command: StartCommand["command"],
	prepared?: StartCommand["prepared"],
): TellAnswer {
	const by = startedBy(ports, call);
	ports.orchestrator.memberWords.runBackground(task.id, {
		command,
		...(prepared === undefined ? {} : { prepared }),
		...(call.caller === undefined ? {} : { caller: answered(call.caller) }),
		...(by === undefined ? {} : { startedBy: by }),
		asker: call.asker(),
	});
	const id = String(task.number);
	const mark = taskMark(task.number);
	return {
		message: `開始しました: DevHub が ${mark} の ${cardOf(command.verb)!.spelled} を実行し、エージェントは起動しだい ${mark} に付きます。${mark} は処理中です (エージェントは task show ${id} で分かります)。`,
		data: { started: true, task: task.id },
	};
}
