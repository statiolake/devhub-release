/**
 * The failures a GUI Agent's conversation and the sessions of its CLI end in
 * that DevHub knows by name.
 *
 * Each is a `NamedFailure` with its own code, so it is drawn with its own
 * title and the sentence it was raised with as the detail, wherever it ends
 * — a toast, the session picker, a launch. A plain `Error` from this part of
 * main is kept for what DevHub did not expect, which is what the app shell's
 * catch-all title is for; a refusal written for the person thrown as one was
 * drawn as "DevHub could not finish what it was doing." over its own words.
 *
 * Which kind a failure is decides only its title; the words that say what
 * happened are the raiser's, its detail: one sentence, or a `Reason` where
 * whoever asked is told more than the person (what failed the host's link).
 */

import { listed } from "../../../model/cutText.js";
import type { AppErrorCode } from "../../../model/appError.js";
import {
	errorWireAt,
	NamedFailure,
	withReason,
} from "../../../model/failure.js";
import { bothRead, type Reason } from "../../../model/refusal.js";

type ConversationAppErrorCode = Extract<
	AppErrorCode,
	| "conversation_refused"
	| "conversation_stopped"
	| "conversation_not_resumable"
	| "sessions_unreadable"
>;

/**
 * How a failure is made: its cause, and — for one made again on the far side
 * of a wire (`agentEngine/protocol.ts`) — the moment the first was made, which
 * is when it happened. Without one it happened now. `reported`: the
 * conversation shows it itself (`AppError.reported`).
 */
export interface ConversationFailureOptions extends ErrorOptions {
	readonly timestampMs?: number;
	readonly reported?: true | undefined;
}

abstract class ConversationAppError extends NamedFailure {
	constructor(
		code: ConversationAppErrorCode,
		reason: string | Reason,
		{ timestampMs, reported, ...options }: ConversationFailureOptions = {},
	) {
		super(
			{
				...withReason(
					errorWireAt(code, timestampMs),
					typeof reason === "string" ? bothRead(reason) : reason,
				),
				...(reported === undefined ? {} : { reported }),
			},
			options,
		);
	}
}

/**
 * The conversation will not take what it was asked, now or with this CLI,
 * and `reason` says what to do instead.
 */
export class ConversationRefused extends ConversationAppError {
	constructor(reason: string | Reason, options?: ConversationFailureOptions) {
		super("conversation_refused", reason, options);
		this.name = "ConversationRefused";
	}
}

/** The conversation stopped while, or before, it was doing what it was asked. */
export class ConversationStopped extends ConversationAppError {
	constructor(reason: string | Reason, options?: ConversationFailureOptions) {
		super("conversation_stopped", reason, options);
		this.name = "ConversationStopped";
	}
}

/**
 * A session DevHub was asked to go on with cannot be gone on with: the one a
 * launch or a `/resume` names is not there, or not whole, or the one a CLI
 * an earlier DevHub ran in a terminal is in cannot be told, or an Agent's CLI
 * has named none yet. A launch that ends in one is the profile's refusal instead
 * (`portRefusal`).
 */
export class SessionNotResumable extends ConversationAppError {
	constructor(reason: string | Reason, options?: ConversationFailureOptions) {
		super("conversation_not_resumable", reason, options);
		this.name = "SessionNotResumable";
	}
}

/** Why a pane may hold no process of its CLI, and which processes were looked at. */
export const ENDED_OR_NOT_YET =
	"終了したか、まだ始まっていないのかもしれません。";
export const processesLooked = (processes: readonly string[]): string =>
	`調べたプロセス: ${listed(processes)}。`;

/**
 * What a CLI keeps of its sessions could not be read on the Workspace's
 * machine: it did not answer, it answered with a failure, or what it holds
 * is not in the shape the CLI writes.
 */
export class SessionsUnreadable extends ConversationAppError {
	constructor(reason: string | Reason, options?: ConversationFailureOptions) {
		super("sessions_unreadable", reason, options);
		this.name = "SessionsUnreadable";
	}
}

/** Each kind's class, by the code it is drawn with: what makes one again on the far side of a wire. */
export const CONVERSATION_FAILURES: Readonly<
	Record<
		ConversationAppErrorCode,
		new (
			reason: string | Reason,
			options?: ConversationFailureOptions,
		) => ConversationAppError
	>
> = {
	conversation_refused: ConversationRefused,
	conversation_stopped: ConversationStopped,
	conversation_not_resumable: SessionNotResumable,
	sessions_unreadable: SessionsUnreadable,
};
