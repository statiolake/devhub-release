/**
 * `task`: the tasks, the plan they are in and its gates, their links and Agents,
 * and how one ends.
 */

import type { TypedNode } from "../../../../model/tellArguments.js";
import { MEMBER_ROLE } from "../../../orchestrator/sessionContext.js";
import {
	expectationOf,
	type NodeRef,
	type PlanEdge,
} from "../../../../model/plan.js";
import { checkPullUrl, type Task } from "../../../../model/tasks.js";
import {
	CLOSES_UNASKED,
	DONE_CLOSES,
} from "../../../../model/escalationKinds.js";
import { openEscalations } from "../../../../ipc/boardReading.js";
import {
	type TaskTold,
	type TaskWire,
} from "../../../../ipc/orchestratorBoard.js";
import {
	cardOf,
	GONE_WITH_THE_TASK,
	CLOSES_AT_ONCE,
	BRANCH_STAYS,
} from "../../../../model/verbCards.js";
import { closedKept } from "../../../../model/archive.js";
import type { TaskId } from "../../../../model/ids.js";
import {
	gateMark,
	taskMark,
	type TaskNumber,
	taskTag,
} from "../../../../model/orchestrationNumbers.js";
import { isCardOf } from "../../../../model/cardTree.js";
import { checkMarkdown } from "../../../../model/escalationChecks.js";
import {
	planLines,
	gateLine,
	metAtOnce,
	planText,
	countsWords,
	NO_OPEN_TASKS,
} from "../words/plan.js";
import { escalationTold } from "../../../orchestrator/boardWire.js";
import { escalationTag } from "../../../../model/raised.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import type { VerbTable, TellCall } from "../call.js";
import {
	taskLine,
	cardTreeWords,
	agentsLine,
	CLEANUP_SCOPE,
	cleanupWords,
	taskDetailLines,
} from "../words/task.js";
import { edgesChange, type EdgesPlace, tasksOfSets } from "../edges.js";
import { idsOf } from "../subjects.js";
import { whenWords } from "../words/time.js";
import {
	type GitHubItem,
	gitHubItemUrl,
	parseGitHubItemUrl,
} from "../../../../model/github.js";
import { Refusal } from "../../../../model/refusal.js";
import { checkedLinks } from "./link.js";
import {
	attachedWords,
	escalationLines,
	editableUntilThen,
	OUT_AT_TURNS_END,
} from "../words/escalation.js";
import type { TellCommand, TaskOrderVerb, TypedPlace } from "../command.js";
import {
	type PriorityPlace,
	priorityWords,
} from "../../../../model/priority.js";
import {
	type Satisfier,
	parseSatisfier,
	type GateTerm,
} from "../../../../model/gateTerms.js";
import { closedAnswer } from "../words/closed.js";
import { pastTroubleLine, troubleLines } from "../words/trouble.js";
import { boundAgentOf, boundAgentId } from "../taskAgents.js";
import { permitOverAgent } from "../othersAgents.js";
import { attachedFiles, reportOf } from "./escalation.js";
import { gateReconsiderWords } from "../gateReconsider.js";
import type { TellCaller } from "../caller.js";
import type { CardRead } from "../../../orchestrator/cardReads.js";

type Ports = Pick<
	TellPorts,
	| "orchestrator"
	| "panes"
	| "sessionAgent"
	| "pathKind"
	| "workspaces"
	| "taskStore"
	| "escalationFolders"
>;

const itemsAt = (url: string): readonly GitHubItem[] => {
	const item = parseGitHubItemUrl(url);
	return item === undefined ? [] : [item];
};

const withAgents = (task: TaskTold) => ({
	message: `${taskLine(task)}\nagents: ${agentsLine(task)}`,
	data: task,
});

export function taskVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<
	| "task-new"
	| "task-edit"
	| "task-deadline"
	| "task-after"
	| "task-before"
	| "task-deps-set"
	| "task-plan"
	| "task-gate-new"
	| "task-gate-pass"
	| "task-priority"
	| "task-gate-wait"
	| "task-gate-edit"
	| "task-gate-remove"
	| "task-link"
	| "task-unlink"
	| "task-bind"
	| "task-unbind"
	| "task-done"
	| "task-drop"
	| "task-cleanup"
	| "task-show"
	| "task-workflow-enter"
	| "task-list"
> {
	const placed = (
		command: Extract<TellCommand, { verb: TaskOrderVerb }>,
		call: TellCall,
	): TellAnswer => {
		ports.taskStore.editEdges(edgesChange(command, placeIn(call)), clock.now());
		return stands(said(call.task(command.id)));
	};
	const linesOf = (task: TaskWire): readonly string[] => [
		taskLine(task),
		...planLines(task, clock.now()),
	];
	const stands = (task: TaskWire): TellAnswer => ({
		message: linesOf(task).join("\n"),
		data: task,
	});
	const withCards = (task: TaskWire): TellAnswer => ({
		message: `${taskLine(task)}${cardTreeWords(task)}`,
		data: task,
	});
	const placeIn = (call: TellCall): EdgesPlace => {
		const plan = ports.orchestrator.tasks.plan();
		return {
			node: (typed) => call.node(typed),
			after: (ref) => plan.preds(ref),
		};
	};
	const said = (task: Task) => ports.orchestrator.board.taskWire(task);
	return {
		"task-new": (command, call) => newTask(ports, clock, call, command),
		"task-edit": (command, call) => editTask(ports, clock, call, command),
		"task-deadline": (command, call) =>
			stands(
				said(
					ports.taskStore.setDeadline(
						call.task(command.id).id,
						command.at,
						clock.now(),
					),
				),
			),
		"task-after": placed,
		"task-before": placed,
		"task-deps-set": (command, call) => {
			const { add, remove } = edgesChange(command, placeIn(call));
			ports.taskStore.editEdges({ add, remove }, clock.now());
			const plan = ports.orchestrator.tasks.plan();
			const words = (edges: readonly PlanEdge[]) =>
				edges.map((edge) => plan.edgeWords(edge));
			const tasks = command.sets.map((one) => said(call.task(one.id)));
			return {
				message: [
					add.length === 0 && remove.length === 0
						? "依存はすでにそのとおりなので、何も変えていません。"
						: `依存を 1 つの変更として設定しました: ${[
								...words(add).map((one) => `+ ${one}`),
								...words(remove).map((one) => `- ${one}`),
							].join(", ")}。`,
					...tasks.flatMap(linesOf),
				].join("\n"),
				data: tasks,
			};
		},
		"task-plan": () => planAnswer(ports, clock),
		"task-gate-new": (command, call) => {
			const expect = expectationOf(command);
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.newGate({
					conditions: command.until,
					by:
						command.by === undefined ? undefined : satisfier(call, command.by),
					before: nodesOf(call, command.before),
					...(command.after === undefined
						? {}
						: { after: nodesOf(call, command.after) }),
					...(command.note === undefined ? {} : { note: command.note }),
					...(expect === undefined ? {} : { expect }),
				}),
			);
			// Made on an item already closed.
			const met = ports.orchestrator.gates.gateMetHow(gate.id);
			if (met !== undefined) return metAtOnce("作りました", gate, met);
			return { message: `作りました: ${gateLine(gate)}`, data: gate };
		},
		"task-gate-pass": (command, call) => {
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.passGate(
					call.gate(command.id).id,
					command.note,
				),
			);
			return { message: `満たされました: ${gateLine(gate)}`, data: gate };
		},
		"task-priority": (command, call) => {
			const order = command.order.map((number) => call.task(number).id);
			ports.orchestrator.tasks.setPriorityOrder(order);
			return {
				message: `優先度順: ${command.order.map(taskMark).join(" → ")}。`,
				data: { order, run: ports.orchestrator.board.planRun() },
			};
		},
		"task-gate-wait": (command, call) => {
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.waitGate(
					call.gate(command.id).id,
					command.note,
				),
			);
			return {
				message: `確かめましたが、まだ満たされていません: ${gateLine(gate)}。${gate.check?.nextAt === undefined ? "" : `次の確認は ${whenWords(gate.check.nextAt, clock.now())} です。`}`,
				data: gate,
			};
		},
		"task-gate-edit": (command, call) => {
			const expect = expectationOf(command);
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.editGate(call.gate(command.id).id, {
					...(command.until === undefined ? {} : { until: command.until }),
					...(command.by === undefined
						? {}
						: { by: satisfier(call, command.by) }),
					...(command.note === undefined ? {} : { note: command.note }),
					...(expect === undefined ? {} : { expect }),
				}),
			);
			const met =
				command.until === undefined
					? undefined
					: ports.orchestrator.gates.gateMetHow(gate.id);
			if (met !== undefined) return metAtOnce("直しました", gate, met);
			return { message: gateLine(gate), data: gate };
		},
		"task-gate-remove": (command, call) => {
			ports.orchestrator.gates.removeGate(call.gate(command.id).id);
			return {
				message: `${gateMark(command.id)} とその辺を外しました。`,
				data: { id: command.id },
			};
		},
		"task-link": (command, call) => {
			const task = call.task(command.id);
			const item = ports.taskStore.presentItem(
				parseGitHubItemUrl(command.url) ?? checkPullUrl(command.url),
			);
			if (item.kind === "issue") {
				if (isCardOf(task, item)) {
					const same = said(task);
					return {
						message: `${taskLine(same)}\n${gitHubItemUrl(item)} は作られたときから ${taskMark(command.id)} の Issue なので、何も変えていません。${cardTreeWords(same)}`,
						data: same,
					};
				}
				throw new Refusal(
					ports.orchestrator.decoys.chosen("second_issue", call.role(), {
						TASK: String(command.id),
						ISSUE: gitHubItemUrl(item),
					}),
				);
			}
			return withCards(
				said(ports.taskStore.linkPull(task.id, item, clock.now())),
			);
		},
		"task-unlink": (command, call) =>
			withCards(
				said(
					ports.orchestrator.tasks.unlinkPull(
						call.task(command.id).id,
						checkPullUrl(command.url),
					),
				),
			),
		"task-bind": async (command, call) => {
			const agent = call.agent(command.agent);
			// A task's close and drop end its agents.
			await permitOverAgent(
				ports,
				call,
				agent,
				(names) =>
					`エージェント${names}を ${taskMark(command.id)} に付ける (タスクを閉じるか外すと、一緒に終わる)`,
			);
			const task = said(
				ports.orchestrator.tasks.bindTask(call.task(command.id).id, agent.id),
			);
			return withAgents(task);
		},
		"task-unbind": (command, call) => {
			const on = call.task(command.id);
			const id = boundAgentOf(ports, on, command.agent);
			const task = said(ports.taskStore.unbind(on.id, id, clock.now()));
			return withAgents(task);
		},
		"task-done": async (command, call) => {
			checkMarkdown(command.body);
			const { links, dropped } = await checkedLinks(
				ports,
				call,
				command.links,
				command.body,
			);
			const attachments = attachedFiles(command.attachments);
			const context = call.sessionContext();
			const ending = call.task(command.id);
			const done = await ports.orchestrator.endings.finishTask(ending.id, {
				...(command.title === undefined ? {} : { title: command.title }),
				...reportOf(ports, call, command, ending, links, attachments),
				...(context?.role === MEMBER_ROLE && call.caller?.agentId !== undefined
					? { agentId: call.caller.agentId }
					: {}),
				...(command.agent === undefined
					? {}
					: { contact: boundAgentId(ports, call, ending, command.agent) }),
			});
			if (done.kind === "already")
				return {
					message:
						done.already === "done"
							? `${taskMark(command.id)} はすでに完了しています。何もしていません。`
							: `${taskMark(command.id)} はいま後片付けの途中です。終われば閉じます。何もしなくてかまいません。`,
					data: null,
				};
			if (done.kind === "closed") {
				const { closed } = done;
				return {
					message:
						done.unconfirmed === undefined
							? `${taskTag(closed)}を閉じました (${CLOSES_AT_ONCE}: マスターの作業項目ではない)。${CLEANUP_SCOPE}`
							: `${taskTag(closed)}を閉じました (ワークフローの状態 (${done.unconfirmed.state}) が done = "${done.unconfirmed.done}" なので、${CLOSES_UNASKED})。${CLEANUP_SCOPE}`,
					data: closedKept(closed),
				};
			}
			return {
				message: `完了を報告しました: ${escalationTag(done.escalation)}が ${taskMark(command.id)} の完了の下書きです。${OUT_AT_TURNS_END} マスターのボードに出ます (${DONE_CLOSES}。${GONE_WITH_THE_TASK})。${editableUntilThen(done.escalation.number)}コミットしていない・push していない変更を残さないでください。${attachedWords(attachments)}${done.note === undefined ? "" : `\n${done.note} 完了の報告の先頭にこれを書いて、マスターに上げます。工程を進める作業が残っているなら、続けてください。`}${dropped.length === 0 ? "" : `\n${dropped.join("\n")}`}`,
				data: escalationTold(done.escalation),
			};
		},
		"task-drop": async (command, call) => {
			const { board } = ports.orchestrator;
			const task = call.task(command.id);
			const line = taskLine(board.taskRef(task));
			const dropped = await ports.orchestrator.endings.dropTask(task.id);
			return {
				message: `${line} を外しました (完了ではなく、マスターには何も伝えていません)。${cleanupWords(dropped.steps)}`,
				data: dropped.steps === undefined ? null : { steps: dropped.steps },
			};
		},
		"task-cleanup": async (command, call) => {
			const { board } = ports.orchestrator;
			const task = call.task(command.id);
			const line = taskLine(board.taskRef(task));
			const what = await ports.orchestrator.endings.cleanupTask(
				task.id,
				command.discard,
			);
			return {
				message: `${line} を${what === "完了" ? "閉じました" : "外しました"}。${command.discard ? `残っていた変更は捨てました (${BRANCH_STAYS})。` : ""}${CLEANUP_SCOPE}`,
				data: null,
			};
		},
		"task-show": (command, call) => showTask(ports, clock, call, command.id),
		"task-workflow-enter": async (command, call) => {
			const state = await ports.orchestrator.moves.enterWorkflow(
				call.task(command.id).id,
				command.state,
				command.project,
			);
			return { message: `${taskMark(command.id)}: ${state}`, data: { state } };
		},
		"task-list": () => listTasks(ports),
	};
}

async function newTask(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	command: Extract<TellCommand, { verb: "task-new" }>,
): Promise<TellAnswer> {
	const task = ports.orchestrator.tasks.askedTask(
		{
			title: command.title,
			...(command.issue === undefined ? {} : { issue: command.issue }),
			...(command.after === undefined
				? {}
				: { after: nodesOf(call, command.after) }),
			...(command.before === undefined
				? {}
				: { before: nodesOf(call, command.before) }),
			...(command.deadline === undefined ? {} : { deadline: command.deadline }),
			...(command.estimate === undefined ? {} : { estimate: command.estimate }),
			...(command.scope === undefined ? {} : { scope: command.scope }),
			...(command.priority === undefined
				? {}
				: { priority: placeOf(call, command.priority) }),
			...(command.ephemeral === true ? { ephemeral: true as const } : {}),
		},
		call.sessionContext(),
	);
	const order = ports.taskStore.planOrder;
	const placed = `優先度 ${task.priority === undefined ? "なし" : priorityWords(task.priority)}: 計画の順で ${String(order.indexOf(task.id) + 1)}/${String(order.length)}${command.priority === undefined ? ` (既定で最下位です。上げるなら task priority set <タスクを順に>)` : ""}。`;
	const next =
		ports.orchestrator.tasks.plan().taskState(task.id) === "waiting"
			? "計画の中で待ちます。前のものが満たされると、DevHub がリーダーにメンバーを始めるよう頼みます。"
			: `エージェントは agent new --task ${String(task.number)} … か issue assign <url> --task ${String(task.number)} … で始めるか、いるものを task bind ${String(task.number)} <a> で付けてください。`;
	const said = ports.orchestrator.board.taskWire(task);
	return {
		message: [
			`${taskLine(said)} を作りました。${next}${placed}`,
			...planLines(said, clock.now()),
		].join("\n"),
		data: said,
	};
}

function editTask(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	command: Extract<TellCommand, { verb: "task-edit" }>,
): TellAnswer {
	const { id } = call.task(command.id);
	if (command.scope !== undefined) {
		const problem = ports.orchestrator.tasks.placementProblem({
			id,
			scope: command.scope,
		});
		if (problem !== undefined)
			throw new Refusal(
				`task edit を断りました: ${problem}。何も変えていません。`,
			);
	}
	const task = ports.orchestrator.board.taskWire(
		ports.taskStore.edit(
			id,
			{
				...(command.title === undefined ? {} : { title: command.title }),
				...(command.estimate === undefined
					? {}
					: { estimate: command.estimate }),
				...(command.scope === undefined ? {} : { scope: command.scope }),
			},
			clock.now(),
		),
	);
	return {
		message: taskLine(task),
		data: task,
	};
}

const nodesOf = (
	call: TellCall,
	typed: readonly TypedNode[],
): readonly NodeRef[] => typed.map((one) => call.node(one));

function placeOf(call: TellCall, typed: TypedPlace): PriorityPlace {
	return typed.kind === "value"
		? typed
		: { kind: typed.kind, taskId: call.task(typed.number).id };
}

function satisfier(call: TellCall, text: string): Satisfier {
	const read = parseSatisfier(text);
	if (read.kind === "task")
		return { kind: "task", taskId: call.task(read.number).id };
	if (read.kind !== "agent") return read;
	const agent = call.agent(read.named);
	return { kind: "agent", agentId: agent.id, name: agent.name };
}

function planAnswer(ports: Ports, clock: TellClock): TellAnswer {
	const board = ports.orchestrator.board.wire();
	const tasks = ports.orchestrator.board.taskWires();
	const now = clock.now();
	const nextAt = ports.orchestrator.reviews.planNextAt(now);
	return {
		message: planText(tasks, board, nextAt, now),
		// `--json task plan` (`docs/orchestrator.md`, "The plan as data").
		data: {
			tasks: tasks.map((one) => ({
				id: one.id,
				number: one.number,
				title: one.title,
				state: one.state,
				plan: one.plan,
				...(one.pinned === true ? { pinned: true } : {}),
				agents: one.agents.map((agent) => ({
					id: agent.agentId,
					name: agent.name,
					live: agent.live,
					...(agent.status === undefined ? {} : { status: agent.status }),
				})),
				questions: openEscalations(one).map((esc) => ({
					esc: esc.number,
					title: esc.title,
					...(esc.agentId === undefined ? {} : { agent: esc.agentId }),
				})),
			})),
			...(board.plan.run === undefined
				? {}
				: {
						run: {
							...board.plan.run,
							words: countsWords(board),
						},
					}),
			gates: board.plan.gates,
			...(nextAt === undefined ? {} : { nextAt }),
			needsAction: board.needsAction.filter((one) => one.kind === "gate_check"),
		},
	};
}

function showTask(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	number: TaskNumber,
): TellAnswer {
	const closed = call.closedShown({ kind: "task", number });
	if (closed !== undefined) return closedAnswer(closed);
	const its = call.task(number);
	const now = clock.now();
	const task = ports.orchestrator.board.taskWire(its);
	const lines = [
		taskLine(task),
		...taskDetailLines(task, now),
		...(task.troubles ?? []).flatMap((one) => ["", ...troubleLines(one)]),
		...(task.pastTroubles ?? []).map(pastTroubleLine),
		...task.escalations.flatMap((one) => ["", ...escalationLines(one)]),
	];
	return { message: lines.join("\n"), data: task };
}

function listTasks(ports: Ports): TellAnswer {
	const tasks = ports.orchestrator.board.taskWires();
	return {
		message:
			tasks.length === 0
				? `${NO_OPEN_TASKS}。task new --title … で作れます。`
				: tasks.map(taskLine).join("\n"),
		data: { tasks },
	};
}

/**
 * The kinds of the conditions of the gate `command` added, for the second look
 * at it (`gateReconsider.ts`); undefined for anything else.
 */
function gateKinds(
	ports: Ports,
	command: TellCommand,
): readonly GateTerm["kind"][] | undefined {
	const existing = (refs: readonly TypedNode[]) => {
		if (refs.every((ref) => ref.kind === "task")) return undefined;
		return ports.orchestrator.gates
			.all()
			.filter((gate) =>
				refs.some((ref) => ref.kind === "gate" && ref.number === gate.number),
			)
			.flatMap((gate) => gate.conditions.map((one) => one.kind));
	};
	switch (command.verb) {
		case "task-gate-new":
			return command.until.map((one) => one.kind);
		case "task-gate-edit":
			return command.until?.map((one) => one.kind);
		case "task-after":
		case "task-before":
			return command.remove === true ? undefined : existing(command.refs);
		case "task-new":
			return existing(command.after ?? []);
		default:
			return undefined;
	}
}

export function withGateLook(
	ports: Ports,
	command: TellCommand,
	caller: TellCaller | undefined,
	answer: TellAnswer,
): TellAnswer {
	if (caller?.agentId === undefined) return answer;
	const kinds = gateKinds(ports, command);
	const words = kinds === undefined ? [] : gateReconsiderWords(kinds);
	if (words.length === 0) return answer;
	return {
		...answer,
		message: [
			answer.message,
			command.verb === "task-gate-edit"
				? "ゲートの条件を直しました。見直してください:"
				: "ゲートを作りました。見直してください:",
			...words,
			"要らないゲートなら task gate remove で外してください。--expect の時刻を過ぎても満たされなければ DevHub が知らせます。",
		].join("\n"),
	};
}

/**
 * The cards `command` needs the facts of (`readCards`). `fresh`: a command that
 * may refuse by a card's state or lane is judged once more on cards read again.
 * `task plan` is not here: it would read every unread card of every task (it
 * shows 「カード未読」 instead).
 */
export function cardNeeds(
	ports: Pick<Ports, "taskStore">,
	command: TellCommand,
): CardNeeds | undefined {
	const needs = needsOf(command, (numbers) =>
		idsOf(ports.taskStore.tasks(), numbers),
	);
	return needs === undefined
		? undefined
		: { operation: cardOf(command.verb)!.spelled, ...needs };
}

type CardNeeds = Omit<CardRead, "linksOnly" | "tolerate">;

function needsOf(
	command: TellCommand,
	open: (numbers: readonly TaskNumber[]) => readonly TaskId[],
): Omit<CardNeeds, "operation"> | undefined {
	const tasksOf = (refs: readonly TypedNode[] | undefined) =>
		(refs ?? []).flatMap((ref) => (ref.kind === "task" ? [ref.number] : []));
	switch (command.verb) {
		case "task-gate-new":
			return {
				tasks: open(tasksOf(command.before)),
				fresh: true,
			};
		case "task-deps-set":
			return {
				tasks: open(tasksOfSets(command)),
				fresh: true,
			};
		case "task-after":
		case "task-before":
			return command.remove === true
				? undefined
				: {
						tasks: open([command.id, ...tasksOf(command.refs)]),
						fresh: true,
					};
		case "task-new":
			return command.issue === undefined
				? undefined
				: { links: [command.issue] };
		case "task-link":
			// The pull request is read: one GitHub does not have, or not this token's to
			// read, is not attached.
			return {
				tasks: open([command.id]),
				links: itemsAt(command.url),
			};
		case "task-unlink":
			// Whether GitHub relates it to the Issue: then the sync would attach it
			// again.
			return {
				tasks: open([command.id]),
				links: itemsAt(command.url),
				fresh: true,
			};
		case "task-done":
		case "task-drop":
			return {
				tasks: open([command.id]),
				fresh: true,
			};
		case "task-show":
			return { tasks: open([command.id]) };
		default:
			return undefined;
	}
}
