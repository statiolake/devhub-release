/**
 * The words of a CLI's command line that pick the session it goes on with, as
 * its own folder says them (`claude/sessionArgs.ts`, `codex/sessionArgs.ts`,
 * `opencode/launch.ts`), and what is done with any CLI's.
 */

import { type SessionId, asSessionId } from "../../../model/ids.js";

/** One CLI's. */
export interface SessionWords {
	/** The word before a session's id, where its terminal mode is told to go on with one. */
	readonly resume: string;
	/** How many of `args` from `at` on pick a session: 0 when `args[at]` does not. */
	readonly taken: (args: readonly string[], at: number) => number;
}

/** Whether the word after `args[at]` can be its value: there is one, and it is no option. */
export function hasValueAfter(args: readonly string[], at: number): boolean {
	const next = args[at + 1];
	return next !== undefined && !next.startsWith("-");
}

/** What `args` end with after `word`, as what puts a session there writes it. */
export function endsWithAfter(
	args: readonly string[],
	word: string,
): string | undefined {
	return args.at(-2) === word ? args.at(-1) : undefined;
}

/** `args`, with what picks a session taken out: each pick apart, in its order. */
export function sessionPicks(
	words: SessionWords,
	args: readonly string[],
): {
	readonly rest: readonly string[];
	readonly picks: readonly (readonly string[])[];
} {
	const rest: string[] = [];
	const picks: (readonly string[])[] = [];
	for (let at = 0; at < args.length; at += 1) {
		const taken = words.taken(args, at);
		if (taken === 0) {
			rest.push(args[at]!);
			continue;
		}
		picks.push(args.slice(at, at + taken));
		at += taken - 1;
	}
	return { rest, picks };
}

/** The session `args` name after the CLI's resume word, wherever in them it is. */
export function sessionNamed(
	words: SessionWords,
	args: readonly string[],
): SessionId | undefined {
	const at = args.lastIndexOf(words.resume);
	return asSessionId(at === -1 ? undefined : args[at + 1]);
}
