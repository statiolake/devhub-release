/**
 * Which session an argv goes on with, and how one is put there.
 *
 * A resumed Agent is an ordinary launch whose profile snapshot ends with what
 * the CLI's terminal mode is told — `--resume <id>` for Claude, `resume <id>`
 * for Codex. The same arguments go on with it in a terminal by hand
 * (`main/shell/agentCliTerminal.ts`). They are in the snapshot, so an Agent's
 * record says what it resumed, and a restart of DevHub reads the same answer
 * back from it.
 *
 * Structured mode reads that spelling where it has to differ: Claude's
 * stream-json takes `--resume` as it is, and Codex's `app-server` has no such
 * argument — it resumes by `thread/resume` — so `resumedSession` is the one
 * inverse, and the Codex launch takes the pair off its argv and hands the id
 * to its adapter (`codex/sessionArgs.ts`). Each CLI's words are in its own
 * folder; here is what is done with whichever CLI's it is.
 */

import { type SessionId, isSessionId } from "../../../model/ids.js";
import type { AgentProfile } from "../../../model/agentProfile.js";
import { CLAUDE_SESSION_WORDS } from "./claude/sessionArgs.js";
import { CODEX_SESSION_WORDS } from "./codex/sessionArgs.js";
import { OPENCODE_SESSION_WORDS } from "./opencode/launch.js";
import { listsSessions, type ResumableKind } from "./sessionReading.js";
import {
	sessionNamed,
	sessionPicks,
	type SessionWords,
} from "./sessionWords.js";

const WORDS: Readonly<Record<ResumableKind, SessionWords>> = {
	claude: CLAUDE_SESSION_WORDS,
	codex: CODEX_SESSION_WORDS,
	opencode: OPENCODE_SESSION_WORDS,
};

function wordsOf(kind: AgentProfile["kind"]): SessionWords {
	if (!listsSessions(kind))
		throw new Error(`a ${kind} Agent has no sessions to go on with`);
	return WORDS[kind];
}

/** How each CLI's terminal mode is told to go on with a session. */
export function resumeArgs(
	kind: AgentProfile["kind"],
	session: SessionId,
): readonly string[] {
	return [wordsOf(kind).resume, session];
}

/**
 * The CLI's argv for a session: `args` with every argument that picks a
 * session taken out, and `session` — the arguments that pick this one
 * (`resumeArgs`, a rewind's cut), or none for a new session — at the end.
 *
 * The one place a session is put into an argv: a launch that resumes, a
 * `/resume` and a rewind all compose theirs here, so an argv
 * that already picked a session (a resumed launch's record, a profile's own
 * `--continue`) never carries two for the CLI to choose between.
 */
export function withSession(
	kind: AgentProfile["kind"],
	args: readonly string[],
	session: readonly string[],
): readonly string[] {
	return [...sessionPicks(wordsOf(kind), args).rest, ...session];
}

/** What `args` end by resuming, as they say it: a profile's own may name no session's id. */
export function resumedWord(
	kind: AgentProfile["kind"],
	args: readonly string[],
): string | undefined {
	if (!listsSessions(kind)) return undefined;
	const session = args.at(-1);
	if (args.length < 2 || session === undefined) return undefined;
	return args.at(-2) === WORDS[kind].resume ? session : undefined;
}

/**
 * The session `resumeArgs` put at the end of `args`, if it put one there. A
 * GUI launch whose arguments name something that is no id is refused where it
 * starts (`AgentStarts`), so nothing here says it again.
 */
export function resumedSession(
	kind: AgentProfile["kind"],
	args: readonly string[],
): SessionId | undefined {
	const session = resumedWord(kind, args);
	return session !== undefined && isSessionId(session) ? session : undefined;
}

/**
 * The session `args` go on with, wherever in them it is named: the one resumed
 * or forked, with a rewind's cut after it or not. `resumedSession` is of a
 * launch that ends by resuming.
 */
export function pickedSession(
	kind: AgentProfile["kind"],
	args: readonly string[],
): SessionId | undefined {
	return sessionNamed(wordsOf(kind), args);
}
