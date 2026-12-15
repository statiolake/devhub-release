/**
 * Every text DevHub itself puts into a member's conversation, in one place.
 *
 * The team is an organisation, and each member-bound text says who speaks,
 * by role, as its first words (`<role>より: `, or `システム通知: `):
 *
 * - マスター: the person — their own words and answers, quoted;
 * - リーダー: the router (the orchestrator's own session) and every fork of
 *   it — a leader turn is a fork, so it shares the leader's mind and name;
 * - システム通知: DevHub's own rule-based notice no role owns.
 *
 * The member is a メンバー; the master's word wins (its skill says so).
 * Nobody but the master speaks in the person's name: a decision taken
 * for the person is the leader's, said as theirs.
 * `memberMessages.test.ts` holds every builder here to these rules. Each
 * text is the person's to replace by name (`model/injectedTexts.ts`).
 */

import { injected } from "../../model/injectedTexts.js";

export const MASTER = "マスター";
export const LEADER = "リーダー";
export const SYSTEM_NOTICE = "システム通知";

/** Every speaker a member-bound text may start with. */
export const MEMBER_SPEAKERS = [MASTER, LEADER, SYSTEM_NOTICE] as const;
export type MemberSpeaker = (typeof MEMBER_SPEAKERS)[number];

/** `text`, said by `speaker`. */
export function spoken(speaker: MemberSpeaker, text: string): string {
	return `${injected(
		speaker === MASTER
			? "master_prefix"
			: speaker === LEADER
				? "leader_prefix"
				: "system_prefix",
	)}${text}`;
}

/** The speaker of an answer DevHub's orchestrator side gave. */
export function answererOf(_kind: "router" | "handler"): MemberSpeaker {
	return LEADER;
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

/**
 * Said with the first message of a member started for a task on a profile
 * of `[orchestrator] plan_first` (`planFirstProfile`): settle a large
 * change's plan with the leader first. Every other member is not told.
 */
export function planFirstMessage(): string {
	return spoken(SYSTEM_NOTICE, injected("plan_first"));
}

/** Said as the person starts talking with the agent directly. */
export function directEnterMessage(): string {
	return spoken(SYSTEM_NOTICE, injected("direct_enter"));
}

/** Said as the person leaves direct talk. */
export function directLeaveMessage(): string {
	return spoken(SYSTEM_NOTICE, injected("direct_leave"));
}

/** The leader's decision on the member's question (`escalation answer`). */
export function decidedMessage(
	speaker: MemberSpeaker,
	id: number,
	title: string,
	words: string,
	reason: string,
): string {
	return spoken(speaker, decidedWords(id, title, words, reason));
}

/** `decidedMessage`'s words, without the speaker: a leader's instruction. */
export function decidedWords(
	id: number,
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

/** The leader returned an escalation to its writer, to be written again. */
export function returnedMessage(
	id: number,
	title: string,
	why: string,
): string {
	return spoken(LEADER, returnedWords(id, title, why));
}

/** `returnedMessage`'s words, without the speaker: a leader's instruction. */
export function returnedWords(id: number, title: string, why: string): string {
	return injected("sent_back", { ID: String(id), TITLE: title, WHY: why });
}

/**
 * The fact of `no_progress` (docs/orchestrator.md, "Who is told first"):
 * nothing about task `task` moved since its member's last turn, with its
 * workflow state's instruction when it has one. What to do about it is the
 * member's skill's (the standing rule), never this text's.
 */
export function noProgressFact(
	task: { readonly id: number; readonly title: string },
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
 * "One event at a time"): its fact, as read (`fact`), alone in its
 * message; a gated task's `gated` (what it waits for) said first.
 */
export function eventMessage(
	task: { readonly id: number; readonly title: string },
	fact: string,
	gated?: string,
): string {
	return spoken(
		SYSTEM_NOTICE,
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
	);
}

/**
 * To a member stopped at its CLI's usage limit, once the limit has reset
 * (docs/orchestrator.md, "Usage limits"): go on where it stopped.
 */
export function limitResumeMessage(
	task: { readonly id: number; readonly title: string },
	cli: string,
): string {
	return spoken(
		SYSTEM_NOTICE,
		injected("limit_resume", {
			TASK: String(task.id),
			TITLE: task.title,
			CLI: cli,
		}),
	);
}

/**
 * To the member 「閉じて開き直す」 started afresh: take the task over from
 * `from`, which stopped at its CLI's usage limit.
 */
export function reopenMessage(
	task: { readonly id: number; readonly title: string },
	from: string,
): string {
	return spoken(
		SYSTEM_NOTICE,
		injected("limit_reopen", {
			TASK: String(task.id),
			TITLE: task.title,
			FROM: from,
		}),
	);
}
