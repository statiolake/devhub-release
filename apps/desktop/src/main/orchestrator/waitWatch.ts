/**
 * The watch on members that are counted as working
 * (`docs/orchestrator.md`, "A member waiting on background work"): every
 * `WAIT_CHECK_MS`, a short excerpt of the transcript of each is given to the
 * `quick_text` purpose's profile (`OrchestratorServicePorts.summarize`),
 * asking whether the member is making progress, waits on a background task
 * (its turn over) or waits in a foreground call (a sleep, a poll). Either wait
 * gets one message, worded to the case, with the three ways out. The excerpt
 * carries the tool lines (`activityExcerpt`).
 */

/** How often a working member is looked at: the least between two checks of it. */
export const WAIT_CHECK_MS = 10 * 60_000;

/** The most of the transcript's end the question carries. */
export const WAIT_EXCERPT_CHARS = 4_000;

export type WaitVerdict = "background" | "foreground" | "progress" | "unclear";

/** The question one member's activity is judged with (`activityExcerpt`). */
export function waitPrompt(excerpt: string): string {
	return [
		"You classify. Do not run tools. Reply with one word: BACKGROUND, FOREGROUND, PROGRESS or UNCLEAR.",
		"Below are the latest entries of a coding agent working on a task: its words, its tool calls (command, foreground or background, status, how long it has run) and the CLI's background task list.",
		"BACKGROUND: the agent ended its turn, or is idle, only to wait for a background task (a dev server, a watcher, a long build) while only background work runs.",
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
