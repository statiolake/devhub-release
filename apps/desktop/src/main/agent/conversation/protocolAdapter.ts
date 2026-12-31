/**
 * The seam between a structured CLI's lines and the normalized conversation.
 *
 * One adapter per GUI Agent, one implementation per protocol (Claude's
 * stream-json, Codex's app-server JSON-RPC, ACP). It does no I/O: it is handed the
 * lines the CLI printed and the lines DevHub wrote, and it answers with
 * `ConversationEvent`s and with the lines to write. That is what lets the same
 * code replay a journal after a restart and follow a live stream — and lets a
 * test drive it with nothing but NDJSON.
 *
 * # Writing is two steps
 *
 * `encode` turns a command into lines and changes nothing. Only when a line
 * has actually been written does the caller hand it back through `sent` — the
 * same call a replay makes for each line of `in.log`. So what the adapter
 * believes DevHub said is exactly what reached the CLI, and a write that
 * failed leaves no trace in the conversation (the request it answered stays
 * open, the message it carried was never said).
 *
 * # Failure
 *
 * A line of a type the adapter knows, in a shape it does not, throws
 * `ProtocolMismatch` naming where in the line it went wrong. An adapter may
 * catch it for a line the CLI printed — Claude's does: a protocol oddity must
 * not stop the agent, so it skips what it cannot follow, says so once per
 * kind, and goes on. A throw that leaves the adapter reaches the one loop that
 * feeds lines in, which turns it into a broken conversation; the adapter is
 * then spent and refuses every further call, because its bookkeeping may be
 * half-updated (`TranscriptWriter`, which keeps what every adapter needs).
 */

import { Place } from "../../../model/place.js";
import { TranscriptInvariantError } from "../../../model/transcriptFold.js";
import type { LiveRequest } from "../../../model/tokenRequest.js";
import type { TranscriptFold } from "../../../model/transcriptFold.js";
import type { SessionId } from "../../../model/ids.js";
import type {
	ConversationEvent,
	EntryId,
	RequestAnswer,
	RequestId,
	SettingName,
	McpServerRequest,
	MessageWords,
} from "../../../model/conversation.js";
import type { GoalRequest } from "../../../model/goal.js";

export interface ProtocolCall {
	readonly method: string;
	readonly params: unknown;
}

export type ConversationCommand =
	/**
	 * Written while a turn runs, it is taken into that turn (Codex's `turn/steer`,
	 * Claude's message queued for the turn's next step); written while none runs,
	 * it starts one.
	 */
	| (MessageWords & {
			readonly kind: "send";
	  })
	/**
	 * The person's words to a subagent, named by the call that started it,
	 * whose `spawns.takesMessages` is true. Taken into its turn if it has one
	 * running, else starting one of its own.
	 */
	| {
			readonly kind: "instruct";
			readonly subagentId: EntryId;
			readonly text: string;
	  }
	| { readonly kind: "interrupt" }
	/**
	 * Stop one of `Transcript.backgroundTasks`, by its `RunningTask.id`, whose
	 * `stoppable` is true. The task leaves the list when the CLI says it has
	 * ended; a CLI that refuses says so in a notice.
	 */
	| { readonly kind: "stop-task"; readonly task: string }
	/**
	 * Move what the turn waits on (`Transcript.foregroundTasks`) to the
	 * background: the work of one call, or, with none named, all of it. A CLI that
	 * refuses says so in a notice.
	 */
	| { readonly kind: "background"; readonly callId: EntryId | undefined }
	| {
			readonly kind: "answer";
			readonly requestId: RequestId;
			readonly answer: RequestAnswer;
	  }
	/**
	 * Ask the CLI about its MCP servers (`refresh`), or do one of the
	 * `McpServer.actions` the adapter offers for a server. What the CLI
	 * answers is in `Transcript.mcp`: a refusal as its `failure`, a success
	 * as the servers asked about again.
	 */
	| { readonly kind: "mcp"; readonly request: McpRequest }
	/**
	 * Only as `SessionFacts.goals` allows. What the CLI makes of it arrives as
	 * `Transcript.goal`, a refusal as a notice.
	 */
	| { readonly kind: "goal"; readonly request: GoalRequest }
	/**
	 * A side question (`model/aside.ts`), only where `SessionFacts.aside` is
	 * "request": `message` (`asideMessage`) put to the conversation as it is
	 * now, whatever the turn is doing, without either touching the other. What
	 * comes of it arrives as an `aside-answer` of its `id`, always one: a CLI
	 * that refuses, or is gone first, is a failed one.
	 */
	| {
			readonly kind: "aside";
			readonly id: string;
			readonly message: string;
	  };

/**
 * What is asked of a conversation as a command: all but a message. Words go
 * through what the conversation holds, the person's and DevHub's own alike
 * (`heldQueue.ts`), and nothing else writes one.
 */
export type AskedCommand = Exclude<ConversationCommand, { kind: "send" }>;

export type McpRequest = { readonly action: "refresh" } | McpServerRequest;

/**
 * How a rewind is carried out. Either the protocol has a request for it,
 * whose lines are written like a command's (Codex), or the CLI has to be
 * started again by its host on the session cut short (Claude): then `args`
 * are added to the CLI's own argv for that start, and `mark` is the line the
 * host puts in the journal between the two CLIs, which is how the adapter —
 * live or replaying — learns that the conversation was rewound and where.
 */
export type RewindPlan =
	| { readonly kind: "write"; readonly lines: readonly string[] }
	| {
			readonly kind: "restart";
			/** What `withSession` puts in the CLI's argv: none, for a new session. */
			readonly session: readonly string[];
			/** One line at least. */
			readonly mark: readonly string[];
	  };

export interface AdapterStep {
	readonly events: readonly ConversationEvent[];
	/** Lines the protocol requires DevHub to write back at once. */
	readonly replies: readonly string[];
	/**
	 * Requests to a model the line says were answered, and what each used so
	 * far: one said more than once has the same key. Absent: none.
	 */
	readonly used?: readonly LiveRequest[];
}

export interface ProtocolAdapter {
	/**
	 * The conversation's one transcript: this adapter folds in what the CLI
	 * says and does, each event as it is produced, and whoever has the
	 * conversation what DevHub adds to it (what is held, a loop, a side
	 * question).
	 */
	readonly fold: TranscriptFold;
	/** The lines to write right after the CLI starts (the handshake). Not for a replay: those are in `in.log`. */
	opening(): readonly string[];
	encode(command: ConversationCommand): readonly string[];
	/**
	 * A setting chosen: one of `SessionFacts[which].choices`.
	 *
	 * The one call that may change what the adapter holds without a line coming
	 * back through `sent`, because a protocol may carry settings on the next turn
	 * rather than set them (Codex): the choice is held, and its session event is
	 * in the step. A protocol that does set them (Claude) returns the lines that
	 * do as `replies`.
	 */
	configure(which: SettingName, id: string): AdapterStep;
	/**
	 * How to take the conversation back to before `message`, one of
	 * `rewindTargets`: that message and everything after it go. Changes
	 * nothing, like `encode`. The adapter emits `rewound` once the CLI has
	 * done it, and holds the turn `rewinding` in between; a CLI that refused
	 * says so in a notice and the turn goes back to `none` with nothing
	 * dropped. Throws for a message that is not a rewind target, which the
	 * page should not have offered.
	 */
	rewind(message: EntryId): RewindPlan;
	/**
	 * How to go on with another session of the CLI instead of this one
	 * (`/resume`), the way a restart is carried out: the CLI started again on that
	 * session, so that no process holds on to the session left. `history`: the
	 * session's past, for a protocol whose CLI prints none of it
	 * (`sessionHistory`). Changes nothing, like `encode`. The adapter emits
	 * `session-switched` once the CLI has the other session, followed by that
	 * session's past, and holds the turn `rewinding` in between. Throws while a
	 * turn runs or a request is open.
	 */
	resumeSession(sessionId: SessionId, history: readonly string[]): RewindPlan;
	/**
	 * How to stop the CLI and start it again on the session it is on (Restart
	 * session): none yet, a new one. Changes nothing, like `encode`. Taken
	 * whatever the conversation is doing: once `RESTART_MARK` is read the adapter
	 * emits `restarted` and the restart's notice (`NOTICE_WORDS.restarted`), and
	 * holds the turn `rewinding` until the new CLI is ready.
	 */
	restart(): RewindPlan & { readonly kind: "restart" };
	/**
	 * A line DevHub wrote to the CLI's stdin — live, or read back from `in.log`.
	 *
	 * `at`, here and on `received`: when DevHub wrote or read the line, in ms
	 * since the epoch, for a line handled as it happens; absent for a line
	 * read back later (a replay), whose time nothing recorded. It is the
	 * adapter's only clock: an instant it puts in the transcript is the CLI's
	 * own time for the line if it gave one, else this, else none.
	 */
	sent(line: string, at?: number): AdapterStep;
	received(line: string, at?: number): AdapterStep;
}

/**
 * A line of a known type whose shape the decoder does not accept, or a line
 * that is not JSON. The CLI and DevHub disagree about the protocol (version
 * skew), which is not something either side can talk its way past.
 */
export class ProtocolMismatch extends Error {
	constructor(
		/** Where in the line: `assistant.message.content[2].id`. */
		readonly path: Place,
		readonly expected: string,
		/** The CLI's version, when the handshake got far enough to say. */
		readonly agentVersion: string | undefined,
	) {
		super(
			`${path}: expected ${expected}${agentVersion === undefined ? "" : ` (CLI ${agentVersion})`}`,
		);
		this.name = "ProtocolMismatch";
	}

	get asRefusal(): string {
		return `an answer DevHub cannot read (${this.message})`;
	}
}

/** What is said once of something `program` sent that DevHub has no use for as it is, and went on without. */
export const readPast = (
	program: string,
	path: Place,
	expected: string,
): string =>
	`${program} sent something DevHub does not know at \`${path}\` (expected ${expected}); DevHub read past it.`;

/**
 * A command this adapter has no line for: the conversation refuses it by what
 * the adapter said of the Agent (`refusedCommand`), so it never comes here.
 */
export function neverWritten(command: ConversationCommand): never {
	throw new Error(
		`a ${command.kind} command came to an adapter that offers none`,
	);
}

/** Whether DevHub refused what the CLI said (a line's shape, or what it made of the transcript), rather than broke on it. */
export function refusedLine(
	error: unknown,
): error is ProtocolMismatch | TranscriptInvariantError {
	return (
		error instanceof ProtocolMismatch ||
		error instanceof TranscriptInvariantError
	);
}
