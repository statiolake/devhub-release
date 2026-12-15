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
 * interrupts the member's turn, stops its running call and every background
 * task its CLI lists, then instructs it (`illegal_wait`, the task's
 * `instruction`): do not wait — escalate, or go on with other work. One
 * outstanding per member: nothing more until it took a turn on it and its
 * transcript changed. The excerpt carries the tool lines (`activityExcerpt`).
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
