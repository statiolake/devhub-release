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
 * The loop's nag (`docs/orchestrator.md`, "Nagging"): the task's member,
 * once per condition, told the ways out — continue, raise an escalation,
 * or report DevHub — with its workflow state's instruction, when it has one.
 */
export function nagMessage(
	task: {
		readonly id: number;
		readonly title: string;
		readonly issue?: string;
		readonly pulls?: readonly string[];
	},
	workflow?: {
		readonly name: string;
		readonly instruction?: string | undefined;
	},
): string {
	// A task with its Issue and no pull request: DevHub attaches the ones
	// GitHub relates to the Issue, so a member that made one is asked to
	// relate it.
	const linkPR =
		task.issue !== undefined && (task.pulls ?? []).length === 0
			? `\nPR を作成済みなら、PR の本文に Issue を閉じる参照 (Fixes ${task.issue}) を書くか Development で Issue に紐づけてください (DevHub が PR をタスクに付けます)。`
			: "";
	return spoken(
		SYSTEM_NOTICE,
		injected("nag", {
			TASK: String(task.id),
			TITLE: task.title,
			WORKFLOW:
				workflow === undefined
					? ""
					: `現在の工程は「${workflow.name}」です。${workflow.instruction ?? ""}\n`,
		}) + linkPR,
	);
}

/** The task's rows of the ledger to its member, in one message (`deliver`). */
export function eventsMessage(
	task: { readonly id: number; readonly title: string },
	events: readonly { readonly text: string }[],
	/**
	 * The task is gated (`docs/orchestrator.md`, "The loop"): what it waits
	 * for, said first — not its turn yet, and no escalation needed to wait.
	 */
	gated?: string,
): string {
	return spoken(
		SYSTEM_NOTICE,
		(gated === undefined
			? ""
			: `${injected("not_your_turn", { TASK: String(task.id), WHY: gated })}\n`) +
			injected("task_events", {
				TASK: String(task.id),
				TITLE: task.title,
				EVENTS: events.map((one) => one.text).join("\n"),
			}),
	);
}

export function workflowCorrectionMessage(id: number, outcome: string): string {
	return spoken(
		SYSTEM_NOTICE,
		injected("workflow_correction", { TASK: String(id), OUTCOME: outcome }),
	);
}
/**
 * To a member: a move of its task's Issue that a guard of the workflow
 * forbids, and what DevHub did (docs/orchestrator.md, "Guarded moves").
 */
export function workflowGuardMessage(
	id: number,
	what: string,
	outcome: string,
	step: string,
): string {
	return spoken(
		SYSTEM_NOTICE,
		injected("workflow_guard", {
			TASK: String(id),
			WHAT: what,
			OUTCOME: outcome,
			STEP: step,
		}),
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
