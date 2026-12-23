/**
 * `escalation`, and `decoy`: what an Agent asks of the person, and what becomes
 * of it.
 */

import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";
import { escalationTold } from "../../../orchestrator/boardWire.js";
import { timeLength } from "../../../../model/amounts.js";
import { escalationRef } from "../../../../model/raised.js";
import type { RowKind } from "../../../../model/condition.js";
import type {
	TaskId,
	EscalationId,
} from "../../../../model/orchestrationIds.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import type { TellMemory } from "../memory.js";
import type { VerbTable, TellCall } from "../call.js";
import { Refusal } from "../../../../model/refusal.js";
import { visualRule } from "../../../../model/escalationVisuals.js";
import type { EscalationTold } from "../../../../ipc/orchestratorBoard.js";
import { callerKey } from "../caller.js";
import type { TellCommand, TellAttachment } from "../command.js";
import { checkedLinks } from "./link.js";
import {
	labelsFor,
	draftWords,
	attachedWords,
	checksWords,
	escalationLines,
} from "../words/escalation.js";
import {
	screenedKind,
	type EscalationKind,
} from "../../../../model/escalationKinds.js";
import { causeWords } from "../../../../model/escalations.js";
import {
	type AttachmentFile,
	AttachmentError,
	checkAttachments,
} from "../../../orchestrator/attachments.js";
import { closedAnswer } from "../words/closed.js";
import { taskLine } from "../words/task.js";
import { ESCALATION_IS, screenerLine } from "../../../../model/ruleCards.js";
import { boundAgentId } from "../taskAgents.js";
import { callerWords } from "../leader.js";
import { baseName } from "../../../../model/pathNames.js";

type Ports = Pick<
	TellPorts,
	| "orchestrator"
	| "sessionAgent"
	| "pathKind"
	| "workspaces"
	| "escalationFolders"
>;

export function escalationVerbs(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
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
		"escalation-new": (command, call) => raise(ports, memory, call, command),
		"escalation-show": (command, call) =>
			showEscalation(ports, memory, call, command.id, command.body === true),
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
			if (command.body !== undefined && command.body.trim() === "")
				throw new Refusal("本文が空です。書くことを --body に渡してください。");
			const attachments = attachedFiles(command.attachments);
			const edited = escalationTold(
				ports.orchestrator.escalations.editEscalation(
					command.id,
					{
						...(command.agent === undefined
							? {}
							: {
									agentId: boundAgentId(call, one.taskId, command.agent),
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
											one.id,
											call.task(one.taskId),
											attachments,
										),
								}),
					},
					call.caller?.agentId,
				),
			);
			return {
				message: [
					...(command.title === undefined && command.body === undefined
						? []
						: [
								`下書き ${escalationRef(edited.id)}「${edited.title}」を直しました。あなたの番が終わると出ます。`,
							]),
					...(command.agent === undefined
						? []
						: [
								`${escalationRef(edited.id)}「${edited.title}」の窓口を ${edited.agentId ?? "なし"} にしました。答えはそのエージェントに届きます。`,
							]),
				].join(" "),
				data: edited,
			};
		},
		"escalation-screen": (command, call) =>
			command.verdict === "answer"
				? answerFor(ports, call, command)
				: screenEscalation(ports, call, command),
		"escalation-withdraw": (command, call) => {
			const withdrawn = escalationTold(
				ports.orchestrator.escalations.withdraw(command.id, command.note, {
					who: call.who(),
					...(call.caller?.agentId === undefined
						? {}
						: { agentId: call.caller.agentId }),
				}),
			);
			return {
				message: `${escalationRef(withdrawn.id)}「${withdrawn.title}」(%${String(withdrawn.taskId)}) を取り下げました。`,
				data: withdrawn,
			};
		},
		decoy: (command, call) => {
			throw new Refusal(
				ports.orchestrator.decoys.chosen(
					command.name,
					call.sessionContext()?.role ?? "unknown",
					command.values ?? {},
				),
			);
		},
	};
}

export function acknowledgeEscalation(
	ports: Ports,
	memory: TellMemory,
	call: TellCall,
	one: EscalationTold,
): void {
	memory.markAnswerSeen(callerKey(call.caller), one.id);
	// A fork handling the answer reads it for the orchestrator.
	if (call.who() === "leader" && one.answer !== undefined)
		ports.orchestrator.answers.acknowledge(one.id);
}

/**
 * `escalation answer`: DevHub's leader turn (a fork) or
 * the router answers an open question for the person. Only those, and
 * only what `leaderTurnAnswerRefusal` leaves (checked again in the service).
 */
async function answerFor(
	ports: Ports,
	call: TellCall,
	command: Extract<
		TellCommand,
		{ verb: "escalation-screen"; verdict: "answer" }
	>,
): Promise<TellAnswer> {
	// The leader's alone (its card): one of its sessions.
	const agentId = call.caller!.agentId!;
	const markdown = command.text;
	const done = await ports.orchestrator.answers.answerFor(
		command.id,
		markdown,
		{
			agentId,
			reason: command.reason,
			text: markdown,
		},
	);
	const answered = escalationTold(done.escalation);
	const id = `#${String(answered.id)} 「${answered.title}」`;
	if (done.outcome.kind === "unchanged")
		return {
			message: `${id} はもう閉じています (${answered.state})。何も変えていません。`,
			data: answered,
		};
	const undo = answered.recommendation?.undo;
	return {
		message:
			`${id} に自分で答えました: ${markdown}。理由は答えに残しました。` +
			(undo === undefined ? "" : `取り消すには: ${undo}。`) +
			(answered.agentId === undefined || answered.agentId === agentId
				? "答えの残りは自分で進めてください。"
				: `${answered.agentId} に伝えました。`),
		data: answered,
	};
}

/**
 * `escalation new` (`docs/orchestrator.md`, "Raising one: a draft"): an
 * agent's question for the master — an approval when it names a step, a
 * mute when it names an event — refused only for what cannot be an
 * escalation at all — an empty body, no task, an attachment that cannot
 * be read; what only looks wrong is raised with its pre-checks
 * (`Escalation.checks`). Whoever raised it, the screener reads it on
 * its way up one level (`screenedKind`): a member's to the leader, the
 * leader's own — an outside caller's among them — to the master. A
 * DevHub bug is no escalation: `trouble` reports it.
 */
async function raise(
	ports: Ports,
	memory: TellMemory,
	call: TellCall,
	command: Extract<TellCommand, { verb: "escalation-new" }>,
): Promise<TellAnswer> {
	if (command.body.trim() === "")
		throw new Refusal(
			"本文が空です。何をなぜしていたか、何が起きたか (証拠つき)、いま何が要るか、答えのあと何をするかを書いてください。",
		);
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
	// A task already done has no board to show it on: never refused —
	// its leader is given it to decide what comes of it.
	if (task.state.kind === "done") {
		ports.orchestrator.lines.tellLeader(
			task.id,
			[
				`${callerWords(call)} が、完了した %${String(task.id)} についてマスターへの問いを上げようとしました。続きの作業ならタスクを作り (task new)、マスターに聞くことならそのタスクで上げてください。`,
				`題: ${command.title}`,
				...(command.step === undefined ? [] : [`工程: ${command.step}`]),
				...(command.suppress === undefined
					? []
					: [
							`止める通知: ${command.suppress.event} ${command.suppress.pr ?? ""}`.trim(),
						]),
				...(command.options === undefined
					? []
					: [`ボタン: ${command.options.join("、")}`]),
				...(links.length === 0 ? [] : [`リンク: ${links.join(" ")}`]),
				"本文:",
				command.body,
			].join("\n"),
		);
		return {
			message: `%${String(task.id)} は完了しているので、マスターへの問いにはせず、リーダーに伝えました。${attachments.length === 0 ? "" : `添付の画像 ${String(attachments.length)} 枚は渡していません (要るならリーダーに置き場所を伝えてください)。`}リーダーが続きを決めます。この番を終えるか、ほかの作業を続けてください。`,
			data: null,
		};
	}
	const made = escalationTold(
		ports.orchestrator.escalations.raise({
			taskId: task.id,
			kind: command.kind,
			...(command.step === undefined ? {} : { step: command.step }),
			...(command.options === undefined ? {} : { options: command.options }),
			...(command.suppress === undefined
				? {}
				: {
						suppress: {
							event: command.suppress.event as RowKind,
							subject: command.suppress.pr ?? "",
						},
					}),
			origin,
			title: command.title,
			markdown: withPictures(
				ports,
				command.body,
				ports.orchestrator.escalations.nextEscalationId(),
				task,
				attachments,
			),
			links,
			...labelsFor(command.links, links, command.linkLabels),
			// The contact: the member itself by default.
			...(command.agent !== undefined
				? { agentId: boundAgentId(call, task.id, command.agent) }
				: memberId !== undefined
					? { agentId: memberId }
					: {}),
			...(call.caller?.agentId === undefined
				? {}
				: { raisedBy: call.caller.agentId }),
			...(dropped.length === 0 ? {} : { checks: dropped }),
			visual: visualRule(command.noVisualAppropriate === true),
		}),
	);
	memory.markAnswerSeen(callerKey(call.caller), made.id);
	return {
		message: `${escalationRef(made.id)}「${made.title}」(${made.kind}) を %${String(task.id)} の下書きとして上げました。${draftWords(made.id, made.origin, screenedKind(made.kind), call.caller?.agentId !== undefined)}${attachedWords(attachments)}${checksWords(made.checks)}`,
		data: made,
	};
}

/**
 * `markdown` with its pictures taken into escalation `id`'s own folder: those
 * a command attached and those it names, read where the task's agents work,
 * the newest first.
 */
export function withPictures(
	ports: Pick<TellPorts, "escalationFolders">,
	markdown: string,
	id: EscalationId,
	task: Pick<TaskWire, "agents">,
	attachments: readonly AttachmentFile[],
): string {
	return ports.escalationFolders.withFiles(
		markdown,
		id,
		[...task.agents].reverse().map((agent) => agent.agentId),
		attachments,
	);
}

/** `escalation screen ID release`: the leader's proxy turn's release. */
async function screenEscalation(
	ports: Ports,
	call: TellCall,
	command: Extract<
		TellCommand,
		{ verb: "escalation-screen"; verdict: "release" }
	>,
): Promise<TellAnswer> {
	// The leader's alone (its card): one of its sessions.
	const agentId = call.caller!.agentId!;
	const done = escalationTold(
		ports.orchestrator.escalations.screen(command.id, {
			by: agentId,
			reason: command.reason,
		}),
	);
	const id = `${escalationRef(done.id)} 「${done.title}」`;
	return {
		message: `${id} をそのままマスターのボードに出しました (${done.kind})。`,
		data: done,
	};
}

/**
 * `--attach`'s pictures, bytes in hand, as the command sent them.
 * Checked here, so a refusal comes before anything is written.
 */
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
	memory: TellMemory,
	call: TellCall,
	id: EscalationId,
	bodyOnly = false,
): TellAnswer {
	// A closed one no longer held: what it was, from the archive.
	const closed = call.closedShown({ kind: "escalation", id });
	if (closed?.kind === "escalation") {
		const question = closed.was?.question.markdown;
		return bodyOnly && question !== undefined
			? { message: question, data: { markdown: question } }
			: closedAnswer(closed);
	}
	const one = call.escalation(id);
	if (bodyOnly)
		return {
			message: one.question.markdown,
			data: { markdown: one.question.markdown },
		};
	acknowledgeEscalation(ports, memory, call, one);
	return {
		message: [
			`task: ${(() => {
				// A closed one may name a task closed since.
				const task = ports.orchestrator.board
					.taskWires()
					.find((each) => each.id === one.taskId);
				return task === undefined
					? `%${String(one.taskId)} (closed)`
					: taskLine(task);
			})()}`,
			...escalationLines(one),
		].join("\n"),
		data: one,
	};
}

/**
 * `escalation reraise N` (`docs/orchestrator.md`, "Raising one: a draft"): a
 * withdrawn escalation raised again as it was — the task's member or the
 * leader. Changed words are a new escalation (`RAISE_NEW`).
 */
function reraiseEscalation(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "escalation-reraise" }>,
): TellAnswer {
	const raised = escalationTold(
		ports.orchestrator.escalations.reraiseEscalation(
			command.id,
			call.caller?.agentId,
		),
	);
	return {
		message: `${escalationRef(command.id)} を下書き ${escalationRef(raised.id)}「${raised.title}」(${raised.kind}) として上げ直しました。${draftWords(raised.id, raised.origin, screenedKind(raised.kind), call.caller?.agentId !== undefined)}`,
		data: raised,
	};
}

function listEscalations(
	ports: Ports,
	clock: TellClock,
	state: "draft" | "screening" | "open" | undefined,
	task: TaskId | undefined,
	cause: string | undefined,
	kind: EscalationKind | undefined,
): TellAnswer {
	// Every pending one unless a state is named: open, and a member's
	// waiting for the leader's screening (screening) — that one is on no
	// board yet, so a list that left it out hid it.
	const all = ports.orchestrator.escalations
		.all()
		.map(escalationTold)
		.filter(
			(one) =>
				(state === undefined
					? one.state === "open" || one.state === "screening"
					: one.state === state) &&
				(task === undefined || one.taskId === task) &&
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
							(one) =>
								`${escalationRef(one.id)}  ${one.state}  %${String(one.taskId)}  ${one.kind}  ${timeLength(now - (one.answer?.at ?? one.withdrawn?.at ?? one.question.at), { language: "en" })}  ${one.title}${one.screener === undefined ? "" : `  (スクリーナー: ${screenerLine(one.screener, one.origin, "message")})`}${one.cause === undefined ? "" : `  (起票のきっかけ: ${causeWords(one.cause)})`}`,
						)
						.join("\n"),
		data: { escalations: all },
	};
}
