/**
 * Which session an argv goes on with, and how one is put there.
 *
 * A resumed Agent is an ordinary launch whose profile snapshot ends with the
 * terminal mode's own resume (`docs/agent-gui.md`), so an Agent's record says
 * what it resumed, and a restart of DevHub reads the same answer back from it.
 *
 * Codex's `app-server` has no such argument: its launch takes the pair off its
 * argv (`codex/sessionArgs.ts`).
 */

import { type SessionNameKind } from "../../../model/agentProfile.js";
import { type SessionId, asSessionId } from "../../../model/ids.js";
import type { AgentProfile } from "../../../model/agentProfile.js";
import { CLAUDE_SESSION_WORDS, forkArgs } from "./claude/sessionArgs.js";
import { CODEX_SESSION_WORDS } from "./codex/sessionArgs.js";
import { OPENCODE_SESSION_WORDS } from "./opencode/launch.js";
import { listsSessions } from "./sessionReading.js";
import {
	endsWithAfter,
	sessionNamed,
	sessionPicks,
	SIDE_ARG,
	type SessionWords,
} from "./sessionWords.js";

const WORDS: Readonly<Record<SessionNameKind, SessionWords>> = {
	claude: CLAUDE_SESSION_WORDS,
	codex: CODEX_SESSION_WORDS,
	opencode: OPENCODE_SESSION_WORDS,
};

function wordsOf(kind: AgentProfile["kind"]): SessionWords {
	if (!listsSessions(kind))
		throw new Error(`a ${kind} Agent has no sessions to go on with`);
	return WORDS[kind];
}

export function resumeArgs(
	kind: AgentProfile["kind"],
	sessionId: SessionId,
): readonly string[] {
	return [wordsOf(kind).resume, sessionId];
}

/** The arguments that begin a session off `sessionId`, as it is now. */
export function sideArgs(
	kind: AgentProfile["kind"],
	sessionId: SessionId,
): readonly string[] {
	return kind === "claude" ? forkArgs(sessionId) : [SIDE_ARG, sessionId];
}

export type CliArguments = Pick<AgentProfile, "kind" | "args">;

/**
 * `args` with every argument that picks a session taken out, and `session` —
 * the arguments that pick this one (`resumeArgs`, a rewind's cut), or none for
 * a new session — at the end.
 *
 * The one place a session is put into an argv, so one that already picked a
 * session (a resumed launch's record, a profile's own `--continue`) never
 * carries two for the CLI to choose between.
 */
export function withSession(
	cli: CliArguments,
	session: readonly string[],
): readonly string[] {
	return [...sessionPicks(wordsOf(cli.kind), cli.args).rest, ...session];
}

/**
 * What `args` end by resuming, as they say it: a profile's own may name no
 * session's id.
 */
export function resumedWord(cli: CliArguments): string | undefined {
	if (!listsSessions(cli.kind)) return undefined;
	return endsWithAfter(cli.args, WORDS[cli.kind].resume);
}

/**
 * The session `args` end by resuming. A GUI launch whose arguments name
 * something that is no id is refused where it starts (`AgentStarts`), so
 * nothing here says it again.
 */
export function resumedSession(cli: CliArguments): SessionId | undefined {
	return asSessionId(resumedWord(cli));
}

/**
 * The session `args` go on with, wherever in them it is named: the one resumed
 * or forked, with a rewind's cut after it or not.
 */
export function pickedSession(cli: CliArguments): SessionId | undefined {
	return sessionNamed(wordsOf(cli.kind), cli.args);
}
