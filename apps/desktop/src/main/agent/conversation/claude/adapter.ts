/**
 * Claude's stream-json conversation, as a `ProtocolAdapter` (design §3.3).
 *
 * # Entry ids
 *
 * Every entry's id is built from the CLI's own ids, so the same lines always
 * make the same transcript — live, or replayed from the journal by another
 * boot of DevHub:
 *
 * - `user:<uuid>` for a user message, by the uuid the CLI gave its echo;
 * - `assistant:<message id>:<first block>` for a run of text and thinking
 *   blocks of one message. A message that says something, calls a tool and
 *   says something more is two assistant entries with the tool between them,
 *   so the transcript keeps the order it was said in;
 * - `tool:<tool_use id>` for a tool call; a subagent's entries name the call
 *   that started it (`parent_tool_use_id`) as their parent;
 * - `notice:<n>` and `turn:<n>`, counted, for what has no id of its own;
 *   a notice said once has an id of its own instead: `notice:overdue:<send>`
 *   once a send, `notice:turns-unsaid:<launch>` once a CLI's start.
 *
 * # Streaming
 *
 * `stream_event`s open a message and its blocks and grow them by deltas; the
 * complete `assistant` message that follows each block finalizes it. The CLI
 * prints the complete message one block at a time, so the n-th block of all
 * complete messages with one id is the n-th block that streamed. A message
 * that never streamed (a subagent's, without partial messages) arrives whole
 * and final from its complete messages alone, through the same code.
 *
 * # User messages
 *
 * A user message is written with the origin DevHub gave it (`devhub_origin`),
 * and it enters the transcript when the CLI echoes it back
 * (`--replay-user-messages`): that is when the CLI took it, which puts it in
 * its true place among the CLI's own lines, and it is when the turn starts.
 * An echo carries the UUID DevHub supplied on its input line. For older
 * journals without input UUIDs, a replay takes the first waiting prompt.
 * The CLI also marks as echoes (`isReplay`) messages of its own, under its
 * own UUIDs; those are read by what they are (`readsAsTyped`).
 * The words written before it that the CLI has not taken are passed over
 * (`passOver`). A turn's end answers what it took in (`answer`). A
 * user message DevHub did not send (`[Request interrupted by user]`, the text
 * of a command's output) is shown as a notice — it is the CLI speaking, not
 * the person.
 */

import { randomUUID } from "node:crypto";
import {
	NOTICE_WORDS,
	noticeDetail,
	type NoticeWords,
} from "../../../../model/noticeWords.js";
import { foldWorkflow, isWorkflowEvent } from "./workflow.js";
import {
	answerTo,
	TranscriptFold,
	rewindTargets,
	entryId,
	parentOf,
	requestId,
	sameRunningTasks,
	type AskedQuestion,
	type AssistantBlock,
	type AssistantEntry,
	type ConversationEvent,
	type EntryId,
	type FileDiff,
	type ImageRef,
	type JsonValue,
	type McpAction,
	type McpServer,
	type McpServerStatus,
	type McpState,
	type PlanStep,
	type Question,
	type RequestChoice,
	type RequestId,
	type SessionFacts,
	type Setting,
	type SlashCommand,
	type DropReason,
	type SendingMessage,
	type ForegroundTask,
	type RunningTask,
	type SentOrigin,
	type SubagentInfo,
	type ToolEntry,
	type ToolOutput,
	type ToolOutputPart,
	type Transcript,
	type TranscriptEntry,
	TranscriptInvariantError,
	type Usage,
	usedUpReset,
	withRateLimits,
	creditRefusal,
	signInSaid,
} from "../../../../model/conversation.js";
import {
	ProtocolMismatch,
	RESTART_MARK,
	requireStoppable,
	type AdapterStep,
	type ConversationCommand,
	type McpRequest,
	type ProtocolAdapter,
	type RewindPlan,
	type SettingName,
} from "../protocolAdapter.js";
import {
	type Elicitation,
	elicitationChoices,
	elicitationReply,
	elicitationSubject,
} from "../elicitation.js";
import { todoPlan, toolTitle } from "../toolTitle.js";
import {
	goalLine,
	type GoalControls,
	type GoalRequest,
} from "../../../../model/goal.js";
import { FILE_TOOLS, toolInputDiff } from "../../../../model/toolInputDiff.js";
import { droppedByBug } from "../../../../model/turns.js";
import { PromptCacheTracker } from "./promptCache.js";
import {
	CLAUDE_MODES,
	type ClaudeStarted,
} from "../../../../model/cliDefaults.js";
import {
	ASK_USER_QUESTION,
	NO_TOOL_RESULT,
	ORIGIN_KEY,
	RETRACTED_UUID_PREFIX,
	decodeInitialize,
	decodeMcpStatus,
	decodeReceived,
	decodeSent,
	type AnsweredQuestions,
	type ClaudeLine,
	type ContentBlock,
	type InitializeFacts,
	type McpServerState,
	type PluginLoadError,
	type ToolUseResult,
	type StreamEvent,
	type UserBlock,
} from "./decode.js";

type JsonObject = { readonly [key: string]: JsonValue };

/** A JSON value as an object, or undefined. */
function asObject(value: JsonValue | undefined): JsonObject | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonObject)
		: undefined;
}

/** A received line's `type` (and `subtype`), for the log; `(not JSON)` for a line that is not. */
function rawTypeOf(line: string): string {
	try {
		const value = asObject(JSON.parse(line) as JsonValue);
		if (value === undefined) return "(not an object)";
		const type = typeof value.type === "string" ? value.type : "(no type)";
		return typeof value.subtype === "string"
			? `${type}/${value.subtype}`
			: type;
	} catch {
		return "(not JSON)";
	}
}

/**
 * What a line DevHub could not decode still has to do, when it is one the
 * conversation waits on: a turn's `result` still ends the turn (with what of
 * it can be read), and a request of the CLI's is still answered — refused —
 * so that the CLI is not left waiting for an answer that never comes. Any
 * other line is skipped.
 */
function fallbackLine(line: string): ClaudeLine | undefined {
	let raw: JsonObject | undefined;
	try {
		raw = asObject(JSON.parse(line) as JsonValue);
	} catch {
		return undefined;
	}
	if (raw === undefined) return undefined;
	const text = (value: JsonValue | undefined) =>
		typeof value === "string" ? value : undefined;
	const number = (value: JsonValue | undefined) =>
		typeof value === "number" ? value : undefined;
	if (raw.type === "result") {
		return {
			type: "result",
			isError: raw.is_error === true,
			subtype: text(raw.subtype) ?? "unknown",
			durationMs: number(raw.duration_ms),
			result: text(raw.result),
			modelTurns: number(raw.num_turns),
			localCommand: text(raw.local_command),
			errors: Array.isArray(raw.errors)
				? raw.errors.flatMap((each) => (typeof each === "string" ? [each] : []))
				: [],
			costUsd: number(raw.total_cost_usd),
			usage: undefined,
			contextWindows: {},
		};
	}
	const requestId = text(raw.request_id);
	if (raw.type === "control_request" && requestId !== undefined) {
		const subtype = text(asObject(raw.request)?.subtype) ?? "(unreadable)";
		return { type: "control_request_unserved", requestId, subtype, raw };
	}
	return undefined;
}

/** A received line as the transcript attaches it: its JSON, or the text itself. */
function rawOf(line: string): JsonValue {
	try {
		return JSON.parse(line) as JsonValue;
	} catch {
		return line.length > 4_000 ? `${line.slice(0, 4_000)}…` : line;
	}
}

/**
 * Commands DevHub answers with its own picker rather than sending (design
 * §3.3): the header picker of a setting, or the Workspace's earlier sessions.
 */
const PICKED: Readonly<
	Record<string, Exclude<SlashCommand["route"], "message">>
> = {
	model: "model",
	effort: "effort",
	permissions: "mode",
	resume: "resume",
	restart: "restart",
	mcp: "mcp",
	// Its own `/goal`, where the CLI lists it: read by DevHub and written at
	// once as the CLI's `/goal` line (`model/goal.ts`), never held.
	goal: "goal",
};

/**
 * DevHub's own commands, offered whether or not the CLI lists them:
 * `/resume`, since stream-json has no picker of its own, `/restart`, since
 * only DevHub can start the CLI again, and `/mcp`, since -p mode has no MCP
 * panel of its own (MCP docs, "non-interactive mode").
 */
const DEVHUB_COMMANDS = [
	{
		name: "resume",
		description: "このワークスペースの以前のセッションを続ける",
		argumentHint: undefined,
	},
	{
		name: "restart",
		description:
			"セッションを再起動する: CLI を始め直し、MCP サーバーにつなぎ直す",
		argumentHint: undefined,
	},
	{
		name: "mcp",
		description: "MCP サーバー: 状態の確認、再接続、有効化・無効化、サインイン",
		argumentHint: undefined,
	},
] as const;

/** Claude's word for an MCP server's status, in the conversation's vocabulary. */
function mcpStatus(said: string): McpServerStatus {
	switch (said) {
		case "connected":
			return "connected";
		case "needs-auth":
			return "needs-sign-in";
		case "failed":
			return "failed";
		case "pending":
			return "connecting";
		case "disabled":
			return "disabled";
		default:
			return "unknown";
	}
}

/**
 * What the panel offers for a server that stands so: each a documented
 * control request (`mcp_reconnect`, `mcp_toggle`) or the documented
 * `claude mcp login`. A server still connecting is left to finish.
 */
function mcpActions(status: McpServerStatus): readonly McpAction[] {
	switch (status) {
		case "connected":
		case "failed":
		case "unknown":
			return ["reconnect", "disable"];
		case "needs-sign-in":
			return ["sign-in", "reconnect", "disable"];
		case "connecting":
			return ["disable"];
		case "disabled":
			return ["enable"];
	}
}

/** The person's MCP request a control request of DevHub's is, if it is one. */
function mcpWorking(request: JsonObject): McpState["working"] {
	const server = request.serverName;
	if (typeof server !== "string") return [];
	if (request.subtype === "mcp_reconnect")
		return [{ server, action: "reconnect" }];
	if (request.subtype === "mcp_toggle")
		return [
			{ server, action: request.enabled === true ? "enable" : "disable" },
		];
	return [];
}

/** How a refused MCP request reads in the panel. */
const MCP_ACTION_NAMES: Readonly<Record<string, string>> = {
	mcp_status: "MCP サーバーの一覧",
	mcp_reconnect: "再接続",
	mcp_toggle: "有効化・無効化",
};

/** Commands that only work in the TUI; "continue in terminal" is the way to them. */
const TUI_ONLY = new Set(["login", "logout"]);

/** The values `--permission-mode` takes (`CLAUDE_MODES`). */
const MODES: Setting["choices"] = CLAUDE_MODES;

const EFFORT_COMMAND = /^\/effort\s+(\S+)\s*$/u;

/**
 * The suffix that picks a model's 1M token context window, on an alias or a
 * full model name alike (`opus[1m]`, `claude-opus-4-8[1m]`): Claude Code's
 * model configuration, "Extended context".
 */
const LONG_CONTEXT = "[1m]";

/**
 * The handshake's choice a model name is: the choice by that value (what
 * `set_model` was given), else one that resolves to it — a named alias
 * before `default`, which resolves to whatever the default is today.
 */
function listedAs(
	models: InitializeFacts["models"],
	name: string,
): InitializeFacts["models"][number] | undefined {
	return (
		models.find((model) => model.id === name) ??
		models.find((model) => model.id !== "default" && model.resolved === name) ??
		models.find((model) => model.resolved === name)
	);
}

/**
 * How a model choice reads, in the picker's list and as its current value
 * alike: the full model name the session would report for it, and the value
 * `/model` is given for it when that is another name (`opus`, `default`),
 * so two choices that resolve to the same model today still read apart. The
 * CLI's own display name goes beside it (`detail`).
 */
function modelChoice(
	value: string,
	resolved: string | undefined,
	displayName: string | undefined,
): Setting["choices"][number] {
	return {
		id: value,
		label:
			resolved === undefined || resolved === value
				? value
				: `${resolved} (${value})`,
		...(displayName === undefined ? {} : { detail: displayName }),
		...(resolved === undefined ? {} : { resolved }),
	};
}

/** What a message the CLI wrote itself (an error, an interruption) names as its model. */
const SYNTHETIC_MODEL = "<synthetic>";

/** The tools that start a subagent. */
const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);

/** The call of a result whose call this transcript never drew (`orphanCall`). */
const UNKNOWN_CALL = "DevHub が始まりを見ていない呼び出し";

/** A subagent whose starting call this transcript never drew (`parentOf`), in the words its card has. */
const EARLIER_SUBAGENT = "このセッションで以前に始めたサブエージェント";

const NO_USAGE: Usage = {
	inputTokens: undefined,
	outputTokens: undefined,
	cachedInputTokens: undefined,
	contextTokens: undefined,
	contextWindow: undefined,
	costUsd: undefined,
	rateLimits: undefined,
};

const ALLOW_ONCE: RequestChoice = {
	id: "allow",
	label: "今回だけ許可",
	tone: "allow",
	takesText: false,
};
const DENY: RequestChoice = {
	id: "deny",
	label: "拒否",
	tone: "deny",
	takesText: true,
};
const DECLINE: RequestChoice = {
	id: "deny",
	label: "拒否",
	tone: "deny",
	takesText: true,
};

/** The `error` of an assistant message whose request the API refused as unauthenticated. */
const SIGNED_OUT = "authentication_failed";
/** How to sign claude in again, in its documented commands (CLI reference). */
const CLAUDE_SIGN_IN =
	"このエージェントのマシンのターミナルで `claude auth login` (claude の中なら `/login`) を実行してサインインし、もう一度試してください。";
/** The API error of an answer a usage or rate limit refused (`SDKAssistantMessageError`). */
const RATE_LIMITED = "rate_limit";

const DENIED_WITHOUT_WORDS = "DevHub で拒否されました。";
/** A declined AskUserQuestion's message when the person gave no reason. */
const DECLINED_WITHOUT_WORDS = "DevHub でこれらの質問への回答を断られました。";

/**
 * The first CLI whose print mode resumes a session cut after a message
 * (`--resume-session-at`, the Agent SDK's `resumeSessionAt`) together with
 * `--resume-drops-turn`, documented as needing it. DevHub does not pass
 * `--resume-drops-turn`: it declares the one turn a cut drops and refuses a
 * cut that drops more, and a rewind drops every turn after the cut.
 */
const RESUMES_AT_A_MESSAGE = [2, 1, 223] as const;

/** One block of a message, as far as it has come. */
type Slot =
	| {
			readonly kind: "text" | "thinking";
			readonly entry: EntryId;
			readonly block: number;
			final: boolean;
	  }
	| { readonly kind: "tool"; readonly entry: EntryId; readonly id: string }
	/**
	 * A thinking block with no text yet. The API may withhold thinking and send
	 * only its signature, so the block is drawn once it has something to say,
	 * and never if it has not.
	 */
	| { readonly kind: "unsaid" }
	| { readonly kind: "ignored" };

interface MessageState {
	readonly id: string;
	readonly parent: EntryId | null;
	readonly slots: Map<number, Slot>;
	/** How many of its blocks complete messages have delivered. */
	finals: number;
}

/** A request of the CLI's that DevHub has not answered. */
type Pending = Permission | PendingElicitation;

/** A permission request (`can_use_tool`). */
interface Permission {
	readonly kind: "permission";
	readonly input: JsonObject;
	readonly suggestions: readonly JsonObject[];
	readonly choices: readonly RequestChoice[];
	readonly asksQuestions: boolean;
	readonly entry: EntryId | undefined;
}

/** The agent, as the transcript's sentences name it. */
const AGENT = "Claude";

/**
 * Whether a user message the CLI printed reads as words a person typed: it
 * has words or images of its own, and the CLI does not say otherwise. What
 * the CLI writes itself it marks — by its fields (`isSynthetic`, an
 * `origin` other than a person's) or by its form (a command it ran and what
 * that printed, a task's notification, a teammate's message, a tool's
 * result), which the decoder has read already — and an echo of those is the
 * CLI speaking, not an echo of a message sent: a model picked here comes
 * back so (`Set model to …`, as a local command's output, under a uuid of
 * the CLI's own), and a notification queued with a prompt is echoed beside
 * it.
 */
function readsAsTyped(line: Extract<ClaudeLine, { type: "user" }>): boolean {
	return (
		!line.authoredByCli &&
		line.content.some(
			(block) => block.kind === "text" || block.kind === "image",
		)
	);
}

/** A user message DevHub wrote, waiting for the end of the turn that answers it. */
interface Unanswered {
	readonly uuid: string | undefined;
	readonly message: SendingMessage;
	/** The CLI echoed it into the conversation: drawn as an entry, no longer sending. */
	taken: boolean;
}

/**
 * What DevHub knows of one CLI process: what it was asked and has not
 * answered, what it is streaming, what it ran. All of it goes with the
 * process (a rewind, a resume, a restart); the conversation's stays.
 */
interface CliScope {
	/** Control requests DevHub wrote that the CLI has not answered, by id. */
	readonly ours: Map<string, JsonObject>;
	/**
	 * The user messages DevHub wrote that the CLI has not answered yet,
	 * oldest first: each until the end of the turn that took it in answers
	 * it (`answer`), or it is dropped — passed over (`passOver`), or the CLI
	 * started again. `taken` once the CLI echoed it into the conversation;
	 * until then it is drawn as sending.
	 */
	readonly unanswered: Unanswered[];
	/** The CLI's requests DevHub has not answered, by id. */
	readonly pending: Map<string, Pending>;
	/**
	 * The CLI's requests DevHub has answered. The CLI prints each answer back
	 * (as it replays user messages), and an echo is not a response to a
	 * request of DevHub's own.
	 */
	readonly answered: Set<string>;
	/** The message streaming now, per parent (null for the top level). */
	readonly streaming: Map<EntryId | null, MessageState>;
	/** DevHub asked the running turn to stop. */
	interrupting: boolean;
	/**
	 * The message next in line for the CLI (`sayOverdue`): the oldest not
	 * taken when a turn's end settled, or one written while the CLI had no
	 * turn open and nothing else waiting — the CLI reads it at once. The
	 * next turn's end should take it, or answer it.
	 */
	nextUp: string | undefined;
	/**
	 * The command a local command's own account drew in the turn under way
	 * (`takeCommand`, `ran`), with no message of DevHub's yet: the one its
	 * result names as written takes this place (`drawUnechoed`).
	 */
	ranCommand: EntryId | undefined;
	/**
	 * What of a usage limit the turn under way has been told: the model's
	 * answer was the API's `rate_limit` error (`limitAnswered`), and the
	 * reset of the window a `rate_limit_event` with status `rejected` named
	 * (`rejected`, whose `resetsAt` may be unknown). Read when the turn ends.
	 */
	limitAnswered: boolean;
	rejected: { readonly resetsAt: number | undefined } | undefined;
}

function newCliScope(): CliScope {
	return {
		ours: new Map(),
		unanswered: [],
		pending: new Map(),
		answered: new Set(),
		streaming: new Map(),
		interrupting: false,
		nextUp: undefined,
		ranCommand: undefined,
		limitAnswered: false,
		rejected: undefined,
	};
}

/** An MCP server's elicitation, which is about no call. */
interface PendingElicitation {
	readonly kind: "elicitation";
	readonly elicitation: Elicitation;
	readonly entry: undefined;
}

/**
 * Words DevHub wrote, as a notice names them: the first line, cut at 60
 * characters, quoted — enough to tell which, never the whole of what the
 * person or DevHub wrote.
 */
function quoted(text: string): string {
	const first = text.trim().split("\n")[0] ?? "";
	return JSON.stringify(first.length > 60 ? `${first.slice(0, 60)}…` : first);
}

/** Said after the `/compact` DevHub sent by itself (`CacheKeeper`). */

export class ClaudeAdapter implements ProtocolAdapter {
	/** The adapter's own fold of what it emits: what it reads its next steps from. */
	private readonly fold = new TranscriptFold();
	private spent = false;
	private events: ConversationEvent[] = [];
	private replies: string[] = [];

	private nextRequest = 1;
	/**
	 * What DevHub knows of the CLI process running now. A rewind, a resume
	 * and a restart start a new one, and replace this whole (`newCliScope`).
	 */
	private cli = newCliScope();
	/**
	 * Which start of a CLI this is in the conversation: 1 for the first, one
	 * more at each restart, rewind and resume. The conversation's (a replay
	 * counts the same), not the CLI's: what names the notices said once per
	 * CLI (`noticeOnce`).
	 */
	private launch = 1;
	/** How many user messages DevHub has written: what names each while it is sending. */
	private written = 0;
	/** The calls whose permission DevHub denied: the session's entries. */
	private readonly denied = new Set<EntryId>();
	/**
	 * The end of the last turn, when a usage limit stopped it and the CLI has
	 * not said when that limit resets: a `rate_limit_event` that says so
	 * before the next turn starts fills it in.
	 */
	private unresetLimit: EntryId | undefined;
	/**
	 * The subagent call each background task belongs to, by task id: what a
	 * notification that names only the task (not its call) is matched by.
	 */
	private readonly tasks = new Map<string, EntryId>();
	/**
	 * The work the turn waits on that the CLI registered as a task of its own
	 * (`task_started` with `is_backgrounded: false`: a foreground Bash command
	 * once it has run 2 s, a foreground subagent), by task id, with its call.
	 * It leaves when the CLI says it moved to the background or ended;
	 * `reportForeground` makes the rest the transcript's.
	 */
	private readonly foreground = new Map<string, EntryId>();
	/**
	 * When each call was made, by the CLI's own clock: the `timestamp` of the
	 * assistant line that carried it. A background task started by a call
	 * started then.
	 */
	private readonly callTimes = new Map<EntryId, number>();
	/** The call that spawned each teammate, by the name its messages come from. */
	private readonly teammates = new Map<string, EntryId>();
	/**
	 * The tasks the CLI last said it has working in the background
	 * (`background_tasks_changed`), which `reportBackground` makes the
	 * transcript's.
	 */
	private background: Extract<
		ClaudeLine,
		{ type: "background_tasks" }
	>["tasks"] = [];

	private readonly messages = new Map<string, MessageState>();

	private described: InitializeFacts["commands"] = [];
	/** The models the handshake listed; none known until it answers. */
	private models: InitializeFacts["models"] | undefined;
	/** The model the top level last wrote with: whose context window the usage is measured against. */
	private mainModel: string | undefined;
	/**
	 * A model was picked here (`set_model`) since the CLI last named the
	 * session's model (`system/init`): the turn under way may still answer
	 * on the old one, so its messages do not move the model shown.
	 */
	private modelPicked = false;
	/**
	 * The entries each assistant line drew, by the first
	 * `RETRACTED_UUID_PREFIX` characters of its uuid: what a retraction
	 * (`retracted_message_uuids`) names.
	 */
	private drawnBy = new Map<string, EntryId[]>();
	/** Entries the CLI took back: nothing more is drawn on them, or under them. */
	private retracted = new Set<EntryId>();
	/** Messages the CLI took back, by id: a line of one draws nothing more. */
	private retractedMessages = new Set<string>();
	/** Which message the context's size was last taken from (`mainModel`'s). */
	private contextFrom: string | undefined;
	/** The context's size before each message that set it, to go back to if the message is taken back. */
	private contextBefore = new Map<
		string,
		{
			readonly tokens: number | undefined;
			readonly model: string | undefined;
			readonly from: string | undefined;
		}
	>();
	private announced: readonly string[] = [];
	/**
	 * The session's MCP servers as the CLI last reported them (`system/init`,
	 * `mcp_status`); undefined until it has.
	 */
	private mcpServers: readonly McpServerState[] | undefined;
	/** The plugins the CLI last said did not load (`system/init`). */
	private pluginErrors: readonly PluginLoadError[] = [];
	/** The last MCP request of the person's the CLI refused (`McpState.failure`). */
	private mcpFailure: string | undefined;
	private readonly unknownSeen = new Set<string>();
	private notices = 0;
	private commandCount = 0;
	private compactions = 0;
	/** The main conversation's prompt cache, from each response's usage. */
	private readonly promptCache = new PromptCacheTracker();
	/** The last message the prompt cache counted: the CLI writes one line per block. */
	private promptCacheMessage: string | undefined;
	private turns = 0;
	private users = 0;

	/** The uuid of the last top-level message the session holds: where a resume would cut it now. */
	private lastUuid: string | undefined;
	/**
	 * For each of the person's messages that has a uuid, where a resume cuts
	 * the session to leave that message out: the message before it, or `null`
	 * for the first, which leaves nothing to resume.
	 */
	private readonly cutBefore = new Map<EntryId, string | null>();

	constructor(
		/** Names this boot of DevHub in the ids of its control requests, so none repeats across restarts. */
		private readonly bootId: string,
		/** What the command line starts the CLI on (`claudeStarted`). */
		private readonly started: ClaudeStarted = {},
	) {}

	get transcript(): Transcript {
		return this.fold.snapshot();
	}

	/** The transcript now, to read at once (`TranscriptFold.current`). */
	private get current(): Transcript {
		return this.fold.current;
	}

	opening(): readonly string[] {
		this.refuseIfSpent();
		return [this.controlRequest({ subtype: "initialize" })];
	}

	encode(command: ConversationCommand): readonly string[] {
		this.refuseIfSpent();
		switch (command.kind) {
			case "send":
				return [
					userLine(
						command.text,
						command.images,
						command.origin,
						this.running(),
					),
				];
			case "instruct":
				throw new Error(
					"Claude Code's stream-json has no way to say something to a subagent, so no subagent takes the person's messages",
				);
			case "interrupt":
				return [this.controlRequest({ subtype: "interrupt" })];
			case "stop-task":
				requireStoppable(this.current.backgroundTasks, command.task);
				return [
					this.controlRequest({ subtype: "stop_task", task_id: command.task }),
				];
			case "background":
				return [this.controlRequest(this.backgroundRequest(command.call))];
			case "answer":
				return [this.answerLine(command.request, command.answer)];
			case "mcp":
				return [this.controlRequest(this.mcpRequest(command.request))];
			case "goal":
				return [this.goalLine(command.request)];
		}
	}

	/**
	 * A goal request as Claude Code takes it: its own `/goal` command, a
	 * condition or `clear`, written as the person's message. It runs at the
	 * end of a turn that is running (the CLI's `/goal` waits for it, as any
	 * command does). Claude has no pause or budget (`SessionFacts.goals`): a
	 * request for one is DevHub's bug, since `goalRequestOf` refuses it.
	 */
	private goalLine(request: GoalRequest): string {
		const controls = this.current.session.goals;
		if (controls === undefined)
			throw new Error("this Claude Code lists no /goal command");
		if (
			request.action === "pause" ||
			request.action === "resume" ||
			(request.action === "set" && request.tokenBudget !== undefined)
		)
			throw new Error(
				`Claude Code's /goal takes no ${request.action === "set" ? "budget" : request.action}`,
			);
		return userLine(goalLine(request), [], "person", this.running());
	}

	/**
	 * The CLI's `background_tasks` control request, the Agent SDK's
	 * `backgroundTasks(toolUseId?)`: with `tool_use_id`, the one task that
	 * call started; without it, every foreground task — Ctrl+B in the CLI's
	 * terminal. A call the transcript does not offer it for is DevHub's bug:
	 * the page offers it for no other.
	 */
	private backgroundRequest(call: EntryId | undefined): JsonObject {
		const offered = this.current.foregroundTasks;
		if (call === undefined) {
			if (offered.length === 0) {
				throw new Error("nothing the turn waits on can go to the background");
			}
			return { subtype: "background_tasks" };
		}
		if (!offered.some((task) => task.call === call)) {
			throw new Error(`${call} is not running in the foreground now`);
		}
		return { subtype: "background_tasks", tool_use_id: toolUseIdOf(call) };
	}

	/**
	 * The control request that carries an MCP request: the SDK's
	 * `mcpServerStatus()`, `reconnectMcpServer(name)` and
	 * `toggleMcpServer(name, enabled)`. An action the adapter does not offer
	 * for that server now is DevHub's bug: the panel draws only the offered.
	 */
	private mcpRequest(request: McpRequest): JsonObject {
		if (request.action === "refresh") return { subtype: "mcp_status" };
		const server = this.current.mcp.servers?.find(
			(each) => each.name === request.server,
		);
		if (server === undefined || !server.actions.includes(request.action)) {
			throw new Error(
				`${request.action} is not offered for the MCP server ${request.server} now`,
			);
		}
		switch (request.action) {
			case "reconnect":
				return { subtype: "mcp_reconnect", serverName: request.server };
			case "enable":
			case "disable":
				return {
					subtype: "mcp_toggle",
					serverName: request.server,
					enabled: request.action === "enable",
				};
		}
	}

	configure(which: SettingName, id: string): AdapterStep {
		return this.step(undefined, () => {
			switch (which) {
				case "model":
					this.replies.push(
						this.controlRequest({ subtype: "set_model", model: id }),
					);
					return;
				case "mode":
					this.replies.push(
						this.controlRequest({ subtype: "set_permission_mode", mode: id }),
					);
					return;
				case "effort":
					this.replies.push(userLine(`/effort ${id}`, [], "person", false));
					return;
			}
		});
	}

	rewind(message: EntryId): RewindPlan {
		this.refuseIfSpent();
		const { sessionId, agentVersion } = this.current.session;
		if (!this.current.session.canRewind || sessionId === undefined) {
			throw new Error(
				`claude ${agentVersion ?? "(version unknown)"} cannot take back a turn: resuming at a message needs ${RESUMES_AT_A_MESSAGE.join(".")} or later`,
			);
		}
		if (!rewindTargets(this.current).has(message)) {
			throw new Error(
				`${message} is not a message the conversation can be rewound to now`,
			);
		}
		const cut = this.cutBefore.get(message);
		if (cut === undefined) {
			throw new Error(
				`${message} has no place in the session DevHub knows of, so its turn cannot be taken back`,
			);
		}
		return {
			kind: "restart",
			session:
				cut === null ? [] : ["--resume", sessionId, "--resume-session-at", cut],
			mark: [JSON.stringify({ type: "devhub_rewind", message })],
		};
	}

	resumeSession(session: string, history: readonly string[]): RewindPlan {
		this.refuseIfSpent();
		const { state, requests } = this.current;
		if (
			state.phase !== "ready" ||
			state.turn !== "none" ||
			requests.length > 0
		) {
			throw new Error(
				"the Claude conversation is not idle, so it cannot go on with another session now",
			);
		}
		return {
			kind: "restart",
			session: ["--resume", session],
			mark: [JSON.stringify({ type: "devhub_resume", session }), ...history],
		};
	}

	restart(): RewindPlan & { readonly kind: "restart" } {
		this.refuseIfSpent();
		const { sessionId } = this.current.session;
		return {
			kind: "restart",
			session: sessionId === undefined ? [] : ["--resume", sessionId],
			mark: [RESTART_MARK],
		};
	}

	sent(line: string, at?: number): AdapterStep {
		return this.step(at, () => {
			const sent = decodeSent(line);
			switch (sent.type) {
				case "user": {
					this.written += 1;
					const id = `sent:${this.written}`;
					// Nothing ahead of it and no turn open: the CLI reads it now.
					if (
						!this.current.turnOpen &&
						!this.cli.unanswered.some((each) => !each.taken)
					)
						this.cli.nextUp = id;
					this.cli.unanswered.push({
						uuid: sent.uuid,
						message: {
							id,
							text: sent.text,
							images: sent.images,
							origin: sent.origin,
						},
						taken: false,
					});
					this.emitSending();
					// A message written is a turn under way until the CLI ends
					// the turn that answers it.
					const { state } = this.current;
					if (state.phase === "ready" && state.turn === "none")
						this.turn("running");
					const effort = EFFORT_COMMAND.exec(sent.text);
					if (effort !== null) {
						this.setSession({
							effort: { ...this.current.session.effort, current: effort[1] },
						});
					}
					return;
				}
				case "control_request":
					this.cli.ours.set(sent.requestId, sent.request);
					// The mark only on a turn open: an interrupt written while
					// none is open stops nothing, and the next turn is not it.
					if (sent.subtype === "interrupt" && this.current.turnOpen)
						this.cli.interrupting = true;
					// The person's next MCP request: what the last one ended in
					// has been read, and this one's outcome replaces it.
					if (sent.subtype === "mcp_reconnect" || sent.subtype === "mcp_toggle")
						this.mcpFailure = undefined;
					return;
				case "control_response": {
					this.cli.answered.add(sent.requestId);
					const pending = this.cli.pending.get(sent.requestId);
					// Cancelled by the CLI before the answer reached it: already closed.
					if (pending === undefined) return;
					this.cli.pending.delete(sent.requestId);
					if (sent.answer === "deny" && pending.entry !== undefined) {
						this.denied.add(pending.entry);
					}
					this.emit({
						type: "request-closed",
						request: requestId(sent.requestId),
					});
					return;
				}
				case "control_refusal":
					return;
			}
		});
	}

	received(line: string, at?: number): AdapterStep {
		return this.step(at, () => {
			// A line the CLI printed never stops the conversation. A protocol
			// oddity — a shape DevHub does not read, events in an order it did
			// not expect, an id it never saw — is the CLI being newer, or busier
			// (many subagents and background tasks at once), than DevHub's
			// reading of it; what the line carried is skipped, said once per
			// kind, and the next line is read as usual. Only the CLI going away,
			// or the link to it, ends a turn (`AgentConversation`).
			let decoded: ClaudeLine | undefined;
			try {
				decoded = decodeReceived(line, this.current.session.agentVersion);
			} catch (error: unknown) {
				this.oddity(line, error);
				decoded = fallbackLine(line);
			}
			if (decoded?.type === "assistant" && decoded.timestamp !== undefined)
				this.lineAt = decoded.timestamp;
			try {
				if (decoded !== undefined) this.take(decoded);
			} catch (error: unknown) {
				this.oddity(line, error);
			}
			try {
				this.reportBackground();
				this.reportForeground();
			} catch (error: unknown) {
				this.oddity(line, error);
			}
		});
	}

	// -------------------------------------------------------------------------

	private refuseIfSpent(): void {
		if (this.spent) {
			throw new Error(
				"this Claude adapter is spent: an earlier line broke it, and it takes nothing further",
			);
		}
	}

	/** Runs one call. A throw leaves the adapter spent, since its bookkeeping may be half-updated. */
	/**
	 * The instant of the line being folded, in ms since the epoch: the CLI's
	 * own time for it if it gave one, else when DevHub read or wrote it;
	 * undefined for a line read back that carries no time. What an instant in
	 * the transcript is taken from, and nothing else is.
	 */
	private lineAt: number | undefined;

	private step(at: number | undefined, work: () => void): AdapterStep {
		this.refuseIfSpent();
		this.spent = true;
		this.events = [];
		this.replies = [];
		this.lineAt = at;
		work();
		this.publishMcp();
		this.spent = false;
		return { events: this.events, replies: this.replies };
	}

	/**
	 * The MCP servers as they stand after a step, emitted when that is news:
	 * what the CLI last reported, the person's requests it has not answered
	 * (the MCP control requests of `ours`), and the last it refused.
	 */
	private publishMcp(): void {
		const known = this.mcpServers;
		const mcp: McpState = {
			servers: known?.map((server): McpServer => {
				const status = mcpStatus(server.status);
				return {
					name: server.name,
					status,
					said: server.status,
					error: server.error,
					source: server.scope,
					actions: mcpActions(status),
				};
			}),
			pluginErrors: this.pluginErrors,
			working: [...this.cli.ours.values()].flatMap(mcpWorking),
			failure: this.mcpFailure,
		};
		if (JSON.stringify(mcp) === JSON.stringify(this.current.mcp)) return;
		this.emit({ type: "mcp", mcp });
	}

	private emit(event: ConversationEvent): void {
		if (this.retracted.size > 0 && this.onRetracted(event)) return;
		this.fold.apply(event);
		this.events.push(event);
		for (const broke of this.fold.takeLedgerBreaks())
			this.ledgerBroke(`claude ${this.versionName()}`, broke);
	}

	/** The fold's ledger broke and was rebuilt (`ledgerBreakSaying`): logged and said every time. */
	private ledgerBroke(cli: string, what: string): void {
		this.notice("error", NOTICE_WORDS.ledgerBroke(AGENT), `${cli}: ${what}`);
	}

	/** Whether `event` would draw on, or under, an entry the CLI took back. */
	private onRetracted(event: ConversationEvent): boolean {
		switch (event.type) {
			case "entry": {
				const { id } = event.entry;
				if (this.retracted.has(id)) return true;
				const parent = parentOf(event.entry);
				if (parent === null || !this.retracted.has(parent)) return false;
				this.retracted.add(id);
				return true;
			}
			case "text-delta":
				return this.retracted.has(event.entry);
			case "request-opened":
				return (
					event.request.entry !== undefined &&
					this.retracted.has(event.request.entry)
				);
			default:
				return false;
		}
	}

	/**
	 * Take back what the CLI retracted: the entries the lines with these
	 * uuids drew, and everything under them, out of the conversation, kept
	 * folded in the notice that says why. Returns what was taken back, in
	 * transcript order.
	 */
	private retract(uuids: readonly string[]): readonly TranscriptEntry[] {
		const named = new Set(
			uuids.flatMap(
				(uuid) => this.drawnBy.get(uuid.slice(0, RETRACTED_UUID_PREFIX)) ?? [],
			),
		);
		if (named.size === 0) return [];
		const gone: TranscriptEntry[] = [];
		for (const entry of this.current.entries) {
			const parent = parentOf(entry);
			if (named.has(entry.id) || (parent !== null && named.has(parent))) {
				named.add(entry.id);
				gone.push(entry);
			}
		}
		if (gone.length === 0) return [];
		this.emit({ type: "retracted", entries: gone.map((entry) => entry.id) });
		for (const entry of gone) this.retracted.add(entry.id);
		// The messages taken back are not the conversation's size either.
		const messages = new Set(
			[...this.messages.values()].flatMap((message) =>
				[...message.slots.values()].some(
					(slot) =>
						(slot.kind === "text" ||
							slot.kind === "thinking" ||
							slot.kind === "tool") &&
						named.has(slot.entry),
				)
					? [message.id]
					: [],
			),
		);
		for (const id of messages) {
			this.retractedMessages.add(id);
			for (const [parent, streaming] of this.cli.streaming)
				if (streaming.id === id) this.cli.streaming.delete(parent);
		}
		let restored = false;
		let tokens: number | undefined;
		while (this.contextFrom !== undefined && messages.has(this.contextFrom)) {
			const before = this.contextBefore.get(this.contextFrom);
			this.contextFrom = before?.from;
			this.mainModel = before?.model;
			tokens = before?.tokens;
			restored = true;
		}
		if (restored) {
			this.emit({
				type: "usage",
				usage: { ...(this.current.usage ?? NO_USAGE), contextTokens: tokens },
			});
		}
		return gone;
	}

	private controlRequest(request: JsonObject): string {
		const id = `${this.bootId}:${this.nextRequest}`;
		this.nextRequest += 1;
		return JSON.stringify({ type: "control_request", request_id: id, request });
	}

	private answerLine(
		request: RequestId,
		answer: Parameters<typeof answerResponse>[1],
	): string {
		const pending = this.cli.pending.get(request);
		if (pending === undefined) {
			throw new Error(
				`request ${request} is not pending, so it cannot be answered`,
			);
		}
		return JSON.stringify({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: request,
				response:
					pending.kind === "permission"
						? answerResponse(pending, answer, request)
						: elicitationResponse(pending.elicitation, answer, request),
			},
		});
	}

	private find(id: EntryId): TranscriptEntry | undefined {
		return this.fold.entry(id);
	}

	private tool(id: EntryId): ToolEntry | undefined {
		const found = this.find(id);
		return found?.kind === "tool" ? found : undefined;
	}

	/**
	 * A call for a result whose call DevHub never saw made, drawn as a call of
	 * an unknown tool so that the result has somewhere to go. Running until
	 * the result, which follows at once, says how it ended.
	 */
	private orphanCall(id: EntryId, toolUseId: string, path: string): ToolEntry {
		this.skipped(
			"tool_result for a call never made",
			`${path}.tool_use_id ${toolUseId} names no call DevHub saw`,
		);
		const entry: ToolEntry = {
			kind: "tool",
			id,
			parent: null,
			tool: UNKNOWN_CALL,
			title: UNKNOWN_CALL,
			input: {},
			status: "running",
			output: undefined,
			spawns: undefined,
			background: undefined,
			outsideSandbox: false,
			plan: undefined,
			denial: undefined,
			change: undefined,
			asked: undefined,
		};
		this.emit({ type: "entry", entry });
		return entry;
	}

	/**
	 * The call a message's `parent_tool_use_id` names: the one that started
	 * the subagent the message is from.
	 *
	 * A subagent outlives what DevHub drew of its session. Its transcript is
	 * kept apart from the conversation, through a compaction and across a
	 * restart, and `SendMessage` wakes it again with its messages still naming
	 * the call that first started it. So that call can be one this transcript
	 * never drew: made before the history DevHub read back begins, or cut by a
	 * rewind. Such a call is drawn where its subagent is first heard of, as a
	 * subagent from earlier in the session whose state nothing here says, and
	 * the subagent's messages go under it as under any other call.
	 */
	private parentOf(parent: string | null): EntryId | null {
		if (parent === null) return null;
		const id = toolEntryId(parent);
		if (this.tool(id) === undefined) {
			this.emit({
				type: "entry",
				entry: {
					kind: "tool",
					id,
					parent: null,
					tool: "Agent",
					title: toolTitle("Agent", { description: EARLIER_SUBAGENT }),
					input: {},
					status: "succeeded",
					output: undefined,
					spawns: {
						label: EARLIER_SUBAGENT,
						prompt: "",
						model: undefined,
						state: "unknown",
						takesMessages: false,
					},
					background: undefined,
					outsideSandbox: false,
					plan: undefined,
					denial: undefined,
					change: undefined,
					asked: undefined,
				},
			});
		}
		return id;
	}

	private setSession(patch: Partial<SessionFacts>): void {
		const next = { ...this.current.session, ...patch };
		if (JSON.stringify(next) === JSON.stringify(this.current.session)) return;
		this.emit({ type: "session", session: next });
	}

	/**
	 * The goal this Claude Code has, if it lists its `/goal`: a condition set
	 * and cleared, with no pause and no budget of the person's.
	 */
	private goalControls(): GoalControls | undefined {
		return this.commands().some((command) => command.route === "goal")
			? { pause: false, budget: false }
			: undefined;
	}

	private commands(): readonly SlashCommand[] {
		const described = new Set(this.described.map((command) => command.name));
		const announced = this.announced
			.filter((name) => !described.has(name))
			.map((name) => ({ name, description: "", argumentHint: undefined }));
		const listed = [...this.described, ...announced];
		return [
			...listed,
			...DEVHUB_COMMANDS.filter(
				(own) => !listed.some((command) => command.name === own.name),
			),
		]
			.filter((command) => !TUI_ONLY.has(command.name))
			.map((command) => ({
				...command,
				trigger: "/" as const,
				route: Object.hasOwn(PICKED, command.name)
					? PICKED[command.name]!
					: "message",
			}));
	}

	/**
	 * The model a session reports, as one of the choices the handshake listed,
	 * and the effort that model takes. Every way a session names its model —
	 * `system/init` on a fresh start, a resume, a rewind; a `set_model` the CLI
	 * agreed to — comes here, so they all read the same.
	 *
	 * A session names its model in full (`claude-haiku-4-5-…`) and the choices
	 * are aliases (`haiku`), so the choice is found by what it resolves to
	 * (`listedAs`). A resumed session keeps the model its transcript was saved
	 * with, whatever the current setting (model-config, "Model on resume"), so
	 * it can report a model the list does not resolve to — typically the 1M
	 * context variant (`claude-opus-5-5[1m]`) of a model the list offers only
	 * as `opus`. That name is itself a value `/model` takes (a full model name,
	 * with or without the documented `[1m]` suffix), so it is a choice of its
	 * own, under its own name. Its effort levels are the model's: the `[1m]`
	 * suffix picks the context window, not the model, and the CLI lists
	 * effort levels per model, so they are those of the choice the name
	 * without the suffix resolves to. A model the list names in neither form
	 * has no effort levels DevHub could offer, and the effort says so.
	 *
	 * The effort is the one the session last said it runs at (`system/init`'s
	 * `effort`, on a CLI that publishes it) or was set to here with `/effort`;
	 * else the `--effort` its process was started with, which DevHub always
	 * names (`model/cliDefaults.ts`) and which a process started again
	 * resolves afresh to.
	 */
	private modelSettings(
		reported: string | undefined,
		named: string | undefined,
	): Pick<SessionFacts, "model" | "effort"> {
		const effort = named ?? this.started.effort;
		const models = this.models ?? [];
		const listed =
			reported === undefined ? undefined : listedAs(models, reported);
		// Until the handshake has listed the models, nothing is known to be missing.
		const own =
			reported !== undefined &&
			this.models !== undefined &&
			listed === undefined
				? reported
				: undefined;
		const model =
			listed ??
			(own?.endsWith(LONG_CONTEXT)
				? listedAs(models, own.slice(0, -LONG_CONTEXT.length))
				: undefined);
		const efforts = model?.efforts ?? [];
		return {
			model: {
				current: listed?.id ?? reported,
				choices: [
					...(own === undefined ? [] : [modelChoice(own, own, undefined)]),
					...models.map((each) =>
						modelChoice(each.id, each.resolved, each.label),
					),
				],
			},
			effort: {
				current:
					effort !== undefined && efforts.includes(effort) ? effort : undefined,
				choices: efforts.map((level) => ({ id: level, label: level })),
				...(own !== undefined && model === undefined
					? {
							unchangeable: `claude's model list does not name ${own}, so its effort levels are not known here`,
						}
					: {}),
			},
		};
	}

	/**
	 * Show `model` as the session's, unless it is the model shown already:
	 * the same model named another way (an alias, its `[1m]` context window,
	 * a dated id) keeps the choice it reads as.
	 */
	private showModel(model: string): void {
		const { current, choices } = this.current.session.model;
		const shown =
			choices.find((choice) => choice.id === current)?.resolved ?? current;
		if (shown !== undefined && sameModel(shown, model)) return;
		this.setSession(
			this.modelSettings(model, this.current.session.effort.current),
		);
	}

	/** The CLI is up: a conversation that was connecting, or waiting for a CLI started again, is ready. */
	private becomeReady(): void {
		const { state } = this.current;
		if (
			state.phase === "connecting" ||
			(state.phase === "ready" && state.turn === "rewinding")
		)
			this.turn(this.cli.unanswered.length > 0 ? "running" : "none");
	}

	/**
	 * The host started the CLI again without the turns from `message` on.
	 * What DevHub kept about the CLI that is gone goes with it, and the new
	 * one is greeted as the first was: a reply, so a replay does not greet it
	 * twice.
	 */
	private takeRewind(message: EntryId): void {
		this.turnOpen(false);
		this.endBackground();
		// The CLI that was asked has gone: nothing it asked is open any more.
		this.closeOpenRequests();
		// The mark is the host's, and the new CLI is up whatever it says: one
		// for a message no longer here rewinds nothing, and the rest of the
		// restart — the greeting above all — still happens.
		// What the stopped CLI had not answered never will be.
		this.dropUnanswered("rewind");
		const target = this.find(message);
		if (target?.kind !== "user" || target.parent !== null) {
			this.skipped(
				"rewind to a message not in the conversation",
				`${message}, which is not a message the person sent here`,
			);
		} else {
			this.emit({ type: "rewound", from: message });
		}
		const cut = this.cutBefore.get(message);
		this.lastUuid = cut ?? undefined;
		const kept = new Set(this.current.entries.map((each) => each.id));
		for (const id of [...this.cutBefore.keys()]) {
			if (!kept.has(id)) this.cutBefore.delete(id);
		}
		this.newCli();
		this.emitSending();
		this.processEnded(this.current.entries);
		this.forgetEffort();
		this.turn("rewinding");
		this.replies.push(this.controlRequest({ subtype: "initialize" }));
	}

	/**
	 * A new CLI process (a rewind, a resume, a restart): what DevHub knew of
	 * the one stopped goes whole.
	 */
	private newCli(): void {
		this.cli = newCliScope();
		this.launch += 1;
	}

	/** Every request still open closed: the CLI that asked it was stopped. */
	private closeOpenRequests(): void {
		for (const request of this.current.requests) {
			this.cli.pending.delete(request.id);
			this.emit({ type: "request-closed", request: request.id });
		}
	}

	/**
	 * A CLI started again on this session (a rewind, Restart session) keeps
	 * its model — the transcript's (model-config, "Model on resume") — but
	 * not an effort set with `/effort`, which `-p` applies to that process
	 * only: it starts on its `--effort` again.
	 */
	private forgetEffort(): void {
		this.setSession(
			this.modelSettings(this.current.session.model.current, undefined),
		);
	}

	/**
	 * The host started the CLI again on another session. Everything DevHub
	 * kept about the one it left goes; that session's past follows as history
	 * lines, and the new CLI is greeted as a rewound one is.
	 */
	private takeResume(session: string): void {
		this.turnOpen(false);
		this.endBackground();
		this.closeOpenRequests();
		this.dropUnanswered("resume");
		this.emit({ type: "session-switched", session });
		// The CLI started on the other session takes that session's model,
		// read from its history below (`takeAssistant`) until it names it,
		// and resolves its effort afresh: neither is the session it left.
		this.setSession(this.modelSettings(undefined, undefined));
		this.lastUuid = undefined;
		this.newCli();
		this.emitSending();
		// The session left: its entries' marks go too.
		this.cutBefore.clear();
		this.denied.clear();
		this.messages.clear();
		this.tasks.clear();
		this.teammates.clear();
		this.callTimes.clear();
		this.turn("rewinding");
		this.replies.push(this.controlRequest({ subtype: "initialize" }));
	}

	/**
	 * The host stopped the CLI and started it again on the same session: the
	 * conversation stays, and nothing the CLI that was stopped had going goes
	 * on (`restarted`). What DevHub kept about that CLI goes with it, and the
	 * new one is greeted as a rewound one is.
	 */
	private takeRestart(): void {
		this.turnOpen(false);
		this.background = [];
		this.foreground.clear();
		this.dropUnanswered("restart");
		this.emit({ type: "restarted" });
		this.notice("info", NOTICE_WORDS.restarted(), undefined);
		this.newCli();
		this.forgetEffort();
		// Not `turn`, which never moves a broken conversation: a new CLI is
		// the one thing that ends what the stopped one said (signed out, a
		// refused handshake), and it is greeted afresh.
		this.emit({ type: "state", state: { phase: "ready", turn: "rewinding" } });
		this.replies.push(this.controlRequest({ subtype: "initialize" }));
	}

	/** Where a resume would now cut the session: after this top-level message. */
	private placed(uuid: string | undefined, parent: EntryId | null): void {
		if (parent === null && uuid !== undefined) this.lastUuid = uuid;
	}

	/**
	 * Whether a turn is running. The one way the state moves, and it never
	 * moves a broken conversation: what broke it stays the last word, whatever
	 * the CLI goes on to print about the turn it was in.
	 */
	private running(): boolean {
		const { state } = this.current;
		return state.phase === "ready" && state.turn === "running";
	}

	/**
	 * The CLI said a line of a turn at the top level, taken (past every
	 * refusal of the line): a turn runs, and this process has it open. Not
	 * for a line under a call (a subagent's), nor for words only written.
	 */
	private liveTurn(): void {
		this.turn("running");
		this.turnOpen(true);
	}

	/** Whether this CLI process has a turn open (`Transcript.turnOpen`): said on a change only. */
	private turnOpen(open: boolean): void {
		if (this.current.turnOpen !== open) this.emit({ type: "turn-open", open });
	}

	private turn(turn: "none" | "running" | "rewinding"): void {
		const { state } = this.current;
		if (state.phase === "broken") return;
		if (state.phase === "ready" && state.turn === turn) {
			// A turn whose start nothing recorded (its message read back from
			// the log): the first line of it that carries a time is the first
			// instant known of it.
			if (
				turn === "running" &&
				this.current.turnStartedAt === undefined &&
				this.lineAt !== undefined
			)
				this.emit({ type: "state", state, at: this.lineAt });
			return;
		}
		if (turn === "running") {
			// A turn starts: what a limit said of the last one is over.
			this.cli.limitAnswered = false;
			this.cli.rejected = undefined;
			this.unresetLimit = undefined;
		}
		this.emit({
			type: "state",
			state: { phase: "ready", turn },
			...(this.lineAt === undefined ? {} : { at: this.lineAt }),
		});
	}

	/**
	 * What works in the background, as the transcript has it, after each line:
	 * each task the CLI lists, with the call that started it once a task event
	 * or the call's result has named it, and each teammate at work that the
	 * list does not already name. A subagent that sits idle waiting to be told
	 * something is not working, whatever the list says. Re-read after every
	 * line, because the list, the call a task belongs to and a subagent's state
	 * each arrive on lines of their own, in no fixed order.
	 */
	private reportBackground(): void {
		const tasks: RunningTask[] = [];
		for (const task of this.background) {
			// The CLI listing one task twice (seen with many at once) is one task.
			if (tasks.some((each) => each.id === task.taskId)) continue;
			const call = this.tasks.get(task.taskId);
			const tool = call === undefined ? undefined : this.tool(call);
			if (tool?.spawns?.state === "idle") continue;
			tasks.push({
				id: task.taskId,
				kind: TASK_KINDS[task.taskType] ?? task.taskType,
				title: task.description,
				call: tool?.id,
				startedAt: tool === undefined ? undefined : this.callTimes.get(tool.id),
				// The SDK's `stop_task` stops any task the CLI lists.
				stoppable: true,
			});
		}
		for (const [name, call] of this.teammates) {
			const tool = this.tool(call);
			if (tool?.spawns?.state !== "running") continue;
			if (tasks.some((task) => task.call === call)) continue;
			tasks.push({
				id: `teammate:${name}`,
				kind: "teammate",
				title: tool.spawns.label,
				call,
				startedAt: this.callTimes.get(call),
				// Only the tasks the CLI lists are documented to take `stop_task`.
				stoppable: { reason: TEAMMATE_UNSTOPPABLE },
			});
		}
		if (sameRunningTasks(tasks, this.current.backgroundTasks)) return;
		this.emit({ type: "background-tasks", tasks });
	}

	/**
	 * What the turn waits on that the CLI can move to the background, after
	 * each line: each foreground task whose call is still running, in a turn
	 * that runs, and which the CLI does not already list in the background.
	 * A call's result can come before the task's own end, so the call is read
	 * each time rather than trusted to have said.
	 */
	private reportForeground(): void {
		const { state } = this.current;
		const running = state.phase === "ready" && state.turn === "running";
		const tasks: ForegroundTask[] = [];
		if (running) {
			for (const [id, call] of this.foreground) {
				if (this.tool(call)?.status !== "running") continue;
				if (this.background.some((each) => each.taskId === id)) continue;
				tasks.push({ id, call });
			}
		}
		const before = this.current.foregroundTasks;
		if (
			before.length === tasks.length &&
			before.every(
				(each, index) =>
					each.id === tasks[index]!.id && each.call === tasks[index]!.call,
			)
		)
			return;
		this.emit({ type: "foreground-tasks", tasks });
	}

	/**
	 * Whether a task event says the turn waits on its task, or that it no
	 * longer does: `task_started` names whether it was registered in the
	 * background, `task_updated` a move there (`patch.is_backgrounded`), and a
	 * notification its end.
	 */
	private noteForeground(
		line: Extract<ClaudeLine, { type: "task" }>,
		call: EntryId,
	): void {
		if (line.taskId === undefined) return;
		switch (line.subtype) {
			case "task_started":
				if (line.raw.is_backgrounded === false)
					this.foreground.set(line.taskId, call);
				else this.foreground.delete(line.taskId);
				return;
			case "task_updated": {
				const raw = line.raw.patch;
				if (typeof raw !== "object" || raw === null || Array.isArray(raw))
					return;
				const patch = raw as JsonObject;
				if (
					patch.is_backgrounded === true ||
					(typeof patch.status === "string" && patch.status !== "running")
				)
					this.foreground.delete(line.taskId);
				return;
			}
			case "task_notification":
				this.foreground.delete(line.taskId);
				return;
		}
	}

	/**
	 * The CLI that ran them is being replaced (a rewind, a resume): nothing it
	 * had working in the background is, before what it started is taken back.
	 */
	private endBackground(): void {
		this.background = [];
		this.foreground.clear();
		if (this.current.foregroundTasks.length > 0)
			this.emit({ type: "foreground-tasks", tasks: [] });
		if (this.current.backgroundTasks.length > 0)
			this.emit({ type: "background-tasks", tasks: [] });
	}

	/**
	 * Every message waiting for an answer will never have one: the CLI that
	 * was to answer it is gone. Named, sending or taken (`Transcript.dropped`).
	 */
	private dropUnanswered(reason: DropReason): void {
		if (this.cli.unanswered.length === 0) return;
		this.emit({
			type: "dropped",
			sends: this.cli.unanswered.map((each) => each.message.id),
			reason,
		});
	}

	/** The messages written and not yet taken, as the transcript shows them sending. */
	private emitSending(): void {
		this.emit({
			type: "sending",
			sending: this.cli.unanswered.flatMap((each) =>
				each.taken ? [] : [each.message],
			),
		});
	}

	/** Whether the CLI is compacting the conversation now: a turn is under way while it does. */
	private setCompacting(compacting: boolean): void {
		if (compacting) {
			this.liveTurn();
			if (!this.running()) return;
		}
		if (this.current.compacting !== compacting)
			this.emit({ type: "compacting", compacting });
	}

	/**
	 * The messages a turn's end answers, out of those waiting for one: the
	 * ones the turn took in (echoed), and no other — the CLI echoes every
	 * message it reads (measured: words, a prompt command of the person's
	 * own, an unknown command, a prompt whose request the API refused, one
	 * interrupted at once, one interrupted while the API was retried), so
	 * words it never echoed it never read, and they keep waiting (one
	 * written before a message it took is passed over, `passOver`). The one
	 * exception is a command the CLI runs by itself, without the model and
	 * without an echo (`localCommandOf`). With nothing answered, the turn
	 * was one the CLI started by itself. Read only: the caller settles them
	 * once the turn's end is in the transcript (`takeResult`), and says
	 * `problem`.
	 */
	private answersOf(line: Extract<ClaudeLine, { type: "result" }>): {
		readonly answered: readonly Unanswered[];
		readonly problem: string | undefined;
	} {
		const taken = this.cli.unanswered.filter((each) => each.taken);
		if (taken.length > 0) return { answered: taken, problem: undefined };
		return this.localCommandOf(line);
	}

	/**
	 * The command a turn's end that took nothing answers: a local command's
	 * end, by what it says of itself — the two things every local command
	 * measured says (`/compact` that compacted or had nothing to, `/cost`,
	 * `/effort`, `/clear` and its aliases `/reset` and `/new`, on 2.1.284
	 * and 2.1.336). `local_command` names the command as it was written
	 * (`reset`, not `clear`): the oldest message waiting that invokes that
	 * name is the one, never another by its place; a name nothing waiting
	 * invokes is said, and answers nothing. `num_turns` 0 with no name (a
	 * CLI that names none) answers the oldest command waiting. Anything else
	 * asked the model — the CLI started it — and a command waits for its own
	 * end.
	 */
	private localCommandOf(line: Extract<ClaudeLine, { type: "result" }>): {
		readonly answered: readonly Unanswered[];
		readonly problem: string | undefined;
	} {
		const waiting = this.cli.unanswered.filter(
			(each) => !each.taken && invocation(each.message.text) !== undefined,
		);
		if (line.localCommand !== undefined) {
			const name = `/${line.localCommand}`;
			const named = waiting.find(
				(each) => invocation(each.message.text) === name,
			);
			if (named !== undefined) return { answered: [named], problem: undefined };
			return {
				answered: [],
				problem: `claude ${this.versionName()} ended a local command, ${name}, that no command DevHub wrote and is waiting on invokes${waiting.length === 0 ? "" : ` (waiting: ${waiting.map((each) => `${each.message.id} ${quoted(each.message.text)}`).join(", ")})`}: it answers none of them`,
			};
		}
		if (line.modelTurns === 0 && waiting[0] !== undefined)
			return { answered: [waiting[0]], problem: undefined };
		return { answered: [], problem: undefined };
	}

	/** A command a turn's end answered with no echo, drawn where it was sending: the command line with what the CLI said. */
	private drawUnechoed(
		message: SendingMessage,
		line: Extract<ClaudeLine, { type: "result" }>,
	): void {
		// Drawn already by its own account of what it ran: that is the place.
		const ran =
			this.cli.ranCommand === undefined
				? undefined
				: this.find(this.cli.ranCommand);
		if (ran?.kind === "command" && ran.send === undefined) {
			this.emit({ type: "entry", entry: { ...ran, send: message.id } });
			if (message.origin === "auto-compact")
				this.notice("info", NOTICE_WORDS.autoCompacted(), undefined);
			return;
		}
		this.emit({
			type: "entry",
			entry: {
				kind: "command",
				id: entryId(`command:${message.id}`),
				parent: null,
				line: message.text.trim(),
				// What the CLI said, answering without the model.
				output:
					line.result === undefined || line.result === ""
						? undefined
						: line.result,
				failed: line.isError,
				send: message.id,
			},
		});
		if (message.origin === "auto-compact")
			this.notice("info", NOTICE_WORDS.autoCompacted(), undefined);
	}

	/**
	 * At a turn's end: the message that was next in line (`nextUp`) and is
	 * still neither taken nor answered is overdue — the CLI reads its input
	 * in order, and a turn has ended since it was first up. Logged and said,
	 * once a message; it still waits. Words and commands alike, written
	 * during a turn or while none was open. The measured order of a queue
	 * (a command written during a turn waits for that turn's end, then runs
	 * with a result of its own; words join the running turn or take the
	 * next) never makes one overdue. Then the next in line is the oldest
	 * not taken. A CLI that goes silent prints no end to say it at: that is
	 * the turn's to call stuck. (12 makes this a fact the turn reads.)
	 */
	private sayOverdue(): void {
		const due = this.cli.unanswered.find(
			(each) => each.message.id === this.cli.nextUp && !each.taken,
		);
		this.cli.nextUp = this.cli.unanswered.find(
			(each) => !each.taken,
		)?.message.id;
		if (due === undefined) return;
		const id = entryId(`notice:overdue:${due.message.id}`);
		if (this.find(id) !== undefined) return;
		const said = `claude ${this.versionName()} ended a turn without taking ${due.message.id} (${quoted(due.message.text)}), next in line since the turn's end before it or written with nothing ahead: it still waits, and may never be answered`;
		console.warn(`[devhub] ${said}`);
		this.noticeOnce(id, "warning", NOTICE_WORDS.overdue(AGENT), said);
	}

	/**
	 * Says `words` in the transcript. `said` is the program's account of it
	 * (DevHub's own, or the CLI's text) and `raw` the event: the notice's
	 * detail, never drawn; `said` is logged unless it is only information.
	 */
	private notice(
		level: "info" | "warning" | "error",
		words: NoticeWords,
		said: string | undefined,
		raw?: JsonValue,
		parent: EntryId | null = null,
		folded: readonly TranscriptEntry[] = [],
	): void {
		if (said !== undefined && level !== "info")
			console.warn(`[devhub] ${said}`);
		this.emitNotice(level, words, noticeDetail(said, raw), parent, folded);
	}

	/** The notice's entry: the one place a notice is made. */
	private emitNotice(
		level: "info" | "warning" | "error",
		words: NoticeWords,
		detail: string | undefined,
		parent: EntryId | null = null,
		folded: readonly TranscriptEntry[] = [],
		id?: EntryId,
	): void {
		if (id === undefined) this.notices += 1;
		this.emit({
			type: "entry",
			entry: {
				kind: "notice",
				id: id ?? entryId(`notice:${this.notices}`),
				parent,
				level,
				text: words.text,
				...(words.quoted === undefined ? {} : { quoted: words.quoted }),
				detail,
				...(folded.length === 0 ? {} : { folded }),
			},
		});
	}

	/**
	 * A notice said once: under an id of its own, which the transcript
	 * keeps, so whether it was said is the transcript's to say.
	 */
	private noticeOnce(
		id: EntryId,
		level: "info" | "warning",
		words: NoticeWords,
		said: string,
	): void {
		if (this.find(id) !== undefined) return;
		// Logged by the caller, which says when.
		this.emitNotice(level, words, noticeDetail(said), null, [], id);
	}

	/**
	 * An event DevHub does not know, said once per kind of event, so a new
	 * event the CLI prints often is one line in the transcript, not a flood.
	 * What may have carried part of the conversation is a warning; a system
	 * event, the CLI's word beside the conversation, is information.
	 */
	private unknown(key: string, raw: JsonObject): void {
		this.once(
			key,
			"warning",
			NOTICE_WORDS.unread(AGENT),
			`claude ${this.versionName()} printed a "${key}" event DevHub does not know`,
			raw,
		);
	}

	private reported(subtype: string, raw: JsonObject): void {
		this.once(
			`system/${subtype}`,
			"info",
			NOTICE_WORDS.undrawn(AGENT),
			`claude ${this.versionName()} reported "${subtype}"`,
			raw,
		);
	}

	private once(
		key: string,
		level: "info" | "warning",
		words: NoticeWords,
		said: string,
		raw: JsonObject,
	): void {
		if (this.unknownSeen.has(key)) return;
		this.unknownSeen.add(key);
		this.notice(level, words, said, raw);
	}

	/**
	 * A line, or part of one, DevHub could not take, skipped. The events it
	 * produced before the failure stand (they are folded already), and the
	 * adapter goes on: half of one line's bookkeeping is a smaller harm than a
	 * conversation that takes nothing further. Logged, and said in the
	 * transcript with the line attached, once per kind and type of line.
	 */
	private oddity(line: string, error: unknown): void {
		const type = rawTypeOf(line);
		const kind =
			error instanceof ProtocolMismatch
				? `mismatch at ${error.path}`
				: error instanceof TranscriptInvariantError
					? "transcript invariant"
					: error instanceof Error
						? error.name
						: "throw";
		const key = `oddity:${type}:${kind}`;
		const seen = this.unknownSeen.has(key);
		// A line that breaks the transcript is logged every time (as Codex's
		// and OpenCode's are); a shape DevHub does not read, once per kind.
		if (seen && !(error instanceof TranscriptInvariantError)) return;
		this.unknownSeen.add(key);
		const message = error instanceof Error ? error.message : String(error);
		console.warn(
			`[devhub] claude ${this.versionName()}: protocol oddity (${kind}) on a "${type}" line, skipped; the conversation goes on: ${message}`,
			...(error instanceof ProtocolMismatch ||
			error instanceof TranscriptInvariantError ||
			!(error instanceof Error)
				? []
				: [error.stack]),
		);
		if (seen) return;
		// Logged above, every time.
		this.emitNotice(
			"warning",
			NOTICE_WORDS.skipped(AGENT),
			noticeDetail(
				`claude ${this.versionName()} printed a "${type}" line DevHub could not follow (${message}); DevHub skipped it`,
				rawOf(line),
			),
		);
	}

	/**
	 * A protocol oddity DevHub knows how to step past by itself: logged once
	 * per kind, and not said in the transcript — what follows draws fine.
	 */
	private skipped(kind: string, detail: string): void {
		const key = `skipped:${kind}`;
		if (this.unknownSeen.has(key)) return;
		this.unknownSeen.add(key);
		console.warn(
			`[devhub] claude ${this.versionName()}: protocol oddity (${kind}), stepped past: ${detail}`,
		);
	}

	private versionName(): string {
		return this.current.session.agentVersion ?? "(version not yet known)";
	}

	private take(line: ClaudeLine): void {
		switch (line.type) {
			case "control_response":
				return this.takeControlResponse(line);
			case "can_use_tool":
				return this.takePermission(line);
			case "elicitation":
				this.cli.pending.set(line.requestId, {
					kind: "elicitation",
					elicitation: line.elicitation,
					entry: undefined,
				});
				return this.emit({
					type: "request-opened",
					request: {
						id: requestId(line.requestId),
						entry: undefined,
						subject: elicitationSubject(line.elicitation),
						choices: elicitationChoices(line.elicitation),
					},
				});
			case "control_request_unserved":
				this.replies.push(
					JSON.stringify({
						type: "control_response",
						response: {
							subtype: "error",
							request_id: line.requestId,
							error: `DevHub does not serve the control request "${line.subtype}"`,
						},
					}),
				);
				return this.notice(
					"warning",
					NOTICE_WORDS.requestRefused(AGENT),
					`claude asked DevHub for "${line.subtype}", which DevHub does not serve; DevHub refused it`,
					line.raw,
				);
			case "control_cancel_request":
				if (!this.cli.pending.delete(line.requestId)) return;
				return this.emit({
					type: "request-closed",
					request: requestId(line.requestId),
				});
			case "init":
				this.announced = line.slashCommands;
				this.modelPicked = false;
				// Another session's goal is not this one's.
				if (
					line.sessionId !== this.current.session.sessionId &&
					this.current.goal !== undefined
				)
					this.emit({ type: "goal", goal: undefined });
				this.setSession({
					agentVersion: line.version,
					canRewind: resumesAtAMessage(line.version),
					sessionId: line.sessionId,
					cwd: line.cwd,
					...this.modelSettings(
						line.model,
						line.effort ?? this.current.session.effort.current,
					),
					mode: {
						current: line.permissionMode ?? this.current.session.mode.current,
						choices: MODES,
					},
					commands: this.commands(),
					goals: this.goalControls(),
				});
				if (line.mcpServers !== undefined) {
					// `system/init` does not say where a server is configured;
					// what `mcp_status` said of it stands.
					const before = new Map(
						(this.mcpServers ?? []).map((server) => [server.name, server]),
					);
					this.mcpServers = line.mcpServers.map((server) => ({
						...server,
						scope: server.scope ?? before.get(server.name)?.scope,
					}));
				}
				this.pluginErrors = line.pluginErrors;
				return this.becomeReady();
			case "stream":
				return this.takeStream(this.parentOf(line.parent), line.event);
			case "assistant":
				return this.takeAssistant(line, "live");
			case "user":
				return this.takeUser(line, "live");
			case "rewind":
				return this.takeRewind(entryId(line.message));
			case "resume":
				return this.takeResume(line.session);
			case "restart":
				return this.takeRestart();
			// The resumed session's past: the same messages, drawn the same way,
			// except that they are not a turn running now.
			case "history":
				return line.message.type === "assistant"
					? this.takeAssistant(line.message, "history")
					: this.takeUser(line.message, "history");
			case "result":
				return this.takeResult(line);
			case "api_retry":
				return this.notice(
					"warning",
					NOTICE_WORDS.apiRetrying(),
					retrySentence(line),
					line.raw,
				);
			case "model_switch": {
				// The session's model is the fallback from here: for the rest of
				// the session, or for this turn (the next `system/init` names the
				// primary again). A subagent's switch leaves it as it was. In a
				// session's past, the messages after it say which model answered.
				if (line.scope !== "local" && !line.past)
					this.showModel(line.fallbackModel);
				// What the refused model had written goes, folded into the notice.
				const folded = this.retract(line.retracted);
				return this.notice(
					"warning",
					switchWords(line),
					switchSentence(line),
					line.raw,
					null,
					folded,
				);
			}
			case "compact_boundary":
				this.setCompacting(false);
				this.compactions += 1;
				this.promptCache.compacted();
				return this.emit({
					type: "entry",
					entry: {
						kind: "compaction",
						id: entryId(`compaction:${this.compactions}`),
						parent: null,
						trigger: line.trigger,
						preTokens: line.preTokens,
						postTokens: line.postTokens,
					},
				});
			case "status":
				if (line.permissionMode !== undefined) {
					this.setSession({
						mode: { current: line.permissionMode, choices: MODES },
					});
				}
				if (line.compacting !== undefined) this.setCompacting(line.compacting);
				if (line.compactFailure !== undefined) {
					this.notice(
						"error",
						NOTICE_WORDS.compactFailed(line.compactFailure),
						`claude ${this.versionName()} failed to compact: ${line.compactFailure}`,
					);
				}
				return;
			case "permission_denied":
				return this.takeDenial(line);
			case "said":
				return this.notice(line.level, line.words, line.detail);
			case "local_command":
				return this.takeUser(
					{
						type: "user",
						parent: null,
						uuid: undefined,
						replay: false,
						authoredByCli: true,
						content: line.blocks,
						toolResult: NO_TOOL_RESULT,
					},
					"history",
				);
			case "task":
				return this.takeTask(line);
			case "background_tasks":
				this.background = line.tasks;
				return;
			case "rate_limit":
				return this.takeRateLimit(line);
			case "goal":
				if (JSON.stringify(line.goal) !== JSON.stringify(this.current.goal))
					this.emit({ type: "goal", goal: line.goal });
				return;
			case "unused":
				return;
			case "reported":
				return this.reported(line.subtype, line.raw);
			case "unknown":
				return this.unknown(line.key, line.raw);
		}
	}

	private takeControlResponse(
		line: Extract<ClaudeLine, { type: "control_response" }>,
	): void {
		const request = this.cli.ours.get(line.requestId);
		// DevHub's own answer to one of the CLI's requests, printed back.
		if (request === undefined && this.cli.answered.has(line.requestId)) return;
		// An answer to nothing DevHub asked (a second answer to one already
		// answered, or one to a request of an earlier CLI): nothing waits on it.
		if (request === undefined) {
			return this.skipped(
				"control_response for an unknown request",
				`request ${line.requestId} is not one DevHub made, or it was answered already`,
			);
		}
		this.cli.ours.delete(line.requestId);
		const subtype = request.subtype as string;
		if (!line.outcome.ok && Object.hasOwn(MCP_ACTION_NAMES, subtype)) {
			// Said in the panel, where the request was made.
			const server =
				typeof request.serverName === "string"
					? ` (${request.serverName})`
					: "";
			this.mcpFailure = `${MCP_ACTION_NAMES[subtype]!}${server}に失敗しました: ${line.outcome.error}`;
			return;
		}
		if (!line.outcome.ok) {
			// Without the handshake there is no conversation to have; any other
			// refusal is one request that did not happen, said where it happened.
			if (subtype === "initialize") {
				return this.emit({
					type: "state",
					state: {
						phase: "broken",
						failure: {
							code: "refused",
							detail: `claude refused the handshake: ${line.outcome.error}`,
						},
					},
				});
			}
			return this.notice(
				"error",
				NOTICE_WORDS.operationRefused(AGENT, line.outcome.error),
				`claude ${this.versionName()} refused ${subtype}: ${line.outcome.error}`,
			);
		}
		switch (subtype) {
			case "initialize": {
				const facts = decodeInitialize(
					line.outcome.payload,
					this.current.session.agentVersion,
				);
				this.described = facts.commands;
				this.models = facts.models;
				this.setSession({
					...this.modelSettings(
						this.current.session.model.current ?? this.started.model,
						this.current.session.effort.current,
					),
					mode: {
						// The CLI's own word first: one started again is on its
						// `--permission-mode` again, not a mode chosen of the
						// process before it.
						current: facts.currentMode ?? this.current.session.mode.current,
						choices: MODES,
					},
					commands: this.commands(),
					goals: this.goalControls(),
				});
				this.askMcpStatus();
				return this.becomeReady();
			}
			case "mcp_status":
				this.mcpServers = decodeMcpStatus(
					line.outcome.payload,
					this.current.session.agentVersion,
				);
				return;
			case "mcp_reconnect":
			case "mcp_toggle":
				// Done: how the servers stand now is asked again.
				return this.askMcpStatus();
			case "set_model":
				this.modelPicked = true;
				return this.setSession(
					this.modelSettings(
						request.model as string,
						this.current.session.effort.current,
					),
				);
			case "set_permission_mode":
				return this.setSession({
					mode: { current: request.mode as string, choices: MODES },
				});
			case "background_tasks":
				// Named a call, the CLI says whether it found its task: one that
				// ended as it was asked has nothing to move, and says so quietly.
				if (
					typeof request.tool_use_id === "string" &&
					line.outcome.payload?.backgrounded === false
				) {
					return this.notice(
						"info",
						NOTICE_WORDS.nothingBackgrounded(),
						undefined,
					);
				}
				return;
			default:
				return;
		}
	}

	private takePermission(
		line: Extract<ClaudeLine, { type: "can_use_tool" }>,
	): void {
		const about =
			line.toolUseId === undefined ? undefined : toolEntryId(line.toolUseId);
		const entry =
			about !== undefined && this.tool(about) !== undefined ? about : undefined;
		const asksQuestions = line.questions !== undefined;
		const choices = asksQuestions
			? [DECLINE]
			: [
					ALLOW_ONCE,
					...line.suggestions.map(
						(suggestion, index): RequestChoice => ({
							id: `suggestion:${index}`,
							label: suggestionLabel(suggestion),
							tone: "allow",
							takesText: false,
						}),
					),
					DENY,
				];
		this.cli.pending.set(line.requestId, {
			kind: "permission",
			input: line.input,
			suggestions: line.suggestions,
			choices,
			asksQuestions,
			entry,
		});
		this.emit({
			type: "request-opened",
			request: {
				id: requestId(line.requestId),
				entry,
				subject:
					line.questions !== undefined
						? { kind: "question", questions: line.questions }
						: {
								kind: "tool",
								tool: line.toolName,
								title: toolTitle(line.toolName, line.input),
								input: line.input,
								reason: line.reason,
							},
				choices,
			},
		});
	}

	private takeStream(parent: EntryId | null, event: StreamEvent): void {
		switch (event.kind) {
			case "message_start": {
				const message: MessageState = {
					id: event.messageId,
					parent,
					slots: new Map(),
					finals: 0,
				};
				this.messages.set(event.messageId, message);
				this.cli.streaming.set(parent, message);
				// The model is answering at the top level, so a turn is under
				// way — one the CLI can start by itself, with no message of
				// DevHub's to echo, when a background subagent finishes.
				if (parent === null) this.liveTurn();
				return;
			}
			case "block_start": {
				const message = this.streamingUnder(parent, "content_block_start");
				if (message === undefined) return;
				if (message.slots.has(event.index)) {
					return this.skipped(
						"content_block_start twice",
						`block ${String(event.index)} of message ${message.id} started again`,
					);
				}
				return this.openBlock(message, event.index, event.block, false);
			}
			case "delta": {
				const message = this.streamingUnder(parent, "content_block_delta");
				if (message === undefined) return;
				const slot = message.slots.get(event.index);
				// A delta for a block that never started: the complete message
				// that follows says what the block was.
				if (slot === undefined) {
					return this.skipped(
						"content_block_delta before its block",
						`block ${String(event.index)} of message ${message.id} did not start`,
					);
				}
				const { delta } = event;
				switch (delta.kind) {
					case "text":
					case "thinking":
						if (slot.kind === "unsaid" && delta.kind === "thinking") {
							if (delta.text === "") return;
							return this.openBlock(
								message,
								event.index,
								{ kind: "thinking", text: delta.text },
								false,
							);
						}
						if (slot.kind !== delta.kind) {
							return this.skipped(
								"content_block_delta of another kind",
								`a ${delta.kind} delta for the ${slot.kind} block ${String(event.index)} of message ${message.id}`,
							);
						}
						// The block was made final already (its complete message
						// came first): there is nothing streaming to add to.
						if (slot.final) return;
						return this.emit({
							type: "text-delta",
							entry: slot.entry,
							block: slot.block,
							text: delta.text,
						});
					case "unused":
						return;
					case "unknown":
						return this.unknown(delta.key, delta.raw);
				}
				return;
			}
			case "message_stop":
				this.cli.streaming.delete(parent);
				return;
			case "unused":
				return;
			case "unknown":
				return this.unknown(event.key, event.raw);
		}
	}

	/**
	 * The message streaming at `parent`, if one is. A block event with none —
	 * its `message_start` lost, or a subagent's stream interleaved after its
	 * message stopped — is stepped past: the complete message that follows
	 * draws the block all the same.
	 */
	private streamingUnder(
		parent: EntryId | null,
		event: string,
	): MessageState | undefined {
		const message = this.cli.streaming.get(parent);
		if (message === undefined) {
			this.skipped(
				`${event} with no message streaming`,
				`under ${parent ?? "the main conversation"}`,
			);
		}
		return message;
	}

	private takeAssistant(
		line: Extract<ClaudeLine, { type: "assistant" }>,
		when: "live" | "history",
	): void {
		// A message the CLI took back draws nothing more.
		if (this.retractedMessages.has(line.messageId)) return;
		const parent = this.parentOf(line.parent);
		this.placed(line.uuid, parent);
		if (parent === null && when === "live") {
			this.liveTurn();
			// The CLI can move the turn to another model as it runs (a refusal,
			// an overloaded model): what answered is the model now, even when
			// no notice of the switch came first.
			if (
				line.model !== undefined &&
				line.model !== SYNTHETIC_MODEL &&
				!this.modelPicked
			)
				this.showModel(line.model);
		}
		if (
			parent === null &&
			when === "history" &&
			line.model !== undefined &&
			line.model !== SYNTHETIC_MODEL
		) {
			// A resumed session keeps the model it was saved with (model-config,
			// "Model on resume"): its last top-level message's, until the CLI
			// names it on its first turn.
			this.setSession(
				this.modelSettings(line.model, this.current.session.effort.current),
			);
		}
		if (
			parent === null &&
			line.cache !== undefined &&
			line.model !== SYNTHETIC_MODEL &&
			line.messageId !== this.promptCacheMessage
		) {
			// One count per response, the main conversation's only: Claude
			// Code's own `prompt_cache` leaves subagents out too.
			this.promptCacheMessage = line.messageId;
			const promptCache = this.promptCache.record(
				line.cache,
				line.timestamp ?? Date.now(),
			);
			this.emit({
				type: "usage",
				usage: { ...(this.current.usage ?? NO_USAGE), promptCache },
			});
		}
		if (parent === null && line.contextTokens !== undefined) {
			// The conversation's size is its latest top-level message's: a
			// subagent's messages are its own context, not this one's.
			if (this.contextFrom !== line.messageId) {
				this.contextBefore.set(line.messageId, {
					tokens: this.current.usage?.contextTokens,
					model: this.mainModel,
					from: this.contextFrom,
				});
				this.contextFrom = line.messageId;
			}
			this.mainModel = line.model;
			this.emit({
				type: "usage",
				usage: {
					...(this.current.usage ?? NO_USAGE),
					contextTokens: line.contextTokens,
				},
			});
		}
		let message = this.messages.get(line.messageId);
		if (message === undefined) {
			message = { id: line.messageId, parent, slots: new Map(), finals: 0 };
			this.messages.set(line.messageId, message);
		}
		if (line.timestamp !== undefined) {
			for (const block of line.content) {
				if (block.kind === "tool_use")
					this.callTimes.set(toolEntryId(block.id), line.timestamp);
			}
		}
		const first = message.finals;
		line.content.forEach((block, position) => {
			const index = message.finals;
			message.finals += 1;
			const slot = message.slots.get(index);
			if (slot === undefined)
				return this.openBlock(message, index, block, true);
			this.finalize(
				message,
				index,
				slot,
				block,
				`assistant.message.content[${position}]`,
			);
		});
		if (line.uuid !== undefined) {
			const drawn: EntryId[] = [];
			for (let index = first; index < message.finals; index += 1) {
				const slot = message.slots.get(index);
				if (
					slot !== undefined &&
					(slot.kind === "text" ||
						slot.kind === "thinking" ||
						slot.kind === "tool")
				)
					drawn.push(slot.entry);
			}
			const key = line.uuid.slice(0, RETRACTED_UUID_PREFIX);
			this.drawnBy.set(key, [...(this.drawnBy.get(key) ?? []), ...drawn]);
		}
		// The CLI that made the calls of a message read back from a session
		// file has ended: none of its subagents runs now.
		if (when === "history") {
			this.processEnded(
				[...message.slots.values()].flatMap((slot) =>
					slot.kind === "tool" ? [this.tool(slot.entry)!] : [],
				),
			);
		}
		const refusal =
			line.error === undefined
				? ""
				: line.content
						.flatMap((block) =>
							block.kind === "text" ? [block.text.trim()] : [],
						)
						.filter((text) => text.length > 0)
						.join(" ");
		if (
			line.error === SIGNED_OUT ||
			(line.error !== undefined && signInSaid(refusal))
		) {
			// The one API error no turn can get past: the CLI has no sign-in to
			// use (its own `authentication_failed`, or another API error whose
			// words say so: `signInSaid`). What it said stays in the transcript
			// above, and is the reason the failure gives; the fix is the CLI's
			// documented sign-in, after which Retry starts it again on the same
			// session and goes on with the turn (`AgentConversation.restart`).
			const said = refusal;
			this.emit({
				type: "state",
				state: {
					phase: "broken",
					failure: {
						code: "not_signed_in",
						detail: `${said.length > 0 ? `claude の応答: “${said}”。` : ""}${CLAUDE_SIGN_IN}`,
					},
				},
			});
		} else if (line.error !== undefined) {
			if (line.error === RATE_LIMITED && parent === null && when === "live")
				this.cli.limitAnswered = true;
			const said = line.content
				.flatMap((block) => (block.kind === "text" ? [block.text] : []))
				.join(" ");
			// No credit left: one fixed notice, which billing reads (`creditStop`).
			this.notice(
				"error",
				creditRefusal(line.error, said)
					? NOTICE_WORDS.creditExhausted()
					: NOTICE_WORDS.apiRefused(said),
				`the API refused the request: ${line.error}`,
			);
		}
	}

	/** A block first heard of: from its stream start, or whole from a complete message. */
	private openBlock(
		message: MessageState,
		index: number,
		block: ContentBlock,
		final: boolean,
	): void {
		if (block.kind === "thinking" && block.text === "") {
			message.slots.set(
				index,
				final ? { kind: "ignored" } : { kind: "unsaid" },
			);
			return;
		}
		switch (block.kind) {
			case "text":
			case "thinking": {
				const content: AssistantBlock =
					block.kind === "text"
						? { kind: "text", markdown: block.text }
						: { kind: "thinking", text: block.text };
				const previous = message.slots.get(index - 1);
				if (
					previous !== undefined &&
					(previous.kind === "text" || previous.kind === "thinking")
				) {
					const segment = this.find(previous.entry) as AssistantEntry;
					const slot = {
						kind: block.kind,
						entry: previous.entry,
						block: segment.blocks.length,
						final,
					};
					message.slots.set(index, slot);
					return this.emit({
						type: "entry",
						entry: {
							...segment,
							blocks: [...segment.blocks, content],
							streaming: this.segmentStreaming(message, previous.entry),
						},
					});
				}
				const id = entryId(`assistant:${message.id}:${index}`);
				message.slots.set(index, {
					kind: block.kind,
					entry: id,
					block: 0,
					final,
				});
				return this.emit({
					type: "entry",
					entry: {
						kind: "assistant",
						id,
						parent: message.parent,
						blocks: [content],
						streaming: !final,
					},
				});
			}
			case "tool_use": {
				const id = toolEntryId(block.id);
				message.slots.set(index, { kind: "tool", entry: id, id: block.id });
				return this.emit({
					type: "entry",
					entry: {
						kind: "tool",
						id,
						parent: message.parent,
						tool: block.name,
						title: toolTitle(block.name, block.input),
						input: block.input,
						status: "running",
						output: undefined,
						spawns: spawnsOf(block.name, block.input, undefined),
						background: undefined,
						outsideSandbox: block.input.dangerouslyDisableSandbox === true,
						plan: planOf(block.name, block.input),
						denial: undefined,
						change: changeOf(block.name, block.input, undefined),
						// Known once answered: the result says what was asked and chosen.
						asked: undefined,
					},
				});
			}
			// A result is no block of its own: it ends the call it answers.
			case "tool_result":
				message.slots.set(index, { kind: "ignored" });
				return this.takeToolResult(
					block,
					NO_TOOL_RESULT,
					`block ${String(index)} of message ${message.id}`,
					// Says only how a background command stands, and this is none.
					"live",
				);
			case "unused":
				message.slots.set(index, { kind: "ignored" });
				return;
			case "unknown":
				message.slots.set(index, { kind: "ignored" });
				return this.unknown(block.key, block.raw);
		}
	}

	/** A streamed block, made final by its complete message. */
	private finalize(
		message: MessageState,
		index: number,
		slot: Slot,
		block: ContentBlock,
		path: string,
	): void {
		switch (slot.kind) {
			case "unsaid": {
				// Whatever it is, it was not drawn yet: it is drawn now, as the
				// complete message says it is.
				if (block.kind !== "thinking")
					this.skipped(
						"final block of another kind",
						`${path} is a ${block.kind} where a thinking block streamed`,
					);
				return this.openBlock(message, index, block, true);
			}
			case "text":
			case "thinking": {
				// The block that streamed stays as it streamed.
				if (block.kind !== slot.kind)
					return this.skipped(
						"final block of another kind",
						`${path} is a ${block.kind} where a ${slot.kind} block streamed`,
					);
				slot.final = true;
				const segment = this.find(slot.entry) as AssistantEntry;
				const blocks = [...segment.blocks];
				blocks[slot.block] =
					block.kind === "text"
						? { kind: "text", markdown: block.text }
						: { kind: "thinking", text: block.text };
				return this.emit({
					type: "entry",
					entry: {
						...segment,
						blocks,
						streaming: this.segmentStreaming(message, slot.entry),
					},
				});
			}
			case "tool": {
				// The complete message names another call than the one that
				// streamed: the streamed one stays, and the one named is drawn
				// too, since its result names it.
				if (block.kind !== "tool_use" || block.id !== slot.id) {
					this.skipped(
						"final block other than the tool_use that streamed",
						`${path} is not the tool_use ${slot.id} that streamed`,
					);
					if (
						block.kind === "tool_use" &&
						this.tool(toolEntryId(block.id)) === undefined
					) {
						message.slots.delete(index);
						return this.openBlock(message, index, block, true);
					}
					return;
				}
				const tool = this.tool(slot.entry);
				if (tool === undefined) return;
				return this.emit({
					type: "entry",
					entry: {
						...tool,
						title: toolTitle(block.name, block.input),
						input: block.input,
						spawns: spawnsOf(block.name, block.input, tool.spawns),
						outsideSandbox: block.input.dangerouslyDisableSandbox === true,
						plan: planOf(block.name, block.input),
						// The streamed block opened with no input yet: what it
						// changes is known only now.
						change: changeOf(block.name, block.input, undefined),
					},
				});
			}
			case "ignored":
				return;
		}
	}

	private segmentStreaming(message: MessageState, segment: EntryId): boolean {
		for (const slot of message.slots.values()) {
			if (
				(slot.kind === "text" || slot.kind === "thinking") &&
				slot.entry === segment &&
				!slot.final
			)
				return true;
		}
		return false;
	}

	private takeUser(
		line: Extract<ClaudeLine, { type: "user" }>,
		when: "live" | "history",
	): void {
		const parent = this.parentOf(line.parent);
		// The same message printed again live (one uuid twice): it is in the
		// conversation already, and takes nothing more — refused before any
		// bookkeeping moves, so the line is skipped whole (`oddity`), said,
		// and the next is read as usual.
		if (
			when === "live" &&
			line.uuid !== undefined &&
			this.find(entryId(`user:${line.uuid}`)) !== undefined
		)
			throw new TranscriptInvariantError(
				`message user:${line.uuid} was printed again, live: it is in the conversation already`,
			);
		const texts: string[] = [];
		const images: ImageRef[] = [];
		let taken: Unanswered | undefined;
		if (when === "live" && parent === null) {
			taken = this.matchUser(line);
			// An echo of nothing DevHub wrote that still reads as a person's
			// own words: nobody typed them here, so they are not drawn as
			// anybody's, and it is said (never the line itself: that is in
			// the log).
			if (line.replay && taken === undefined && readsAsTyped(line)) {
				this.notice(
					"warning",
					NOTICE_WORDS.unsentEcho(AGENT),
					`claude ${this.versionName()} echoed a user message (uuid ${line.uuid ?? "none"}) as typed by a person that DevHub did not write (waiting: ${
						this.cli.unanswered
							.filter((each) => !each.taken)
							.map((each) => `${each.message.id} ${each.uuid ?? "no uuid"}`)
							.join(", ") || "none"
					}): not drawn`,
				);
				return;
			}
		}
		const before = this.lastUuid;
		// A message that only tells of tasks ending is the CLI's, not a
		// message of the conversation's own: no place for a resume to cut.
		if (
			taken !== undefined ||
			line.content.some((block) => block.kind !== "task_notification")
		)
			this.placed(line.uuid, parent);
		line.content.forEach((block, position) => {
			switch (block.kind) {
				case "text":
					texts.push(block.text);
					return;
				case "image":
					images.push(block.image);
					return;
				case "command":
					return this.takeCommand(
						line.uuid,
						block.line,
						when,
						parent,
						block.ran === true,
						taken,
					);
				case "command_output":
					return this.takeCommandOutput(line.uuid, block, parent);
				case "teammate_message":
					return this.takeTeammateMessage(block);
				case "task_notification":
					return this.takeTask({
						type: "task",
						subtype: "task_notification",
						taskId: block.taskId,
						toolUseId: block.toolUseId,
						status: block.status,
						text: block.summary,
						raw: block.raw,
					});
				case "tool_result":
					return this.takeToolResult(
						block,
						line.toolResult,
						`user.message.content[${position}]`,
						when,
					);
				case "unused":
					return;
				case "unknown":
					return this.unknown(block.key, block.raw);
			}
		});
		// A subagent's first user message is the prompt it was given, which the
		// Task call that started it already carries (`spawns.prompt`).
		if (
			parent !== null ||
			taken?.taken ||
			(texts.length === 0 && images.length === 0 && taken === undefined)
		)
			return;
		// Live, a message is whoever DevHub wrote it for, and one DevHub did not
		// write is not from the person: only DevHub writes to the CLI. A message
		// of the past is whom DevHub wrote it for, by the uuid it gave it
		// (`originUuid`), which the session file keeps; else the person's:
		// nothing DevHub wrote this time is waiting to be matched with it.
		const origin =
			taken?.message.origin ??
			(when === "live" ? "other" : (uuidOrigin(line.uuid) ?? "person"));
		const send = taken?.message.id;
		this.users += 1;
		const id = entryId(`user:${line.uuid ?? `#${this.users}`}`);
		if (line.uuid !== undefined) this.cutBefore.set(id, before ?? null);
		this.emit({
			type: "entry",
			entry: {
				kind: "user",
				id,
				parent: null,
				text: taken?.message.text ?? texts.join("\n"),
				images:
					images.length === 0 ? (taken?.message.images ?? images) : images,
				origin,
				rewindable: line.uuid !== undefined,
				...(send === undefined ? {} : { send }),
			},
		});
		// The message is in the conversation now, no longer sending: in the
		// same step, so it is never drawn twice or not at all. One DevHub did
		// not send was never sending, and the model's answer to it starts
		// whatever turn it starts.
		if (taken !== undefined) {
			taken.taken = true;
			this.passOver(taken);
			this.emitSending();
			this.liveTurn();
		}
	}

	private matchUser(
		line: Extract<ClaudeLine, { type: "user" }>,
	): Unanswered | undefined {
		const waiting = this.cli.unanswered.filter((each) => !each.taken);
		const identified =
			line.uuid === undefined
				? undefined
				: waiting.find((each) => each.uuid === line.uuid);
		if (identified !== undefined) return identified;
		const texts = line.content.flatMap((block) =>
			block.kind === "text" ? [block.text] : [],
		);
		// Older streams also printed unmarked user messages. Their text is
		// the only way to distinguish a sent prompt from a CLI-generated one.
		if (!line.replay) {
			if (
				texts.length === 0 &&
				!line.content.some((block) => block.kind === "image")
			)
				return undefined;
			const text = texts.join("\n");
			return waiting.find((each) => each.message.text === text);
		}
		// Only old input logs lack UUIDs. A slash command may run separately
		// without an echo, so it must not take the place of a queued prompt.
		const command = line.content.find((block) => block.kind === "command");
		const name = invocation(command?.line ?? texts.join("\n"));
		const next = waiting.find((each) => invocation(each.message.text) === name);
		return next?.uuid === undefined ? next : undefined;
	}

	/**
	 * The words DevHub wrote before `taken` that the CLI has not taken. It
	 * reads its input in order, so having taken `taken` it passed them over,
	 * and will never answer them: DevHub's account of what it wrote broke
	 * (`passed_over`, DevHub's bug — `droppedByBug`). They are dropped in the
	 * step that took `taken`, and leave `unanswered`, so no turn's end
	 * answers them as well. Logged each time, and said in the transcript.
	 *
	 * A command written before it is not passed over: measured (2.1.336),
	 * words written during a turn with priority next join that turn and
	 * overtake a command written before them, which then runs after the
	 * turn with a result of its own (`localCommandOf`); one that never comes
	 * is overdue (`sayOverdue`).
	 */
	private passOver(taken: Unanswered): void {
		const passed = this.cli.unanswered
			.slice(0, this.cli.unanswered.indexOf(taken))
			.filter(
				(each) => !each.taken && invocation(each.message.text) === undefined,
			);
		if (passed.length === 0) return;
		const sends = passed.map((each) => each.message.id);
		this.emit({ type: "dropped", sends, reason: "passed_over" });
		// Out of `unanswered` once the transcript has the drop.
		for (const each of passed)
			this.cli.unanswered.splice(this.cli.unanswered.indexOf(each), 1);
		const whose = droppedByBug("passed_over") ? " — DevHub's bug" : "";
		const said = `claude ${this.versionName()} took ${taken.message.id} before ${passed.map((each) => `${each.message.id} (${quoted(each.message.text)})`).join(", ")}, written earlier: it reads its input in order, so ${passed.length === 1 ? "that one" : "those"} will never be answered (passed over${whose})`;
		this.notice("error", NOTICE_WORDS.passedOver(AGENT), said);
	}

	/**
	 * A command the CLI ran itself. One DevHub sent (a slash command typed in
	 * the composer, a template's, a prompt of the person's own) comes back
	 * in this form when the model runs it (measured: `<command-message>`
	 * and `<command-name>`, on 2.1.336) and is taken as sent then: the
	 * oldest message waiting that invokes the command it names (`/hello`,
	 * `!` for the shell), never another by its place — the CLI names the
	 * command as it was written. The arguments do not have to match: the
	 * CLI reads them its own way (spaces and newlines around them are
	 * gone). A command named that nothing waiting invokes, while commands
	 * do wait, is said and taken as none of them.
	 */
	private takeCommand(
		uuid: string | undefined,
		line: string,
		when: "live" | "history",
		parent: EntryId | null,
		ran: boolean,
		identified: Unanswered | undefined,
	): void {
		if (parent !== null) return;
		let automatic = false;
		let send: string | undefined;
		let took: Unanswered | undefined;
		let mismatch: string | undefined;
		// A local command's own account names what it ran, not what was
		// written (`/usage` for `/cost`): drawn, and taken by none until its
		// result names it as written (`localCommandOf`, `ranCommand`).
		if (ran && when === "live") this.cli.ranCommand = undefined;
		if (when === "live" && !ran) {
			const name = invocation(line);
			const waiting = this.cli.unanswered.filter(
				(each) => !each.taken && invocation(each.message.text) !== undefined,
			);
			const taken =
				identified ??
				waiting.find((each) => invocation(each.message.text) === name);
			if (taken !== undefined) {
				send = taken.message.id;
				automatic = taken.message.origin === "auto-compact";
			} else if (waiting.length > 0)
				mismatch = `claude ${this.versionName()} ran ${quoted(line)}, which no command DevHub wrote and is waiting on invokes (waiting: ${waiting.map((each) => `${each.message.id} ${quoted(each.message.text)}`).join(", ")}): taken as none of them`;
			took = taken;
		}
		this.commandCount += 1;
		const id = entryId(`command:${uuid ?? `#${this.commandCount}`}`);
		this.emit({
			type: "entry",
			entry: {
				kind: "command",
				id,
				parent: null,
				line,
				output: undefined,
				failed: false,
				...(send === undefined ? {} : { send }),
			},
		});
		if (ran && when === "live") this.cli.ranCommand = id;
		// The command is in the conversation now, no longer sending: in the
		// same step, once its entry says which message it was.
		if (took !== undefined) {
			took.taken = true;
			this.emitSending();
			this.liveTurn();
		}
		if (automatic) this.notice("info", NOTICE_WORDS.autoCompacted(), undefined);
		if (mismatch !== undefined) {
			this.notice("error", NOTICE_WORDS.commandUnsent(AGENT), mismatch);
		}
	}

	/** What a command printed: on the command it follows, or alone when none said what ran. */
	private takeCommandOutput(
		uuid: string | undefined,
		block: Extract<UserBlock, { kind: "command_output" }>,
		parent: EntryId | null,
	): void {
		if (parent !== null) return;
		const last = this.current.entries.at(-1);
		if (last?.kind === "command" && last.output === undefined) {
			return this.emit({
				type: "entry",
				entry: { ...last, output: block.output, failed: block.failed },
			});
		}
		this.commandCount += 1;
		this.emit({
			type: "entry",
			entry: {
				kind: "command",
				id: entryId(`command:${uuid ?? `#${this.commandCount}`}`),
				parent: null,
				line: undefined,
				output: block.output,
				failed: block.failed,
			},
		});
	}

	/**
	 * A teammate's message. The team protocol's messages say how it stands —
	 * idle between tasks, failed, or shut down — and are not drawn; its words
	 * are a quiet line from it, never the person's.
	 */
	private takeTeammateMessage(
		block: Extract<UserBlock, { kind: "teammate_message" }>,
	): void {
		if (block.signal === undefined) {
			return this.notice(
				"info",
				NOTICE_WORDS.teammateSaid(block.from, block.text),
				undefined,
			);
		}
		const call = this.teammates.get(block.from);
		const tool = call === undefined ? undefined : this.tool(call);
		if (tool?.spawns === undefined) return;
		const state: SubagentInfo["state"] | undefined =
			block.signal.type === "idle_notification"
				? block.signal.failure === undefined
					? "idle"
					: "failed"
				: block.signal.type === "shutdown_approved" ||
					  block.signal.type === "teammate_terminated"
					? "completed"
					: undefined;
		if (state === undefined || state === tool.spawns.state) return;
		this.emit({
			type: "entry",
			entry: { ...tool, spawns: { ...tool.spawns, state } },
		});
	}

	/**
	 * A tool call's result. A subagent call's result is also the subagent's
	 * end — unless the call only started it in the background
	 * (`launchedTask`), whose end a task notification tells later.
	 */
	private takeToolResult(
		block: Extract<UserBlock, { kind: "tool_result" }>,
		result: ToolUseResult,
		path: string,
		when: "live" | "history",
	): void {
		const id = toolEntryId(block.toolUseId);
		// The CLI took the call back: its result is not the conversation's.
		if (this.retracted.has(id)) return;
		// A result for a call DevHub never saw made — the call was in a
		// stream it did not follow (a subagent's, a background task's), or
		// the session lost it: drawn on a call of its own, so the result is
		// not lost and the next line is read as usual.
		const tool = this.tool(id) ?? this.orphanCall(id, block.toolUseId, path);
		for (const part of block.parts) {
			if (part.kind === "unknown") this.unknown(part.key, part.raw);
		}
		const { launchedTask } = result;
		const status = this.denied.has(id)
			? "denied"
			: block.isError && this.cli.interrupting
				? "interrupted"
				: block.isError
					? "failed"
					: "succeeded";
		if (tool.spawns !== undefined && launchedTask !== undefined)
			this.bindTask(launchedTask, id);
		if (result.backgroundTask !== undefined)
			this.bindTask(result.backgroundTask, id);
		if (tool.spawns !== undefined && result.teammate !== undefined)
			this.teammates.set(result.teammate, id);
		// A call that only started its subagent — in the background, or as
		// a teammate — does not end it.
		const started = launchedTask !== undefined || result.teammate !== undefined;
		const asksQuestions =
			tool.tool === ASK_USER_QUESTION && status === "succeeded";
		if (asksQuestions && result.answered === undefined)
			this.skipped(
				"AskUserQuestion result without answers",
				`${path}: the answers are not in user.tool_use_result.answers`,
			);
		const asked =
			asksQuestions && result.answered !== undefined
				? askedOf(result.answered)
				: undefined;
		this.emit({
			type: "entry",
			entry: {
				...tool,
				status,
				output: toolOutput(tool, block, result),
				asked: asked ?? tool.asked,
				change:
					result.patch === undefined
						? tool.change
						: changeOf(tool.tool, tool.input as JsonObject, result.patch),
				// A command that went on in the background — asked to, or moved
				// there when it outran its timeout — runs on from here, until
				// news of its task says how it ended. One read back from a
				// session file ran in a CLI that has ended.
				background:
					result.backgroundTask === undefined || tool.background !== undefined
						? tool.background
						: {
								state: when === "live" ? "running" : "unknown",
								summary: undefined,
							},
				spawns:
					tool.spawns === undefined || started
						? tool.spawns
						: {
								...tool.spawns,
								state: status === "succeeded" ? "completed" : "failed",
							},
			},
		});
		// The person's answer is their message, as well as the call's record.
		if (asked !== undefined) {
			this.emit({
				type: "entry",
				entry: {
					kind: "answer",
					id: entryId(`answer:${block.toolUseId}`),
					parent: tool.parent,
					answers: asked.map((each) => each.answer),
				},
			});
		}
	}

	/**
	 * The CLI process that ran these calls has ended (it was replaced, or the
	 * calls are read back from a session file): a subagent or background task
	 * it was running cannot run now, and how it ended nobody recorded — unless a
	 * notification or its call's result says so later.
	 */
	private processEnded(entries: readonly TranscriptEntry[]): void {
		for (const each of entries) {
			if (each.kind !== "tool") continue;
			if (each.spawns?.state === "running" || each.spawns?.state === "idle") {
				this.emit({
					type: "entry",
					entry: { ...each, spawns: { ...each.spawns, state: "unknown" } },
				});
			} else if (each.background?.state === "running") {
				this.emit({
					type: "entry",
					entry: {
						...each,
						background: { state: "unknown", summary: undefined },
					},
				});
			}
		}
	}

	/**
	 * A `rate_limit_event`: the windows it reports are the conversation's
	 * usage, and one whose status is `rejected` is a usage limit refusing the
	 * CLI — the turn under way's, or, when the CLI says it after that turn's
	 * end, the reset that end did not know.
	 */
	private takeRateLimit(
		line: Extract<ClaudeLine, { type: "rate_limit" }>,
	): void {
		const rateLimits = withRateLimits(
			this.current.usage?.rateLimits,
			line.windows,
		);
		this.emit({
			type: "usage",
			usage: { ...(this.current.usage ?? NO_USAGE), rateLimits },
		});
		const resetsAt =
			(line.status === "rejected" ? line.resetsAt : undefined) ??
			usedUpReset(rateLimits);
		if (this.unresetLimit !== undefined) {
			if (resetsAt === undefined) return;
			const end = this.current.entries.find(
				(each) => each.id === this.unresetLimit,
			);
			// Rewound away, or left with another session: nothing to fill in.
			if (end === undefined) {
				this.unresetLimit = undefined;
				return;
			}
			if (end.kind !== "turn-end") {
				this.skipped(
					"usage limit's turn end is another entry",
					`${this.unresetLimit}, the end of a turn a usage limit stopped, is a ${end.kind} entry`,
				);
				this.unresetLimit = undefined;
				return;
			}
			this.unresetLimit = undefined;
			this.emit({ type: "entry", entry: { ...end, limit: { resetsAt } } });
			return;
		}
		if (line.status === "rejected") this.cli.rejected = { resetsAt };
	}

	private takeResult(line: Extract<ClaudeLine, { type: "result" }>): void {
		// A second result for a turn that has ended, with nothing written since
		// that it could answer: the turn it ends is over already.
		const { state } = this.current;
		if (
			state.phase === "ready" &&
			state.turn === "none" &&
			this.cli.unanswered.length === 0 &&
			this.current.entries.at(-1)?.kind === "turn-end"
		) {
			// Nothing of a turn is open after it either.
			this.turnOpen(false);
			return this.skipped(
				"result with no turn to end",
				"a result line came after its turn had ended",
			);
		}
		// Interrupted only when DevHub interrupted a turn open (the mark) and
		// the turn did not finish anyway: a result that says success is one.
		const outcome =
			this.cli.interrupting && line.isError
				? "interrupted"
				: line.isError
					? "failed"
					: "completed";
		this.turnOpen(false);
		// A usage limit stopped the turn: the model's answer was the API's
		// limit error, or the turn failed after the CLI was refused by a limit.
		// A turn the person stopped was stopped by them.
		const limit =
			outcome !== "interrupted" &&
			(this.cli.limitAnswered ||
				(outcome === "failed" && this.cli.rejected !== undefined))
				? {
						resetsAt:
							this.cli.rejected?.resetsAt ??
							usedUpReset(this.current.usage?.rateLimits),
					}
				: undefined;
		const { answered, problem } = this.answersOf(line);
		const usage: Usage = {
			...NO_USAGE,
			inputTokens: line.usage?.inputTokens,
			outputTokens: line.usage?.outputTokens,
			cachedInputTokens: line.usage?.cacheReadTokens,
			costUsd: line.costUsd,
			rateLimits: this.current.usage?.rateLimits,
			contextTokens: this.current.usage?.contextTokens,
			promptCache: this.current.usage?.promptCache,
			contextWindow:
				(this.mainModel === undefined
					? undefined
					: line.contextWindows[this.mainModel]) ??
				this.current.usage?.contextWindow,
		};
		this.turns += 1;
		const end = entryId(`turn:${this.turns}`);
		// The marks of the turn ended go with it, whatever the transcript
		// takes of its end: the CLI ended it. What it answered leaves
		// `unanswered` only once its end is in the transcript, so the
		// adapter and the account never disagree over a message.
		try {
			for (const each of answered)
				if (!each.taken) this.drawUnechoed(each.message, line);
			this.emit({
				type: "entry",
				entry: {
					kind: "turn-end",
					id: end,
					outcome,
					detail:
						outcome !== "failed"
							? undefined
							: line.errors.length > 0
								? line.errors.join("\n")
								: line.result,
					usage,
					durationMs: line.durationMs,
					limit,
					answers: answered.map((each) => each.message.id),
				},
			});
			for (const each of answered)
				this.cli.unanswered.splice(this.cli.unanswered.indexOf(each), 1);
			if (answered.some((each) => !each.taken)) this.emitSending();
			this.emit({ type: "usage", usage });
			this.unresetLimit =
				limit !== undefined && limit.resetsAt === undefined ? end : undefined;
		} finally {
			this.cli.limitAnswered = false;
			this.cli.rejected = undefined;
			this.cli.interrupting = false;
			this.cli.ranCommand = undefined;
			// A message written and not answered yet is the next turn, under way.
			this.turn(this.cli.unanswered.length > 0 ? "running" : "none");
		}
		if (problem !== undefined) {
			this.notice("error", NOTICE_WORDS.turnEndOdd(AGENT), problem);
		}
		// Every result measured says how many turns it asked the model for:
		// one that does not is unseen, said, and no command is guessed at.
		if (line.modelTurns === undefined) {
			// With `local_command` the end is told by its name all the same.
			const said =
				line.localCommand === undefined
					? `claude ${this.versionName()} ended a turn without saying num_turns: DevHub cannot tell a local command's end from the model's, and answers no command by it`
					: `claude ${this.versionName()} ended a turn without saying num_turns: it names the local command /${line.localCommand}, answered by that name alone`;
			console.warn(`[devhub] ${said}`);
			this.noticeOnce(
				entryId(`notice:turns-unsaid:${String(this.launch)}`),
				"warning",
				NOTICE_WORDS.turnEndUnclear(AGENT),
				said,
			);
		}
		this.sayOverdue();
		// A server still connecting when the turn began (`system/init`) has
		// settled one way or the other by now, most likely.
		this.askMcpStatus();
	}

	/**
	 * Ask the CLI how its MCP servers stand now (`mcp_status`, the SDK's
	 * `mcpServerStatus()`): once it is up, after each turn, since
	 * `system/init` reports them only as each turn begins, and after each of
	 * the person's MCP requests is done — so the MCP panel (`/mcp`) opens on
	 * what is true now and shows what a request changed. The panel asks too
	 * as it opens.
	 */
	private askMcpStatus(): void {
		this.replies.push(this.controlRequest({ subtype: "mcp_status" }));
	}

	/**
	 * A call the CLI's own permission check refused. It is told on the call,
	 * wherever that call is drawn; a call not drawn is told in the subagent it
	 * was made in (`agent_id`), and only one that names neither is told in
	 * the conversation itself.
	 */
	private takeDenial(
		line: Extract<ClaudeLine, { type: "permission_denied" }>,
	): void {
		const denial = {
			summary: denialSummary(line.reasonType, line.reason),
			detail: line.message,
		};
		const call =
			line.toolUseId === undefined
				? undefined
				: this.tool(toolEntryId(line.toolUseId));
		if (call !== undefined) {
			this.denied.add(call.id);
			return this.emit({ type: "entry", entry: { ...call, denial } });
		}
		this.notice(
			"info",
			line.toolName === undefined
				? NOTICE_WORDS.denied(line.reason ?? "")
				: NOTICE_WORDS.toolDenied(line.toolName, line.reason ?? ""),
			`${denial.summary}${denial.detail === undefined ? "" : `: ${denial.detail}`}`,
			line.raw,
			this.callOfTask(line.agentId),
		);
	}

	/**
	 * The call a task id names — a background command's, or a subagent's by
	 * its agent id — once a task event or the call's result has said so.
	 */
	private callOfTask(task: string | undefined): EntryId | null {
		const call = task === undefined ? undefined : this.tasks.get(task);
		return call !== undefined && this.tool(call) !== undefined ? call : null;
	}

	/**
	 * Ties a task to the call that started it — once. A subagent's task keeps
	 * its id when SendMessage wakes it again, and the CLI then names the
	 * SendMessage call on its task events; the task is still the subagent the
	 * Agent call started, whose state the news is about.
	 */
	private bindTask(task: string, call: EntryId): void {
		if (!this.tasks.has(task)) this.tasks.set(task, call);
	}

	/**
	 * A background task's news, from the CLI's `task_*` events or from a
	 * notification in the conversation (all a session file keeps). It is
	 * matched to the call its task was first tied to (`bindTask`), or else to
	 * the call it names.
	 */
	private takeTask(line: Extract<ClaudeLine, { type: "task" }>): void {
		const bound =
			line.taskId === undefined ? undefined : this.tasks.get(line.taskId);
		const call =
			bound ??
			(line.toolUseId !== undefined ? toolEntryId(line.toolUseId) : undefined);
		const tool = call === undefined ? undefined : this.tool(call);
		const state: SubagentInfo["state"] =
			line.subtype !== "task_notification"
				? "running"
				: line.status === "completed"
					? "completed"
					: line.status === "failed" ||
						  line.status === "stopped" ||
						  line.status === "killed"
						? "failed"
						: "unknown";
		// A task no call DevHub drew started (a session file that never named
		// it, a check-in about all of them): only its end is news.
		if (tool === undefined) {
			if (line.subtype !== "task_notification") return;
			return this.notice(
				"info",
				NOTICE_WORDS.backgroundTaskEnded(line.text ?? ""),
				`background task ${line.status ?? "ended"}`,
				line.raw,
			);
		}
		if (line.taskId !== undefined) this.bindTask(line.taskId, tool.id);
		this.noteForeground(line, tool.id);
		// A workflow's phases and agents, as each event leaves them, beside
		// the background state below.
		const workflow =
			tool.workflow !== undefined || isWorkflowEvent(line.raw)
				? foldWorkflow(tool.workflow, line.subtype, line.raw, this.lineAt)
				: undefined;
		if (workflow !== undefined) {
			const background =
				state === "running"
					? { state, summary: undefined }
					: { state, summary: line.text };
			return this.emit({
				type: "entry",
				entry: { ...tool, workflow, background },
			});
		}
		if (tool.spawns !== undefined) {
			if (state === tool.spawns.state) return;
			return this.emit({
				type: "entry",
				entry: { ...tool, spawns: { ...tool.spawns, state } },
			});
		}
		// Any other task a call started (a command run in the background)
		// stands on that call, quietly.
		const summary = state === "running" ? undefined : line.text;
		if (tool.background?.state === state && tool.background.summary === summary)
			return;
		this.emit({
			type: "entry",
			entry: { ...tool, background: { state, summary } },
		});
	}
}

/** Who refused a call, by the CLI's `decision_reason_type`. */
const DENIED_BY: Readonly<Record<string, string>> = {
	classifier: "自動モード",
	rule: "権限ルール",
	mode: "権限モード",
	hook: "フック",
};

/**
 * A refusal in a line: `Denied by auto mode: Modify Shared Resources`. The
 * reason's brackets, which the CLI writes around a classifier's category, are
 * left off.
 */
function denialSummary(
	type: string | undefined,
	reason: string | undefined,
): string {
	const who = type === undefined ? "拒否" : `${DENIED_BY[type] ?? type}が拒否`;
	const why = reason?.trim().replace(/^\[(.*)\]$/su, "$1");
	return why === undefined || why === "" ? who : `${who}: ${why}`;
}

/** The CLI's kinds of background task, in DevHub's word; any other goes by the CLI's own name. */
const TEAMMATE_UNSTOPPABLE = "チームメイトはここからは止められません。";

const TASK_KINDS: Readonly<Record<string, string>> = {
	local_bash: "shell",
	local_agent: "subagent",
};

/** Whether a CLI of this version can be resumed at a message (`RESUMES_AT_A_MESSAGE`). */
function resumesAtAMessage(version: string | undefined): boolean {
	const parts = /^(\d+)\.(\d+)\.(\d+)/u.exec(version ?? "");
	if (parts === null) return false;
	for (let index = 0; index < RESUMES_AT_A_MESSAGE.length; index += 1) {
		const have = Number(parts[index + 1]);
		const need = RESUMES_AT_A_MESSAGE[index]!;
		if (have !== need) return have > need;
	}
	return true;
}

function toolEntryId(toolUseId: string): EntryId {
	return entryId(`tool:${toolUseId}`);
}

/** The `tool_use` id a call's entry is named by (`toolEntryId`). */
function toolUseIdOf(call: EntryId): string {
	if (!call.startsWith("tool:")) {
		throw new Error(`${call} is not a call's entry`);
	}
	return call.slice("tool:".length);
}

/**
 * The command a line invokes: the `/name` of a slash command, or `!` of a
 * shell-mode one; nothing for words to the model.
 */
function invocation(text: string): string | undefined {
	return /^\s*(\/\S+|!)/u.exec(text)?.[1];
}

/**
 * The first group of the uuid DevHub gives a user message it writes: this
 * tag, then the code of whom it wrote it for (`ORIGIN_CODES`); the rest is
 * random. The CLI keeps a message's uuid in its session file but not
 * `ORIGIN_KEY`, so a resumed session's past says by it who each message of
 * DevHub's was for — as Codex's `devhub-<origin>-N` ids do — and the main
 * leader's pane hides the reports there too (statiolake/project-items#169).
 */
const ORIGIN_UUID_TAG = "d5b0e7";

/** Each origin's code in `ORIGIN_UUID_TAG`'s group: fixed, whatever the order of `SENT_ORIGINS`. */
const ORIGIN_CODES: Readonly<Record<SentOrigin, string>> = {
	person: "01",
	injection: "02",
	command: "03",
	review: "04",
	extension: "05",
	orchestrator: "06",
	event: "07",
	"fork-summary": "08",
	"browser-comments": "09",
	"after-limit": "0a",
	"auto-compact": "0b",
	group: "0c",
	"person-words": "0d",
	"after-stop": "0e",
};

/** A uuid for a user message DevHub writes for `origin` (`ORIGIN_UUID_TAG`). */
export function originUuid(origin: SentOrigin): string {
	return `${ORIGIN_UUID_TAG}${ORIGIN_CODES[origin]}${randomUUID().slice(8)}`;
}

/** Whom DevHub wrote the message with `uuid` for, when DevHub gave it (`originUuid`). */
export function uuidOrigin(uuid: string | undefined): SentOrigin | undefined {
	if (uuid === undefined || !uuid.startsWith(ORIGIN_UUID_TAG)) return undefined;
	const code = uuid.slice(ORIGIN_UUID_TAG.length, ORIGIN_UUID_TAG.length + 2);
	return (Object.keys(ORIGIN_CODES) as SentOrigin[]).find(
		(origin) => ORIGIN_CODES[origin] === code,
	);
}

/**
 * A user message for stdin. One written while a turn runs is queued for that
 * turn's next step (`priority: "next"`, which the CLI also assumes when none
 * is given): the running turn takes it in between tool calls instead of it
 * waiting for the turn to end (`later`) or stopping the turn (`now`).
 */
function userLine(
	text: string,
	images: readonly ImageRef[],
	origin: SentOrigin,
	midTurn: boolean,
): string {
	return JSON.stringify({
		type: "user",
		uuid: originUuid(origin),
		message: {
			role: "user",
			// Plain words stay a string, as the CLI's own messages are; with
			// images, the images come first, as the API advises.
			content:
				images.length === 0
					? text
					: [
							...images.map(imageBlock),
							...(text === "" ? [] : [{ type: "text", text }]),
						],
		},
		parent_tool_use_id: null,
		session_id: "",
		...(midTurn ? { priority: "next" } : {}),
		[ORIGIN_KEY]: origin,
	});
}

/** An image the person attached, as the API's image block. */
function imageBlock(image: ImageRef): JsonObject {
	if (image.source.kind !== "data") {
		throw new Error(
			`Claude is sent only an image's own bytes, not ${image.source.kind} ${JSON.stringify(image.label)}`,
		);
	}
	return {
		type: "image",
		source: {
			type: "base64",
			media_type: image.mediaType,
			data: image.source.base64,
		},
	};
}

function answerResponse(
	permission: Permission,
	answer: Extract<ConversationCommand, { kind: "answer" }>["answer"],
	request: RequestId,
): JsonObject {
	if (answer.kind === "answers") {
		if (!permission.asksQuestions) {
			throw new Error(
				`request ${request} asks no questions, so it cannot be answered with answers`,
			);
		}
		return {
			behavior: "allow",
			updatedInput: {
				...permission.input,
				answers: Object.fromEntries(
					Object.entries(answer.values).map(([question, value]) => [
						question,
						typeof value === "string" ? value : value.join(", "),
					]),
				),
				...(answer.notes === undefined
					? {}
					: {
							annotations: Object.fromEntries(
								Object.entries(answer.notes).map(([question, notes]) => [
									question,
									{ notes },
								]),
							),
						}),
			},
		};
	}
	if (!permission.choices.some((choice) => choice.id === answer.choiceId)) {
		throw new Error(
			`request ${request} did not offer the choice ${JSON.stringify(answer.choiceId)}`,
		);
	}
	if (answer.choiceId === DENY.id) {
		// The CLI makes the deny's `message` the text of an `is_error`
		// tool_result, and the API refuses that with a 400 ("content cannot be
		// empty if `is_error` is true") on every later request of the session.
		// A decline sent without words (the text form submitted empty) must
		// therefore still say something.
		const words = answer.text?.trim() ?? "";
		return {
			behavior: "deny",
			message:
				words !== ""
					? words
					: permission.asksQuestions
						? DECLINED_WITHOUT_WORDS
						: DENIED_WITHOUT_WORDS,
		};
	}
	if (answer.choiceId === ALLOW_ONCE.id) {
		return { behavior: "allow", updatedInput: permission.input };
	}
	const suggestion =
		permission.suggestions[
			Number(answer.choiceId.slice("suggestion:".length))
		]!;
	return {
		behavior: "allow",
		updatedInput: permission.input,
		updatedPermissions: [suggestion],
	};
}

/**
 * An elicitation's answer, by the one rule both CLIs' are
 * (`../elicitation.ts`), as the SDK's `ElicitationResult`: MCP's
 * `ElicitResult`, whose `content` is there only for an accepted form.
 */
function elicitationResponse(
	elicitation: Elicitation,
	answer: Extract<ConversationCommand, { kind: "answer" }>["answer"],
	request: RequestId,
): JsonObject {
	const reply = elicitationReply(elicitation, answer, request);
	if (reply.remember !== undefined)
		throw new Error(
			`elicitation ${request} was answered with remembering, which Claude never offers`,
		);
	return reply.content === undefined
		? { action: reply.action }
		: { action: reply.action, content: reply.content };
}

/**
 * What the person answered, question by question, as the CLI recorded it: the
 * record the live answer, a replay and a resumed session all read.
 */
function askedOf(answered: AnsweredQuestions): readonly AskedQuestion[] {
	return answered.questions.map((question) => ({
		question,
		answer: answerTo(
			question,
			givenAnswers(question, answered.answers[question.id] ?? ""),
			answered.notes[question.id],
			false,
		),
	}));
}

/**
 * A question's answer as the answers it gives. A multi-select one's labels
 * come joined with `", "` — and a label, or the words written beside them,
 * may hold a `", "` too — so the joined answer is read back label by label:
 * the longest run of pieces that names an option is that option, and a run
 * that names none is what the person wrote.
 */
function givenAnswers(
	question: Question,
	answer: string | readonly string[],
): readonly string[] {
	if (typeof answer !== "string") return answer;
	if (!question.multiSelect) return [answer];
	const labels = new Set(question.options.map((option) => option.label));
	const pieces = answer.split(", ");
	const given: string[] = [];
	let written: string[] = [];
	let at = 0;
	while (at < pieces.length) {
		let end = pieces.length;
		while (end > at && !labels.has(pieces.slice(at, end).join(", "))) end -= 1;
		if (end === at) {
			written.push(pieces[at]!);
			at += 1;
			continue;
		}
		if (written.length > 0) given.push(written.join(", "));
		written = [];
		given.push(pieces.slice(at, end).join(", "));
		at = end;
	}
	if (written.length > 0) given.push(written.join(", "));
	return given;
}

/** The plan a call sets: TodoWrite's. */
function planOf(
	name: string,
	input: JsonObject,
): readonly PlanStep[] | undefined {
	return name === "TodoWrite" ? todoPlan(input) : undefined;
}

/** The tools whose result is a file they changed. */
const EXIT_CODE = /^Exit code (\d+)\n?/u;

const PERSISTED = /<persisted-output>\n?([\s\S]*?)\n?<\/persisted-output>/u;

/**
 * A tool call's result, drawn as what it gave back: the blocks the model
 * read (text, images, tools it made available), with what the tool says of
 * its own result standing in where it says more — a command's streams and
 * exit code, a file tool's diff, output too large for the conversation.
 */
function toolOutput(
	tool: ToolEntry,
	block: Extract<UserBlock, { kind: "tool_result" }>,
	result: ToolUseResult,
): ToolOutput {
	const parts = block.parts.flatMap((part): ToolOutputPart[] =>
		part.kind === "unknown"
			? []
			: part.kind === "text"
				? [persistedPart(part.text, result)]
				: [part],
	);
	if (parts.some((part) => part.kind === "persisted")) return parts;
	const text = parts
		.flatMap((part) => (part.kind === "text" ? [part.text] : []))
		.join("\n");
	const others = parts.filter((part) => part.kind !== "text");
	if (tool.tool === "Bash") {
		const exit = block.isError ? EXIT_CODE.exec(text) : null;
		if (exit !== null) {
			return [
				{
					kind: "command",
					exitCode: Number(exit[1]),
					output: text.slice(exit[0].length),
					stderr: undefined,
					interrupted: false,
				},
				...others,
			];
		}
		if (result.stdout !== undefined) {
			return [
				{
					kind: "command",
					exitCode: undefined,
					output: result.stdout,
					stderr: result.stderr === "" ? undefined : result.stderr,
					interrupted: result.interrupted,
				},
				...others,
			];
		}
	}
	return parts;
}

/** A text that is the CLI's note of output it saved to a file, as that note; any other, as itself. */
function persistedPart(text: string, result: ToolUseResult): ToolOutputPart {
	const found = PERSISTED.exec(text);
	if (found === null) return { kind: "text", text };
	const inner = found[1]!;
	const preview = /\n\s*Preview[^\n]*:\n/u.exec(inner);
	return {
		kind: "persisted",
		note: (preview === null ? inner : inner.slice(0, preview.index)).trim(),
		path:
			result.persistedPath ??
			/saved to:\s*(\S+)/u.exec(inner)?.[1] ??
			undefined,
		preview:
			preview === null ? "" : inner.slice(preview.index + preview[0].length),
	};
}

/**
 * The change a file tool's call makes: the CLI's own patch once its result
 * gives one, else what its input asks for (`model/toolInputDiff.ts`).
 * Undefined for any other tool.
 */
function changeOf(
	name: string,
	input: JsonObject,
	patch: ToolUseResult["patch"],
): readonly FileDiff[] | undefined {
	if (!FILE_TOOLS.has(name)) return undefined;
	if (patch !== undefined)
		return [{ path: patch.path, unifiedDiff: patch.hunks }];
	const diff = toolInputDiff(name, input);
	return diff === undefined ? undefined : [diff];
}

function spawnsOf(
	name: string,
	input: JsonObject,
	before: SubagentInfo | undefined,
): SubagentInfo | undefined {
	if (!SUBAGENT_TOOLS.has(name)) return undefined;
	const text = (key: string) =>
		typeof input[key] === "string" ? (input[key] as string) : undefined;
	return {
		label: text("subagent_type") ?? text("description") ?? name,
		prompt: text("prompt") ?? "",
		model: text("model"),
		state: before?.state ?? "running",
		takesMessages: false,
	};
}

/**
 * What a permission suggestion does, in a sentence. The suggestion itself goes
 * back to the CLI untouched; this is only its label, so a shape DevHub cannot
 * describe still offers the choice, named by its type.
 */
function suggestionLabel(suggestion: JsonObject): string {
	const { type } = suggestion;
	if (type === "addRules" && Array.isArray(suggestion.rules)) {
		const rules = suggestion.rules.flatMap((rule) => {
			if (typeof rule !== "object" || rule === null || Array.isArray(rule))
				return [];
			const { toolName, ruleContent } = rule as JsonObject;
			if (typeof toolName !== "string") return [];
			return [
				typeof ruleContent === "string"
					? `${toolName}(${ruleContent})`
					: toolName,
			];
		});
		if (rules.length > 0) return `${rules.join(", ")} を常に許可`;
	}
	if (type === "setMode" && typeof suggestion.mode === "string")
		return `${suggestion.mode} に切り替える`;
	if (type === "addDirectories" && Array.isArray(suggestion.directories)) {
		return `${suggestion.directories.join(", ")} へのアクセスを常に許可`;
	}
	return `提案された権限を適用 (${typeof type === "string" ? type : "名前なし"})`;
}

/** A model id without what picks its context window (`[1m]`) or its snapshot's date. */
function baseModel(model: string): string {
	const plain = model.endsWith(LONG_CONTEXT)
		? model.slice(0, -LONG_CONTEXT.length)
		: model;
	return plain.replace(/-\d{8}$/u, "");
}

function sameModel(a: string, b: string): boolean {
	return baseModel(a) === baseModel(b);
}

/** Why a model failed, by `model_fallback`'s trigger. */
const FAILURES: Readonly<Record<string, string>> = {
	overloaded: "was overloaded",
	server_error: "kept failing with server errors",
	model_not_found: "is not available",
	permission_denied: "is not available to this account",
	model_blocked: "is turned off for now",
	last_resort: "failed",
};

/** Why a consent gate moved off a model, by `model_consent_fallback`'s choice. */
const DECLINES: Readonly<Record<string, string>> = {
	cancelled: "its prompt was dismissed",
	switch_default: "you chose to switch the default model",
	consent: "the usage it needs could not be enabled",
};

/** A model switch, said as which model the conversation went from and to, why, and for how long. */
function switchSentence(
	line: Extract<ClaudeLine, { type: "model_switch" }>,
): string {
	const { originalModel: from, fallbackModel: to, why } = line;
	switch (line.reason) {
		case "refusal": {
			const category = why === undefined ? "" : `, category ${why}`;
			return line.scope === "local"
				? `A subagent's answer came from ${to}: ${from} refused it (safety classifier${category}). The session model is unchanged.`
				: `Switched from ${from} to ${to}: ${from} refused the answer (safety classifier${category}). The session continues on ${to}.`;
		}
		case "failure": {
			const failed =
				why === undefined ? "failed" : (FAILURES[why] ?? `failed (${why})`);
			return `Switched from ${from} to ${to} for this turn: ${from} ${failed}. The next turn tries ${from} again.`;
		}
		case "consent": {
			const declined =
				why === undefined
					? "its consent prompt was declined"
					: (DECLINES[why] ?? `its consent prompt ended in ${why}`);
			return `Switched from ${from} to ${to}: ${declined}. The session continues on ${to}.`;
		}
	}
}

/** A model switch, as the person reads it; why is the detail's (`switchSentence`). */
function switchWords(
	line: Extract<ClaudeLine, { type: "model_switch" }>,
): NoticeWords {
	const { originalModel: from, fallbackModel: to } = line;
	if (line.reason === "failure")
		return NOTICE_WORDS.modelSwitchedForTurn(from, to);
	return line.reason === "refusal" && line.scope === "local"
		? NOTICE_WORDS.subagentModelSwitched(from, to)
		: NOTICE_WORDS.modelSwitched(from, to);
}

function retrySentence(
	line: Extract<ClaudeLine, { type: "api_retry" }>,
): string {
	const status = line.errorStatus === undefined ? "" : ` (${line.errorStatus})`;
	const delay =
		line.retryDelayMs === undefined
			? ""
			: ` in ${Math.round(line.retryDelayMs / 1000)}s`;
	const attempt =
		line.attempt === undefined
			? ""
			: ` (attempt ${line.attempt}${line.maxRetries === undefined ? "" : ` of ${line.maxRetries}`})`;
	return `The API request failed${status}; retrying${delay}${attempt}`;
}
