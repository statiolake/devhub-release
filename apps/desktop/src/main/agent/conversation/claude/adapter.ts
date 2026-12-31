/**
 * Claude's stream-json conversation, as a `ProtocolAdapter`.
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
 * its true place among the CLI's own lines, and it is when the turn starts. An
 * echo carries the UUID DevHub supplied on its input line. The CLI also marks
 * as echoes (`isReplay`) messages of its own, under its own UUIDs; those are
 * read by what they are (`readsAsTyped`). A user message DevHub did not send
 * (`[Request interrupted by user]`, the text of a command's output) is shown as
 * a notice — it is the CLI speaking, not the person.
 */

import { isOneOf } from "../../../../model/oneOf.js";
import { Place } from "../../../../model/place.js";
import { sameJson, type JsonObject } from "../../../../model/jsonValue.js";
import { timeLength } from "../../../../model/amounts.js";
import { resumeArgs } from "../sessionArgs.js";
import { cutArgs } from "./sessionArgs.js";
import { atLeast } from "../../../../model/versions.js";
import { userLine, uuidOrigin } from "./userMessage.js";
import {
	askedOf,
	changeOf,
	toolEntryId,
	claudeToolOutput,
} from "./toolCalls.js";
import { RequestsHeard } from "./requestsHeard.js";
import { SessionUsage } from "./sessionUsage.js";
import {
	effortCommand,
	effortOf,
	ClaudeSentMessages,
	type UnansweredMessage,
} from "./sentMessages.js";
import {
	denialSummary,
	elicitationAnswer,
	permissionChoices,
	permissionReply,
	personsDenial,
} from "./permissions.js";
import { unservedWords } from "../unserved.js";
import { OddLines } from "./oddLines.js";
import {
	listedAs,
	LONG_CONTEXT,
	modelChoice,
	switchSentence,
	switchWords,
} from "./models.js";
import type { ClaudeControl, McpControl } from "./control.js";
import {
	MCP_ACTION_NAMES,
	isMcpControl,
	mcpServer,
	mcpWorking,
} from "./mcp.js";
import { DrawnMessages } from "./drawnMessages.js";
import {
	decodeInitialize,
	decodeMcpStatus,
	decodeReceived,
	decodeSent,
	NO_TOOL_RESULT,
	type ClaudeLine,
	type InitializeFacts,
	type ToolUseResult,
	type UserBlock,
	fallbackLine,
	textsOf,
	USER_CONTENT,
} from "./decode.js";
import { BackgroundTasks } from "./backgroundTasks.js";
import { TranscriptWriter, type ReadWhen } from "../transcriptWriter.js";
import {
	type TranscriptFold,
	TranscriptInvariantError,
	withWorkEnded,
} from "../../../../model/transcriptFold.js";
import {
	AGENT_TOOL,
	ASK_USER_QUESTION,
	claudeToolTitle,
	SCHEDULE_TOOLS,
} from "./tools.js";
import { toolRequestSubject } from "./toolRequests.js";
import {
	markOf,
	RESTART_MARK,
	resumeMark,
	rewindMark,
	type JournalMark,
} from "../journalMarks.js";
import {
	neverWritten,
	type AdapterStep,
	type ConversationCommand,
	type McpRequest,
	type ProtocolAdapter,
	type RewindPlan,
} from "../protocolAdapter.js";
import { OpenRequests } from "../openRequests.js";
import { McpReport } from "../mcpReport.js";
import { overOf, type HostEnding } from "../hostOver.js";
import { elicitationChoices, elicitationSubject } from "../elicitation.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import {
	GOAL_COMMAND,
	goalLine,
	type GoalControls,
	type GoalRequest,
	GOAL_PAUSES,
} from "../../../../model/goal.js";
import { creditRefusal, signInHow } from "../../../../model/providerWords.js";
import {
	toolEntry,
	modelSettings,
	entryId,
	requestId,
	type EntryId,
	type TurnOutcome,
	type TurnStopped,
	type ImageRef,
	type McpState,
	type RequestAnswer,
	type RequestId,
	type SessionAsk,
	type SessionFacts,
	type AgentSetting,
	type SettingName,
	type SlashCommand,
	type ToolEntry,
	type Transcript,
	type TranscriptEntry,
	turnOf,
	userOrigin,
	type MessageWords,
	type PluginLoadError,
	type SessionRuns,
	isTold,
} from "../../../../model/conversation.js";
import {
	sessionCommands,
	type DevhubCommandName,
} from "../../../../model/devhubCommands.js";
import { AGENT_KIND_NAMES } from "../../../../model/agentProfile.js";
import type { SessionId } from "../../../../model/ids.js";
import { sameModel } from "../../../../model/tokenPrices.js";
import { SYNTHETIC_MODEL } from "../../../../model/tokenTranscripts.js";
import { CLAUDE_MODES } from "../../../../model/cliDefaults.js";

/** A user message's entry, by its uuid; one without by its number. */
const userEntry = (which: string) => entryId(`user:${which}`);

/**
 * The commands DevHub answers whether or not the CLI lists them: `/resume`,
 * since stream-json has no picker of its own, `/restart`, since only DevHub can
 * start the CLI again, and `/mcp`, since -p mode has no MCP panel of its own
 * (MCP docs, "non-interactive mode").
 */
const ALWAYS: readonly DevhubCommandName[] = ["resume", "restart", "mcp"];
/** Those it answers where the CLI lists them. */
const WHERE_LISTED: readonly DevhubCommandName[] = [
	"model",
	"effort",
	"permissions",
];

/** Commands that only work in the TUI. */
const TUI_ONLY = new Set(["login", "logout"]);

/**
 * The CLI's built-in commands (`SlashCommand.firstOnly`). What it lists does
 * not say which are built in, so this is the known set.
 */
const BUILT_IN = new Set([
	"add-dir",
	"agents",
	"btw",
	"bug",
	"clear",
	"compact",
	"config",
	"context",
	"cost",
	"doctor",
	"effort",
	"exit",
	"help",
	"hooks",
	"ide",
	"loop",
	"mcp",
	"memory",
	"model",
	"output-style",
	"permissions",
	"plugin",
	"quit",
	"resume",
	"rewind",
	"status",
	"terminal-setup",
	"usage",
	"vim",
]);

/** A command line of the CLI's, as the person's own message. */
const personsLine = (text: string): MessageWords => ({
	text,
	images: [],
	origin: "person",
});

const modeOf = (current: string | undefined): AgentSetting => ({
	current,
	choices: CLAUDE_MODES,
});

/** The call of a result whose call this transcript never drew (`orphanCall`). */
const UNKNOWN_CALL = "DevHub が始まりを見ていない呼び出し";

/** A subagent whose starting call this transcript never drew (`parentOf`), in the words its card has. */
const EARLIER_SUBAGENT = "このセッションで以前に始めたサブエージェント";

const SIGNED_OUT = "authentication_failed";
/** The API error of an answer a usage or rate limit refused (`SDKAssistantMessageError`). */
const RATE_LIMITED = "rate_limit";

/**
 * The first CLI whose print mode resumes a session cut after a message
 * (`--resume-session-at`, the Agent SDK's `resumeSessionAt`) together with
 * `--resume-drops-turn`, documented as needing it. DevHub does not pass
 * `--resume-drops-turn`: it declares the one turn a cut drops and refuses a
 * cut that drops more, and a rewind drops every turn after the cut.
 */
const RESUMES_AT_A_MESSAGE = [2, 1, 223] as const;

const AGENT = AGENT_KIND_NAMES.claude;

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

/**
 * What DevHub knows of one CLI process: what it was asked and has not
 * answered, what it is streaming, what it ran. All of it goes with the
 * process (a rewind, a resume, a restart); the conversation's stays.
 */
interface CliScope {
	/** Control requests DevHub wrote that the CLI has not answered, by id. */
	readonly ours: Map<string, ClaudeControl>;
	/** The call each is about. */
	readonly open: OpenRequests<EntryId | undefined>;
	/**
	 * The CLI's requests DevHub has answered. The CLI prints each answer back
	 * (as it replays user messages), and an echo is not a response to a
	 * request of DevHub's own.
	 */
	readonly answered: Set<string>;
	/** DevHub asked the running turn to stop, and the CLI has not refused. */
	interrupting: boolean;
	/**
	 * What the turn under way has been refused for and not got past (no
	 * answer of the model's since), read when it ends (`turnStopped`): the API's own answer in the model's place
	 * (`refusedFor`), and the reset of the window a `rate_limit_event` with
	 * status `rejected` named (`rejected`, whose `resetsAt` may be unknown).
	 */
	refusedFor: "limit" | "credit" | "sign-in" | undefined;
	rejected: { readonly resetsAt: number | undefined } | undefined;
	/** It runs on an API key: a limit it meets is the key's, not the plan's, and lifts in moments. */
	onKey: boolean;
}

function newCliScope(writer: TranscriptWriter): CliScope {
	return {
		ours: new Map(),
		open: new OpenRequests(writer),
		answered: new Set(),
		interrupting: false,
		refusedFor: undefined,
		rejected: undefined,
		onKey: false,
	};
}

export class ClaudeAdapter implements ProtocolAdapter {
	private readonly writer: TranscriptWriter = new TranscriptWriter({
		agent: () => AGENT,
		program: () => `claude ${this.versionName()}`,
		adapter: () => AGENT,
		noticeId: () => entryId(`notice:${(this.notices += 1)}`),
		mcp: () => this.mcpState(),
		asked: () => this.asked(),
		waits: () => this.sends.waiting,
		signIn: () => signInHow("claude"),
		onPlan: () => !this.cli.onKey,
		takenBack: (event) => this.drawn.takenBack(event),
	});

	private readonly odd = new OddLines(this.writer);
	private readonly sends = new ClaudeSentMessages(this.writer);
	private readonly drawn: DrawnMessages = new DrawnMessages(
		this.writer,
		this.odd,
		(block, path) =>
			// Says only how a background command stands, and this is none.
			this.takeToolResult(block, NO_TOOL_RESULT, path, "live"),
	);
	private readonly background = new BackgroundTasks(this.writer);
	private readonly usage = new SessionUsage(this.writer);
	private readonly requests = new RequestsHeard();
	private nextRequest = 1;
	private cli = newCliScope(this.writer);
	/**
	 * Which start of a CLI this is in the conversation: 1 for the first, one
	 * more at each restart, rewind and resume. The conversation's (a replay
	 * counts the same), not the CLI's: what names the notices said once per
	 * CLI (`notice:turns-unsaid`).
	 */
	private launch = 1;
	/** The commands the handshake described. */
	private described: InitializeFacts["commands"] = [];
	/** The models the handshake listed; none known until it answers. */
	private models: InitializeFacts["models"] | undefined;
	/**
	 * A model was picked here (`set_model`) since the CLI last named the
	 * session's model (`system/init`): the turn under way may still answer
	 * on the old one, so its messages do not move the model shown.
	 */
	private modelPicked = false;
	private announced: readonly string[] = [];
	/** The session's MCP servers as the CLI last reported them (`system/init`, `mcp_status`). */
	private readonly mcp = new McpReport(mcpServer);
	/** The plugins the CLI last said did not load (`system/init`). */
	private pluginErrors: readonly PluginLoadError[] = [];
	private notices = 0;
	private commandCount = 0;
	private compactions = 0;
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
	/** The `tool_use` id of each call, by its entry. */
	private readonly toolUses = new Map<EntryId, string>();

	constructor(
		private readonly bootId: string,
		private readonly started: SessionRuns = {},
	) {}

	get fold(): TranscriptFold {
		return this.writer.fold;
	}

	get transcript(): Transcript {
		return this.writer.transcript;
	}

	opening(): readonly string[] {
		this.writer.refuseIfSpent();
		return [this.controlRequest({ subtype: "initialize" })];
	}

	encode(command: ConversationCommand): readonly string[] {
		this.writer.refuseIfSpent();
		switch (command.kind) {
			case "send":
				return [userLine(command, this.writer.running)];
			case "interrupt":
				return [this.controlRequest({ subtype: "interrupt" })];
			case "stop-task":
				return [
					this.controlRequest({ subtype: "stop_task", task_id: command.task }),
				];
			case "background":
				return [
					this.controlRequest({
						subtype: "background_tasks",
						tool_use_id:
							command.callId === undefined
								? undefined
								: this.toolUseIdOf(command.callId),
					}),
				];
			case "answer":
				return [this.answerLine(command.requestId, command.answer)];
			case "mcp":
				return [this.controlRequest(this.mcpRequest(command.request))];
			case "goal":
				return [this.goalLine(command.request)];
			// Its stream-json says nothing to a subagent, and a side question is
			// asked of a session of its own (`SessionFacts.aside`).
			case "instruct":
			case "aside":
				return neverWritten(command);
		}
	}

	private toolUseIdOf(callId: EntryId): string {
		const id = this.toolUses.get(callId);
		if (id === undefined) throw new Error(`${callId} is not a call's entry`);
		return id;
	}

	/**
	 * A goal request as Claude Code takes it: its own `/goal` command, a
	 * condition or `clear`, written as the person's message. It runs at the
	 * end of a turn that is running (the CLI's `/goal` waits for it, as any
	 * command does).
	 */
	private goalLine(request: GoalRequest): string {
		if (isOneOf(GOAL_PAUSES, request.kind))
			throw new Error(`Claude Code's /goal takes no ${request.kind}`);
		return userLine(personsLine(goalLine(request)), this.writer.running);
	}

	/**
	 * The control request that carries an MCP request: the SDK's
	 * `mcpServerStatus()`, `reconnectMcpServer(name)` and
	 * `toggleMcpServer(name, enabled)`.
	 */
	private mcpRequest(request: McpRequest): McpControl {
		if (request.action === "refresh") return { subtype: "mcp_status" };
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
		return this.writer.step(undefined, () => {
			switch (which) {
				case "model":
					this.writer.write(
						this.controlRequest({ subtype: "set_model", model: id }),
					);
					return;
				case "mode":
					this.writer.write(
						this.controlRequest({ subtype: "set_permission_mode", mode: id }),
					);
					return;
				case "effort":
					this.writer.write(userLine(personsLine(effortCommand(id)), false));
					return;
			}
		});
	}

	rewind(message: EntryId): RewindPlan {
		this.writer.refuseIfSpent();
		const { sessionId, canRewind } = this.writer.current.session;
		if (!canRewind || sessionId === undefined) {
			throw new Error(
				`${this.writer.program} cannot take back a turn: resuming at a message needs ${RESUMES_AT_A_MESSAGE.join(".")} or later`,
			);
		}
		this.writer.refuseUnlessRewindable(message);
		const cut = this.cutBefore.get(message);
		if (cut === undefined) {
			throw new Error(
				`${message} has no place in the session DevHub knows of, so its turn cannot be taken back`,
			);
		}
		return {
			kind: "restart",
			session: cut === null ? [] : cutArgs(sessionId, cut),
			mark: [rewindMark(message, cut === null)],
		};
	}

	resumeSession(sessionId: SessionId, history: readonly string[]): RewindPlan {
		this.writer.refuseIfSpent();
		this.writer.refuseUnlessIdle("go on with another session");
		return {
			kind: "restart",
			session: resumeArgs("claude", sessionId),
			mark: [resumeMark(sessionId), ...history],
		};
	}

	restart(): RewindPlan & { readonly kind: "restart" } {
		this.writer.refuseIfSpent();
		const { sessionId } = this.writer.current.session;
		return {
			kind: "restart",
			session: sessionId === undefined ? [] : resumeArgs("claude", sessionId),
			mark: [RESTART_MARK],
		};
	}

	sent(line: string, at?: number): AdapterStep {
		return this.writer.step(at, () => {
			const sent = decodeSent(line);
			switch (sent.type) {
				case "user": {
					this.sends.wrote(sent);
					if (turnOf(this.writer.current.state) === "none") this.turn(false);
					return;
				}
				case "control_request":
					this.cli.ours.set(sent.controlId, sent.request);
					// The mark only on a turn open: an interrupt written while
					// none is open stops nothing, and the next turn is not it.
					if (
						sent.request.subtype === "interrupt" &&
						this.writer.current.turnOpen
					)
						this.cli.interrupting = true;
					if (isMcpControl(sent.request))
						this.mcp.asked(
							sent.request.subtype === "mcp_status" ? "list" : "change",
						);
					return;
				case "control_response": {
					this.cli.answered.add(sent.controlId);
					// None: cancelled by the CLI before the answer reached it.
					const about = this.cli.open.close(requestId(sent.controlId));
					if (sent.answer === "deny" && about !== undefined)
						this.writer.callRefused(about, personsDenial(sent.message));
					return;
				}
				case "control_refusal":
					return;
			}
		});
	}

	received(line: string, at?: number): AdapterStep {
		return this.writer.step(at, () => {
			const ending = overOf(line);
			if (ending !== undefined) return this.takeEnded(ending);
			// A line the CLI printed never stops the conversation (why:
			// `../protocolAdapter.ts`). Only the CLI going away, or the link to it, ends
			// a turn (`AgentConversation`).
			let decoded: ClaudeLine | JournalMark | undefined;
			try {
				decoded =
					markOf(line) ??
					decodeReceived(line, this.writer.current.session.agentVersion);
			} catch (error: unknown) {
				this.odd.oddity(line, error);
				decoded = fallbackLine(line);
			}
			if (decoded?.type === "assistant" && decoded.timestamp !== undefined)
				this.writer.lineAt = decoded.timestamp;
			try {
				if (decoded !== undefined) this.take(decoded);
			} catch (error: unknown) {
				this.odd.oddity(line, error);
			}
			try {
				this.background.report();
				this.background.reportForeground();
			} catch (error: unknown) {
				this.odd.oddity(line, error);
			}
		});
	}

	// -------------------------------------------------------------------------

	private mcpState(): McpState {
		return this.mcp.state(
			() => [...this.cli.ours.values()].flatMap(mcpWorking),
			this.pluginErrors,
		);
	}

	/**
	 * An `/effort` waits for the turn running, as any command does: it is behind
	 * that turn until it is the next in line (`ClaudeSentMessages.effortAsked`).
	 */
	private asked(): readonly SessionAsk[] {
		const requested = new Set(
			[...this.cli.ours.values()].map((request) => request.subtype),
		);
		const asked: SessionAsk[] = [];
		if (this.cli.interrupting || requested.has("interrupt"))
			asked.push({ control: "stop" });
		if (requested.has("set_model")) asked.push({ control: "model" });
		const effort = this.sends.effortAsked();
		if (effort !== undefined)
			asked.push(
				effort.waits
					? { control: "effort", afterTurn: effort.value }
					: { control: "effort" },
			);
		if (requested.has("set_permission_mode")) asked.push({ control: "mode" });
		return asked;
	}

	/** `DrawnMessages.retract`, out of the conversation's size too. */
	private retract(uuids: readonly string[]): readonly TranscriptEntry[] {
		const { gone, messages } = this.drawn.retract(uuids);
		this.usage.takenBack(messages);
		return gone;
	}

	private controlRequest(request: ClaudeControl): string {
		const id = `${this.bootId}:${this.nextRequest}`;
		this.nextRequest += 1;
		return JSON.stringify({ type: "control_request", request_id: id, request });
	}

	private answerLine(requestId: RequestId, answer: RequestAnswer): string {
		return JSON.stringify({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: requestId,
				response: this.cli.open.answer(requestId, answer).reply,
			},
		});
	}

	/**
	 * A call of an unknown tool, so that the result has somewhere to go. Running
	 * until the result, which follows at once, says how it ended.
	 */
	private orphanCall(id: EntryId, toolUseId: string, path: Place): ToolEntry {
		this.odd.skipped(
			"tool_result for a call never made",
			`${path}.tool_use_id ${toolUseId} names no call DevHub saw`,
		);
		const entry = toolEntry({
			id,
			parentId: null,
			tool: UNKNOWN_CALL,
			title: { target: UNKNOWN_CALL },
			input: {},
			status: "running",
		});
		this.writer.emit({ kind: "entry", entry });
		return entry;
	}

	/**
	 * The call a message's `parent_tool_use_id` names: the one that started the
	 * subagent the message is from.
	 *
	 * A subagent woken again can name a call this transcript never drew: how, and
	 * where it is drawn then, is in `docs/agent-gui.md`.
	 */
	private parentOf(parent: string | null): EntryId | null {
		if (parent === null) return null;
		const id = toolEntryId(parent);
		if (this.writer.tool(id) === undefined) {
			this.writer.emit({
				kind: "entry",
				entry: toolEntry({
					id,
					parentId: null,
					tool: AGENT_TOOL,
					title: claudeToolTitle(AGENT_TOOL, { description: EARLIER_SUBAGENT }),
					input: {},
					status: "succeeded",
					spawns: {
						label: EARLIER_SUBAGENT,
						prompt: "",
						model: undefined,
						state: "unknown",
						takesMessages: false,
					},
				}),
			});
		}
		return id;
	}

	private setSession(patch: Partial<SessionFacts>): void {
		this.writer.session({ ...this.writer.current.session, ...patch });
	}

	private abilities(
		mode: string | undefined,
	): Pick<SessionFacts, "mode" | "commands" | "goals" | "aside"> {
		return {
			mode: modeOf(mode ?? this.writer.current.session.mode.current),
			commands: this.commands(),
			goals: this.goalControls(),
			aside: { way: "fork", tools: "none" },
		};
	}

	private goalControls(): GoalControls | undefined {
		return this.listed().some((command) => command.name === GOAL_COMMAND)
			? { by: "cli", pause: false, budget: false }
			: undefined;
	}

	private listed(): readonly SlashCommand[] {
		const described = new Set(this.described.map((command) => command.name));
		return [
			...this.described,
			...this.announced
				.filter((name) => !described.has(name))
				.map((name) => ({ name, description: "", argumentHint: undefined })),
		]
			.filter((command) => !TUI_ONLY.has(command.name))
			.map((command) => ({
				...command,
				trigger: "/",
				route: "message",
				...(BUILT_IN.has(command.name) ? { firstOnly: true } : {}),
			}));
	}

	private commands(): readonly SlashCommand[] {
		const listed = this.listed();
		const names = new Set<string>(listed.map((command) => command.name));
		return sessionCommands(
			listed,
			[...WHERE_LISTED.filter((name) => names.has(name)), ...ALWAYS],
			this.goalControls(),
		);
	}

	/**
	 * Every way a session names its model — `system/init` on a fresh start, a
	 * resume, a rewind; a `set_model` the CLI agreed to — comes here, so they all
	 * read the same (docs/agent-gui.md, "The model the session reports").
	 *
	 * The effort is the one last said or set (`named`), else the `--effort` its
	 * process was started with, which DevHub always names
	 * (`model/cliDefaults.ts`).
	 */
	private settingsOf(
		reported: string | undefined,
		named: string | undefined,
	): Pick<SessionFacts, "model" | "effort"> {
		const effort = named ?? this.started.effort;
		const models = this.models ?? [];
		const listed =
			reported === undefined ? undefined : listedAs(models, reported);
		const model =
			listed ??
			(reported?.endsWith(LONG_CONTEXT)
				? listedAs(models, reported.slice(0, -LONG_CONTEXT.length))
				: undefined);
		return modelSettings(
			this.writer.program,
			{
				inUse: reported,
				choice: listed?.id,
				choices: this.models?.map((each) =>
					modelChoice(each.id, each.resolved, each.label),
				),
			},
			{
				current:
					effort !== undefined && model?.efforts?.includes(effort)
						? effort
						: undefined,
				choices:
					model === undefined
						? undefined
						: (model.efforts ?? []).map((level) => ({
								id: level,
								label: level,
							})),
			},
		);
	}

	/**
	 * Unless it is the model shown already: the same model named another way (an
	 * alias, its `[1m]` context window, a dated id) keeps the choice it reads as.
	 */
	private showModel(model: string): void {
		const { current, choices } = this.writer.current.session.model;
		const shown =
			choices.find((choice) => choice.id === current)?.resolved ?? current;
		if (shown !== undefined && sameModel(shown, model)) return;
		this.setSession(
			this.settingsOf(model, this.writer.current.session.effort.current),
		);
	}

	private becomeReady(): void {
		const { state } = this.writer.current;
		if (state.kind === "connecting" || turnOf(state) === "rewinding")
			this.turn(false);
	}

	/**
	 * The new CLI is greeted as the first was: a reply, so a replay does not greet
	 * it twice.
	 */
	private takeRewind(message: EntryId): void {
		this.writer.programReplaced("rewind", () => this.newCli());
		// The mark is the host's, and the new CLI is up whatever it says: one
		// for a message no longer here rewinds nothing, and the rest of the
		// restart — the greeting above all — still happens.
		const target = this.writer.entry(message);
		if (target === undefined || !isTold(target)) {
			this.odd.skipped(
				"rewind to a message not in the conversation",
				`${message}, which is not a message the person sent here`,
			);
		} else {
			this.writer.emit({ kind: "rewound", from: message });
		}
		const cut = this.cutBefore.get(message);
		this.lastUuid = cut ?? undefined;
		const kept = new Set(this.writer.current.entries.map((each) => each.id));
		for (const id of [...this.cutBefore.keys()]) {
			if (!kept.has(id)) this.cutBefore.delete(id);
		}
		this.initializeAgain();
	}

	private newCli(): void {
		this.background.gone();
		this.cli = newCliScope(this.writer);
		this.sends.cliReplaced();
		this.drawn.cliReplaced();
		this.launch += 1;
	}

	/**
	 * A CLI started again on this session (a rewind, Restart session) keeps its
	 * model, the transcript's, but not an effort set with `/effort`, which `-p`
	 * applies to that process only.
	 */
	private forgetEffort(): void {
		this.setSession(
			this.settingsOf(this.writer.current.session.model.current, undefined),
		);
	}

	private takeResume(sessionId: SessionId): void {
		this.writer.programReplaced("resume", () => this.newCli());
		this.writer.sessionSwitched(sessionId);
		// The CLI started on the other session takes that session's model,
		// read from its history below (`takeAssistant`) until it names it,
		// and resolves its effort afresh: neither is the session it left.
		this.setSession(this.settingsOf(undefined, undefined));
		this.lastUuid = undefined;
		this.cutBefore.clear();
		this.drawn.forget();
		this.background.forget();
		this.writer.write(this.controlRequest({ subtype: "initialize" }));
	}

	private initializeAgain(): void {
		this.forgetEffort();
		this.writer.write(this.controlRequest({ subtype: "initialize" }));
	}

	private takeRestart(): void {
		this.writer.programReplaced("restart", () => this.newCli());
		this.initializeAgain();
	}

	private takeEnded(ending: HostEnding): void {
		this.writer.programEnded(ending, () => this.newCli());
		this.forgetEffort();
	}

	/** Where a resume would now cut the session: after this top-level message. */
	private placed(uuid: string | undefined, parentId: EntryId | null): void {
		if (parentId === null && uuid !== undefined) this.lastUuid = uuid;
	}

	/**
	 * The CLI said a line of a turn at the top level, taken (past every
	 * refusal of the line): a turn runs, and this process has it open. Not
	 * for a line under a call (a subagent's), nor for words only written.
	 */
	private liveTurn(): void {
		this.turn(true);
		this.background.settle();
		this.writer.turnOpen(true);
	}

	private turn(runs: boolean): void {
		const { state } = this.writer.current;
		if (state.kind === "broken") return;
		const turn = this.writer.underWay(runs);
		if (turnOf(state) !== turn) {
			if (turn === "running") {
				// A turn starts: what the last one was refused for is over.
				this.unrefused();
			}
			// Before the state: a turn that ends with something still to be told
			// is at no moment an Agent at rest.
			else this.background.report(true);
		}
		this.writer.turnNow(runs);
	}

	private unrefused(): void {
		this.cli.refusedFor = undefined;
		this.cli.rejected = undefined;
	}

	private setCompacting(compacting: boolean): void {
		if (compacting) this.liveTurn();
		this.writer.compacting(compacting);
	}

	private versionName(): string {
		return (
			this.writer.current.session.agentVersion ?? "(version not yet known)"
		);
	}

	private take(line: ClaudeLine | JournalMark): void {
		switch (line.type) {
			case "control_response":
				return this.takeControlResponse(line);
			case "can_use_tool":
				return this.takePermission(line);
			case "elicitation":
				return this.cli.open.asked(
					{
						id: requestId(line.controlId),
						entryId: undefined,
						subject: elicitationSubject(line.elicitation),
						choices: elicitationChoices(line.elicitation),
					},
					elicitationAnswer(line.elicitation, line.controlId),
					undefined,
				);
			case "control_request_unserved":
				this.writer.write(
					JSON.stringify({
						type: "control_response",
						response: {
							subtype: "error",
							request_id: line.controlId,
							error: unservedWords(line.subtype),
						},
					}),
				);
				return this.writer.unserved(line.subtype, line.raw);
			case "control_cancel_request":
				this.cli.open.close(requestId(line.controlId));
				return;
			case "init":
				this.announced = line.slashCommands;
				this.cli.onKey = line.onKey ?? false;
				this.modelPicked = false;
				// Another session's goal is not this one's.
				if (line.sessionId !== this.writer.current.session.sessionId)
					this.writer.goalGone();
				// Nor are the side questions of one left (`/clear`).
				if (
					this.writer.current.session.sessionId !== undefined &&
					line.sessionId !== this.writer.current.session.sessionId
				)
					this.writer.emit({ kind: "asides", asides: [] });
				this.setSession({
					agentVersion: line.version,
					canRewind: atLeast(line.version, RESUMES_AT_A_MESSAGE),
					sessionId: line.sessionId,
					cwd: line.cwd,
					...this.settingsOf(
						line.model,
						line.effort ?? this.writer.current.session.effort.current,
					),
					...this.abilities(line.permissionMode),
				});
				if (SCHEDULE_TOOLS.some((tool) => line.tools.includes(tool)))
					this.writer.noticeOnce(
						"own-schedules",
						"warning",
						NOTICE_WORDS.ownSchedulesOn(AGENT),
						`claude still offers ${SCHEDULE_TOOLS.join(" or ")}, which DevHub starts it without; what it schedules fires only while its process runs`,
						undefined,
					);
				// `system/init` does not say where a server is configured;
				// what `mcp_status` said of it stands.
				if (line.mcpServers !== undefined) {
					const servers = line.mcpServers;
					this.mcp.told((before) =>
						servers.map((server) => ({
							...server,
							scope:
								server.scope ??
								before.find((each) => each.name === server.name)?.scope,
						})),
					);
				}
				this.pluginErrors = line.pluginErrors;
				return this.becomeReady();
			case "stream":
				return this.takeStream(line);
			case "assistant":
				return this.takeAssistant(line, "live");
			case "user":
				return this.takeUser(line, "live");
			case "devhub_restart":
				return this.takeRestart();
			case "devhub_resume":
				return this.takeResume(line.session);
			case "devhub_rewind":
				return this.takeRewind(line.from);
			// OpenCode's alone.
			case "devhub_forked":
			case "devhub_fork_failed":
				return this.odd.skipped(
					`${line.type} in a Claude journal`,
					"only OpenCode's sessions are cut that way",
				);
			// The resumed session's past: the same messages, drawn the same way,
			// except that they are not a turn running now.
			case "history":
				return line.message.type === "assistant"
					? this.takeAssistant(line.message, "history")
					: this.takeUser(line.message, "history");
			case "result":
				return this.takeResult(line);
			case "api_retry":
				return this.writer.notice(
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
				return this.writer.notice(
					"warning",
					switchWords(line),
					switchSentence(line),
					line.raw,
					{ folded },
				);
			}
			case "compact_boundary":
				this.setCompacting(false);
				this.compactions += 1;
				this.usage.compacted();
				return this.writer.emit({
					kind: "entry",
					entry: {
						kind: "compaction",
						id: entryId(`compaction:${this.compactions}`),
						parentId: null,
						trigger: line.trigger,
						preTokens: line.preTokens,
						postTokens: line.postTokens,
					},
				});
			case "status":
				if (line.permissionMode !== undefined) {
					this.setSession({
						mode: modeOf(line.permissionMode),
					});
				}
				if (line.compacting !== undefined) this.setCompacting(line.compacting);
				if (line.compactFailure !== undefined) {
					this.writer.notice(
						"error",
						NOTICE_WORDS.compactFailed(line.compactFailure),
						`${this.writer.program} failed to compact: ${line.compactFailure}`,
					);
				}
				return;
			case "permission_denied":
				return this.takeDenial(line);
			case "said":
				return this.writer.notice(line.level, line.words, line.detail);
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
				this.background.ended(line);
				return this.background.news(line);
			case "background_tasks":
				return this.background.listed(line.tasks);
			case "session_state":
				return this.background.rested(line.idle);
			case "rate_limit":
				return this.takeRateLimit(line);
			case "goal":
				if (!sameJson(line.goal, this.writer.current.goal))
					this.writer.emit({ kind: "goal", goal: line.goal });
				return;
			case "unused":
				return;
			case "reported":
				return this.writer.undrawn(line.subtype, line.raw);
			case "unknown":
				return this.odd.unknown(line.key, line.raw);
		}
	}

	private takeControlResponse(
		line: Extract<ClaudeLine, { type: "control_response" }>,
	): void {
		const request = this.cli.ours.get(line.controlId);
		if (request === undefined && this.cli.answered.has(line.controlId)) return;
		// Nothing waits on it.
		if (request === undefined) {
			return this.odd.skipped(
				"control_response for an unknown request",
				`request ${line.controlId} is not one DevHub made, or it was answered already`,
			);
		}
		this.cli.ours.delete(line.controlId);
		const { subtype } = request;
		if (!line.outcome.ok && isMcpControl(request)) {
			// Said in the panel, where the request was made.
			const server =
				request.subtype === "mcp_status" ? "" : ` (${request.serverName})`;
			return this.mcp.refused(
				request.subtype === "mcp_status" ? "list" : "change",
				`${MCP_ACTION_NAMES[request.subtype]}${server}に失敗しました: ${line.outcome.error}`,
			);
		}
		if (!line.outcome.ok) {
			// Without the handshake there is no conversation to have; any other
			// refusal is one request that did not happen, said where it happened.
			if (subtype === "initialize") {
				return this.writer.breaks(
					"refused",
					`claude refused the handshake: ${line.outcome.error}`,
				);
			}
			// The turn goes on: how it ends is its own.
			if (subtype === "interrupt") this.cli.interrupting = false;
			return this.writer.notice(
				"error",
				NOTICE_WORDS.operationRefused(AGENT, line.outcome.error),
				`${this.writer.program} refused ${subtype}: ${line.outcome.error}`,
			);
		}
		switch (subtype) {
			case "initialize": {
				const facts = decodeInitialize(
					line.outcome.payload,
					this.writer.current.session.agentVersion,
				);
				this.described = facts.commands;
				this.models = facts.models;
				this.setSession({
					...this.settingsOf(
						this.writer.current.session.model.current ?? this.started.model,
						this.writer.current.session.effort.current,
					),
					// The CLI's own word first: one started again is on its
					// `--permission-mode` again, not a mode chosen of the process
					// before it.
					...this.abilities(facts.currentMode),
				});
				this.askMcpStatus();
				return this.becomeReady();
			}
			case "mcp_status":
				return this.mcp.listed(
					decodeMcpStatus(
						line.outcome.payload,
						this.writer.current.session.agentVersion,
					),
				);
			case "mcp_reconnect":
			case "mcp_toggle":
				return this.askMcpStatus();
			case "set_model":
				this.modelPicked = true;
				return this.setSession(
					this.settingsOf(
						request.model as string,
						this.writer.current.session.effort.current,
					),
				);
			case "set_permission_mode":
				return this.setSession({
					mode: modeOf(request.mode as string),
				});
			case "background_tasks":
				// Named a call, the CLI says whether it found its task: one that
				// ended as it was asked has nothing to move, and says so quietly.
				if (
					typeof request.tool_use_id === "string" &&
					line.outcome.payload?.backgrounded === false
				) {
					return this.writer.notice(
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
		const entryId =
			about !== undefined && this.writer.tool(about) !== undefined
				? about
				: undefined;
		this.cli.open.asked(
			{
				id: requestId(line.controlId),
				entryId,
				subject:
					line.questions !== undefined
						? { kind: "question", questions: line.questions }
						: toolRequestSubject(line.toolName, line.input, line.reason),
				choices: permissionChoices(line),
			},
			permissionReply(line),
			entryId,
		);
	}

	private takeStream(line: Extract<ClaudeLine, { type: "stream" }>): void {
		this.writer.used(this.requests.streamed(line.parent, line.event));
		const parentId = this.parentOf(line.parent);
		// The model is answering at the top level, so a turn is under way — one
		// the CLI can start by itself, with no message of DevHub's to echo,
		// when a background subagent finishes.
		if (line.event.kind === "message_start" && parentId === null)
			this.liveTurn();
		this.drawn.stream(parentId, line.event);
	}

	private takeAssistant(
		line: Extract<ClaudeLine, { type: "assistant" }>,
		when: ReadWhen,
	): void {
		// Taken back or not, it was asked for. The past a session is handed was
		// counted when it was asked.
		if (when === "live")
			this.writer.used(
				this.requests.answered(
					line,
					this.writer.current.session.sessionId,
					this.writer.lineAt,
				),
			);
		if (this.drawn.isMessageRetracted(line.messageId)) return;
		const parentId = this.parentOf(line.parent);
		this.placed(line.uuid, parentId);
		// What the CLI writes itself is no model's.
		const model = line.model === SYNTHETIC_MODEL ? undefined : line.model;
		if (ofLiveTurn(parentId, when)) {
			this.liveTurn();
			// The model answered: what the turn was refused for before, it got
			// past (Extra usage took over from a window that is full).
			if (line.error === undefined && line.model !== SYNTHETIC_MODEL)
				this.unrefused();
			// The CLI can move the turn to another model as it runs (a refusal,
			// an overloaded model): what answered is the model now, even when
			// no notice of the switch came first.
			if (model !== undefined && !this.modelPicked) this.showModel(model);
		}
		if (parentId === null && when === "history" && model !== undefined) {
			// Until the CLI names it on its first turn, a resumed session's model is its
			// last top-level message's.
			this.setSession(
				this.settingsOf(line.model, this.writer.current.session.effort.current),
			);
		}
		if (parentId === null) this.usage.answered(line);
		for (const block of line.content) {
			if (block.kind !== "tool_use") continue;
			const callId = toolEntryId(block.id);
			this.toolUses.set(callId, block.id);
			if (line.timestamp !== undefined)
				this.writer.callMade(callId, line.timestamp);
		}
		this.drawn.complete(line, parentId, when);
		// A subagent refused is its call's failure: the turn goes on.
		const ofTurn = ofLiveTurn(parentId, when);
		const refusal =
			line.error === undefined
				? ""
				: textsOf(line.content)
						.map((text) => text.trim())
						.filter((text) => text.length > 0)
						.join(" ");
		if (
			line.error !== undefined &&
			this.writer.signInRefused(line.error === SIGNED_OUT, refusal)
		) {
			// The one API error no turn can get past: the turn's end, which
			// comes next, stops the conversation for it, and says there what
			// stands in the transcript above.
			if (ofTurn) this.cli.refusedFor = "sign-in";
		} else if (line.error !== undefined) {
			const credit = creditRefusal(line.error, refusal);
			if (ofTurn) {
				if (credit) this.cli.refusedFor = "credit";
				else if (line.error === RATE_LIMITED) this.cli.refusedFor ??= "limit";
			}
			this.writer.notice(
				"error",
				credit
					? NOTICE_WORDS.creditExhausted()
					: NOTICE_WORDS.apiRefused(refusal),
				`the API refused the request: ${line.error}: ${refusal}`,
			);
		}
	}

	private takeUser(
		line: Extract<ClaudeLine, { type: "user" }>,
		when: ReadWhen,
	): void {
		const parentId = this.parentOf(line.parent);
		// The same message printed again live (one uuid twice): it is in the
		// conversation already, and takes nothing more — refused before any
		// bookkeeping moves, so the line is skipped whole (`oddity`).
		if (
			when === "live" &&
			line.uuid !== undefined &&
			this.writer.entry(userEntry(line.uuid)) !== undefined
		)
			throw new TranscriptInvariantError(
				`message user:${line.uuid} was printed again, live: it is in the conversation already`,
			);
		const texts: string[] = [];
		const images: ImageRef[] = [];
		let taken: UnansweredMessage | undefined;
		if (ofLiveTurn(parentId, when)) {
			taken = this.sends.echoed(line);
			// Nobody typed them here, so they are not drawn as anybody's; the line
			// itself is in the log alone.
			if (line.replay && taken === undefined && readsAsTyped(line)) {
				this.writer.notice(
					"warning",
					NOTICE_WORDS.unsentEcho(AGENT),
					`${this.writer.program} echoed a user message (uuid ${line.uuid ?? "none"}) as typed by a person that DevHub did not write (waiting: ${this.sends.untaken()}): not drawn`,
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
			this.placed(line.uuid, parentId);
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
						parentId,
						block.ran === true,
						taken,
					);
				case "command_output":
					return this.takeCommandOutput(line.uuid, block, parentId);
				case "teammate_message":
					return this.background.teammateSaid(block);
				case "task_notification":
					return this.background.news(block.event);
				case "tool_result":
					return this.takeToolResult(
						block,
						line.toolResult,
						USER_CONTENT.item(position),
						when,
					);
				case "unused":
					return;
				case "unknown":
					return this.odd.unknown(block.key, block.raw);
			}
		});
		// A subagent's first user message is the prompt it was given, which the
		// Task call that started it already carries (`spawns.prompt`).
		if (
			parentId !== null ||
			taken?.taken ||
			(texts.length === 0 && images.length === 0 && taken === undefined)
		)
			return;
		// Of the past, whom DevHub wrote it for is said by the uuid it gave it
		// (`originUuid`), which the session file keeps: nothing DevHub wrote
		// this time is waiting to be matched with it.
		const origin = userOrigin(
			taken?.message.origin ??
				(when === "history" ? uuidOrigin(line.uuid) : undefined),
			when === "history",
		);
		const send = taken?.message.id;
		this.users += 1;
		const id = userEntry(line.uuid ?? `#${this.users}`);
		if (line.uuid !== undefined) this.cutBefore.set(id, before ?? null);
		this.writer.emit({
			kind: "entry",
			entry: {
				kind: "user",
				id,
				parentId: null,
				text: taken?.message.text ?? texts.join("\n"),
				images:
					images.length === 0 ? (taken?.message.images ?? images) : images,
				origin,
				rewindable: line.uuid !== undefined,
				...(send === undefined ? {} : { send }),
			},
		});
		// A message DevHub did not send was never sending, and the model's answer to
		// it starts whatever turn it starts.
		if (taken !== undefined) {
			this.sends.passOver(taken);
			this.sends.took(taken);
			this.liveTurn();
		}
	}

	/** The next command's entry: named by its message, or by its place among the commands. */
	private commandEntry(uuid: string | undefined): EntryId {
		this.commandCount += 1;
		return entryId(`command:${uuid ?? `#${this.commandCount}`}`);
	}

	/**
	 * A command the CLI ran itself. One DevHub sent (a slash command typed in the
	 * composer, a template's, a prompt of the person's own) comes back in this
	 * form when the model runs it (measured: `<command-message>` and
	 * `<command-name>`, on 2.1.336) and is taken as sent then: the oldest message
	 * waiting that invokes the command it names (`/hello`, `!` for the shell). A
	 * command named that nothing waiting invokes, while commands do wait, is said
	 * and taken as none of them.
	 */
	private takeCommand(
		uuid: string | undefined,
		line: string,
		when: ReadWhen,
		parentId: EntryId | null,
		ran: boolean,
		identified: UnansweredMessage | undefined,
	): void {
		if (parentId !== null) return;
		let took: UnansweredMessage | undefined;
		let mismatch: string | undefined;
		// Drawn, and taken by none until its result names it as written
		// (`ClaudeSentMessages.ran`).
		if (when === "live" && !ran) {
			const found =
				identified === undefined
					? this.sends.commandNamed(line)
					: { taken: identified, mismatch: undefined };
			took = found.taken;
			mismatch = found.mismatch;
		}
		const id = this.commandEntry(uuid);
		this.writer.emit({
			kind: "entry",
			entry: {
				kind: "command",
				id,
				parentId: null,
				line,
				output: undefined,
				failed: false,
				...(took === undefined ? {} : { send: took.message.id }),
			},
		});
		if (ran && when === "live") this.sends.ran(id);
		// Once the entry says which message it was.
		if (took !== undefined) {
			this.sends.took(took);
			this.liveTurn();
		}
		if (took !== undefined) this.sends.sayWhyRan(took.message);
		if (mismatch !== undefined) {
			this.writer.notice("error", NOTICE_WORDS.commandUnsent(AGENT), mismatch);
		}
	}

	/** What a command printed: on the command it follows, or alone when none said what ran. */
	private takeCommandOutput(
		uuid: string | undefined,
		block: Extract<UserBlock, { kind: "command_output" }>,
		parentId: EntryId | null,
	): void {
		if (parentId !== null) return;
		const last = this.writer.current.entries.at(-1);
		if (last?.kind === "command" && last.output === undefined) {
			return this.writer.emit({
				kind: "entry",
				entry: { ...last, output: block.output, failed: block.failed },
			});
		}
		this.writer.emit({
			kind: "entry",
			entry: {
				kind: "command",
				id: this.commandEntry(uuid),
				parentId: null,
				line: undefined,
				output: block.output,
				failed: block.failed,
			},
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
		path: Place,
		when: ReadWhen,
	): void {
		const id = toolEntryId(block.toolUseId);
		if (this.drawn.isRetracted(id)) return;
		// The call was in a stream DevHub did not follow (a subagent's, a
		// background task's), or the session lost it.
		const tool =
			this.writer.tool(id) ?? this.orphanCall(id, block.toolUseId, path);
		for (const part of block.parts) {
			if (part.kind === "unknown") this.odd.unknown(part.key, part.raw);
		}
		const { launchedTask } = result;
		const status = !block.isError
			? "succeeded"
			: this.cli.interrupting
				? "interrupted"
				: "failed";
		if (tool.spawns !== undefined && launchedTask !== undefined)
			this.background.bind(launchedTask, id);
		if (result.backgroundTask !== undefined)
			this.background.bind(result.backgroundTask, id);
		if (tool.spawns !== undefined && result.teammate !== undefined)
			this.background.spawnedTeammate(result.teammate, id);
		const started = launchedTask !== undefined || result.teammate !== undefined;
		const asksQuestions =
			tool.tool === ASK_USER_QUESTION && status === "succeeded";
		if (asksQuestions && result.answered === undefined)
			this.odd.skipped(
				"AskUserQuestion result without answers",
				`${path}: the answers are not in user.tool_use_result.answers`,
			);
		const asked =
			asksQuestions && result.answered !== undefined
				? askedOf(result.answered)
				: undefined;
		// The CLI that made a call read back from a session file has ended.
		const entry: ToolEntry = {
			...tool,
			status,
			output: claudeToolOutput(tool, block, result),
			asked: asked ?? tool.asked,
			change:
				result.patch === undefined
					? tool.change
					: changeOf(tool.tool, tool.input as JsonObject, result.patch),
			// A command that went on in the background — asked to, or moved
			// there when it outran its timeout — runs on from here, until
			// news of its task says how it ended.
			background:
				result.backgroundTask === undefined || tool.background !== undefined
					? tool.background
					: {
							state: "running",
							summary: undefined,
						},
			spawns:
				tool.spawns === undefined || started
					? tool.spawns
					: {
							...tool.spawns,
							state: status,
						},
		};
		this.writer.emit({
			kind: "entry",
			entry: when === "history" ? withWorkEnded(entry) : entry,
		});
		// The person's answer is their message, as well as the call's record.
		if (asked !== undefined) {
			this.writer.emit({
				kind: "entry",
				entry: {
					kind: "answer",
					id: entryId(`answer:${block.toolUseId}`),
					parentId: tool.parentId,
					answers: asked.map((each) => each.answer),
				},
			});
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
		const refused =
			line.status === "rejected" ? { resetsAt: line.resetsAt } : undefined;
		if (this.writer.limits(line.windows, refused)) return;
		if (refused !== undefined) this.cli.rejected = refused;
	}

	/**
	 * The CLI says that an `/effort` took only in words, so the command's end is
	 * the word taken for it.
	 */
	private takeEffort(said: string): void {
		const effort = effortOf(said);
		if (effort === undefined) return;
		this.setSession({
			effort: {
				...this.writer.current.session.effort,
				current: effort,
			},
		});
	}

	/**
	 * What stopped the turn that ends as `outcome`. A usage limit (one of the
	 * plan's: on an API key it is none, `onPlan`): the model's answer was the API's limit error, or the turn failed after the CLI was
	 * refused by a limit; a turn the person stopped was stopped by them. No
	 * credit comes before a limit: no reset ends it.
	 */
	private turnStopped(outcome: TurnOutcome): TurnStopped | undefined {
		if (outcome !== "completed" && this.cli.refusedFor === "credit")
			return { kind: "credit" };
		return outcome !== "interrupted" &&
			(this.cli.refusedFor === "limit" ||
				(outcome === "failed" && this.cli.rejected !== undefined))
			? { kind: "limit", resetsAt: this.cli.rejected?.resetsAt }
			: undefined;
	}

	private takeResult(line: Extract<ClaudeLine, { type: "result" }>): void {
		// A second result for a turn that has ended, with nothing written since
		// that it could answer: the turn it ends is over already.
		const { state } = this.writer.current;
		if (
			turnOf(state) === "none" &&
			!this.sends.waiting &&
			this.writer.current.entries.at(-1)?.kind === "turn-end"
		) {
			// Nothing of a turn is open after it either.
			this.writer.turnOpen(false);
			return this.odd.skipped(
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
		this.writer.turnOpen(false);
		const stopped = this.turnStopped(outcome);
		const { answered, problem } = this.sends.answeredBy(line);
		const usage = this.usage.ofTurn(line);
		this.turns += 1;
		const end = entryId(`turn:${this.turns}`);
		// The marks of the turn ended go with it, whatever the transcript
		// takes of its end: the CLI ended it. What it answered leaves
		// `sends` only once its end is in the transcript, so the
		// adapter and the account never disagree over a message.
		try {
			for (const each of answered)
				if (!each.taken) this.sends.drawUnechoed(each.message, line);
			this.writer.turnEnd({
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
				stopped,
				signedOut: this.cli.refusedFor === "sign-in",
				when: "live",
				answers: answered.map((each) => each.message.id),
			});
			this.sends.answered(answered);
			if (!line.isError)
				for (const each of answered) this.takeEffort(each.message.text);
			this.writer.usage(usage);
		} finally {
			this.unrefused();
			this.cli.interrupting = false;
			this.sends.turnEnded();
			this.turn(false);
		}
		if (problem !== undefined) {
			this.writer.notice("error", NOTICE_WORDS.turnEndOdd(AGENT), problem);
		}
		// Every result measured says how many turns it asked the model for:
		// one that does not is unseen, said, and no command is guessed at.
		if (line.modelTurns === undefined) {
			// With `local_command` the end is told by its name all the same.
			const said =
				line.localCommand === undefined
					? `${this.writer.program} ended a turn without saying num_turns: DevHub cannot tell a local command's end from the model's, and answers no command by it`
					: `${this.writer.program} ended a turn without saying num_turns: it names the local command /${line.localCommand}, answered by that name alone`;
			console.warn(`[devhub] ${said}`);
			// Whether it was said is the transcript's to say.
			const id = entryId(`notice:turns-unsaid:${String(this.launch)}`);
			if (this.writer.entry(id) === undefined)
				this.writer.notice(
					"warning",
					NOTICE_WORDS.turnEndUnclear(AGENT),
					said,
					undefined,
					{ id, logged: true },
				);
		}
		this.sends.sayOverdue();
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
		this.writer.write(this.controlRequest({ subtype: "mcp_status" }));
	}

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
				: this.writer.tool(toolEntryId(line.toolUseId));
		if (call !== undefined) return this.writer.callRefused(call.id, denial);
		this.writer.notice(
			"info",
			line.toolName === undefined
				? NOTICE_WORDS.denied(line.reason ?? "")
				: NOTICE_WORDS.toolDenied(line.toolName, line.reason ?? ""),
			`${denial.summary}${denial.detail === undefined ? "" : `: ${denial.detail}`}`,
			line.raw,
			{ parentId: this.background.callOf(line.subagentId) },
		);
	}
}

function retrySentence(
	line: Extract<ClaudeLine, { type: "api_retry" }>,
): string {
	const status = line.errorStatus === undefined ? "" : ` (${line.errorStatus})`;
	const delay =
		line.retryDelayMs === undefined
			? ""
			: ` in ${timeLength(line.retryDelayMs, { language: "en" })}`;
	const attempt =
		line.attempt === undefined
			? ""
			: ` (attempt ${line.attempt}${line.maxRetries === undefined ? "" : ` of ${line.maxRetries}`})`;
	return `The API request failed${status}; retrying${delay}${attempt}`;
}

/** Whether what the CLI printed is the turn's own, as it runs: no subagent's, and not read back from its file. */
function ofLiveTurn(parentId: EntryId | null, when: ReadWhen): boolean {
	return parentId === null && when === "live";
}
