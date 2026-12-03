/**
 * Every text DevHub itself puts into a worker's conversation, in one place.
 *
 * The team is an organisation, and each worker-bound text says who speaks,
 * by role, as its first words (`<role>より: `, or `システム通知: `):
 *
 * - マスター: the person — their own words and answers, quoted;
 * - リーダー: the router (the orchestrator's own session) and every fork of
 *   it — a handler is a fork, so it shares the leader's mind and name;
 * - システム通知: DevHub's own rule-based notice no role owns.
 *
 * The worker is a メンバー; the master's word wins (its skill says so).
 * Nobody but the master speaks in the person's name: a decision taken
 * for the person is the leader's, said as theirs.
 * `workerMessages.test.ts` holds every builder here to these rules. Each
 * text is the person's to replace by name (`model/injectedTexts.ts`).
 */

import { injected } from "../../model/injectedTexts.js";
import { commentText, type ReviewComment } from "../../model/review.js";
import type { Breach } from "./events.js";

export const MASTER = "マスター";
export const LEADER = "リーダー";
export const SYSTEM_NOTICE = "システム通知";

/** Every speaker a worker-bound text may start with. */
export const WORKER_SPEAKERS = [MASTER, LEADER, SYSTEM_NOTICE] as const;
export type WorkerSpeaker = (typeof WORKER_SPEAKERS)[number];

/** `text`, said by `speaker`. */
export function spoken(speaker: WorkerSpeaker, text: string): string {
	return `${injected(
		speaker === MASTER
			? "master_prefix"
			: speaker === LEADER
				? "leader_prefix"
				: "system_prefix",
	)}${text}`;
}

/** The speaker of an answer DevHub's orchestrator side gave. */
export function answererOf(_kind: "router" | "handler"): WorkerSpeaker {
	return LEADER;
}

/**
 * The old vague framings, gone from every worker-bound text: who speaks is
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

/** Said as the person starts talking with the agent directly. */
export function directEnterMessage(): string {
	return spoken(SYSTEM_NOTICE, injected("direct_enter"));
}

/** Said as the person leaves direct mode. */
export function directLeaveMessage(): string {
	return spoken(SYSTEM_NOTICE, injected("direct_leave"));
}

function executedLine(executed: string | undefined): string {
	return executed === undefined ? "" : `実行済み: ${executed}\n`;
}

/** The person took the recommendation as it was ("yes", no words). */
export function recommendationTakenMessage(
	id: number,
	title: string,
	recommendation: string,
	executed: string | undefined,
): string {
	return spoken(
		MASTER,
		injected("recommendation_taken", {
			ID: String(id),
			TITLE: title,
			RECOMMENDATION: recommendation,
			EXECUTED: executedLine(executed),
		}),
	);
}

/** The person's own words to the worker's question, as typed. */
export function wordsAnswerMessage(
	id: number,
	title: string,
	words: string,
	option: string | undefined,
): string {
	return spoken(
		MASTER,
		injected("words_answer", {
			ID: String(id),
			TITLE: title,
			OPTION: option === undefined ? "" : ` (選択肢「${option}」)`,
			WORDS: words,
		}),
	);
}

/** The leader's decision on the worker's question (`escalation answer`). */
export function decidedMessage(
	speaker: WorkerSpeaker,
	id: number,
	title: string,
	words: string,
	reason: string,
	executed: string | undefined,
): string {
	return spoken(
		speaker,
		injected("decided", {
			ID: String(id),
			TITLE: title,
			WORDS: words,
			REASON: reason,
			EXECUTED: executedLine(executed),
		}),
	);
}

/** The leader returned an escalation to its writer, to be written again. */
export function returnedMessage(
	id: number,
	title: string,
	why: string,
): string {
	return spoken(
		LEADER,
		injected("returned", { ID: String(id), TITLE: title, WHY: why }),
	);
}

/**
 * DevHub's notice asking a member to address an outstanding task condition.
 */
export function taskHandlingMessage(
	task: { readonly id: number; readonly title: string },
	breach?: Breach,
): string {
	const pullRequests = breach?.pullRequests;
	const workflow = breach?.workflow;
	if (workflow !== undefined)
		return spoken(
			SYSTEM_NOTICE,
			injected("workflow_handling", {
				TASK: String(task.id),
				TITLE: task.title,
				STATE: workflow.name,
				INSTRUCTION:
					workflow.instruction === undefined ? "" : `\n${workflow.instruction}`,
			}),
		);
	if (pullRequests !== undefined) {
		const actions = [];
		if (pullRequests.failingChecks.length > 0)
			actions.push(
				`- CI: ${pullRequests.failingChecks.join("、")} の失敗したチェックのログを確認し、原因を直してください。`,
			);
		if (pullRequests.unresolvedThreads.length > 0)
			actions.push(
				`- レビュー: ${pullRequests.unresolvedThreads.join("、")} の未解決スレッドを読み、必要な修正や返信をして解決してください。`,
			);

		return spoken(
			SYSTEM_NOTICE,
			injected("task_pr_handling", {
				TASK: String(task.id),
				TITLE: task.title,
				ACTIONS: actions.join("\n"),
			}),
		);
	}

	const prompt = injected("missing_escalation", {
		TASK: String(task.id),
		TITLE: task.title,
	});
	const reason = breach?.reasons?.some((one) => one !== "not_blocked")
		? breach.onset
		: undefined;
	return spoken(
		SYSTEM_NOTICE,
		reason === undefined ? prompt : `${prompt}\n確認された状態: ${reason}`,
	);
}

export function workflowCorrectionMessage(id: number, outcome: string): string {
	return spoken(
		SYSTEM_NOTICE,
		injected("workflow_correction", { TASK: String(id), OUTCOME: outcome }),
	);
}

/** The master's one comment from the レビュー tab, or a question about code. */
export function reviewCommentMessage(
	root: string,
	comment: ReviewComment,
): string {
	return spoken(
		MASTER,
		injected(
			comment.kind === "question" ? "review_question" : "review_comment",
			{
				ROOT: root,
				COMMENT: commentText(comment),
			},
		),
	);
}

/** The master's review: its summary, and every pending comment in it. */
export function reviewSubmittedMessage(
	root: string,
	summary: string,
	comments: readonly ReviewComment[],
): string {
	const said = summary.trim();
	return spoken(
		MASTER,
		injected("review_submitted", {
			ROOT: root,
			COUNT: String(comments.length),
			SUMMARY: said === "" ? "" : `${said}\n\n`,
			COMMENTS: comments.map(commentText).join("\n\n"),
		}),
	);
}
