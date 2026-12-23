/**
 * What a command from an ssh host may do past that host.
 *
 * One rule for every verb. Which machine asks is the socket the request came
 * by (`cli/hostRoads.ts`); what it says of itself beyond that is the host's
 * word. So a caller there does on its own machine what it always could, reads
 * DevHub's boards and says things to whom it likes, and where a command acts
 * on another machine, or on DevHub itself, the person is asked once
 * (`HostConsents`). A verb is held unless its card says it only says
 * something (`VerbCard.onlySays`), so a new one is held until somebody
 * decides otherwise. A gate is its tasks': an Agent there whose task is the only
 * one changes what is its own. An order of two tasks is both's where it is taken
 * away, which can start another's work, and the later one's where it is put
 * in: what makes another's task wait changes that task.
 *
 * Two kinds decide for themselves and are not asked of here: what an Agent's
 * grants decide, and `pane` and `term`, whose service asks by the pane
 * (`PaneService.run`): `VerbCard.held`.
 */

import {
	type MachineId,
	THIS_MACHINE,
	isThisMachine,
	machineId,
	namesOfMachine,
} from "../../../model/machineId.js";
import type { AgentId } from "../../../model/ids.js";
import { machineCalled, machineName } from "../../../model/machineName.js";
import { Refusal } from "../../../model/refusal.js";
import { ALLOW_ONCE, DENY } from "../../../model/requestChoices.js";
import { cardOf, type VerbCard } from "../../../model/verbCards.js";
import type { GateTerm } from "../../../model/gateTerms.js";
import {
	ASK_TIMEOUT_MS,
	type Questions,
	WINDOW_ONLY,
	whyUnanswered,
	wordOf,
} from "../../questions/questions.js";
import type { TaskId } from "../../../model/orchestrationIds.js";
import {
	isTaskRef,
	type NodeRef,
	parseNodeRef,
	type PlanEdge,
	refId,
	refWords,
} from "../../../model/plan.js";
import type { TellCall } from "./call.js";
import type { TellCommand } from "./command.js";
import type { TellPorts } from "./ports.js";
import { edgesChange } from "./edges.js";
import { commandSubjects } from "./subjects.js";
import { boundAgentId } from "./taskAgents.js";

/** What the person is asked: a host's command, and what it reaches. */
export interface BeyondHost {
	/** The machine it came from. */
	readonly machine: MachineId;
	/** The Agent there it names itself as; undefined: none. */
	readonly agent: string | undefined;
	/** The command, as it is typed without its texts. */
	readonly command: string;
	/** What it is about, in words. */
	readonly about: string;
	/**
	 * The tasks whose plan it changes (their gates, their order, their
	 * Agents, an Agent's question put to the person): the person may let the
	 * host do that for them. Empty: it is not of that kind.
	 */
	readonly tasks: readonly TaskId[];
	readonly gone: AbortSignal | undefined;
}

/** Ask; returns when the person lets it, throws the refusal when not. */
export type AskBeyondHost = (asked: BeyondHost) => Promise<void>;

type Ports = Pick<TellPorts, "workspaces" | "orchestrator">;

/** What of `command` lies past the ssh host it came from; undefined: nothing. */
export function beyondHost(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
): BeyondHost | undefined {
	const { caller } = call;
	if (caller === undefined || isThisMachine(caller.machine)) return undefined;
	const card = cardOf(command.verb);
	// A named wrong turn (`decoy`) has no card, and answers with guidance. A
	// read of DevHub's boards is anyone's; one that is the person's own is
	// asked of them.
	if (
		card === undefined ||
		(card.class === "read" && card.by.includes("agent"))
	)
		return undefined;
	const program = runsProgram(card, command);
	const plan = planChanged(ports, card, command);
	if (card.onlySays === true && !program && plan === undefined)
		return undefined;
	const about = program ? EVERYTHING : subject(ports, call, command, plan);
	if (about === undefined) return undefined;
	return {
		machine: caller.machine,
		agent: ports
			.workspaces()
			.flatMap((workspace) => workspace.agents)
			.find((agent) => agent.id === caller.agentId)?.name,
		command: card.spelled,
		about,
		// A program run on this machine is never let with a task's plan.
		tasks: program ? [] : tasksPlanned(ports, call, card, command, plan),
		gone: caller.gone,
	};
}

const EVERYTHING = "DevHub 全体";

/** What of the plan is ended or changed, with the tasks it is about. */
interface PlanChange {
	readonly words: string;
	readonly tasks: readonly TaskId[];
}

/**
 * What `command` ends or changes of the plan as it stands: the gates it
 * names, what it takes from before or after a task (`--remove`, `task deps
 * set`), and what it makes wait. Undefined: nothing.
 */
function planChanged(
	ports: Ports,
	card: VerbCard,
	command: TellCommand,
): readonly PlanChange[] | undefined {
	const tasks = ports.orchestrator.board.taskWires();
	const after = (id: TaskId) =>
		tasks.find((one) => one.id === id)?.plan.after ?? [];
	const { add, remove } =
		command.verb === "task-after" ||
		command.verb === "task-before" ||
		command.verb === "task-deps-set"
			? edgesChange(command, after)
			: { add: [], remove: [] };
	const stands = ({ from, to }: PlanEdge) =>
		isTaskRef(to) && after(refId(to)).some((one) => one.ref === from);
	const taken = remove.filter((edge) => !isTaskRef(edge.to) || stands(edge));
	const waits: readonly { readonly on: string; readonly to: NodeRef }[] = [
		...add
			.filter((edge) => !stands(edge))
			.map(({ from, to }) => ({ on: `${refWords(from)} の`, to })),
		...(command.verb === "task-new" || command.verb === "task-gate-new"
			? (command.before ?? []).map((to) => ({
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
							words: `${refWords(from)} のあとに ${refWords(to)}`,
							tasks: [refId(from), refId(to)],
						},
					]
				: [],
		),
		// It is the one that waits that is changed. One that is not there is the
		// verb's own to refuse.
		...waits.flatMap(({ on: ahead, to }) =>
			isTaskRef(to) && tasks.some((one) => one.id === refId(to))
				? [{ words: `${ahead}あとに ${refWords(to)}`, tasks: [refId(to)] }]
				: [],
		),
	];
	const gates: readonly number[] =
		card.onlySays === true
			? [
					...taken.flatMap(({ from, to }) => [from, to]),
					...waits.map(({ to }) => to),
				]
					.filter((ref) => !isTaskRef(ref))
					.map((ref) => refId(ref))
			: commandSubjects(command).gates;
	if (orders.length === 0 && gates.length === 0) return undefined;
	return [
		...ports.orchestrator.board
			.gateWires()
			.filter((gate) => gates.includes(gate.id))
			.map((gate) => {
				const tasks = [...gate.before, ...gate.after].flatMap((text) => {
					const ref = parseNodeRef(text);
					return ref !== undefined && isTaskRef(ref) ? [refId(ref)] : [];
				});
				return {
					words: `gate=${String(gate.id)} (${tasks.map((id) => `%${String(id)}`).join("、")})`,
					tasks,
				};
			}),
		...orders,
	];
}

/** The open task `agentId` works on. */
function taskOf(
	ports: Ports,
	agentId: AgentId | undefined,
): TaskId | undefined {
	return agentId === undefined
		? undefined
		: ports.orchestrator.members.taskOf(agentId)?.id;
}

/** `BeyondHost.tasks`: those it names, those of what it changes of the plan, and those of the Agents it names. */
function tasksPlanned(
	ports: Ports,
	call: TellCall,
	card: VerbCard,
	command: TellCommand,
	plan: readonly PlanChange[] | undefined,
): readonly TaskId[] {
	if (plan === undefined && card.class !== "upkeep" && card.class !== "gate")
		return [];
	return [
		...new Set([
			...commandSubjects(command).tasks,
			...(plan ?? []).flatMap((one) => one.tasks),
			...agentsNamed(command).flatMap(
				(name) => taskOf(ports, agentCalled(call, command, name)) ?? [],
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
 * The Agent `name` is, as the verb reads it: one that names a task and one
 * Agent takes it from the task's record, where it may have stopped.
 */
function agentCalled(
	call: TellCall,
	command: TellCommand,
	name: string,
): AgentId | undefined {
	const [task] = commandSubjects(command).tasks;
	if (task === undefined || !("agent" in command)) return call.agentIdOf(name);
	try {
		return boundAgentId(call, task, name);
	} catch {
		return undefined;
	}
}

/** Whether it hands DevHub a program to run on this machine (`VerbCard.runs`). */
function runsProgram(card: VerbCard, command: TellCommand): boolean {
	const { runs } = card;
	return (
		runs !== undefined &&
		(command as { readonly [K in typeof runs]?: readonly GateTerm[] })[
			runs
		]?.some((one) => one.kind === "cmd") === true
	);
}

/** What `command` is about past the caller's machine, in words. */
function subject(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
	plan: readonly PlanChange[] | undefined,
): string | undefined {
	if (plan !== undefined) {
		const own = taskOf(ports, call.caller?.agentId);
		const others = plan.filter(
			({ tasks }) => tasks.length === 0 || tasks.some((task) => task !== own),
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
		const id = agentCalled(call, command, name);
		const home = ports
			.workspaces()
			.find((workspace) => workspace.agents.some((agent) => agent.id === id));
		if (home === undefined) {
			// Stopped, and still on its task's record; one that names nobody is
			// the verb's own to refuse.
			const kept = keptAgent(ports, command, id);
			if (kept === undefined || kept.machine === machine) continue;
			return `${on(kept.machine)}エージェント ${kept.name}`;
		}
		if (home.machine === machine) continue;
		if (reads(command) && sameTask(ports, call.caller?.agentId, id)) continue;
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

/** An Agent that has stopped, as the record of the task `command` names has it. */
function keptAgent(
	ports: Ports,
	command: TellCommand,
	id: string | undefined,
): { readonly name: string; readonly machine: MachineId } | undefined {
	const { tasks } = commandSubjects(command);
	const kept = ports.orchestrator.board
		.taskWires()
		.filter((task) => tasks.includes(task.id))
		.flatMap((task) => task.agents)
		.find((agent) => agent.agentId === id);
	return (
		kept && {
			name: kept.name,
			machine: machineId(kept.machine ?? THIS_MACHINE),
		}
	);
}

function reads(command: TellCommand): boolean {
	return cardOf(command.verb)?.class === "transcript";
}

/** Whether both work on one open task: its members read each other. */
function sameTask(
	ports: Ports,
	one: AgentId | undefined,
	other: AgentId | undefined,
): boolean {
	const task = taskOf(ports, one);
	return task !== undefined && task === taskOf(ports, other);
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
 * The person's answers, by the host: once; for the plan of the tasks asked
 * about; or for everything from it. The last two hold until DevHub quits.
 * Nothing is kept past that: a host is let in again by the
 * person, not by a file.
 */
export class HostConsents {
	readonly #let = new Set<string>();

	constructor(private readonly questions: Pick<Questions, "put">) {}

	readonly ask: AskBeyondHost = async (asked) => {
		const plans = asked.tasks.map(
			(task) => `${asked.machine}\t%${String(task)}`,
		);
		if (
			this.#let.has(asked.machine) ||
			(plans.length > 0 && plans.every((plan) => this.#let.has(plan)))
		)
			return;
		const host = machineName(namesOfMachine(machineId(asked.machine)));
		const who =
			asked.agent === undefined
				? `${host} のプログラム`
				: `${host} のエージェント ${asked.agent}`;
		const answer = await this.questions.put({
			who,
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
								label: `DevHub を終了するまで、${host} からの ${asked.tasks.map((task) => `%${String(task)}`).join("、")} のゲート・順序・担当の変更、メンバーの質問をマスターに上げることを許可`,
							},
						]),
				{
					word: "host",
					label: `DevHub を終了するまで、${host} からの操作をすべて許可`,
				},
				{ word: "deny", label: DENY.label, refuses: true },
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
			answer.kind === "unanswered"
				? `${whyUnanswered(answer)}ので、何もしていません (${act})。${host} からその外へ及ぶ操作は、DevHub のウインドウでマスターに確かめます。断られたのではありません。会話の中でマスターに、これをしてよいか聞き、答えてもらえるときにもう一度実行してください。`
				: `マスターは許しませんでした (${act})。${host} からその外へ及ぶ操作は、マスターが許したときだけできます。${host} の中のことは、これまでどおりできます。繰り返し聞かず、会話の中でマスターに聞いてください。`,
		);
	};
}
