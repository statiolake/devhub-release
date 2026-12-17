/**
 * The watch on members' turns (`docs/orchestrator.md`, "Members: illegal
 * waiting"): a turn in progress for a whole `WAIT_CHECK_MS`, or an ended
 * one whose background work is still listed (`agentWatched`), and each
 * interval after, has a short excerpt of its transcript given to the
 * `quick_text` purpose's profile (`OrchestratorServicePorts.summarize`),
 * asking whether the member is making progress, or its turn only waits —
 * on a background task, or in a foreground call (a sleep, a poll). Never
 * an idle member with nothing running, nor a turn waiting on the person. On either
 * wait DevHub acts, then tells (`OrchestratorService.#watchWaiting`): it
 * interrupts the member's turn when one runs — never its background work,
 * which goes on — then instructs it (`illegal_wait`, the task's
 * `instruction`): stop waiting and go on with other work or end the turn;
 * a wait that is the master's to decide is an escalation, a wait that is
 * genuinely needed a 困りごと (`trouble new`). One outstanding per member:
 * nothing more until it took a turn on it and its transcript changed.
 * Found waiting the same way again after that, it is not interrupted
 * twice: DevHub files a 困りごと itself (`waitAgainReport`) for the leader
 * and the master to check. The excerpt carries the tool lines
 * (`activityExcerpt`).
 */

/** How often a member is looked at: the least between two checks of it. */
export const WAIT_CHECK_MS = 10 * 60_000;

/** The most of the transcript's end the question carries. */
export const WAIT_EXCERPT_CHARS = 4_000;

export type WaitVerdict = "background" | "foreground" | "progress" | "unclear";

/** The question one member's activity is judged with (`activityExcerpt`). */
export function waitPrompt(excerpt: string): string {
	return [
		"You classify. Do not run tools. Reply with one word: BACKGROUND, FOREGROUND, PROGRESS or UNCLEAR.",
		"Below are the latest entries of a coding agent working on a task: its words, its tool calls (command, foreground or background, status, how long it has run) and the CLI's background task list.",
		"BACKGROUND: the agent only waits for a background task (a dev server, a watcher, a long build) — its turn still running just to check on it or wait for it to finish, or its turn ended with that task left running and nothing else being done — while only background work runs.",
		"FOREGROUND: the agent sits in a running tool call that only waits (a long sleep, a poll or watch loop) with no progress, unless what it waits for is genuinely needed and advancing.",
		"PROGRESS: it is doing the task's work (reading, editing, testing, asking, reporting). UNCLEAR: it cannot be told.",
		"---",
		excerpt.slice(-WAIT_EXCERPT_CHARS),
	].join("\n");
}

/** The verdict a reply gives; undefined when it names none. */
export function waitVerdict(reply: string): WaitVerdict | undefined {
	const word = /\b(BACKGROUND|FOREGROUND|PROGRESS|UNCLEAR)\b/iu.exec(
		reply,
	)?.[1];
	return word === undefined ? undefined : (word.toLowerCase() as WaitVerdict);
}

/**
 * What DevHub saw, as `illegal_wait` opens with it (`{WHY}`): the wait,
 * and whether it interrupted the turn (`interrupted`).
 */
export function waitWhy(
	verdict: "background" | "foreground",
	interrupted: boolean,
): string {
	if (verdict === "foreground")
		return interrupted
			? "sleep やポーリングで待つだけの呼び出しになっていたので、番を中断しました"
			: "sleep やポーリングで待つだけになっています";
	return interrupted
		? "バックグラウンドの作業を待つだけの番になっていたので、番を中断しました"
		: "番を終えたあと、バックグラウンドの作業を待つだけになっています";
}

/** How many characters of the transcript's end a repeated wait's report carries. */
const WAIT_REPORT_EXCERPT_CHARS = 1_500;

/**
 * The 困りごと DevHub files for a member told not to wait that waits the
 * same way again (`OrchestratorService.#waitAgain`): how it waits, why
 * DevHub thinks that wrong, and the evidence — for the leader and the
 * master to check, since the wait may be needed and DevHub wrong.
 */
export function waitAgainReport(
	name: string,
	task: number,
	verdict: "background" | "foreground",
	excerpt: string,
): string {
	const how =
		verdict === "background"
			? "バックグラウンドの作業 (dev server、watcher、長いビルドなど) が終わるのを待つだけで番を使っています"
			: "sleep やポーリングの呼び出しで待つだけになっています";
	return [
		`メンバー ${name} (%${String(task)}) は${how}が、待つあいだタスクの作業が進まないので、間違った待ち方だと思います。待たないように一度伝えたあとも、同じ待ち方に戻りました。DevHub は二度目の中断はしていません。`,
		"",
		"この待ちが本当に必要なら、DevHub の判定の誤りです。リーダーとマスターで確かめてください。",
		"",
		`判定: ${verdict.toUpperCase()}`,
		"",
		"直近のようす:",
		"```",
		excerpt.slice(-WAIT_REPORT_EXCERPT_CHARS),
		"```",
	].join("\n");
}
