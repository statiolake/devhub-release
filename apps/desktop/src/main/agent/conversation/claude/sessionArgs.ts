/**
 * Claude's flags that pick a session: what is taken out of an argv that is
 * put on another (`withSession`), each by the name of what it picks.
 */

import type { SessionId } from "../../../../model/ids.js";
import {
	hasValueAfter,
	sessionNamed,
	type SessionWords,
} from "../sessionWords.js";

const RESUME = "--resume";
const RESUME_AT = "--resume-session-at";
const FORK_SESSION = "--fork-session";

/** Each flag, by the SDK option that is it, and whether a value follows it. */
const FLAGS = {
	// Without a value it asks which, in the terminal alone.
	[RESUME]: { option: "resume", value: "optional" },
	"-r": { option: "resume", value: "optional" },
	[RESUME_AT]: { option: "resumeSessionAt", value: "always" },
	"--resume-drops-turn": { option: "resumeDropsTurn", value: "optional" },
	// A new session off the one resumed: a fork going on with its own session
	// (a restart, a rewind) no longer forks.
	[FORK_SESSION]: { option: "forkSession", value: "never" },
	"--continue": { option: "continue", value: "never" },
	"-c": { option: "continue", value: "never" },
	"--session-id": { option: "sessionId", value: "always" },
} as const;

type SessionFlag = (typeof FLAGS)[keyof typeof FLAGS];

/** One of them in an argv. */
export type ClaudeSessionPick = {
	/** How many of the argv's words it is. */
	readonly words: 1 | 2;
} & (
	| { readonly option: Extract<SessionFlag, { value: "never" }>["option"] }
	| {
			readonly option: Exclude<SessionFlag, { value: "never" }>["option"];
			/** Undefined: none is given. */
			readonly value: string | undefined;
	  }
);

/** The flag that picks a session at `at` of Claude's `args`; undefined: another word is there. */
export function claudeSessionPick(
	args: readonly string[],
	at: number,
): ClaudeSessionPick | undefined {
	const word = args[at]!;
	const equals = word.startsWith("--") ? word.indexOf("=") : -1;
	const flag = equals === -1 ? word : word.slice(0, equals);
	if (!Object.hasOwn(FLAGS, flag)) return undefined;
	const known = FLAGS[flag as keyof typeof FLAGS];
	if (known.value === "never") return { option: known.option, words: 1 };
	const { option } = known;
	if (equals !== -1) return { option, words: 1, value: word.slice(equals + 1) };
	const follows =
		known.value === "always" ? at + 1 < args.length : hasValueAfter(args, at);
	return follows
		? { option, words: 2, value: args[at + 1] }
		: { option, words: 1, value: undefined };
}

export const CLAUDE_SESSION_WORDS: SessionWords = {
	resume: RESUME,
	taken: (args, at) => claudeSessionPick(args, at)?.words ?? 0,
};

/** The arguments that resume `session` as it was up to its message `cut`: a rewind's. */
export function cutArgs(session: SessionId, cut: string): readonly string[] {
	return [RESUME, session, RESUME_AT, cut];
}

/**
 * Claude's arguments that fork `session` rather than resume it: a new session id
 * (`--fork-session`), the original's conversation. `--fork-session` comes
 * last, so nothing reading the argv takes the fork for a launch that resumed
 * the original (`resumedSession`).
 */
export function forkArgs(session: SessionId): readonly string[] {
	return [RESUME, session, FORK_SESSION];
}

/** Whether Claude's `args` fork a session they name (`forkArgs`), whatever follows them. */
export function forksClaudeSession(args: readonly string[]): boolean {
	return (
		sessionNamed(CLAUDE_SESSION_WORDS, args) !== undefined &&
		args.includes(FORK_SESSION)
	);
}
