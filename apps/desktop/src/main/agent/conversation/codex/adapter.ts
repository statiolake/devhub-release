/**
 * The Codex protocol adapter: `codex app-server`'s JSON-RPC lines in,
 * `ConversationEvent`s out; DevHub's commands in, JSON-RPC lines out.
 *
 * Pure: no I/O, no process, no clock. The conversation that holds it moves
 * the lines.
 *
 * It implements the `ProtocolAdapter` seam every adapter shares
 * (`../protocolAdapter.ts`) and writes the transcript through the one
 * `TranscriptWriter` (`../transcriptWriter.ts`); what follows is what Codex
 * adds to them.
 *
 * # One path for live and replay
 *
 * The adapter learns what DevHub said only from `sent(line)`, and what the
 * server said only from `received(line)`. Replies to a request are matched to
 * it by id, so after a restart a replay can feed all of `in.log` to `sent` and
 * then all of `out` to `received`, with the same code that runs live.
 *
 * The handshake is a chain: `initialize`, then (once it is answered)
 * `initialized` and `account/read`, then `thread/start` or `thread/resume`,
 * then `model/list`. `opening()` returns only the first link; each later one
 * is a `reply` to the answer before it, and is returned only while nothing fed
 * to `sent` says it was already made. So a replay does not repeat a step, and
 * a DevHub that died between two steps finishes the handshake when it comes
 * back.
 *
 * # Failure
 *
 * Codex is read past, never stopped at. The journal is replayed through the
 * same code on every restart, so a line the adapter refused would refuse the
 * conversation for good: it could never be resumed. So:
 *
 * - A notification DevHub does not know is an information `notice` (once per
 *   method). A known one it cannot read is a warning (once per method), with
 *   the line, and is otherwise ignored.
 * - An item DevHub does not know, or cannot read, is a warning with the item:
 *   part of the conversation not drawn.
 * - A word a newer Codex adds to a set DevHub reads (a status, a kind) reads
 *   as a stated fallback, said once per place as information (`drift`).
 * - A request DevHub does not know, or cannot read, is answered with a
 *   JSON-RPC error, because leaving it unanswered would stall the turn with
 *   nothing on screen saying why.
 * - A word that contradicts what the adapter was told before (a delta for a
 *   message that never started or already ended, output for a command that
 *   is over, a reply to a request DevHub never made) is said once and
 *   ignored: Codex finishing an item after its turn ended is a race, not a
 *   different protocol.
 * - An answer DevHub cannot read is that request failing, as if Codex had
 *   answered with an error: for `thread/start` and `thread/resume`, the
 *   conversation is broken until it is restarted.
 *
 * A turn that fails ends where Codex says it failed: an `error` that will not
 * be retried (a usage limit, a refused request) ends the turn there, with
 * every call still running interrupted and every request it asked closed;
 * the `turn/completed` that follows says the same again, with its usage.
 *
 * A signed-out account or a refused handshake is not a mismatch: it is
 * `state: broken` with its own code, and the adapter reads nothing further
 * after it.
 *
 * A command DevHub's own page should never have sent (answering a request
 * that is not open, sending while broken) throws a plain `Error`: that is
 * DevHub's bug, not Codex's, and the caller's root reports it.
 */

import { emptyCounts } from "../../../../model/tokenTranscripts.js";
import { ASIDE_NOTHING_YET } from "../aside.js";
import type { JsonValue } from "../../../../model/jsonValue.js";
import { AsideThreads } from "./asideThreads.js";
import { Refusal } from "../../../../model/refusal.js";
import { CodexSession, type TurnStart } from "./session.js";
import { unservedError } from "../unserved.js";
import { CodexSentMessages, USER_MESSAGE_ID } from "./sentMessages.js";
import {
	commandCard,
	elicitationCard,
	fileChangeCard,
	permissionsCard,
	codexQuestionsCard,
	type CodexRequestCard,
} from "./requests.js";
import type { UserInput } from "./protocol/v2/UserInput.js";
import type { TurnSteerParams } from "./protocol/v2/TurnSteerParams.js";
import type { TurnInterruptParams } from "./protocol/v2/TurnInterruptParams.js";
import type { ThreadStartParams } from "./protocol/v2/ThreadStartParams.js";
import type { ThreadRevertParams } from "./protocol/v2/ThreadRevertParams.js";
import type { ThreadResumeParams } from "./protocol/v2/ThreadResumeParams.js";
import type { ThreadGoalSetParams } from "./protocol/v2/ThreadGoalSetParams.js";
import type { ThreadGoalClearParams } from "./protocol/v2/ThreadGoalClearParams.js";
import type { ThreadForkParams } from "./protocol/v2/ThreadForkParams.js";
import type { SkillsListParams } from "./protocol/v2/SkillsListParams.js";
import type { ModelListParams } from "./protocol/v2/ModelListParams.js";
import type { ListMcpServerStatusParams } from "./protocol/v2/ListMcpServerStatusParams.js";
import type { GetAccountParams } from "./protocol/v2/GetAccountParams.js";
import type { ServerRequest } from "./protocol/ServerRequest.js";
import type { ServerNotification } from "./protocol/ServerNotification.js";
import type { RequestId as RpcId } from "./protocol/RequestId.js";
import { codexInitialize, INITIALIZED } from "./initialize.js";
import type { InitializeParams } from "./protocol/InitializeParams.js";
import { modeOf, workspaceOf, type WorkspaceWrite } from "./modes.js";
import { codexMcpServer } from "./mcp.js";
import { DrawnItems } from "./drawnItems.js";
import { turnEndEntry } from "./entryIds.js";
import {
	accountResponse,
	anyObjectResponse,
	commandApproval,
	decodeLine,
	elicitation,
	errorNotification,
	fileChangeApproval,
	goalCleared,
	goalClearResponse,
	goalUpdated,
	initializeResponse,
	itemNotification,
	mcpServerStatusListResponse,
	messageTurn,
	modelListResponse,
	patchUpdated,
	permissionsApproval,
	planUpdated,
	rateLimits,
	reasoningSummaryDelta,
	reasoningTextDelta,
	requestResolved,
	rerouted,
	reviewCompleted,
	reviewStarted,
	skillsListResponse,
	summaryNotice,
	summaryPartAdded,
	textDelta,
	threadClosed,
	threadOpenedResponse,
	threadRevertResponse,
	threadStarted,
	tokenUsage,
	type CodexTokenUsage,
	turnNotification,
	userInputRequest,
	warning,
	type CodexMcpServer,
	type ThreadFacts,
	type ThreadOpened,
	type TurnErrorNotice,
	type TurnFacts,
} from "./decode.js";
import { Reader } from "./reader.js";
import type { Item } from "./items.js";
import { ChildThreads, itemEntryId } from "./childThreads.js";
import { TranscriptWriter } from "../transcriptWriter.js";
import type { TranscriptFold } from "../../../../model/transcriptFold.js";
import { markOf, RESTART_MARK, resumeMark } from "../journalMarks.js";
import {
	ProtocolMismatch,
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
import { codexBareThread, type CodexBareThread } from "./bare.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import type { GoalRequest } from "../../../../model/goal.js";
import {
	entryId,
	requestId,
	type AnswerEntry,
	type EntryId,
	type SentImage,
	type McpState,
	type RequestAnswer,
	type RequestId,
	type SentOrigin,
	type SessionAsk,
	type SessionFacts,
	type SettingName,
	type Transcript,
	isUp,
	sentOrigin,
	userOrigin,
} from "../../../../model/conversation.js";
import { AGENT_KIND_NAMES } from "../../../../model/agentProfile.js";
import type { SessionId } from "../../../../model/ids.js";
import { rewindTargets } from "../../../../model/conversationReadings.js";
import { NO_USAGE, type Usage } from "../../../../model/usage.js";
import { signInHow } from "../../../../model/providerWords.js";

/** The agent, as the transcript's sentences name it. */
const AGENT = AGENT_KIND_NAMES.codex;

export interface CodexAdapterOptions {
	/** DevHub's own version, sent as `clientInfo.version`. */
	readonly clientVersion: string;
	/** The Workspace folder the thread works in. */
	readonly cwd: string;
	/** Continue this thread (`thread/resume`) instead of starting one. */
	readonly resumeThreadId: string | undefined;
	/**
	 * Start as a fork of this thread (`thread/fork`): a new thread with the
	 * other's history, which is left as it was — Codex's equivalent of
	 * Claude's `--resume <session> --fork-session`. Once open, the fork is
	 * this conversation's own thread: a restart resumes it, never forks
	 * again. Ignored with `resumeThreadId`.
	 */
	readonly forkThreadId?: string | undefined;
	/**
	 * DevHub's own instructions for the thread (the `/devhub` skill's pointer,
	 * `agent/devhubSkill.ts`), sent with `thread/start` and `thread/resume`.
	 * A function is asked each time: on a host the skill's path is known only
	 * once DevHub has written it there, which is after this adapter is made.
	 */
	readonly developerInstructions?:
		| string
		| (() => string | undefined)
		| undefined;
	/**
	 * A bare profile's thread (`bare.ts`, `codexBareThread`): its base
	 * instructions, sandbox, approval policy and config, and no developer
	 * instructions of DevHub's.
	 */
	readonly bare?: boolean;
	/**
	 * Whether the server started now has `WORKSPACE_PROFILE`. Asked as it is
	 * greeted: a folder's trust, which decides it, comes after this adapter.
	 */
	readonly profiles?: () => boolean;
	/** What a workspace-write sandbox of it gives, as read when it was started (`CodexNow`). */
	readonly workspace?: () => WorkspaceWrite | undefined;
}

// ---------------------------------------------------------------------------
// Methods: every one the vendored protocol names is placed here, so a method a
// new Codex adds is a compile error until someone decides what it means.

/** A method DevHub reads nothing from, and why. */
interface Unused {
	readonly unused: string;
}
const unused = (why: string): Unused => ({ unused: why });

type NotificationMethod = ServerNotification["method"];
type RequestMethod = ServerRequest["method"];

/** What DevHub asks of app-server: each has its answer read (`onResponse`). */
const CLIENT_METHODS = [
	"initialize",
	"account/read",
	"thread/start",
	"thread/resume",
	"thread/fork",
	"thread/revert",
	"model/list",
	"skills/list",
	"mcpServerStatus/list",
	"config/mcpServer/reload",
	"turn/start",
	"turn/steer",
	"turn/interrupt",
	"thread/goal/set",
	"thread/goal/clear",
] as const;
type ClientMethod = (typeof CLIENT_METHODS)[number];

/** A request the server made that DevHub is showing. */
interface OpenRequest {
	readonly rpcId: RpcId;
	/** The thread whose turn asked: the request ends with that turn. */
	readonly thread: string;
	/** For questions: the person's answer, as the reply DevHub wrote says it. */
	readonly answered: ((result: JsonValue) => AnswerEntry) | undefined;
}

/**
 * `model/list` leaves out the models hidden from the default picker unless
 * asked (`ModelListParams.includeHidden`), and a thread can be on one.
 */
const LIST_EVERY_MODEL = { includeHidden: true } as const;

function rpcKey(id: RpcId): string {
	return JSON.stringify(id);
}

/**
 * What to do about app-server refusing a thread another Codex process has
 * open, said after its refusal; nothing for any other refusal.
 *
 * Codex keeps one writer per thread, across processes: the one that opened it
 * holds an OS lock on `$CODEX_HOME/thread-writer-locks/<thread>.lock` until it
 * unloads the thread or exits, and every other is refused with "thread …
 * already has an active writer" (`codex-rs/rollout/src/writer_lock.rs`).
 * The lock goes with the process, so nothing on disk is to be removed: the
 * process that has the thread open is to be closed.
 */
export function openElsewhere(message: string): string {
	return message.includes("already has an active writer")
		? "。別の Codex プロセスがこのスレッドを開いています（別のエージェント、ターミナルの `codex`、または Codex アプリ）。そちらで閉じてから再試行してください（他で開いているスレッドを `codex resume` しても読み取り専用で表示されるだけで、解放されません）。"
		: "";
}

/**
 * What DevHub knows of one app-server process: the calls it made of it and
 * the requests it has open, what its threads are running, what it listed.
 * All of it goes with the process (Restart session, `/resume`); the
 * conversation's stays.
 */
interface ServerScope {
	/** What it asked the person and DevHub has not answered, or it has not said it took the answer of. */
	readonly open: OpenRequests<OpenRequest>;
	readonly responded: Set<string>;
	readonly calls: Map<string, ClientMethod>;
	/** The `config/mcpServer/reload` calls Codex has not answered, by id. */
	readonly reloads: Set<string>;
	/**
	 * The MCP servers being listed, one list at a time (`askMcpServers`): the
	 * pages of it so far, and whether they were asked for again meanwhile.
	 */
	mcpListing:
		| { readonly pages: readonly CodexMcpServer[]; again: boolean }
		| undefined;
	readonly sentMethods: Set<string>;
	/** `thread/revert` requests DevHub made, by id: the turn each takes back from. */
	readonly reverts: Map<string, string>;
	/** `thread/resume` requests made once a thread was open (`/resume`), by id. */
	readonly switches: Set<string>;
	/** `turn/interrupt` requests DevHub made, by id: the thread each interrupts. */
	readonly interrupts: Map<string, string>;
	/** The turn of the conversation's thread asked to stop, unless app-server refused. */
	stopping: string | undefined;
	runningTurn: string | undefined;
	/** Its account is a ChatGPT plan's (`AccountReading.onPlan`), or it has not said. */
	onPlan: boolean;
}

function newServerScope(writer: TranscriptWriter): ServerScope {
	return {
		open: new OpenRequests(writer),
		responded: new Set(),
		calls: new Map(),
		reloads: new Set(),
		mcpListing: undefined,
		sentMethods: new Set(),
		reverts: new Map(),
		switches: new Set(),
		interrupts: new Map(),
		stopping: undefined,
		runningTurn: undefined,
		onPlan: true,
	};
}

export class CodexAdapter implements ProtocolAdapter {
	private readonly asides = new AsideThreads({
		write: (line) => this.writer.write(line),
		answered: (id, outcome) =>
			this.writer.emit({ type: "aside-answer", id, outcome }),
		reader: () => this.reader,
	});
	private readonly writer = new TranscriptWriter({
		agent: () => AGENT,
		program: () => this.codexName,
		adapter: () => AGENT,
		noticeId: () => entryId(`notice/${(this.noticeCount += 1)}`),
		mcp: () => this.mcpState(),
		asked: () => this.asked(),
		waits: () => this.sends.waiting,
		signIn: () => signInHow("codex"),
		onPlan: () => this.server.onPlan,
	});
	private version: string | undefined;
	/**
	 * How many times app-server was started again (Restart session). A new
	 * server numbers its requests afresh, so what DevHub names after one of
	 * them is named in the server's start too (`serverKey`).
	 */
	private starts = 0;
	/**
	 * What DevHub knows of the app-server running now; a new one replaces
	 * this whole (`takeRestart`).
	 */
	private server = newServerScope(this.writer);
	/** app-server was started again and its thread is not open yet: the thread DevHub draws is resumed, not drawn again. */
	private reopening = false;
	/**
	 * app-server was started again to go on with another thread (`/resume`)
	 * and has not opened it yet: that thread, and the one it leaves, which
	 * the new server opens instead if it refuses the other.
	 */
	private resuming:
		| { readonly to: string; readonly from: string | undefined }
		| undefined;

	// What DevHub said (from `sent`), and the counters `encode` draws ids from.
	private nextRpcId = 0;
	// What the server said (from `received`).
	private mainThread: SessionId | undefined;
	/**
	 * Whether Codex keeps the main thread, so a server started again can go
	 * on with it (`thread/resume`): it was opened from what Codex keeps (a
	 * resume, a fork), or a turn has started on it. Codex names a thread at
	 * `thread/start` but writes its rollout only from its first turn, so a
	 * thread nothing was said in is not there to resume ("no rollout found
	 * for thread id") — and has nothing to lose: it is started anew
	 * (`resumable`).
	 */
	private mainThreadKept = false;
	/** Only a paginated thread can be reverted (`thread/revert`). */
	private historyMode: ThreadFacts["historyMode"] | undefined;
	/** The main thread's turns, each by the first message the person sent in it. */
	private readonly turnMessages = new Map<string, EntryId>();
	/** The reset of the limit the main thread's last turn stopped at, which Codex may say only after the turn. */
	/** The servers the last full `mcpServerStatus/list` named; the pages of one still listing are `mcpListing`. */
	private readonly mcp = new McpReport(codexMcpServer);
	private readonly session = new CodexSession(this.writer, () =>
		this.options.workspace?.(),
	);
	private readonly sends = new CodexSentMessages(
		this.writer,
		() => this.mainThread,
	);
	private readonly children = new ChildThreads(
		this.writer,
		() => this.mainThread,
	);
	private readonly items = new DrawnItems(
		this.writer,
		this.children,
		(key, text) => this.readPast(key, text, undefined),
	);
	private noticeCount = 0;
	/**
	 * The automatic approval reviews under way, by thread: started, not yet
	 * completed. Codex sends a review's own `guardianWarning` between the two,
	 * so a warning on a thread with a review under way is that review's, which
	 * its completion draws.
	 */
	private readonly reviewing = new Map<string, Set<string>>();
	/** What the thread had used when the turn running began. */
	private usedAtTurnStart: Usage | undefined;

	constructor(private readonly options: CodexAdapterOptions) {}

	get fold(): TranscriptFold {
		return this.writer.fold;
	}

	get transcript(): Transcript {
		return this.writer.transcript;
	}

	// -------------------------------------------------------------------------
	// The port.

	opening(): readonly string[] {
		return this.writer.lines(() => this.initialize());
	}

	/** The handshake's first link, for the first server and each one started again. */
	private initialize(): void {
		this.call(
			"initialize",
			codexInitialize(this.options.clientVersion, this.options.profiles?.()),
		);
	}

	encode(command: ConversationCommand): readonly string[] {
		return this.writer.lines(() => {
			switch (command.kind) {
				case "send":
					return this.send(command.text, command.images, command.origin);
				case "instruct":
					return this.instruct(command.subagent, command.text);
				case "interrupt":
					return this.interrupt();
				case "stop-task":
					return this.stopSubagent(command.task);
				case "background":
					// app-server has no request that detaches a running command:
					// one runs at most `yield_time_ms` (30 s at most) before its
					// call returns and it goes on as a background terminal by
					// itself. Nothing is offered (`foregroundTasks` stays empty).
					return neverWritten(command);
				case "answer":
					return this.answer(command.request, command.answer);
				case "mcp":
					return this.mcpRequest(command.request);
				case "goal":
					return this.goalRequest(command.request);
				case "aside":
					return this.askAside(command);
			}
		});
	}

	/** Ask a side question on a fork of the main thread (`AsideThreads`). */
	private askAside({
		id,
		message,
	}: Extract<ConversationCommand, { kind: "aside" }>): void {
		const thread = this.resumable(this.mainThread);
		if (thread === undefined)
			throw new Refusal(
				"Codex keeps nothing of a thread that has had no turn, so there is nothing to fork",
				ASIDE_NOTHING_YET,
			);
		const { model, effort } = this.writer.current.session;
		this.asides.ask(id, {
			thread,
			cwd: this.writer.current.session.cwd ?? this.options.cwd,
			model: model.current,
			effort: effort.current,
			message,
		});
	}

	/**
	 * The call that carries a goal request (`model/goal.ts`) for the main
	 * thread: `thread/goal/set` with the objective or the status, or
	 * `thread/goal/clear`. A new objective over a goal there is replaces it
	 * whole, as Codex's own terminal UI does: cleared first, since a set over
	 * it would keep its spending and a status the budget ended
	 * (`update_thread_goal` in `codex-rs/state`). app-server takes a thread's
	 * requests in order.
	 * The person's, as app-server records a goal the user set
	 * (`origin: "user"`). What Codex makes of it arrives as
	 * `thread/goal/updated` or `thread/goal/cleared`; the answer only
	 * confirms it.
	 */
	private goalRequest(request: GoalRequest): void {
		if (this.mainThread === undefined)
			throw new Error("Codex has no thread open to set a goal on");
		const threadId = this.mainThread;
		if (
			request.action === "clear" ||
			(request.action === "set" && this.writer.current.goal !== undefined)
		) {
			this.call("thread/goal/clear", {
				threadId,
				origin: "user",
			} satisfies ThreadGoalClearParams);
			if (request.action === "clear") return;
		}
		this.call("thread/goal/set", {
			threadId,
			origin: "user",
			...(request.action === "set"
				? {
						objective: request.objective,
						status: "active",
						tokenBudget: request.tokenBudget ?? null,
					}
				: { status: request.action === "pause" ? "paused" : "active" }),
		} satisfies ThreadGoalSetParams);
	}

	/**
	 * The call that carries an MCP request: `mcpServerStatus/list` for the
	 * thread, or `config/mcpServer/reload`, which reconnects every server
	 * with the configuration as it is now — Codex has no request that
	 * reconnects one.
	 */
	private mcpRequest(request: McpRequest): void {
		if (request.action === "refresh") return this.askMcpServers();
		this.call("config/mcpServer/reload", undefined);
	}

	/**
	 * Ask how the MCP servers stand now, one list at a time: a list comes in
	 * pages, and two at once would be mixed. Asked while one is on its way,
	 * they are asked again once it is in, since it may have been read before
	 * what they are asked about (a reload) was done.
	 */
	private askMcpServers(): void {
		if (this.server.mcpListing === undefined)
			return this.listMcpServers(undefined);
		this.server.mcpListing.again = true;
	}

	/** The list on its way is over: asked again if it was asked for meanwhile. */
	private endMcpListing(): void {
		const again = this.server.mcpListing?.again === true;
		this.server.mcpListing = undefined;
		if (again) this.listMcpServers(undefined);
	}

	private listMcpServers(cursor: string | undefined): void {
		this.call("mcpServerStatus/list", {
			detail: "toolsAndAuthOnly",
			...(this.mainThread === undefined ? {} : { threadId: this.mainThread }),
			...(cursor === undefined ? {} : { cursor }),
		} satisfies ListMcpServerStatusParams);
	}

	configure(which: SettingName, id: string): AdapterStep {
		// Checked before the step, so a choice DevHub should not have offered
		// is refused and leaves the adapter as it was, not spent.
		this.writer.refuseIfSpent();
		if (
			!this.sessionFacts()[which].choices.some((choice) => choice.id === id)
		) {
			throw new Error(`${id} is not a ${which} this Codex offers`);
		}
		return this.writer.step(undefined, () => {
			this.session.choose(which, id);
			this.publishSession();
		});
	}

	rewind(message: EntryId): RewindPlan {
		const lines = this.writer.lines(() => {
			if (this.mainThread === undefined || this.historyMode !== "paginated") {
				throw new Error(
					`${this.codexName} cannot take back a turn of this thread: only a paginated thread can be reverted`,
				);
			}
			if (!rewindTargets(this.writer.current).has(message)) {
				throw new Error(
					`${message} is not a message the conversation can be rewound to now`,
				);
			}
			const turn = [...this.turnMessages].find(([, id]) => id === message);
			if (turn === undefined) {
				throw new Error(
					`${message} did not start a turn, so there is no turn to take back from it`,
				);
			}
			this.call("thread/revert", {
				threadId: this.mainThread,
				beforeTurnId: turn[0],
			} satisfies ThreadRevertParams);
		});
		return { kind: "write", lines };
	}

	/**
	 * `/resume`: app-server started again, its handshake opening `session`
	 * (`openThread`), with `resumeMark` between the two servers.
	 *
	 * Not `thread/resume` on the server already running, as it once was. A
	 * thread app-server has open stays open there after the server goes on
	 * with another one: the connection is still subscribed to it, so it is
	 * never unloaded, and app-server keeps holding its writer lock
	 * (`$CODEX_HOME/thread-writer-locks/<thread>.lock`, an OS file lock) for
	 * as long as the process lives. Every other Codex process — another
	 * Agent reopening the thread left, `codex resume` in a terminal — was then
	 * refused it ("thread … already has an active writer"), or shown it
	 * read-only, until this Agent was stopped. A server started again holds
	 * only the thread it opens.
	 */
	resumeSession(session: SessionId, history: readonly string[]): RewindPlan {
		if (history.length > 0) {
			throw new Error(
				"Codex hands back a thread's past itself: a resume takes no history",
			);
		}
		this.writer.refuseIfSpent();
		this.writer.refuseUnlessIdle("go on with another thread");
		if (this.mainThread === undefined)
			throw new Error("Codex has no thread open to go on from");
		return { kind: "restart", session: [], mark: [resumeMark(session)] };
	}

	restart(): RewindPlan & { readonly kind: "restart" } {
		this.writer.refuseIfSpent();
		// A conversation app-server stopped (signed out, a refused handshake)
		// is the one a restart is most for: the new server's start ends it.
		// app-server takes no thread on its command line: the new one is
		// handed the thread in the handshake (`openThread`).
		return { kind: "restart", session: [], mark: [RESTART_MARK] };
	}

	sent(line: string, at?: number): AdapterStep {
		return this.writer.step(at, () => this.noteSent(line));
	}

	received(line: string, at?: number): AdapterStep {
		return this.writer.read(line, at, () => {
			const ending = overOf(line);
			// A stopped conversation reads nothing but its server's end, and a
			// new one's start.
			const mark = markOf(line);
			if (ending !== undefined) this.takeEnded(ending);
			else if (mark?.type === "devhub_restart") this.takeRestart(undefined);
			else if (!this.writer.broken) {
				if (mark?.type === "devhub_resume") this.takeRestart(mark.session);
				else this.dispatch(line);
			}
			this.children.report();
		});
	}

	// -------------------------------------------------------------------------
	// Call plumbing.

	/**
	 * A request of the main thread, or of a side question's, was answered:
	 * keyed as the thread's rollout has it (`codexUsage`). Codex says no time,
	 * so one read back is left to the rollout; so is a child thread's, whose
	 * model Codex does not say here.
	 */
	private requestUsed({ threadId, total, last }: CodexTokenUsage): void {
		const { model } = this.writer.current.session;
		const { lineAt } = this.writer;
		if (this.mainThread === undefined || lineAt === undefined) return;
		const counts = {
			input: Math.max(0, last.inputTokens - last.cachedInputTokens),
			output: last.outputTokens,
			cacheRead: last.cachedInputTokens,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		};
		if (emptyCounts(counts)) return;
		this.writer.used({
			key: `${threadId}:${String(total.totalTokens)}`,
			at: lineAt,
			model: model.current ?? "codex",
			session: this.mainThread,
			counts,
		});
	}

	/**
	 * The MCP servers as they stand (`TranscriptWriterOptions.mcp`).
	 * A reload DevHub asked for and Codex has not answered is working on
	 * every server, since it reconnects them all.
	 */
	private mcpState(): McpState {
		const reloading = this.server.reloads.size > 0;
		return this.mcp.state(
			(servers) =>
				reloading
					? servers.map((server) => ({
							server: server.name,
							action: "reconnect" as const,
						}))
					: [],
			[],
		);
	}

	/**
	 * The reader for one line, knowing the CLI's version for the failure it
	 * may raise, and saying what it reads past.
	 */
	private get reader(): Reader {
		return new Reader(this.version, (path, detail) =>
			this.writer.noticeOnce(
				`drift/${path.replace(/\[\d+\]/gu, "[]")}`,
				"info",
				NOTICE_WORDS.unread(AGENT),
				`${this.codexName} sent something DevHub does not know at \`${path}\` (expected ${detail}); DevHub read past it.`,
				undefined,
			),
		);
	}

	/**
	 * Something Codex said that contradicts what it said before, or that
	 * DevHub cannot read: said once per `key`, as a warning, and read past.
	 */
	private readPast(
		key: string,
		text: string,
		raw: JsonValue | undefined,
	): void {
		this.writer.noticeOnce(
			`past/${key}`,
			"warning",
			NOTICE_WORDS.unread(AGENT),
			text,
			raw,
		);
	}

	/** The turn on the conversation's thread: one app-server started, or none. */
	private turnNow(): void {
		this.writer.turnNow(this.server.runningTurn !== undefined);
	}

	/** The turn state again, after a write or a refusal, while the conversation is ready and not being taken back. */
	private publishTurn(): void {
		if (isUp(this.writer.current.state)) this.turnNow();
	}

	private get codexName(): string {
		return this.version === undefined ? "codex" : `codex ${this.version}`;
	}

	// -------------------------------------------------------------------------
	// Writing.

	private call(method: ClientMethod, params: unknown): void {
		const id = this.nextRpcId;
		this.nextRpcId += 1;
		// A request that takes no params (`config/mcpServer/reload`) is sent
		// without them.
		this.writer.write(
			JSON.stringify(
				params === undefined ? { id, method } : { id, method, params },
			),
		);
	}

	/** A handshake step: made only if no line DevHub has sent already made it. */
	private callOnce(method: ClientMethod, params: unknown): void {
		if (!this.server.sentMethods.has(method)) this.call(method, params);
	}

	private respond(id: RpcId, result: unknown): void {
		this.writer.write(JSON.stringify({ id, result }));
	}

	private noteSent(line: string): void {
		const message = JSON.parse(line) as {
			readonly id?: RpcId;
			readonly method?: string;
			readonly params?: unknown;
		};
		if (this.asides.wrote(message.id)) return;
		if (message.method === undefined) {
			if (message.id === undefined)
				throw new Error(
					`DevHub sent Codex a line with neither method nor id: ${line}`,
				);
			this.server.responded.add(rpcKey(message.id));
			const key = rpcKey(message.id);
			const asked = this.server.open.find(
				(request) => rpcKey(request.rpcId) === key,
			);
			if (asked?.held.answered !== undefined)
				this.writer.emit({
					type: "entry",
					entry: asked.held.answered(
						(message as { readonly result?: JsonValue }).result ?? null,
					),
				});
			return;
		}
		const threadOpen =
			this.server.sentMethods.has("thread/start") ||
			this.server.sentMethods.has("thread/resume") ||
			this.server.sentMethods.has("thread/fork");
		this.server.sentMethods.add(message.method);
		if (message.id === undefined) return;
		// Not a switch: the thread drawn, opened again on a server that
		// refused the one a `/resume` started it for.
		if (message.method === "thread/resume" && threadOpen && !this.reopening) {
			this.server.switches.add(rpcKey(message.id));
			this.writer.setState({ phase: "ready", turn: "rewinding" });
		}
		const method = CLIENT_METHODS.find((known) => known === message.method);
		if (method === undefined)
			throw new Error(
				`DevHub sent Codex a request it has no reader for: ${line}`,
			);
		this.server.calls.set(rpcKey(message.id), method);
		if (typeof message.id === "number")
			this.nextRpcId = Math.max(this.nextRpcId, message.id + 1);
		if (method === "turn/start" || method === "turn/steer") {
			const params = message.params as TurnStart | TurnSteerParams;
			const wrote = this.sends.wrote(rpcKey(message.id), params);
			// A message written is a turn under way until the turn that
			// answers it ends.
			if (wrote && params.threadId === this.mainThread) this.publishTurn();
		}
		if (method === "config/mcpServer/reload") {
			this.mcp.asked("change");
			this.server.reloads.add(rpcKey(message.id));
		}
		if (
			method === "mcpServerStatus/list" &&
			this.server.mcpListing === undefined
		) {
			this.server.mcpListing = { pages: [], again: false };
			this.mcp.asked("list");
		}
		if (method === "turn/interrupt") {
			const params = message.params as TurnInterruptParams;
			this.server.interrupts.set(rpcKey(message.id), params.threadId);
			if (params.threadId === this.mainThread)
				this.server.stopping = params.turnId;
		}
		if (method === "thread/revert") {
			const params = message.params as ThreadRevertParams;
			this.server.reverts.set(rpcKey(message.id), params.beforeTurnId);
			this.writer.setState({ phase: "ready", turn: "rewinding" });
		}
		if (method === "initialize")
			this.session.greeted(
				(message.params as InitializeParams).capabilities?.experimentalApi ===
					true,
			);
		if (method === "turn/start") {
			this.session.turnStartedWith(message.params as TurnStart);
			this.publishSession();
		}
	}

	// -------------------------------------------------------------------------
	// Reading.

	private dispatch(line: string): void {
		let message: ReturnType<typeof decodeLine>;
		try {
			message = decodeLine(this.reader, line);
		} catch (error) {
			if (!(error instanceof ProtocolMismatch)) throw error;
			return this.writer.unreadable(line, error.message);
		}
		switch (message.kind) {
			case "response": {
				if (this.asides.replied(message.id, { result: message.result })) return;
				const method = this.replyTo(message.id, line);
				if (method === undefined) return;
				try {
					return this.onResponse(method, message.id, message.result);
				} catch (error) {
					if (!(error instanceof ProtocolMismatch)) throw error;
					// An answer DevHub cannot read is the request failing.
					return this.onErrorResponse(
						method,
						message.id,
						0,
						`an answer DevHub cannot read (${error.message})`,
						null,
					);
				}
			}
			case "error": {
				if (this.asides.replied(message.id, { refused: message.message }))
					return;
				const method = this.replyTo(message.id, line);
				if (method === undefined) return;
				return this.onErrorResponse(
					method,
					message.id,
					message.code,
					message.message,
					message.data,
				);
			}
			case "notification": {
				if (this.asides.notified(message.method, message.params)) {
					if (message.method === "thread/tokenUsage/updated")
						this.requestUsed(tokenUsage(this.reader, message.params));
					return;
				}
				const route = Object.hasOwn(this.notifications, message.method)
					? this.notifications[message.method as NotificationMethod]
					: undefined;
				// A notification is Codex's word about the conversation, whose
				// content arrives as items; one DevHub does not know is said quietly,
				// once per method, so a new one Codex sends often is not a flood.
				if (route === undefined) {
					return this.writer.undrawn(
						message.method,
						JSON.parse(line) as JsonValue,
					);
				}
				if (typeof route !== "function") return;
				try {
					route(message.params);
				} catch (error) {
					if (!(error instanceof ProtocolMismatch)) throw error;
					this.readPast(
						`method/${message.method}`,
						`${this.codexName} sent \`${message.method}\` in a shape DevHub does not read (${error.message}); DevHub read past it.`,
						JSON.parse(line) as JsonValue,
					);
				}
				return;
			}
			case "request": {
				if (this.asides.asks(message.params))
					return this.refuse(message.id, message.method);
				const route = Object.hasOwn(this.requests, message.method)
					? this.requests[message.method as RequestMethod]
					: undefined;
				if (typeof route === "function") {
					try {
						return route(message.id, message.params);
					} catch (error) {
						if (!(error instanceof ProtocolMismatch)) throw error;
						return this.decline(
							message.id,
							message.method,
							unused(`DevHub cannot read it: ${error.message}`),
							JSON.parse(line) as JsonValue,
						);
					}
				}
				return this.decline(
					message.id,
					message.method,
					route,
					JSON.parse(line) as JsonValue,
				);
			}
		}
	}

	/**
	 * The host stopped app-server and started it again
	 * (`TranscriptWriter.programReplaced`). What DevHub kept about that server
	 * goes with it — its requests, the calls DevHub made of it, the handshake —
	 * and the new one is greeted afresh, as a reply, so a replay does not greet
	 * it twice.
	 *
	 * The handshake then resumes the thread already drawn (Restart session),
	 * or — `thread`, a `/resume` — the other thread, which is drawn in place
	 * of this one once the new server hands it back.
	 */
	private takeRestart(thread: string | undefined): void {
		this.writer.programReplaced(
			thread === undefined ? "restart" : "resume",
			() => this.newServer(),
		);
		this.asides.ended();
		this.starts += 1;
		this.reopening = thread === undefined;
		this.resuming =
			thread === undefined ? undefined : { to: thread, from: this.mainThread };
		this.initialize();
	}

	/** What DevHub knew of the app-server that went goes whole. */
	private newServer(): void {
		this.server = newServerScope(this.writer);
		this.sends.forget();
		this.session.serverReplaced();
		this.children.serverReplaced();
		this.items.serverReplaced();
	}

	/** app-server ended (`TranscriptWriter.programEnded`): the next one is greeted once it is started. */
	private takeEnded(ending: HostEnding): void {
		this.writer.programEnded(ending, () => this.newServer());
		this.asides.ended();
	}

	/** A request of the server's, named apart from a request of an earlier server's with the same id. */
	private serverKey(rpcId: RpcId): string {
		return `${this.starts}/${rpcKey(rpcId)}`;
	}

	/**
	 * The request of DevHub's a reply answers. A reply to none DevHub made (an
	 * error about a line Codex could not read, with no id) is said and read past.
	 */
	private replyTo(id: RpcId | null, line: string): ClientMethod | undefined {
		const method = id === null ? undefined : this.server.calls.get(rpcKey(id));
		if (method === undefined) {
			this.readPast(
				`reply/${JSON.stringify(id)}`,
				`${this.codexName} answered a request DevHub did not make (${JSON.stringify(id)}); DevHub read past it.`,
				JSON.parse(line) as JsonValue,
			);
		}
		return method;
	}

	private onResponse(method: ClientMethod, id: RpcId, result: unknown): void {
		switch (method) {
			case "initialize": {
				this.version = versionOf(
					initializeResponse(this.reader, result).userAgent,
				);
				this.publishSession();
				if (!this.server.sentMethods.has(INITIALIZED.method)) {
					this.writer.write(JSON.stringify(INITIALIZED));
				}
				return this.callOnce("account/read", {} satisfies GetAccountParams);
			}
			case "account/read": {
				const account = accountResponse(this.reader, result);
				this.server.onPlan = account.onPlan;
				if (account.account === null && account.requiresOpenaiAuth) {
					return this.writer.notSignedIn(undefined);
				}
				return this.openThread();
			}
			case "thread/start":
			case "thread/resume":
			case "thread/fork": {
				const opened = threadOpenedResponse(this.reader, result);
				// A switch on the same server is a journal's from before
				// `/resume` started the server again (`resumeSession`).
				const switched =
					this.server.switches.delete(rpcKey(id)) ||
					this.resuming !== undefined;
				this.resuming = undefined;
				if (switched) this.leaveThread(opened);
				return this.onThreadOpened(opened, method);
			}
			case "model/list": {
				const page = modelListResponse(this.reader, result);
				this.session.modelsListed(page.models, page.next !== null);
				if (page.next !== null) {
					return this.call("model/list", {
						...LIST_EVERY_MODEL,
						cursor: page.next,
					} satisfies ModelListParams);
				}
				return this.publishSession();
			}
			case "skills/list":
				this.session.skillsListed(skillsListResponse(this.reader, result));
				return this.publishSession();
			case "mcpServerStatus/list": {
				const page = mcpServerStatusListResponse(this.reader, result);
				// None is open for the second of two at once, which a journal from
				// before they went one at a time can hold: it is one by itself.
				const pages = [
					...(this.server.mcpListing?.pages ?? []),
					...page.servers,
				];
				if (page.next !== null) {
					this.server.mcpListing = {
						pages,
						again: this.server.mcpListing?.again ?? false,
					};
					return this.listMcpServers(page.next);
				}
				this.mcp.listed(pages);
				return this.endMcpListing();
			}
			case "config/mcpServer/reload":
				// Done: how the servers stand now is asked again.
				anyObjectResponse(this.reader, result);
				this.server.reloads.delete(rpcKey(id));
				return this.askMcpServers();
			case "thread/revert":
				threadRevertResponse(this.reader, result);
				return this.onReverted(id);
			case "turn/interrupt":
				this.server.interrupts.delete(rpcKey(id));
				return anyObjectResponse(this.reader, result);
			// The goal as it is now arrives as `thread/goal/updated`.
			case "thread/goal/set":
				return anyObjectResponse(this.reader, result);
			case "thread/goal/clear":
				if (!goalClearResponse(this.reader, result))
					this.writer.notice(
						"info",
						NOTICE_WORDS.noGoalToClear(AGENT),
						`${this.codexName} had no goal to clear`,
						undefined,
					);
				return;
			case "turn/start":
			case "turn/steer": {
				// What else these say arrives again as `turn/started` and the
				// items; the turn is what answers the message.
				const turn = messageTurn(this.reader, method, result);
				// Codex took a turn on the thread (DevHub starts turns only on
				// the main one): it keeps the thread from now on.
				this.mainThreadKept = true;
				this.sends.wentTo(rpcKey(id), turn);
				return;
			}
		}
	}

	private onErrorResponse(
		method: ClientMethod,
		id: RpcId | null,
		code: number,
		message: string,
		data: JsonValue,
	): void {
		const raw = { code, message, data };
		if (
			method === "thread/resume" &&
			this.server.switches.delete(rpcKey(id!))
		) {
			this.writer.notice(
				"error",
				openElsewhere(message) === ""
					? NOTICE_WORDS.threadNotContinued(AGENT, message)
					: NOTICE_WORDS.threadOpenElsewhere(AGENT),
				`${this.codexName} did not go on with the thread: ${message}`,
				raw,
			);
			return this.turnNow();
		}
		if (method === "thread/resume" && this.resuming !== undefined) {
			// The server started for the other thread refused it: it goes on
			// with the thread already drawn, as a restart's would.
			const from = this.resumable(this.resuming.from);
			this.resuming = undefined;
			this.writer.notice(
				"error",
				openElsewhere(message) === ""
					? NOTICE_WORDS.threadNotContinued(AGENT, message)
					: NOTICE_WORDS.threadOpenElsewhere(AGENT),
				`${this.codexName} did not go on with the thread: ${message}`,
				raw,
			);
			this.reopening = true;
			// The thread drawn had no turn (`resumable`): one of the server's
			// own takes its place, as a restart's would.
			if (from === undefined) return this.startThread();
			return this.resumeThread(from);
		}
		switch (method) {
			case "initialize":
			case "thread/start":
			case "thread/resume":
			case "thread/fork":
				return this.writer.breaks(
					"refused",
					`${method} failed: ${message} (${code})${openElsewhere(message)}`,
				);
			case "account/read":
				// The account is read only to say "sign in" early; the thread will say it too.
				this.writer.notice(
					"warning",
					NOTICE_WORDS.accountUnread(AGENT, message),
					`${this.codexName} could not read the account: ${message}`,
					raw,
				);
				return this.openThread();
			case "model/list":
				this.session.modelsUnlisted(message);
				this.publishSession();
				return this.writer.notice(
					"warning",
					NOTICE_WORDS.modelsUnlisted(AGENT, message),
					`${this.codexName} could not list its models: ${message}`,
					raw,
				);
			case "skills/list":
				return this.writer.notice(
					"warning",
					NOTICE_WORDS.skillsUnlisted(AGENT, message),
					`${this.codexName} could not list its skills: ${message}`,
					raw,
				);
			// Said in the MCP panel, where the request was made.
			case "mcpServerStatus/list":
				this.mcp.refused(
					"list",
					`MCP サーバーの一覧に失敗しました: ${message}`,
				);
				return this.endMcpListing();
			case "config/mcpServer/reload":
				this.server.reloads.delete(rpcKey(id!));
				this.mcp.refused(
					"change",
					`MCP サーバーの再接続に失敗しました: ${message}`,
				);
				return;
			case "thread/revert":
				this.server.reverts.delete(rpcKey(id!));
				this.writer.notice(
					"error",
					NOTICE_WORDS.undoRefused(AGENT, message),
					`${this.codexName} did not undo the last turn: ${message}`,
					raw,
				);
				return this.turnNow();
			case "turn/start":
			case "turn/steer":
				this.sends.refused(
					rpcKey(id!),
					`${this.codexName} が受け取らなかったため、送れませんでした: ${message}`,
				);
				this.publishTurn();
				return this.writer.notice(
					"warning",
					NOTICE_WORDS.messageRefused(AGENT, message),
					`${this.codexName} did not take the message (${method}): ${message}`,
					raw,
				);
			case "thread/goal/set":
			case "thread/goal/clear":
				return this.writer.notice(
					"error",
					NOTICE_WORDS.goalRefused(AGENT, message),
					`${this.codexName} refused ${method}: ${message}`,
					raw,
				);
			case "turn/interrupt": {
				const thread = this.server.interrupts.get(rpcKey(id!));
				this.server.interrupts.delete(rpcKey(id!));
				if (thread === this.mainThread) this.server.stopping = undefined;
				return this.writer.notice(
					"error",
					thread === this.mainThread
						? NOTICE_WORDS.interruptRefused(AGENT, message)
						: NOTICE_WORDS.subagentStopRefused(AGENT, message),
					`${this.codexName} did not interrupt: ${message}`,
					raw,
				);
			}
		}
	}

	/**
	 * What the thread is told as it opens: a bare one's own settings
	 * (`codexBareThread`), else `developerInstructions` as of now — a host's
	 * skill is known only once the host is.
	 */
	private instructions(): { developerInstructions?: string } | CodexBareThread {
		if (this.options.bare === true) return codexBareThread();
		const given = this.options.developerInstructions;
		const text = typeof given === "function" ? given() : given;
		return text === undefined ? {} : { developerInstructions: text };
	}

	/** What every way of opening a thread says. */
	private openedWith() {
		return { cwd: this.options.cwd, ...this.instructions() };
	}

	private startThread(): void {
		this.call("thread/start", this.openedWith() satisfies ThreadStartParams);
	}

	private resumeThread(threadId: string): void {
		this.call("thread/resume", {
			threadId,
			...this.openedWith(),
		} satisfies ThreadResumeParams);
	}

	private openThread(): void {
		// A server started again goes on with the thread already open, or
		// the one a `/resume` started it for.
		const resumeThreadId =
			this.resuming?.to ??
			(this.mainThread === undefined
				? this.options.resumeThreadId
				: this.resumable(this.mainThread));
		if (
			this.server.sentMethods.has("thread/start") ||
			this.server.sentMethods.has("thread/resume") ||
			this.server.sentMethods.has("thread/fork")
		)
			return;
		const forkThreadId = this.options.forkThreadId;
		if (resumeThreadId === undefined && forkThreadId !== undefined) {
			// The parent's history comes back in the response, drawn as this
			// thread's own; the parent is not touched.
			this.call("thread/fork", {
				threadId: forkThreadId,
				...this.openedWith(),
			} satisfies ThreadForkParams);
		} else if (resumeThreadId === undefined) {
			this.startThread();
		} else {
			this.resumeThread(resumeThreadId);
		}
	}

	/**
	 * `thread` when a server started again can go on with it, else
	 * `undefined`: it is the main thread and Codex keeps nothing of it yet
	 * (`mainThreadKept`), so the server starts a thread of its own, and
	 * nothing said in this one is lost — nothing was.
	 */
	private resumable(thread: string | undefined): string | undefined {
		if (thread === undefined) return undefined;
		if (thread !== this.mainThread || this.mainThreadKept) return thread;
		console.warn(
			`[devhub] ${this.codexName}: thread ${thread} has had no turn, so Codex keeps nothing of it to resume; the server started again begins a thread of its own`,
		);
		return undefined;
	}

	private onThreadOpened(
		opened: ThreadOpened,
		method: "thread/start" | "thread/resume" | "thread/fork",
	): void {
		const { thread } = opened;
		this.mainThread = thread.id;
		this.mainThreadKept = method !== "thread/start" || thread.turns.length > 0;
		this.historyMode = thread.historyMode;
		this.session.opened({
			model: opened.model,
			effort: opened.reasoningEffort ?? undefined,
			mode: modeOf(opened.approvalPolicy, opened.sandbox),
			cwd: opened.cwd,
			workspace: workspaceOf(opened.sandbox),
		});
		this.publishSession();
		// A thread opened has no goal until Codex says (a resumed one's comes
		// right after, as `thread/goal/updated`).
		if (this.writer.current.goal !== undefined)
			this.writer.emit({ type: "goal", goal: undefined });
		// The thread a restarted server resumes is the one drawn already.
		if (!this.reopening)
			for (const turn of thread.turns) this.replayTurn(thread.id, turn);
		this.reopening = false;
		// Its history tells of no subagent running on this server now.
		this.writer.workEnded();
		this.sends.tellSending();
		this.turnNow();
		this.callOnce("model/list", LIST_EVERY_MODEL satisfies ModelListParams);
		this.callOnce("skills/list", {
			cwds: [opened.cwd],
		} satisfies SkillsListParams);
	}

	/**
	 * The thread `/resume` left: everything DevHub kept about it goes, before
	 * the other one is drawn. The server keeps the old thread loaded; it is
	 * idle (a resume is refused while a turn runs), so nothing more of it is
	 * expected.
	 */
	private leaveThread(opened: ThreadOpened): void {
		this.writer.sessionSwitched(opened.thread.id);
		this.sends.forget();
		this.turnMessages.clear();
		this.server.runningTurn = undefined;
		this.children.forget();
		this.items.forget();
		this.usedAtTurnStart = undefined;
	}

	/** A turn `thread/resume` hands back whole: its items as completed, then its end. */
	private replayTurn(threadId: string, turn: TurnFacts): void {
		for (const item of turn.items)
			this.onItem(threadId, turn.id, item, "completed", true);
		if (turn.status === "inProgress") {
			this.server.runningTurn = turn.id;
		} else {
			// What a past turn used is not in what `thread/resume` hands back.
			this.endTurn(threadId, turn, undefined, "history");
		}
	}

	// -------------------------------------------------------------------------
	// Session and usage.

	private sessionFacts(): SessionFacts {
		return this.session.facts({
			version: this.version,
			id: this.mainThread,
			canRewind: this.historyMode === "paginated",
		});
	}

	private publishSession(): void {
		this.writer.session(this.sessionFacts());
	}

	// -------------------------------------------------------------------------
	// Threads, turns, items.

	/**
	 * An automatic approval review's outcome, once: approved is a step of the
	 * turn; denied or timed out means the action did not run, which the
	 * person may need to act on; aborted decided nothing.
	 */
	private onReviewCompleted(params: unknown): void {
		const review = reviewCompleted(this.reader, params);
		const under = this.reviewing.get(review.threadId);
		under?.delete(review.reviewId);
		if (under?.size === 0) this.reviewing.delete(review.threadId);
		const said = review.rationale ?? "";
		const [level, words] =
			review.status === "approved"
				? (["info", NOTICE_WORDS.approvalApproved(AGENT, said)] as const)
				: review.status === "denied"
					? (["warning", NOTICE_WORDS.approvalDenied(AGENT, said)] as const)
					: review.status === "timedOut"
						? (["warning", NOTICE_WORDS.approvalTimedOut(AGENT, said)] as const)
						: (["info", NOTICE_WORDS.approvalAborted(AGENT, said)] as const);
		this.writer.notice(
			level,
			words,
			`${this.codexName} automatic approval review: ${review.status}`,
			params as JsonValue,
			{ parent: this.children.parentOf(review.threadId) ?? null },
		);
	}

	/** The main thread's goal as Codex holds it now; a subagent's thread's is not drawn. */
	private onGoalUpdated(params: unknown): void {
		const { threadId, goal } = goalUpdated(this.reader, params);
		if (threadId !== this.mainThread) return;
		this.writer.emit({ type: "goal", goal });
	}

	private onGoalCleared(params: unknown): void {
		if (goalCleared(this.reader, params) !== this.mainThread) return;
		if (this.writer.current.goal !== undefined)
			this.writer.emit({ type: "goal", goal: undefined });
	}

	private onTurnStarted(params: unknown): void {
		const { threadId, turn } = turnNotification(this.reader, params);
		if (
			this.children.waits(threadId, `turn/started/${turn.id}`, () =>
				this.onTurnStarted(params),
			)
		)
			return;
		if (threadId !== this.mainThread) {
			return this.children.turnStarted(threadId, turn.id);
		}
		this.mainThreadKept = true;
		this.server.runningTurn = turn.id;
		this.usedAtTurnStart = this.writer.current.usage;
		this.writer.turnOpen(true);
		// app-server's own time for the turn, for one read back (a thread
		// gone on with) that DevHub did not see start.
		if (turn.startedAtMs !== null) this.writer.lineAt ??= turn.startedAtMs;
		this.turnNow();
	}

	private onTurnCompleted(params: unknown): void {
		const { threadId, turn } = turnNotification(this.reader, params);
		if (turn.status === "inProgress") {
			// A turn that completed is over, whatever its status says.
			this.readPast(
				"turn/completed/inProgress",
				`${this.codexName} said a turn completed with the status inProgress; DevHub ends it as failed.`,
				params as JsonValue,
			);
		}
		if (
			this.children.waits(threadId, `turn/completed/${turn.id}`, () =>
				this.onTurnCompleted(params),
			)
		)
			return;
		this.finishTurn(threadId, turn);
	}

	/**
	 * An `error` Codex will not retry ends its turn: a usage limit, a refused
	 * or failed request. The turn's own `turn/completed` follows and ends it
	 * again with what it used; until then nothing of it waits on a result
	 * that is not coming — no call is left running and no request open.
	 */
	private onTurnError(error: TurnErrorNotice): void {
		const running =
			error.threadId === this.mainThread
				? this.server.runningTurn
				: this.children.turnOf(error.threadId);
		if (running === undefined || running !== error.turnId) return;
		this.finishTurn(error.threadId, {
			id: error.turnId,
			status: "failed",
			durationMs: null,
			startedAtMs: null,
			items: [],
			error,
		});
	}

	private finishTurn(threadId: string, turn: TurnFacts): void {
		this.endTurn(threadId, turn, this.turnUsage(), "live");
	}

	/**
	 * A turn is over: whatever of it was still running is not any more, and for
	 * the main thread the turn ends in the transcript. A subagent's turn ends
	 * only in its `spawns.state`, which its thread's turn ending sets — app-server
	 * does not always follow it with a `subAgentActivity` item: a turn-end entry
	 * has no parent to hang under.
	 */
	private endTurn(
		threadId: string,
		turn: TurnFacts,
		usage: Usage | undefined,
		when: "live" | "history",
	): void {
		this.items.turnEnded(threadId);
		// Codex ends what a turn asked with the turn: an answer now would
		// answer nothing.
		this.server.open.closeAll((request) => request.thread === threadId);
		if (threadId !== this.mainThread) {
			return this.children.turnEnded(threadId, turn.status);
		}
		this.children.sayUnplaced();
		const answers = this.sends.answeredBy(threadId, turn.id);
		const ended = turnEndEntry(threadId, turn.id);
		// The thread runs one turn at a time, so whichever ends for the first
		// time is the one running, also under another id: a review starts under
		// one and completes under the one `review/start` was answered with.
		const again = this.writer.entry(ended) !== undefined;
		const outcome = turn.status === "inProgress" ? "failed" : turn.status;
		this.writer.turnEnd({
			id: ended,
			outcome,
			detail: turn.error?.message,
			usage,
			durationMs: turn.durationMs ?? undefined,
			// Codex names no reset with the refusal: its windows say it.
			stopped:
				turn.error?.usageLimited === true
					? { kind: "limit", resetsAt: undefined }
					: undefined,
			signedOut: turn.error?.unauthorized === true,
			when,
			answers,
		});
		if (!again || this.server.runningTurn === turn.id) {
			this.server.runningTurn = undefined;
			this.writer.turnOpen(false);
		}
		this.turnNow();
	}

	private turnUsage(): Usage | undefined {
		const now = this.writer.current.usage;
		// Its rate limits may be told before any count is.
		if (now?.inputTokens === undefined) return undefined;
		const before = this.usedAtTurnStart;
		const since = (
			count: "inputTokens" | "outputTokens" | "cachedInputTokens",
		) => (now[count] ?? 0) - (before?.[count] ?? 0);
		return {
			...NO_USAGE,
			inputTokens: since("inputTokens"),
			outputTokens: since("outputTokens"),
			cachedInputTokens: since("cachedInputTokens"),
			contextTokens: now.contextTokens,
			contextWindow: now.contextWindow,
		};
	}

	/** An item of a thread that is placed, as it stands; `past`: of a turn a thread read back has. */
	private onItem(
		threadId: string,
		turnId: string,
		item: Item,
		phase: "started" | "completed",
		past = false,
	): void {
		if (item.type === "userMessage")
			return this.onUserMessage(threadId, turnId, item, past);
		if (item.type === "contextCompaction" && threadId === this.mainThread) {
			// The conversation's own compaction runs from the item's start
			// to its end, and is drawn once done; a subagent's is only drawn.
			this.writer.compacting(phase === "started");
			if (phase === "started") return;
		}
		if (item.type === "unreadable")
			return this.items.unreadable(threadId, item);
		this.items.item(threadId, item, phase);
	}

	private onUserMessage(
		threadId: string,
		turnId: string,
		item: Extract<Item, { type: "userMessage" }>,
		past: boolean,
	): void {
		const id = itemEntryId(threadId, item.id);
		const parent = this.children.parentOf(threadId)!;
		const match = USER_MESSAGE_ID.exec(item.clientId ?? "");
		const name = match === null ? item.clientId : match[0];
		// The message DevHub wrote that this is, while it is sending —
		// or, drawn again (a thread read back), as it was drawn.
		const fresh = this.sends.isSending(threadId, name);
		const send = fresh ? (name ?? undefined) : this.sends.drawnSend(id);
		if (threadId === this.mainThread && !this.turnMessages.has(turnId))
			this.turnMessages.set(turnId, id);
		this.items.put(
			{
				kind: "user",
				id,
				parent,
				text: item.content
					.flatMap((input) => (input.type === "text" ? [input.text] : []))
					.join("\n"),
				images: item.content.flatMap((input) =>
					input.type === "image" ? [input.image] : [],
				),
				// DevHub's own id says whom it sent the message for. Without
				// one, a subagent's message is its parent Agent's.
				origin: userOrigin(
					match === null ? undefined : sentOrigin(match[1]),
					past && threadId === this.mainThread,
				),
				rewindable:
					threadId === this.mainThread && this.turnMessages.get(turnId) === id,
				...(send === undefined ? {} : { send }),
			},
			threadId,
		);
		// In the same step as its entry.
		this.sends.handedBack(name, fresh ? turnId : undefined);
	}

	private onPlanUpdated(params: unknown): void {
		const plan = planUpdated(this.reader, params);
		if (
			this.children.waits(plan.threadId, `plan/${plan.turnId}`, () =>
				this.onPlanUpdated(params),
			)
		)
			return;
		this.items.plan(plan);
	}

	private onItemNotification(
		params: unknown,
		phase: "started" | "completed",
	): void {
		const { threadId, turnId, item, startedAtMs } = itemNotification(
			this.reader,
			params,
		);
		if (item.type === "unreadable" && item.id === null) {
			return this.items.unreadable(threadId, item);
		}
		if (
			this.children.waits(threadId, `item/${item.id!}`, () =>
				this.onItemNotification(params, phase),
			)
		)
			return;
		if (phase === "started" && startedAtMs !== null)
			this.writer.callMade(itemEntryId(threadId, item.id!), startedAtMs);
		this.onItem(threadId, turnId, item, phase);
	}

	/** The thread was reverted to before a turn: that turn's first message and all after it go. */
	private onReverted(id: RpcId): void {
		const turn = this.server.reverts.get(rpcKey(id));
		const from = turn === undefined ? undefined : this.turnMessages.get(turn);
		if (turn === undefined || from === undefined) {
			throw new Error(
				`app-server answered thread/revert ${JSON.stringify(id)}, which names no turn DevHub knows the first message of`,
			);
		}
		this.server.reverts.delete(rpcKey(id));
		const gone = this.writer.current.entries.slice(
			this.writer.current.entries.findIndex((entry) => entry.id === from),
		);
		// A subagent started in what goes is no longer the conversation's to show.
		this.children.report((entry) => !gone.includes(entry));
		this.writer.turnOpen(false);
		this.writer.emit({ type: "rewound", from });
		for (const [turnId, message] of [...this.turnMessages]) {
			if (gone.some((entry) => entry.id === message))
				this.turnMessages.delete(turnId);
		}
		this.turnNow();
	}

	// -------------------------------------------------------------------------
	// Requests from the server.

	/** Asks the person what app-server asked (`requests.ts`): about item `itemId`'s call, when it names one that is drawn. */
	private ask(
		rpcId: RpcId,
		threadId: string,
		itemId: string | undefined,
		{ subject, choices, reply, answered }: CodexRequestCard,
	): void {
		const about =
			itemId === undefined
				? undefined
				: this.writer.tool(itemEntryId(threadId, itemId))?.id;
		this.server.open.asked(
			{
				id: requestId(`codex/${this.serverKey(rpcId)}`),
				entry: about,
				subject,
				choices,
			},
			reply,
			{ rpcId, thread: threadId, answered },
		);
	}

	/** A request DevHub will not handle is answered with an error, never left to stall the turn. */
	private decline(
		rpcId: RpcId,
		method: string,
		route: Unused | undefined,
		raw: JsonValue,
	): void {
		this.writer.unserved(method, raw, route?.unused);
		this.refuse(rpcId, method);
	}

	private refuse(rpcId: RpcId, method: string): void {
		if (this.server.responded.has(rpcKey(rpcId))) return;
		this.writer.write(
			JSON.stringify({
				id: rpcId,
				error: unservedError(method),
			}),
		);
	}

	private onResolved(params: unknown): void {
		const { requestId: rpcId } = requestResolved(this.reader, params);
		// None is open for one DevHub declined with an error.
		this.server.open.close(requestId(`codex/${this.serverKey(rpcId)}`));
	}

	// -------------------------------------------------------------------------
	// Commands.

	/**
	 * A message as app-server takes it: its words, each skill they mention
	 * (`$name`) as the protocol's `skill` input, the way a client hands Codex
	 * a skill, and its images.
	 */
	private inputOf(text: string, images: readonly SentImage[]): UserInput[] {
		// Images as data URLs, which app-server takes as it takes any image
		// URL: the file is on the page's machine, not necessarily the Agent's.
		return [
			...(text === ""
				? []
				: [{ type: "text" as const, text, text_elements: [] }]),
			...this.session.skillsIn(text),
			...images.map((image) => ({
				type: "image" as const,
				url: `data:${image.mediaType};base64,${image.source.base64}`,
			})),
		];
	}

	private send(
		text: string,
		images: readonly SentImage[],
		origin: SentOrigin,
	): void {
		const { state } = this.writer.current;
		if (state.phase !== "ready" || this.mainThread === undefined) {
			throw new Error(
				`cannot send to a Codex conversation that is ${state.phase}`,
			);
		}
		this.say(this.mainThread, this.server.runningTurn, text, images, origin);
	}

	/**
	 * A message to `thread`: added to the turn it is `running`, as typing during
	 * one does in Codex's own TUI, or starting one. The conversation's own
	 * thread is started on the settings chosen for it; a subagent's keeps its.
	 */
	private say(
		thread: string,
		running: string | undefined,
		text: string,
		images: readonly SentImage[],
		origin: SentOrigin,
	): void {
		const message = {
			threadId: thread,
			input: this.inputOf(text, images),
			clientUserMessageId: this.sends.id(origin),
		};
		if (running !== undefined)
			this.call("turn/steer", {
				...message,
				expectedTurnId: running,
			} satisfies TurnSteerParams);
		else
			this.call("turn/start", {
				...message,
				...(thread === this.mainThread ? this.session.forTurn() : {}),
			} satisfies TurnStart);
	}

	/**
	 * The person's words to a subagent's thread: steered into the turn it is
	 * running, or starting one. Its thread is the first the spawn call names,
	 * the one its entry is drawn for.
	 */
	private instruct(subagent: EntryId, text: string): void {
		const thread = this.children.startedBy(subagent);
		if (thread === undefined)
			throw new Error(`${subagent} started no subagent thread`);
		this.say(thread, this.children.turnOf(thread), text, [], "person");
	}

	/**
	 * What app-server was asked and has not done (`Transcript.asked`): the
	 * turn running to stop. A setting asks nothing of it: the next turn
	 * carries it (`configure`), so it is chosen as it is asked for.
	 */
	private asked(): readonly SessionAsk[] {
		const { stopping, runningTurn } = this.server;
		return stopping !== undefined && stopping === runningTurn
			? [{ control: "stop" }]
			: [];
	}

	/** Interrupting when no turn runs asks for what is already true, and sends nothing. */
	private interrupt(): void {
		if (this.server.runningTurn === undefined || this.mainThread === undefined)
			return;
		this.call("turn/interrupt", {
			threadId: this.mainThread,
			turnId: this.server.runningTurn,
		} satisfies TurnInterruptParams);
	}

	/**
	 * A subagent stopped, by the call that started it: the turn each of its threads is running is
	 * interrupted, as the main thread's is. Its row goes when those turns end.
	 */
	private stopSubagent(task: string): void {
		for (const [thread, turnId] of this.children.runningThreadsOf(
			entryId(task),
		)) {
			this.call("turn/interrupt", {
				threadId: thread,
				turnId,
			} satisfies TurnInterruptParams);
		}
	}

	private answer(id: RequestId, answer: RequestAnswer): void {
		const { reply, held } = this.server.open.answer(id, answer);
		if (this.server.responded.has(rpcKey(held.rpcId)))
			throw new Error(`request ${id} was already answered`);
		this.respond(held.rpcId, reply);
	}

	// -------------------------------------------------------------------------
	// The method tables.

	private readonly notifications: {
		readonly [M in NotificationMethod]: ((params: unknown) => void) | Unused;
	} = {
		error: (params) => {
			const error = errorNotification(this.reader, params);
			this.writer.notice(
				error.willRetry ? "warning" : "error",
				error.willRetry
					? NOTICE_WORDS.agentRetrying(AGENT, error.message)
					: NOTICE_WORDS.agentError(AGENT, error.message),
				`${this.codexName} reported an error${error.willRetry ? " it will retry" : ""}`,
				params as JsonValue,
				{ parent: this.children.parentOf(error.threadId) ?? null },
			);
			if (!error.willRetry) this.onTurnError(error);
		},
		"thread/started": (params) => {
			const thread = threadStarted(this.reader, params);
			if (thread.parentThreadId !== null && thread.agentNickname !== null) {
				this.children.relabel(thread.id, thread.agentNickname);
			}
			if (thread.parentThreadId !== null && thread.takesDirectInput) {
				this.children.takesMessages(thread.id);
			}
		},
		"thread/status/changed": unused(
			"DevHub reads the status off turns and requests",
		),
		"thread/archived": unused("DevHub keeps no thread list"),
		"thread/deleted": unused("DevHub keeps no thread list"),
		"thread/unarchived": unused("DevHub keeps no thread list"),
		"thread/closed": (params) => {
			const { threadId } = threadClosed(this.reader, params);
			if (threadId === this.mainThread) {
				this.writer.notice(
					"warning",
					NOTICE_WORDS.threadClosed(AGENT),
					undefined,
					params as JsonValue,
				);
			}
		},
		"thread/reverted": unused(
			"the answer to DevHub's thread/revert says the same, for the one thread DevHub reverts",
		),
		"skills/changed": unused(
			"DevHub lists the skills once, when the thread opens",
		),
		"thread/name/updated": unused("the Agent's name is DevHub's"),
		"thread/attachment/updated": unused("DevHub attaches nothing"),
		"thread/goal/updated": (params) => this.onGoalUpdated(params),
		"thread/goal/cleared": (params) => this.onGoalCleared(params),
		"thread/queue/changed": unused("DevHub queues nothing on the thread"),
		"project/changed": unused("DevHub keeps no Codex projects"),
		"thread/project/updated": unused("DevHub keeps no Codex projects"),
		"thread/environment/connected": unused(
			"DevHub runs Codex where the Agent lives",
		),
		"thread/environment/disconnected": unused(
			"DevHub runs Codex where the Agent lives",
		),
		"thread/settings/updated": unused(
			"DevHub holds the next turn's settings itself",
		),
		"thread/prediction/updated": unused(
			"DevHub offers no predicted next message",
		),
		"thread/readState/changed": unused("DevHub keeps no unread marks"),
		"thread/tokenUsage/updated": (params) => {
			const usage = tokenUsage(this.reader, params);
			if (usage.threadId !== this.mainThread) return;
			this.requestUsed(usage);
			this.writer.usage({
				inputTokens: usage.total.inputTokens,
				outputTokens: usage.total.outputTokens,
				cachedInputTokens: usage.total.cachedInputTokens,
				contextTokens: usage.last.totalTokens,
				contextWindow: usage.modelContextWindow ?? undefined,
			});
		},
		"turn/started": (params) => this.onTurnStarted(params),
		"hook/started": unused("hook events are not drawn in v1"),
		"turn/completed": (params) => this.onTurnCompleted(params),
		"hook/completed": unused("hook events are not drawn in v1"),
		"turn/diff/updated": unused("each file change shows its own diff"),
		"turn/plan/updated": (params) => this.onPlanUpdated(params),
		"item/started": (params) => this.onItemNotification(params, "started"),
		"item/autoApprovalReview/started": (params) => {
			const review = reviewStarted(this.reader, params);
			const under = this.reviewing.get(review.threadId) ?? new Set();
			this.reviewing.set(review.threadId, under.add(review.reviewId));
		},
		"item/autoApprovalReview/completed": (params) =>
			this.onReviewCompleted(params),
		"autoApprovalReview/strictReviewRequired": unused(
			"Codex handles automatic approval review",
		),
		"item/completed": (params) => this.onItemNotification(params, "completed"),
		"rawResponseItem/completed": unused("DevHub does not ask for raw events"),
		"rawResponse/completed": unused("DevHub does not ask for raw events"),
		"item/agentMessage/delta": (params) =>
			this.items.text(textDelta(this.reader, params)),
		"item/plan/delta": (params) =>
			this.items.text(textDelta(this.reader, params)),
		"command/exec/outputDelta": unused("DevHub runs no command/exec"),
		"process/outputDelta": unused("DevHub runs no command/exec"),
		"process/exited": unused("DevHub runs no command/exec"),
		"item/commandExecution/outputDelta": (params) =>
			this.items.commandPrinted(textDelta(this.reader, params)),
		"item/commandExecution/terminalInteraction": unused(
			"the command's output already shows what it printed",
		),
		"item/fileChange/outputDelta": unused(
			"deprecated; the server no longer sends it",
		),
		"item/fileChange/patchUpdated": (params) =>
			this.items.patch(patchUpdated(this.reader, params)),
		"serverRequest/resolved": (params) => this.onResolved(params),
		"item/mcpToolCall/progress": unused(
			"progress messages are not drawn in v1",
		),
		"mcpServer/oauthLogin/completed": unused("DevHub starts no MCP login"),
		"mcpServer/startupStatus/updated": unused(
			"MCP server status is not drawn in v1",
		),
		"mcpServer/event/stream/notification": unused(
			"MCP server events are not drawn in v1",
		),
		"account/updated": unused("sign-in happens in a terminal"),
		"account/gatewayOAuth/changed": unused("sign-in happens in a terminal"),
		"account/rateLimits/updated": (params) => {
			const { windows } = rateLimits(this.reader, params);
			this.writer.limits(windows);
		},
		"app/list/updated": unused("DevHub lists no Codex apps"),
		"remoteControl/status/changed": unused("DevHub is the remote control"),
		"externalAgentConfig/import/progress": unused(
			"DevHub imports no agent config",
		),
		"externalAgentConfig/import/completed": unused(
			"DevHub imports no agent config",
		),
		"fs/changed": unused("DevHub watches no files through Codex"),
		"item/reasoning/summaryTextDelta": (params) =>
			this.items.reasoning(reasoningSummaryDelta(this.reader, params), false),
		"item/reasoning/summaryPartAdded": (params) => {
			const part = summaryPartAdded(this.reader, params);
			this.items.reasoningBlock(
				part.threadId,
				part.itemId,
				part.summaryIndex,
				false,
			);
		},
		"item/reasoning/textDelta": (params) =>
			this.items.reasoning(reasoningTextDelta(this.reader, params), true),
		"thread/compacted": unused("the contextCompaction item says it"),
		"model/rerouted": (params) => {
			const reroute = rerouted(this.reader, params);
			if (reroute.threadId === this.mainThread) {
				this.session.reroutedTo(reroute.toModel);
				this.publishSession();
			}
			this.writer.notice(
				"info",
				NOTICE_WORDS.modelSwitched(reroute.fromModel, reroute.toModel),
				`rerouted: ${reroute.reason}`,
				params as JsonValue,
				{ parent: this.children.parentOf(reroute.threadId) ?? null },
			);
		},
		"model/verification": unused("model verification is not drawn in v1"),
		"modelProvider/authRecoveryStarted": unused(
			"sign-in happens in a terminal",
		),
		"modelProvider/authRecoveryCompleted": unused(
			"sign-in happens in a terminal",
		),
		"turn/moderationMetadata": unused("moderation metadata is not drawn"),
		"model/safetyBuffering/updated": unused(
			"safety buffering is not drawn in v1",
		),
		warning: (params) => {
			const note = warning(this.reader, params);
			this.writer.notice(
				"warning",
				NOTICE_WORDS.agentWarning(AGENT, note.message),
				`${this.codexName} sent a warning`,
				params as JsonValue,
				{
					parent:
						note.threadId === null
							? null
							: (this.children.parentOf(note.threadId) ?? null),
				},
			);
		},
		// A review's own verdict comes while it is under way and its
		// completion draws it. With none under way, the reviewer stopped the
		// turn after denying too many actions in it.
		guardianWarning: (params) => {
			const note = warning(this.reader, params);
			if (note.threadId !== null && this.reviewing.has(note.threadId)) return;
			this.writer.notice(
				"warning",
				NOTICE_WORDS.approvalTurnStopped(AGENT, note.message),
				`${this.codexName} stopped the turn on automatic approval review`,
				params as JsonValue,
				{
					parent:
						note.threadId === null
							? null
							: (this.children.parentOf(note.threadId) ?? null),
				},
			);
		},
		deprecationNotice: (params) => {
			const note = summaryNotice(this.reader, params);
			this.writer.notice(
				// Addressed to DevHub, which resumes a thread with its whole
				// history to draw it: nothing for the person to do.
				note.summary.startsWith("Full-history hydration is deprecated")
					? "info"
					: "warning",
				// Addressed to whoever drives Codex, not to the person.
				NOTICE_WORDS.agentNote(AGENT),
				note.details === null
					? note.summary
					: `${note.summary}\n${note.details}`,
				params as JsonValue,
			);
		},
		configWarning: (params) => {
			const note = summaryNotice(this.reader, params);
			this.writer.notice(
				"warning",
				NOTICE_WORDS.agentWarning(
					AGENT,
					note.details === null
						? note.summary
						: `${note.summary}\n${note.details}`,
				),
				undefined,
				params as JsonValue,
			);
		},
		"fuzzyFileSearch/sessionUpdated": unused(
			"DevHub runs no fuzzy file search through Codex",
		),
		"fuzzyFileSearch/sessionCompleted": unused(
			"DevHub runs no fuzzy file search through Codex",
		),
		"thread/realtime/started": unused("DevHub has no voice mode"),
		"thread/realtime/itemAdded": unused("DevHub has no voice mode"),
		"thread/realtime/item/started": unused("DevHub has no voice mode"),
		"thread/realtime/item/transcript/delta": unused("DevHub has no voice mode"),
		"thread/realtime/item/completed": unused("DevHub has no voice mode"),
		"thread/realtime/transcript/delta": unused("DevHub has no voice mode"),
		"thread/realtime/transcript/done": unused("DevHub has no voice mode"),
		"thread/realtime/outputAudio/delta": unused("DevHub has no voice mode"),
		"thread/realtime/sdp": unused("DevHub has no voice mode"),
		"thread/realtime/error": unused("DevHub has no voice mode"),
		"thread/realtime/closed": unused("DevHub has no voice mode"),
		"windows/worldWritableWarning": unused(
			"DevHub runs on macOS and Unix hosts",
		),
		"windowsSandbox/setupCompleted": unused(
			"DevHub runs on macOS and Unix hosts",
		),
		"account/login/completed": unused("sign-in happens in a terminal"),
	};

	private readonly requests: {
		readonly [M in RequestMethod]:
			| ((id: RpcId, params: unknown) => void)
			| Unused;
	} = {
		"item/commandExecution/requestApproval": (id, params) => {
			const request = commandApproval(this.reader, params);
			this.ask(
				id,
				request.threadId,
				request.itemId,
				commandCard(request, params as JsonValue),
			);
		},
		"item/fileChange/requestApproval": (id, params) => {
			const { threadId, itemId } = fileChangeApproval(this.reader, params);
			this.ask(
				id,
				threadId,
				itemId,
				fileChangeCard(this.items.changesOf(threadId, itemId)),
			);
		},
		"item/tool/requestUserInput": (id, params) => {
			const request = userInputRequest(this.reader, params);
			this.ask(
				id,
				request.threadId,
				request.itemId,
				codexQuestionsCard(request, {
					id: entryId(`answer/${this.serverKey(id)}`),
					parent: this.children.parentOf(request.threadId) ?? null,
				}),
			);
		},
		"mcpServer/elicitation/request": (id, params) => {
			const asked = elicitation(this.reader, params);
			this.ask(
				id,
				asked.threadId,
				undefined,
				elicitationCard(asked.elicitation, JSON.stringify(id)),
			);
		},
		"item/permissions/requestApproval": (id, params) => {
			const request = permissionsApproval(this.reader, params);
			this.ask(id, request.threadId, request.itemId, permissionsCard(request));
		},
		"item/tool/call": unused("DevHub registers no dynamic tools"),
		"account/chatgptAuthTokens/refresh": unused(
			"DevHub never hands Codex credentials",
		),
		"attestation/generate": unused("DevHub does not offer attestation"),
		applyPatchApproval: unused("a v1 approval; DevHub speaks v2"),
		execCommandApproval: unused("a v1 approval; DevHub speaks v2"),
	};
}

/**
 * Codex's version, from the user agent `initialize` answers with.
 *
 * The agent is `<client name>/<codex version> (<platform>) …` — the name at
 * its head is the one DevHub sent as `clientInfo.name`, so the whole string
 * reads as DevHub's, not Codex's. The version after the slash is Codex's own.
 */
function versionOf(userAgent: string): string | undefined {
	return /^[^/\s]+\/(\S+)/u.exec(userAgent)?.[1];
}
