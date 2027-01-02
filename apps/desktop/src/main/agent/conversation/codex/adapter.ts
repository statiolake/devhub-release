import { ok, refused } from "../../../../model/result.js";
/**
 * The Codex protocol adapter (`../protocolAdapter.ts`): `codex app-server`'s
 * JSON-RPC lines in, `ConversationEvent`s out.
 *
 * The handshake is a chain: `initialize`, then (once it is answered)
 * `initialized` and `account/read`, then the thread is opened (`openThread`),
 * then `model/list` and `skills/list`. `opening()` returns only the first link;
 * each later one is a reply to the answer before it, returned only while
 * nothing fed to `sent` says it was already made. So a replay does not repeat a
 * step, and a DevHub that died between two steps finishes the handshake when it
 * comes back.
 *
 * Codex is read past, never stopped at: docs/agent-gui.md ("Both CLIs") says
 * why, and how each thing DevHub cannot read is said. What contradicts what
 * Codex said before (a delta for a message that already ended, output for a
 * command that is over) is said once and ignored too: Codex finishing an item
 * after its turn ended is a race, not a different protocol.
 *
 * A command DevHub's own page should never have sent (answering a request that
 * is not open) throws a plain `Error`: that is DevHub's bug, not Codex's.
 */

import { dataUrl } from "../../../../model/bytes.js";
import {
	emptyCounts,
	codexCounts,
	codexRequestKey,
	CODEX_MODEL_UNSAID,
} from "../../../../model/tokenTranscripts.js";
import { ASIDE_NOTHING_YET } from "../aside.js";
import type { JsonValue } from "../../../../model/jsonValue.js";
import { AsideThreads } from "./asideThreads.js";
import { Refusal } from "../../../../model/refusal.js";
import { CodexSession, type TurnStart } from "./session.js";
import { unservedError } from "../unserved.js";
import { CodexSentMessages, inputText, readMessageId } from "./sentMessages.js";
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
import { DrawnItems, type ItemPhase } from "./drawnItems.js";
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
	summaryWords,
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
import { TranscriptWriter, type ReadWhen } from "../transcriptWriter.js";
import type { TranscriptFold } from "../../../../model/transcriptFold.js";
import { markOf, RESTART_MARK, resumeMark } from "../journalMarks.js";
import {
	ProtocolMismatch,
	readPast,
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
	type EntryId,
	type SentImage,
	type McpState,
	type RequestAnswer,
	type RequestId,
	type MessageWords,
	type SessionAsk,
	type SessionFacts,
	type SettingName,
	type Transcript,
	isUp,
	userOrigin,
	MCP_LIST,
	MCP_RECONNECT,
} from "../../../../model/conversation.js";
import { AGENT_KIND_NAMES } from "../../../../model/agentProfile.js";
import type { SessionId } from "../../../../model/ids.js";
import { NO_USAGE, type Usage } from "../../../../model/usage.js";
import { signInHow } from "../../../../model/providerWords.js";

const AGENT = AGENT_KIND_NAMES.codex;

export interface CodexAdapterOptions {
	readonly clientVersion: string;
	readonly cwd: string;
	readonly resumeThreadId: string | undefined;
	/**
	 * Start as a fork of this thread. Once open, the fork is this conversation's
	 * own thread: a restart resumes it, never forks again. Ignored with
	 * `resumeThreadId`.
	 */
	readonly forkThreadId?: string | undefined;
	/** Of the thread forked, nothing is drawn. */
	readonly side?: boolean;
	/**
	 * A function is asked each time: on a host the `/devhub` skill's path is known
	 * only once DevHub has written it there, which is after this adapter is made.
	 */
	readonly developerInstructions?:
		| string
		| (() => string | undefined)
		| undefined;
	/** Opened with `codexBareThread`, and no developer instructions of DevHub's. */
	readonly bare?: boolean;
	/**
	 * Whether the server started now has `WORKSPACE_PROFILE`. Asked as it is
	 * greeted: a folder's trust, which decides it, comes after this adapter.
	 */
	readonly profiles?: () => boolean;
	/** What a workspace-write sandbox of it gives, as read when it was started (`CodexNow`). */
	readonly workspace?: () => WorkspaceWrite | undefined;
}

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
	readonly answered: CodexRequestCard["answered"];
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
 * What to do about app-server refusing a thread another Codex process has open
 * (`docs/agent-gui.md`, "One Codex process writes a thread"), said after its
 * refusal; nothing for any other refusal.
 */
export function openElsewhere(message: string): string {
	return message.includes("already has an active writer")
		? "。別の Codex プロセスがこのスレッドを開いています（別のエージェント、ターミナルの `codex`、または Codex アプリ）。そちらで閉じてから再試行してください（他で開いているスレッドを `codex resume` しても読み取り専用で表示されるだけで、解放されません）。"
		: "";
}

/**
 * What goes with one app-server process (Restart session, `/resume`); the
 * conversation's stays.
 */
interface ServerScope {
	/** What it asked the person and DevHub has not answered, or it has not said it took the answer of. */
	readonly open: OpenRequests<OpenRequest>;
	readonly responded: Set<string>;
	readonly calls: Map<string, ClientMethod>;
	/** Of `config/mcpServer/reload`: ids not answered yet. */
	readonly reloads: Set<string>;
	/**
	 * The pages of the list on its way, and whether it was asked for again
	 * meanwhile (`askMcpServers`).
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
	/**
	 * The automatic approval reviews under way, by thread: started, not yet
	 * completed.
	 */
	readonly reviewing: Map<string, Set<string>>;
	/** `AccountReading.onPlan`; true until it has said. */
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
		reviewing: new Map(),
		onPlan: true,
	};
}

export class CodexAdapter implements ProtocolAdapter {
	private readonly asides = new AsideThreads({
		write: (line) => this.writer.write(line),
		answered: (id, outcome) =>
			this.writer.emit({ kind: "aside-answer", id, outcome }),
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
	 * How many times app-server was started again. A new server numbers its
	 * requests afresh (`serverKey`).
	 */
	private starts = 0;
	private server = newServerScope(this.writer);
	/**
	 * app-server was started again and the thread it opens next is the one drawn
	 * already.
	 */
	private reopening = false;
	/**
	 * app-server was started again to go on with another thread (`/resume`)
	 * and has not opened it yet: that thread, and the one it leaves, which
	 * the new server opens instead if it refuses the other.
	 */
	private resuming:
		| { readonly to: SessionId; readonly from: SessionId | undefined }
		| undefined;

	// What DevHub said (from `sent`), and the counters `encode` draws ids from.
	private nextRpcId = 0;
	private mainThreadId: SessionId | undefined;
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
	private historyMode: ThreadFacts["historyMode"] | undefined;
	/** The main thread's turns, each by the first message the person sent in it. */
	private readonly turnMessages = new Map<string, EntryId>();
	/** The servers the last full `mcpServerStatus/list` named; the pages of one still listing are `mcpListing`. */
	private readonly mcp = new McpReport(codexMcpServer);
	private readonly session = new CodexSession(this.writer, () =>
		this.options.workspace?.(),
	);
	private readonly sends = new CodexSentMessages(
		this.writer,
		() => this.mainThreadId,
	);
	private readonly children = new ChildThreads(
		this.writer,
		() => this.mainThreadId,
	);
	private readonly items = new DrawnItems(
		this.writer,
		this.children,
		(key, text) => this.readPast(key, text, undefined),
	);
	private noticeCount = 0;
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
					return this.send(command);
				case "instruct":
					return this.instruct(command.subagentId, command.text);
				case "interrupt":
					return this.interrupt();
				case "stop-task":
					return this.stopSubagent(command.task);
				case "background":
					// Never offered: `foregroundTasks` stays empty (`docs/agent-gui.md`, "Run
					// in Background").
					return neverWritten(command);
				case "answer":
					return this.answer(command.requestId, command.answer);
				case "mcp":
					return this.mcpRequest(command.request);
				case "goal":
					return this.goalRequest(command.request);
				case "aside":
					return this.askAside(command);
			}
		});
	}

	private askAside({
		id,
		message,
	}: Extract<ConversationCommand, { kind: "aside" }>): void {
		const thread = this.resumable(this.mainThreadId);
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
	 * A new objective over a goal there is replaces it whole: cleared first
	 * (`docs/agent-gui.md` says why). app-server takes a thread's requests in
	 * order.
	 */
	private goalRequest(request: GoalRequest): void {
		if (this.mainThreadId === undefined)
			throw new Error("Codex has no thread open to set a goal on");
		const threadId = this.mainThreadId;
		if (
			request.kind === "clear" ||
			(request.kind === "set" && this.writer.current.goal !== undefined)
		) {
			this.call("thread/goal/clear", {
				threadId,
				origin: "user",
			} satisfies ThreadGoalClearParams);
			if (request.kind === "clear") return;
		}
		this.call("thread/goal/set", {
			threadId,
			origin: "user",
			...(request.kind === "set"
				? {
						objective: request.objective,
						status: "active",
						tokenBudget: request.tokenBudget ?? null,
					}
				: { status: request.kind === "pause" ? "paused" : "active" }),
		} satisfies ThreadGoalSetParams);
	}

	/**
	 * Codex has no request that reconnects one server: `config/mcpServer/reload`
	 * reconnects every one, with the configuration as it is now.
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

	private endMcpListing(): void {
		const again = this.server.mcpListing?.again === true;
		this.server.mcpListing = undefined;
		if (again) this.listMcpServers(undefined);
	}

	private listMcpServers(cursor: string | undefined): void {
		this.call("mcpServerStatus/list", {
			detail: "toolsAndAuthOnly",
			...(this.mainThreadId === undefined
				? {}
				: { threadId: this.mainThreadId }),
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
			if (this.mainThreadId === undefined || this.historyMode !== "paginated") {
				throw new Error(
					`${this.codexName} cannot take back a turn of this thread: only a paginated thread can be reverted`,
				);
			}
			this.writer.refuseUnlessRewindable(message);
			const turn = [...this.turnMessages].find(([, id]) => id === message);
			if (turn === undefined) {
				throw new Error(
					`${message} did not start a turn, so there is no turn to take back from it`,
				);
			}
			this.call("thread/revert", {
				threadId: this.mainThreadId,
				beforeTurnId: turn[0],
			} satisfies ThreadRevertParams);
		});
		return { kind: "write", lines };
	}

	/**
	 * `/resume`: app-server started again, its handshake opening `session`
	 * (`openThread`). Not `thread/resume` on the server already running, which
	 * would keep the writer lock of the thread left: docs/agent-gui.md, "Resuming
	 * an earlier session".
	 */
	resumeSession(sessionId: SessionId, history: readonly string[]): RewindPlan {
		if (history.length > 0) {
			throw new Error(
				"Codex hands back a thread's past itself: a resume takes no history",
			);
		}
		this.writer.refuseIfSpent();
		this.writer.refuseUnlessIdle("go on with another thread");
		if (this.mainThreadId === undefined)
			throw new Error("Codex has no thread open to go on from");
		return { kind: "restart", session: [], mark: [resumeMark(sessionId)] };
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
	 * Keyed as the thread's rollout has it (`codexUsage`). Codex says no time, so
	 * one read back is left to the rollout; so is a child thread's, whose model
	 * Codex does not say here.
	 */
	private requestUsed({ threadId, total, last }: CodexTokenUsage): void {
		const { model } = this.writer.current.session;
		const { lineAt } = this.writer;
		if (this.mainThreadId === undefined || lineAt === undefined) return;
		const counts = codexCounts(last);
		if (emptyCounts(counts)) return;
		this.writer.used({
			key: codexRequestKey(threadId, total.totalTokens),
			at: lineAt,
			model: model.current ?? CODEX_MODEL_UNSAID,
			sessionId: this.mainThreadId,
			counts,
		});
	}

	/**
	 * A reload DevHub asked for and Codex has not answered is working on every
	 * server, since it reconnects them all.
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

	private get reader(): Reader {
		return new Reader(this.version, (path, detail) =>
			this.writer.noticeOnce(
				`drift/${path.kind()}`,
				"info",
				NOTICE_WORDS.unread(AGENT),
				readPast(this.codexName, path, detail),
				undefined,
			),
		);
	}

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

	private turnNow(): void {
		this.writer.turnNow(this.server.runningTurn !== undefined);
	}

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
		this.writer.write(
			JSON.stringify(
				params === undefined ? { id, method } : { id, method, params },
			),
		);
	}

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
					kind: "entry",
					entry: asked.held.answered(
						(message as { readonly result?: JsonValue }).result ?? null,
					),
				});
			return;
		}
		const threadOpen = this.threadAsked;
		this.server.sentMethods.add(message.method);
		if (message.id === undefined) return;
		// Not a switch: the thread drawn, opened again on a server that
		// refused the one a `/resume` started it for.
		if (message.method === "thread/resume" && threadOpen && !this.reopening) {
			this.server.switches.add(rpcKey(message.id));
			this.writer.setState({ kind: "ready", turn: "rewinding" });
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
			if (wrote && params.threadId === this.mainThreadId) this.publishTurn();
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
			if (params.threadId === this.mainThreadId)
				this.server.stopping = params.turnId;
		}
		if (method === "thread/revert") {
			const params = message.params as ThreadRevertParams;
			this.server.reverts.set(rpcKey(message.id), params.beforeTurnId);
			this.writer.setState({ kind: "ready", turn: "rewinding" });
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
				if (this.asides.replied(message.id, ok(message.result))) return;
				const method = this.replyTo(message.id, line);
				if (method === undefined) return;
				try {
					return this.onResponse(method, message.id, message.result);
				} catch (error) {
					if (!(error instanceof ProtocolMismatch)) throw error;
					return this.onErrorResponse(
						method,
						message.id,
						0,
						error.asRefusal,
						null,
					);
				}
			}
			case "error": {
				if (this.asides.replied(message.id, refused(message.message))) return;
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
				const route = Object.hasOwn(this.notifications, message.method)
					? this.notifications[message.method as NotificationMethod]
					: undefined;
				// A notification is Codex's word about the conversation, whose
				// content arrives as items.
				try {
					if (this.asides.notified(message.method, message.params)) {
						if (message.method === "thread/tokenUsage/updated")
							this.requestUsed(tokenUsage(this.reader, message.params));
					} else if (route === undefined)
						this.writer.undrawn(message.method, JSON.parse(line) as JsonValue);
					else if (typeof route === "function") route(message.params);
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
	 * The new server's handshake resumes the thread already drawn, or — `thread`,
	 * a `/resume` — the other one, drawn in place of this once the new server
	 * hands it back.
	 */
	private takeRestart(thread: SessionId | undefined): void {
		this.writer.programReplaced(
			thread === undefined ? "restart" : "resume",
			() => this.newServer(),
		);
		this.asides.ended();
		this.starts += 1;
		this.reopening = thread === undefined;
		this.resuming =
			thread === undefined
				? undefined
				: { to: thread, from: this.mainThreadId };
		this.initialize();
	}

	private newServer(): void {
		this.server = newServerScope(this.writer);
		this.sends.forget();
		this.session.serverReplaced();
		this.children.serverReplaced();
		this.items.serverReplaced();
	}

	private takeEnded(ending: HostEnding): void {
		this.writer.programEnded(ending, () => this.newServer());
		this.asides.ended();
	}

	/** A request of the server's, named apart from a request of an earlier server's with the same id. */
	private serverKey(rpcId: RpcId): string {
		return `${this.starts}/${rpcKey(rpcId)}`;
	}

	private requestOf(rpcId: RpcId): RequestId {
		return requestId(`codex/${this.serverKey(rpcId)}`);
	}

	/**
	 * Undefined for a reply to none DevHub made, such as an error about a line
	 * Codex could not read, with no id.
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
				if (account.needsSignIn) {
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
				anyObjectResponse(this.reader, result);
				this.server.reloads.delete(rpcKey(id));
				return this.askMcpServers();
			case "thread/revert":
				threadRevertResponse(this.reader, result);
				return this.onReverted(id);
			case "turn/interrupt":
				this.server.interrupts.delete(rpcKey(id));
				return anyObjectResponse(this.reader, result);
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

	private threadNotContinued(message: string, raw: JsonValue): void {
		this.writer.notice(
			"error",
			openElsewhere(message) === ""
				? NOTICE_WORDS.threadNotContinued(AGENT, message)
				: NOTICE_WORDS.threadOpenElsewhere(AGENT),
			`${this.codexName} did not go on with the thread: ${message}`,
			raw,
		);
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
			this.threadNotContinued(message, raw);
			return this.turnNow();
		}
		if (method === "thread/resume" && this.resuming !== undefined) {
			// As a restart's would, it goes on with the thread already drawn.
			const from = this.resumable(this.resuming.from);
			this.resuming = undefined;
			this.threadNotContinued(message, raw);
			this.reopening = true;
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
				this.mcp.refused("list", `${MCP_LIST}に失敗しました: ${message}`);
				return this.endMcpListing();
			case "config/mcpServer/reload":
				this.server.reloads.delete(rpcKey(id!));
				this.mcp.refused(
					"change",
					`MCP サーバーの${MCP_RECONNECT}に失敗しました: ${message}`,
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
				if (thread === this.mainThreadId) this.server.stopping = undefined;
				return this.writer.notice(
					"error",
					thread === this.mainThreadId
						? NOTICE_WORDS.interruptRefused(AGENT, message)
						: NOTICE_WORDS.subagentStopRefused(AGENT, message),
					`${this.codexName} did not interrupt: ${message}`,
					raw,
				);
			}
		}
	}

	private instructions(): { developerInstructions?: string } | CodexBareThread {
		if (this.options.bare === true) return codexBareThread();
		const given = this.options.developerInstructions;
		const text = typeof given === "function" ? given() : given;
		return text === undefined ? {} : { developerInstructions: text };
	}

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

	private get threadAsked(): boolean {
		return (
			this.server.sentMethods.has("thread/start") ||
			this.server.sentMethods.has("thread/resume") ||
			this.server.sentMethods.has("thread/fork")
		);
	}

	private openThread(): void {
		const resumeThreadId =
			this.resuming?.to ??
			(this.mainThreadId === undefined
				? this.options.resumeThreadId
				: this.resumable(this.mainThreadId));
		if (this.threadAsked) return;
		const forkThreadId = this.options.forkThreadId;
		if (resumeThreadId === undefined && forkThreadId !== undefined) {
			this.call("thread/fork", {
				threadId: forkThreadId,
				...(this.options.side === true ? { excludeTurns: true } : {}),
				...this.openedWith(),
			} satisfies ThreadForkParams);
		} else if (resumeThreadId === undefined) {
			this.startThread();
		} else {
			this.resumeThread(resumeThreadId);
		}
	}

	/** `thread` when a server started again can go on with it (`mainThreadKept`). */
	private resumable(thread: string | undefined): string | undefined {
		if (thread === undefined) return undefined;
		if (thread !== this.mainThreadId || this.mainThreadKept) return thread;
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
		this.mainThreadId = thread.id;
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
		this.writer.goalGone();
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

	private leaveThread(opened: ThreadOpened): void {
		this.writer.sessionSwitched(opened.thread.id);
		this.sends.forget();
		this.turnMessages.clear();
		this.server.runningTurn = undefined;
		this.children.forget();
		this.items.forget();
		this.usedAtTurnStart = undefined;
	}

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
			agentVersion: this.version,
			sessionId: this.mainThreadId,
			canRewind: this.historyMode === "paginated",
		});
	}

	private publishSession(): void {
		this.writer.session(this.sessionFacts());
	}

	// -------------------------------------------------------------------------
	// Threads, turns, items.

	/**
	 * Denied or timed out means the action did not run, which the person may need
	 * to act on; aborted decided nothing.
	 */
	private onReviewCompleted(params: unknown): void {
		const review = reviewCompleted(this.reader, params);
		const under = this.server.reviewing.get(review.threadId);
		under?.delete(review.reviewId);
		if (under?.size === 0) this.server.reviewing.delete(review.threadId);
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
			this.children.under(review.threadId),
		);
	}

	private onGoalUpdated(params: unknown): void {
		const { threadId, goal } = goalUpdated(this.reader, params);
		if (threadId !== this.mainThreadId) return;
		this.writer.emit({ kind: "goal", goal });
	}

	private onGoalCleared(params: unknown): void {
		if (goalCleared(this.reader, params) !== this.mainThreadId) return;
		this.writer.goalGone();
	}

	private onTurnStarted(params: unknown): void {
		const { threadId, turn } = turnNotification(this.reader, params);
		if (
			this.children.waits(threadId, `turn/started/${turn.id}`, () =>
				this.onTurnStarted(params),
			)
		)
			return;
		if (threadId !== this.mainThreadId) {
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

	private onTurnError(error: TurnErrorNotice): void {
		const running =
			error.threadId === this.mainThreadId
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
	 * A subagent's turn ends only in its `spawns.state`: a turn-end entry has no
	 * parent to hang under, and app-server does not always follow it with a
	 * `subAgentActivity` item.
	 */
	private endTurn(
		threadId: string,
		turn: TurnFacts,
		usage: Usage | undefined,
		when: ReadWhen,
	): void {
		this.items.turnEnded(threadId);
		// Codex ends what a turn asked with the turn: an answer now would
		// answer nothing.
		this.server.open.closeAll((request) => request.thread === threadId);
		if (threadId !== this.mainThreadId) {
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
		phase: ItemPhase,
		past = false,
	): void {
		if (item.type === "userMessage")
			return this.onUserMessage(threadId, turnId, item, past);
		if (item.type === "contextCompaction" && threadId === this.mainThreadId) {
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
		const parentId = this.children.parentOf(threadId)!;
		const name = item.clientId;
		// The message DevHub wrote that this is, while it is sending —
		// or, drawn again (a thread read back), as it was drawn.
		const fresh = this.sends.isSending(threadId, name);
		const send = fresh ? (name ?? undefined) : this.sends.drawnSend(id);
		if (threadId === this.mainThreadId && !this.turnMessages.has(turnId))
			this.turnMessages.set(turnId, id);
		this.items.put(
			{
				kind: "user",
				id,
				parentId,
				text: inputText(item.content),
				images: item.content.flatMap((input) =>
					input.type === "image" ? [input.image] : [],
				),
				// Without DevHub's own id, a subagent's message is its parent Agent's.
				origin: userOrigin(
					readMessageId(name)?.origin,
					past && threadId === this.mainThreadId,
				),
				rewindable:
					threadId === this.mainThreadId &&
					this.turnMessages.get(turnId) === id,
				...(send === undefined ? {} : { send }),
			},
			threadId,
		);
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

	private onItemNotification(params: unknown, phase: ItemPhase): void {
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
		this.writer.emit({ kind: "rewound", from });
		for (const [turnId, message] of [...this.turnMessages]) {
			if (gone.some((entry) => entry.id === message))
				this.turnMessages.delete(turnId);
		}
		this.turnNow();
	}

	// -------------------------------------------------------------------------
	// Requests from the server.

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
				id: this.requestOf(rpcId),
				entryId: about,
				subject,
				choices,
			},
			reply,
			{ rpcId, thread: threadId, answered },
		);
	}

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
		this.server.open.close(this.requestOf(rpcId));
	}

	// -------------------------------------------------------------------------
	// Commands.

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
				url: dataUrl(image.mediaType, image.source.base64),
			})),
		];
	}

	private send(words: MessageWords): void {
		const { state } = this.writer.current;
		if (state.kind !== "ready" || this.mainThreadId === undefined) {
			throw new Error(
				`cannot send to a Codex conversation that is ${state.kind}`,
			);
		}
		this.say(this.mainThreadId, this.server.runningTurn, words);
	}

	/**
	 * Steered into the turn `running`, or starting one. The conversation's own
	 * thread is started on the settings chosen for it; a subagent's keeps its.
	 */
	private say(
		thread: string,
		running: string | undefined,
		{ text, images, origin }: MessageWords,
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
				...(thread === this.mainThreadId ? this.session.forTurn() : {}),
			} satisfies TurnStart);
	}

	private instruct(subagentId: EntryId, text: string): void {
		const thread = this.children.startedBy(subagentId);
		if (thread === undefined)
			throw new Error(`${subagentId} started no subagent thread`);
		this.say(thread, this.children.turnOf(thread), {
			text,
			images: [],
			origin: "person",
		});
	}

	/**
	 * Only the turn running to stop. A setting asks nothing of it
	 * (`docs/agent-gui.md`), so it is chosen as it is asked for.
	 */
	private asked(): readonly SessionAsk[] {
		const { stopping, runningTurn } = this.server;
		return stopping !== undefined && stopping === runningTurn
			? [{ control: "stop" }]
			: [];
	}

	/** Interrupting when no turn runs asks for what is already true, and sends nothing. */
	private interrupt(): void {
		if (
			this.server.runningTurn === undefined ||
			this.mainThreadId === undefined
		)
			return;
		this.call("turn/interrupt", {
			threadId: this.mainThreadId,
			turnId: this.server.runningTurn,
		} satisfies TurnInterruptParams);
	}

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
				this.children.under(error.threadId),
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
			if (threadId === this.mainThreadId) {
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
			if (usage.threadId !== this.mainThreadId) return;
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
			const under = this.server.reviewing.get(review.threadId) ?? new Set();
			this.server.reviewing.set(review.threadId, under.add(review.reviewId));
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
			this.items.reasoningBlock(part, part.summaryIndex, false);
		},
		"item/reasoning/textDelta": (params) =>
			this.items.reasoning(reasoningTextDelta(this.reader, params), true),
		"thread/compacted": unused("the contextCompaction item says it"),
		"model/rerouted": (params) => {
			const reroute = rerouted(this.reader, params);
			if (reroute.threadId === this.mainThreadId) {
				this.session.reroutedTo(reroute.toModel);
				this.publishSession();
			}
			this.writer.notice(
				"info",
				NOTICE_WORDS.modelSwitched(reroute.fromModel, reroute.toModel),
				`rerouted: ${reroute.reason}`,
				params as JsonValue,
				this.children.under(reroute.threadId),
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
				this.children.under(note.threadId),
			);
		},
		// A review's own verdict comes while it is under way, and its completion
		// draws it. With none under way, the reviewer stopped the turn after
		// denying too many actions in it.
		guardianWarning: (params) => {
			const note = warning(this.reader, params);
			if (note.threadId !== null && this.server.reviewing.has(note.threadId))
				return;
			this.writer.notice(
				"warning",
				NOTICE_WORDS.approvalTurnStopped(AGENT, note.message),
				`${this.codexName} stopped the turn on automatic approval review`,
				params as JsonValue,
				this.children.under(note.threadId),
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
				summaryWords(note),
				params as JsonValue,
			);
		},
		configWarning: (params) => {
			const note = summaryNotice(this.reader, params);
			this.writer.notice(
				"warning",
				NOTICE_WORDS.agentWarning(AGENT, summaryWords(note)),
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
				fileChangeCard(this.items.changesOf({ threadId, itemId })),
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
					parentId: this.children.parentOf(request.threadId) ?? null,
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
 * The user agent is `<client name>/<codex version> (<platform>) …`: the name at
 * its head is the one DevHub sent as `clientInfo.name`, the version after the
 * slash is Codex's own.
 */
function versionOf(userAgent: string): string | undefined {
	return /^[^/\s]+\/(\S+)/u.exec(userAgent)?.[1];
}
