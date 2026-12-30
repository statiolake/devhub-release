/**
 * Claude's stream-json lines, read into DevHub's own types.
 *
 * Written from the public headless / Agent SDK documentation and from what
 * was seen of the wire — not from the SDK's type declarations, which are
 * proprietary. Every shape here is DevHub's reading of the protocol.
 *
 * # How strict
 *
 * A field DevHub uses is checked, and a line of a known type that lacks it or
 * carries it in another type throws `ProtocolMismatch` with the path. A field
 * DevHub does not use is not looked at, so the CLI adding one is not a
 * mismatch. A `type` DevHub has never heard of is not a mismatch either: it
 * decodes as `unknown`, and the adapter shows it as a warning, since what it
 * carried may be part of the conversation. A `system` subtype DevHub has
 * never heard of decodes as `reported`: a system event is the CLI saying
 * something beside the conversation, and the CLI adds new ones often, so the
 * adapter shows it quietly, as information, not as something wrong.
 */

import { Place } from "../../../../model/place.js";
import { asString, listIn } from "../../../../model/record.js";
import { grouped } from "../../../../model/amounts.js";
import { AGENT_KIND_NAMES } from "../../../../model/agentProfile.js";
import { programSaid } from "../../../../model/programSaid.js";
import type { SessionId } from "../../../../model/ids.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "../../../../model/jsonValue.js";
import { claudeWindow, inWindowOrder } from "./usageWindows.js";
import { SoftFields, UNREADABLE, Fields } from "./fields.js";
import { textBlock } from "./cliText.js";
import { taskEvent, type TaskEvent } from "./taskEvents.js";
import {
	type ClaudeAsk,
	readAsk,
	readControl,
	type ClaudeControl,
} from "./control.js";
import {
	elicited,
	formFields,
	type Elicitation,
	type ElicitationReply,
} from "../elicitation.js";
import {
	CLAUDE_USAGE,
	claudeCounts,
} from "../../../../model/tokenTranscripts.js";
import type { UsedTokens } from "../../../../model/tokenRequest.js";
import { ASK_USER_QUESTION } from "./tools.js";
import {
	NOTICE_WORDS,
	type NoticeLine,
} from "../../../../model/noticeWords.js";
import type { AgentGoal } from "../../../../model/goal.js";
import {
	type MessageWords,
	sentOrigin,
	imageAtPath,
	imageAtUrl,
	imageOfBytes,
	type ImageRef,
	isSentImage,
	type SentImage,
	type Question,
	type PluginLoadError,
	type SlashCommand,
	type EntryLevel,
	type CompactionEntry,
	type FileDiff,
	type ToolOutputPart,
	type ProseKind,
} from "../../../../model/conversation.js";
import type { UsageWindow, Usage } from "../../../../model/usage.js";
import type { QuestionAnswers } from "../../../../model/questionAnswer.js";

export type ClaudeLine =
	| {
			readonly type: "control_response";
			readonly controlId: string;
			readonly outcome:
				| { readonly ok: true; readonly payload: JsonObject | undefined }
				| { readonly ok: false; readonly error: string };
	  }
	| {
			readonly type: "can_use_tool";
			readonly controlId: string;
			readonly toolName: string;
			readonly input: JsonObject;
			readonly suggestions: readonly JsonObject[];
			readonly reason: string | undefined;
			readonly toolUseId: string | undefined;
			/** AskUserQuestion's questions; undefined for every other tool. */
			readonly questions: readonly Question[] | undefined;
	  }
	/** `SDKControlElicitationRequest`. */
	| {
			readonly type: "elicitation";
			readonly controlId: string;
			readonly elicitation: Elicitation;
	  }
	/** A control request from the CLI of a subtype DevHub does not serve. */
	| {
			readonly type: "control_request_unserved";
			readonly controlId: string;
			readonly subtype: string;
			readonly raw: JsonObject;
	  }
	| { readonly type: "control_cancel_request"; readonly controlId: string }
	| {
			readonly type: "init";
			readonly sessionId: SessionId;
			readonly cwd: string;
			readonly model: string;
			readonly permissionMode: string | undefined;
			readonly slashCommands: readonly string[];
			readonly tools: readonly string[];
			readonly version: string | undefined;
			/**
			 * What its requests are billed to is an API key (`apiKeySource`),
			 * not the plan it is signed in to; undefined on a CLI that does not
			 * say.
			 */
			readonly onKey: boolean | undefined;
			/**
			 * The effort the session sends on its next request (the SDK's
			 * `SDKSystemMessage.effort`), when this CLI publishes it: absent on
			 * CLIs and hosts that do not, and none (`null` on the wire) when no
			 * effort will be sent.
			 */
			readonly effort: string | undefined;
			/** `mcp_servers`; undefined on a CLI that does not say. */
			readonly mcpServers: readonly McpServerState[] | undefined;
			/** `plugin_errors`. */
			readonly pluginErrors: readonly PluginLoadError[];
	  }
	| {
			readonly type: "stream";
			readonly parent: string | null;
			readonly event: StreamEvent;
	  }
	| {
			readonly type: "assistant";
			readonly parent: string | null;
			/** The message's place in the session (its record there), where a resume can cut it. */
			readonly uuid: string | undefined;
			readonly messageId: string;
			readonly content: readonly ContentBlock[];
			/** The API error the message stands for (`authentication_failed`, `rate_limit`, …). */
			readonly error: string | undefined;
			/** The model that wrote it, as the API names it. */
			readonly model: string | undefined;
			/** When the CLI wrote it, in ms since the epoch, if it said (`timestamp`). */
			readonly timestamp: number | undefined;
			/**
			 * How much of the context window the conversation filled once this
			 * message was written: everything the request carried (fresh, cache
			 * written, cache read) and what it wrote back.
			 */
			readonly contextTokens: number | undefined;
			/**
			 * The message says what it read of the cache or wrote to it, which
			 * `used` counts (`promptCache.ts`); `ttlSaid`: and how long what it
			 * wrote is kept. Undefined: it says nothing about a cache.
			 */
			readonly cache: { readonly ttlSaid: boolean } | undefined;
			/** What its request used; undefined: the line has no usage. */
			readonly used: Pick<UsedTokens, "counts" | "fast"> | undefined;
	  }
	| {
			readonly type: "user";
			readonly parent: string | null;
			readonly uuid: string | undefined;
			/** The name of the message of DevHub's it echoes, where that is not `uuid` (`ECHO_OF_KEY`). */
			readonly echoOf?: string | undefined;
			readonly replay: boolean;
			/**
			 * The CLI says nobody typed this (`isSynthetic`), or names where
			 * it came from other than a person (`origin.kind`: a channel, a
			 * peer, a task's notification, …): the CLI's own message, never
			 * an echo of one DevHub wrote.
			 */
			readonly authoredByCli: boolean;
			readonly content: readonly UserBlock[];
			readonly toolResult: ToolUseResult;
	  }
	| {
			readonly type: "result";
			readonly isError: boolean;
			readonly subtype: string;
			readonly durationMs: number | undefined;
			readonly result: string | undefined;
			/**
			 * How many times the model was asked (`num_turns`): 0 when the CLI
			 * answered by itself, as it does a local command.
			 */
			readonly modelTurns: number | undefined;
			/** The local command the CLI ran for this end, by its name (`local_command`): `compact`, `cost`, `clear`, `effort`. */
			readonly localCommand: string | undefined;
			readonly errors: readonly string[];
			readonly costUsd: number | undefined;
			readonly usage: ResultUsage | undefined;
			/** Each model the turn used (`modelUsage`), and the context window it has. */
			readonly contextWindows: Readonly<Record<string, number>>;
	  }
	| {
			readonly type: "api_retry";
			readonly attempt: number | undefined;
			readonly maxRetries: number | undefined;
			readonly retryDelayMs: number | undefined;
			readonly errorStatus: number | undefined;
			readonly raw: JsonObject;
	  }
	| ({
			readonly type: "compact_boundary";
	  } & Pick<CompactionEntry, "trigger" | "preTokens" | "postTokens">)
	/**
	 * `SDKStatusMessage`; how a compaction ended is `compact_result` and
	 * `compact_error`.
	 */
	| {
			readonly type: "status";
			readonly permissionMode: string | undefined;
			/** Undefined when the line does not say what the CLI is doing. */
			readonly compacting: boolean | undefined;
			readonly compactFailure: string | undefined;
	  }
	/**
	 * `model_refusal_fallback`, `model_fallback` or `model_consent_fallback`
	 * (docs/agent-gui.md, "When the CLI switches models mid-turn"). `scope` is how
	 * long the switch lasts: for the session, for this turn, or only for a
	 * subagent's or side question's answer.
	 */
	| {
			readonly type: "model_switch";
			readonly reason: "refusal" | "failure" | "consent";
			readonly scope: "session" | "turn" | "local";
			/** Why, in the CLI's word: a refusal's category, a failure's trigger, a consent prompt's answer. */
			readonly why: string | undefined;
			readonly originalModel: string;
			readonly fallbackModel: string;
			/** `retracted_message_uuids`. */
			readonly retracted: readonly string[];
			readonly past: boolean;
			readonly raw: JsonObject;
	  }
	/** Something the CLI says to the person in so many words: a recap, a warning, a refusal. */
	| {
			readonly type: "said";
			readonly level: EntryLevel;
			readonly words: NoticeLine;
			/** The CLI's own text, when the words are DevHub's: the notice's detail. */
			readonly detail: string | undefined;
	  }
	/** A command the CLI ran itself, or what it printed, as a system event. */
	| { readonly type: "local_command"; readonly blocks: readonly UserBlock[] }
	/**
	 * The CLI's own permission check (a rule, auto mode's classifier) refused a
	 * call.
	 */
	| {
			readonly type: "permission_denied";
			readonly toolUseId: string | undefined;
			/** The subagent the call was made in, by its agent id. */
			readonly subagentId: string | undefined;
			readonly toolName: string | undefined;
			/** What decided: `classifier`, `rule`, `mode`, … */
			readonly reasonType: string | undefined;
			readonly reason: string | undefined;
			readonly message: string | undefined;
			readonly raw: JsonObject;
	  }
	| TaskEvent
	/**
	 * Every task the CLI has working in the background now (commands, subagents
	 * started in the background), whole: printed each time the set changes.
	 */
	| {
			readonly type: "background_tasks";
			readonly tasks: readonly {
				readonly claudeTask: string;
				/** `local_bash`, `local_agent`, or another kind the CLI has. */
				readonly taskType: string;
				readonly description: string;
				/** The subagent's task that started it; undefined: the conversation itself. */
				readonly parent: string | undefined;
				/** Not activity, in the CLI's words (its housekeeping, a watcher of live updates). */
				readonly ambient: boolean;
			}[];
	  }
	/**
	 * `SESSION_STATE_VARIABLE` (`argv.ts`). What still works in the background is
	 * no part of being idle.
	 */
	| { readonly type: "session_state"; readonly idle: boolean }
	| {
			readonly type: "rate_limit";
			readonly windows: readonly UsageWindow[];
			/** `allowed`, `allowed_warning` or `rejected`, when it says. */
			readonly status: string | undefined;
			/**
			 * When the limiting window resets (the event's own `resetsAt`, of
			 * the window `rateLimitType` names), in epoch ms, when it says.
			 */
			readonly resetsAt: number | undefined;
	  }
	/**
	 * A message of the session this conversation resumed, put at the head of
	 * the journal by DevHub (`history.ts`) — not something the CLI printed.
	 */
	| {
			readonly type: "history";
			readonly message: Extract<ClaudeLine, { type: "assistant" | "user" }>;
	  }
	| { readonly type: "unused" }
	/** `active_goal`, the Agent SDK's `SDKActiveGoalMessage`. */
	| { readonly type: "goal"; readonly goal: AgentGoal | undefined }
	| {
			readonly type: "reported";
			readonly subtype: string;
			readonly raw: JsonObject;
	  }
	| {
			readonly type: "unknown";
			readonly key: string;
			readonly raw: JsonObject;
	  };

/**
 * One MCP server as the CLI reports it, in `system/init`'s `mcp_servers` and
 * in the answer to `mcp_status` alike. `status` is the CLI's word
 * (`connected`, `failed`, `needs-auth`, `pending`, `disabled` today), kept as
 * a string so a word a later CLI adds is shown rather than refused.
 */
export interface McpServerState {
	readonly name: string;
	readonly status: string;
	readonly error: string | undefined;
	/**
	 * Where it is configured (`scope`: `user`, `project`, `local`,
	 * `claudeai`, `managed`…); `mcp_status` says, `system/init` does not.
	 */
	readonly scope: string | undefined;
}

/** The tokens a turn used, as its result counts them. */
export type ResultUsage = Pick<
	Usage,
	"inputTokens" | "outputTokens" | "cachedInputTokens"
>;

/** A part of a line of a kind DevHub does not know, by the kind's name. */
export interface UnknownPart {
	readonly kind: "unknown";
	readonly key: string;
	readonly raw: JsonObject;
}

export type StreamEvent =
	| { readonly kind: "message_start"; readonly messageId: string }
	| {
			readonly kind: "block_start";
			readonly index: number;
			readonly block: ContentBlock;
	  }
	| { readonly kind: "delta"; readonly index: number; readonly delta: Delta }
	/** What the message came to, once written; undefined: not said. */
	| {
			readonly kind: "message_delta";
			readonly outputTokens: number | undefined;
	  }
	| { readonly kind: "message_stop" }
	| { readonly kind: "unused" }
	| UnknownPart;

/** What the model writes: its words, or its thinking. */
interface Written {
	readonly kind: ProseKind;
	readonly text: string;
}

export type Delta = Written | { readonly kind: "unused" } | UnknownPart;

export type ContentBlock =
	| Written
	| {
			readonly kind: "tool_use";
			readonly id: string;
			readonly name: string;
			readonly input: JsonObject;
	  }
	/** What a call the API ran itself answered, in the assistant's own message. */
	| ToolResultBlock
	| { readonly kind: "unused" }
	| UnknownPart;

/**
 * What a tool says of its own result (`tool_use_result`), beside the blocks
 * the model reads: an object for most tools, the error's words for a call
 * that failed, the content blocks again for an MCP tool. Only an object says
 * more than the blocks do, so the others read as `NO_TOOL_RESULT`.
 */
export interface ToolUseResult {
	/**
	 * The task the call started in the background, on this machine (`status`
	 * "async_launched") or in the cloud ("remote_launched"): its result says
	 * only that it began, and its end arrives later as a task notification.
	 * A subagent here is named by its agent id, anything else by its task's.
	 */
	readonly launchedTask: string | undefined;
	/**
	 * The teammate the call spawned (`status` "teammate_spawned"), by the name its
	 * messages come from.
	 */
	readonly teammate: string | undefined;
	/** A command's streams, apart (Bash). */
	readonly stdout: string | undefined;
	readonly stderr: string | undefined;
	readonly interrupted: boolean;
	/**
	 * The task a command run in the background is (`backgroundTaskId`), whose
	 * end a task notification tells by that id.
	 */
	readonly backgroundTask: string | undefined;
	/** The edit a file tool made (Edit, MultiEdit, Write), as unified-diff hunks. */
	readonly patch: FileDiff | undefined;
	readonly persistedPath: string | undefined;
	/**
	 * Each question's answer by its text (its labels, or the words written
	 * instead), and the note the person added to one (`annotations[text].notes`).
	 */
	readonly answered: AnsweredQuestions | undefined;
}

/** A multi-select answer is its labels joined with `", "`, or a list of them. */
export interface AnsweredQuestions extends Omit<QuestionAnswers, "kind"> {
	readonly questions: readonly Question[];
}

export const NO_TOOL_RESULT: ToolUseResult = {
	launchedTask: undefined,
	teammate: undefined,
	stdout: undefined,
	stderr: undefined,
	interrupted: false,
	backgroundTask: undefined,
	patch: undefined,
	persistedPath: undefined,
	answered: undefined,
};

export interface ToolResultBlock {
	readonly kind: "tool_result";
	readonly toolUseId: string;
	readonly isError: boolean;
	readonly parts: readonly ResultPart[];
}

/** A block of a tool result's content. */
export type ResultPart =
	| Extract<ToolOutputPart, { kind: "text" | "image" | "reference" }>
	| UnknownPart;

/** A word of the team protocol's, and the failure an idle notification names. */
export interface TeamSignal {
	readonly type: string;
	readonly failure: string | undefined;
}

export type UserBlock =
	| { readonly kind: "text"; readonly text: string }
	/**
	 * A command the CLI ran itself: `/model sonnet`, `! ls`. `ran`: named by
	 * the command it ran (`local_command_run`: `/usage` for `/cost`), not as
	 * it was written.
	 */
	| { readonly kind: "command"; readonly line: string; readonly ran?: true }
	/**
	 * A teammate's message to the conversation, by its name. `signal` is its team
	 * protocol's word (`idle_notification`, `shutdown_approved`, …) when the
	 * message is one.
	 */
	| {
			readonly kind: "teammate_message";
			readonly from: string;
			readonly text: string;
			readonly signal: TeamSignal | undefined;
	  }
	/** What such a command printed. */
	| {
			readonly kind: "command_output";
			readonly output: string;
			readonly failed: boolean;
	  }
	| { readonly kind: "image"; readonly image: ImageRef }
	| {
			readonly kind: "task_notification";
			readonly event: TaskEvent;
	  }
	| ToolResultBlock
	| { readonly kind: "unused" }
	| UnknownPart;

/** What the text blocks of a line say, in order. */
export function textsOf(
	content: readonly (UserBlock | ContentBlock)[],
): string[] {
	return content.flatMap((block) =>
		block.kind === "text" ? [block.text] : [],
	);
}

const SENT_ANSWERS = {
	behavior: ["allow", "deny"],
	action: ["accept", "decline", "cancel"],
} as const satisfies {
	readonly behavior: readonly string[];
	readonly action: readonly ElicitationReply["action"][];
};
/** An answer to a permission request, as DevHub writes it (`permissionReply`). */
export type SentPermission = JsonObject & {
	readonly behavior: (typeof SENT_ANSWERS)["behavior"][number];
};
export type SentAnswer =
	(typeof SENT_ANSWERS)[keyof typeof SENT_ANSWERS][number];

/** The lines of `in.log`. */
export type SentLine =
	| ({
			readonly type: "user";
			readonly uuid: string | undefined;
	  } & MessageWords)
	| {
			readonly type: "control_request";
			readonly controlId: string;
			readonly request: ClaudeControl;
	  }
	| {
			readonly type: "control_response";
			readonly controlId: string;
			readonly answer: SentAnswer;
			/** What a permission's deny says to the CLI. */
			readonly message?: string;
	  }
	/** DevHub's refusal of a control request it does not serve. */
	| { readonly type: "control_refusal"; readonly controlId: string };

/**
 * Who made the Agent say it. The CLI does not read it; `in.log` keeps it, so
 * the origin survives a restart of DevHub.
 */
export const ORIGIN_KEY = "devhub_origin";

/** Where a line's blocks are: the Agent's, and those said to it. */
export const ASSISTANT_CONTENT = Place.of("assistant.message.content");
export const USER_CONTENT = Place.of("user.message.content");

/** Where a journal's echo names the message it is of, for one DevHub wrote with no uuid (`unnamedMessages.ts`). */
export const ECHO_OF_KEY = "devhub_echo_of";

/** `active_goal`'s `value`, as DevHub's (`model/goal.ts`); `null` for none. */
function decodeGoal(
	value: JsonValue | undefined,
	f: Fields,
): AgentGoal | undefined {
	if (value === null || value === undefined) return undefined;
	const goal = f.object(value, Place.of("active_goal.value"));
	return {
		objective: f.string(
			goal.condition,
			Place.of("active_goal.value.condition"),
		),
		status: "active",
		tokensUsed: undefined,
		tokenBudget: undefined,
		timeUsedSeconds: undefined,
		checks: f.number(goal.iterations, Place.of("active_goal.value.iterations")),
		lastReason: f.optionalString(
			goal.last_reason,
			Place.of("active_goal.value.last_reason"),
		),
	};
}

function parse(
	line: string,
	fields: Fields,
	side: "line" | "sent line",
): JsonObject {
	let value: JsonValue;
	try {
		value = JSON.parse(line) as JsonValue;
	} catch {
		// Not JSON is itself the finding; the parser's message adds nothing
		// the path does not already say.
		return fields.fail(Place.of(side), "a line of JSON");
	}
	return fields.object(value, Place.of(side));
}

export function decodeReceived(
	line: string,
	version: string | undefined,
): ClaudeLine {
	const f = new Fields(version);
	const raw = parse(line, f, "line");
	const type = f.string(raw.type, Place.of("type"));
	switch (type) {
		case "control_response":
			return decodeControlResponse(raw, f);
		case "control_request":
			return decodeControlRequest(raw, f);
		case "control_cancel_request":
			return {
				type: "control_cancel_request",
				controlId: f.string(
					raw.request_id,
					Place.of("control_cancel_request.request_id"),
				),
			};
		case "system":
			return decodeSystem(raw, f);
		case "stream_event":
			return {
				type: "stream",
				parent: f.parent(raw, "stream_event"),
				event: decodeStreamEvent(
					f.object(raw.event, Place.of("stream_event.event")),
					f,
				),
			};
		case "assistant":
			return (
				decodeRanCommand(raw, Place.of("assistant"), f) ??
				decodeAssistant(raw, f)
			);
		case "user":
			return decodeUser(raw, f);
		case "result":
			return decodeResult(raw, f);
		case "rate_limit_event":
			return decodeRateLimit(raw, f);
		case "devhub_history":
			return decodeHistory(raw, f);
		// `/clear` (and the CLI's other fresh starts): the model goes on
		// from nothing, in a new session the next `system/init` names.
		case "conversation_reset":
			return {
				type: "said",
				level: "info",
				words: NOTICE_WORDS.contextCleared(),
				detail: undefined,
			};
		// `tool_progress`: ticks of a running tool, whose entry already says it runs.
		// `prompt_suggestion`: suggested next prompts, which DevHub does not offer.
		case "tool_progress":
		case "prompt_suggestion":
			return { type: "unused" };
		// Signed out mid-session: what the CLI says of it.
		case "auth_status": {
			const error = asString(raw.error);
			return error === undefined || error === ""
				? { type: "unused" }
				: {
						type: "said",
						level: "error",
						words: NOTICE_WORDS.signedOut(AGENT_KIND_NAMES.claude, error),
						detail: undefined,
					};
		}
		// Known, and not drawn (claude 2.1.328):
		// - keep_alive: a heartbeat every receiver must ignore;
		// - command_lifecycle: a queued message's states, which DevHub's own
		//   queue (the replayed echo) already follows;
		// - tool_use_summary: a model-written line over calls the transcript
		//   draws one by one;
		// - transcript_mirror: for a SessionStore host, not exposed to SDK
		//   consumers;
		// - autocompact_state: a level for a cloud worker's indicator, which
		//   DevHub does not draw;
		// - session_notice: coordination notices of sealed helper sessions.
		case "keep_alive":
		case "command_lifecycle":
		case "tool_use_summary":
		case "transcript_mirror":
		case "autocompact_state":
		case "session_notice":
			return { type: "unused" };
		case "active_goal":
			return { type: "goal", goal: decodeGoal(raw.value, f) };
		default:
			return { type: "unknown", key: type, raw };
	}
}

/** A session file's message, in the shape stream-json prints the same message. */
function decodeHistory(raw: JsonObject, f: Fields): ClaudeLine {
	const record = f.object(raw.record, Place.of("devhub_history.record"));
	const type = f.string(record.type, Place.of("devhub_history.record.type"));
	switch (type) {
		case "assistant":
			return {
				type: "history",
				message:
					decodeRanCommand(record, Place.of("devhub_history.record"), f) ??
					decodeAssistant(record, f),
			};
		case "user":
			return { type: "history", message: decodeUser(record, f) };
		// A system event the session file kept, in the shape stream-json prints it.
		case "system": {
			const line = decodeSystem(record, f);
			return line.type === "model_switch" ? { ...line, past: true } : line;
		}
		case "attachment":
			return decodeAttachment(
				f.object(
					record.attachment,
					Place.of("devhub_history.record.attachment"),
				),
				f,
			);
		default:
			return f.fail(
				Place.of("devhub_history.record.type"),
				"assistant, user, system or attachment",
			);
	}
}

/**
 * What the CLI attached to the conversation that a session file keeps and
 * stream-json does not print, by its type: a file the person attached, and a
 * file changed outside the conversation. No other is drawn (`history.ts`).
 */
const ATTACHMENTS: Readonly<
	Record<string, (attachment: JsonObject, at: Place, f: Fields) => NoticeLine>
> = {
	file: (attachment, at, f) =>
		NOTICE_WORDS.attached(
			f.optionalString(attachment.displayPath, at.at("displayPath")) ??
				f.string(attachment.filename, at.at("filename")),
		),
	edited_text_file: (attachment, at, f) =>
		NOTICE_WORDS.changedOutside(
			f.string(attachment.filename, at.at("filename")),
		),
};

export const drawsAttachment = (type: unknown): boolean =>
	typeof type === "string" && Object.hasOwn(ATTACHMENTS, type);

function decodeAttachment(attachment: JsonObject, f: Fields): ClaudeLine {
	const at = Place.of("devhub_history.record.attachment");
	const type = f.string(attachment.type, at.at("type"));
	if (!drawsAttachment(type))
		return f.fail(
			at.at("type"),
			`one of ${Object.keys(ATTACHMENTS).join(", ")}`,
		);
	return {
		type: "said",
		level: "info",
		words: ATTACHMENTS[type]!(attachment, at, f),
		detail: undefined,
	};
}

function decodeControlResponse(raw: JsonObject, f: Fields): ClaudeLine {
	const response = f.object(
		raw.response,
		Place.of("control_response.response"),
	);
	const requestId = f.string(
		response.request_id,
		Place.of("control_response.response.request_id"),
	);
	const subtype = f.string(
		response.subtype,
		Place.of("control_response.response.subtype"),
	);
	if (subtype === "success") {
		const payload = response.response;
		return {
			type: "control_response",
			controlId: requestId,
			outcome: {
				ok: true,
				payload: f.optionalObject(
					payload,
					Place.of("control_response.response.response"),
				),
			},
		};
	}
	if (subtype === "error") {
		return {
			type: "control_response",
			controlId: requestId,
			outcome: {
				ok: false,
				error: programSaid(
					f.string(response.error, Place.of("control_response.response.error")),
				),
			},
		};
	}
	return f.fail(
		Place.of("control_response.response.subtype"),
		`"success" or "error", not ${JSON.stringify(subtype)}`,
	);
}

/** What every control request has: the id its answer names, and what is asked. */
function controlRequest(raw: JsonObject, f: Fields) {
	const request = f.object(raw.request, Place.of("control_request.request"));
	return {
		requestId: f.string(raw.request_id, Place.of("control_request.request_id")),
		request,
		subtype: f.string(
			request.subtype,
			Place.of("control_request.request.subtype"),
		),
	};
}

function decodeControlRequest(raw: JsonObject, f: Fields): ClaudeLine {
	const { requestId, request, subtype } = controlRequest(raw, f);
	const ask = readAsk(request, f);
	if (ask === undefined)
		return {
			type: "control_request_unserved",
			controlId: requestId,
			subtype,
			raw,
		};
	const at = Place.of("control_request.request");
	if (ask.subtype === "elicitation")
		return {
			type: "elicitation",
			controlId: requestId,
			elicitation: elicitationOf(ask, at, f),
		};
	const { tool_name: toolName, input, decision_reason: reason } = ask;
	return {
		type: "can_use_tool",
		controlId: requestId,
		toolName,
		input,
		questions:
			toolName === ASK_USER_QUESTION
				? decodeQuestions(input, at.at("input"), f)
				: undefined,
		suggestions: ask.permission_suggestions ?? [],
		// A sentence is shown; anything else is left to the input it is about.
		reason: asString(reason),
		toolUseId: ask.tool_use_id,
	};
}

/**
 * An elicitation: a form (the default mode), or a page to visit. Claude
 * documents no way of remembering an acceptance, so none is offered.
 */
function elicitationOf(
	ask: Extract<ClaudeAsk, { subtype: "elicitation" }>,
	at: Place,
	f: Fields,
): Elicitation {
	const { requested_schema: schema } = ask;
	return elicited({
		server: ask.mcp_server_name,
		message: ask.message,
		url: ask.url,
		fields: () =>
			schema === undefined
				? []
				: formFields(f, schema, at.at("requested_schema")),
		remember: () => [],
	});
}

/**
 * AskUserQuestion's input. Its answers are filed under each question's text,
 * so the text is the question's id.
 */
function decodeQuestions(
	input: JsonObject,
	at: Place,
	f: Fields,
): readonly Question[] {
	return f.objects(input.questions, at.at("questions"), (question, path) => {
		const text = f.string(question.question, path.at("question"));
		return {
			id: text,
			header: f.optionalString(question.header, path.at("header")) ?? "",
			text,
			options: f
				.array(question.options, path.at("options"))
				.map((option, at) => {
					const read = f.object(option, path.at("options").item(at));
					return {
						label: f.string(
							read.label,
							path.at("options").item(at).at("label"),
						),
						description:
							f.optionalString(
								read.description,
								path.at("options").item(at).at("description"),
							) ?? "",
						preview: f.optionalString(
							read.preview,
							path.at("options").item(at).at("preview"),
						),
					};
				}),
			multiSelect:
				question.multiSelect === undefined
					? false
					: f.boolean(question.multiSelect, path.at("multiSelect")),
			allowsOther: true,
		};
	});
}

export interface InitializeFacts {
	readonly commands: readonly Pick<
		SlashCommand,
		"name" | "description" | "argumentHint"
	>[];
	readonly models: readonly {
		readonly id: string;
		readonly label: string;
		readonly resolved: string | undefined;
		/** The effort levels the model takes; none for a model without effort. */
		readonly efforts: readonly string[];
	}[];
	/** The permission mode the session is in, before any turn has said so. */
	readonly currentMode: string | undefined;
}

export function decodeInitialize(
	payload: JsonObject | undefined,
	version: string | undefined,
): InitializeFacts {
	const f = new Fields(version);
	const at = Place.of("control_response(initialize).response.response");
	const body = f.object(payload, at);
	return {
		commands: f.optionalObjects(
			body.commands,
			at.at("commands"),
			(command, path) => {
				const hint = f.optionalString(
					command.argumentHint,
					path.at("argumentHint"),
				);
				return {
					name: f.string(command.name, path.at("name")),
					description:
						f.optionalString(command.description, path.at("description")) ?? "",
					argumentHint: hint === "" ? undefined : hint,
				};
			},
		),
		models: f.optionalObjects(body.models, at.at("models"), (model, path) => {
			return {
				id: f.string(model.value, path.at("value")),
				label: f.string(model.displayName, path.at("displayName")),
				resolved: f.optionalString(
					model.resolvedModel,
					path.at("resolvedModel"),
				),
				efforts: (model.supportedEffortLevels === undefined
					? []
					: f.array(
							model.supportedEffortLevels,
							path.at("supportedEffortLevels"),
						)
				).map((level, at) =>
					f.string(level, path.at("supportedEffortLevels").item(at)),
				),
			};
		}),
		currentMode: f.optionalString(
			body.current_permission_mode,
			at.at("current_permission_mode"),
		),
	};
}

function decodeMcpServers(
	value: JsonValue | undefined,
	at: Place,
	f: Fields,
): readonly McpServerState[] {
	return f.objects(value, at, (server, path) => {
		return {
			name: f.string(server.name, path.at("name")),
			status: f.string(server.status, path.at("status")),
			error: f.optionalString(server.error, path.at("error")),
			scope: f.optionalString(server.scope, path.at("scope")),
		};
	});
}

export function decodeMcpStatus(
	payload: JsonObject | undefined,
	version: string | undefined,
): readonly McpServerState[] {
	const f = new Fields(version);
	const at = Place.of("control_response(mcp_status).response.response");
	const body = f.object(payload, at);
	return decodeMcpServers(body.mcpServers, at.at("mcpServers"), f);
}

/**
 * How much of a uuid names its message among those a retraction lists: a
 * multi-block message's blocks are sent under uuids derived from the
 * message's own, alike this far (the CLI's own match).
 */
export const RETRACTED_UUID_PREFIX = 24;

/** Claude Code's `apiKeySource`: where its key is from, `none` and `oauth` being the sign-in of a plan. */
function onKeyOf(source: string | undefined): boolean | undefined {
	if (source === undefined) return undefined;
	return source !== "none" && source !== "oauth";
}

function decodeSystem(raw: JsonObject, f: Fields): ClaudeLine {
	const subtype = f.string(raw.subtype, Place.of("system.subtype"));
	const at = Place.of(`system/${subtype}`);
	switch (subtype) {
		case "init":
			return {
				type: "init",
				sessionId: f.sessionId(raw.session_id, at.at("session_id")),
				cwd: f.string(raw.cwd, at.at("cwd")),
				model: f.string(raw.model, at.at("model")),
				permissionMode: f.optionalString(
					raw.permissionMode,
					at.at("permissionMode"),
				),
				slashCommands: f.optionalStrings(
					raw.slash_commands,
					at.at("slash_commands"),
				),
				tools: f.optionalStrings(raw.tools, at.at("tools")),
				version: f.optionalString(
					raw.claude_code_version,
					at.at("claude_code_version"),
				),
				onKey: onKeyOf(
					f.optionalString(raw.apiKeySource, at.at("apiKeySource")),
				),
				effort: f.optionalString(raw.effort, at.at("effort")),
				mcpServers:
					raw.mcp_servers === undefined
						? undefined
						: decodeMcpServers(raw.mcp_servers, at.at("mcp_servers"), f),
				pluginErrors: f.optionalObjects(
					raw.plugin_errors,
					at.at("plugin_errors"),
					(error, path) => {
						return {
							plugin: f.string(error.plugin, path.at("plugin")),
							message: f.string(error.message, path.at("message")),
						};
					},
				),
			};
		case "api_retry":
			return {
				type: "api_retry",
				attempt: f.optionalNumber(raw.attempt, at.at("attempt")),
				maxRetries: f.optionalNumber(raw.max_retries, at.at("max_retries")),
				retryDelayMs: f.optionalNumber(
					raw.retry_delay_ms,
					at.at("retry_delay_ms"),
				),
				errorStatus: f.optionalNumber(raw.error_status, at.at("error_status")),
				raw,
			};
		case "compact_boundary": {
			const metadata =
				f.optionalObject(raw.compact_metadata, at.at("compact_metadata")) ?? {};
			return {
				type: "compact_boundary",
				trigger: f.optionalString(
					metadata.trigger,
					at.at("compact_metadata").at("trigger"),
				),
				preTokens: f.optionalNumber(
					metadata.pre_tokens,
					at.at("compact_metadata").at("pre_tokens"),
				),
				postTokens: f.optionalNumber(
					metadata.post_tokens,
					at.at("compact_metadata").at("post_tokens"),
				),
			};
		}
		case "status": {
			const status =
				raw.status === null || raw.status === undefined
					? raw.status
					: f.string(raw.status, at.at("status"));
			const result = f.optionalString(
				raw.compact_result,
				at.at("compact_result"),
			);
			return {
				type: "status",
				permissionMode: f.optionalString(
					raw.permissionMode,
					at.at("permissionMode"),
				),
				// Not said: a status about something else leaves it as it was.
				compacting: status === undefined ? undefined : status === "compacting",
				compactFailure:
					result === "failed"
						? (f.optionalString(raw.compact_error, at.at("compact_error")) ??
							"the CLI did not say why")
						: undefined,
			};
		}
		case "permission_denied": {
			const text = (key: string) => f.optionalString(raw[key], at.at(key));
			return {
				type: "permission_denied",
				toolUseId: text("tool_use_id"),
				subagentId: text("agent_id"),
				toolName: text("tool_name"),
				reasonType: text("decision_reason_type"),
				reason: text("decision_reason"),
				message: text("message"),
				raw,
			};
		}
		case "away_summary":
			return {
				type: "said",
				level: "info",
				words: NOTICE_WORDS.awaySummary(
					f.string(raw.content, at.at("content")),
				),
				detail: undefined,
			};
		case "informational":
			return {
				type: "said",
				level: noticeLevel(raw.level, at.at("level"), f),
				words: NOTICE_WORDS.agentSaid(f.string(raw.content, at.at("content"))),
				detail: undefined,
			};
		// A model switch. Every field is snake_case on the wire, as the CLI's
		// stream-json writes it (`original_model`, `fallback_model`, …).
		case "model_refusal_fallback":
			return {
				type: "model_switch",
				reason: "refusal",
				// Absent from older CLIs, which swapped the session model.
				scope: raw.scope === "local" ? "local" : "session",
				why: f.optionalString(
					raw.api_refusal_category,
					at.at("api_refusal_category"),
				),
				originalModel: f.string(raw.original_model, at.at("original_model")),
				fallbackModel: f.string(raw.fallback_model, at.at("fallback_model")),
				retracted: f.optionalStrings(
					raw.retracted_message_uuids,
					at.at("retracted_message_uuids"),
				),
				past: false,
				raw,
			};
		case "model_fallback":
			return {
				type: "model_switch",
				reason: "failure",
				scope: "turn",
				why: f.optionalString(raw.trigger, at.at("trigger")),
				originalModel: f.string(raw.original_model, at.at("original_model")),
				fallbackModel: f.string(raw.fallback_model, at.at("fallback_model")),
				retracted: [],
				past: false,
				raw,
			};
		case "model_consent_fallback":
			return {
				type: "model_switch",
				reason: "consent",
				scope: "session",
				why: f.optionalString(raw.choice, at.at("choice")),
				originalModel: f.string(raw.original_model, at.at("original_model")),
				fallbackModel: f.string(raw.fallback_model, at.at("fallback_model")),
				retracted: [],
				past: false,
				raw,
			};
		case "model_refusal_no_fallback": {
			const why = f.optionalString(
				raw.api_refusal_explanation,
				at.at("api_refusal_explanation"),
			);
			return {
				type: "said",
				level: "error",
				words:
					why === undefined
						? NOTICE_WORDS.agentSaid(f.string(raw.content, at.at("content")))
						: NOTICE_WORDS.agentSaidWhy(
								f.string(raw.content, at.at("content")),
								why,
							),
				detail: undefined,
			};
		}
		// A change a command of the CLI's made to the repository: which kind
		// (an open set) and, best effort, on which branch.
		case "vcs_state_changed":
			return {
				type: "said",
				level: "info",
				...vcsChange(
					f.string(raw.kind, at.at("kind")),
					f.optionalString(raw.branch, at.at("branch")),
				),
			};
		case "local_command": {
			const content = f.string(raw.content, at.at("content"));
			return { type: "local_command", blocks: textBlock(content) };
		}
		// A stop hook's round, drawn only when a hook failed: hooks are the
		// owner's configuration (below), and one that ran well says nothing.
		case "stop_hook_summary": {
			const errors = f.optionalStrings(raw.hookErrors, at.at("hookErrors"));
			return errors.length === 0
				? { type: "unused" }
				: {
						type: "said",
						level: "warning",
						words: NOTICE_WORDS.hookFailed(errors.join("\n")),
						detail: `A stop hook failed: ${errors.join("; ")}`,
					};
		}
		case "task_started":
		case "task_progress":
		case "task_updated":
		case "task_notification":
			return taskEvent(subtype, raw);
		case "background_tasks_changed":
			return {
				type: "background_tasks",
				tasks: listIn(raw.tasks).flatMap((each: JsonValue) => {
					const task = isJsonObject(each) ? each : undefined;
					const claudeTask = asString(task?.task_id);
					// A task with no id cannot be listed, stopped or matched.
					if (task === undefined || claudeTask === undefined) return [];
					return [
						{
							claudeTask,
							taskType: asString(task.task_type) ?? "task",
							description: asString(task.description) ?? claudeTask,
							parent: asString(task.parent_task_id),
							ambient: task.ambient === true,
						},
					];
				}),
			};
		case "session_state_changed":
			return { type: "session_state", idle: raw.state === "idle" };
		// Known, and not drawn:
		// - hook_*: a hook the owner configured (SessionStart and the like) reports
		//   itself whether or not hook events were asked for; what a hook prints is
		//   the owner's configuration, not the conversation;
		// - thinking_tokens: an estimate of the thinking while it streams;
		// - turn_duration: how long a turn took, which the transcript does not
		//   draw (a turn that completed draws nothing);
		// - bridge_status: the CLI's link to a remote control of the session,
		//   which is not the conversation and which DevHub does not offer.
		case "thinking_tokens":
		case "turn_duration":
		case "bridge_status":
		case "hook_started":
		case "hook_progress":
		case "hook_response":
			return { type: "unused" };
		default:
			return decodeOtherSystem(subtype, raw);
	}
}

/** What a failure said of itself, for the log. */
const errorSaid = (raw: JsonObject): string =>
	asString(raw.error) ?? "unknown error";

/**
 * The system events of claude 2.1.328's stream-json beyond the ones the
 * conversation is built from, read leniently: each is said in a line, or is
 * known and deliberately not drawn (why, by group, below). One still unknown
 * is `reported`, said once per kind, so a newer CLI degrades to a quiet line.
 */
function decodeOtherSystem(subtype: string, raw: JsonObject): ClaudeLine {
	const said = (level: EntryLevel, words: NoticeLine, detail?: string) =>
		({ type: "said", level, words, detail }) as const;
	const AGENT = AGENT_KIND_NAMES.claude;
	switch (subtype) {
		// The CLI's own words to the person, as its REPL shows them.
		case "notification": {
			const text = asString(raw.text);
			return text === undefined || text === ""
				? { type: "unused" }
				: said(
						raw.priority === "high" || raw.priority === "immediate"
							? "warning"
							: "info",
						NOTICE_WORDS.agentSaid(text),
					);
		}
		// What a local command printed, the newer spelling of local_command.
		case "local_command_output": {
			const content = asString(raw.content);
			return content === undefined
				? { type: "unused" }
				: { type: "local_command", blocks: textBlock(content) };
		}
		case "scheduled_task_fire":
		case "permission_retry": {
			const content = asString(raw.content);
			return content === undefined || content === ""
				? { type: "unused" }
				: said("info", NOTICE_WORDS.agentSaid(content));
		}
		case "memory_saved": {
			const paths = Array.isArray(raw.written_paths)
				? raw.written_paths.length
				: 0;
			const verb = asString(raw.verb) ?? "Saved";
			return said(
				"info",
				NOTICE_WORDS.memoriesSaved(),
				`${verb} ${paths} ${paths === 1 ? "memory" : "memories"}`,
			);
		}
		case "agents_killed":
			return said("info", NOTICE_WORDS.backgroundAgentsStopped());
		case "instruction_size_warning": {
			const total =
				typeof raw.total_chars === "number" ? raw.total_chars : undefined;
			const limit =
				typeof raw.total_limit_chars === "number"
					? raw.total_limit_chars
					: undefined;
			return said(
				"warning",
				NOTICE_WORDS.instructionsTooLong(),
				total === undefined || limit === undefined
					? "The instruction files (CLAUDE.md and the rest) are over the recommended size."
					: `The instruction files (CLAUDE.md and the rest) total ${grouped(total)} characters, over the recommended ${grouped(limit)}.`,
			);
		}
		case "session_writes_lost":
			return said(
				"error",
				NOTICE_WORDS.sessionNotSaved(AGENT),
				`Claude could not save this session (${asString(raw.error_code) ?? "disk full"}): a resume may miss its last lines.`,
			);
		case "mirror_error":
			return said(
				"warning",
				NOTICE_WORDS.transcriptNotMirrored(AGENT),
				`Claude could not mirror the session transcript: ${errorSaid(raw)}`,
			);
		case "file_attachments_missing":
			return said("warning", NOTICE_WORDS.attachmentsMissing(AGENT));
		case "late_allow_not_run":
			return said(
				"info",
				NOTICE_WORDS.answerTooLate(),
				`An answer came too late for its call, which did not run (${asString(raw.reason) ?? "not run"}).`,
			);
		case "plugin_install":
			return raw.status === "failed"
				? said(
						"warning",
						NOTICE_WORDS.pluginInstallFailed(asString(raw.error) ?? ""),
						`A plugin failed to install${asString(raw.name) === undefined ? "" : ` from ${asString(raw.name)}`}: ${errorSaid(raw)}`,
					)
				: { type: "unused" };
		// Known, and not drawn, each for its reason:
		// - api_error: the snapshot of a failed request behind api_retry's
		//   banner, which api_retry already draws; a request that finally
		//   fails ends the turn with an assistant error and a result.
		// - task_summary, post_turn_summary, task_list_statuses: summaries
		//   and levels for a session list or a task panel; DevHub's own fold
		//   of the stream says the same.
		// - session_title_changed, session_metadata, cloud_session_delta,
		//   cloud_session_status, code_change_published, dev_intent,
		//   feedback_draft_queued, upgrade_relay_marker, worker_shutting_down,
		//   turn_handoff_available, inherited_asks_settled, peer_message_hold,
		//   bridge_state, voice_call_talk: claude.ai cloud sessions, Remote
		//   Control and peer messaging, which a GUI Agent is not.
		// - ui_*, placed, start_folder, rewind_stand_in, checkpoint_done,
		//   turn_starting, turn_began_before_init, tool_host_result: the
		//   CLI's own UI protocol for hosts that draw its panes.
		// - turn_preempted: sent only to a host that declared
		//   rapidFollowupPreempt on initialize, which DevHub does not.
		// - per_turn_effort_changed, control_request_progress,
		//   permission_check_status, shell_cwd, file_snapshot,
		//   files_persisted, commands_changed, elicitation_complete,
		//   memory_recall, thinking: internal bookkeeping, or what DevHub
		//   already learns from the stream itself (the call's row, the card
		//   closing on the control_cancel_request, init's commands).
		case "api_error":
		case "task_summary":
		case "post_turn_summary":
		case "task_list_statuses":
		case "session_title_changed":
		case "session_metadata":
		case "cloud_session_delta":
		case "cloud_session_status":
		case "code_change_published":
		case "dev_intent":
		case "feedback_draft_queued":
		case "upgrade_relay_marker":
		case "worker_shutting_down":
		case "turn_handoff_available":
		case "inherited_asks_settled":
		case "peer_message_hold":
		case "bridge_state":
		case "voice_call_talk":
		case "placed":
		case "start_folder":
		case "rewind_stand_in":
		case "checkpoint_done":
		case "turn_starting":
		case "turn_began_before_init":
		case "tool_host_result":
		case "turn_preempted":
		case "per_turn_effort_changed":
		case "control_request_progress":
		case "permission_check_status":
		case "shell_cwd":
		case "file_snapshot":
		case "files_persisted":
		case "commands_changed":
		case "elicitation_complete":
		case "memory_recall":
		case "thinking":
			return { type: "unused" };
		default:
			return subtype.startsWith("ui_")
				? { type: "unused" }
				: { type: "reported", subtype, raw };
	}
}

function vcsChange(
	kind: string,
	branch: string | undefined,
): Pick<Extract<ClaudeLine, { type: "said" }>, "words" | "detail"> {
	const detail = `vcs_state_changed: ${kind}${branch === undefined ? "" : ` on ${branch}`}`;
	if (branch === undefined)
		return { words: NOTICE_WORDS.repositoryChanged(), detail };
	switch (kind) {
		case "push":
			return { words: NOTICE_WORDS.pushed(branch), detail: undefined };
		case "commit":
			return { words: NOTICE_WORDS.committed(branch), detail: undefined };
		case "merge":
			return { words: NOTICE_WORDS.merged(branch), detail: undefined };
		case "rebase":
			return { words: NOTICE_WORDS.rebased(branch), detail: undefined };
		default:
			return { words: NOTICE_WORDS.repositoryChanged(), detail };
	}
}

function noticeLevel(
	value: JsonValue | undefined,
	at: Place,
	f: Fields,
): EntryLevel {
	const level = f.optionalString(value, at);
	return level === "warning" || level === "error" ? level : "info";
}

function decodeStreamEvent(event: JsonObject, f: Fields): StreamEvent {
	const type = f.string(event.type, Place.of("stream_event.event.type"));
	const at = Place.of(`stream_event.event(${type})`);
	switch (type) {
		case "message_start": {
			const message = f.object(event.message, at.at("message"));
			return {
				kind: "message_start",
				messageId: f.string(message.id, at.at("message").at("id")),
			};
		}
		case "content_block_start":
			return {
				kind: "block_start",
				index: f.number(event.index, at.at("index")),
				block: decodeContentBlock(
					f.object(event.content_block, at.at("content_block")),
					at.at("content_block"),
					f,
				),
			};
		case "content_block_delta":
			return {
				kind: "delta",
				index: f.number(event.index, at.at("index")),
				delta: decodeDelta(
					f.object(event.delta, at.at("delta")),
					at.at("delta"),
					f,
				),
			};
		case "message_stop":
			return { kind: "message_stop" };
		case "message_delta": {
			const usage = f.optionalObject(event.usage, at.at("usage"));
			return {
				kind: "message_delta",
				outputTokens: f.optionalNumber(
					usage?.[CLAUDE_USAGE.output],
					at.at("usage").at(CLAUDE_USAGE.output),
				),
			};
		}
		// The block's end is told by its complete `assistant` message.
		case "content_block_stop":
		case "ping":
			return { kind: "unused" };
		default:
			return { kind: "unknown", key: `stream_event/${type}`, raw: event };
	}
}

function decodeDelta(delta: JsonObject, at: Place, f: Fields): Delta {
	const type = f.string(delta.type, at.at("type"));
	switch (type) {
		case "text_delta":
			return { kind: "text", text: f.string(delta.text, at.at("text")) };
		case "thinking_delta":
			return {
				kind: "thinking",
				text: f.string(delta.thinking, at.at("thinking")),
			};
		// A tool's input arrives whole in the complete message; a thinking
		// block's signature and a text's citations are not drawn.
		case "input_json_delta":
		case "signature_delta":
		case "citations_delta":
			return { kind: "unused" };
		default:
			return { kind: "unknown", key: `delta/${type}`, raw: delta };
	}
}

function decodeContentBlock(
	block: JsonObject,
	at: Place,
	f: Fields,
): ContentBlock {
	const type = f.string(block.type, at.at("type"));
	switch (type) {
		case "text":
			return { kind: "text", text: f.string(block.text, at.at("text")) };
		case "thinking":
			return {
				kind: "thinking",
				text: f.string(block.thinking, at.at("thinking")),
			};
		case "tool_use":
			return {
				kind: "tool_use",
				id: f.string(block.id, at.at("id")),
				name: f.string(block.name, at.at("name")),
				input: f.object(block.input, at.at("input")),
			};
		// The advisor (`--advisor`) is a tool the API runs itself: the call and
		// its answer are both blocks of the assistant's message. Observed from
		// 2.1.326. Claude Code asks the API for no other such tool in its own
		// messages, so any other one is still said to be unknown.
		case "server_tool_use": {
			const name = f.string(block.name, at.at("name"));
			if (name !== "advisor")
				return { kind: "unknown", key: `content/${type}`, raw: block };
			return {
				kind: "tool_use",
				id: f.string(block.id, at.at("id")),
				name,
				input: f.object(block.input, at.at("input")),
			};
		}
		case "advisor_tool_result":
			return decodeAdvisorResult(block, at, f);
		case "redacted_thinking":
			return { kind: "unused" };
		default:
			return { kind: "unknown", key: `content/${type}`, raw: block };
	}
}

/**
 * The advisor's answer: its advice in the clear, or encrypted for the model
 * alone, or the code of why it gave none.
 */
function decodeAdvisorResult(
	block: JsonObject,
	at: Place,
	f: Fields,
): ToolResultBlock {
	const content = f.object(block.content, at.at("content"));
	const type = f.string(content.type, at.at("content").at("type"));
	const answered = (part: ResultPart, isError = false): ToolResultBlock => ({
		kind: "tool_result",
		toolUseId: f.string(block.tool_use_id, at.at("tool_use_id")),
		isError,
		parts: [part],
	});
	switch (type) {
		case "advisor_result":
			return answered({
				kind: "text",
				text: f.string(content.text, at.at("content").at("text")),
			});
		case "advisor_redacted_result":
			return answered({
				kind: "text",
				text: "アドバイザーが会話を確認しました。助言は暗号化されていて、モデルだけが読めます。",
			});
		case "advisor_tool_result_error":
			return answered(
				{
					kind: "text",
					text: f.string(content.error_code, at.at("content").at("error_code")),
				},
				true,
			);
		default:
			return answered({
				kind: "unknown",
				key: `advisor_tool_result/${type}`,
				raw: content,
			});
	}
}

/**
 * A local slash command's answer. Asked one over stream-json (`/mcp`,
 * `/cost`), the CLI runs it without the model and prints neither an echo of
 * the message nor a `local_command` event, only an assistant message of the
 * model `<synthetic>` (the SDK's word for the message a local command's
 * output comes on) and then the command's `result`. That message says which
 * command ran (`local_command_run`) and what it printed, in the tags the
 * session file records a local command in (`local_command_source`), so it is
 * read as the session file's record of the command: the command, then its
 * output. Neither field is in the SDK's types; `docs/agent-gui.md` says on
 * which versions they were observed.
 */
function decodeRanCommand(
	raw: JsonObject,
	at: Place,
	f: Fields,
): Extract<ClaudeLine, { type: "user" }> | undefined {
	if (raw.local_command_run === undefined) return undefined;
	const run = f.object(raw.local_command_run, at.at("local_command_run"));
	const command = f.string(
		run.command,
		at.at("local_command_run").at("command"),
	);
	const args = f.string(run.args, at.at("local_command_run").at("args")).trim();
	const source = f.string(
		raw.local_command_source,
		at.at("local_command_source"),
	);
	return {
		type: "user",
		parent: f.parent(raw, "assistant"),
		uuid: f.optionalString(raw.uuid, at.at("uuid")),
		replay: false,
		authoredByCli: true,
		content: [
			{
				kind: "command",
				line: args === "" ? `/${command}` : `/${command} ${args}`,
				ran: true,
			},
			...textBlock(source),
		],
		toolResult: NO_TOOL_RESULT,
	};
}

function decodeAssistant(
	raw: JsonObject,
	f: Fields,
): Extract<ClaudeLine, { type: "assistant" }> {
	const message = f.object(raw.message, Place.of("assistant.message"));
	const usage = messageUsage(message.usage, f);
	return {
		type: "assistant",
		parent: f.parent(raw, "assistant"),
		uuid: f.optionalString(raw.uuid, Place.of("assistant.uuid")),
		messageId: f.string(message.id, Place.of("assistant.message.id")),
		content: f.objects(message.content, ASSISTANT_CONTENT, (block, at) =>
			decodeContentBlock(block, at, f),
		),
		error: f.optionalString(raw.error, Place.of("assistant.error")),
		model: f.optionalString(message.model, Place.of("assistant.message.model")),
		contextTokens: contextTokens(usage),
		cache: cacheSaid(usage, f),
		used:
			message.usage === undefined || message.usage === null
				? undefined
				: {
						counts: claudeCounts(usage.raw),
						...(usage.raw.speed === "fast" ? { fast: true as const } : {}),
					},
		timestamp: f.optionalTime(raw.timestamp, Place.of("assistant.timestamp")),
	};
}

/** A message's `usage`, as it is counted: undefined where the CLI gave no such count. */
function messageUsage(value: JsonValue | undefined, f: Fields) {
	const at = Place.of("assistant.message.usage");
	const usage = f.optionalObject(value, at) ?? {};
	const count = (key: string) => f.optionalNumber(usage[key], at.at(key));
	return {
		at,
		raw: usage,
		input: count(CLAUDE_USAGE.input),
		write: count(CLAUDE_USAGE.cacheWrite),
		read: count(CLAUDE_USAGE.cacheRead),
		output: count(CLAUDE_USAGE.output),
	};
}

type MessageUsage = ReturnType<typeof messageUsage>;

function contextTokens(usage: MessageUsage): number | undefined {
	const { input, write, read, output } = usage;
	return [input, write, read, output].every((count) => count === undefined)
		? undefined
		: (input ?? 0) + (write ?? 0) + (read ?? 0) + (output ?? 0);
}

function cacheSaid(
	{ at, raw: usage, write, read }: MessageUsage,
	f: Fields,
): { readonly ttlSaid: boolean } | undefined {
	if (write === undefined && read === undefined) return undefined;
	const splitAt = at.at(CLAUDE_USAGE.split);
	const split = f.optionalObject(usage[CLAUDE_USAGE.split], splitAt) ?? {};
	const kept = [CLAUDE_USAGE.write5m, CLAUDE_USAGE.write1h].map((key) =>
		f.optionalNumber(split[key], splitAt.at(key)),
	);
	return { ttlSaid: kept.some((tokens) => (tokens ?? 0) > 0) };
}

function contextWindows(
	value: JsonValue | undefined,
	f: Fields,
): Readonly<Record<string, number>> {
	if (value === undefined || value === null) return {};
	const models = f.object(value, Place.of("result.modelUsage"));
	const windows: Record<string, number> = {};
	for (const [model, usage] of Object.entries(models)) {
		const path = Place.of("result.modelUsage").at(model);
		const window = f.optionalNumber(
			f.object(usage, path).contextWindow,
			path.at("contextWindow"),
		);
		if (window !== undefined) windows[model] = window;
	}
	return windows;
}

/**
 * Where the CLI says a user message came from (`origin.kind`,
 * `SDKMessageOrigin`); with none, a person's own (`human`), as the SDK
 * documents the field's absence.
 */
function originKind(raw: JsonObject, f: Fields): string {
	if (raw.origin === undefined || raw.origin === null) return "human";
	return f.string(
		f.object(raw.origin, Place.of("user.origin")).kind,
		Place.of("user.origin.kind"),
	);
}

function decodeUser(
	raw: JsonObject,
	f: Fields,
): Extract<ClaudeLine, { type: "user" }> {
	const message = f.object(raw.message, Place.of("user.message"));
	const content = message.content;
	return {
		type: "user",
		parent: f.parent(raw, "user"),
		uuid: f.optionalString(raw.uuid, Place.of("user.uuid")),
		echoOf: f.optionalString(
			raw[ECHO_OF_KEY],
			Place.of("user").at(ECHO_OF_KEY),
		),
		replay: raw.isReplay === true,
		authoredByCli: raw.isSynthetic === true || originKind(raw, f) !== "human",
		content: (typeof content === "string"
			? [textBlock(content)]
			: f.objects(content, USER_CONTENT, (block, at) =>
					decodeUserBlock(block, at, f),
				)
		).flat(),
		toolResult: decodeToolUseResult(raw.tool_use_result, f),
	};
}

function decodeToolUseResult(
	value: JsonValue | undefined,
	f: Fields,
): ToolUseResult {
	// A string is the words of a call that failed, and an array an MCP
	// tool's content blocks again: both are what the tool_result block
	// already carries, and neither starts a task.
	if (
		value === undefined ||
		value === null ||
		typeof value === "string" ||
		Array.isArray(value)
	)
		return NO_TOOL_RESULT;
	const at = Place.of("user.tool_use_result");
	const result = f.object(value, at);
	const text = (key: string) => f.optionalString(result[key], at.at(key));
	const path = text("filePath");
	const hunks =
		result.structuredPatch === undefined || result.structuredPatch === null
			? []
			: f
					.array(result.structuredPatch, at.at("structuredPatch"))
					.map((each, index) =>
						unifiedHunk(
							f.object(each, at.at("structuredPatch").item(index)),
							at.at("structuredPatch").item(index),
							f,
						),
					);
	return {
		launchedTask:
			result.status === "async_launched" || result.status === "remote_launched"
				? (text("agentId") ?? f.string(result.taskId, at.at("taskId")))
				: undefined,
		teammate:
			result.status === "teammate_spawned"
				? f.string(result.name, at.at("name"))
				: undefined,
		stdout: text("stdout"),
		stderr: text("stderr"),
		interrupted:
			result.interrupted === undefined
				? false
				: f.boolean(result.interrupted, at.at("interrupted")),
		backgroundTask: text("backgroundTaskId"),
		patch:
			path === undefined || hunks.length === 0
				? undefined
				: { path, unifiedDiff: hunks.join("\n") },
		persistedPath: text("persistedOutputPath"),
		answered:
			result.answers === undefined
				? undefined
				: answeredQuestions(result, at, f),
	};
}

function answeredQuestions(
	result: JsonObject,
	at: Place,
	f: Fields,
): AnsweredQuestions {
	const answers = f.object(result.answers, at.at("answers"));
	const annotations =
		f.optionalObject(result.annotations, at.at("annotations")) ?? {};
	const notes: Record<string, string> = {};
	for (const [question, annotation] of Object.entries(annotations)) {
		const path = at.at(`annotations[${JSON.stringify(question)}]`);
		const note = f.optionalString(
			f.object(annotation, path).notes,
			path.at("notes"),
		);
		if (note !== undefined && note !== "") notes[question] = note;
	}
	return {
		questions: decodeQuestions(result, at, f),
		values: Object.fromEntries(
			Object.entries(answers).map(([question, answer]) => {
				const path = at.at(`answers[${JSON.stringify(question)}]`);
				return [
					question,
					Array.isArray(answer)
						? f.strings(answer, path)
						: f.string(answer, path),
				];
			}),
		),
		notes,
	};
}

/** One hunk of a `structuredPatch`, as a unified diff writes it. */
function unifiedHunk(hunk: JsonObject, at: Place, f: Fields): string {
	const n = (key: string) => f.number(hunk[key], at.at(key));
	const lines = f.strings(hunk.lines, at.at("lines"));
	return [
		`@@ -${n("oldStart")},${n("oldLines")} +${n("newStart")},${n("newLines")} @@`,
		...lines,
	].join("\n");
}

function decodeUserBlock(
	block: JsonObject,
	at: Place,
	f: Fields,
): UserBlock | UserBlock[] {
	const type = f.string(block.type, at.at("type"));
	switch (type) {
		case "text":
			return textBlock(f.string(block.text, at.at("text")));
		case "tool_result":
			return {
				kind: "tool_result",
				toolUseId: f.string(block.tool_use_id, at.at("tool_use_id")),
				isError:
					block.is_error === undefined
						? false
						: f.boolean(block.is_error, at.at("is_error")),
				parts: toolResultParts(block.content, at.at("content"), f),
			};
		case "image":
			return { kind: "image", image: decodeImage(block, at, f) };
		default:
			return { kind: "unknown", key: `content/${type}`, raw: block };
	}
}

function toolResultParts(
	content: JsonValue | undefined,
	at: Place,
	f: Fields,
): readonly ResultPart[] {
	if (content === undefined || content === null) return [];
	if (typeof content === "string") return [{ kind: "text", text: content }];
	return f.objects(content, at, (block, path): ResultPart => {
		const type = f.string(block.type, path.at("type"));
		switch (type) {
			case "text":
				return { kind: "text", text: f.string(block.text, path.at("text")) };
			case "image":
				return { kind: "image", image: decodeImage(block, path, f) };
			case "tool_reference":
				return {
					kind: "reference",
					name: f.string(block.tool_name, path.at("tool_name")),
				};
			default:
				return { kind: "unknown", key: `tool_result/${type}`, raw: block };
		}
	});
}

function decodeImage(block: JsonObject, at: Place, f: Fields): ImageRef {
	const source = f.object(block.source, at.at("source"));
	const type = f.string(source.type, at.at("source").at("type"));
	switch (type) {
		case "base64":
			return imageOfBytes(
				f.string(source.media_type, at.at("source").at("media_type")),
				f.string(source.data, at.at("source").at("data")),
			);
		case "url":
			return imageAtUrl(f.string(source.url, at.at("source").at("url")));
		// An image the API's file store holds: named by its id, not drawable here.
		case "file":
			return imageAtPath(
				f.string(source.file_id, at.at("source").at("file_id")),
			);
		default:
			return f.fail(
				at.at("source").at("type"),
				`"base64", "url" or "file", not ${JSON.stringify(type)}`,
			);
	}
}

function decodeResult(
	raw: JsonObject,
	f: Fields,
): Extract<ClaudeLine, { type: "result" }> {
	const usage = f.optionalObject(raw.usage, Place.of("result.usage"));
	return {
		type: "result",
		isError: f.boolean(raw.is_error, Place.of("result.is_error")),
		subtype: f.string(raw.subtype, Place.of("result.subtype")),
		durationMs: f.optionalNumber(
			raw.duration_ms,
			Place.of("result.duration_ms"),
		),
		result: f.optionalString(raw.result, Place.of("result.result")),
		modelTurns: f.optionalNumber(raw.num_turns, Place.of("result.num_turns")),
		localCommand: f.optionalString(
			raw.local_command,
			Place.of("result.local_command"),
		),
		errors: f.optionalStrings(raw.errors, Place.of("result.errors")),
		costUsd: f.optionalNumber(
			raw.total_cost_usd,
			Place.of("result.total_cost_usd"),
		),
		contextWindows: contextWindows(raw.modelUsage, f),
		usage:
			usage === undefined
				? undefined
				: {
						inputTokens: f.optionalNumber(
							usage[CLAUDE_USAGE.input],
							Place.of(`result.usage.${CLAUDE_USAGE.input}`),
						),
						outputTokens: f.optionalNumber(
							usage[CLAUDE_USAGE.output],
							Place.of(`result.usage.${CLAUDE_USAGE.output}`),
						),
						cachedInputTokens: f.optionalNumber(
							usage[CLAUDE_USAGE.cacheRead],
							Place.of(`result.usage.${CLAUDE_USAGE.cacheRead}`),
						),
					},
	};
}

export interface RunResult {
	readonly isError: boolean;
	readonly subtype: string;
	/** Its answer, trimmed; of an API error, the error's words. */
	readonly text: string;
	/** All it says: its text, and the errors of a run the CLI itself ended. */
	readonly words: readonly string[];
	/** The message, for what else it holds. */
	readonly raw: JsonObject;
}

/**
 * What a run of `claude -p` that has ended came to, from the messages it
 * wrote: its message of type `result`, wherever it is, for around it may be
 * every other message of the run (`--output-format json` writes them all
 * where the CLI's verbose output is on: by a `--verbose` among the profile's
 * arguments, or by a `verbose` in the CLI's own `.claude.json`, which
 * `--setting-sources ""` does not leave out). The last one counts: a run that
 * goes on after a result ends with another. Undefined: it wrote none.
 */
export function resultOf(
	messages: readonly JsonObject[],
): RunResult | undefined {
	const raw = messages.filter((message) => message.type === "result").at(-1);
	if (raw === undefined) return undefined;
	const { isError, subtype, result, errors } = decodeResult(
		raw,
		new SoftFields(undefined),
	);
	const text = (result ?? "").trim();
	return {
		isError,
		subtype,
		text,
		words: [text, ...errors].filter((one) => one !== ""),
		raw,
	};
}

/**
 * What a line DevHub could not decode still has to do, when it is one the
 * conversation waits on: a `result` still ends the turn, and a request of the
 * CLI's is still refused, so that the CLI is not left waiting for an answer
 * that never comes.
 */
export function fallbackLine(line: string): ClaudeLine | undefined {
	const f = new SoftFields(undefined);
	let raw: JsonObject;
	try {
		raw = f.object(JSON.parse(line) as JsonValue);
	} catch {
		return undefined;
	}
	if (raw.type === "result")
		return {
			...decodeResult(raw, f),
			// A count read as nothing would be told as none used.
			usage: undefined,
			contextWindows: {},
		};
	if (raw.type === "control_request") {
		const { requestId, subtype } = controlRequest(raw, f);
		if (requestId !== UNREADABLE)
			return {
				type: "control_request_unserved",
				controlId: requestId,
				subtype,
				raw,
			};
	}
	return undefined;
}

/**
 * A `rate_limit_event`. The CLI reports every window it tracks under
 * `unifiedWindows`, keyed by its name (`five_hour`, `seven_day`,
 * `seven_day_overage_included`); the top-level fields repeat one of them,
 * named by `rateLimitType`. An event without `unifiedWindows` reports that one
 * window alone. No window is required (`usageWindows.ts` says why): the
 * windows a plan reports are the reading.
 */
function decodeRateLimit(raw: JsonObject, f: Fields): ClaudeLine {
	const at = Place.of("rate_limit_event.rate_limit_info");
	const info = f.object(raw.rate_limit_info, at);
	// The limiting window is named only when the CLI knows it
	// (`rateLimitType` is optional): an event that names none says nothing
	// about any one window.
	const limiting = f.optionalString(info.rateLimitType, at.at("rateLimitType"));
	const windows =
		info.unifiedWindows === undefined
			? limiting === undefined
				? []
				: [[limiting, info, at] as const]
			: inWindowOrder(
					Object.entries(
						f.object(info.unifiedWindows, at.at("unifiedWindows")),
					),
				).map(([key, value]) => {
					const path = at.at("unifiedWindows").at(key);
					return [key, f.object(value, path), path] as const;
				});
	return {
		type: "rate_limit",
		status: f.optionalString(info.status, at.at("status")),
		resetsAt: resetsAtOf(info, at, f),
		windows: windows.map(([key, window, path]) => {
			const utilization = f.optionalNumber(
				window.utilization,
				path.at("utilization"),
			);
			return {
				...claudeWindow(key),
				// A fraction on the wire; a percentage in the model.
				usedPercent: utilization === undefined ? undefined : utilization * 100,
				resetsAt: resetsAtOf(window, path, f),
			};
		}),
	};
}

/** `resetsAt`: epoch seconds on the wire; milliseconds in the model. */
function resetsAtOf(
	from: JsonObject,
	path: Place,
	f: Fields,
): number | undefined {
	const seconds = f.optionalNumber(from.resetsAt, path.at("resetsAt"));
	return seconds === undefined ? undefined : seconds * 1000;
}

/**
 * DevHub wrote every line of `in.log`, so one of any other shape is no version
 * skew: it is DevHub's own writer and reader disagreeing.
 */
export function decodeSent(line: string): SentLine {
	const f = new Fields(undefined);
	const raw = parse(line, f, "sent line");
	const type = f.string(raw.type, Place.of("sent line.type"));
	switch (type) {
		case "user": {
			const message = f.object(raw.message, Place.of("sent user.message"));
			const uuid = f.optionalString(raw.uuid, Place.of("sent user.uuid"));
			const origin = sentOrigin(
				f.string(raw[ORIGIN_KEY], Place.of("sent user").at(ORIGIN_KEY)),
			);
			const content = message.content;
			if (typeof content === "string")
				return { type: "user", uuid, text: content, images: [], origin };
			const blocks = f.objects(
				content,
				Place.of("sent user.message.content"),
				(block, at): { text: string } | { image: SentImage } => {
					switch (f.string(block.type, at.at("type"))) {
						case "text":
							return { text: f.string(block.text, at.at("text")) };
						case "image": {
							const image = decodeImage(block, at, f);
							if (!isSentImage(image))
								return f.fail(at.at("source").at("type"), `"base64"`);
							return { image };
						}
						default:
							return f.fail(at.at("type"), `"text" or "image"`);
					}
				},
			);
			return {
				type: "user",
				uuid,
				text: blocks
					.flatMap((each) => ("text" in each ? [each.text] : []))
					.join("\n"),
				images: blocks.flatMap((each) => ("image" in each ? [each.image] : [])),
				origin,
			};
		}
		case "control_request": {
			const request = f.object(
				raw.request,
				Place.of("sent control_request.request"),
			);
			return {
				type: "control_request",
				controlId: f.string(
					raw.request_id,
					Place.of("sent control_request.request_id"),
				),
				request:
					readControl(request, f) ??
					f.fail(
						Place.of("sent control_request.request.subtype"),
						"a control request DevHub writes",
					),
			};
		}
		case "control_response": {
			const response = f.object(
				raw.response,
				Place.of("sent control_response.response"),
			);
			const requestId = f.string(
				response.request_id,
				Place.of("sent control_response.response.request_id"),
			);
			if (
				f.string(
					response.subtype,
					Place.of("sent control_response.response.subtype"),
				) === "error"
			) {
				return { type: "control_refusal", controlId: requestId };
			}
			const inner = f.object(
				response.response,
				Place.of("sent control_response.response.response"),
			);
			// A permission's answer says how it behaves; an elicitation's, what
			// the person did with it.
			const key = inner.behavior !== undefined ? "behavior" : "action";
			const answers: readonly SentAnswer[] = SENT_ANSWERS[key];
			const path = Place.of("sent control_response.response.response").at(key);
			const said = f.string(inner[key], path);
			const answer = answers.find((each) => each === said);
			if (answer === undefined) {
				return f.fail(path, answers.map((each) => `"${each}"`).join(" or "));
			}
			return {
				type: "control_response",
				controlId: requestId,
				answer,
				...(typeof inner.message === "string"
					? { message: inner.message }
					: {}),
			};
		}
		default:
			return f.fail(
				Place.of("sent line.type"),
				`a line DevHub writes, not ${JSON.stringify(type)}`,
			);
	}
}
