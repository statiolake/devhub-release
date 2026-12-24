/**
 * A bare GUI Agent (`[[agent_profiles]] bare = true`, `docs/agent-gui.md`,
 * "Bare profiles"): a session started with no tools and the least of a
 * system prompt, for a question that needs only words — the fastest and
 * cheapest a model answers. "Bare" only takes away: the model and effort
 * are the profile's own (its arguments, `[agents.<cli>]`).
 *
 * Every launch of such a profile takes away, through each CLI's public
 * surface only:
 *
 * - DevHub's own additions: the `/devhub` skill, the orchestrator's charter,
 *   the link instructions (`guiAgentInstructions`), the folder's trust
 *   (nothing of the project is loaded, so there is nothing to trust);
 * - Claude (`claude/bare.ts`, the CLI's documented flags): no built-in tools, no setting sources (no user, project or local settings,
 *   so no CLAUDE.md, no hooks or plugins from them), no MCP server, no
 *   skills or slash commands, and `BARE_INSTRUCTIONS` as the whole system
 *   prompt in place of Claude Code's;
 * - Codex (`codex/bare.ts`, `thread/start`'s own parameters): its base
 *   instructions replaced by `BARE_INSTRUCTIONS`, a read-only sandbox that
 *   never asks, and its tool-bearing features, instruction blocks, skills
 *   and project docs (AGENTS.md) turned off as thread config overrides.
 *
 * What neither can take away is said where it is documented: the
 * organisation's managed settings and policy, and for Codex its MCP servers
 * named in the person's own config.
 *
 * DevHub's own short text steps (`quick_text`, the screener) on a bare
 * profile are no session at all but its CLI's one-shot mode, with the same
 * taking-away: Claude's `-p`, Codex's `exec`. Each CLI's folder says its own
 * (`OneShotCli`), and `bareOneShot.ts` picks one by the profile's kind. Here
 * is what they share.
 */

import type { ProgramEnded } from "../../../model/endedWords.js";
import { isSessionId, type SessionId } from "../../../model/ids.js";
import { isJsonObject, type JsonObject } from "../../../model/jsonValue.js";

/** The whole system prompt of a bare session: the question says the form. */
export const BARE_INSTRUCTIONS =
	"Answer the user's message directly, in exactly the form it asks for, and nothing else. You have no tools.";

// ---------------------------------------------------------------------------
// One-shot runs.

/** A CLI's one-shot mode, for a bare question. */
export interface OneShotCli {
	/**
	 * The argv after the program: the profile's own arguments (its model and
	 * effort), the same taking-away as its GUI session's, and the CLI's
	 * one-shot mode, the question read from stdin (never argv: it is a
	 * report's words, and argv is seen by `ps`). `instructionsFile` is a file
	 * that holds `BARE_INSTRUCTIONS`.
	 */
	readonly args: (
		profileArgs: readonly string[],
		instructionsFile: string,
	) => readonly string[];
	/** Which message its answer is read from, as a refusal names it. */
	readonly answer: string;
	/** Its answer, from what it wrote. */
	readonly reply: (read: OneShotRead) => OneShotReply;
}

/** What a one-shot run left: its output and how it ended. */
export interface OneShotExit extends ProgramEnded {
	readonly stdout: string;
	/** Its last words on stderr (a tail). */
	readonly stderr: string;
}

/** A one-shot run's answer: its final text (trimmed), and the session it kept. */
export interface OneShotReply {
	readonly text: string;
	readonly session: SessionId | undefined;
}

/** A run's output as its CLI's reader is given it. */
export interface OneShotRead {
	readonly messages: readonly JsonObject[];
	/** It did not exit with 0. */
	readonly failed: boolean;
	/** The CLI said why there is no answer. */
	readonly fail: (why: string) => never;
	/** There is no answer among what it wrote, and nothing it wrote says why. */
	readonly unanswered: (why: string) => never;
}

function jsonOf(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

/**
 * The messages on a run's stdout, in order, in every form a CLI writes them:
 * one object, one array of them, or one per line. A line that is not JSON is
 * a note of the CLI's (or of a wrapper around it) beside them.
 */
export function messagesOf(stdout: string): readonly JsonObject[] {
	const whole = jsonOf(stdout);
	const written =
		whole === undefined ? stdout.split("\n").map(jsonOf) : [whole];
	return written.flat().filter(isJsonObject);
}

/** The session a run says it ran in; undefined: it names none that can be gone on with. */
export function sessionOf(id: unknown): SessionId | undefined {
	return typeof id === "string" && isSessionId(id) ? id : undefined;
}
