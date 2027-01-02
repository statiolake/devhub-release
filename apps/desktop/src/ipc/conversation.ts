/**
 * The GUI Agents' conversations, as the Agents page reaches them.
 *
 * The conversation engine (`main/agentEngine/`) holds each conversation's
 * true `Transcript`; the page asks for it once (`attach`) and is then sent
 * every event after it, numbered, to fold into its copy with the same fold
 * the engine used. Nothing else crosses: the page never learns a protocol,
 * and nobody learns what the page drew.
 *
 * The snapshot and the events come over a `MessagePort` to the engine that main
 * hands the page (`CONVERSATION_PORT_CHANNEL`), so they never pass main; the
 * rest of an attachment (the draft, the words held for the composer) and every
 * request are main's.
 *
 * Every request resolves when it has been done and rejects when it has not,
 * with the failure in the app's own error shape (`shell/failure.ts` reads it
 * back), so the page hands a rejection to its root and has nothing to decide.
 *
 * How a conversation is followed is each page's own: by
 * `CONVERSATION_STREAM_CALLS` and the port here, and by a phone's page over its
 * stream (`main/web/webConversations.ts`).
 */

import { MESSAGE_PICTURES, pictureNames } from "../model/pictures.js";
import type { FilePlace } from "../model/editorFileAt.js";
import type {
	PastSession,
	SessionElsewhere,
	SessionScope,
	PreviewLine,
} from "../model/pastSession.js";
import {
	session,
	agentProfile,
	pending,
	absolutePath,
	agent,
	count,
	flag,
	kinds,
	kindsOf,
	listOf,
	made,
	mapOf,
	type NamedTakes,
	named,
	oneOf,
	optional,
	readBy,
	record,
	recordOf,
	such,
	type Take,
	type Taken,
	takes,
	text,
	whole,
} from "./takes.js";
import type { SessionId, AgentId, AgentProfileId } from "../model/ids.js";
import type { CliDefaults } from "../model/cliDefaults.js";
import type { PersonsLoopRequest } from "../model/agentLoop.js";
import type { GoalRequest } from "../model/goal.js";
import type { AgentProfileChoice } from "../model/profileChoices.js";
import {
	attachedImages,
	entryId,
	pendingId,
	requestId,
	SETTING_NAMES,
	type ConversationEvent,
	type EntryId,
	type HeldReceipt,
	type PendingId,
	type RequestAnswer,
	type RequestId,
	type RewindOutcome,
	type SentMessage,
	type SettingName,
	type Transcript,
} from "../model/conversation.js";
import type { DraftLeft, Unsent } from "../model/draft.js";
import {
	acts,
	type Bridge,
	type Call,
	call,
	family,
	push,
	reads,
} from "./calls.js";
import { embedCalls } from "./embeds.js";
import { sessionElsewhere, sessionScope } from "./sessions.js";

/**
 * What one `events` carries: `[agentId, revision, event]` of every event of
 * the attached conversations since the last, in the order they were folded.
 * One message per turn of the engine's loop rather than one per event: a journal
 * replayed after a restart is thousands of events, and their sends alone were
 * 7% of main's time.
 */
export type ConversationEventBatch = readonly (readonly [
	agentId: AgentId,
	revision: number,
	event: ConversationEvent,
])[];

/**
 * Where event `revision` stands to `last`, the last one a reader has: it has
 * it, it is the next, or events between them are missing.
 */
export function eventPlace(
	last: number,
	revision: number,
): "held" | "next" | "gap" {
	if (revision <= last) return "held";
	return revision === last + 1 ? "next" : "gap";
}

const place = such(whole, (at) => at >= 1, "counted from 1");
const location = { line: place, column: place };
export const filePlace: Take<FilePlace> = such(
	record({ ...location, end: optional(record(location)) }),
	({ line, end }) => end === undefined || end.line >= line,
	"a place that ends on its line or a later one",
);

const mcpRequest = kinds("action", {
	refresh: {},
	reconnect: { server: text },
	enable: { server: text },
	disable: { server: text },
});
export type McpRequestWire = Taken<typeof mcpRequest>;

export interface ConversationSnapshot {
	readonly transcript: Transcript;
	/** Of the last event folded into `transcript`. */
	readonly revision: number;
}

export interface ConversationAttachment extends ConversationSnapshot {
	/**
	 * `transcript` is only the conversation's end: all of it comes with the
	 * next attachment, which `onRestarted` asks for once it is here. Said by a
	 * page that reads it over a network (`web/conversations.ts`).
	 */
	readonly partial?: true;
	/** Its draft as main has it (`DRAFT_CALLS.getDraft`). */
	readonly draft: string;
}

/**
 * All but the conversation, which the page asks the engine of `port`'s
 * generation for (`CONVERSATION_PORT_CHANNEL`).
 */
export interface ConversationAttachReply
	extends Omit<ConversationAttachment, keyof ConversationSnapshot | "partial"> {
	readonly port: number;
}

export type ConversationEventListener = (
	revision: number,
	event: ConversationEvent,
) => void;

/** Every request names the Agent first. */
const about = <S extends (agentId: AgentId, ...rest: never[]) => unknown>(
	...rest: NamedTakes<Rest<S>>
): Call<S, [AgentId, ...Rest<S>]> =>
	call({
		heard: takes(
			["agentId", agent],
			...(rest as unknown as readonly (readonly [string, Take<unknown>])[]),
		) as (given: readonly unknown[]) => [AgentId, ...Rest<S>],
	});
type Rest<S> = S extends (
	agentId: AgentId,
	...rest: infer R extends readonly unknown[]
) => unknown
	? R
	: [];

const entry = made(entryId, "an entry's id");
const setting = oneOf(...SETTING_NAMES);

export const images = readBy(
	attachedImages,
	`a list of images' own bytes, each one of ${pictureNames(MESSAGE_PICTURES)}`,
);

/** A person's message; what else it holds is dropped, for a page cannot claim to be an injection. */
const sentMessage = recordOf<SentMessage>({
	id: made((raw) => pendingId(named(raw, "")), "an id of the page's"),
	text,
	images,
});

const draftLeft = recordOf<DraftLeft>({
	words: text,
	field: optional(text),
	from: optional(text),
});

const requestAnswer = kindsOf<RequestAnswer, "kind">("kind", {
	choice: { choiceId: text, text: optional(text) },
	answers: {
		values: mapOf<string | readonly string[]>((given, what) =>
			typeof given === "string" ? given : listOf(text)(given, what),
		),
		notes: optional(mapOf(text)),
	},
});

const words = such(text, (said) => said.trim() !== "", "words");

const goalRequest = kindsOf<GoalRequest, "kind">("kind", {
	set: { objective: words, tokenBudget: optional(count) },
	pause: {},
	resume: {},
	clear: {},
});

/** The person's: an Agent's own `next` comes by `devhub --tell` alone. */
const loopRequest = kindsOf<PersonsLoopRequest, "kind">("kind", {
	set: { instruction: text, every: optional(count), times: optional(count) },
	pause: {},
	resume: {},
	stop: {},
});

const ASKED = {
	/**
	 * Hand DevHub the person's message, its images each its own bytes
	 * (`source.kind` "data"). It is held in the conversation, on disk, once this
	 * resolves (`Transcript.pending`), whatever the Agent and its machine are
	 * doing; one that rejects is not held anywhere.
	 */
	send: about<
		(agentId: AgentId, message: SentMessage, left: DraftLeft) => HeldReceipt
	>(["message", sentMessage], ["left", draftLeft]),
	/**
	 * Held back until `editPending` or `stopEditingPending`, or until who asked
	 * detaches or goes away (`HeldState`).
	 */
	startEditingPending: about<(agentId: AgentId, pending: PendingId) => void>([
		"pending",
		pending,
	]),
	/** Save the change: new words, and the message is written again in its turn. */
	editPending: about<
		(agentId: AgentId, pending: PendingId, text: string) => void
	>(["pending", pending], ["text", text]),
	/** The person gave the change up: the message is written as it was. */
	stopEditingPending: about<(agentId: AgentId, pending: PendingId) => void>([
		"pending",
		pending,
	]),
	removePending: about<(agentId: AgentId, pending: PendingId) => void>([
		"pending",
		pending,
	]),
	/** Write a held message now: a running turn takes it in as it goes. */
	sendPendingNow: about<(agentId: AgentId, pending: PendingId) => void>([
		"pending",
		pending,
	]),
	instruct: about<
		(agentId: AgentId, subagentId: EntryId, text: string) => void
	>(["subagent", entry], ["text", text]),
	interrupt: about<(agentId: AgentId) => void>(),
	stopTask: about<(agentId: AgentId, task: string) => void>(["task", text]),
	/** Without `call`, all the turn waits on (`Transcript.foregroundTasks`). */
	runInBackground: about<
		(agentId: AgentId, callId: EntryId | undefined) => void
	>(["call", optional(entry)]),
	answer: about<
		(agentId: AgentId, requestId: RequestId, answer: RequestAnswer) => void
	>(["request", made(requestId, "a question's id")], ["answer", requestAnswer]),
	/** `/btw`: said in the Agent's side conversation, opened if none is. */
	saySide: about<(agentId: AgentId, text: string) => void>(["text", words]),
	/** `agentId`: the side conversation's own. */
	closeSide: about<(agentId: AgentId) => void>(),
	clearAsides: about<(agentId: AgentId) => void>(),
	/** Cancel it (`Transcript.limitResume`), or dismiss why it failed. */
	cancelLimitResume: about<(agentId: AgentId) => void>(),
	/**
	 * The pane's Retry (`AgentFailureStateWire.retryable`). Resolves once the
	 * failure is cleared; the next round follows the journal again.
	 */
	followAgain: about<(agentId: AgentId) => void>(),
	/**
	 * `message` is one of `rewindTargets`. Refused, with the reason, when it
	 * cannot be rewound to now.
	 */
	rewind: about<(agentId: AgentId, message: EntryId) => RewindOutcome>([
		"message",
		entry,
	]),
	/**
	 * Answer Claude's 5-hour-limit question, for every Agent stopped at that
	 * limit.
	 */
	answerApiAsk: about<(agentId: AgentId, choice: ApiAnswer) => void>([
		"choice",
		oneOf("api", "wait"),
	]),
	/** `/restart` (`restart_agent`, `model/intents.ts`). */
	restartSession: about<(agentId: AgentId) => void>(),
	listSessions: about<
		(agentId: AgentId, scope: SessionScope) => readonly PastSession[]
	>(["scope", sessionScope]),
	previewSession: about<
		(
			agentId: AgentId,
			sessionId: SessionId,
			cwd: string,
		) => readonly PreviewLine[]
	>(["session", session], ["cwd", text]),
	/**
	 * Have the GUI Agent go on with `session` in place of the one it is in:
	 * resolves once its CLI has it. Refused, with the reason, while a turn
	 * runs or when the session cannot be read back. Answers what was left unsent
	 * in it when its Agent was closed, which is this Agent's draft now, ahead of
	 * what is in its composer.
	 */
	resumeSession: about<(agentId: AgentId, sessionId: SessionId) => Unsent>([
		"session",
		session,
	]),
	/**
	 * `/resume` on a session that ran in another worktree of the Agent's
	 * repository (`PastSession.worktree`): it is gone on with there, in a
	 * new Agent of the same profile in that worktree's Workspace — opened, or
	 * the worktree made again on its branch — and this Agent is left as it is.
	 */
	resumeSessionElsewhere: about<
		(agentId: AgentId, session: SessionElsewhere) => void
	>(["session", sessionElsewhere]),
	setSetting: about<(agentId: AgentId, which: SettingName, id: string) => void>(
		["which", setting],
		["id", text],
	),
	/**
	 * Resolves once the request is written; what the CLI answers is in
	 * `Transcript.mcp`.
	 */
	mcp: about<(agentId: AgentId, request: McpRequestWire) => void>([
		"request",
		mcpRequest,
	]),
	/** Shown in `Transcript.mcpSignIn`. Resolves once it has started. */
	signIn: about<(agentId: AgentId, server: string) => void>(["server", text]),
	/** A line for the running sign-in's prompt (the redirect URL pasted back). */
	signInInput: about<(agentId: AgentId, text: string) => void>(["text", text]),
	cancelSignIn: about<(agentId: AgentId) => void>(),
	dismissSignIn: about<(agentId: AgentId) => void>(),
	...embedCalls<[agentId: AgentId], [AgentId]>(["agentId", agent]),
	/**
	 * Open a file on the Agent's machine (an absolute path `resolvePaths`
	 * answered) at `range`, in the Workspace `routeAgentOpen` names. Rejects, with
	 * the reason, when the file is gone or there is no editor to open it in.
	 * `over`: a glance (Alt+click), in an Editor window over the Agent's own pane,
	 * which shows the conversation again when the window closes.
	 */
	openFile: about<
		(
			agentId: AgentId,
			path: string,
			range: FilePlace | undefined,
			over?: boolean,
		) => void
	>(
		["path", absolutePath],
		["range", optional(filePlace)],
		["over", optional(flag)],
	),
	/**
	 * `undefined` for a CLI DevHub starts on no model of its own, and for a
	 * profile no longer in the settings, which starts no session.
	 */
	cliDefaults: about<(agentId: AgentId) => CliDefaults | undefined>(),
	/**
	 * Read when the picker opens; nothing is asked of a CLI for it
	 * (`profileChoices.ts`).
	 */
	profileChoices: about<(agentId: AgentId) => readonly AgentProfileChoice[]>(),
	/**
	 * `restart_agent` (`model/intents.ts`). Refused, in the person's words, before
	 * anything is touched.
	 */
	switchProfile: about<(agentId: AgentId, profileId: AgentProfileId) => void>([
		"profileId",
		agentProfile,
	]),
	/**
	 * Make `value` the default `which` of the Agent's CLI's new sessions, in
	 * DevHub's `settings.toml` (`[agents.<cli>]`). The session that asked is
	 * not changed.
	 */
	setCliDefault: about<
		(agentId: AgentId, which: SettingName, value: string) => void
	>(["which", setting], ["value", text]),
};

/** The person's answer at a limit: go on with the API key, or wait for the reset. */
export type ApiAnswer = "api" | "wait";

/**
 * The window's document's alone: a second page able to `send` would be a second
 * place a person's words come from.
 */
export const CONVERSATION_CALLS = family(
	"conversation",
	{
		...ASKED,
		/**
		 * What the CLI can be asked is `SessionFacts.goals`. Resolves once the
		 * request is written, whatever the turn is doing; the goal as the CLI then
		 * holds it is `Transcript.goal`.
		 */
		goal: about<(agentId: AgentId, request: GoalRequest) => void>([
			"request",
			goalRequest,
		]),
		/** Kept once it resolves. */
		loop: about<(agentId: AgentId, request: PersonsLoopRequest) => void>([
			"request",
			loopRequest,
		]),
	},
	"window",
);

/**
 * With `PHONE_EDIT_CALLS`, all a phone's page asks about a conversation
 * (`docs/web-ui.md`, "What a phone may do"). An Agent's goal and its loop are
 * the desktop's alone.
 */
export const PHONE_CONVERSATION_CALLS = family("phoneConversation", {
	send: acts(ASKED.send),
	editPending: acts(ASKED.editPending),
	removePending: acts(ASKED.removePending),
	sendPendingNow: acts(ASKED.sendPendingNow),
	instruct: acts(ASKED.instruct),
	interrupt: acts(ASKED.interrupt),
	stopTask: acts(ASKED.stopTask),
	runInBackground: acts(ASKED.runInBackground),
	answer: acts(ASKED.answer),
	saySide: acts(ASKED.saySide),
	closeSide: acts(ASKED.closeSide),
	clearAsides: acts(ASKED.clearAsides),
	cancelLimitResume: acts(ASKED.cancelLimitResume),
	followAgain: acts(ASKED.followAgain),
	rewind: acts(ASKED.rewind),
	answerApiAsk: acts(ASKED.answerApiAsk),
	restartSession: acts(ASKED.restartSession),
	listSessions: reads(ASKED.listSessions),
	previewSession: reads(ASKED.previewSession),
	resumeSession: acts(ASKED.resumeSession),
	resumeSessionElsewhere: acts(ASKED.resumeSessionElsewhere),
	setSetting: acts(ASKED.setSetting),
	mcp: acts(ASKED.mcp),
	signIn: acts(ASKED.signIn),
	signInInput: acts(ASKED.signInInput),
	cancelSignIn: acts(ASKED.cancelSignIn),
	dismissSignIn: acts(ASKED.dismissSignIn),
	resolvePaths: reads(ASKED.resolvePaths),
	readEmbedFile: reads(ASKED.readEmbedFile),
	embedSignature: reads(ASKED.embedSignature),
	openFile: acts(ASKED.openFile),
	cliDefaults: reads(ASKED.cliDefaults),
	profileChoices: reads(ASKED.profileChoices),
	switchProfile: acts(ASKED.switchProfile),
	setCliDefault: acts(ASKED.setCliDefault),
});

/**
 * Held for its phone until it is given up (`HeldEditor`): the answer is told
 * whose it is.
 */
export const PHONE_EDIT_CALLS = family(
	"phoneEdit",
	{
		startEditingPending: acts(ASKED.startEditingPending),
		stopEditingPending: acts(ASKED.stopEditingPending),
	},
	"phone",
);

/** How the window's document follows a conversation: its preload's own (`preload/conversation.ts`). */
export const CONVERSATION_STREAM_CALLS = family(
	"conversationStream",
	{
		attach: about<(agentId: AgentId) => ConversationAttachReply>(),
		detach: about<(agentId: AgentId) => void>(),
		/** Every attachment is attached again (`onRestarted`). */
		restarted: push<undefined>(),
	},
	"window",
);

/**
 * main → page: `({ generation })` with one transferred `MessagePort` — the
 * page's port to the conversation engine of that generation
 * (`main/agentEngine/protocol.ts`, `PageToEngine` and `EngineToPage`).
 */
export const CONVERSATION_PORT_CHANNEL = "devhub:conversation:port";

export interface ConversationApi extends Bridge<typeof CONVERSATION_CALLS> {
	/**
	 * The conversation so far, and every event after it to `onEvent`, until
	 * `detach`. One attachment per Agent per page.
	 */
	attach(
		agentId: AgentId,
		onEvent: ConversationEventListener,
		/**
		 * This attachment is over, and the page attaches afresh: the engine holding
		 * the conversation was replaced (the new one replayed the journal, so the
		 * conversation is the same); or, on a phone, the attachment was `partial`,
		 * and all of it is there now.
		 */
		onRestarted: () => void,
		/** The entry the pane opens on when that is not the end: a phone reads up to it first. */
		opensAt?: string,
	): Promise<ConversationAttachment>;
	detach(agentId: AgentId): Promise<void>;
}
