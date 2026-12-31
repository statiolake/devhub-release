/**
 * `escalation`, and `decoy`: what an Agent asks of the person, and what becomes
 * of it.
 */

import { ANSWER_GOES_THERE } from "../../../../model/verbCards.js";
import { checkMarkdown } from "../../../../model/escalationChecks.js";
import type { Task } from "../../../../model/tasks.js";
import { escalationTold } from "../../../orchestrator/boardWire.js";
import { timeLength } from "../../../../model/amounts.js";
import { escalationRef, escalationTag } from "../../../../model/raised.js";
import {
	type EscalationNumber,
	taskMark,
	type TaskNumber,
} from "../../../../model/orchestrationNumbers.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import type { VerbTable, TellCall } from "../call.js";
import { Refusal } from "../../../../model/refusal.js";
import { visualRule } from "../../../../model/escalationVisuals.js";
import type { TellCommand, TellAttachment } from "../command.js";
import { checkedLinks } from "./link.js";
import {
	labelsFor,
	draftWords,
	attachedWords,
	checksWords,
	escalationLines,
	OUT_AT_TURNS_END,
} from "../words/escalation.js";
import {
	screenedKind,
	type EscalationKind,
} from "../../../../model/escalationKinds.js";
import {
	causeLine,
	closedAt,
	type Escalation,
	escalationState,
	isPending,
	type PendingState,
} from "../../../../model/escalations.js";
import {
	type AttachmentFile,
	AttachmentError,
	checkAttachments,
} from "../../../orchestrator/attachments.js";
import { closedAnswer } from "../words/closed.js";
import { taskLine } from "../words/task.js";
import { ESCALATION_IS, screenerNoted } from "../../../../model/ruleCards.js";
import { boundAgentId } from "../taskAgents.js";
import { baseName } from "../../../../model/pathNames.js";
import { WORDS_TO_TASK } from "../words/raised.js";

type Ports = Pick<
	TellPorts,
	| "orchestrator"
	| "taskStore"
	| "sessionAgent"
	| "pathKind"
	| "workspaces"
	| "escalationFolders"
>;

export function escalationVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<
	| "escalation-new"
	| "escalation-show"
	| "escalation-reraise"
	| "escalation-list"
	| "escalation-edit"
	| "escalation-screen"
	| "escalation-withdraw"
	| "decoy"
> {
	return {
		"escalation-new": (command, call) => raise(ports, call, command),
		"escalation-show": (command, call) =>
			showEscalation(ports, call, command.id, command.body === true),
		"escalation-reraise": (command, call) =>
			reraiseEscalation(ports, call, command),
		"escalation-list": (command) =>
			listEscalations(
				ports,
				clock,
				command.state,
				command.task,
				command.cause,
				command.kind,
			),
		"escalation-edit": (command, call) => {
			const one = call.escalation(command.id);
			if (command.body !== undefined) checkMarkdown(command.body);
			const attachments = attachedFiles(command.attachments);
			const edited = ports.orchestrator.escalations.editEscalation(
				one.id,
				{
					...(command.agent === undefined
						? {}
						: {
								agentId: boundAgentId(
									ports,
									call,
									heldTask(ports, one),
									command.agent,
								),
							}),
					...(command.title === undefined ? {} : { title: command.title }),
					...(command.body === undefined
						? {}
						: {
								markdown: command.body,
								visual: visualRule(command.noVisualAppropriate === true),
								place: (markdown: string) =>
									withPictures(
										ports,
										markdown,
										one.number,
										heldTask(ports, one),
										attachments,
									),
							}),
				},
				call.caller?.agentId,
			);
			return {
				message: [
					...(command.title === undefined && command.body === undefined
						? []
						: [
								`下書き ${escalationTag(edited)}を直しました。${OUT_AT_TURNS_END} 出ます。`,
							]),
					...(command.agent === undefined
						? []
						: [
								`${escalationTag(edited)}の窓口を ${edited.agentId ?? "なし"} にしました (${ANSWER_GOES_THERE})。`,
							]),
				].join(" "),
				data: escalationTold(edited),
			};
		},
		"escalation-screen": (command, call) =>
			command.kind === "answer"
				? answerFor(ports, call, command)
				: screenEscalation(ports, call, command),
		"escalation-withdraw": (command, call) => {
			const withdrawn = ports.orchestrator.escalations.withdraw(
				call.escalation(command.id).id,
				command.note,
				{
					who: call.who(),
					...(call.caller?.agentId === undefined
						? {}
						: { agentId: call.caller.agentId }),
				},
			);
			return {
				message: `${escalationTag(withdrawn)}(${ports.orchestrator.marks.taskMark(withdrawn.taskId)}) を取り下げました。`,
				data: escalationTold(withdrawn),
			};
		},
		decoy: (command, call) => {
			throw new Refusal(
				ports.orchestrator.decoys.chosen(
					command.name,
					call.role(),
					command.values ?? {},
				),
			);
		},
	};
}

/** The task an open escalation is about, open as long as it is. */
function heldTask(ports: Pick<Ports, "taskStore">, one: Escalation): Task {
	return ports.taskStore.requireTask(one.taskId);
}

async function answerFor(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "escalation-screen"; kind: "answer" }>,
): Promise<TellAnswer> {
	// The leader's alone (its card): one of its sessions.
	const agentId = call.caller!.agentId!;
	const markdown = command.text;
	const done = await ports.orchestrator.answers.answerFor(
		call.escalation(command.id).id,
		markdown,
		{
			agentId,
			reason: command.reason,
			text: markdown,
		},
	);
	const answered = done.escalation;
	const id = escalationTag(answered);
	if (done.outcome.kind === "unchanged")
		return {
			message: `${id} はもう閉じています (${escalationState(answered)})。何も変えていません。`,
			data: escalationTold(answered),
		};
	const undo = answered.recommendation?.undo;
	return {
		message:
			`${id} に自分で答えました: ${markdown}。理由は答えに残しました。` +
			(undo === undefined ? "" : `取り消すには: ${undo}。`) +
			(done.told ? WORDS_TO_TASK : "答えの残りは自分で進めてください。"),
		data: escalationTold(answered),
	};
}

/**
 * `escalation new` (`docs/orchestrator.md`, "Raising one: a draft"), refused
 * only for what cannot be an escalation at all: an empty body, no task, an
 * attachment that cannot be read.
 */
async function raise(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "escalation-new" }>,
): Promise<TellAnswer> {
	checkMarkdown(command.body);
	const origin = call.origin();
	// The contact by default: a member is asking for itself.
	const memberId = origin === "member" ? call.caller?.agentId : undefined;
	const task = call.task(command.task);
	const { links, dropped } = await checkedLinks(
		ports,
		call,
		command.links,
		command.body,
	);
	const attachments = attachedFiles(command.attachments);
	const made = ports.orchestrator.escalations.raise({
		taskId: task.id,
		kind: command.kind,
		...(command.step === undefined ? {} : { step: command.step }),
		...(command.options === undefined ? {} : { options: command.options }),
		...(command.returned === undefined
			? {}
			: {
					returns: ports.orchestrator.escalations.returnsAnswered(
						call.escalation(command.returned.id).id,
						command.returned.reply,
						task.id,
					),
				}),
		...(command.suppress === undefined
			? {}
			: {
					suppress: {
						event: command.suppress.event,
						...(command.suppress.pr === undefined
							? {}
							: { pull: command.suppress.pr }),
					},
				}),
		origin,
		title: command.title,
		...reportOf(ports, call, command, task, links, attachments),
		...(command.agent !== undefined
			? { agentId: boundAgentId(ports, call, task, command.agent) }
			: memberId !== undefined
				? { agentId: memberId }
				: {}),
		...(dropped.length === 0 ? {} : { checks: dropped }),
	});
	return {
		message: `${escalationTag(made)}(${made.kind}) を ${taskMark(task.number)} の下書きとして上げました。${draftWords(made.number, made.origin, screenedKind(made.kind), call.caller?.agentId !== undefined)}${attachedWords(attachments)}${checksWords(made.checks)}`,
		data: escalationTold(made),
	};
}

/**
 * The report a command brings to the person, as the next escalation holds it.
 * Made in the turn that raises it: the pictures go into that escalation's
 * folder.
 */
export function reportOf(
	ports: Pick<TellPorts, "escalationFolders" | "orchestrator">,
	call: TellCall,
	command: Pick<
		Extract<TellCommand, { verb: "escalation-new" }>,
		"body" | "links" | "linkLabels" | "noVisualAppropriate"
	>,
	task: Task,
	links: readonly string[],
	attachments: readonly AttachmentFile[],
) {
	const raisedBy = call.caller?.agentId;
	return {
		markdown: withPictures(
			ports,
			command.body,
			ports.orchestrator.escalations.nextNumber(),
			task,
			attachments,
		),
		links,
		...labelsFor(command.links, links, command.linkLabels),
		...(raisedBy === undefined ? {} : { raisedBy }),
		visual: visualRule(command.noVisualAppropriate === true),
	};
}

/**
 * `markdown` with its pictures taken into escalation `number`'s own folder, those
 * it names read where the task's agents work, the newest first.
 */
export function withPictures(
	ports: Pick<TellPorts, "escalationFolders" | "orchestrator">,
	markdown: string,
	number: EscalationNumber,
	task: Task,
	attachments: readonly AttachmentFile[],
): string {
	return ports.escalationFolders.withFiles(
		markdown,
		number,
		[...ports.orchestrator.members.agentsOf(task)]
			.reverse()
			.map((agent) => agent.id),
		attachments,
	);
}

async function screenEscalation(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "escalation-screen"; kind: "release" }>,
): Promise<TellAnswer> {
	// The leader's alone (its card): one of its sessions.
	const agentId = call.caller!.agentId!;
	const done = ports.orchestrator.escalations.screen(
		call.escalation(command.id).id,
		{
			agentId,
			reason: command.reason,
		},
	);
	const id = escalationTag(done);
	return {
		message: `${id} をそのままマスターのボードに出しました (${done.kind})。`,
		data: escalationTold(done),
	};
}

/** Checked here, so a refusal comes before anything is written. */
export function attachedFiles(
	all: readonly TellAttachment[] | undefined,
): readonly AttachmentFile[] {
	const files = (all ?? []).map((one): AttachmentFile => {
		switch (one.kind) {
			case "file":
				return {
					name: baseName(one.path),
					bytes: Buffer.from(one.base64, "base64"),
					...(one.caption === undefined ? {} : { caption: one.caption }),
				};
			case "path":
				// The command sends the bytes before the words get here.
				throw new AttachmentError(`${one.path} は送っていません。`);
		}
	});
	checkAttachments(files);
	return files;
}

function showEscalation(
	ports: Ports,
	call: TellCall,
	number: EscalationNumber,
	bodyOnly = false,
): TellAnswer {
	const closed = call.closedShown({ kind: "escalation", number });
	if (closed?.kind === "escalation") {
		const question = closed.was?.question.markdown;
		return bodyOnly && question !== undefined
			? { message: question, data: { markdown: question } }
			: closedAnswer(closed);
	}
	const one = call.escalation(number);
	if (bodyOnly)
		return {
			message: one.question.markdown,
			data: { markdown: one.question.markdown },
		};
	const told = escalationTold(one);
	return {
		message: [
			`task: ${(() => {
				// A closed one may name a task closed since.
				const task = ports.taskStore.task(one.taskId);
				return task === undefined
					? `${ports.orchestrator.marks.taskMark(one.taskId)} (closed)`
					: taskLine(ports.orchestrator.board.taskRef(task));
			})()}`,
			...escalationLines(told),
		].join("\n"),
		data: told,
	};
}

function reraiseEscalation(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "escalation-reraise" }>,
): TellAnswer {
	const raised = ports.orchestrator.escalations.reraiseEscalation(
		call.escalation(command.id).id,
		call.caller?.agentId,
		command.reply,
	);
	return {
		message: `${escalationRef(command.id)} を下書き ${escalationTag(raised)}(${raised.kind}) として上げ直しました。${draftWords(raised.number, raised.origin, screenedKind(raised.kind), call.caller?.agentId !== undefined)}`,
		data: escalationTold(raised),
	};
}

function listEscalations(
	ports: Ports,
	clock: TellClock,
	state: PendingState | undefined,
	task: TaskNumber | undefined,
	cause: string | undefined,
	kind: EscalationKind | undefined,
): TellAnswer {
	// A member's waiting for the leader's screening is on no board yet: a list
	// that left it out hid it.
	const all = ports.orchestrator.escalations
		.all()
		.map((one) => ({ one, stands: escalationState(one) }))
		.filter(
			({ one, stands }) =>
				(state === undefined ? isPending(one) : stands === state) &&
				(task === undefined ||
					ports.orchestrator.marks.taskNumber(one.taskId) === task) &&
				(kind === undefined || one.kind === kind) &&
				(cause === undefined ||
					(one.cause?.kinds ?? ["unknown"]).includes(cause)),
		);
	const now = clock.now();
	return {
		message:
			all.length === 0
				? `${cause === undefined ? "" : `${cause} で上がった`}${state === undefined ? "" : `${state} の`}エスカレーションはありません (${ESCALATION_IS}。困りごとは trouble list です)。`
				: all
						.map(
							({ one, stands }) =>
								`${escalationRef(one.number)}  ${stands}  ${ports.orchestrator.marks.taskMark(one.taskId)}  ${one.kind}  ${timeLength(now - (closedAt(one) ?? one.question.at), { language: "en" })}  ${one.title}${one.screener === undefined ? "" : `  (${screenerNoted(one.screener, one.origin)})`}${one.cause === undefined ? "" : `  (${causeLine(one.cause)})`}`,
						)
						.join("\n"),
		data: { escalations: all.map(({ one }) => escalationTold(one)) },
	};
}
