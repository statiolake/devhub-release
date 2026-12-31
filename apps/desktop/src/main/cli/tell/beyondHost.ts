/**
 * What a command from an ssh host may do past that host (`docs/remote-ssh.md`,
 * "What a host asks past itself is asked of the person").
 *
 * Which machine asks is the socket the request came by (`cli/hostRoads.ts`);
 * what it says of itself beyond that is the host's word. A verb is held unless
 * its card says otherwise (`VerbCard.onlySays`).
 *
 * A gate is its tasks'. An order of two tasks is both's where it is taken away,
 * which can start another's work, and the later one's where it is put in.
 *
 * What an Agent's grants decide, and `pane` and `term`, whose service asks by
 * the pane, is not asked of here (`VerbCard.held`).
 */

import type { TypedNode } from "../../../model/tellArguments.js";
import type { Task } from "../../../model/tasks.js";
import { machineRanOn } from "../../../model/taskAgents.js";
import { workspaceHolding } from "../../../model/workspaceHolding.js";
import type { AgentId, GateId, TaskId } from "../../../model/ids.js";
import { gateMark, taskMark } from "../../../model/orchestrationNumbers.js";
import { openAgent } from "./agents.js";
import {
	type MachineId,
	isThisMachine,
	namesOfMachine,
} from "../../../model/machineId.js";
import { machineCalled, machineName } from "../../../model/machineName.js";
import { Refusal } from "../../../model/refusal.js";
import { ALLOW_ONCE } from "../../../model/requestChoices.js";
import {
	cardOf,
	type VerbCard,
	readsConversation,
	isUpkeep,
} from "../../../model/verbCards.js";
import {
	ASK_TIMEOUT_MS,
	type Questions,
	WINDOW_ONLY,
	notLet,
	wordOf,
	DENY_ROW,
} from "../../questions/questions.js";
import {
	gateRef,
	isTaskRef,
	isGateRef,
	type NodeRef,
	type PlanEdge,
	taskRef,
	nodeKey,
} from "../../../model/plan.js";
import type { TellCall } from "./call.js";
import type { TellCommand } from "./command.js";
import type { TellPorts } from "./ports.js";
import { edgesChange, setsEdges } from "./edges.js";
import { subjectsOf, typedSubjects } from "./subjects.js";
import { boundAgentId } from "./taskAgents.js";

export interface BeyondHost {
	readonly machine: MachineId;
	/** The Agent there it names itself as. */
	readonly agent: string | undefined;
	/** As it is typed, without its texts. */
	readonly command: string;
	readonly about: string;
	/**
	 * The tasks whose plan it changes (their gates, their order, their Agents, an
	 * Agent's question put to the person): the person may let the host do that for
	 * them. Empty: it is not of that kind.
	 */
	readonly tasks: readonly Pick<Task, "id" | "number">[];
	readonly gone: AbortSignal | undefined;
}

export type AskBeyondHost = (asked: BeyondHost) => Promise<void>;

type Ports = Pick<TellPorts, "workspaces" | "orchestrator" | "taskStore">;

/** What of `command` lies past the ssh host it came from. */
export function beyondHost(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
): BeyondHost | undefined {
	const { caller } = call;
	if (caller === undefined || isThisMachine(caller.machine)) return undefined;
	const card = cardOf(command.verb);
	// A named wrong turn (`decoy`) has no card, and answers with guidance. A read
	// of DevHub's boards is anyone's; one that is the person's own is asked of
	// them.
	if (
		card === undefined ||
		(card.class === "read" && card.by.includes("agent"))
	)
		return undefined;
	const plan = planChanged(ports, call, card, command);
	if (card.onlySays === true && plan === undefined) return undefined;
	const about = subject(ports, call, command, plan);
	if (about === undefined) return undefined;
	return {
		machine: caller.machine,
		agent: openAgent(ports, caller.agentId)?.name,
		command: card.spelled,
		about,
		tasks: tasksPlanned(ports, call, card, command, plan).flatMap(
			(id) => ports.taskStore.task(id) ?? [],
		),
		gone: caller.asker?.gone,
	};
}

const EVERYTHING = "DevHub 全体";

/** With the tasks it is about. */
interface PlanChange {
	readonly words: string;
	readonly tasks: readonly TaskId[];
}

/**
 * What `command` ends or changes of the plan as it stands: the gates it names,
 * what it takes from before or after a task, and what it makes wait.
 */
function planChanged(
	ports: Ports,
	call: TellCall,
	card: VerbCard,
	command: TellCommand,
): readonly PlanChange[] | undefined {
	const now = ports.orchestrator.tasks.plan();
	const node = (typed: TypedNode) => call.node(typed);
	const after = (ref: NodeRef) => now.preds(ref);
	const { add, remove } = setsEdges(command)
		? edgesChange(command, { node, after })
		: { add: [], remove: [] };
	const stands = ({ from, to }: PlanEdge) =>
		isTaskRef(to) && after(to).some((one) => nodeKey(one) === nodeKey(from));
	const taken = remove.filter((edge) => !isTaskRef(edge.to) || stands(edge));
	const waits: readonly { readonly on: string; readonly to: NodeRef }[] = [
		...add
			.filter((edge) => !stands(edge))
			.map(({ from, to }) => ({ on: `${now.mark(from)} の`, to })),
		...(command.verb === "task-new" || command.verb === "task-gate-new"
			? (command.before ?? []).map(node).map((to) => ({
					on: command.verb === "task-new" ? "新しいタスクの" : "新しいゲートの",
					to,
				}))
			: []),
	];
	const orders: readonly PlanChange[] = [
		...taken.flatMap(({ from, to }) =>
			isTaskRef(from) && isTaskRef(to)
				? [
						{
							words: now.edgeWords({ from, to }),
							tasks: [from.id, to.id],
						},
					]
				: [],
		),
		// It is the one that waits that is changed. One that is not there is the
		// verb's own to refuse.
		...waits.flatMap(({ on: ahead, to }) =>
			isTaskRef(to) && ports.taskStore.task(to.id) !== undefined
				? [{ words: `${ahead}あとに ${now.mark(to)}`, tasks: [to.id] }]
				: [],
		),
	];
	const gateIds: readonly GateId[] =
		card.onlySays === true
			? [
					...taken.flatMap(({ from, to }) => [from, to]),
					...waits.map(({ to }) => to),
				]
					.filter(isGateRef)
					.map((ref) => ref.id)
			: subjectsOf(ports, command).gates;
	if (
		orders.length === 0 &&
		gateIds.length === 0 &&
		typedSubjects(command).gates.length === 0
	)
		return undefined;
	return [
		...ports.orchestrator.gates
			.all()
			.filter((gate) => gateIds.includes(gate.id))
			.map((gate) => {
				const ref = gateRef(gate.id);
				const taskIds = [...now.succs(ref), ...now.preds(ref)]
					.filter(isTaskRef)
					.map((one) => one.id);
				return {
					words: `${gateMark(gate.number)} (${taskIds.map((id) => now.mark(taskRef(id))).join("、")})`,
					tasks: taskIds,
				};
			}),
		...orders,
	];
}

function taskOf(
	ports: Ports,
	agentId: AgentId | undefined,
): TaskId | undefined {
	return agentId === undefined
		? undefined
		: ports.orchestrator.members.taskOf(agentId)?.id;
}

function tasksPlanned(
	ports: Ports,
	call: TellCall,
	card: VerbCard,
	command: TellCommand,
	plan: readonly PlanChange[] | undefined,
): readonly TaskId[] {
	if (plan === undefined && !isUpkeep(card)) return [];
	return [
		...new Set([
			...subjectsOf(ports, command).tasks,
			...(plan ?? []).flatMap((one) => one.tasks),
			...agentsNamed(command).flatMap(
				(name) => taskOf(ports, agentCalled(ports, call, command, name)) ?? [],
			),
		]),
	];
}

function agentsNamed(command: TellCommand): readonly string[] {
	const { agent, agents = [] } = command as {
		readonly agent?: string;
		readonly agents?: readonly string[];
	};
	return agent === undefined ? agents : [agent, ...agents];
}

/**
 * As the verb reads `name`: one that names a task and one Agent takes it from
 * the task's record, where it may have stopped.
 */
function agentCalled(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
	name: string,
): AgentId | undefined {
	const [task] = subjectsOf(ports, command).tasks.map((id) =>
		ports.taskStore.task(id),
	);
	if (task === undefined || !("agent" in command)) return call.agentIdOf(name);
	try {
		return boundAgentId(ports, call, task, name);
	} catch {
		return undefined;
	}
}

function subject(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
	plan: readonly PlanChange[] | undefined,
): string | undefined {
	if (plan !== undefined) {
		const own = taskOf(ports, call.caller?.agentId);
		const others = plan.filter(
			({ tasks }) =>
				tasks.length === 0 || tasks.some((taskId) => taskId !== own),
		);
		// A gate that is not there is the verb's own to refuse.
		return others.length === 0
			? undefined
			: others.map((one) => one.words).join("、");
	}
	const named = command as { readonly workspace?: string };
	// `workspace open` takes an open Workspace's id too, for a worktree of it.
	const place =
		command.verb === "workspace-open" ? command.typed : named.workspace;
	const machine = call.callerMachine();
	const agents = agentsNamed(command);
	for (const name of agents) {
		const id = agentCalled(ports, call, command, name);
		const home = workspaceHolding(ports.workspaces(), id);
		if (home === undefined) {
			// Stopped, and still on its task's record; one that names nobody is the
			// verb's own to refuse.
			const kept = keptAgent(ports, command, id);
			if (kept === undefined || kept.machine === machine) continue;
			return `${on(kept.machine)}エージェント ${kept.name}`;
		}
		if (home.machine === machine) continue;
		if (
			readsConversation(command.verb) &&
			sameTask(ports, call.caller?.agentId, id)
		)
			continue;
		return `${on(home.machine)}エージェント ${home.agents.find((agent) => agent.id === id)!.name}`;
	}
	if (command.verb === "agent-resume") {
		// `%T` and a task's Agent go on where the task has it, whatever clone
		// `--workspace` names.
		const target = ports.orchestrator.tasks.resumeTarget(command.session);
		const at = target?.agent.machine ?? machine;
		if (target !== undefined && at !== machine)
			return `${on(at)}エージェント ${target.agent.name}`;
	}
	if (place !== undefined) {
		const home = openWorkspace(call, place);
		// A folder no Workspace has open is read on the caller's machine.
		if (home !== undefined && home.machine !== machine)
			return `${on(home.machine)}ワークスペース ${home.name}`;
	}
	if (agents.length > 0 || place !== undefined) return undefined;
	return cardOf(command.verb)?.here === true ? undefined : EVERYTHING;
}

function keptAgent(
	ports: Ports,
	command: TellCommand,
	id: AgentId | undefined,
): { readonly name: string; readonly machine: MachineId } | undefined {
	const { tasks } = subjectsOf(ports, command);
	const kept = ports.taskStore
		.tasks()
		.filter((task) => tasks.includes(task.id))
		.flatMap((task) => ports.orchestrator.members.agentsOf(task))
		.find((agent) => agent.id === id);
	return (
		kept && {
			name: kept.name,
			machine: machineRanOn(kept.record),
		}
	);
}

/** A task's members read each other. */
function sameTask(
	ports: Ports,
	one: AgentId | undefined,
	other: AgentId | undefined,
): boolean {
	const taskId = taskOf(ports, one);
	return taskId !== undefined && taskId === taskOf(ports, other);
}

function openWorkspace(call: TellCall, name: string) {
	try {
		return call.workspace(name);
	} catch {
		return undefined;
	}
}

function on(machine: MachineId): string {
	return machineCalled(namesOfMachine(machine), "の");
}

/**
 * The person's answers, by the host. Nothing is kept past DevHub's quitting: a
 * host is let in again by the person, not by a file.
 */
export class HostConsents {
	readonly #let = new Set<string>();

	constructor(private readonly questions: Pick<Questions, "put">) {}

	readonly ask: AskBeyondHost = async (asked) => {
		const plans = asked.tasks.map((task) => `${asked.machine}\t${task.id}`);
		if (
			this.#let.has(asked.machine) ||
			(plans.length > 0 && plans.every((plan) => this.#let.has(plan)))
		)
			return;
		const host = machineName(namesOfMachine(asked.machine));
		const who =
			asked.agent === undefined
				? `${host} のプログラム`
				: `${host} のエージェント ${asked.agent}`;
		const answer = await this.questions.put({
			who: { kind: "named", name: who },
			act: undefined,
			what: `${asked.command} (${asked.about})`,
			title: `${host} からの操作の確認`,
			question: `${who}: ${asked.command}\n${asked.about} への操作です。${host} の外のことなので、確かめています`,
			rows: [
				{ word: "once", label: ALLOW_ONCE.label },
				...(plans.length === 0
					? []
					: [
							{
								word: "tasks",
								label: `DevHub を終了するまで、${host} からの ${asked.tasks.map((task) => taskMark(task.number)).join("、")} のゲート・順序・担当の変更、メンバーの質問をマスターに上げることを許可`,
							},
						]),
				{
					word: "host",
					label: `DevHub を終了するまで、${host} からの操作をすべて許可`,
				},
				DENY_ROW,
			],
			cliRefusal: WINDOW_ONLY,
			timeoutMs: ASK_TIMEOUT_MS,
			...(asked.gone === undefined ? {} : { gone: asked.gone }),
		}).answer;
		const word = wordOf(answer);
		if (word === "host") this.#let.add(asked.machine);
		if (word === "tasks") for (const plan of plans) this.#let.add(plan);
		if (word === "once" || word === "tasks" || word === "host") return;
		const act = `${asked.command}: ${asked.about}`;
		throw new Refusal(
			notLet(answer, act, {
				asked: `${host} からその外へ及ぶ操作は、DevHub のウインドウでマスターに確かめます。`,
				limits: `${host} からその外へ及ぶ操作は、マスターが許したときだけできます。${host} の中のことは、これまでどおりできます。`,
			}),
		);
	};
}
