/**
 * The Agent Client Protocol (https://agentclientprotocol.com, protocol
 * version 1) as JSON-RPC 2.0, one message per line on stdin and stdout: the
 * one adapter for every ACP agent DevHub drives — `opencode acp`,
 * `cursor-agent acp`, and any other declared as `kind = "acp"` (Antigravity's
 * `agy acp`, for one). What differs between them is at the edges only
 * (`AcpAgentKind`): how each is signed in, OpenCode's rewind and `/resume`,
 * and Cursor's own extension requests.
 *
 * DevHub is the ACP client. It greets with `initialize`, opens the session
 * with `session/new` (or `session/load` for one it resumes, `session/resume`
 * after a restart, where the agent advertises it), and each message the person
 * sends is a `session/prompt` whose answer, with its `stopReason`, is the end
 * of the turn. Everything said meanwhile arrives as `session/update`
 * notifications; the agent asks for permission with
 * `session/request_permission`, a request DevHub answers.
 *
 * DevHub offers the agent no files and no terminals (`fs` and `terminal`
 * false in `initialize`): the agent reads, writes and runs commands itself,
 * in the Workspace it was started in. A request for one anyway (`fs/*`,
 * `terminal/*`) is refused with a JSON-RPC error and said in the transcript,
 * as is anything else DevHub does not offer.
 *
 * As every adapter, it learns what DevHub said only from `sent(line)` and what
 * the agent said only from `received(line)`: what it writes in a step is only a
 * proposal until it comes back through `sent`, which is what makes a replay
 * of the journal fold to the same transcript as the live run. The transcript
 * is written through the one `TranscriptWriter` (`../transcriptWriter.ts`).
 *
 * # What was checked against a real agent
 *
 * The shapes read here were captured from `opencode acp` 1.19.6 without an
 * account, on the free model it offers to anyone (`../opencode/fixtures/`):
 * the handshake, a session's settings and commands, streamed thinking and
 * text, tool calls (a command, a read, an edit), a permission asked and
 * answered either way, a cancelled turn, `session/load`'s replay and
 * `session/resume`. A generic agent is driven in `acpAgent.test.ts` by a fake
 * agent written on the official SDK (`@agentclientprotocol/sdk`). What only an
 * account shows — a refused prompt for want of sign-in, plan entries, and the
 * usage limits of a subscription — is read as the ACP specification
 * describes it, and is said so in `docs/agent-gui.md`.
 */

import { isSessionId, type SessionId } from "../../../../model/ids.js";
import { AGENT_KIND_NAMES, programOf } from "../../../../model/agentProfile.js";
import { callTarget } from "../toolTitle.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "../../../../model/jsonValue.js";
import { unservedError } from "../unserved.js";
import { AsideSessions, type LeaveMethod } from "./asideSessions.js";
import {
	ACP_PROTOCOL_VERSION,
	acpInitialize,
	agentInfoOf,
} from "./initialize.js";
import {
	contentImage,
	contentText,
	countField,
	rpcErrorWords,
	field,
	needText,
	sessionMade,
	sessionUpdate,
	stopReason,
	stringField,
} from "./wire.js";
import {
	toolChange,
	acpToolOutput,
	callEntry,
	toolStatus,
} from "./toolCalls.js";
import { AcpSettings } from "./settings.js";
import {
	ASK_PERMISSION,
	permissionCard,
	planCard,
	acpQuestionsCard,
	type AcpRequestCard,
	cancelLine,
	SESSION_CANCEL,
} from "./requests.js";
import { TranscriptWriter } from "../transcriptWriter.js";
import type { TranscriptFold } from "../../../../model/transcriptFold.js";
import {
	FORK_AT,
	isOpencodeMessage,
	OPENCODE_FORK_ARG,
} from "../opencode/launch.js";
import {
	markOf,
	RESTART_MARK,
	resumeMark,
	rewindMark,
	type JournalMark,
} from "../journalMarks.js";
import {
	neverWritten,
	ProtocolMismatch,
	type AdapterStep,
	type ConversationCommand,
	type ProtocolAdapter,
	type RewindPlan,
} from "../protocolAdapter.js";
import { OpenRequests } from "../openRequests.js";
import { overOf, type HostEnding } from "../hostOver.js";
import { GOAL_COMMAND, type GoalControls } from "../../../../model/goal.js";
import { sessionCommands } from "../../../../model/devhubCommands.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import {
	toolEntry,
	entryId,
	sentOrigin,
	userOrigin,
	requestId,
	type AssistantBlock,
	type EntryId,
	type SentImage,
	type PlanStep,
	type RequestAnswer,
	type RequestId,
	type SentOrigin,
	type SessionAsk,
	type SessionFacts,
	type SettingName,
	type SlashCommand,
	type Transcript,
} from "../../../../model/conversation.js";
import { signInHow } from "../../../../model/providerWords.js";
import { NO_USAGE, type Usage } from "../../../../model/usage.js";
import type { AcpStartModes } from "../../../../model/cliDefaults.js";

/**
 * The profile kinds an ACP connection is behind: `opencode` (`opencode acp`),
 * `cursor` (`cursor-agent acp`, which adds an `authenticate` step and its own
 * blocking requests, `cursor/ask_question` and `cursor/create_plan`), and
 * `acp`, any other agent that speaks the protocol, known only by what it
 * says of itself in `initialize`.
 */
export type AcpAgentKind = "opencode" | "cursor" | "acp";

/** What an agent of each kind does that ACP itself has no request or word for. */
const BEYOND_ACP: Readonly<
	Record<
		AcpAgentKind,
		{
			/** A turn's end says what the turn spent. */
			readonly countsTokens: boolean;
			/** DevHub lists its past sessions, and cuts one at a message for a rewind. */
			readonly sessions: boolean;
		}
	>
> = {
	opencode: { countsTokens: true, sessions: true },
	cursor: { countsTokens: false, sessions: false },
	acp: { countsTokens: false, sessions: false },
};

export interface AcpAdapterOptions {
	readonly clientVersion: string;
	/** The Agent's working directory, which ACP wants absolute. */
	readonly cwd: string;
	/** A session to go on with (`session/load`), rather than a new one. */
	readonly resumeSessionId: SessionId | undefined;
	readonly kind: AcpAgentKind;
	/**
	 * The mode a session of each agent starts in, by the name it gives itself
	 * in `initialize` (`agentInfo.name`). An agent named here is put in its
	 * mode as each session opens, one gone on with included: Antigravity
	 * keeps no mode with a session, and every CLI started again is on its
	 * starting mode. One not named keeps the mode it opens in.
	 */
	readonly startModes?: AcpStartModes;
}

/**
 * Where a `session/prompt` says whom DevHub wrote it for (`SentOrigin`), so a
 * replay says the same: the protocol keeps `_meta` for the client's own.
 */
const ORIGIN_META = "devhub/origin";

/** ACP's error code for a request refused for want of authentication (`auth_required`). */
const ACP_AUTH_REQUIRED = -32000;

type ClientMethod =
	| "initialize"
	| "authenticate"
	| "session/new"
	| "session/load"
	| "session/resume"
	| "session/prompt"
	| "session/set_config_option"
	| "session/set_mode";

/** A request of the CLI's the person is shown, while it is open. */
interface Asked {
	/** The JSON-RPC id the CLI asked with. */
	readonly rpc: string | number;
	/** The call a permission is about, drawn yet or not. */
	readonly call: EntryId | undefined;
}

/**
 * What DevHub knows of one agent process: the calls it made of it, and
 * the permissions it has open. All of it goes with the process (a restart,
 * a rewind); the conversation's stays.
 */
interface CliScope {
	/** DevHub's calls it has not answered, by id. */
	readonly calls: Map<string, ClientMethod>;
	/** The setting each `set_*` call asked for, by its id, until it is answered. */
	readonly asked: Map<
		string,
		{ readonly which: SettingName; readonly value: string }
	>;
	/** What it asked the person and DevHub has not answered. */
	readonly open: OpenRequests<Asked>;
	/** The prompt running as `session/cancel` was written: ACP answers it with that prompt's end. */
	stopping: string | undefined;
}

function newCliScope(writer: TranscriptWriter): CliScope {
	return {
		calls: new Map(),
		asked: new Map(),
		open: new OpenRequests(writer),
		stopping: undefined,
	};
}

export class AcpAdapter implements ProtocolAdapter {
	private readonly asides = new AsideSessions({
		write: (line) => this.writer.write(line),
		answered: (id, outcome) =>
			this.writer.emit({ type: "aside-answer", id, outcome }),
		agent: () => this.agent,
		session: () => this.session,
		leave: () => this.leaves,
	});
	private readonly writer = new TranscriptWriter({
		agent: () => this.agent,
		program: () => this.name,
		adapter: () => this.name,
		noticeId: () => this.nextId("notice"),
		beforeNotice: () => this.endStreaming(),
		asked: () => this.asked(),
		// One prompt is one turn, from its writing to its answer: the CLI says
		// of no other that it runs.
		waits: () => this.prompt !== undefined,
		signIn: () => this.signIn,
		// ACP has no word for who pays: a limit is read from words only a
		// plan's has (`usageLimitSaid`).
		onPlan: () => true,
	});
	private version: string | undefined;

	/**
	 * What DevHub knows of the agent process running now; a new one (a restart, a
	 * rewind) replaces this whole.
	 */
	private cli = newCliScope(this.writer);

	// What DevHub said (from `sent`).
	private nextRpcId = 0;
	/** The prompt running now, by its call id: what the conversation names it (`UserEntry.send`). */
	private prompt: string | undefined;
	private prompts = 0;
	/**
	 * The person's messages of the session, in order, each with where a
	 * rewind cuts it (`FORK_AT`) once
	 * OpenCode has named one: the message's own id on a replay, its first
	 * reply's in a live turn.
	 */
	private readonly said: { id: EntryId; cut: string | undefined }[] = [];
	/** The message a rewind takes the conversation back to before, until its fork is known. */
	private rewinding: EntryId | undefined;

	// What the CLI said (from `received`).
	/**
	 * What the agent calls its session: any words it likes, handed back to it
	 * alone. It is told of as a `SessionId` where it can be one.
	 */
	private session: string | undefined;
	/** `agentInfo.title` (else `.name`) of `initialize`, for an agent of kind `acp`. */
	private agentName: string | undefined;
	/** The mode DevHub starts this agent's sessions in (`startModes`), once it has named itself. */
	private startMode: AcpStartModes[string] | undefined;
	/** The sign-in methods the agent advertised (`initialize`'s `authMethods`). */
	private authMethods: readonly {
		readonly id: string;
		readonly name: string | undefined;
		readonly description: string | undefined;
	}[] = [];
	/** Whether the agent advertised `session/resume` (`sessionCapabilities.resume`). */
	private canResume = false;
	/** Whether the agent advertised `session/load` (`agentCapabilities.loadSession`). */
	private canLoad = false;
	/** Whether the agent advertised `session/fork` (`sessionCapabilities.fork`). */
	private canFork = false;
	/** How it lets go of a session it need not keep, if it advertised a way. */
	private leaves: LeaveMethod | undefined;
	/** `session/resume` (a restart) or `session/load` (a `/resume`) to make once greeted. */
	private reopen:
		| { readonly how: "resume"; readonly session: string }
		| { readonly how: "load"; readonly session: SessionId | undefined };
	private readonly settings = new AcpSettings();
	private commands: readonly SlashCommand[] = [];
	/** The entry streaming now, and the kind of block it streams. */
	private streaming:
		| { readonly id: EntryId; readonly kind: "text" | "thinking" }
		| undefined;
	private loading = false;
	private turnStarted: number | undefined;
	/**
	 * Whether a turn's end says what the turn spent (`usage` on the prompt's
	 * answer, which the protocol leaves open): what a goal's budget is kept by.
	 * Known of an agent beforehand (`BEYOND_ACP`), or once one has.
	 */
	private countsTokens: boolean;
	private readonly beyond: (typeof BEYOND_ACP)[AcpAgentKind];
	private entries = 0;

	constructor(private readonly options: AcpAdapterOptions) {
		this.beyond = BEYOND_ACP[options.kind];
		this.countsTokens = this.beyond.countsTokens;
		this.reopen =
			options.resumeSessionId === undefined
				? { how: "load", session: undefined }
				: { how: "load", session: options.resumeSessionId };
	}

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
		this.call("initialize", acpInitialize(this.options.clientVersion));
	}

	encode(command: ConversationCommand): readonly string[] {
		return this.writer.lines(() => {
			switch (command.kind) {
				case "send":
					return this.send(command.text, command.images, command.origin);
				case "interrupt":
					if (this.session === undefined || this.prompt === undefined) return;
					return this.writer.write(cancelLine(this.session));
				case "answer":
					return this.answer(command.request, command.answer);
				// ACP tells of no subagents, background tasks or MCP servers, and
				// its goal is DevHub's keeper's (`goalKeeper.ts`).
				case "instruct":
				case "stop-task":
				case "background":
				case "mcp":
				case "goal":
					return neverWritten(command);
				case "aside":
					if (this.session === undefined)
						throw new Error(`${this.name} has no session open to fork`);
					return this.asides.ask(command.id, {
						session: this.session,
						cwd: this.options.cwd,
						message: command.message,
					});
			}
		});
	}

	private send(
		words: string,
		images: readonly SentImage[],
		origin: SentOrigin,
	): void {
		if (this.session === undefined) {
			throw new Error(`${this.name} has no session open yet`);
		}
		if (this.prompt !== undefined) {
			// ACP takes one prompt at a time: DevHub holds the message until
			// the turn ends.
			throw new Error(
				`a ${this.name} turn is running; the message waits for it`,
			);
		}
		this.call("session/prompt", {
			sessionId: this.session,
			prompt: [
				...(words.length === 0 ? [] : [{ type: "text", text: words }]),
				...images.map((image) => ({
					type: "image",
					mimeType: image.mediaType,
					data: image.source.base64,
				})),
			],
			...(origin === "person" ? {} : { _meta: { [ORIGIN_META]: origin } }),
		});
	}

	private answer(request: RequestId, answer: RequestAnswer): void {
		const { reply, held } = this.cli.open.answer(request, answer);
		this.respond(held.rpc, reply);
	}

	configure(which: SettingName, id: string): AdapterStep {
		this.writer.refuseIfSpent();
		if (!this.settings.all[which].choices.some((choice) => choice.id === id)) {
			throw new Error(`${id} is not a ${which} this ${this.name} offers`);
		}
		if (this.session === undefined) {
			throw new Error(`${this.name} has no session open yet`);
		}
		const session = this.session;
		return this.writer.step(undefined, () => {
			if (which === "mode") {
				this.call("session/set_mode", { sessionId: session, modeId: id });
			} else {
				this.call("session/set_config_option", {
					sessionId: session,
					configId: this.settings.configId(which),
					value: id,
				});
			}
		});
	}

	rewind(message: EntryId): RewindPlan {
		this.writer.refuseIfSpent();
		// ACP has no request that takes turns back: OpenCode's is its own
		// server's fork (`OPENCODE_FORK_SCRIPT`), and no other agent has one.
		if (!this.beyond.sessions)
			throw new Error(
				`${this.name} cannot be rewound: ACP has no request for it`,
			);
		this.writer.refuseUnlessIdle("rewind");
		const at = this.said.findIndex((each) => each.id === message);
		const cut = this.said[at]?.cut;
		if (at < 0 || (at > 0 && cut === undefined) || this.session === undefined) {
			throw new Error(`${message} is not a message ${this.name} can rewind to`);
		}
		if (at === 0) {
			return {
				kind: "restart",
				session: [],
				mark: [rewindMark(message, true)],
			};
		}
		return {
			kind: "restart",
			session: [OPENCODE_FORK_ARG, this.session, cut!],
			mark: [rewindMark(message, false)],
		};
	}

	resumeSession(session: SessionId, history: readonly string[]): RewindPlan {
		// Only OpenCode's past sessions are listed (`../opencode/sessions.ts`).
		if (!this.beyond.sessions)
			throw new Error(
				`DevHub lists no past sessions of ${this.name} to go on with`,
			);
		if (history.length > 0) {
			throw new Error(
				"OpenCode hands back a session's past itself: a resume takes no history",
			);
		}
		this.writer.refuseIfSpent();
		this.writer.refuseUnlessIdle("go on with another session");
		return {
			kind: "restart",
			session: [],
			mark: [resumeMark(session)],
		};
	}

	restart(): RewindPlan & { readonly kind: "restart" } {
		this.writer.refuseIfSpent();
		// An ACP agent takes no session on its command line: the new one is
		// handed the session in the handshake (`openSession`).
		return { kind: "restart", session: [], mark: [RESTART_MARK] };
	}

	sent(line: string, at?: number): AdapterStep {
		return this.writer.step(at, () => this.noteSent(line));
	}

	received(line: string, at?: number): AdapterStep {
		return this.writer.read(line, at, () => {
			const ending = overOf(line);
			const mark = markOf(line);
			if (ending !== undefined) this.takeEnded(ending);
			else if (mark !== undefined) this.takeMark(mark);
			else this.dispatch(line);
		});
	}

	// -------------------------------------------------------------------------
	// Plumbing.

	private call(method: ClientMethod, params: unknown): void {
		const id = this.nextRpcId;
		this.nextRpcId += 1;
		this.writer.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
	}

	/** Every request DevHub answers is answered with its `outcome`. */
	private respond(id: string | number, outcome: JsonValue): void {
		this.writer.write(
			JSON.stringify({ jsonrpc: "2.0", id, result: { outcome } }),
		);
	}

	private nextId(prefix: string): EntryId {
		this.entries += 1;
		return entryId(`${prefix}/${String(this.entries)}`);
	}

	/** The agent, as the transcript's sentences name it. */
	private get agent(): string {
		const { kind } = this.options;
		return kind === "acp"
			? (this.agentName ?? "エージェント")
			: AGENT_KIND_NAMES[kind];
	}

	private get cursor(): boolean {
		return this.options.kind === "cursor";
	}

	/**
	 * How to sign the agent in: OpenCode's and Cursor's documented commands;
	 * for any other agent, the sign-in methods it advertised in
	 * `initialize` (`authMethods`), since DevHub knows nothing of it beyond
	 * what it says. DevHub signs in to none of them itself.
	 */
	private get signIn(): string {
		const how = signInHow(this.options.kind);
		if (this.options.kind !== "acp") return how;
		const offered = this.authMethods.map(
			(method) =>
				`\`${method.id}\` (${[method.name, method.description]
					.filter((part) => part !== undefined && part !== "")
					.join(": ")})`,
		);
		return `${
			offered.length === 0
				? "`initialize` でサインイン方法を示していません。"
				: `示しているサインイン方法: ${offered.join(", ")}。`
		}${how}`;
	}

	/** The agent as it named itself in `initialize`, else its kind's program. */
	private get name(): string {
		const base =
			this.agentName ?? programOf(this.options.kind) ?? "the ACP agent";
		return this.version === undefined ? base : `${base} ${this.version}`;
	}

	private publishSession(): void {
		const goals: GoalControls = {
			by: "devhub",
			pause: true,
			budget: this.countsTokens,
		};
		const session: SessionFacts = {
			...this.writer.current.session,
			agentVersion: this.version,
			sessionId: this.named,
			cwd: this.options.cwd,
			...this.settings.all,
			// A `/goal` or `/restart` of the agent's own gives way to DevHub's
			// (`available_commands_update` says so of the goal).
			commands: sessionCommands(
				this.commands,
				this.beyond.sessions ? ["resume", "restart"] : ["restart"],
				goals,
			),
			canRewind: this.beyond.sessions,
			goals,
			aside: this.canFork ? { way: "request", tools: "none" } : undefined,
		};
		this.writer.session(session);
	}

	private publishTurn(): void {
		if (this.writer.current.state.phase === "ready") this.writer.turnNow(false);
	}

	// -------------------------------------------------------------------------
	// What DevHub wrote.

	private noteSent(line: string): void {
		if (line === RESTART_MARK) return;
		const message = JSON.parse(line) as JsonObject;
		if (this.asides.sent(message)) return;
		const id = field(message, "id");
		const method = stringField(message, "method");
		if (typeof id === "number")
			this.nextRpcId = Math.max(this.nextRpcId, id + 1);
		if (method === undefined) {
			// An answer to a request of the CLI's: a permission.
			const asked = this.cli.open.find((each) => each.rpc === id);
			if (asked === undefined) return;
			const result = field(message, "result");
			const outcome = isJsonObject(result)
				? field(result, "outcome")
				: undefined;
			const chosen = isJsonObject(outcome)
				? stringField(outcome, "optionId")
				: undefined;
			const { request, held } = asked;
			const choice = request.choices.find((each) => each.id === chosen);
			this.cli.open.close(request.id);
			if (choice?.tone === "deny" && held.call !== undefined)
				this.writer.callRefused(held.call, undefined);
			return;
		}
		const params = field(message, "params");
		if (method === SESSION_CANCEL) this.cli.stopping = this.prompt;
		if (id === undefined || typeof id === "object") return;
		this.cli.calls.set(String(id), method as ClientMethod);
		if (method === "session/prompt" && isJsonObject(params)) {
			const send = String(id);
			this.prompt = send;
			this.prompts += 1;
			this.turnStarted = this.writer.lineAt;
			this.endStreaming();
			const prompt = field(params, "prompt");
			const blocks = Array.isArray(prompt) ? prompt : [];
			const meta = field(params, "_meta");
			const origin = isJsonObject(meta)
				? stringField(meta, ORIGIN_META)
				: undefined;
			const entry = entryId(`prompt/${String(this.prompts)}`);
			this.said.push({ id: entry, cut: undefined });
			this.writer.emit({
				type: "entry",
				entry: {
					kind: "user",
					id: entry,
					parent: null,
					text: blocks.flatMap((block) => contentText(block) ?? []).join("\n"),
					images: blocks.flatMap((block) => contentImage(block) ?? []),
					// The person's words are written with no origin.
					origin: sentOrigin(origin),
					// The first message is cut before by beginning anew; a
					// later one once OpenCode names a reply to it.
					rewindable: this.said.length === 1,
					send,
				},
			});
			this.publishTurn();
		}
		if (
			(method === "session/set_config_option" ||
				method === "session/set_mode") &&
			isJsonObject(params)
		) {
			const which: SettingName =
				method === "session/set_mode"
					? "mode"
					: stringField(params, "configId") === "model"
						? "model"
						: "effort";
			const value =
				stringField(
					params,
					method === "session/set_mode" ? "modeId" : "value",
				) ?? "";
			this.cli.asked.set(String(id), { which, value });
		}
	}

	/**
	 * What the agent was asked and has not done (`Transcript.asked`): the
	 * prompt running to stop, until it ends; a setting, until its call is
	 * answered.
	 */
	private asked(): readonly SessionAsk[] {
		const settings = new Set(
			[...this.cli.asked.values()].map((each) => each.which),
		);
		const { stopping } = this.cli;
		return [
			...(stopping !== undefined && stopping === this.prompt
				? [{ control: "stop" } as const]
				: []),
			...(["model", "effort", "mode"] as const).flatMap((control) =>
				settings.has(control) ? [{ control }] : [],
			),
		];
	}

	// -------------------------------------------------------------------------
	// What the CLI printed.

	private takeMark(mark: JournalMark): void {
		switch (mark.type) {
			case "devhub_restart":
				return this.takeRestart(undefined);
			case "devhub_resume":
				return this.takeRestart(mark.session);
			case "devhub_rewind":
				return this.takeRewind(mark.from, mark.fresh);
			case "devhub_forked":
				return this.forked(mark.session);
			case "devhub_fork_failed":
				return this.forkFailed(mark.reason);
		}
	}

	private dispatch(line: string): void {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			return this.writer.unreadable(line, "it is not JSON");
		}
		if (!isJsonObject(message)) return;
		try {
			const method = stringField(message, "method");
			const id = field(message, "id");
			if (method === undefined) return this.onReply(id, message);
			const params = field(message, "params");
			if (id === undefined) {
				if (method === "session/update" && this.asides.notified(params)) return;
				return this.onNotification(method, params);
			}
			if (
				(typeof id === "string" || typeof id === "number") &&
				this.asides.asks(method, id, params)
			)
				return;
			return this.onRequest(method, id, params, message);
		} catch (error) {
			if (!(error instanceof ProtocolMismatch)) throw error;
			this.writer.noticeOnce(
				`shape/${error.path}`,
				"info",
				NOTICE_WORDS.unread(this.agent),
				`${this.name} sent something DevHub does not read at \`${error.path}\` (expected ${error.expected}); DevHub read past it.`,
				message,
			);
		}
	}

	/** The CLI is gone, and another comes: what DevHub knew of it goes whole. */
	private newCli(): void {
		this.endStreaming();
		this.prompt = undefined;
		this.cli = newCliScope(this.writer);
		this.asides.ended();
	}

	private get named(): SessionId | undefined {
		return this.session !== undefined && isSessionId(this.session)
			? this.session
			: undefined;
	}

	private takeRestart(session: SessionId | undefined): void {
		this.writer.programReplaced(
			session === undefined ? "restart" : "resume",
			() => this.newCli(),
		);
		if (session !== undefined) {
			this.reopen = { how: "load", session };
		} else if (this.session !== undefined) {
			this.reopen = { how: "resume", session: this.session };
		}
		this.initialize();
	}

	/** The CLI's program ended (`TranscriptWriter.programEnded`): the next one is greeted once it is started. */
	private takeEnded(ending: HostEnding): void {
		this.writer.programEnded(ending, () => this.newCli());
		this.rewinding = undefined;
	}

	/**
	 * The host stopped the CLI to take the conversation back to before
	 * `from` and started it again: on a new session when `fresh`, otherwise on
	 * the fork its first line names (`forked`), or, when the fork failed, on
	 * the session as it was.
	 */
	private takeRewind(from: EntryId, fresh: boolean): void {
		this.writer.programReplaced("rewind", () => this.newCli());
		if (fresh) {
			this.rewound(from);
			this.session = undefined;
			this.reopen = { how: "load", session: undefined };
		} else {
			this.rewinding = from;
			if (this.session !== undefined)
				this.reopen = { how: "resume", session: this.session };
		}
		this.initialize();
	}

	private forked(session: SessionId): void {
		const from = this.rewinding;
		if (from === undefined) return;
		this.rewinding = undefined;
		this.rewound(from);
		// The fork holds what came before `from` already: going on with it
		// replays nothing.
		this.reopen = { how: "resume", session };
	}

	private forkFailed(reason: string): void {
		if (this.rewinding === undefined) return;
		this.rewinding = undefined;
		this.writer.notice(
			"warning",
			NOTICE_WORDS.rewindFailed(this.agent),
			`${this.name} could not rewind: ${reason || "the session fork failed"}`,
			undefined,
		);
	}

	private rewound(from: EntryId): void {
		const at = this.said.findIndex((each) => each.id === from);
		if (at >= 0) this.said.splice(at);
		this.writer.emit({ type: "rewound", from });
	}

	private onReply(id: JsonValue | undefined, message: JsonObject): void {
		if (id === undefined || id === null || typeof id === "object") return;
		const refused = field(message, "error");
		if (
			this.asides.replied(
				id,
				refused === undefined
					? { result: field(message, "result") }
					: { refused: rpcErrorWords(refused) },
			)
		)
			return;
		const key = String(id);
		const method = this.cli.calls.get(key);
		if (method === undefined) return;
		this.cli.calls.delete(key);
		const error = field(message, "error");
		if (error !== undefined) return this.onError(method, key, error);
		const result = field(message, "result");
		const body = isJsonObject(result) ? result : {};
		switch (method) {
			case "initialize": {
				const info = agentInfoOf(body);
				this.version = info.version;
				const modes = this.options.startModes ?? {};
				this.startMode =
					info.name !== undefined && Object.hasOwn(modes, info.name)
						? modes[info.name]
						: undefined;
				if (this.options.kind === "acp")
					this.agentName = info.title ?? info.name;
				const methods = field(body, "authMethods");
				this.authMethods = (Array.isArray(methods) ? methods : []).flatMap(
					(method) => {
						if (!isJsonObject(method)) return [];
						const id = stringField(method, "id");
						return id === undefined
							? []
							: [
									{
										id,
										name: stringField(method, "name"),
										description: stringField(method, "description"),
									},
								];
					},
				);
				const capabilities = field(body, "agentCapabilities");
				const sessions = isJsonObject(capabilities)
					? field(capabilities, "sessionCapabilities")
					: undefined;
				const offers = (what: string) =>
					isJsonObject(sessions) && isJsonObject(field(sessions, what));
				this.canResume = offers("resume");
				this.canFork = offers("fork");
				this.leaves = offers("delete")
					? "session/delete"
					: offers("close")
						? "session/close"
						: undefined;
				this.canLoad =
					isJsonObject(capabilities) &&
					field(capabilities, "loadSession") === true;
				const version = field(body, "protocolVersion");
				if (version !== ACP_PROTOCOL_VERSION) {
					// The agent answered with a version DevHub does not speak:
					// the specification has the client disconnect.
					this.publishSession();
					return this.writer.breaks(
						"refused",
						`${this.name} speaks ACP protocol version ${JSON.stringify(version ?? null)}; DevHub speaks version ${String(ACP_PROTOCOL_VERSION)} only`,
					);
				}
				this.publishSession();
				// Cursor wants its login method named before any session: the
				// one it advertises (`cursor_login`), whatever it is called.
				if (this.cursor) {
					const ids = this.authMethods.map((method) => method.id);
					const methodId = ids.includes("cursor_login")
						? "cursor_login"
						: ids[0];
					if (methodId !== undefined) {
						this.call("authenticate", { methodId });
						return;
					}
				}
				this.openSession();
				return;
			}
			case "authenticate":
				this.openSession();
				return;
			case "session/new":
			case "session/resume":
			case "session/load": {
				if (method === "session/new") this.session = sessionMade(body, method);
				else this.session = this.reopen.session;
				this.loading = false;
				this.endStreaming();
				// A session loaded can tell of a call its last turn never closed.
				this.writer.turnLeft(this.writer.current.entries);
				this.settings.read(field(body, "configOptions"), field(body, "modes"));
				this.publishSession();
				// Opened afresh, it answers no prompt it had.
				this.writer.turnOpen(false);
				this.writer.dropUnanswered();
				this.prompt = undefined;
				this.writer.setState({ phase: "ready", turn: "none" });
				// Written with this reply, so before any message.
				this.enterStartMode();
				return;
			}
			case "session/prompt":
				return this.endTurn(key, stopReason(body), field(body, "usage"));
			case "session/set_config_option":
			case "session/set_mode": {
				const asked = this.cli.asked.get(key);
				this.cli.asked.delete(key);
				if (field(body, "configOptions") !== undefined)
					this.settings.read(field(body, "configOptions"), undefined);
				else if (asked !== undefined) {
					this.settings.set(asked.which, asked.value);
				}
				this.publishSession();
				return;
			}
		}
	}

	/**
	 * Ask for the mode sessions start in, unless the session is in it. Only a
	 * mode the agent offers is asked for; one it does not is said, with the
	 * mode the session is in instead.
	 */
	private enterStartMode(): void {
		const wanted = this.startMode;
		const { current, choices } = this.settings.all.mode;
		if (wanted === undefined || current === wanted.id) return;
		if (choices.some((choice) => choice.id === wanted.id)) {
			this.call("session/set_mode", {
				sessionId: this.session,
				modeId: wanted.id,
			});
			return;
		}
		this.writer.noticeOnce(
			"start-mode",
			"warning",
			NOTICE_WORDS.startModeNotOffered(
				this.agent,
				wanted.label,
				choices.find((choice) => choice.id === current)?.label ?? current,
			),
			`${this.name} does not offer the mode \`${wanted.id}\` DevHub starts its sessions in; it offers ${choices.map((choice) => `\`${choice.id}\``).join(", ") || "none"}, and stays in \`${current ?? "its own"}\`.`,
			undefined,
		);
	}

	private openSession(): void {
		const cwd = this.options.cwd;
		const { how, session } = this.reopen;
		if (session === undefined) {
			this.call("session/new", { cwd, mcpServers: [] });
			return;
		}
		if (how === "resume" ? !this.canResume : !this.canLoad) {
			// The agent did not advertise the request that would go on with
			// the session (`sessionCapabilities.resume`, `loadSession`): a
			// new session is begun, and said so.
			this.writer.notice(
				"warning",
				NOTICE_WORDS.sessionNotCarried(this.agent),
				`${this.name} cannot go on with session ${session}: it did not advertise \`${how === "resume" ? "session/resume" : "session/load"}\`. A new session was begun; the conversation above is not in it.`,
				undefined,
			);
			this.call("session/new", { cwd, mcpServers: [] });
			return;
		}
		if (how === "load") {
			if (this.session !== undefined && this.session !== session) {
				this.writer.sessionSwitched(session);
				this.said.length = 0;
			}
			this.loading = true;
			this.call("session/load", { sessionId: session, cwd, mcpServers: [] });
		} else {
			this.call("session/resume", { sessionId: session, cwd, mcpServers: [] });
		}
	}

	private onError(method: ClientMethod, key: string, error: JsonValue): void {
		const words = rpcErrorWords(error);
		// ACP's own signal is `auth_required` (-32000).
		const auth = this.writer.signInRefused(
			isJsonObject(error) && error["code"] === ACP_AUTH_REQUIRED,
			words,
		);
		switch (method) {
			case "initialize":
			case "authenticate":
			case "session/new":
			case "session/load":
			case "session/resume":
				this.endStreaming();
				return auth
					? this.writer.notSignedIn(words)
					: this.writer.breaks(
							"refused",
							`${this.name} が \`${method}\` を拒否しました: ${words}`,
						);
			case "session/prompt":
				this.writer.notice(
					"error",
					auth
						? NOTICE_WORDS.signedOut(this.agent, words)
						: NOTICE_WORDS.agentError(this.agent, words),
					auth ? `${words}. ${this.signIn}` : words,
					error,
				);
				return this.endTurn(key, "failed", undefined, { words, auth });
			case "session/set_config_option":
			case "session/set_mode":
				this.cli.asked.delete(key);
				this.writer.notice(
					"warning",
					NOTICE_WORDS.operationRefused(this.agent, words),
					`${this.name} refused the setting: ${words}`,
					error,
				);
				return;
		}
	}

	private endTurn(
		key: string,
		stopReason: string | undefined,
		usage: JsonValue | undefined,
		refusal?: { readonly words: string; readonly auth: boolean },
	): void {
		if (this.prompt !== key) return;
		const send = this.prompt;
		this.writer.turnOpen(false);
		this.prompt = undefined;
		this.endStreaming();
		this.writer.turnLeft(this.writer.current.entries);
		this.cli.open.closeAll();
		const tokens = isJsonObject(usage) ? usage : undefined;
		const turnUsage: Usage | undefined =
			tokens === undefined
				? undefined
				: {
						...NO_USAGE,
						inputTokens: countField(tokens, "inputTokens"),
						outputTokens: countField(tokens, "outputTokens"),
						cachedInputTokens: countField(tokens, "cachedReadTokens"),
					};
		if (
			!this.countsTokens &&
			(turnUsage?.inputTokens !== undefined ||
				turnUsage?.outputTokens !== undefined)
		) {
			this.countsTokens = true;
			this.publishSession();
		}
		const outcome =
			stopReason === "cancelled"
				? "interrupted"
				: stopReason === "failed" || stopReason === "refusal"
					? "failed"
					: "completed";
		this.writer.turnEnd({
			id: entryId(`turn-end/${key}`),
			outcome,
			detail:
				refusal?.words ??
				(stopReason === "max_tokens"
					? "モデルが出力の上限に達しました。"
					: stopReason === "max_turn_requests"
						? "ターンがモデルへのリクエストの上限に達しました。"
						: stopReason === "refusal"
							? "モデルが応答を拒否しました。"
							: undefined),
			usage: turnUsage,
			durationMs:
				this.turnStarted === undefined || this.writer.lineAt === undefined
					? undefined
					: Math.max(0, this.writer.lineAt - this.turnStarted),
			stopped: undefined,
			signedOut: refusal?.auth === true,
			when: "live",
			// One prompt, one turn: it answers the prompt that started it.
			answers: [send],
		});
		this.publishTurn();
	}

	private onRequest(
		method: string,
		id: JsonValue,
		params: JsonValue | undefined,
		message: JsonObject,
	): void {
		if (typeof id !== "string" && typeof id !== "number") return;
		if (method === ASK_PERMISSION && isJsonObject(params)) {
			return this.ask(
				"permission",
				id,
				permissionCard(params, this.options.cwd),
			);
		}
		if (this.cursor && isJsonObject(params)) {
			if (method === "cursor/ask_question") {
				const card = acpQuestionsCard(params);
				if (card !== undefined) return this.ask("cursor-question", id, card);
				// Nothing DevHub can draw: Cursor waits on an answer, so skip it.
				this.respond(id, { outcome: "skipped" });
				return this.writer.noticeOnce(
					"cursor/ask_question",
					"info",
					NOTICE_WORDS.unread(this.agent),
					`${this.name} asked a question DevHub could not read; it was skipped.`,
					params,
				);
			}
			if (method === "cursor/create_plan")
				return this.ask("cursor-plan", id, planCard(params));
		}
		// DevHub offered no files or terminals (`initialize`), and the agent
		// does both itself: anything else it asks (`fs/*`, `terminal/*`, an
		// extension DevHub does not read) is refused, and said.
		this.writer.write(
			JSON.stringify({
				jsonrpc: "2.0",
				id,
				error: unservedError(method),
			}),
		);
		this.writer.unserved(method, message);
	}

	/** Show the person what the CLI asked with `rpc`. */
	private ask(name: string, rpc: string | number, card: AcpRequestCard): void {
		const { subject, choices, reply, call } = card;
		this.endStreaming();
		this.cli.open.asked(
			{
				id: requestId(`${name}/${String(rpc)}/${String(this.prompts)}`),
				entry:
					call !== undefined && this.writer.entry(call) !== undefined
						? call
						: undefined,
				subject,
				choices,
			},
			reply,
			{ rpc, call },
		);
	}

	private onNotification(method: string, params: JsonValue | undefined): void {
		if (method !== "session/update") {
			// Cursor's fire-and-forget extensions carry nothing DevHub draws yet.
			if (
				this.cursor &&
				[
					"cursor/update_todos",
					"cursor/task",
					"cursor/generate_image",
				].includes(method)
			)
				return;
			return this.writer.undrawn(method, params);
		}
		const { kind, update } = sessionUpdate(params);
		// The CLI has the prompt's turn open from its first update of the prompt
		// running — never a session's past read back, which comes with no prompt.
		if (this.prompt !== undefined) this.writer.turnOpen(true);
		switch (kind) {
			case "agent_message_chunk":
				return this.chunk("text", update);
			case "agent_thought_chunk":
				return this.chunk("thinking", update);
			case "user_message_chunk":
				return this.userChunk(update);
			case "tool_call":
			case "tool_call_update":
				return this.toolCall(update, kind === "tool_call");
			case "plan":
				return this.plan(update);
			case "available_commands_update": {
				const commands = field(update, "availableCommands");
				this.commands = (Array.isArray(commands) ? commands : []).flatMap(
					(command): SlashCommand[] => {
						if (!isJsonObject(command)) return [];
						const name = stringField(command, "name");
						if (name === undefined) return [];
						const input = field(command, "input");
						return [
							{
								trigger: "/",
								name,
								description: stringField(command, "description") ?? "",
								argumentHint: isJsonObject(input)
									? stringField(input, "hint")
									: undefined,
								route: "message",
							},
						];
					},
				);
				if (this.commands.some((command) => command.name === GOAL_COMMAND))
					this.writer.noticeOnce(
						"own-goal",
						"info",
						NOTICE_WORDS.ownGoalNotUsed(this.agent),
						`${this.name} lists a /${GOAL_COMMAND} of its own; DevHub's is used.`,
						undefined,
					);
				return this.publishSession();
			}
			case "current_mode_update": {
				const mode = stringField(update, "currentModeId");
				if (mode !== undefined) this.settings.set("mode", mode);
				return this.publishSession();
			}
			case "config_option_update":
				this.settings.read(field(update, "configOptions"), undefined);
				return this.publishSession();
			case "usage_update":
				return this.usageUpdate(update);
			case "session_info_update":
				return;
			default:
				return this.writer.undrawn(kind, update);
		}
	}

	private endStreaming(): void {
		const streaming = this.streaming;
		if (streaming === undefined) return;
		this.streaming = undefined;
		const entry = this.writer.entry(streaming.id);
		if (entry?.kind !== "assistant") return;
		this.writer.emit({ type: "entry", entry: { ...entry, streaming: false } });
	}

	private chunk(kind: "text" | "thinking", update: JsonObject): void {
		const words = contentText(field(update, "content"));
		if (words === undefined || words.length === 0) return;
		const message = stringField(update, "messageId");
		if (kind === "text" && message !== undefined && isOpencodeMessage(message))
			this.replyNamed(message);
		const id =
			message === undefined
				? this.streaming?.kind === kind
					? this.streaming.id
					: this.nextId(kind)
				: entryId(`message/${message}/${kind}`);
		if (this.streaming?.id === id) {
			this.writer.emit({
				type: "text-delta",
				entry: id,
				block: 0,
				text: words,
			});
			return;
		}
		this.endStreaming();
		const existing = this.writer.entry(id);
		const before =
			existing?.kind === "assistant"
				? existing.blocks
						.map((block) =>
							block.kind === "text"
								? block.markdown
								: block.kind === "thinking"
									? block.text
									: "",
						)
						.join("")
				: "";
		const block: AssistantBlock =
			kind === "text"
				? { kind: "text", markdown: before + words }
				: { kind: "thinking", text: before + words };
		this.writer.emit({
			type: "entry",
			entry: {
				kind: "assistant",
				id,
				parent: null,
				blocks: [block],
				streaming: !this.loading,
			},
		});
		if (!this.loading) this.streaming = { id, kind };
	}

	/**
	 * A reply of a live turn named (`messageId`, on its text): the person's
	 * message of the turn can be cut before at it, being the reply's parent.
	 */
	private replyNamed(message: string): void {
		if (this.loading || this.prompt === undefined) return;
		const last = this.said.at(-1);
		if (last === undefined || last.cut !== undefined) return;
		last.cut = `${FORK_AT.reply}${message}`;
		const entry = this.writer.entry(last.id);
		if (entry?.kind === "user" && !entry.rewindable)
			this.writer.emit({
				type: "entry",
				entry: { ...entry, rewindable: true },
			});
	}

	/** The person's words, which ACP hands back only when it replays a session. */
	private userChunk(update: JsonObject): void {
		const content = field(update, "content");
		const words = contentText(content) ?? "";
		const image = contentImage(content);
		if (words === "" && image === undefined) return;
		this.endStreaming();
		const message = stringField(update, "messageId");
		const id =
			message === undefined
				? this.nextId("user")
				: entryId(`message/${message}/user`);
		const existing = this.writer.entry(id);
		const said = existing?.kind === "user" ? existing : undefined;
		const cut =
			message !== undefined && isOpencodeMessage(message)
				? `${FORK_AT.user}${message}`
				: undefined;
		if (!this.said.some((each) => each.id === id)) this.said.push({ id, cut });
		this.writer.emit({
			type: "entry",
			entry: {
				kind: "user",
				id,
				parent: null,
				text: (said?.text ?? "") + words,
				images: [...(said?.images ?? []), ...(image ? [image] : [])],
				// ACP hands back no word of whom DevHub wrote one for.
				origin: userOrigin(undefined, this.loading),
				rewindable: cut !== undefined || this.said[0]?.id === id,
			},
		});
	}

	private toolCall(update: JsonObject, first: boolean): void {
		const callId = needText(update, "toolCallId", "tool_call");
		const id = callEntry(callId);
		const existing = this.writer.entry(id);
		if (!first && existing?.kind !== "tool") {
			// An update of a call DevHub never saw start: drawn from what it says.
		} else if (first || existing === undefined) {
			this.endStreaming();
		}
		const was = existing?.kind === "tool" ? existing : undefined;
		const rawInput = field(update, "rawInput");
		const input: JsonValue =
			isJsonObject(rawInput) && Object.keys(rawInput).length > 0
				? rawInput
				: (was?.input ?? {});
		const status =
			toolStatus(stringField(update, "status")) ?? was?.status ?? "running";
		const output = acpToolOutput(
			field(update, "content"),
			field(update, "rawOutput"),
		);
		const change = toolChange(
			field(update, "content"),
			field(update, "rawOutput"),
		);
		const entry = toolEntry({
			id,
			parent: null,
			tool: stringField(update, "kind") ?? was?.tool ?? "other",
			title: stringField(update, "title") ?? was?.title ?? "tool",
			input,
			target: callTarget(input),
			status,
			output: output ?? was?.output,
			change: change ?? was?.change,
		});
		this.writer.emit({ type: "entry", entry });
	}

	private plan(update: JsonObject): void {
		const entries = field(update, "entries");
		const steps: PlanStep[] = (Array.isArray(entries) ? entries : []).flatMap(
			(step) => {
				if (!isJsonObject(step)) return [];
				const status = stringField(step, "status");
				return [
					{
						text: stringField(step, "content") ?? "",
						status:
							status === "completed" || status === "in_progress"
								? status
								: "pending",
					},
				];
			},
		);
		this.endStreaming();
		this.writer.emit({
			type: "entry",
			entry: {
				kind: "assistant",
				id: entryId(`plan/${String(this.prompts)}`),
				parent: null,
				blocks: [{ kind: "plan", steps }],
				streaming: false,
			},
		});
	}

	private usageUpdate(update: JsonObject): void {
		const used = countField(update, "used");
		const size = countField(update, "size");
		const cost = field(update, "cost");
		// A cancelled turn reports zero: nothing to say about the context then.
		if (used === 0) return;
		this.writer.usage({
			contextTokens: used,
			contextWindow: size,
			costUsd:
				isJsonObject(cost) && stringField(cost, "currency") === "USD"
					? countField(cost, "amount")
					: undefined,
		});
	}
}
