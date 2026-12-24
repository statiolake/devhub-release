/**
 * Codex's words that pick a thread, and what a launch's become in
 * `app-server` mode, which has none: it resumes by `thread/resume` and forks by
 * `thread/fork`, so its argv has the words taken off and the adapter is handed
 * the thread.
 */

import type { SessionId } from "../../../../model/ids.js";
import {
	hasValueAfter,
	sessionPicks,
	type SessionWords,
} from "../sessionWords.js";
import { appServerArgs } from "./argv.js";

const RESUME = "resume";

/**
 * The argument that makes a Codex launch a fork of a thread, before the
 * thread's id: `codex fork <thread>`, as the CLI spells it. A GUI Agent's
 * host takes it out of `app-server`'s argv, and the adapter forks the
 * thread in the handshake (`thread/fork`).
 */
export const CODEX_FORK_ARG = "fork";

export const CODEX_SESSION_WORDS: SessionWords = {
	resume: RESUME,
	// `fork <thread>` picks a new thread off that one: a fork going on with its
	// own thread no longer forks.
	taken(args, at) {
		const word = args[at];
		if (word !== RESUME && word !== CODEX_FORK_ARG) return 0;
		const last = word === RESUME && args[at + 1] === "--last";
		return last || hasValueAfter(args, at) ? 2 : 1;
	},
};

/** The arguments that fork Codex `thread` (`CODEX_FORK_ARG`), last in an argv. */
export function codexForkArgs(thread: SessionId): readonly string[] {
	return [CODEX_FORK_ARG, thread];
}

/** The thread `codexForkArgs` put at the end of `args`, if it put one there. */
export function forkedCodexThread(args: readonly string[]): string | undefined {
	const thread = args.at(-1);
	if (args.length < 2 || thread === undefined) return undefined;
	return args.at(-2) === CODEX_FORK_ARG ? thread : undefined;
}

/**
 * A Codex launch's argv in `app-server` mode, and the thread it resumes or
 * forks (`codexForkArgs`): the one place a GUI Codex argv is made from a
 * profile's, for the host's CLI, its restarts and a listing alike.
 *
 * The session's arguments are taken out wherever they are, not only at the
 * end: what is put after them at a launch (the project's trust,
 * `withProjectTrust`) left `resume <thread>` in the argv before
 * `app-server`, and `codex resume <thread> … app-server` is Codex's terminal
 * UI resuming the thread with "app-server" as its prompt, which on a host's
 * pipe says "stdin is not a terminal" and exits.
 */
export function codexStructuredArgs(args: readonly string[]): {
	readonly args: readonly string[];
	readonly resumeThreadId: string | undefined;
	readonly forkThreadId: string | undefined;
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
		forkThreadId: word === CODEX_FORK_ARG ? thread : undefined,
	};
}
