/**
 * The GUI Agents' conversations, as the Agents page reaches them.
 *
 * The conversation engine (`main/agentEngine/`) holds each conversation's
 * true `Transcript`; the page asks for it once (`attach`) and is then sent
 * every event after it, numbered, to fold into its copy with the same fold
 * the engine used. Nothing else crosses: the page never learns a protocol,
 * and nobody learns what the page drew.
 *
 * The snapshot and the events come over a `MessagePort` to the engine that
 * main hands the page (`CONVERSATION_PORT_CHANNEL`), so they never pass main;
 * the rest of an attachment (the draft, the words held for the composer) and
 * every request are main's. A conversation run in main itself — the engine given up on —
 * sends its snapshot with the attachment and its events on `events`.
 *
 * Every request resolves when it has been done and rejects when it has not,
 * with the failure in the app's own error shape (`shell/failure.ts` reads it
 * back), so the page hands a rejection to its root and has nothing to decide.
 *
 * What is asked about a conversation (`CONVERSATION_CALLS`) is asked by the
 * window's document and by a phone's page, which are answered alike and are
 * two families: which of it is the phone's is said by name
 * (`PHONE_CONVERSATION_CALLS`). How a conversation is followed is each one's
 * own: `CONVERSATION_STREAM_CALLS` and the port here, and the phone's stream
 * (`main/web/webConversations.ts`).
 */

import { MESSAGE_PICTURES } from "../model/pictures.js";
import type { FilePlace } from "../model/editorFileAt.js";
import type {
	PastSession,
	SessionElsewhere,
	SessionScope,
	PreviewLine,
} from "../model/pastSession.js";
import { session, agentProfile, pending } from "./takes.js";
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
} from "../model/conversation.js";
import type {
	ConversationEvent,
	EntryId,
	HeldReceipt,
	PendingId,
	RequestAnswer,
	RequestId,
	RewindOutcome,
	SentMessage,
	SettingName,
	Transcript,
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
import {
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
 * it, it is the next, or events between them are missing. What each reader
 * keeps as its last is its own: the phone's page what it was sent, a pane what
 * it folded, main what a page that went away can go on from.
 */
export function eventPlace(
	last: number,
	revision: number,
): "held" | "next" | "gap" {
	if (revision <= last) return "held";
	return revision === last + 1 ? "next" : "gap";
}

/**
 * Where in a file a link in the conversation points, beyond the file itself:
 * a line (and column), or a range of lines. One-based, as every editor counts.
 */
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

/** A conversation up to `revision`: the events after it follow. */
export interface ConversationSnapshot {
	readonly transcript: Transcript;
	/** The number of the last event folded into `transcript`; the next event is one more. */
	readonly revision: number;
}

export interface ConversationAttachment extends ConversationSnapshot {
	/**
	 * `transcript` is only the conversation's end: all of it comes with the
	 * next attachment, which `onRestarted` asks for once it is here. Said by a
	 * page that reads it over a network (`web/conversations.ts`).
	 */
	readonly partial?: true;
	/**
	 * What the person was typing to this Agent and had not sent, as last
	 * reported by `saveDraft` (`drafts.ts`) — before a restart of DevHub too. Empty when
	 * there is none.
	 */
	readonly draft: string;
}

/**
 * What main answers an attach with: all but the conversation, which the page
 * asks the engine of `port`'s generation for (`CONVERSATION_PORT_CHANNEL`).
 */
export interface ConversationAttachReply
	extends Omit<ConversationAttachment, keyof ConversationSnapshot | "partial"> {
	readonly port: number;
}

export type ConversationEventListener = (
	revision: number,
	event: ConversationEvent,
) => void;

/** What is asked about the one Agent whose conversation it is, whom every request names first. */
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

/** Pictures the person attached, of a kind an Agent can be sent. */
export const images = readBy(
	attachedImages,
	`a list of images' own bytes, each one of ${MESSAGE_PICTURES.map(({ name }) => name).join(", ")}`,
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

/** What is wanted, in words: one at least. */
const words = such(text, (said) => said.trim() !== "", "words");

const goalRequest = kindsOf<GoalRequest, "action">("action", {
	set: { objective: words, tokenBudget: optional(count) },
	pause: {},
	resume: {},
	clear: {},
});

/** The person's: an Agent's own `next` comes by `devhub --tell` alone. */
const loopRequest = kindsOf<PersonsLoopRequest, "action">("action", {
	set: { instruction: text, every: optional(count), times: optional(count) },
	pause: {},
	resume: {},
	stop: {},
});

/** What is asked about a conversation, whoever asks. */
const ASKED = {
	/**
	 * Hand DevHub the person's message, its images each its own bytes
	 * (`source.kind` "data"). It is held in the conversation, on disk, once
	 * this resolves (`Transcript.pending`), whatever the Agent and its machine
	 * are doing; one that rejects is not held anywhere. The same id asked for
	 * again is the same message. `left` is what its field's draft is from then
	 * on (`Drafts.sending`).
	 */
	send: about<
		(agentId: AgentId, message: SentMessage, left: DraftLeft) => HeldReceipt
	>(["message", sentMessage], ["left", draftLeft]),
	/**
	 * Hold a waiting message while the person changes it: it is not written
	 * until `editPending` or `stopEditingPending`, or until who asked detaches
	 * or goes away, which gives every such edit of its own up.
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
	/** The person's words to a subagent whose `spawns.takesMessages` is true. */
	instruct: about<(agentId: AgentId, subagent: EntryId, text: string) => void>(
		["subagent", entry],
		["text", text],
	),
	interrupt: about<(agentId: AgentId) => void>(),
	/** Stop one of the background tasks, by its `RunningTask.id`, whose `stoppable` is true. */
	stopTask: about<(agentId: AgentId, task: string) => void>(["task", text]),
	/**
	 * Move what the turn waits on to the background
	 * (`Transcript.foregroundTasks`): one call's work, or with no call, all of
	 * it (Ctrl+B).
	 */
	runInBackground: about<(agentId: AgentId, call: EntryId | undefined) => void>(
		["call", optional(entry)],
	),
	answer: about<
		(agentId: AgentId, request: RequestId, answer: RequestAnswer) => void
	>(["request", made(requestId, "a question's id")], ["answer", requestAnswer]),
	/**
	 * Ask a question on the side (`/btw`, `model/aside.ts`): resolves once it
	 * is among `Transcript.asides`, where what comes of it is said. Refused,
	 * with the reason, when nothing could answer it.
	 */
	askAside: about<(agentId: AgentId, question: string) => void>([
		"question",
		words,
	]),
	/** Take every side question away, with its answer. */
	clearAsides: about<(agentId: AgentId) => void>(),
	/** Cancel what `Transcript.limitResume` says DevHub will do, or dismiss why it failed. */
	cancelLimitResume: about<(agentId: AgentId) => void>(),
	/**
	 * Follow the conversation again after a failure stopped it
	 * (`AgentFailureStateWire.retryable`, the pane's Retry). Resolves once the
	 * failure is cleared; the next round follows the journal again.
	 */
	followAgain: about<(agentId: AgentId) => void>(),
	/**
	 * Take the conversation back to before `message`, one of `rewindTargets`.
	 * Refused, with the reason, when it cannot be rewound to now.
	 */
	rewind: about<(agentId: AgentId, message: EntryId) => RewindOutcome>([
		"message",
		entry,
	]),
	/**
	 * Answer Claude's 5-hour-limit question for every Agent stopped at that
	 * limit: `api` (「API で続ける」) switches them to the API key and goes
	 * on, `wait` (「待つ」) leaves them for the reset.
	 */
	answerApiAsk: about<(agentId: AgentId, choice: ApiAnswer) => void>([
		"choice",
		oneOf("api", "wait"),
	]),
	/**
	 * Stop the GUI Agent's CLI and start it again on its session (`/restart`),
	 * asking first on the confirmation sheet when the Agent is not idle, as
	 * the Sidebar's Restart Session does.
	 */
	restartSession: about<(agentId: AgentId) => void>(),
	/** The earlier sessions a GUI Agent's `/resume` offers: its Workspace's, or every directory's. */
	listSessions: about<
		(agentId: AgentId, scope: SessionScope) => readonly PastSession[]
	>(["scope", sessionScope]),
	/** The last exchanges of one of them, read on demand. */
	previewSession: about<
		(
			agentId: AgentId,
			session: SessionId,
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
	resumeSession: about<(agentId: AgentId, session: SessionId) => Unsent>([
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
	 * Ask the Agent's CLI about its MCP servers, or reconnect, enable or
	 * disable one. Resolves once the request is written; what the CLI
	 * answers is in `Transcript.mcp`.
	 */
	mcp: about<(agentId: AgentId, request: McpRequestWire) => void>([
		"request",
		mcpRequest,
	]),
	/**
	 * Sign in to one of the Agent's MCP servers: its CLI's own `mcp login`,
	 * run on the Agent's machine and shown in `Transcript.mcpSignIn`.
	 * Resolves once it has started.
	 */
	signIn: about<(agentId: AgentId, server: string) => void>(["server", text]),
	/** A line for the running sign-in's prompt (the redirect URL pasted back). */
	signInInput: about<(agentId: AgentId, text: string) => void>(["text", text]),
	cancelSignIn: about<(agentId: AgentId) => void>(),
	/** Put away a sign-in that has ended. */
	dismissSignIn: about<(agentId: AgentId) => void>(),
	...embedCalls<[agentId: AgentId], [AgentId]>(["agentId", agent]),
	/**
	 * Open a file on the Agent's machine (an absolute path `resolvePaths`
	 * answered) in the editor of the open Workspace that contains it, else
	 * of the Agent's own Workspace, at `range`. Rejects, with the reason,
	 * when the file is gone or there is no editor to open it in. `over`: in
	 * an Editor window over the Agent's own pane (a glance, Alt+click), which
	 * shows the conversation again when the window closes.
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
	 * The model and effort a new session of the Agent's profile starts on,
	 * and who says each (`model/cliDefaults.ts`). `undefined` for a CLI
	 * DevHub starts on no model of its own, and for a profile no longer in the
	 * settings, which starts no session.
	 */
	cliDefaults: about<(agentId: AgentId) => CliDefaults | undefined>(),
	/**
	 * The profiles the Agent can be switched to: its CLI's, each with what it
	 * is for and what its plan has left as last read (`profileChoices.ts`).
	 * Read when the picker opens; nothing is asked of a CLI for it.
	 */
	profileChoices: about<(agentId: AgentId) => readonly AgentProfileChoice[]>(),
	/**
	 * Switch the Agent to another profile of its CLI: its CLI started again on
	 * the same session from it, the Agent, its pane and its conversation kept
	 * (Restart Session from the profile), asking first on the confirmation
	 * sheet when the Agent is not idle. Refused, in the person's words, before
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
 * What the window's document asks about a conversation: its alone, for a
 * second page able to `send` would be a second place a person's words come
 * from.
 */
export const CONVERSATION_CALLS = family(
	"conversation",
	{
		...ASKED,
		/**
		 * Ask the Agent's CLI to set, pause, resume or clear its goal, as
		 * `SessionFacts.goals` allows. Resolves once the request is written,
		 * whatever the turn is doing; the goal as the CLI then holds it is
		 * `Transcript.goal`.
		 */
		goal: about<(agentId: AgentId, request: GoalRequest) => void>([
			"request",
			goalRequest,
		]),
		/**
		 * Set, pause, resume or stop the Agent's loop (`Transcript.loop`), as
		 * the person: kept once it resolves.
		 */
		loop: about<(agentId: AgentId, request: PersonsLoopRequest) => void>([
			"request",
			loopRequest,
		]),
	},
	"window",
);

/**
 * What a phone's page asks about a conversation (`docs/web-ui.md`, "What a
 * phone may do"): what is named here and in `PHONE_EDIT_CALLS`, and nothing else. An Agent's goal and
 * its loop are the desktop's alone.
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
	askAside: acts(ASKED.askAside),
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
 * What a phone's page asks that is held for its phone until it is given up
 * (`HeldEditor`): the answer is told whose it is.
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
		/**
		 * The conversation engine was replaced (it ended and was started again,
		 * or given up on): every attachment is attached again.
		 */
		restarted: push<undefined>(),
	},
	"window",
);

/**
 * main → page: `({ generation })` with one transferred `MessagePort` — the
 * page's port to the conversation engine of that generation
 * (`main/agentEngine/protocol.ts`, `PageToEngine` and `EngineToPage`). In no
 * family: a push does not hand on the port that crosses with it.
 */
export const CONVERSATION_PORT_CHANNEL = "devhub:conversation:port";

/** `window.devhub.conversation`: what it is asked, and how it is followed. */
export interface ConversationApi extends Bridge<typeof CONVERSATION_CALLS> {
	/**
	 * The conversation so far, and every event after it to `onEvent`, until
	 * `detach`. One attachment per Agent per page.
	 */
	attach(
		agentId: AgentId,
		onEvent: ConversationEventListener,
		/**
		 * This attachment is over, and the page attaches afresh: the engine
		 * holding the conversation was replaced (the new one replayed the
		 * journal, so the conversation is the same); or, on a phone, the
		 * attachment was the end of a long conversation, and all of it is there
		 * now (`src/web/conversations.ts`).
		 */
		onRestarted: () => void,
		/** The entry the pane opens on when that is not the end: a phone reads up to it first. */
		opensAt?: string,
	): Promise<ConversationAttachment>;
	detach(agentId: AgentId): Promise<void>;
}
