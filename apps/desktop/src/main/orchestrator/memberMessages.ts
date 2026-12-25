/**
 * Every text DevHub itself puts into a member's conversation, in one place.
 *
 * The team is an organisation. Words someone in it said start with who
 * said them, by role (`<role>より: `):
 *
 * - マスター: the person — their own words and answers, quoted;
 * - リーダー: the router (the orchestrator's own session) and every fork of
 *   it — a leader turn is a fork, so it shares the leader's mind and name.
 *
 * DevHub's own rule-based notice starts with the one word 「システム: 」
 * (`systemNotice`, `system_prefix`) — so who gave an instruction can be audited
 * later — and nothing longer: it reads as an instruction — the fact and the
 * one next step — and ends with the one line on 困りごと (`trouble_line`),
 * and, for an event that can be muted, how to ask to mute it
 * (`suppress_line`).
 *
 * The member is a メンバー; the master's word wins (its skill says so).
 * Nobody but the master speaks in the person's name: a decision taken
 * for the person is the leader's, said as theirs.
 * `memberMessages.test.ts` holds every builder here to these rules. Each
 * text is the person's to replace by name (`model/injectedTexts.ts`).
 */

import type { EscalationId, TaskId } from "../../model/orchestrationIds.js";
import type { PersonWords } from "../../model/escalations.js";
import { cliFacts } from "../../model/cliFacts.js";
import { injected } from "../../model/injectedTexts.js";

export const MASTER = "マスター";
export const LEADER = "リーダー";

/** Every speaker a member-bound text may start with. */
export const MEMBER_SPEAKERS = [MASTER, LEADER] as const;
export type MemberSpeaker = (typeof MEMBER_SPEAKERS)[number];

/** `text`, said by `speaker`. */
export function spokenBy(speaker: MemberSpeaker, text: string): string {
	return `${injected(speaker === MASTER ? "master_prefix" : "leader_prefix")}${text}`;
}

/**
 * The leader's words to a member: its first and every later one. A member of
 * an ephemeral task ends that task by ending its turn with nothing at work in
 * the background; on a CLI that does not say when that is (`kind`,
 * `cliFacts`) it is told to have none.
 */
export function leaderTo(
	member: {
		readonly ephemeral: boolean;
		readonly kind: string | undefined;
	},
	text: string,
): string {
	const words = spokenBy(LEADER, text);
	return member.ephemeral && !cliFacts(member.kind).saysBackgroundWork
		? `${words}\n\n${injected("ephemeral_no_background")}`
		: words;
}

/**
 * DevHub's own notice `text`, as it goes: after 「システム: 」, then the one
 * line on 困りごと; for event `mute` of task `mute.task` (one `escalation new
 * --event` takes), how to ask the master to mute it.
 */
export function systemNotice(
	text: string,
	mute?: { readonly task: TaskId; readonly kind: string },
): string {
	return [
		`${injected("system_prefix")}${text}`,
		...(mute === undefined
			? []
			: [
					injected("suppress_line", {
						TASK: String(mute.task),
						KIND: mute.kind,
					}),
				]),
		injected("trouble_line", { WHAT: "通知" }),
	].join("\n");
}

/**
 * The old vague framings, gone from every member-bound text: who speaks is
 * said by role, never as "the user's input" or "the orchestrator's order".
 */
export const VAGUE_FRAMINGS: readonly RegExp[] = [
	/ユーザーからの入力/u,
	/オーケストレーター(から|の指示)/u,
	/処理役/u,
	/ルーター/u,
	/人の代わり/u,
	/\[DevHub\]/u,
	/DevHub より/u,
	/システム通知/u,
	/この指示どおりに進めてください/u,
	/from the orchestrator/iu,
];

/**
 * Hearsay, gone from every text DevHub writes — to an agent or to the
 * person: DevHub states what it knows as a fact, in its own voice, never as
 * speech it passes on for someone ("DevHub が代わりに伝えています", "…との
 * ことです", "X が…と答えた"). What someone wrote is quoted and attributed
 * plainly (「マスターが答えた: 「…」」). `memberMessages.test.ts` holds the
 * sources to it.
 */
export const HEARSAY_FORMS: readonly RegExp[] = [
	/代わりに(お?伝え|知らせ|添え)/u,
	/私の代わり/u,
	/とのこと/u,
	/[だた]そう(です|だ)/u,
	/と(言|申)って(い|お)/u,
	/と伝えてい/u,
	/と(応答|回答)し(た|ました|てい)/u,
	/と答え(た(?!ら)|ました|てい)/u,
	/on (the (person|master|user)'s|your|their) behalf/iu,
	/\b(answered|says|said|reports|reported) that (it|they|he|she|the|this|a|an|no)\b/iu,
];

/** Said as the person starts talking with the agent directly. */
export function directEnterMessage(): string {
	return systemNotice(injected("direct_enter"));
}

/** Said as the person leaves direct talk. */
export function directLeaveMessage(): string {
	return systemNotice(injected("direct_leave"));
}

/** The leader's decision on the member's question (`escalation answer`). */
export function decidedMessage(
	speaker: MemberSpeaker,
	id: EscalationId,
	title: string,
	words: string,
	reason: string,
): string {
	return spokenBy(speaker, decidedWords(id, title, words, reason));
}

/** `decidedMessage`'s words, without the speaker: a leader's instruction. */
export function decidedWords(
	id: EscalationId,
	title: string,
	words: string,
	reason: string,
): string {
	return injected("decided", {
		ID: String(id),
		TITLE: title,
		WORDS: words,
		REASON: reason,
	});
}

/** The master's answer to the member's own escalation, which no leader reads: the master's instruction. */
export function answeredWords(
	id: EscalationId,
	title: string,
	answers: readonly PersonWords[],
): string {
	return injected("answered", {
		ID: String(id),
		TITLE: title,
		ANSWER: answers
			.flatMap(({ option, text }) => [
				...(option === undefined ? [] : [`「${option}」`]),
				...(text === "" || text === option ? [] : [text]),
			])
			.join(" "),
	});
}

/**
 * The screener returned an escalation to its writer, to be written again:
 * DevHub's notice (`systemNotice`, via the task's words from DevHub).
 */
export function returnedWords(
	id: EscalationId,
	title: string,
	why: string,
): string {
	return injected("sent_back", { ID: String(id), TITLE: title, WHY: why });
}

/**
 * The fact of `no_progress` (docs/orchestrator.md, "Who is told first"):
 * nothing about task `task` moved since its member's last turn, and the one
 * next step, with its workflow state's instruction when it has one.
 */
export function noProgressFact(
	task: { readonly id: TaskId; readonly title: string },
	workflow?: {
		readonly name: string;
		readonly instruction?: string | undefined;
	},
): string {
	return injected("no_progress", {
		TASK: String(task.id),
		TITLE: task.title,
		WORKFLOW:
			workflow === undefined
				? ""
				: ` (工程「${workflow.name}」${workflow.instruction === undefined || workflow.instruction === "" ? "" : `: ${workflow.instruction}`})`,
	});
}

/**
 * The one event DevHub tells task `task`'s member (docs/orchestrator.md,
 * "One event at a time"): its fact and next step (`fact`), alone in its
 * message; a gated task's `gated` (what it waits for) said first. `kind`:
 * the event's, when one can be muted (`escalation new --event`).
 */
export function eventMessage(
	task: { readonly id: TaskId; readonly title: string },
	fact: string,
	gated?: string,
	kind?: string,
): string {
	return systemNotice(
		[
			...(gated === undefined
				? []
				: [injected("not_your_turn", { TASK: String(task.id), WHY: gated })]),
			injected("task_event", {
				TASK: String(task.id),
				TITLE: task.title,
				EVENT: fact,
			}),
		].join("\n"),
		kind === undefined ? undefined : { task: task.id, kind },
	);
}
