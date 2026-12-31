/**
 * What the CLIs' bare sessions and one-shot runs share (`docs/agent-gui.md`,
 * "Bare profiles"); each CLI's folder says its own (`claude/bare.ts`,
 * `codex/bare.ts`).
 */

import { type SessionId } from "../../../model/ids.js";
import {
	isJsonObject,
	type JsonObject,
	jsonIn,
} from "../../../model/jsonValue.js";

/** The whole system prompt of a bare session: the question says the form. */
export const BARE_INSTRUCTIONS =
	"Answer the user's message directly, in exactly the form it asks for, and nothing else. You have no tools.";

/** A CLI's one-shot mode, for a bare question. */
export interface OneShotCli {
	/**
	 * The argv after the program: the question is read from stdin, never argv,
	 * which `ps` shows (it is a report's words). `instructionsFile` is a file that
	 * holds `BARE_INSTRUCTIONS`.
	 */
	readonly args: (
		profileArgs: readonly string[],
		instructionsFile: string,
	) => readonly string[];
	/** Which message its answer is read from, as a refusal names it. */
	readonly answer: string;
	readonly reply: (read: OneShotRead) => OneShotReply;
}

/** A one-shot run's answer: its final text (trimmed), and the session it kept. */
export interface OneShotReply {
	readonly text: string;
	readonly sessionId: SessionId | undefined;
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

/**
 * The messages on a run's stdout, in order, in every form a CLI writes them:
 * one object, one array of them, or one per line. A line that is not JSON is
 * a note of the CLI's (or of a wrapper around it) beside them.
 */
export function messagesOf(stdout: string): readonly JsonObject[] {
	const whole = jsonIn(stdout);
	const written =
		whole === undefined ? stdout.split("\n").map(jsonIn) : [whole];
	return written.flat().filter(isJsonObject);
}
