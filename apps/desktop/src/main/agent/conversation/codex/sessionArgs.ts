/**
 * Codex's words that pick a thread, and what a launch's become in
 * `app-server` mode, which has none: it resumes by `thread/resume` and forks by
 * `thread/fork`, so its argv has the words taken off and the adapter is handed
 * the thread.
 */

import {
	hasValueAfter,
	sessionPicks,
	SIDE_ARG,
	type SessionWords,
} from "../sessionWords.js";
import type { CodexAdapterOptions } from "./adapter.js";
import { appServerArgs } from "./argv.js";

const RESUME = "resume";

const CODEX_FORK_ARG = "fork";

export const CODEX_SESSION_WORDS: SessionWords = {
	resume: RESUME,
	// `fork <thread>` picks a new thread off that one: a fork going on with its
	// own thread no longer forks.
	taken(args, at) {
		const word = args[at];
		if (word === SIDE_ARG) return 2;
		if (word !== RESUME && word !== CODEX_FORK_ARG) return 0;
		const last = word === RESUME && args[at + 1] === "--last";
		return last || hasValueAfter(args, at) ? 2 : 1;
	},
};

/**
 * The one place a GUI Codex argv is made from a profile's, for the host's CLI,
 * its restarts and a listing alike.
 *
 * The session's arguments are taken out wherever they are, not only at the end:
 * a launch puts others after them (`withProjectTrust`), and one left in would
 * start Codex's terminal UI (`appServerArgs`).
 */
export function codexStructuredArgs(args: readonly string[]): Pick<
	CodexAdapterOptions,
	"resumeThreadId" | "forkThreadId" | "side"
> & {
	readonly args: readonly string[];
} {
	const { rest, picks } = sessionPicks(CODEX_SESSION_WORDS, args);
	if (picks.length > 1)
		throw new Error(
			`DevHub bug: the Codex argv ${JSON.stringify(args)} picks ${String(picks.length)} threads (${picks.map((one) => one.join(" ")).join(", ")}); one argv picks at most one (withSession)`,
		);
	const [word, thread] = picks[0] ?? [];
	if (word !== undefined && (thread === undefined || thread.startsWith("-")))
		throw new Error(
			`a GUI Codex Agent goes on with a thread by its id, and ${JSON.stringify(args)} has \`${picks[0]!.join(" ")}\`: app-server has no such argument`,
		);
	return {
		args: appServerArgs(rest),
		resumeThreadId: word === RESUME ? thread : undefined,
		forkThreadId:
			word === CODEX_FORK_ARG || word === SIDE_ARG ? thread : undefined,
		side: word === SIDE_ARG,
	};
}
