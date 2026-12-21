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
 * of the journal fold to the same transcript as the live run.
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

import {
	EMPTY_SESSION,
	TranscriptFold,
	entryId,
	requestId,
	type AssistantBlock,
	type ConversationEvent,
	type ConversationState,
	type EntryId,
	type FileDiff,
	type ImageRef,
	type JsonValue,
	type PendingRequest,
	type PlanStep,
	type RequestAnswer,
	type RequestChoice,
	type RequestId,
	type RequestSubject,
	type DropReason,
	type SentOrigin,
	type SessionFacts,
	type Setting,
	type SlashCommand,
	type ToolEntry,
	type ToolOutputPart,
	type ToolStatus,
	type Transcript,
	type Usage,
	TranscriptInvariantError,
	signInSaid,
} from "../../../../model/conversation.js";
import { OPENCODE_FORK_ARG } from "../resume.js";
import {
	RESTART_MARK,
	type AdapterStep,
	type ConversationCommand,
	type ProtocolAdapter,
	type RewindPlan,
	type SettingName,
} from "../protocolAdapter.js";
import {
	NOTICE_WORDS,
	noticeDetail,
	type NoticeWords,
} from "../../../../model/noticeWords.js";

/** The ACP version DevHub speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/**
 * The profile kinds an ACP connection is behind: `opencode` (`opencode acp`),
 * `cursor` (`cursor-agent acp`, which adds an `authenticate` step and its own
 * blocking requests, `cursor/ask_question` and `cursor/create_plan`), and
 * `acp`, any other agent that speaks the protocol, known only by what it
 * says of itself in `initialize`.
 */
export type AcpAgentKind = "opencode" | "cursor" | "acp";

export interface AcpAdapterOptions {
	readonly clientVersion: string;
	/** The Agent's working directory, which ACP wants absolute. */
	readonly cwd: string;
	/** A session to go on with (`session/load`), rather than a new one. */
	readonly resumeSessionId: string | undefined;
	readonly kind: AcpAgentKind;
}

/**
 * The line the host puts in the journal between the CLI a `/resume` stopped
 * and the one it started for `session` (`resumeSession`).
 */
export function opencodeResumeMark(session: string): string {
	return JSON.stringify({ type: "devhub_resume", session });
}

/**
 * The line the host puts in the journal between the CLI a rewind stopped and
 * the one it started (`rewind`): `fresh` when the cut is before the first
 * message, so there is nothing to keep and a new session is begun. Otherwise
 * the new CLI's first line is the fork's outcome (`OPENCODE_FORK_SCRIPT`).
 */
export function opencodeRewindMark(from: EntryId, fresh: boolean): string {
	return JSON.stringify({ type: "devhub_rewind", from, fresh });
}

/**
 * DevHub's own commands, offered beside the agent's: `/restart`, since only
 * DevHub can start the CLI again, and for OpenCode, whose past sessions
 * DevHub lists (`../opencode/sessions.ts`), `/resume`, since ACP has no
 * picker of its own.
 */
const RESUME_COMMAND: SlashCommand = {
	trigger: "/",
	name: "resume",
	description: "このワークスペースの以前のセッションを続ける",
	argumentHint: undefined,
	route: "resume",
};
const RESTART_COMMAND: SlashCommand = {
	trigger: "/",
	name: "restart",
	description: "セッションを再起動する: CLI を始め直す",
	argumentHint: undefined,
	route: "restart",
};

/** ACP's error code for a request refused for want of authentication (`auth_required`). */
const ACP_AUTH_REQUIRED = -32000;

/** How to sign Cursor in, in its documented command. */
const CURSOR_SIGN_IN =
	"このエージェントのマシンのターミナルで `cursor-agent login` を実行してサインインし (または CURSOR_API_KEY を設定し)、セッションを再起動してください。";

/** How to sign OpenCode in, in its documented command. */
const OPENCODE_SIGN_IN =
	"このエージェントのマシンのターミナルで `opencode auth login` を実行してサインインし (OpenCode Go なら OpenCode Go を選んで API キーを貼り付け)、セッションを再起動してください。";

type JsonObject = { readonly [key: string]: JsonValue };

type ClientMethod =
	| "initialize"
	| "authenticate"
	| "session/new"
	| "session/load"
	| "session/resume"
	| "session/prompt"
	| "session/set_config_option"
	| "session/set_mode";

interface OpenPermission {
	/** The JSON-RPC id the CLI asked with. */
	readonly rpc: string | number;
	readonly options: readonly { readonly id: string; readonly kind: string }[];
	readonly call: EntryId | undefined;
	/** Cursor's `cursor/ask_question` / `cursor/create_plan`: how an answer is built. */
	readonly cursor?:
		| {
				readonly kind: "questions";
				readonly questions: readonly {
					readonly id: string;
					readonly options: readonly {
						readonly id: string;
						readonly label: string;
					}[];
				}[];
		  }
		| { readonly kind: "plan" };
}

/** A thing the CLI sent in a shape DevHub does not read. */
class Unreadable extends Error {}

function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(object: JsonObject, key: string): JsonValue | undefined {
	return Object.hasOwn(object, key) ? object[key] : undefined;
}

function text(object: JsonObject, key: string): string | undefined {
	const value = field(object, key);
	return typeof value === "string" ? value : undefined;
}

function needText(object: JsonObject, key: string, where: string): string {
	const value = text(object, key);
	if (value === undefined) throw new Unreadable(`${where}.${key}: a string`);
	return value;
}

function count(object: JsonObject, key: string): number | undefined {
	const value = field(object, key);
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}

/** The text of an ACP content block, or nothing for a block that carries none. */
function contentText(block: JsonValue | undefined): string | undefined {
	if (!isObject(block)) return undefined;
	if (text(block, "type") === "text") return text(block, "text");
	if (text(block, "type") === "resource_link") return text(block, "uri");
	return undefined;
}

/** A unified diff of `oldText` to `newText`, whole-file, for a change ACP gives as both texts. */
export function wholeFileDiff(
	path: string,
	before: string | undefined,
	after: string,
): string {
	const lines = (value: string) =>
		value.length === 0 ? [] : value.replace(/\n$/u, "").split("\n");
	const old = before === undefined ? [] : lines(before);
	const now = lines(after);
	return [
		`--- ${before === undefined ? "/dev/null" : path}`,
		`+++ ${path}`,
		`@@ -${old.length === 0 ? 0 : 1},${old.length} +${now.length === 0 ? 0 : 1},${now.length} @@`,
		...old.map((line) => `-${line}`),
		...now.map((line) => `+${line}`),
		"",
	].join("\n");
}

function toolStatus(raw: string | undefined): ToolStatus | undefined {
	switch (raw) {
		case "pending":
		case "in_progress":
			return "running";
		case "completed":
			return "succeeded";
		case "failed":
			return "failed";
		default:
			return undefined;
	}
}

function choiceTone(kind: string): RequestChoice["tone"] {
	if (kind.startsWith("allow")) return "allow";
	if (kind.startsWith("reject")) return "deny";
	return "neutral";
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
	/** Its permission requests DevHub has not answered. */
	readonly open: Map<RequestId, OpenPermission>;
}

function newCliScope(): CliScope {
	return {
		calls: new Map(),
		asked: new Map(),
		open: new Map(),
	};
}

export class AcpAdapter implements ProtocolAdapter {
	private readonly fold = new TranscriptFold();
	private spent = false;
	private broken = false;
	private version: string | undefined;

	/**
	 * What DevHub knows of the agent process running now; a new one (a restart, a
	 * rewind) replaces this whole.
	 */
	private cli = newCliScope();

	// What DevHub said (from `sent`).
	private nextRpcId = 0;
	/** The prompt running now, by its call id: what the conversation names it (`UserEntry.send`). */
	private prompt: string | undefined;
	private prompts = 0;
	/** The answer DevHub gave each permission, by the call it was about. */
	private readonly refused = new Set<EntryId>();
	/**
	 * The person's messages of the session, in order, each with where a
	 * rewind cuts it (`OPENCODE_FORK_SCRIPT`'s `user:` or `reply:`) once
	 * OpenCode has named one: the message's own id on a replay, its first
	 * reply's in a live turn.
	 */
	private readonly said: { id: EntryId; cut: string | undefined }[] = [];
	/** The message a rewind takes the conversation back to before, until its fork is known. */
	private rewinding: EntryId | undefined;

	// What the CLI said (from `received`).
	private session: string | undefined;
	/** `agentInfo.title` (else `.name`) of `initialize`, for an agent of kind `acp`. */
	private agentName: string | undefined;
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
	/** `session/resume` (a restart) or `session/load` (a `/resume`) to make once greeted. */
	private reopen: { readonly how: "resume" | "load"; readonly session: string };
	private settings: {
		model: Setting;
		effort: Setting;
		mode: Setting;
	} = {
		model: EMPTY_SESSION.model,
		effort: EMPTY_SESSION.effort,
		mode: EMPTY_SESSION.mode,
	};
	private effortOption: string | undefined;
	private commands: readonly SlashCommand[] = [];
	/** The entry streaming now, and the kind of block it streams. */
	private streaming:
		| { readonly id: EntryId; readonly kind: "text" | "thinking" }
		| undefined;
	private loading = false;
	private turnStarted: number | undefined;
	private usage: Usage | undefined;
	private entries = 0;
	private readonly noticed = new Set<string>();

	private events: ConversationEvent[] = [];
	private writes: string[] = [];

	constructor(private readonly options: AcpAdapterOptions) {
		this.reopen =
			options.resumeSessionId === undefined
				? { how: "load", session: "" }
				: { how: "load", session: options.resumeSessionId };
	}

	get transcript(): Transcript {
		return this.fold.snapshot();
	}

	private get current(): Transcript {
		return this.fold.current;
	}

	// -------------------------------------------------------------------------
	// The port.

	opening(): readonly string[] {
		return this.lines(() => this.initialize());
	}

	private initialize(): void {
		this.call("initialize", {
			protocolVersion: ACP_PROTOCOL_VERSION,
			// DevHub neither reads nor writes files for the agent, nor runs
			// its terminals: the agent does both itself, in the Workspace it
			// was started in (`onRequest` refuses any such request).
			clientCapabilities: {
				fs: { readTextFile: false, writeTextFile: false },
				terminal: false,
			},
			clientInfo: {
				name: "devhub",
				title: "DevHub",
				version: this.options.clientVersion,
			},
		});
	}

	encode(command: ConversationCommand): readonly string[] {
		return this.lines(() => {
			this.refuseIfBroken();
			switch (command.kind) {
				case "send":
					return this.send(command.text, command.images, command.origin);
				case "interrupt":
					if (this.session === undefined || this.prompt === undefined) {
						throw new Error(`no ${this.name} turn is running to interrupt`);
					}
					return this.notify("session/cancel", { sessionId: this.session });
				case "answer":
					return this.answer(command.request, command.answer);
				case "instruct":
					throw new Error(`${this.name}'s subagents take no messages over ACP`);
				case "stop-task":
					throw new Error(`${this.name} reports no background tasks over ACP`);
				case "background":
					throw new Error(
						`${this.name} has no way over ACP to move a call to the background`,
					);
				case "mcp":
					throw new Error(`${this.name} reports no MCP servers over ACP`);
				case "goal":
					throw new Error(`${this.name} has no goal over ACP`);
			}
		});
	}

	private send(
		words: string,
		images: readonly ImageRef[],
		_origin: SentOrigin,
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
					data: image.source.kind === "data" ? image.source.base64 : "",
				})),
			],
		});
	}

	private answer(request: RequestId, answer: RequestAnswer): void {
		const open = this.cli.open.get(request);
		if (open === undefined) {
			throw new Error(
				`${request} is not a question ${this.name} is waiting on`,
			);
		}
		if (open.cursor?.kind === "questions") {
			if (answer.kind !== "answers")
				throw new Error("Cursor's questions are answered with answers");
			const answers = open.cursor.questions.flatMap((question) => {
				const given = answer.values[question.id];
				const labels =
					given === undefined
						? []
						: typeof given === "string"
							? [given]
							: given;
				const selectedOptionIds = labels.flatMap((label) => {
					const option = question.options.find(
						(candidate) => candidate.label === label || candidate.id === label,
					);
					return option === undefined ? [] : [option.id];
				});
				return selectedOptionIds.length === 0
					? []
					: [{ questionId: question.id, selectedOptionIds }];
			});
			this.writes.push(
				JSON.stringify({
					jsonrpc: "2.0",
					id: open.rpc,
					result: {
						outcome:
							answers.length === 0
								? { outcome: "skipped" }
								: { outcome: "answered", answers },
					},
				}),
			);
			return;
		}
		if (answer.kind !== "choice") {
			throw new Error(
				`a ${this.name} permission is answered with one of its choices`,
			);
		}
		if (open.cursor?.kind === "plan") {
			this.writes.push(
				JSON.stringify({
					jsonrpc: "2.0",
					id: open.rpc,
					result: {
						outcome:
							answer.choiceId === "accept"
								? { outcome: "accepted" }
								: answer.choiceId === "reject"
									? {
											outcome: "rejected",
											...(answer.text ? { reason: answer.text } : {}),
										}
									: { outcome: "cancelled" },
					},
				}),
			);
			return;
		}
		if (!open.options.some((option) => option.id === answer.choiceId)) {
			throw new Error(
				`${answer.choiceId} is not one of the choices ${this.name} offered`,
			);
		}
		this.writes.push(
			JSON.stringify({
				jsonrpc: "2.0",
				id: open.rpc,
				result: {
					outcome: { outcome: "selected", optionId: answer.choiceId },
				},
			}),
		);
	}

	configure(which: SettingName, id: string): AdapterStep {
		this.refuseIfSpent();
		if (!this.settings[which].choices.some((choice) => choice.id === id)) {
			throw new Error(`${id} is not a ${which} this ${this.name} offers`);
		}
		if (this.session === undefined) {
			throw new Error(`${this.name} has no session open yet`);
		}
		const session = this.session;
		return this.step(undefined, () => {
			if (which === "mode") {
				this.call("session/set_mode", { sessionId: session, modeId: id });
			} else {
				this.call("session/set_config_option", {
					sessionId: session,
					configId: which === "model" ? "model" : this.effortOption,
					value: id,
				});
			}
		});
	}

	rewind(message: EntryId): RewindPlan {
		this.refuseIfSpent();
		// ACP has no request that takes turns back: OpenCode's is its own
		// server's fork (`OPENCODE_FORK_SCRIPT`), and no other agent has one.
		if (this.options.kind !== "opencode")
			throw new Error(
				`${this.name} cannot be rewound: ACP has no request for it`,
			);
		this.refuseUnlessIdle("rewind");
		const at = this.said.findIndex((each) => each.id === message);
		const cut = this.said[at]?.cut;
		if (at < 0 || (at > 0 && cut === undefined) || this.session === undefined) {
			throw new Error(`${message} is not a message ${this.name} can rewind to`);
		}
		if (at === 0) {
			return {
				kind: "restart",
				session: [],
				mark: [opencodeRewindMark(message, true)],
			};
		}
		return {
			kind: "restart",
			session: [OPENCODE_FORK_ARG, this.session, cut!],
			mark: [opencodeRewindMark(message, false)],
		};
	}

	private refuseUnlessIdle(what: string): void {
		const { state, requests } = this.current;
		if (
			this.broken ||
			state.phase !== "ready" ||
			state.turn !== "none" ||
			requests.length > 0
		) {
			throw new Error(
				`the ${this.name} conversation is not idle, so it cannot ${what} now`,
			);
		}
	}

	resumeSession(session: string, history: readonly string[]): RewindPlan {
		// Only OpenCode's past sessions are listed (`../opencode/sessions.ts`).
		if (this.options.kind !== "opencode")
			throw new Error(
				`DevHub lists no past sessions of ${this.name} to go on with`,
			);
		if (history.length > 0) {
			throw new Error(
				"OpenCode hands back a session's past itself: a resume takes no history",
			);
		}
		this.refuseIfSpent();
		this.refuseUnlessIdle("go on with another session");
		return {
			kind: "restart",
			session: [],
			mark: [opencodeResumeMark(session)],
		};
	}

	restart(): RewindPlan & { readonly kind: "restart" } {
		this.refuseIfSpent();
		// An ACP agent takes no session on its command line: the new one is
		// handed the session in the handshake (`openSession`).
		return { kind: "restart", session: [], mark: [RESTART_MARK] };
	}

	sent(line: string, at?: number): AdapterStep {
		return this.step(at, () => this.noteSent(line));
	}

	received(line: string, at?: number): AdapterStep {
		return this.step(at, () => {
			try {
				this.dispatch(line);
			} catch (error: unknown) {
				if (!(error instanceof TranscriptInvariantError)) throw error;
				this.invariantBroken(line, error);
			}
		});
	}

	// -------------------------------------------------------------------------
	// Plumbing.

	/**
	 * A line whose events do not fold into the transcript (its invariants,
	 * `TranscriptInvariantError`): what it carried before the break stands,
	 * the rest of it is skipped, and the conversation goes on — logged every
	 * time, said in the transcript once per kind of line, as Claude's
	 * adapter does (`oddity`). Never silent, never the conversation's end.
	 */
	private invariantBroken(line: string, error: TranscriptInvariantError): void {
		let kind = "line";
		let raw: JsonValue | undefined = line.slice(0, 2000);
		try {
			const parsed = JSON.parse(line) as unknown;
			if (
				typeof parsed === "object" &&
				parsed !== null &&
				!Array.isArray(parsed)
			) {
				const message = parsed as Record<string, unknown>;
				raw = parsed as JsonValue;
				const named = message["method"] ?? message["type"];
				kind =
					typeof named === "string"
						? named
						: message["id"] === undefined
							? "line"
							: "reply";
			}
		} catch {
			// Not JSON: said as a line.
		}
		console.warn(
			`[devhub] ${this.name}: a "${kind}" line does not fold into the transcript, skipped; the conversation goes on: ${error.message}`,
		);
		const key = `invariant/${kind}`;
		if (this.noticed.has(key)) return;
		this.noticed.add(key);
		this.notice(
			"warning",
			NOTICE_WORDS.skipped(this.agent),
			`${this.name} sent a "${kind}" line DevHub could not follow (${error.message}); DevHub skipped it`,
			raw,
			true,
		);
	}

	private refuseIfSpent(): void {
		if (this.spent) {
			throw new Error(
				`this ${this.name} adapter is spent: an earlier line broke it, and it takes nothing further`,
			);
		}
	}

	private refuseIfBroken(): void {
		if (this.broken) {
			throw new Error(
				`the ${this.name} conversation is broken and takes no more commands`,
			);
		}
	}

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
		this.writes = [];
		this.lineAt = at;
		work();
		this.spent = false;
		return { events: this.events, replies: this.writes };
	}

	private lines(work: () => void): readonly string[] {
		this.refuseIfSpent();
		this.events = [];
		this.writes = [];
		work();
		if (this.events.length > 0) {
			throw new Error(`encoding a ${this.name} command produced events`);
		}
		return this.writes;
	}

	private emit(event: ConversationEvent): void {
		this.fold.apply(event);
		this.events.push(event);
		// The fold's ledger broke and was rebuilt (`ledgerBreakSaying`):
		// logged and said every time.
		for (const broke of this.fold.takeLedgerBreaks()) {
			console.warn(`[devhub] ${this.name}: ${broke}`);
			this.notice(
				"error",
				NOTICE_WORDS.ledgerBroke(this.agent),
				`${this.name}: ${broke}`,
				undefined,
			);
		}
	}

	private setState(state: ConversationState): void {
		this.emit({
			type: "state",
			state,
			...(this.lineAt === undefined ? {} : { at: this.lineAt }),
		});
	}

	private call(method: ClientMethod, params: unknown): void {
		const id = this.nextRpcId;
		this.nextRpcId += 1;
		this.writes.push(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
	}

	private notify(method: string, params: unknown): void {
		this.writes.push(JSON.stringify({ jsonrpc: "2.0", method, params }));
	}

	private nextId(prefix: string): EntryId {
		this.entries += 1;
		return entryId(`${prefix}/${String(this.entries)}`);
	}

	/**
	 * Says `words` in the transcript. `said` is the program's account of it
	 * (DevHub's own, or the agent's text) and `raw` the event: the notice's
	 * detail, never drawn; `said` is logged unless it is only information.
	 */
	private notice(
		level: "info" | "warning" | "error",
		words: NoticeWords,
		said: string | undefined,
		raw?: JsonValue,
		/** The caller logged it already, in its own words. */
		logged = false,
	): void {
		if (said !== undefined && level !== "info" && !logged)
			console.warn(`[devhub] ${said}`);
		this.endStreaming();
		this.emit({
			type: "entry",
			entry: {
				kind: "notice",
				id: this.nextId("notice"),
				parent: null,
				level,
				text: words.text,
				...(words.quoted === undefined ? {} : { quoted: words.quoted }),
				detail: noticeDetail(said, raw),
			},
		});
	}

	private noticeOnce(
		key: string,
		words: NoticeWords,
		said: string | undefined,
		raw: JsonValue | undefined,
		level: "info" | "warning" = "info",
	) {
		if (this.noticed.has(key)) return;
		this.noticed.add(key);
		this.notice(level, words, said, raw);
	}

	/** The agent, as the transcript's sentences name it. */
	private get agent(): string {
		switch (this.options.kind) {
			case "cursor":
				return "Cursor";
			case "opencode":
				return "OpenCode";
			default:
				return this.agentName ?? "エージェント";
		}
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
		switch (this.options.kind) {
			case "cursor":
				return CURSOR_SIGN_IN;
			case "opencode":
				return OPENCODE_SIGN_IN;
			case "acp": {
				const offered =
					this.authMethods.length === 0
						? "`initialize` でサインイン方法を示していません。"
						: `示しているサインイン方法: ${this.authMethods
								.map(
									(method) =>
										`\`${method.id}\` (${[method.name, method.description]
											.filter((part) => part !== undefined && part !== "")
											.join(": ")})`,
								)
								.join(", ")}。`;
				return `${offered}このエージェントのマシンのターミナルで、そのエージェントの説明書どおりにサインインし、セッションを再起動してください。`;
			}
		}
	}

	/** The agent as it named itself in `initialize`, else its kind's program. */
	private get name(): string {
		const base =
			this.agentName ??
			(this.options.kind === "cursor"
				? "cursor-agent"
				: this.options.kind === "opencode"
					? "opencode"
					: "the ACP agent");
		return this.version === undefined ? base : `${base} ${this.version}`;
	}

	private publishSession(): void {
		const session: SessionFacts = {
			...this.current.session,
			agentVersion: this.version,
			sessionId: this.session,
			cwd: this.options.cwd,
			model: this.settings.model,
			effort: this.settings.effort,
			mode: this.settings.mode,
			commands: [
				...this.commands,
				...(this.options.kind === "opencode"
					? [RESUME_COMMAND, RESTART_COMMAND]
					: [RESTART_COMMAND]
				).filter(
					(own) => !this.commands.some((command) => command.name === own.name),
				),
			],
			canRewind: this.options.kind === "opencode",
			goals: undefined,
		};
		if (JSON.stringify(session) !== JSON.stringify(this.current.session))
			this.emit({ type: "session", session });
	}

	private publishTurn(): void {
		const { state } = this.current;
		if (state.phase !== "ready") return;
		const turn = this.prompt === undefined ? "none" : "running";
		if (state.turn !== turn) this.setState({ phase: "ready", turn });
	}

	// -------------------------------------------------------------------------
	// What DevHub wrote.

	private noteSent(line: string): void {
		if (line === RESTART_MARK) return;
		const message = JSON.parse(line) as JsonObject;
		const id = field(message, "id");
		const method = text(message, "method");
		if (typeof id === "number")
			this.nextRpcId = Math.max(this.nextRpcId, id + 1);
		if (method === undefined) {
			// An answer to a request of the CLI's: a permission.
			const request = [...this.cli.open].find(([, each]) => each.rpc === id);
			if (request === undefined) return;
			this.cli.open.delete(request[0]);
			const result = field(message, "result");
			const outcome = isObject(result) ? field(result, "outcome") : undefined;
			const chosen = isObject(outcome) ? text(outcome, "optionId") : undefined;
			const kind = request[1].options.find((each) => each.id === chosen)?.kind;
			if (kind?.startsWith("reject") === true && request[1].call !== undefined)
				this.refused.add(request[1].call);
			this.emit({ type: "request-closed", request: request[0] });
			return;
		}
		const params = field(message, "params");
		if (id === undefined || typeof id === "object") return;
		this.cli.calls.set(String(id), method as ClientMethod);
		if (method === "session/prompt" && isObject(params)) {
			const send = String(id);
			this.prompt = send;
			this.prompts += 1;
			this.turnStarted = this.lineAt;
			this.endStreaming();
			const prompt = field(params, "prompt");
			const blocks = Array.isArray(prompt) ? prompt : [];
			const images: ImageRef[] = blocks.flatMap((block) =>
				isObject(block) && text(block, "type") === "image"
					? [
							{
								mediaType: text(block, "mimeType") ?? "image/png",
								source: { kind: "data", base64: text(block, "data") ?? "" },
								label: "image",
							},
						]
					: [],
			);
			const entry = entryId(`prompt/${String(this.prompts)}`);
			this.said.push({ id: entry, cut: undefined });
			this.emit({
				type: "entry",
				entry: {
					kind: "user",
					id: entry,
					parent: null,
					text: blocks.flatMap((block) => contentText(block) ?? []).join("\n"),
					images,
					origin: "person",
					// The first message is cut before by beginning anew; a
					// later one once OpenCode names a reply to it.
					rewindable: this.said.length === 1,
					send,
				},
			});
			// Taken, and nothing said of it until the turn's first update.
			this.emit({ type: "unread", sends: [send] });
			this.publishTurn();
		}
		if (
			(method === "session/set_config_option" ||
				method === "session/set_mode") &&
			isObject(params)
		) {
			const which: SettingName =
				method === "session/set_mode"
					? "mode"
					: text(params, "configId") === "model"
						? "model"
						: "effort";
			const value =
				text(params, method === "session/set_mode" ? "modeId" : "value") ?? "";
			this.cli.asked.set(String(id), { which, value });
		}
	}

	// -------------------------------------------------------------------------
	// What the CLI printed.

	private dispatch(line: string): void {
		if (line === RESTART_MARK) return this.takeRestart(undefined);
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			return this.noticeOnce(
				"line",
				NOTICE_WORDS.unread(this.agent),
				`${this.name} printed a line that is not JSON; DevHub read past it.`,
				line.slice(0, 2000),
			);
		}
		if (!isObject(message)) return;
		if (text(message, "type") === "devhub_resume") {
			return this.takeRestart(needText(message, "session", "devhub_resume"));
		}
		if (text(message, "type") === "devhub_rewind") {
			return this.takeRewind(
				entryId(needText(message, "from", "devhub_rewind")),
				field(message, "fresh") === true,
			);
		}
		if (text(message, "type") === "devhub_forked") {
			return this.forked(needText(message, "session", "devhub_forked"));
		}
		if (text(message, "type") === "devhub_fork_failed") {
			return this.forkFailed(text(message, "reason") ?? "");
		}
		try {
			const method = text(message, "method");
			const id = field(message, "id");
			if (method === undefined) return this.onReply(id, message);
			const params = field(message, "params");
			if (id === undefined) return this.onNotification(method, params);
			return this.onRequest(method, id, params, message);
		} catch (error) {
			if (!(error instanceof Unreadable)) throw error;
			this.noticeOnce(
				`shape/${error.message}`,
				NOTICE_WORDS.unread(this.agent),
				`${this.name} sent something DevHub does not read at \`${error.message}\`; DevHub read past it.`,
				message,
			);
		}
	}

	/**
	 * The prompt running will never be answered: the CLI that took it is gone,
	 * or opened its session afresh. Named (`Transcript.dropped`).
	 */
	private dropPrompt(reason: DropReason): void {
		if (this.prompt === undefined) return;
		this.read();
		this.turnOpen(false);
		this.emit({ type: "dropped", sends: [this.prompt], reason });
		this.prompt = undefined;
	}

	/**
	 * Whether the CLI has the prompt's turn open (`Transcript.turnOpen`): from
	 * its first update of the prompt running — never a session's past read
	 * back, which comes with no prompt — to its end. Said on a change only.
	 */
	private turnOpen(open: boolean): void {
		if (this.current.turnOpen !== open) this.emit({ type: "turn-open", open });
	}

	/** The CLI said something of the prompt it took, or is done with it: no longer unread. */
	private read(): void {
		if (this.current.unread.length > 0)
			this.emit({ type: "unread", sends: [] });
	}

	private takeRestart(session: string | undefined): void {
		this.broken = false;
		this.endStreaming();
		this.dropPrompt("restart");
		this.emit({ type: "restarted" });
		if (session === undefined)
			this.notice("info", NOTICE_WORDS.restarted(), undefined, undefined);
		this.cli = newCliScope();
		if (session !== undefined) {
			this.reopen = { how: "load", session };
		} else if (this.session !== undefined) {
			this.reopen = { how: "resume", session: this.session };
		}
		this.setState({ phase: "ready", turn: "rewinding" });
		this.initialize();
	}

	/**
	 * The host stopped the CLI to take the conversation back to before
	 * `from` and started it again: on a new session when `fresh`, otherwise on
	 * the fork its first line names (`forked`), or, when the fork failed, on
	 * the session as it was.
	 */
	private takeRewind(from: EntryId, fresh: boolean): void {
		this.broken = false;
		this.endStreaming();
		this.cli = newCliScope();
		this.dropPrompt("rewind");
		if (fresh) {
			this.rewound(from);
			this.session = undefined;
			this.reopen = { how: "load", session: "" };
		} else {
			this.rewinding = from;
			if (this.session !== undefined)
				this.reopen = { how: "resume", session: this.session };
		}
		this.setState({ phase: "ready", turn: "rewinding" });
		this.initialize();
	}

	private forked(session: string): void {
		const from = this.rewinding;
		if (from === undefined) return;
		this.rewinding = undefined;
		this.rewound(from);
		// The fork holds what came before `from` already: going on with it
		// replays nothing.
		this.reopen = { how: "resume", session };
		this.usage = undefined;
	}

	private forkFailed(reason: string): void {
		if (this.rewinding === undefined) return;
		this.rewinding = undefined;
		this.notice(
			"warning",
			NOTICE_WORDS.rewindFailed(this.agent),
			`${this.name} could not rewind: ${reason || "the session fork failed"}`,
			undefined,
		);
	}

	private rewound(from: EntryId): void {
		const at = this.said.findIndex((each) => each.id === from);
		if (at >= 0) this.said.splice(at);
		this.emit({ type: "rewound", from });
	}

	private onReply(id: JsonValue | undefined, message: JsonObject): void {
		if (id === undefined || id === null || typeof id === "object") return;
		const key = String(id);
		const method = this.cli.calls.get(key);
		if (method === undefined) return;
		this.cli.calls.delete(key);
		const error = field(message, "error");
		if (error !== undefined) return this.onError(method, key, error);
		const result = field(message, "result");
		const body = isObject(result) ? result : {};
		switch (method) {
			case "initialize": {
				const info = field(body, "agentInfo");
				if (isObject(info)) {
					this.version = text(info, "version");
					if (this.options.kind === "acp")
						this.agentName = text(info, "title") ?? text(info, "name");
				}
				const methods = field(body, "authMethods");
				this.authMethods = (Array.isArray(methods) ? methods : []).flatMap(
					(method) => {
						if (!isObject(method)) return [];
						const id = text(method, "id");
						return id === undefined
							? []
							: [
									{
										id,
										name: text(method, "name"),
										description: text(method, "description"),
									},
								];
					},
				);
				const capabilities = field(body, "agentCapabilities");
				const sessions = isObject(capabilities)
					? field(capabilities, "sessionCapabilities")
					: undefined;
				const resume = isObject(sessions)
					? field(sessions, "resume")
					: undefined;
				this.canResume = resume !== undefined && resume !== null;
				this.canLoad =
					isObject(capabilities) && field(capabilities, "loadSession") === true;
				const version = field(body, "protocolVersion");
				if (version !== ACP_PROTOCOL_VERSION) {
					// The agent answered with a version DevHub does not speak:
					// the specification has the client disconnect.
					this.broken = true;
					this.publishSession();
					this.setState({
						phase: "broken",
						failure: {
							code: "refused",
							detail: `${this.name} speaks ACP protocol version ${JSON.stringify(version ?? null)}; DevHub speaks version ${String(ACP_PROTOCOL_VERSION)} only`,
						},
					});
					return;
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
				if (method === "session/new")
					this.session = needText(body, "sessionId", "session/new");
				else this.session = this.reopen.session;
				this.loading = false;
				this.endStreaming();
				this.readSettings(field(body, "configOptions"), field(body, "modes"));
				this.publishSession();
				this.dropPrompt("session_reloaded");
				this.setState({ phase: "ready", turn: "none" });
				return;
			}
			case "session/prompt":
				return this.endTurn(
					key,
					text(body, "stopReason"),
					field(body, "usage"),
				);
			case "session/set_config_option":
			case "session/set_mode": {
				const asked = this.cli.asked.get(key);
				this.cli.asked.delete(key);
				if (field(body, "configOptions") !== undefined)
					this.readSettings(field(body, "configOptions"), undefined);
				else if (asked !== undefined) {
					this.settings[asked.which] = {
						...this.settings[asked.which],
						current: asked.value,
					};
				}
				this.publishSession();
				return;
			}
		}
	}

	private openSession(): void {
		const cwd = this.options.cwd;
		if (this.session === undefined && this.reopen.session === "") {
			this.call("session/new", { cwd, mcpServers: [] });
			return;
		}
		const { how, session } = this.reopen;
		if (how === "resume" ? !this.canResume : !this.canLoad) {
			// The agent did not advertise the request that would go on with
			// the session (`sessionCapabilities.resume`, `loadSession`): a
			// new session is begun, and said so.
			this.notice(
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
				this.emit({ type: "session-switched", session });
				this.usage = undefined;
				this.said.length = 0;
			}
			this.loading = true;
			this.call("session/load", { sessionId: session, cwd, mcpServers: [] });
		} else {
			this.call("session/resume", { sessionId: session, cwd, mcpServers: [] });
		}
	}

	private onError(method: ClientMethod, key: string, error: JsonValue): void {
		const words = isObject(error)
			? (text(error, "message") ?? JSON.stringify(error))
			: JSON.stringify(error);
		// ACP's own signal first (`auth_required`, -32000), else the
		// provider's words (`signInSaid`).
		const auth =
			(isObject(error) && error["code"] === ACP_AUTH_REQUIRED) ||
			signInSaid(words);
		switch (method) {
			case "initialize":
			case "authenticate":
			case "session/new":
			case "session/load":
			case "session/resume":
				this.broken = true;
				this.endStreaming();
				this.setState({
					phase: "broken",
					failure: {
						code: auth ? "not_signed_in" : "refused",
						detail: auth
							? `${this.name} はサインインしていません: ${sentence(words)}。${this.signIn}`
							: `${this.name} が \`${method}\` を拒否しました: ${words}`,
					},
				});
				return;
			case "session/prompt":
				this.notice(
					"error",
					auth
						? NOTICE_WORDS.signedOut(this.agent, words)
						: NOTICE_WORDS.agentError(this.agent, words),
					auth ? `${words}. ${this.signIn}` : words,
					error,
				);
				this.endTurn(key, "failed", undefined, words);
				// The provider refused the turn for want of a sign-in: the same
				// stop as one at the session's opening, which Retry gets past
				// once the person has signed in again.
				if (auth) {
					this.broken = true;
					this.setState({
						phase: "broken",
						failure: {
							code: "not_signed_in",
							detail: `${this.name} はサインインしていません: ${sentence(words)}。${this.signIn}`,
						},
					});
				}
				return;
			case "session/set_config_option":
			case "session/set_mode":
				this.cli.asked.delete(key);
				this.notice(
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
		detail?: string,
	): void {
		if (this.prompt !== key) return;
		const send = this.prompt;
		this.read();
		this.turnOpen(false);
		this.prompt = undefined;
		this.endStreaming();
		this.interruptOpenCalls(stopReason === "cancelled");
		for (const [request] of this.cli.open) {
			this.emit({ type: "request-closed", request });
		}
		this.cli.open.clear();
		const tokens = isObject(usage) ? usage : undefined;
		const turnUsage: Usage | undefined =
			tokens === undefined
				? undefined
				: {
						inputTokens: count(tokens, "inputTokens"),
						outputTokens: count(tokens, "outputTokens"),
						cachedInputTokens: count(tokens, "cachedReadTokens"),
						contextTokens: undefined,
						contextWindow: undefined,
						costUsd: undefined,
						rateLimits: undefined,
					};
		const outcome =
			stopReason === "cancelled"
				? "interrupted"
				: stopReason === "failed" || stopReason === "refusal"
					? "failed"
					: "completed";
		this.emit({
			type: "entry",
			entry: {
				kind: "turn-end",
				id: entryId(`turn-end/${key}`),
				outcome,
				detail:
					detail ??
					(stopReason === "max_tokens"
						? "モデルが出力の上限に達しました。"
						: stopReason === "max_turn_requests"
							? "ターンがモデルへのリクエストの上限に達しました。"
							: stopReason === "refusal"
								? "モデルが応答を拒否しました。"
								: undefined),
				usage: turnUsage,
				durationMs:
					this.turnStarted === undefined || this.lineAt === undefined
						? undefined
						: Math.max(0, this.lineAt - this.turnStarted),
				limit: undefined,
				// One prompt, one turn: it answers the prompt that started it.
				answers: [send],
			},
		});
		this.publishTurn();
	}

	/** Calls still running when the turn ended were stopped with it. */
	private interruptOpenCalls(cancelled: boolean): void {
		for (const entry of this.current.entries) {
			if (entry.kind !== "tool" || entry.status !== "running") continue;
			this.emit({
				type: "entry",
				entry: { ...entry, status: cancelled ? "interrupted" : "failed" },
			});
		}
	}

	private readSettings(
		configOptions: JsonValue | undefined,
		modes: JsonValue | undefined,
	): void {
		if (Array.isArray(configOptions)) {
			for (const option of configOptions) {
				if (!isObject(option)) continue;
				const category = text(option, "category") ?? text(option, "id");
				const which: SettingName | undefined =
					category === "model"
						? "model"
						: category === "mode"
							? "mode"
							: category === "thought_level"
								? "effort"
								: undefined;
				if (which === undefined) continue;
				if (which === "effort") this.effortOption = text(option, "id");
				const choices = field(option, "options");
				this.settings[which] = {
					current: text(option, "currentValue"),
					choices: (Array.isArray(choices) ? choices : []).flatMap((choice) => {
						if (!isObject(choice)) return [];
						const value = text(choice, "value");
						if (value === undefined) return [];
						const detail = text(choice, "description");
						return [
							{
								id: value,
								label: text(choice, "name") ?? value,
								...(detail === undefined ? {} : { detail }),
							},
						];
					}),
				};
			}
		}
		// The older `modes` shape, which ACP keeps beside config options.
		if (isObject(modes) && this.settings.mode.choices.length === 0) {
			const available = field(modes, "availableModes");
			this.settings.mode = {
				current: text(modes, "currentModeId"),
				choices: (Array.isArray(available) ? available : []).flatMap((mode) =>
					isObject(mode) && text(mode, "id") !== undefined
						? [
								{
									id: text(mode, "id")!,
									label: text(mode, "name") ?? text(mode, "id")!,
								},
							]
						: [],
				),
			};
		}
	}

	private onRequest(
		method: string,
		id: JsonValue,
		params: JsonValue | undefined,
		message: JsonObject,
	): void {
		if (typeof id !== "string" && typeof id !== "number") return;
		if (method === "session/request_permission" && isObject(params)) {
			return this.askPermission(id, params);
		}
		if (this.cursor && isObject(params)) {
			if (method === "cursor/ask_question")
				return this.askQuestions(id, params);
			if (method === "cursor/create_plan") return this.askPlan(id, params);
		}
		// DevHub offered no files or terminals (`initialize`), and the agent
		// does both itself: anything else it asks (`fs/*`, `terminal/*`, an
		// extension DevHub does not read) is refused, and said.
		this.writes.push(
			JSON.stringify({
				jsonrpc: "2.0",
				id,
				error: { code: -32601, message: `DevHub does not offer ${method}` },
			}),
		);
		this.noticeOnce(
			`request/${method}`,
			NOTICE_WORDS.requestRefused(this.agent),
			`${this.name} asked DevHub for \`${method}\`, which DevHub does not offer; it was refused.`,
			message,
			"warning",
		);
	}

	/** Cursor's `cursor/ask_question`: multiple-choice questions the agent waits on. */
	private askQuestions(rpc: string | number, params: JsonObject): void {
		const raw = field(params, "questions");
		if (!Array.isArray(raw))
			throw new Unreadable("cursor/ask_question.questions");
		const asked = raw.flatMap((question) => {
			if (!isObject(question)) return [];
			const id = text(question, "id");
			const prompt = text(question, "prompt");
			const options = field(question, "options");
			if (id === undefined || prompt === undefined || !Array.isArray(options))
				return [];
			return [
				{
					id,
					prompt,
					multi: field(question, "allowMultiple") === true,
					options: options.flatMap((option) =>
						isObject(option) && text(option, "id") !== undefined
							? [
									{
										id: text(option, "id")!,
										label: text(option, "label") ?? text(option, "id")!,
									},
								]
							: [],
					),
				},
			];
		});
		const usable = asked.filter((question) => question.options.length > 0);
		if (usable.length === 0) {
			// Nothing DevHub can draw: Cursor waits on an answer, so skip it.
			this.writes.push(
				JSON.stringify({
					jsonrpc: "2.0",
					id: rpc,
					result: { outcome: { outcome: "skipped" } },
				}),
			);
			this.noticeOnce(
				"cursor/ask_question",
				NOTICE_WORDS.unread(this.agent),
				`${this.name} asked a question DevHub could not read; it was skipped.`,
				params,
			);
			return;
		}
		const title = text(params, "title") ?? "Question";
		const id = requestId(
			`cursor-question/${String(rpc)}/${String(this.prompts)}`,
		);
		this.cli.open.set(id, {
			rpc,
			options: [],
			call: undefined,
			cursor: {
				kind: "questions",
				questions: asked.map((q) => ({ id: q.id, options: q.options })),
			},
		});
		this.endStreaming();
		this.emit({
			type: "request-opened",
			request: {
				id,
				entry: undefined,
				subject: {
					kind: "question",
					questions: asked.map((q) => ({
						id: q.id,
						header: title,
						text: q.prompt,
						options: q.options.map((option) => ({
							label: option.label,
							description: "",
							preview: undefined,
						})),
						multiSelect: q.multi,
						allowsOther: false,
					})),
				},
				choices: [],
			},
		});
	}

	/** Cursor's `cursor/create_plan`: a plan to accept or reject before it goes on. */
	private askPlan(rpc: string | number, params: JsonObject): void {
		const plan = text(params, "plan") ?? "";
		const name = text(params, "name") ?? "Plan";
		const overview = text(params, "overview");
		const id = requestId(`cursor-plan/${String(rpc)}/${String(this.prompts)}`);
		this.cli.open.set(id, {
			rpc,
			options: [],
			call: undefined,
			cursor: { kind: "plan" },
		});
		this.endStreaming();
		this.emit({
			type: "request-opened",
			request: {
				id,
				entry: undefined,
				subject: {
					kind: "tool",
					tool: "plan",
					title: name,
					input: { plan },
					reason: overview,
				},
				choices: [
					{
						id: "accept",
						label: "プランを承認",
						tone: "allow",
						takesText: false,
					},
					{ id: "reject", label: "却下", tone: "deny", takesText: true },
					{
						id: "cancel",
						label: "キャンセル",
						tone: "neutral",
						takesText: false,
					},
				],
			},
		});
	}

	private askPermission(rpc: string | number, params: JsonObject): void {
		const call = field(params, "toolCall");
		const options = field(params, "options");
		if (!isObject(call) || !Array.isArray(options))
			throw new Unreadable("session/request_permission.params");
		const callId = text(call, "toolCallId");
		const entry = callId === undefined ? undefined : entryId(`tool/${callId}`);
		const choices = options.flatMap((option): RequestChoice[] => {
			if (!isObject(option)) return [];
			const optionId = text(option, "optionId");
			if (optionId === undefined) return [];
			return [
				{
					id: optionId,
					label: text(option, "name") ?? optionId,
					tone: choiceTone(text(option, "kind") ?? ""),
					takesText: false,
				},
			];
		});
		const id = requestId(`permission/${String(rpc)}/${String(this.prompts)}`);
		this.cli.open.set(id, {
			rpc,
			options: options.flatMap((option) =>
				isObject(option) && text(option, "optionId") !== undefined
					? [
							{
								id: text(option, "optionId")!,
								kind: text(option, "kind") ?? "",
							},
						]
					: [],
			),
			call: entry,
		});
		const request: PendingRequest = {
			id,
			entry:
				entry !== undefined && this.fold.entry(entry) !== undefined
					? entry
					: undefined,
			subject: permissionSubject(call, this.options.cwd),
			choices,
		};
		this.endStreaming();
		this.emit({ type: "request-opened", request });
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
			return this.noticeOnce(
				`method/${method}`,
				NOTICE_WORDS.undrawn(this.agent),
				`${this.name} reported \`${method}\``,
				params,
			);
		}
		if (!isObject(params)) throw new Unreadable("session/update.params");
		this.read();
		if (this.prompt !== undefined) this.turnOpen(true);
		const update = field(params, "update");
		if (!isObject(update)) throw new Unreadable("session/update.params.update");
		const kind = needText(update, "sessionUpdate", "update");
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
						if (!isObject(command)) return [];
						const name = text(command, "name");
						if (name === undefined) return [];
						const input = field(command, "input");
						return [
							{
								trigger: "/",
								name,
								description: text(command, "description") ?? "",
								argumentHint: isObject(input) ? text(input, "hint") : undefined,
								route: "message",
							},
						];
					},
				);
				return this.publishSession();
			}
			case "current_mode_update": {
				const mode = text(update, "currentModeId");
				if (mode !== undefined)
					this.settings.mode = { ...this.settings.mode, current: mode };
				return this.publishSession();
			}
			case "config_option_update":
				this.readSettings(field(update, "configOptions"), undefined);
				return this.publishSession();
			case "usage_update":
				return this.usageUpdate(update);
			case "session_info_update":
				return;
			default:
				return this.noticeOnce(
					`update/${kind}`,
					NOTICE_WORDS.undrawn(this.agent),
					`${this.name} reported \`${kind}\``,
					update,
				);
		}
	}

	private endStreaming(): void {
		const streaming = this.streaming;
		if (streaming === undefined) return;
		this.streaming = undefined;
		const entry = this.fold.entry(streaming.id);
		if (entry?.kind !== "assistant") return;
		this.emit({ type: "entry", entry: { ...entry, streaming: false } });
	}

	private chunk(kind: "text" | "thinking", update: JsonObject): void {
		const words = contentText(field(update, "content"));
		if (words === undefined || words.length === 0) return;
		const message = text(update, "messageId");
		if (kind === "text" && message?.startsWith("msg_") === true)
			this.replyNamed(message);
		const id =
			message === undefined
				? this.streaming?.kind === kind
					? this.streaming.id
					: this.nextId(kind)
				: entryId(`message/${message}/${kind}`);
		if (this.streaming?.id === id) {
			this.emit({ type: "text-delta", entry: id, block: 0, text: words });
			return;
		}
		this.endStreaming();
		const existing = this.fold.entry(id);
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
		this.emit({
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
		last.cut = `reply:${message}`;
		const entry = this.fold.entry(last.id);
		if (entry?.kind === "user" && !entry.rewindable)
			this.emit({ type: "entry", entry: { ...entry, rewindable: true } });
	}

	/** The person's words, which ACP hands back only when it replays a session. */
	private userChunk(update: JsonObject): void {
		const words = contentText(field(update, "content"));
		if (words === undefined) return;
		this.endStreaming();
		const message = text(update, "messageId");
		const id =
			message === undefined
				? this.nextId("user")
				: entryId(`message/${message}/user`);
		const existing = this.fold.entry(id);
		const cut =
			message?.startsWith("msg_") === true ? `user:${message}` : undefined;
		if (!this.said.some((each) => each.id === id)) this.said.push({ id, cut });
		this.emit({
			type: "entry",
			entry: {
				kind: "user",
				id,
				parent: null,
				text: existing?.kind === "user" ? existing.text + words : words,
				images: [],
				origin: "other",
				rewindable: cut !== undefined || this.said[0]?.id === id,
			},
		});
	}

	private toolCall(update: JsonObject, first: boolean): void {
		const callId = needText(update, "toolCallId", "tool_call");
		const id = entryId(`tool/${callId}`);
		const existing = this.fold.entry(id);
		if (!first && existing?.kind !== "tool") {
			// An update of a call DevHub never saw start: drawn from what it says.
		} else if (first || existing === undefined) {
			this.endStreaming();
		}
		const was = existing?.kind === "tool" ? existing : undefined;
		const rawInput = field(update, "rawInput");
		const input: JsonValue =
			isObject(rawInput) && Object.keys(rawInput).length > 0
				? rawInput
				: (was?.input ?? {});
		const status =
			toolStatus(text(update, "status")) ?? was?.status ?? "running";
		const output = toolOutput(
			field(update, "content"),
			field(update, "rawOutput"),
		);
		const change = toolChange(
			field(update, "content"),
			field(update, "rawOutput"),
		);
		const denied = status === "failed" && this.refused.has(id);
		const entry: ToolEntry = {
			kind: "tool",
			id,
			parent: null,
			tool: text(update, "kind") ?? was?.tool ?? "other",
			title: text(update, "title") ?? was?.title ?? "tool",
			input,
			status: denied ? "denied" : status,
			output: output ?? was?.output,
			spawns: undefined,
			background: undefined,
			outsideSandbox: false,
			plan: undefined,
			change: change ?? was?.change,
			asked: undefined,
			denial: denied
				? { summary: `${this.name} の問い合わせ時に拒否`, detail: undefined }
				: undefined,
		};
		this.emit({ type: "entry", entry });
	}

	private plan(update: JsonObject): void {
		const entries = field(update, "entries");
		const steps: PlanStep[] = (Array.isArray(entries) ? entries : []).flatMap(
			(step) => {
				if (!isObject(step)) return [];
				const status = text(step, "status");
				return [
					{
						text: text(step, "content") ?? "",
						status:
							status === "completed" || status === "in_progress"
								? status
								: "pending",
					},
				];
			},
		);
		this.endStreaming();
		this.emit({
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
		const used = count(update, "used");
		const size = count(update, "size");
		const cost = field(update, "cost");
		// A cancelled turn reports zero: nothing to say about the context then.
		if (used === 0) return;
		const usage: Usage = {
			inputTokens: undefined,
			outputTokens: undefined,
			cachedInputTokens: undefined,
			contextTokens: used,
			contextWindow: size,
			costUsd:
				isObject(cost) && text(cost, "currency") === "USD"
					? count(cost, "amount")
					: undefined,
			rateLimits: undefined,
		};
		if (JSON.stringify(usage) === JSON.stringify(this.usage)) return;
		this.usage = usage;
		this.emit({ type: "usage", usage });
	}
}

/** What a permission is about, as the page draws it. */
function permissionSubject(call: JsonObject, cwd: string): RequestSubject {
	const kind = text(call, "kind");
	const raw = field(call, "rawInput");
	const input = isObject(raw) ? raw : {};
	const content = field(call, "content");
	const diffs = (Array.isArray(content) ? content : []).flatMap(
		(block): FileDiff[] => {
			if (!isObject(block) || text(block, "type") !== "diff") return [];
			const path = text(block, "path");
			const after = text(block, "newText");
			if (path === undefined || after === undefined) return [];
			return [
				{
					path,
					unifiedDiff: wholeFileDiff(path, text(block, "oldText"), after),
				},
			];
		},
	);
	if (diffs.length > 0) return { kind: "file-change", files: diffs };
	const command = text(input, "command");
	if (kind === "execute" && command !== undefined) {
		return {
			kind: "command",
			command,
			cwd: text(input, "workdir") ?? cwd,
			reason: text(input, "description"),
		};
	}
	return {
		kind: "tool",
		tool: kind ?? "other",
		title: text(call, "title") ?? "tool",
		input,
		reason: undefined,
	};
}

function toolOutput(
	content: JsonValue | undefined,
	rawOutput: JsonValue | undefined,
): ToolOutputPart[] | undefined {
	const metadata = isObject(rawOutput)
		? field(rawOutput, "metadata")
		: undefined;
	if (isObject(metadata) && typeof field(metadata, "exit") === "number") {
		return [
			{
				kind: "command",
				exitCode: count(metadata, "exit"),
				output:
					text(metadata, "output") ??
					text(rawOutput as JsonObject, "output") ??
					"",
				stderr: undefined,
				interrupted: false,
			},
		];
	}
	if (!Array.isArray(content)) return undefined;
	const parts = content.flatMap((block): ToolOutputPart[] => {
		if (!isObject(block) || text(block, "type") !== "content") return [];
		const words = contentText(field(block, "content"));
		return words === undefined ? [] : [{ kind: "text", text: words }];
	});
	return parts.length === 0 ? undefined : parts;
}

function toolChange(
	content: JsonValue | undefined,
	rawOutput: JsonValue | undefined,
): FileDiff[] | undefined {
	const metadata = isObject(rawOutput)
		? field(rawOutput, "metadata")
		: undefined;
	const filediff = isObject(metadata) ? field(metadata, "filediff") : undefined;
	if (isObject(filediff)) {
		const file = text(filediff, "file");
		const patch = text(filediff, "patch");
		if (file !== undefined && patch !== undefined)
			return [{ path: file, unifiedDiff: patch }];
	}
	if (!Array.isArray(content)) return undefined;
	const diffs = content.flatMap((block): FileDiff[] => {
		if (!isObject(block) || text(block, "type") !== "diff") return [];
		const path = text(block, "path");
		const after = text(block, "newText");
		if (path === undefined || after === undefined) return [];
		return [
			{ path, unifiedDiff: wholeFileDiff(path, text(block, "oldText"), after) },
		];
	});
	return diffs.length === 0 ? undefined : diffs;
}

/** An agent's words as a clause: a closing full stop of its own dropped, before DevHub's 「。」. */
function sentence(words: string): string {
	return words.trimEnd().replace(/[.。]$/u, "");
}
