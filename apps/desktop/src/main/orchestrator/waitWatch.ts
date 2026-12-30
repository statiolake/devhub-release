/**
 * The watch on members' turns (`docs/orchestrator.md`, "Members: illegal
 * waiting"): the question the `quick_text` purpose's profile judges a member's
 * activity with, and the words of what is done on it. When a turn is looked at,
 * and what DevHub does then, is `WaitChecks`'s.
 */

import { openingOf, wordAmong } from "../../model/replyWord.js";
import { fencedCode } from "../../model/markdownCode.js";
import { endTo } from "../../model/cutText.js";
import {
	WAIT_CHECK_MS,
	WAIT_VERDICTS,
	type OnlyWaits,
	type WaitVerdict,
} from "../../model/waitVerdict.js";
import { taskMark, type TaskNumber } from "../../model/orchestrationNumbers.js";

/** From the transcript's end. */
export const WAIT_EXCERPT_CHARS = 4_000;

/** `BACKGROUND, … or UNCLEAR`. */
const VERDICT_WORDS = WAIT_VERDICTS.map((one) => one.toUpperCase())
	.join(", ")
	.replace(/, (\w+)$/u, " or $1");

/** `excerpt`: with the tool lines (`activityExcerpt`). */
export function waitPrompt(excerpt: string): string {
	return [
		`You classify. Reply with one word: ${VERDICT_WORDS}.`,
		`Below are the latest entries of a coding agent working on a task: its words, its tool calls (command, foreground or background, status, how long it has run) and the CLI's background task list. DevHub looks at it every ${String(WAIT_CHECK_MS / 60_000)} minutes: BACKGROUND and FOREGROUND interrupt the agent and tell it not to wait, every other answer leaves it alone until the next look.`,
		"First decide whether it only waits, or works. PROGRESS: it is doing the task's work (reading, editing, testing, asking, reporting).",
		'A call of `devhub --tell agent child --text "…"` is no wait, in the foreground or the background: another agent does part of the task\'s work in it. Judge it PROGRESS.',
		"If it only waits, decide whether the wait is legitimate. NEEDED: it waits for something the task cannot do without, that is running now and ends by itself: a training run or a batch job it started, a long build or test run, CI, a workflow or a deployment. It is legitimate however long it has taken, in the foreground or the background, as long as there is no sign that it died or hangs.",
		"A wait is illegitimate when it stalls the task for nothing, or can never end: letting time pass (until tomorrow, until some hour), a deadlock on itself (waiting for its own pull request to be merged, for its own task to be closed, for an answer to a question it never raised, for a person or another agent nobody asked), a process that never ends by itself (a dev server, a watcher, `tail -f`), or something that has already ended, failed or hung.",
		"BACKGROUND: such an illegitimate wait on background work: its turn runs only to check on it, or ended with it left running and nothing else being done. FOREGROUND: such an illegitimate wait inside a running tool call (a long sleep, a poll or watch loop).",
		"UNCLEAR: it cannot be told.",
		"---",
		endTo(excerpt, WAIT_EXCERPT_CHARS),
	].join("\n");
}

/** Undefined when the reply opens with none. */
export function waitVerdict(reply: string): WaitVerdict | undefined {
	return wordAmong(WAIT_VERDICTS, openingOf(reply)?.word);
}

/** What makes a wait, or the work waited for, a wrong one. */
const NEEDLESS = "終わる見込みのない、またはタスクに要らない";

/** As `illegal_wait` opens with it (`{WHY}`). */
export function waitWhy(verdict: OnlyWaits, interrupted: boolean): string {
	const what =
		verdict === "foreground"
			? "待ち (sleep やポーリング) だけの呼び出し"
			: "バックグラウンドの作業を待つだけの番";
	if (interrupted) return `${NEEDLESS}${what}に見えたので、番を中断しました`;
	return verdict === "foreground"
		? `${NEEDLESS}待ち (sleep やポーリング) だけになっているように見えます`
		: `番を終えたあと、${NEEDLESS}バックグラウンドの作業を待つだけになっているように見えます`;
}

/** From the transcript's end. */
const WAIT_REPORT_EXCERPT_CHARS = 1_500;

/** `wait_again`'s 困りごと: the wait may be needed, and DevHub wrong. */
export function waitAgainReport(
	name: string,
	task: TaskNumber,
	verdict: OnlyWaits,
	excerpt: string,
): string {
	const how =
		verdict === "background"
			? "バックグラウンドの作業 (dev server、watcher、長いビルドなど) が終わるのを待つだけで番を使っています"
			: "sleep やポーリングの呼び出しで待つだけになっています";
	return [
		`メンバー ${name} (${taskMark(task)}) は${how}が、終わる見込みがないか、タスクに要らない待ちに見えるので、間違った待ち方だと思います。待たないように一度伝えたあとも、同じ待ち方に戻りました。DevHub は二度目の中断はしていません。`,
		"",
		"タスクに必要で、いま動いていて、ひとりでに終わるもの (機械学習の学習、長いビルドやテスト、CI、ワークフロー) を待っているなら、DevHub の判定の誤りです。リーダーとマスターで確かめてください。",
		"",
		`判定: ${verdict.toUpperCase()}`,
		"",
		"直近のようす:",
		fencedCode(endTo(excerpt, WAIT_REPORT_EXCERPT_CHARS)),
	].join("\n");
}
