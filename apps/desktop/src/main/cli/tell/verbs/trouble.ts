import { TROUBLE_REWRITTEN } from "../../../../model/verbCards.js";
import { actorOf } from "../../../../model/screening.js";
import { timeLength } from "../../../../model/amounts.js";
import { troubleRef, troubleTag } from "../../../../model/raised.js";
import type { TaskId, TroubleId } from "../../../../model/ids.js";
import {
	taskMark,
	type TaskNumber,
	type TroubleNumber,
} from "../../../../model/orchestrationNumbers.js";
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
import { TROUBLE_IS } from "../../../../model/ruleCards.js";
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
 * `trouble` (`docs/orchestrator.md`, "困りごと"). The task is said, never
 * filled from the caller's context.
 */
async function troubleNew(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-new" }>,
): Promise<TellAnswer> {
	const callerId = call.caller?.agentId;
	const { task } = command;
	const blocked = command.blocking ? task : undefined;
	const raise = await ports.orchestrator.troubles.raiseTrouble({
		...(task === undefined ? {} : { taskId: taskNamed(call, task) }),
		blocking: blocked !== undefined,
		title: troubleTitle(command.title),
		markdown: command.body,
		origin: call.origin(),
		...(callerId === undefined ? {} : { raisedBy: callerId }),
	});
	const done = raise.apartFrom;
	if (raise.kind === "same") {
		const same = raise.report;
		const n = String(same.number);
		return {
			message: `困りごとは上げていません: すでに開いている困りごと ${troubleTag(same)}と同じ不具合だと判断しました。足すことがあれば trouble show ${n} で読み、trouble edit ${n} --body - で書き足してください (本文は置き換わるので、元の本文も含めて書く)。${blocked !== undefined && done === undefined ? `${taskMark(blocked)} は止めていません。` : ""}作業を続けてください。`,
			data: troubleJson(same),
		};
	}
	const made = raise.report;
	const markOf = markFor(ports);
	const doneWords =
		done === undefined
			? ""
			: ` ${taskMark(done.number)} はもう閉じているので、タスクから離して上げました。`;
	return {
		message: made.blocking
			? `困りごと ${troubleTag(made)}を ${markOf(made.taskId)} に上げました (--blocking。マスターが扱うまでタスクが止まる)。この番を終えてください。`
			: `困りごと ${troubleTag(made)}を別タスク ${markOf(made.taskId)}${made.aboutId === undefined ? "" : ` (${markOf(made.aboutId)} について)`} に上げました。作業を続けてください。${doneWords}`,
		data: troubleJson(made),
	};
}

/** Of a task the report names: DevHub's own names none. */
const markFor = (ports: Ports) => (id: TaskId | undefined) =>
	id === undefined ? "" : ports.orchestrator.marks.taskMark(id);

interface TroubleOnTasks {
	readonly report: Trouble;
	readonly tasks: Task[];
}

/** One that closed too: a trouble of it is raised apart. */
function taskNamed(call: TellCall, number: TaskNumber): TaskId {
	const closed = call.closedShown({ kind: "task", number });
	return closed?.kind === "task" ? closed.id : call.task(number).id;
}

function openTroubles(ports: Ports): readonly TroubleOnTasks[] {
	const found = new Map<TroubleId, TroubleOnTasks>();
	const reports = ports.taskStore.troubles();
	for (const task of ports.taskStore.tasks())
		for (const report of openTroublesOn(task.id, reports)) {
			const was = found.get(report.id);
			if (was === undefined) found.set(report.id, { report, tasks: [task] });
			else was.tasks.push(task);
		}
	return [...found.values()].sort((a, b) => a.report.number - b.report.number);
}

/**
 * In the columns `escalation list` has. An empty list says where the other
 * record is: the two are mistaken for each other.
 */
function troubleList(
	ports: Ports,
	clock: TellClock,
	number: TaskNumber | undefined,
): TellAnswer {
	const all = openTroubles(ports).filter(
		(one) =>
			number === undefined || one.tasks.some((each) => each.number === number),
	);
	const now = clock.now();
	return {
		message:
			all.length === 0
				? `${number === undefined ? "" : `${taskMark(number)} に`}開いている困りごとはありません (${TROUBLE_IS}。${MASTERS_QUESTIONS}escalation list)。`
				: all
						.map(
							({ report, tasks: on }) =>
								`${troubleRef(report.number)}  ${troubleStateWord(report)}  ${on.map((each) => taskMark(each.number)).join(",")}  ${report.blocking ? "blocking" : "separate"}  ${timeLength(now - report.at, { language: "en" })}  ${report.title}`,
						)
						.join("\n"),
		data: {
			troubles: all.map((one) =>
				ports.orchestrator.board.troubleWire(one.report),
			),
		},
	};
}

function troubleShow(ports: Ports, number: TroubleNumber): TellAnswer {
	const found = openTroubles(ports).find((one) => one.report.number === number);
	if (found === undefined)
		throw new Refusal(
			`${troubleRef(number)} は開いている困りごとではありません (扱い済みか、いまはどのタスクも止めていないか、その番号がない)。開いているものは trouble list で見てください。${MASTERS_QUESTIONS}escalation show ${String(number)}。`,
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

function troubleScreen(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-screen" }>,
): TellAnswer {
	const by = actorOf(call.caller?.agentId);
	const { reason } = command;
	const { id, number } = call.trouble(command.id);
	if (command.kind === "release")
		return {
			message: `${troubleRef(number)} をマスターに上げました。`,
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
		message: `${troubleRef(number)} を閉じました。${told ? WORDS_TO_TASK : "言葉はどこにも送っていません (DevHub が上げたものか、タスクが閉じています)。"}理由は困りごとに残しました。`,
		data: troubleJson(report),
	};
}

function troubleSeparate(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-separate" }>,
): TellAnswer {
	const by = actorOf(call.caller?.agentId);
	const markOf = markFor(ports);
	const moved = ports.orchestrator.troubles.separateTrouble(
		call.trouble(command.id).id,
		{
			by,
			...(command.reason === undefined ? {} : { reason: command.reason }),
		},
	);
	return {
		message: `${troubleRef(moved.number)} を別タスク ${markOf(moved.taskId)} に移しました。${markOf(moved.aboutId)} はそのまま続きます。`,
		data: troubleJson(moved),
	};
}

function troubleEdit(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "trouble-edit" }>,
): TellAnswer {
	const by = actorOf(call.caller?.agentId);
	const revised = ports.orchestrator.troubles.reviseTrouble(
		call.trouble(command.id).id,
		{
			...(command.title === undefined ? {} : { title: command.title }),
			...(command.body === undefined ? {} : { markdown: command.body }),
		},
		by,
	);
	return {
		message: `${troubleTag(revised)}を書き直しました (版 ${String(revised.revisions?.length ?? 0)}。${TROUBLE_REWRITTEN})。`,
		data: troubleJson(revised),
	};
}
