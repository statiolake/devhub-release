/**
 * The words of a CLI's command line that pick the session it goes on with, as
 * its own folder says them, and what is done with any CLI's.
 */

import { type SessionId, asSessionId } from "../../../model/ids.js";

export interface SessionWords {
	/** The word before a session's id, where its terminal mode is told to go on with one. */
	readonly resume: string;
	/** How many of `args` from `at` on pick a session: 0 when `args[at]` does not. */
	readonly taken: (args: readonly string[], at: number) => number;
}

/**
 * `--devhub-side <session>`: a new session off that one, whose past is not
 * drawn. For a CLI told its session in its protocol, so that no CLI is handed
 * it.
 */
export const SIDE_ARG = "--devhub-side";

/** The session `args` go off, and `args` without saying so. */
export function sideOf(args: readonly string[]): {
	readonly rest: readonly string[];
	readonly session: SessionId | undefined;
} {
	const at = args.indexOf(SIDE_ARG);
	return at === -1
		? { rest: args, session: undefined }
		: {
				rest: args.toSpliced(at, 2),
				session: asSessionId(args[at + 1]),
			};
}

export function hasValueAfter(args: readonly string[], at: number): boolean {
	const next = args[at + 1];
	return next !== undefined && !next.startsWith("-");
}

export function endsWithAfter(
	args: readonly string[],
	word: string,
): string | undefined {
	return args.at(-2) === word ? args.at(-1) : undefined;
}

/** Each pick apart, in its order. */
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

/** Wherever in `args` it is. */
export function sessionNamed(
	words: SessionWords,
	args: readonly string[],
): SessionId | undefined {
	const at = args.lastIndexOf(words.resume);
	return asSessionId(at === -1 ? undefined : args[at + 1]);
}
