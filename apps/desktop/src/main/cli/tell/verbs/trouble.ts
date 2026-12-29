/**
 * `trouble`: what stands in the way of one task or several, from its report to its
 * end.
 */

import { actorOf } from "../../../../model/screening.js";
import { timeLength } from "../../../../model/amounts.js";
import { troubleRef } from "../../../../model/raised.js";
import {
	taskMark,
	type TaskId,
	type TroubleId,
} from "../../../../model/orchestrationIds.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import type { VerbTable, TellCall } from "../call.js";
import type { TellCommand } from "../command.js";
import type { Task } from "../../../../model/tasks.js";
import {
	type Trouble,
	troubleJson,
	troubleTitle,
} from "../../../../model/troubles.js";
import { openTroublesOn } from "../../../../model/forMaster.js";
import { TROUBLE_IS, TROUBLE_BLOCKS } from "../../../../model/ruleCards.js";
import { Refusal } from "../../../../model/refusal.js";
import { taskLine } from "../words/task.js";
import { troubleLines, troubleStateWord } from "../words/trouble.js";
import { WORDS_TO_TASK } from "../words/raised.js";

const MASTERS_QUESTIONS = "マスターへの問いはエスカレーションです: ";

type Ports = Pick<TellPorts, "orchestrator" | "taskStore">;

export function troubleVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<
	| "trouble-new"
	| "trouble-list"
	| "trouble-show"
	| "trouble-separate"
	| "trouble-screen"
	| "trouble-edit"
> {
	return {
		"trouble-new": (command, call) => troubleNew(ports, call, command),
		"trouble-list": (command) => troubleList(ports, clock, command.task),
		"trouble-show": (command) => troubleShow(ports, command.id),
		"trouble-separate": (command, call) =>
			troubleSeparate(ports, call, command),
		"trouble-screen": (command, call) => troubleScreen(ports, call, command),
		"trouble-edit": (command, call) => troubleEdit(ports, call, command),
	};
}

/**
 * `trouble` (`docs/orchestrator.md`, "困りごと"): a report that DevHub is
 * wrong, raised at once and cheaply — no draft, no screening; the
 * caller goes on. Separate by default (a task of its own, naming the
 * caller's task); `--blocking`, on the caller's task, its error state.
 * The task is always said (`--task T`, or `--no-task`), never filled
 * from the caller's context. A task already closed never refuses it
 * (`filedApart`).
 * One the `quick_text` check reads as the same defect as an open report
 * is not raised: the answer names that one and how to add to it
 * — an answer, not a refusal, so it
 * does not end with the line that says to raise a 困りごと.
 */
async function troubleNew(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-new" }>,
): Promise<TellAnswer> {
	const callerId = call.caller?.agentId;
	const { task } = command;
	const raise = await ports.orchestrator.troubles.raiseTrouble({
		// A separate report from no task names none (0, as DevHub's own).
		taskId: task ?? 0,
		blocking: command.blocking && task !== undefined,
		title: troubleTitle(command.title),
		markdown: command.body,
		origin: call.origin(),
		...(callerId === undefined ? {} : { raisedBy: callerId }),
	});
	const done = raise.apartFrom;
	if (raise.kind === "same") {
		const same = raise.report;
		const n = String(same.id);
		return {
			message: `困りごとは上げていません: すでに開いている困りごと ${troubleRef(same.id)}「${same.title}」と同じ不具合だと判断しました。足すことがあれば trouble show ${n} で読み、trouble edit ${n} --body - で書き足してください (本文は置き換わるので、元の本文も含めて書く)。${command.blocking && task !== undefined && done === undefined ? `${taskMark(task)} は止めていません。` : ""}作業を続けてください。`,
			data: troubleJson(same),
		};
	}
	const made = raise.report;
	const doneWords =
		done === undefined
			? ""
			: ` ${taskMark(done.id)} はもう閉じているので、タスクから離して上げました。`;
	return {
		message: made.blocking
			? `困りごと ${troubleRef(made.id)}「${made.title}」を ${taskMark(made.taskId)} に上げました (--blocking。${TROUBLE_BLOCKS})。この番を終えてください。`
			: `困りごと ${troubleRef(made.id)}「${made.title}」を別タスク ${taskMark(made.taskId)}${made.about === undefined ? "" : ` (${taskMark(made.about)} について)`} に上げました。作業を続けてください。${doneWords}`,
		data: troubleJson(made),
	};
}

/** A trouble, and the tasks it is on. */
interface TroubleOnTasks {
	readonly report: Trouble;
	readonly tasks: Task[];
}

/** The open troubles, each once with the tasks it is on, by number. */
function openTroubles(ports: Ports): readonly TroubleOnTasks[] {
	const found = new Map<TroubleId, TroubleOnTasks>();
	const reports = ports.taskStore.troubles();
	for (const task of ports.taskStore.tasks())
		for (const report of openTroublesOn(task.id, reports)) {
			const was = found.get(report.id);
			if (was === undefined) found.set(report.id, { report, tasks: [task] });
			else was.tasks.push(task);
		}
	return [...found.values()].sort((a, b) => a.report.id - b.report.id);
}

/**
 * `trouble list [--task T]`: the open troubles, a line each, in the
 * columns `escalation list` has (number, state, task, kind, age, title).
 * An empty list says where the other record is (`escalation list`): the
 * two are mistaken for each other.
 */
function troubleList(
	ports: Ports,
	clock: TellClock,
	task: TaskId | undefined,
): TellAnswer {
	const all = openTroubles(ports).filter(
		(one) => task === undefined || one.tasks.some((each) => each.id === task),
	);
	const now = clock.now();
	return {
		message:
			all.length === 0
				? `${task === undefined ? "" : `${taskMark(task)} に`}開いている困りごとはありません (${TROUBLE_IS}。${MASTERS_QUESTIONS}escalation list)。`
				: all
						.map(
							({ report, tasks: on }) =>
								`${troubleRef(report.id)}  ${troubleStateWord(report)}  ${on.map((each) => taskMark(each.id)).join(",")}  ${report.blocking ? "blocking" : "separate"}  ${timeLength(now - report.at, { language: "en" })}  ${report.title}`,
						)
						.join("\n"),
		data: {
			troubles: all.map((one) =>
				ports.orchestrator.board.troubleWire(one.report),
			),
		},
	};
}

/** `trouble show N`: one open trouble, whole, as `task show` prints it under its task. */
function troubleShow(ports: Ports, id: TroubleId): TellAnswer {
	const found = openTroubles(ports).find((one) => one.report.id === id);
	if (found === undefined)
		throw new Refusal(
			`${troubleRef(id)} は開いている困りごとではありません (扱い済みか、いまはどのタスクも止めていないか、その番号がない)。開いているものは trouble list で見てください。${MASTERS_QUESTIONS}escalation show ${String(id)}。`,
		);
	const { board } = ports.orchestrator;
	const report = board.troubleWire(found.report);
	return {
		message: [
			...found.tasks.map((each) => `task: ${taskLine(board.taskRef(each))}`),
			...troubleLines(report),
		].join("\n"),
		data: report,
	};
}

/** `trouble screen N answer|release`: the leader's check of an agent's report. */
function troubleScreen(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-screen" }>,
): TellAnswer {
	const by = actorOf(call.caller?.agentId);
	const { id, reason } = command;
	if (command.verdict === "release")
		return {
			message: `${troubleRef(id)} をマスターに上げました。`,
			data: troubleJson(
				ports.orchestrator.troubles.releaseTrouble(id, { by, reason }),
			),
		};
	const { report, told } = ports.orchestrator.troubles.answerTrouble(id, {
		by,
		text: command.text,
		reason,
	});
	return {
		message: `${troubleRef(id)} を閉じました。${told ? WORDS_TO_TASK : "言葉はどこにも送っていません (DevHub が上げたものか、タスクが閉じています)。"}理由は困りごとに残しました。`,
		data: troubleJson(report),
	};
}

/**
 * `trouble separate N`: a blocking report moved to a task of its own — its
 * raiser found a way around it, or the leader judges the work can go on
 * (`--reason`). Never automatic.
 */
function troubleSeparate(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-separate" }>,
): TellAnswer {
	const by = actorOf(call.caller?.agentId);
	const moved = ports.orchestrator.troubles.separateTrouble(command.id, {
		by,
		...(command.reason === undefined ? {} : { reason: command.reason }),
	});
	return {
		message: `${troubleRef(moved.id)} を別タスク ${taskMark(moved.taskId)} に移しました。${taskMark(moved.about ?? 0)} はそのまま続きます。`,
		data: troubleJson(moved),
	};
}

/**
 * `trouble edit N` (`docs/orchestrator.md`, "困りごと"): an open report's
 * words revised into a better one — by anyone: its
 * raiser, another agent, the leader, the person. It stays standing, the
 * same number in the same place; the words it had are kept on it.
 */
function troubleEdit(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-edit" }>,
): TellAnswer {
	const by = actorOf(call.caller?.agentId);
	const revised = ports.orchestrator.troubles.reviseTrouble(
		command.id,
		{
			...(command.title === undefined ? {} : { title: command.title }),
			...(command.body === undefined ? {} : { markdown: command.body }),
		},
		by,
	);
	return {
		message: `${troubleRef(revised.id)}「${revised.title}」を書き直しました。状態はそのままで、マスターには新しい文面が見えます (前の文面は版 ${String(revised.revisions?.length ?? 0)} として残っています)。`,
		data: troubleJson(revised),
	};
}
