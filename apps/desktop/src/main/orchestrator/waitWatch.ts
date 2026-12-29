/**
 * The watch on members' turns (`docs/orchestrator.md`, "Members: illegal
 * waiting"): a turn in progress for a whole `WAIT_CHECK_MS`, or an ended
 * one whose background work is still listed (`agentWatched`), and each
 * interval after, has a short excerpt of its transcript given to the
 * `quick_text` purpose's profile (`OrchestratorServicePorts.summarize`),
 * asking whether the member is making progress, waits for something its
 * work needs and that ends by itself (a training run, CI, a workflow:
 * NEEDED, left alone and looked at again), or waits as it must not — on
 * background work, or in a foreground call (a sleep, a poll): time let
 * pass, its own pull request's merge, a server that never ends. Never
 * an idle member with nothing running, nor a turn waiting on the person. On an
 * illegitimate wait DevHub acts, then tells (`WaitChecks.watchWaiting`): it
 * interrupts the member's turn when one runs — never its background work,
 * which goes on — then instructs it (`illegal_wait`, the task's
 * `instruction`): stop waiting and go on with other work or end the turn;
 * a wait that is the master's to decide is an escalation, one DevHub
 * misjudged a 困りごと (`trouble new`). One outstanding per member:
 * nothing more until it took a turn on it and its transcript changed.
 * Found waiting the same way again after that, it is not interrupted
 * twice: DevHub files a 困りごと itself (`waitAgainReport`) for the leader
 * and the master to check. The excerpt carries the tool lines
 * (`activityExcerpt`).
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
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import { WAITABLE } from "../../model/injectedTexts.js";

/** The most of the transcript's end the question carries. */
export const WAIT_EXCERPT_CHARS = 4_000;

/** The verdicts as the question asks for one: `BACKGROUND, … or UNCLEAR`. */
const VERDICT_WORDS = WAIT_VERDICTS.map((one) => one.toUpperCase())
	.join(", ")
	.replace(/, (\w+)$/u, " or $1");

/** The question one member's activity is judged with (`activityExcerpt`). */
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

/** The verdict a reply gives; undefined when it opens with none. */
export function waitVerdict(reply: string): WaitVerdict | undefined {
	return wordAmong(WAIT_VERDICTS, openingOf(reply)?.word);
}

/** What makes a wait, or the work waited for, a wrong one. */
const NEEDLESS = "終わる見込みのない、またはタスクに要らない";

/**
 * What DevHub saw, as `illegal_wait` opens with it (`{WHY}`): the wait,
 * and whether it interrupted the turn (`interrupted`).
 */
export function waitWhy(verdict: OnlyWaits, interrupted: boolean): string {
	if (verdict === "foreground")
		return `${NEEDLESS}待ち (sleep やポーリング) だけ${interrupted ? "の呼び出しに見えたので、番を中断しました" : "になっているように見えます"}`;
	return interrupted
		? `${NEEDLESS}バックグラウンドの作業を待つだけの番に見えたので、番を中断しました`
		: `番を終えたあと、${NEEDLESS}バックグラウンドの作業を待つだけになっているように見えます`;
}

/** How many characters of the transcript's end a repeated wait's report carries. */
const WAIT_REPORT_EXCERPT_CHARS = 1_500;

/**
 * The 困りごと DevHub files for a member told not to wait that waits the
 * same way again (`WaitChecks.#waitAgain`): how it waits, why
 * DevHub thinks that wrong, and the evidence — for the leader and the
 * master to check, since the wait may be needed and DevHub wrong.
 */
export function waitAgainReport(
	name: string,
	task: TaskId,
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
		`${WAITABLE} を待っているなら、DevHub の判定の誤りです。リーダーとマスターで確かめてください。`,
		"",
		`判定: ${verdict.toUpperCase()}`,
		"",
		"直近のようす:",
		fencedCode(endTo(excerpt, WAIT_REPORT_EXCERPT_CHARS)),
	].join("\n");
}
