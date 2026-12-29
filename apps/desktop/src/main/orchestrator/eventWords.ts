/**
 * An event (`events.ts`) in words: the line the Orchestrator reads of it
 * (`eventLine`), what the person gave as the message it is sent as
 * (`personMessages`), and the prompt a delivery of lines is put in
 * (`eventsMessage`).
 */

import { isWord } from "../../model/ids.js";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { subjectKey } from "../../model/subject.js";
import { marksText } from "../../model/condition.js";
import type { WorkspaceId } from "../../model/ids.js";
import { pickedAnswer } from "../../model/leaderMemory.js";
import { lineTo, NAME_CHARS } from "../../model/cutText.js";
import { shortId, agentMark } from "../../model/idNames.js";
import {
	taskMark,
	gateMark,
	type EscalationId,
	type TitledTask,
} from "../../model/orchestrationIds.js";
import type { OtherEscalation, PersonWords } from "../../model/escalations.js";
import { escalationRef } from "../../model/raised.js";
import { injected, withTroubleLine } from "../../model/injectedTexts.js";
import { withPermissionGrant } from "../../model/orchestratorPermissions.js";
import {
	EVENT_JSON_PLACEHOLDER,
	EVENT_PLACEHOLDER,
	renderEventPrompt,
	ORDER_LINE,
} from "../../model/orchestratorEvents.js";
import {
	type PriorityChange,
	type EventAgent,
	type OrchestratorEvent,
	type StateEvent,
	type DevHubVersionChange,
	type AgentHandover,
	type PersonInputEvent,
	type ScriptLine,
	isHandover,
	type GateToReview,
	isInit,
} from "./events.js";
import { twoDigits, timeOfDay, saidByClock } from "../../model/clockTime.js";
import { PERMISSION_ASKED } from "../../model/requestChoices.js";

function priorityChangeWords(event: PriorityChange): string {
	const changes = event.pairs
		.map(([higher, lower]) => `${taskMark(higher)} > ${taskMark(lower)}`)
		.join("、");
	return `マスターがグラフでタスクの優先度を変更しました。変更後の前後関係: ${changes}（左が優先）。現在の全体順は devhub --tell task plan で確認できます。`;
}

// --- the line ----------------------------------------------------------------

/**
 * A Workspace as `ws=` names it: its name, which `--tell` takes, unless the
 * name has a space in it (then its id, which it takes too).
 */
export function workspaceToken(label: string, id: WorkspaceId): string {
	return isWord(label) ? label : id;
}

/** One line, whitespace folded, at most `max` characters. */
export function excerpt(text: string | undefined, max = 120): string {
	return lineTo(text ?? "", max);
}

function agentToken(agent: EventAgent): string {
	return agentMark(agent.id, excerpt(agent.name, NAME_CHARS));
}

/** `%12「…」`: a task as a line names it. */
function taskToken(task: TitledTask): string {
	return `${taskMark(task.id)}${title(task.title)}`;
}

function title(text: string | undefined): string {
	return text === undefined || text.length === 0
		? ""
		: `「${excerpt(text, NAME_CHARS)}」`;
}

/**
 * A time as a line says it, in this Mac's time zone: `19:20` where the time
 * alone says which it is (`saidByClock`), else `11-08 10:00` (`joiner` between
 * the two: `T` where a space would split a `key=value`).
 */
export function clockAt(ms: number, now: number, joiner = " "): string {
	const at = new Date(ms);
	const clock = timeOfDay(ms);
	if (saidByClock(ms, now)) return clock;
	return `${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}${joiner}${clock}`;
}

/**
 * What `{EVENT}` holds for one event: one line — `[type]`, the ids the next
 * command takes and the facts as `key=value`, then `—` and a short summary
 * where there is one to say.
 */
export function eventLine(event: OrchestratorEvent): string {
	const parts = linePartsOf(event);
	return [
		`[${event.type}]`,
		...parts.head,
		...(parts.summary === undefined ? [] : [`— ${parts.summary}`]),
		...(parts.url === undefined ? [] : [parts.url]),
	]
		.filter((part) => part.length > 0)
		.join(" ")
		.concat(
			event.type === "gate.check"
				? event.conditions.map((one) => `\n  ${one.text}`).join("")
				: "",
		);
}

function needsActionParts(event: StateEvent): LineParts {
	// Several gates: each is named on its own line below.
	if (event.type === "gate.check") return { head: [], summary: event.text };
	return {
		head: [
			agentToken(event.agent),
			...(event.ws === undefined ? [] : [`ws=${event.ws}`]),
		],
		summary: event.text,
	};
}

/**
 * A state's line without its `[type]`: the subject, its Workspace and what
 * it is — `%12「…」 ws=web — …`, `issue=acme/web#123 — …`.
 */
export function needsActionWords(event: StateEvent): string {
	const parts = needsActionParts(event);
	return [...parts.head, `— ${parts.summary ?? ""}`].join(" ");
}

interface LineParts {
	readonly head: readonly string[];
	readonly summary?: string;
	readonly url?: string;
}

/**
 * To the main leader: the fact that DevHub's version changed (or was not
 * recorded). What it does about it is the charter's ("DevHub の更新").
 */
function upgradedWords({ from, to }: DevHubVersionChange): string {
	return from === undefined
		? injected("version_unrecorded", { TO: to })
		: injected("upgraded", { FROM: from, TO: to });
}

/** A script's line, cut: what it says is no instruction of DevHub's. */
function scriptParts({ type, text }: ScriptLine): LineParts {
	return {
		head: [],
		summary: `スクリプトか別のツールが送った知らせ (${type}): ${excerpt(text, 200)}`,
	};
}

function linePartsOf(event: OrchestratorEvent): LineParts {
	switch (event.type) {
		case "devhub.init":
			return {
				head: [],
				summary: `devhub --tell board で現状を確認してください。${event.upgraded === undefined ? "" : `\n${upgradedWords(event.upgraded)}`}`,
			};
		case "person.answered":
			return {
				head: [
					taskToken(event.task),
					`${escalationRef(event.escalationId)}${title(event.title)}`,
					...event.agents.map(agentToken),
				],
				summary: `マスターが答えました (答えは下)。${event.contact === undefined ? "タスクのエージェントに続きをさせてください (いなければ始める)" : event.agents.some((one) => one.id === event.contact) ? `agent send ${event.contact} --text "…" で伝えてください` : `連絡先のエージェント (${event.contact}) は止まっています: agent resume ${String(event.task.id)} で戻して伝えてください`}`,
			};
		case "gate.check":
		case "agent.untasked":
			return needsActionParts(event);
		case "timer.review_plan":
			return {
				head: [],
				summary: `計画を見直してください (開いているタスク ${String(event.open)} 件)。最後に「計画: …」と優先度順を書く。\n前回から: ${event.changed.join("、")}${reviewOrderWords(event.inversions ?? [])}${reviewGatesWords(event.gates ?? [])}`,
			};
		case "timer.elapsed":
			return {
				head: [event.name],
				summary: `タイマー「${event.name}」の時刻です。このタイマーで決めておいた仕事をしてください。`,
			};
		case "person.new_request":
		case "person.instructed":
			return {
				head: [taskToken(event.task)],
				summary: excerpt(event.text, 200),
			};
		case "task.notice":
			return {
				head: [taskToken(event.task)],
				summary: withTroubleLine(event.text, "通知"),
			};
		case "devhub.gate_overdue":
			return {
				head: [gateMark(event.gate)],
				summary: withTroubleLine(event.text, "通知"),
			};
		case "person.changed_priority":
			return { head: [], summary: priorityChangeWords(event) };
		case "person.manage_agent":
			return {
				head: [
					agentToken(event.agent),
					`ws=${event.ws}`,
					...(event.task === undefined ? [] : [taskToken(event.task)]),
				],
				summary: "マスターが管理下に移しました",
			};
		// DevHub's own lines are read whole: their instructions are the point.
		case "devhub.screening":
		case "devhub.member_question":
		case "devhub.untracked_issues":
		case "devhub.shared_issue":
		case "devhub.dependency_sync":
		case "devhub.gate_removed":
		case "devhub.workflow_reset":
		case "devhub.links_changed":
			return { head: [], summary: event.text };
		default:
			return scriptParts(event satisfies ScriptLine);
	}
}

/** In place of the list while the related ones are being picked. */
const OTHERS_FOLLOW =
	"(関係しそうな開いているエスカレーションは、あればこのあと届く)";

/** The message the related ones follow an answer in. */
export function relatedMessage(
	escalationId: EscalationId,
	related: readonly OtherEscalation[],
): string {
	return `${escalationRef(escalationId)} への回答の続き: ${othersWords(related)}`;
}

/**
 * The other open escalations an answer's message lists; none, or not worked
 * out: nothing is said of them.
 */
function othersWords(others: readonly OtherEscalation[] | undefined): string {
	if (others === undefined || others.length === 0) return "";
	return `関係しそうな開いているエスカレーション: ${others.map((one) => `${escalationRef(one.id)} ${taskMark(one.taskId)}「${one.title}」`).join("、")}`;
}

/**
 * What an answer is to, said with it: its question and that question's
 * task. A leader turn reading the answer has nothing else (an answered
 * escalation is closed: escalation show has it no more).
 */
export function answerAbout(
	task: TitledTask,
	id: EscalationId,
	question: string | undefined,
): string {
	return `(${taskMark(task.id)} の質問 ${escalationRef(id)}${title(question)}への答え)`;
}

/**
 * One piece of the person's answer to escalation `id`, as they wrote it:
 * `!12 「…」`, the text exactly as typed and uncut; a quick reply picked
 * with other words names the option first (`!12 選択肢「すすめてよい」
 * 補足「…」`). The one form their answer is quoted in, to a leader turn
 * and to the main leader alike.
 */
export function answerQuote(id: EscalationId, piece: PersonWords): string {
	return `${escalationRef(id)} ${pickedAnswer(piece.option, piece.text)}`;
}

/**
 * The one message the main leader is told the master's answer to
 * escalation `id` in (`AnswerCopies.tellAnswered`):
 * `about` — who acts on it and the
 * screener's summary of the escalation (`Escalation.summary`), or its
 * own title and body when there is none
 * (`answered_summary`, `answered_unsummarized`) — then, under its own
 * heading (`answered_words`), the master's words as they wrote them
 * (`answerQuote`), and last what the main leader does with them
 * (`answeredNext`). Joined here, not in a template, so no text set in
 * `[orchestrator.texts]` can leave the answer out.
 */
export function leaderCopyText(
	id: EscalationId,
	about: string,
	words: readonly PersonWords[],
): string {
	const quoted = words.map((piece) => answerQuote(id, piece)).join("\n");
	return `${about}\n\n${injected("answered_words")}\n${quoted}\n\n${answeredNext(id)}`;
}

/**
 * What the main leader does once it has the master's answer to escalation
 * `id` (`answered_next`): apply it to the
 * other open escalations it settles. What the leader is to learn from it is
 * the light step's to draw (`model/leaderMemory.ts`), not the leader's. The
 * end of the one message it gets the answer in, whichever it is: the copy
 * (`leaderCopyText`) or the delivery it carries itself.
 */
export function answeredNext(id: EscalationId): string {
	return injected("answered_next", { ID: String(id) });
}

/** What the leader is told of the choice DevHub gave a CLI's permission prompt, the words beside it being the leader's. */
export function passedWords(choice: string): string {
	return `${PERMISSION_ASKED}には、DevHub がもう「${choice}」を CLI に渡しています (agent answer は要りません)。添えられた言葉と画像をどう生かすかを決めてください。`;
}

/**
 * The message one piece of the person's answer goes as: the quote
 * (`answerQuote`) on a line of its own, then what it is an answer to
 * (`answerAbout`), and what DevHub did or picked out for it.
 */
export function personMessage(
	event: Extract<OrchestratorEvent, { type: "person.answered" }>,
	piece: PersonWords,
): string {
	const words = answerQuote(event.escalationId, piece);
	const pictures = picturesWords(piece.pictures);
	const accepted =
		event.accepted === undefined
			? ""
			: `\n推奨どおり: ${event.accepted.recommendation}`;
	const others =
		event.othersFollow === true ? OTHERS_FOLLOW : othersWords(event.others);
	return `${words}${pictures}\n${answerAbout(event.task, event.escalationId, event.title)}${accepted}${event.passed === undefined ? "" : `\n${passedWords(event.passed)}`}${others === "" ? "" : `\n${others}`}`;
}

/**
 * The message an agent handed over (`person.manage_agent`) goes as: who and
 * where it is, its link, what it was doing, and what the orchestrator does
 * now.
 */
function handoverMessage(event: AgentHandover): string {
	const agent = shortId(event.agent.id);
	const where = [
		excerpt(event.agent.name, NAME_CHARS),
		`ws=${event.ws}`,
		...(event.branch === undefined ? [] : [`branch=${event.branch}`]),
	].join(", ");
	const request =
		event.request === undefined || event.request.length === 0
			? ""
			: `最後の依頼:「${excerpt(event.request, 200)}」。`;
	const task =
		event.task === undefined ? "" : `${taskToken(event.task)} に紐づき済み。`;
	return [
		`マスターが ${agentMark(event.agent.id, where)} をあなたの管理下に移しました。agent read ${agent} で確かめ、${event.task === undefined ? "" : "合わなければ別の"}タスクに task bind してください。devhub:agent/${event.agent.id}`,
		`状態: ${event.status}。${request}${task}`,
	].join("\n");
}

/** The messages one person event goes as: one per piece of their words. */
export function personMessages(event: PersonInputEvent): string[] {
	if (event.type === "person.changed_priority")
		return [priorityChangeWords(event)];
	if (isHandover(event)) return [handoverMessage(event)];
	if (event.type === "person.new_request")
		return [
			`${taskMark(event.task.id)} マスターからの依頼 (タスクを作成済み):\n${event.text}`,
		];
	if (event.type === "person.instructed")
		return [
			`${injected("instruction_leader", { TASK: String(event.task.id), TITLE: event.task.title })}${picturesWords(event.pictures)}\n${event.text}`,
		];
	return event.answers.map((piece) => personMessage(event, piece));
}

/** What a message says of the pictures that go with it as image blocks. */
export function picturesWords(pictures: readonly string[] | undefined): string {
	const count = pictures?.length ?? 0;
	return count === 0
		? ""
		: ` (マスターの添付画像 ${String(count)} 枚: このメッセージに画像として添付)`;
}

/** An event as `{EVENT_JSON}` and `orchestrator events --json` carry it: the subject and marks of its conditions as text. */
export function eventJson(event: OrchestratorEvent): Record<string, unknown> {
	return {
		...event,
		...("conditions" in event && event.conditions !== undefined
			? {
					conditions: event.conditions.map((one) => ({
						...one,
						subject: subjectKey(one.subject),
						marks: marksText(one),
					})),
				}
			: {}),
	};
}

/**
 * What a line is sent through: the two templates, and `permissions`, which a
 * message carrying `devhub.init` — the router's first — says after it as the
 * person's grant (`orchestratorPermissions.ts`).
 */
export type EventPrompts = Pick<OrchestratorConfig, "event_prompt"> &
	Partial<Pick<OrchestratorConfig, "init_prompt" | "permissions">>;

/** The template a batch of `events` goes through: `init_prompt` when it carries `devhub.init` (and one is set). */
function templateFor(
	events: readonly OrchestratorEvent[],
	prompts: EventPrompts,
): string {
	return prompts.init_prompt !== undefined && isInit(events)
		? prompts.init_prompt
		: prompts.event_prompt;
}

/**
 * The message a batch is sent as: `init_prompt` when it carries `devhub.init` (and
 * one is set), else `event_prompt`; `{EVENT}` the lines, one per subject,
 * `{EVENT_JSON}` — only when the template names it — the array. A template
 * that invokes a skill invokes it every time.
 */
export function eventsMessage(
	events: readonly OrchestratorEvent[],
	prompts: EventPrompts,
): string {
	const init = events.find((event) => event.type === "devhub.init");
	const upgrade = init?.upgraded;
	if (init?.prompt !== undefined)
		return withPermissionGrant(
			upgrade === undefined
				? init.prompt
				: `${init.prompt}\n\n${upgradedWords(upgrade)}`,
			prompts.permissions ?? [],
		);
	const template = templateFor(events, prompts);
	const text = events.map((event) => eventLine(event)).join("\n");
	const hasJson = template.includes(EVENT_JSON_PLACEHOLDER);
	const json = hasJson ? JSON.stringify(events.map(eventJson)) : undefined;
	let message = renderEventPrompt(template, text, json);
	// A JSON-only template omits the event line's instructions.
	if (upgrade !== undefined && hasJson && !template.includes(EVENT_PLACEHOLDER))
		message += `\n\n${upgradedWords(upgrade)}`;
	return init !== undefined
		? withPermissionGrant(message, prompts.permissions ?? [])
		: message;
}

/** The plan review's order line: the inversions to reorder or explain. */
function reviewOrderWords(inversions: readonly string[]): string {
	if (inversions.length === 0) return "";
	return ` / ${ORDER_LINE} ${inversions.join(" / ")}`;
}

/**
 * The plan review's open gates, and the question it asks of each: not
 * whether it is met, but whether it is still the right wait.
 */
export function reviewGatesWords(gates: readonly GateToReview[]): string {
	if (gates.length === 0) return "";
	return ` / ゲート: ${gates.map((one) => `${gateMark(one.id)} (${one.age}前から; ${one.words})`).join(" / ")}`;
}
