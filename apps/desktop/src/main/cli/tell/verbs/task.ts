/**
 * `task`: the tasks, the plan they are in and its gates, their links and Agents,
 * and how one ends.
 */

import {
	taskMark,
	gateMark,
	type TaskId,
} from "../../../../model/orchestrationIds.js";
import { isCardOf } from "../../../../model/cardTree.js";
import { checkMarkdown } from "../../../../model/escalationChecks.js";
import { planLines, gateLine, planText, countsWords } from "../words/plan.js";
import {
	refId,
	isTaskRef,
	type NodeRef,
	type PlanEdge,
	refWords,
	gateRef,
	taskRef,
} from "../../../../model/plan.js";
import { escalationTold } from "../../../orchestrator/boardWire.js";
import { escalationRef } from "../../../../model/raised.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import type { TellMemory } from "../memory.js";
import type { VerbTable, TellCall } from "../call.js";
import {
	taskLine,
	cardTreeWords,
	agentsLine,
	CLEANUP_SCOPE,
	cleanupWords,
	taskDetailLines,
} from "../words/task.js";
import type { Task } from "../../../../model/tasks.js";
import { escalationsShown, forMaster } from "../../../../model/forMaster.js";
import { edgesChange } from "../edges.js";
import { whenWords } from "../words/time.js";
import { parseGitHubItemUrl } from "../../../../model/github.js";
import { Refusal } from "../../../../model/refusal.js";
import { checkedLinks } from "./link.js";
import {
	labelsFor,
	attachedWords,
	escalationLines,
} from "../words/escalation.js";
import { visualRule } from "../../../../model/escalationVisuals.js";
import type { TellCommand } from "../command.js";
import { priorityWords } from "../../../../model/priority.js";
import { type Satisfier, parseSatisfier } from "../../../../model/gateTerms.js";
import { closedAnswer } from "../words/closed.js";
import { pastTroubleLine, troubleLines } from "../words/trouble.js";
import { boundAgentOf, boundAgentId } from "../taskAgents.js";
import { permitOver } from "../othersAgents.js";
import {
	attachedFiles,
	acknowledgeEscalation,
	withPictures,
} from "./escalation.js";
import { gateReconsiderWords } from "../gateReconsider.js";
import type { TellCaller } from "../caller.js";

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

export function taskVerbs(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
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
	| "task-primary"
	| "task-unbind"
	| "task-done"
	| "task-drop"
	| "task-cleanup"
	| "task-show"
	| "task-workflow-enter"
	| "task-list"
> {
	/** `task after` and `task before`: the edges put in or taken out, and where the task stands with them. */
	const placed = (
		command: Extract<TellCommand, { verb: "task-after" | "task-before" }>,
		call: TellCall,
	): TellAnswer => {
		ports.taskStore.editEdges(
			edgesChange(command, (id) => after(call, id)),
			clock.now(),
		);
		const task = said(call.task(command.id));
		return {
			message: [taskLine(task), ...planLines(task, clock.now())].join("\n"),
			data: task,
		};
	};
	/** What stands right before task `id`, which is one there. */
	const after = (call: TellCall, id: TaskId): readonly NodeRef[] =>
		ports.orchestrator.tasks.plan().preds(taskRef(call.task(id).id));
	/** A task as an answer says it: `task`, after what was done to it. */
	const said = (task: Task) => ports.orchestrator.board.taskWire(task);
	return {
		"task-new": (command, call) => newTask(ports, clock, call, command),
		"task-edit": (command) => editTask(ports, clock, command),
		"task-deadline": (command) => {
			const task = said(
				ports.taskStore.setDeadline(command.id, command.at, clock.now()),
			);
			return {
				message: [taskLine(task), ...planLines(task, clock.now())].join("\n"),
				data: task,
			};
		},
		"task-after": placed,
		"task-before": placed,
		"task-deps-set": (command, call) => {
			const { add, remove } = edgesChange(command, (id) => after(call, id));
			ports.taskStore.editEdges({ add, remove }, clock.now());
			const words = (edges: readonly PlanEdge[]) =>
				edges.map(
					(one) => `${refWords(one.from)} のあとに ${refWords(one.to)}`,
				);
			return {
				message: [
					add.length === 0 && remove.length === 0
						? "依存はすでにそのとおりなので、何も変えていません。"
						: `依存を 1 つの変更として設定しました: ${[
								...words(add).map((one) => `+ ${one}`),
								...words(remove).map((one) => `- ${one}`),
							].join(", ")}。`,
					...command.sets.flatMap((one) => {
						const task = said(call.task(one.id));
						return [taskLine(task), ...planLines(task, clock.now())];
					}),
				].join("\n"),
				data: command.sets.map((one) => said(call.task(one.id))),
			};
		},
		"task-plan": () => planAnswer(ports, clock),
		"task-gate-new": (command, call) => {
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.newGate({
					conditions: command.until,
					by:
						command.by === undefined ? undefined : satisfier(call, command.by),
					before: command.before,
					...(command.after === undefined ? {} : { after: command.after }),
					...(command.note === undefined ? {} : { note: command.note }),
					...(command.expectMs === undefined
						? {}
						: { expectMs: command.expectMs }),
					...(command.expectAt === undefined
						? {}
						: { expectAt: command.expectAt }),
				}),
			);
			// Made on an item already closed: met at once, and nothing is
			// waited for (a gate never watches a closed item).
			const met = ports.orchestrator.gates.gateMetHow(gate.id);
			if (met !== undefined)
				return {
					message: `作りました: ${gateLine(gate)}\nすぐに満たされました: ${met}。待つものはなく、あとのタスクを進めてかまいません。`,
					data: { ...gate, met },
				};
			return { message: `作りました: ${gateLine(gate)}`, data: gate };
		},
		"task-gate-pass": (command) => {
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.passGate(command.id, command.note),
			);
			return { message: `Met: ${gateLine(gate)}.`, data: gate };
		},
		"task-priority": (command) => {
			ports.orchestrator.tasks.setPriorityOrder(command.order);
			return {
				message: `優先度順: ${command.order.map(taskMark).join(" → ")}。`,
				data: { order: command.order, run: ports.orchestrator.board.planRun() },
			};
		},
		"task-gate-wait": (command) => {
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.waitGate(command.id, command.note),
			);
			return {
				message: `確かめましたが、まだ満たされていません: ${gateLine(gate)}。${gate.check?.nextAt === undefined ? "" : `次の確認は ${whenWords(gate.check.nextAt, clock.now())} です。`}`,
				data: gate,
			};
		},
		"task-gate-edit": (command, call) => {
			const gate = ports.orchestrator.board.gateWire(
				ports.orchestrator.gates.editGate(command.id, {
					...(command.until === undefined ? {} : { until: command.until }),
					...(command.by === undefined
						? {}
						: { by: satisfier(call, command.by) }),
					...(command.note === undefined ? {} : { note: command.note }),
					...(command.expectMs === undefined
						? {}
						: { expectMs: command.expectMs }),
					...(command.expectAt === undefined
						? {}
						: { expectAt: command.expectAt }),
				}),
			);
			// New conditions already true: met at once, as a new gate's.
			const met =
				command.until === undefined
					? undefined
					: ports.orchestrator.gates.gateMetHow(gate.id);
			if (met !== undefined)
				return {
					message: `直しました: ${gateLine(gate)}\nすぐに満たされました: ${met}。待つものはなく、あとのタスクを進めてかまいません。`,
					data: { ...gate, met },
				};
			return { message: gateLine(gate), data: gate };
		},
		"task-gate-remove": (command) => {
			ports.orchestrator.gates.removeGate(command.id);
			return {
				message: `${gateMark(command.id)} とその辺を外しました。`,
				data: { id: command.id },
			};
		},
		"task-link": (command, call) => {
			const task = call.task(command.id);
			// An Issue: a task's Issue is set when it is made, never after
			// (a named wrong turn, `model/decoys.ts`).
			const item = parseGitHubItemUrl(command.url);
			if (item?.kind === "issue") {
				if (isCardOf(task, command.url)) {
					const same = said(task);
					return {
						message: `${taskLine(same)}\n${command.url} は作られたときから ${taskMark(command.id)} の Issue なので、何も変えていません。${cardTreeWords(same)}`,
						data: same,
					};
				}
				throw new Refusal(
					ports.orchestrator.decoys.chosen(
						"second_issue",
						call.sessionContext()?.role ?? "unknown",
						{ TASK: String(command.id), ISSUE: command.url },
					),
				);
			}
			const linked = said(
				ports.taskStore.linkPull(command.id, command.url, clock.now()),
			);
			return {
				message: `${taskLine(linked)}${cardTreeWords(linked)}`,
				data: linked,
			};
		},
		"task-unlink": (command) => {
			const unlinked = said(
				ports.orchestrator.tasks.unlinkPull(command.id, command.url),
			);
			return {
				message: `${taskLine(unlinked)}${cardTreeWords(unlinked)}`,
				data: unlinked,
			};
		},
		"task-bind": async (command, call) => {
			const agents = command.agents.map((name) => call.agent(name));
			const ids = agents.map((agent) => agent.id);
			// A task's close and drop end its agents.
			await permitOver(
				ports,
				call,
				agents,
				(names) =>
					`エージェント${names}を ${taskMark(command.id)} に付ける (タスクを閉じるか外すと、一緒に終わる)`,
			);
			const task = said(
				ports.orchestrator.tasks.bindTask(command.id, ids, command.role),
			);
			return {
				message: `${taskLine(task)}\nagents: ${agentsLine(task)}`,
				data: task,
			};
		},
		"task-primary": (command, call) => {
			const id = boundAgentOf(ports, call, command.id, command.agent);
			const task = said(ports.orchestrator.tasks.choosePrimary(command.id, id));
			return {
				message: `${taskLine(task)}\nagents: ${agentsLine(task)}`,
				data: task,
			};
		},
		"task-unbind": (command, call) => {
			const id = boundAgentOf(ports, call, command.id, command.agent);
			const task = said(ports.taskStore.unbind(command.id, id, clock.now()));
			return {
				message: `${taskLine(task)}\nagents: ${agentsLine(task)}`,
				data: task,
			};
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
			const done = await ports.orchestrator.endings.finishTask(command.id, {
				...(command.title === undefined ? {} : { title: command.title }),
				markdown: withPictures(
					ports,
					command.body,
					ports.orchestrator.escalations.nextEscalationId(),
					call.task(command.id),
					attachments,
				),
				links,
				...labelsFor(command.links, links, command.linkLabels),
				...(context?.role === "worker" && call.caller?.agentId !== undefined
					? { agentId: call.caller.agentId }
					: {}),
				...(command.agent === undefined
					? {}
					: { contact: boundAgentId(ports, call, command.id, command.agent) }),
				...(call.caller?.agentId === undefined
					? {}
					: { raisedBy: call.caller.agentId }),
				visual: visualRule(command.noVisualAppropriate === true),
			});
			if ("already" in done)
				return {
					message:
						done.already === "done"
							? `${taskMark(command.id)} はすでに完了しています。何もしていません。`
							: `${taskMark(command.id)} はいま後片付けの途中です。終われば閉じます。何もしなくてかまいません。`,
					data: null,
				};
			if (done.closed !== undefined) {
				const closed = said(done.closed);
				return {
					message:
						done.unconfirmed === undefined
							? `${taskLine(closed)} をすぐに閉じました (使い捨てや追跡のタスクはマスターの作業項目ではありません)。${CLEANUP_SCOPE}`
							: `${taskLine(closed)} を完了のエスカレーションなしですぐに閉じました。ワークフローの状態 (${done.unconfirmed.state}) が done = "${done.unconfirmed.done}" なので、そこでの task done はマスターが確かめません。${CLEANUP_SCOPE}`,
					data: closed,
				};
			}
			return {
				message: `完了を報告しました: ${escalationRef(done.escalation.id)}「${done.escalation.title}」が ${taskMark(command.id)} の完了の下書きです。あなたの番が終わると (タスクにほかのエスカレーションが出ていなければ) マスターのボードに出て、マスターの「完了」でタスクが閉じます (エージェントは止まり、ワークツリーは消えます)。それまでは escalation edit ${String(done.escalation.id)} --title <t> --body - で直せます。コミットしていない・push していない変更を残さないでください。${attachedWords(attachments)}${done.note === undefined ? "" : `\n${done.note} 完了の報告の先頭にこれを書いて、マスターに上げます。工程を進める作業が残っているなら、続けてください。`}${dropped.length === 0 ? "" : `\n${dropped.join("\n")}`}`,
				data: escalationTold(done.escalation),
			};
		},
		"task-drop": async (command, call) => {
			const { board } = ports.orchestrator;
			const line = taskLine(board.taskRef(call.task(command.id)));
			const dropped = await ports.orchestrator.endings.dropTask(command.id);
			return {
				message: `${line} を外しました (完了ではなく、マスターには何も伝えていません)。${cleanupWords(dropped.steps)}`,
				data: dropped.steps === undefined ? null : { steps: dropped.steps },
			};
		},
		"task-cleanup": async (command, call) => {
			const { board } = ports.orchestrator;
			const line = taskLine(board.taskRef(call.task(command.id)));
			const what = await ports.orchestrator.endings.cleanupTask(
				command.id,
				command.discard,
			);
			return {
				message: `${line} を${what === "完了" ? "閉じました" : "外しました"}。${command.discard ? "残っていた変更は捨てました (ブランチとそのコミットは残っています)。" : ""}${CLEANUP_SCOPE}`,
				data: null,
			};
		},
		"task-show": (command, call) =>
			showTask(ports, clock, memory, call, command.id),
		"task-workflow-enter": async (command) => {
			const state = await ports.orchestrator.moves.enterWorkflow(
				command.id,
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
			...(command.after === undefined ? {} : { after: command.after }),
			...(command.before === undefined ? {} : { before: command.before }),
			...(command.deadline === undefined ? {} : { deadline: command.deadline }),
			...(command.estimate === undefined ? {} : { estimate: command.estimate }),
			...(command.scope === undefined ? {} : { scope: command.scope }),
			...(command.priority === undefined ? {} : { priority: command.priority }),
			...(command.ephemeral === true ? { ephemeral: true as const } : {}),
		},
		call.sessionContext(),
	);
	const order = ports.taskStore.planOrder;
	const placed = `優先度 ${task.priority === undefined ? "なし" : priorityWords(task.priority)}: 計画の順で ${String(order.indexOf(task.id) + 1)}/${String(order.length)}${command.priority === undefined ? ` (既定で最下位です。上げるなら task priority set <タスクを順に>)` : ""}。`;
	const next =
		ports.orchestrator.tasks.plan().pending(taskRef(task.id)).length > 0
			? "計画の中で待ちます。前のものが満たされると、DevHub がリーダーにメンバーを始めるよう頼みます。"
			: // The same with the run slots free or full: a start given now
				// waits for a slot by itself (the queue is transparent).
				`エージェントは agent new --task ${String(task.id)} … か issue assign <url> --task ${String(task.id)} … で始めるか、いるものを task bind ${String(task.id)} <a> --primary で付けてください。`;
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
	command: Extract<TellCommand, { verb: "task-edit" }>,
): TellAnswer {
	if (command.scope !== undefined) {
		const problem = ports.orchestrator.tasks.placementProblem({
			id: command.id,
			scope: command.scope,
		});
		if (problem !== undefined)
			throw new Refusal(
				`task edit を断りました: ${problem}。何も変えていません。`,
			);
	}
	const task = ports.orchestrator.board.taskWire(
		ports.taskStore.edit(
			command.id,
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

/** `--by`: a task, a party, the clock, or an agent named by id or name. */
function satisfier(call: TellCall, text: string): Satisfier {
	const read = parseSatisfier(text);
	if (read.kind !== "agent") return read;
	const agent = call.agent(read.named);
	return { kind: "agent", agentId: agent.id, name: agent.name };
}

/** `task plan`: the DAG as text. */
function planAnswer(ports: Ports, clock: TellClock): TellAnswer {
	const board = ports.orchestrator.board.wire();
	const tasks = ports.orchestrator.board.taskWires();
	const now = clock.now();
	const nextAt = ports.orchestrator.reviews.planNextAt(now);
	return {
		message: planText(tasks, board, nextAt, now),
		// `--json task plan` (docs/orchestrator.md, "The plan as data"):
		// what a review needs to read and edit the plan.
		data: {
			tasks: tasks
				.filter((one) => one.state.kind !== "done")
				.map((one) => ({
					id: one.id,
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
					questions: one.escalations
						.filter((esc) => esc.state === "open")
						.map((esc) => ({
							esc: esc.id,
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
	memory: TellMemory,
	call: TellCall,
	id: TaskId,
): TellAnswer {
	const closed = call.closedShown({ kind: "task", id });
	if (closed !== undefined) return closedAnswer(closed);
	const its = call.task(id);
	const now = clock.now();
	// Being shown the answers is reading them: 'agent wait --any' stops
	// reporting them.
	const all = ports.orchestrator.escalations.all();
	for (const one of escalationsShown(
		all.filter((each) => each.taskId === id),
		forMaster(id, all, ports.taskStore.troubles()),
	))
		acknowledgeEscalation(ports, memory, call, one);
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
				? `開いているタスクはありません。task new --title … で作れます。`
				: tasks.map(taskLine).join("\n"),
		data: { tasks },
	};
}

/**
 * The second look at the gate `command` added, when it added one
 * (`task gate new`, a gate put before work by `task after` / `task
 * before` / `task new --after g`), per condition kind: said after the
 * answer, the gate made already (nothing is held for a confirmation);
 * none for anything else.
 */
function gateKinds(
	ports: Ports,
	command: TellCommand,
): readonly string[] | undefined {
	const existing = (refs: readonly NodeRef[]) => {
		if (refs.every(isTaskRef)) return undefined;
		return ports.orchestrator.gates
			.all()
			.filter((gate) => refs.includes(gateRef(gate.id)))
			.flatMap((gate) => gate.conditions.map((one) => one.kind));
	};
	switch (command.verb) {
		case "task-gate-new":
			return command.until.map((one) => one.kind);
		case "task-gate-edit":
			return command.until?.map((one) => one.kind);
		case "task-after":
			return command.remove === true ? undefined : existing(command.refs);
		case "task-before":
			return command.remove === true ? undefined : existing(command.refs);
		case "task-new":
			return existing(command.after ?? []);
		default:
			return undefined;
	}
}

/** `answer`, with the second look at a gate an agent just made (`gateKinds`). */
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
 * The cards `command` needs the facts of (`readCards`): the gate rule's
 * tasks (a gate made, or put before work; `sure` runs it again), the tasks
 * `task link` adds a pull request to, with it, the Issue `task new
 * --issue` is made for, and `task show`'s card tree. Undefined: none.
 * `fresh`: the commands that may refuse by a card's state or lane (`task
 * done`, `task drop`, the gate rule): when one is refused (`CardStateRefusal`)
 * the cards of the tasks it names are read again from GitHub and it is
 * judged once more (`executeJudged`), so the cache lagging behind GitHub
 * never refuses what GitHub allows.
 * `task plan` is not here: it would read every unread card of every task
 * (it shows 「カード未読」 instead).
 */
export function cardNeeds(command: TellCommand):
	| {
			readonly operation: string;
			readonly tasks?: readonly TaskId[];
			readonly links?: readonly string[];
			readonly fresh?: true;
	  }
	| undefined {
	const tasksOf = (refs: readonly NodeRef[] | undefined) =>
		(refs ?? []).filter(isTaskRef).map(refId);
	switch (command.verb) {
		case "task-gate-new":
			return {
				operation: "task gate new",
				tasks: tasksOf(command.before),
				fresh: true,
			};
		case "task-deps-set":
			return {
				operation: "task deps set",
				tasks: [
					...new Set(command.sets.flatMap((one) => [one.id, ...one.after])),
				],
				fresh: true,
			};
		case "task-after":
		case "task-before":
			return command.remove === true
				? undefined
				: {
						operation: command.verb.replace("-", " "),
						tasks: [command.id, ...tasksOf(command.refs)],
						fresh: true,
					};
		case "task-new":
			return command.issue === undefined
				? undefined
				: { operation: "task new", links: [command.issue] };
		case "task-link":
			// The pull request is read: one GitHub does not have, or not this
			// token's to read, is not attached.
			return {
				operation: "task link",
				tasks: [command.id],
				links: [command.url],
			};
		case "task-unlink":
			// Whether GitHub relates it to the Issue (then the sync would
			// attach it again): judged on a fresh reading.
			return {
				operation: "task unlink",
				tasks: [command.id],
				links: [command.url],
				fresh: true,
			};
		case "task-done":
		case "task-drop":
			return {
				operation: command.verb.replace("-", " "),
				tasks: [command.id],
				fresh: true,
			};
		case "task-show":
			return { operation: "task show", tasks: [command.id] };
		default:
			return undefined;
	}
}
