/**
 * What `codex app-server` prints, read into the shapes the adapter uses.
 *
 * The wire is JSON-RPC 2.0, one message per line (app-server leaves out the
 * `"jsonrpc"` member). A line is one of four things: a response to a request
 * DevHub made, an error response to one, a notification, or a request the
 * server makes of DevHub (an approval, a question).
 *
 * Every reader here checks only the fields the adapter reads, and each result
 * type is a `Pick` of the vendored upstream type (`./protocol/`), so a field
 * upstream renames or retypes is a compile error here rather than a silent
 * `undefined` at run time. A field that is absent and a field that is `null`
 * read the same: the server omits some nullable fields and sends others as
 * `null`, and nothing here tells the two apart.
 *
 * A message that does not have the shape its reader expects throws the shared
 * `ProtocolMismatch`, naming the path that did not fit and the CLI's version
 * (which is why every reader takes the `Reader` that knows it). The adapter
 * reads past it: a notification it could not read is a notice, a request is
 * declined, and only a handshake answer it cannot read at all breaks the
 * conversation (a broken conversation would break again on every replay of
 * the same journal, so it could never be resumed).
 *
 * Codex grows. A word a newer CLI adds to a set DevHub reads (a status, a
 * kind) is read past with `known`, which reports it to the Reader's `drift`
 * and reads as a stated fallback; an item of a known type that does not have
 * its shape is an `unreadable` item, shown as it came; a turn of a thread's
 * history that cannot be read is left out, and said. What a reader reads
 * past, it reports — never silently.
 */

import { Place } from "../../../../model/place.js";
import { listedId } from "../sessionReading.js";
import type { SessionId } from "../../../../model/ids.js";
import { programSaid, quotedStart } from "../../../../model/programSaid.js";
import { failureText } from "../../../../model/failure.js";
import {
	isJsonObject,
	type JsonValue,
	textOrJson,
} from "../../../../model/jsonValue.js";
import type { Reader } from "./reader.js";
import type { WarningNotification } from "./protocol/v2/WarningNotification.js";
import type { TurnPlanUpdatedNotification } from "./protocol/v2/TurnPlanUpdatedNotification.js";
import type { TurnPlanStep } from "./protocol/v2/TurnPlanStep.js";
import type { Turn } from "./protocol/v2/Turn.js";
import type { ToolRequestUserInputOption } from "./protocol/v2/ToolRequestUserInputOption.js";
import type { ToolRequestUserInputQuestion } from "./protocol/v2/ToolRequestUserInputQuestion.js";
import type { ToolRequestUserInputParams } from "./protocol/v2/ToolRequestUserInputParams.js";
import type { TokenUsageBreakdown } from "./protocol/v2/TokenUsageBreakdown.js";
import type { ThreadTokenUsageUpdatedNotification } from "./protocol/v2/ThreadTokenUsageUpdatedNotification.js";
import type { ThreadStartResponse } from "./protocol/v2/ThreadStartResponse.js";
import type { ThreadGoalStatus } from "./protocol/v2/ThreadGoalStatus.js";
import type { ThreadClosedNotification } from "./protocol/v2/ThreadClosedNotification.js";
import type { Thread } from "./protocol/v2/Thread.js";
import type { ServerRequestResolvedNotification } from "./protocol/v2/ServerRequestResolvedNotification.js";
import type { ReasoningTextDeltaNotification } from "./protocol/v2/ReasoningTextDeltaNotification.js";
import type { ReasoningSummaryTextDeltaNotification } from "./protocol/v2/ReasoningSummaryTextDeltaNotification.js";
import type { ReasoningSummaryPartAddedNotification } from "./protocol/v2/ReasoningSummaryPartAddedNotification.js";
import type { PlanDeltaNotification } from "./protocol/v2/PlanDeltaNotification.js";
import type { PermissionsRequestApprovalParams } from "./protocol/v2/PermissionsRequestApprovalParams.js";
import type { NetworkPolicyAmendment } from "./protocol/v2/NetworkPolicyAmendment.js";
import type { ModelReroutedNotification } from "./protocol/v2/ModelReroutedNotification.js";
import type { Model } from "./protocol/v2/Model.js";
import type { McpServerStatus } from "./protocol/v2/McpServerStatus.js";
import type { McpServerElicitationRequestParams } from "./protocol/v2/McpServerElicitationRequestParams.js";
import type { ItemGuardianApprovalReviewCompletedNotification } from "./protocol/v2/ItemGuardianApprovalReviewCompletedNotification.js";
import type { ItemCompletedNotification } from "./protocol/v2/ItemCompletedNotification.js";
import type { GuardianApprovalReview } from "./protocol/v2/GuardianApprovalReview.js";
import type { GetAccountResponse } from "./protocol/v2/GetAccountResponse.js";
import type { FileChangeRequestApprovalParams } from "./protocol/v2/FileChangeRequestApprovalParams.js";
import type { FileChangePatchUpdatedNotification } from "./protocol/v2/FileChangePatchUpdatedNotification.js";
import type { ErrorNotification } from "./protocol/v2/ErrorNotification.js";
import type { DeprecationNoticeNotification } from "./protocol/v2/DeprecationNoticeNotification.js";
import type { ConfigWarningNotification } from "./protocol/v2/ConfigWarningNotification.js";
import type { CommandExecutionRequestApprovalParams } from "./protocol/v2/CommandExecutionRequestApprovalParams.js";
import type { CommandExecutionOutputDeltaNotification } from "./protocol/v2/CommandExecutionOutputDeltaNotification.js";
import type { CodexErrorInfo } from "./protocol/v2/CodexErrorInfo.js";
import type { AgentMessageDeltaNotification } from "./protocol/v2/AgentMessageDeltaNotification.js";
import type { RequestId as RpcId } from "./protocol/RequestId.js";
import type { InitializeResponse } from "./protocol/InitializeResponse.js";
import { fileChange, item, type CodexFileChange, type Item } from "./items.js";
import {
	elicited,
	formFields,
	type Elicitation,
	type Remember,
	REMEMBERS,
} from "../elicitation.js";
import type { AgentGoal, GoalStatus } from "../../../../model/goal.js";
import { usageWindow, type UsageWindow } from "../../../../model/usage.js";

// ---------------------------------------------------------------------------
// The envelope.

export type CodexMessage =
	| { readonly kind: "response"; readonly id: RpcId; readonly result: unknown }
	| {
			readonly kind: "error";
			readonly id: RpcId | null;
			readonly code: number;
			readonly message: string;
			readonly data: JsonValue;
	  }
	| {
			readonly kind: "notification";
			readonly method: string;
			readonly params: unknown;
	  }
	| {
			readonly kind: "request";
			readonly id: RpcId;
			readonly method: string;
			readonly params: unknown;
	  };

/** What Codex refused a request with: its words, and their code. */
export const refusalWords = (
	error: Extract<CodexMessage, { readonly kind: "error" }>,
): string => `${error.message} (${String(error.code)})`;

/** One line off app-server's stdout. */
export function decodeLine(r: Reader, line: string): CodexMessage {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch (error) {
		return r.fail(
			Place.of("line"),
			`JSON, got ${quotedStart(line)} (${failureText(error)})`,
		);
	}
	const o = r.fields(value, Place.of("message"));
	if ("method" in o) {
		const method = r.string(o, "method", Place.of("message"));
		const params = o["params"];
		return "id" in o
			? {
					kind: "request",
					id: r.rpcId(o, "id", Place.of("message")),
					method,
					params,
				}
			: { kind: "notification", method, params };
	}
	if ("error" in o) {
		const error = r.fields(o["error"], Place.of("message.error"));
		const id = o["id"] === null ? null : r.rpcId(o, "id", Place.of("message"));
		return {
			kind: "error",
			id,
			code: r.number(error, "code", Place.of("message.error")),
			message: programSaid(
				r.string(error, "message", Place.of("message.error")),
			),
			data: r.json(error, "data"),
		};
	}
	if ("result" in o) {
		return {
			kind: "response",
			id: r.rpcId(o, "id", Place.of("message")),
			result: o["result"],
		};
	}
	return r.fail(
		Place.of("message"),
		`a request, notification or response, got ${quotedStart(line)}`,
	);
}

// ---------------------------------------------------------------------------
// Responses to DevHub's requests.

export type Initialized = Pick<InitializeResponse, "userAgent">;

/** `initialize`'s answer. A user agent DevHub cannot read only leaves the version unsaid. */
export function initializeResponse(r: Reader, value: unknown): Initialized {
	const o = r.fields(value, Place.of("result"));
	return {
		userAgent: r.tolerant(
			() => r.string(o, "userAgent", Place.of("result")),
			() => "",
		),
	};
}

export type AccountReading = {
	/**
	 * The kind of sign-in (`Account["type"]`), or null when there is none.
	 * A string rather than the vendored union: a kind a newer Codex adds is
	 * still a sign-in.
	 */
	readonly account: string | null;
	/** Whether it is a ChatGPT sign-in: only that has a plan, and its limits. An API key, a cloud's or a provider of the person's own has none. */
	readonly onPlan: boolean;
	readonly requiresOpenaiAuth: GetAccountResponse["requiresOpenaiAuth"];
};

export function accountResponse(r: Reader, value: unknown): AccountReading {
	const o = r.fields(value, Place.of("result"));
	const given = o["account"];
	const account =
		given === null || given === undefined
			? null
			: r.string(
					r.fields(given, Place.of("result.account")),
					"type",
					Place.of("result.account"),
				);
	return {
		account,
		onPlan: account === "chatgpt",
		requiresOpenaiAuth: r.boolean(o, "requiresOpenaiAuth", Place.of("result")),
	};
}

export type ThreadFacts = Pick<
	Thread,
	"parentThreadId" | "agentNickname" | "historyMode"
> & {
	readonly id: SessionId;
	/** The thread's own model and directory: what an answer that leaves them out falls back to. */
	readonly model: string | null;
	readonly cwd: string | null;
	readonly turns: readonly TurnFacts[];
	/**
	 * Whether the person may start or steer this thread's turns themselves:
	 * `canAcceptDirectInput`, which app-server prints (0.156.1 does) though
	 * its pinned schema does not list it. Absent is no: nothing says yes.
	 */
	readonly takesDirectInput: boolean;
	/** Kept nowhere, as a side question's is. */
	readonly ephemeral: boolean;
};

function thread(r: Reader, value: unknown, path: Place): ThreadFacts {
	const o = r.fields(value, path);
	return {
		id: r.sessionId(o, "id", path),
		parentThreadId: r.nullableString(o, "parentThreadId", path),
		agentNickname: r.nullableString(o, "agentNickname", path),
		model: typeof o["model"] === "string" ? o["model"] : null,
		cwd: typeof o["cwd"] === "string" ? o["cwd"] : null,
		// A mode DevHub does not know is not one whose turns it can take back.
		historyMode: r.known(
			o,
			"historyMode",
			path,
			["legacy", "paginated"],
			"legacy",
		),
		takesDirectInput:
			r.nullableBoolean(o, "canAcceptDirectInput", path) === true,
		ephemeral: r.nullableBoolean(o, "ephemeral", path) === true,
		// A turn of the history DevHub cannot read is left out (and reported),
		// not the thread: a resume shows the rest of what was said.
		turns: (
			r.nullableArray(o, "turns", path, (value, at) =>
				r.tolerant(
					() => turn(r, value, at),
					() => null,
				),
			) ?? []
		).filter((each): each is TurnFacts => each !== null),
	};
}

export type ThreadOpened = Pick<ThreadStartResponse, "model" | "cwd"> & {
	readonly thread: ThreadFacts;
	readonly reasoningEffort: string | null;
	readonly approvalPolicy: JsonValue;
	readonly sandbox: JsonValue;
};

/**
 * `thread/start` and `thread/resume` answer with the same facts. Only the
 * thread's id is needed to go on; a model or directory the answer does not
 * give in the shape DevHub reads is reported, and read from the thread.
 */
export function threadOpenedResponse(r: Reader, value: unknown): ThreadOpened {
	const o = r.fields(value, Place.of("result"));
	const opened = thread(r, o["thread"], Place.of("result.thread"));
	return {
		thread: opened,
		model: r.tolerant(
			() => r.string(o, "model", Place.of("result")),
			() => opened.model ?? "",
		),
		cwd: r.tolerant(
			() => r.string(o, "cwd", Place.of("result")),
			() => opened.cwd ?? "",
		),
		reasoningEffort: r.nullableString(o, "reasoningEffort", Place.of("result")),
		approvalPolicy: r.json(o, "approvalPolicy"),
		sandbox: r.json(o, "sandbox"),
	};
}

/** One earlier thread, as `thread/list` names it: what the resume picker shows. */
export type ListedThread = Pick<Thread, "preview" | "name" | "cwd"> & {
	readonly id: SessionId;
	readonly updatedAtMs: number;
	/** The branch it was on, if Codex noted one. */
	readonly branch: string | undefined;
};

/**
 * `thread/list`'s page of threads, newest first as asked, less any whose id is
 * none (`listedId`).
 */
export function threadListResponse(
	r: Reader,
	value: unknown,
): readonly ListedThread[] {
	const o = r.fields(value, Place.of("result"));
	const listed = r.array(o, "data", Place.of("result"), (each, at) => {
		const t = r.fields(each, at);
		const id = listedId("codex", r.string(t, "id", at));
		if (id === undefined) return undefined;
		const git = at.at("gitInfo");
		return {
			id,
			preview: r.string(t, "preview", at),
			name: r.nullableString(t, "name", at),
			// Seconds, as every time of Codex's that its name does not call ms.
			updatedAtMs: r.number(t, "updatedAt", at) * 1000,
			cwd: r.string(t, "cwd", at),
			branch:
				t["gitInfo"] === undefined || t["gitInfo"] === null
					? undefined
					: (r.nullableString(r.fields(t["gitInfo"], git), "branch", git) ??
						undefined),
		};
	});
	return listed.filter((one) => one !== undefined);
}

/**
 * A model `model/list` names, by `model`: the name a thread opens with and a
 * turn is given (`ThreadStartResponse.model`, `TurnStartParams.model`).
 */
export type ModelChoice = Pick<
	Model,
	"model" | "displayName" | "hidden" | "isDefault"
> & {
	readonly efforts: readonly string[];
	/** The effort a turn on this model runs at when none is given. */
	readonly defaultEffort: string;
};

/** One page of `model/list`, and where the next one starts, if there is one. */
export function modelListResponse(
	r: Reader,
	value: unknown,
): { readonly models: readonly ModelChoice[]; readonly next: string | null } {
	const o = r.fields(value, Place.of("result"));
	const models = r.array(o, "data", Place.of("result"), (item, path) => {
		const m = r.fields(item, path);
		return {
			model: r.string(m, "model", path),
			displayName: r.string(m, "displayName", path),
			hidden: r.boolean(m, "hidden", path),
			isDefault: r.boolean(m, "isDefault", path),
			efforts: r.array(m, "supportedReasoningEfforts", path, (option, at) =>
				r.string(r.fields(option, at), "reasoningEffort", at),
			),
			defaultEffort: r.string(m, "defaultReasoningEffort", path),
		};
	});
	return {
		models,
		next: r.nullableString(o, "nextCursor", Place.of("result")),
	};
}

/**
 * One MCP server as `mcpServerStatus/list` names it: the fields the panel
 * reads, with the statuses kept as Codex's words, so a word a later Codex
 * adds is shown rather than refused.
 */
export interface CodexMcpServer {
	readonly name: string;
	/** `runtimeStatus`: null when Codex has no connection state for it. */
	readonly runtimeStatus: string | null;
	/** `authStatus`: `unsupported`, `notLoggedIn`, `bearerToken`, `oAuth`… */
	readonly authStatus: string;
	readonly pluginId: string | null;
	/** `toolsError`: why listing its tools failed. */
	readonly toolsError: string | null;
}

/** One page of `mcpServerStatus/list`, and the cursor of the next. */
export function mcpServerStatusListResponse(
	r: Reader,
	value: unknown,
): {
	readonly servers: readonly CodexMcpServer[];
	readonly next: string | null;
} {
	const o = r.fields(value, Place.of("result"));
	const servers = r.array(o, "data", Place.of("result"), (item, path) => {
		const m = r.fields(item, path);
		return {
			name: r.string(m, "name" satisfies keyof McpServerStatus, path),
			runtimeStatus: r.nullableString(m, "runtimeStatus", path),
			authStatus: r.string(m, "authStatus", path),
			pluginId: r.nullableString(m, "pluginId", path),
			toolsError: r.nullableString(m, "toolsError", path),
		};
	});
	return {
		servers,
		next: r.nullableString(o, "nextCursor", Place.of("result")),
	};
}

/**
 * A skill `skills/list` names, as the composer offers it after `$` and a turn
 * is given it (`UserInput`'s `skill`, by name and the path of its SKILL.md).
 */
export interface SkillChoice {
	readonly name: string;
	readonly description: string;
	readonly path: string;
}

/**
 * The enabled skills `skills/list` names for the thread's directory, in its
 * order. The short description is the one a picker shows, where the skill
 * has one (`interface.shortDescription`, else the legacy
 * `shortDescription`); otherwise its description.
 */
export function skillsListResponse(
	r: Reader,
	value: unknown,
): readonly SkillChoice[] {
	const o = r.fields(value, Place.of("result"));
	const entries = r.array(o, "data", Place.of("result"), (entry, path) =>
		r.array(r.fields(entry, path), "skills", path, (skill, at) => {
			const s = r.fields(skill, at);
			const face =
				s["interface"] === undefined
					? undefined
					: r.fields(s["interface"], at.at("interface"));
			return {
				enabled: r.boolean(s, "enabled", at),
				skill: {
					name: r.string(s, "name", at),
					description:
						(face === undefined
							? null
							: r.nullableString(
									face,
									"shortDescription",
									at.at("interface"),
								)) ??
						r.nullableString(s, "shortDescription", at) ??
						r.string(s, "description", at),
					path: r.string(s, "path", at),
				},
			};
		}),
	);
	return entries.flat().flatMap((each) => (each.enabled ? [each.skill] : []));
}

/** A response whose content DevHub does not read still has to be an object. */
export function anyObjectResponse(r: Reader, value: unknown): void {
	r.fields(value, Place.of("result"));
}

/**
 * The turn a message went to, as `turn/start` (`TurnStartResponse`, the turn
 * it started) or `turn/steer` (`TurnSteerResponse`, the turn it joined)
 * answers: the turn whose `turn/completed` answers the message.
 */
export function messageTurn(
	r: Reader,
	method: "turn/start" | "turn/steer",
	value: unknown,
): string {
	const o = r.fields(value, Place.of("result"));
	return method === "turn/start"
		? r.string(
				r.fields(o["turn"], Place.of("result.turn")),
				"id",
				Place.of("result.turn"),
			)
		: r.string(o, "turnId", Place.of("result"));
}

/** Codex's goal statuses, in DevHub's vocabulary (`model/goal.ts`). */
const GOAL_STATUSES: Readonly<Record<ThreadGoalStatus, GoalStatus>> = {
	active: "active",
	paused: "paused",
	blocked: "blocked",
	usageLimited: "usage-limited",
	budgetLimited: "budget-limited",
	complete: "complete",
};

/**
 * `thread/goal/updated` (`ThreadGoalUpdatedNotification`): the thread and
 * its goal as it stands now. A status a newer Codex adds is reported and
 * read as `active`, the goal still being set.
 */
export function goalUpdated(
	r: Reader,
	params: unknown,
): { readonly threadId: string; readonly goal: AgentGoal } {
	const o = r.fields(params, Place.of("params"));
	const g = r.fields(o["goal"], Place.of("params.goal"));
	const path = Place.of("params.goal");
	const status = r.known(
		g,
		"status",
		path,
		Object.keys(GOAL_STATUSES) as ThreadGoalStatus[],
		"active" as const,
	);
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		goal: {
			objective: r.string(g, "objective", path),
			status: GOAL_STATUSES[status],
			tokensUsed: r.number(g, "tokensUsed", path),
			tokenBudget: r.nullableNumber(g, "tokenBudget", path) ?? undefined,
			timeUsedSeconds: r.number(g, "timeUsedSeconds", path),
			checks: undefined,
			lastReason: undefined,
		},
	};
}

/** `thread/goal/cleared` (`ThreadGoalClearedNotification`): whose goal went. */
export function goalCleared(r: Reader, params: unknown): string {
	return r.string(
		r.fields(params, Place.of("params")),
		"threadId",
		Place.of("params"),
	);
}

/** `thread/goal/clear`'s answer (`ThreadGoalClearResponse`): whether there was a goal to clear. */
export function goalClearResponse(r: Reader, value: unknown): boolean {
	return r.boolean(
		r.fields(value, Place.of("result")),
		"cleared",
		Place.of("result"),
	);
}

/** `thread/revert`'s answer. What it took back is the request's to say; the thread is only checked. */
export function threadRevertResponse(r: Reader, value: unknown): void {
	const o = r.fields(value, Place.of("result"));
	r.string(
		r.fields(o["thread"], Place.of("result.thread")),
		"id",
		Place.of("result.thread"),
	);
}

// ---------------------------------------------------------------------------
// Turns.

export type TurnFacts = Pick<Turn, "id" | "status" | "durationMs"> & {
	readonly startedAtMs: number | null;
	readonly items: readonly Item[];
	readonly error: TurnErrorFacts | null;
};

/** The `codexErrorInfo` of a turn the provider refused as unauthenticated. */
const UNAUTHORIZED = "unauthorized" satisfies CodexErrorInfo;

/** The `codexErrorInfo` of a turn, or an image, stopped by the plan's usage limit. */
export const USAGE_LIMIT_EXCEEDED =
	"usageLimitExceeded" satisfies CodexErrorInfo;

const TURN_STATUSES = [
	"completed",
	"interrupted",
	"failed",
	"inProgress",
] as const;

/** A `TurnError`, as a turn and an `error` notification carry it. */
export interface TurnErrorFacts {
	/** Its message, with its additional details after it. */
	readonly message: string;
	/** `codexErrorInfo` as one word: the kind, without an object's details. */
	readonly kind: string | null;
	/**
	 * The plan's usage limit was reached: the turn stopped for it. On an API
	 * key Codex says the same of a key out of quota ("Quota exceeded. Check
	 * your plan and billing details."), which no reset lifts (`onPlan`).
	 */
	readonly usageLimited: boolean;
	/** The provider refused the sign-in: no turn gets past it until the person signs in again. */
	readonly unauthorized: boolean;
}

/**
 * A `TurnError`. `codexErrorInfo` is a kind in a word, or a kind with its
 * details as an object (`{ "httpConnectionFailed": { … } }`); from 0.165 on
 * upstream's own type admits any word or object, so only the word, or the
 * object's one key, is read.
 */
export function turnError(
	r: Reader,
	value: unknown,
	path: Place,
): TurnErrorFacts {
	const e = r.fields(value, path);
	const details = r.nullableString(e, "additionalDetails", path);
	const said = r.tolerant(
		() => r.string(e, "message", path),
		() => "",
	);
	const message =
		details === null ? said : said === "" ? details : `${said}\n${details}`;
	const info = e["codexErrorInfo"];
	const kind =
		typeof info === "string"
			? info
			: isJsonObject(info)
				? (Object.keys(info)[0] ?? null)
				: null;
	return {
		message: message === "" ? (kind ?? "error") : message,
		kind,
		usageLimited: kind === USAGE_LIMIT_EXCEEDED,
		unauthorized: kind === UNAUTHORIZED,
	};
}

function turn(r: Reader, value: unknown, path: Place): TurnFacts {
	const o = r.fields(value, path);
	const error = o["error"];
	const facts =
		error === null || error === undefined
			? null
			: r.tolerant(
					() => turnError(r, error, path.at("error")),
					() => null,
				);
	return {
		id: r.string(o, "id", path),
		// A status DevHub does not know is a turn that is over: how it ended
		// is its error's to say, if it has one.
		status: r.known(
			o,
			"status",
			path,
			TURN_STATUSES,
			facts === null ? "completed" : "failed",
		),
		durationMs: r.tolerant(
			() => r.nullableNumber(o, "durationMs", path),
			() => null,
		),
		startedAtMs: r.tolerant(
			() => {
				const seconds = r.nullableNumber(o, "startedAt", path);
				return seconds === null ? null : seconds * 1000;
			},
			() => null,
		),
		items:
			r.nullableArray(o, "items", path, (value, at) => item(r, value, at)) ??
			[],
		error: facts,
	};
}

export type TurnNotification = {
	readonly threadId: string;
	readonly turn: TurnFacts;
};

export function turnNotification(r: Reader, params: unknown): TurnNotification {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turn: turn(r, o["turn"], Place.of("params.turn")),
	};
}

export type ItemNotification = Pick<
	ItemCompletedNotification,
	"threadId" | "turnId"
> & {
	readonly item: Item;
	/** When the item started, by app-server's clock (`item/started`'s `startedAtMs`). */
	readonly startedAtMs: number | null;
};

export function itemNotification(r: Reader, params: unknown): ItemNotification {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		item: item(r, o["item"], Place.of("params.item")),
		startedAtMs: r.nullableNumber(o, "startedAtMs", Place.of("params")),
	};
}

// ---------------------------------------------------------------------------
// Deltas.

export type TextDelta = Pick<
	AgentMessageDeltaNotification,
	"threadId" | "itemId" | "delta"
> &
	Pick<PlanDeltaNotification, "threadId" | "itemId" | "delta"> &
	Pick<
		CommandExecutionOutputDeltaNotification,
		"threadId" | "itemId" | "delta"
	>;

/** `item/agentMessage/delta`, `item/plan/delta`, `item/commandExecution/outputDelta`. */
export function textDelta(r: Reader, params: unknown): TextDelta {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		itemId: r.string(o, "itemId", Place.of("params")),
		delta: r.string(o, "delta", Place.of("params")),
	};
}

export type ReasoningDelta = TextDelta & {
	/** Which part: the summary part for a summary delta, the content part for a raw one. */
	readonly index: number;
};

export function reasoningSummaryDelta(
	r: Reader,
	params: unknown,
): ReasoningDelta &
	Pick<ReasoningSummaryTextDeltaNotification, "summaryIndex"> {
	const o = r.fields(params, Place.of("params"));
	const summaryIndex = r.number(o, "summaryIndex", Place.of("params"));
	return { ...textDelta(r, params), index: summaryIndex, summaryIndex };
}

export function reasoningTextDelta(
	r: Reader,
	params: unknown,
): ReasoningDelta & Pick<ReasoningTextDeltaNotification, "contentIndex"> {
	const o = r.fields(params, Place.of("params"));
	const contentIndex = r.number(o, "contentIndex", Place.of("params"));
	return { ...textDelta(r, params), index: contentIndex, contentIndex };
}

export type SummaryPartAdded = Pick<
	ReasoningSummaryPartAddedNotification,
	"threadId" | "itemId" | "summaryIndex"
>;

export function summaryPartAdded(r: Reader, params: unknown): SummaryPartAdded {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		itemId: r.string(o, "itemId", Place.of("params")),
		summaryIndex: r.number(o, "summaryIndex", Place.of("params")),
	};
}

export type PatchUpdated = Pick<
	FileChangePatchUpdatedNotification,
	"threadId" | "itemId"
> & {
	readonly changes: readonly CodexFileChange[];
};

export function patchUpdated(r: Reader, params: unknown): PatchUpdated {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		itemId: r.string(o, "itemId", Place.of("params")),
		changes: r.array(o, "changes", Place.of("params"), (value, at) =>
			fileChange(r, value, at),
		),
	};
}

// ---------------------------------------------------------------------------
// Everything else the adapter reads off a notification.

export type PlanUpdated = Pick<
	TurnPlanUpdatedNotification,
	"threadId" | "turnId"
> & {
	readonly plan: readonly Pick<TurnPlanStep, "step" | "status">[];
};

export function planUpdated(r: Reader, params: unknown): PlanUpdated {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		plan: r.array(o, "plan", Place.of("params"), (value, path) => {
			const s = r.fields(value, path);
			return {
				step: r.string(s, "step", path),
				status: r.known(
					s,
					"status",
					path,
					["pending", "inProgress", "completed"],
					"pending",
				),
			};
		}),
	};
}

export type RequestResolved = Pick<
	ServerRequestResolvedNotification,
	"threadId" | "requestId"
>;

export function requestResolved(r: Reader, params: unknown): RequestResolved {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		requestId: r.rpcId(o, "requestId", Place.of("params")),
	};
}

export type CodexTokenUsage = Pick<
	ThreadTokenUsageUpdatedNotification,
	"threadId" | "turnId"
> & {
	readonly total: Tokens;
	readonly last: Tokens;
	readonly modelContextWindow: number | null;
};

type Tokens = Pick<
	TokenUsageBreakdown,
	"totalTokens" | "inputTokens" | "cachedInputTokens" | "outputTokens"
>;

function tokens(r: Reader, value: unknown, path: Place): Tokens {
	const o = r.fields(value, path);
	return {
		totalTokens: r.number(o, "totalTokens", path),
		inputTokens: r.number(o, "inputTokens", path),
		cachedInputTokens: r.number(o, "cachedInputTokens", path),
		outputTokens: r.number(o, "outputTokens", path),
	};
}

export function tokenUsage(r: Reader, params: unknown): CodexTokenUsage {
	const o = r.fields(params, Place.of("params"));
	const usage = r.fields(o["tokenUsage"], Place.of("params.tokenUsage"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		total: tokens(r, usage["total"], Place.of("params.tokenUsage.total")),
		last: tokens(r, usage["last"], Place.of("params.tokenUsage.last")),
		modelContextWindow: r.nullableNumber(
			usage,
			"modelContextWindow",
			Place.of("params.tokenUsage"),
		),
	};
}

export type RateLimits = {
	/**
	 * The windows the update reports, primary before secondary. A window that
	 * is null in a sparse update is left out: "not reported this time", never
	 * "cleared".
	 */
	readonly windows: readonly UsageWindow[];
};

/**
 * The `rateLimits` snapshot of `account/rateLimits/updated`'s params, or —
 * `of` "result" — of `account/rateLimits/read`'s result: the same
 * `RateLimitSnapshot` under the same key.
 */
export function rateLimits(
	r: Reader,
	params: unknown,
	of: "params" | "result" = "params",
): RateLimits {
	const at = Place.of(of);
	const o = r.fields(params, at);
	const snapshot = r.fields(o["rateLimits"], at.at("rateLimits"));
	return {
		windows: (["primary", "secondary"] as const).flatMap((slot) => {
			const value = snapshot[slot];
			if (value === null || value === undefined) return [];
			const path = at.at("rateLimits").at(slot);
			const w = r.fields(value, path);
			const minutes = r.nullableNumber(w, "windowDurationMins", path);
			const resetsAt = r.nullableNumber(w, "resetsAt", path);
			return [
				{
					...usageWindow(minutes ?? slot),
					usedPercent: r.number(w, "usedPercent", path),
					// Unix seconds on the wire, as Codex's core protocol keeps it.
					resetsAt: resetsAt === null ? undefined : resetsAt * 1000,
				},
			];
		}),
	};
}

export type TurnErrorNotice = Pick<
	ErrorNotification,
	"threadId" | "turnId" | "willRetry"
> &
	TurnErrorFacts;

/**
 * `error`: a turn's error. One that will be retried (`willRetry`, a stream
 * Codex reconnects) is news; one that will not is the end of the turn, which
 * `turn/completed` then reports as failed.
 */
export function errorNotification(r: Reader, params: unknown): TurnErrorNotice {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		willRetry: r.nullableBoolean(o, "willRetry", Place.of("params")) ?? false,
		...turnError(r, o["error"], Place.of("params.error")),
	};
}

export type Warning = Pick<WarningNotification, "threadId" | "message">;

/** `warning` and `guardianWarning`: a message for the user and nothing else. */
export function warning(r: Reader, params: unknown): Warning {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.nullableString(o, "threadId", Place.of("params")),
		message: r.string(o, "message", Place.of("params")),
	};
}

export type ReviewStarted = Pick<
	ItemGuardianApprovalReviewCompletedNotification,
	"threadId" | "reviewId"
>;

/** `item/autoApprovalReview/started`: which review, on which thread. */
export function reviewStarted(r: Reader, params: unknown): ReviewStarted {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		reviewId: r.string(o, "reviewId", Place.of("params")),
	};
}

export type ReviewCompleted = ReviewStarted & {
	/** A finished review's outcome: it is never still in progress. */
	readonly status: Exclude<GuardianApprovalReview["status"], "inProgress">;
	readonly rationale: string | null;
};

/** `item/autoApprovalReview/completed`: the review's outcome and its reason. */
export function reviewCompleted(r: Reader, params: unknown): ReviewCompleted {
	const o = r.fields(params, Place.of("params"));
	const review = r.fields(o["review"], Place.of("params.review"));
	return {
		...reviewStarted(r, params),
		status: r.oneOf(review, "status", Place.of("params.review"), [
			"approved",
			"denied",
			"timedOut",
			"aborted",
		]),
		rationale: r.nullableString(review, "rationale", Place.of("params.review")),
	};
}

export type Summary = Pick<
	DeprecationNoticeNotification,
	"summary" | "details"
> &
	Pick<ConfigWarningNotification, "summary" | "details">;

/** `deprecationNotice` and `configWarning`: a summary for the user and its details. */
export function summaryNotice(r: Reader, params: unknown): Summary {
	const o = r.fields(params, Place.of("params"));
	return {
		summary: r.string(o, "summary", Place.of("params")),
		details: r.nullableString(o, "details", Place.of("params")),
	};
}

export const summaryWords = ({ summary, details }: Summary): string =>
	details === null ? summary : `${summary}\n${details}`;

export type Rerouted = Pick<
	ModelReroutedNotification,
	"threadId" | "fromModel" | "toModel"
> & {
	readonly reason: string;
};

export function rerouted(r: Reader, params: unknown): Rerouted {
	const o = r.fields(params, Place.of("params"));
	const reason = o["reason"];
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		fromModel: r.string(o, "fromModel", Place.of("params")),
		toModel: r.string(o, "toModel", Place.of("params")),
		reason: textOrJson(reason),
	};
}

/** `thread/closed`: which thread, and nothing else. */
export function threadClosed(
	r: Reader,
	params: unknown,
): Pick<ThreadClosedNotification, "threadId"> {
	return {
		threadId: r.string(
			r.fields(params, Place.of("params")),
			"threadId",
			Place.of("params"),
		),
	};
}

/** The thread a notification or a request of app-server's is about; undefined for one that names none. */
export function threadOf(params: unknown): string | undefined {
	const id = isJsonObject(params) ? params.threadId : undefined;
	return typeof id === "string" ? id : undefined;
}

export function threadStarted(r: Reader, params: unknown): ThreadFacts {
	return thread(
		r,
		r.fields(params, Place.of("params"))["thread"],
		Place.of("params.thread"),
	);
}

// ---------------------------------------------------------------------------
// Requests the server makes of DevHub.

export type CommandApproval = Pick<
	CommandExecutionRequestApprovalParams,
	"threadId" | "turnId" | "itemId"
> & {
	readonly kind: CommandExecutionRequestApprovalParams["kind"];
	readonly reason: string | null;
	readonly command: string | null;
	readonly cwd: string | null;
	readonly networkHost: string | null;
	readonly execpolicyAmendment: readonly string[] | null;
	readonly networkAmendments: readonly NetworkPolicyAmendment[];
};

export function commandApproval(r: Reader, params: unknown): CommandApproval {
	const o = r.fields(params, Place.of("params"));
	const network = o["networkApprovalContext"];
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		itemId: r.string(o, "itemId", Place.of("params")),
		kind:
			"kind" in o
				? r.oneOf(o, "kind", Place.of("params"), ["command", "writeStdin"])
				: "command",
		reason: r.nullableString(o, "reason", Place.of("params")),
		command: r.nullableString(o, "command", Place.of("params")),
		cwd: r.nullableString(o, "cwd", Place.of("params")),
		networkHost:
			network === null || network === undefined
				? null
				: r.string(
						r.fields(network, Place.of("params.networkApprovalContext")),
						"host",
						Place.of("params.networkApprovalContext"),
					),
		execpolicyAmendment: r.nullableArray(
			o,
			"proposedExecpolicyAmendment",
			Place.of("params"),
			r.stringItem,
		),
		networkAmendments: (
			r.nullableArray(
				o,
				"proposedNetworkPolicyAmendments",
				Place.of("params"),
				(value, path) => {
					const a = r.fields(value, path);
					return {
						host: r.string(a, "host", path),
						action: r.known(a, "action", path, ["allow", "deny"], null),
					};
				},
			) ?? []
		).flatMap((each) =>
			// An amendment DevHub cannot spell back is not offered.
			each.action === null ? [] : [{ host: each.host, action: each.action }],
		),
	};
}

export type FileChangeApproval = Pick<
	FileChangeRequestApprovalParams,
	"threadId" | "turnId" | "itemId"
> & { readonly reason: string | null };

export function fileChangeApproval(
	r: Reader,
	params: unknown,
): FileChangeApproval {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		itemId: r.string(o, "itemId", Place.of("params")),
		reason: r.nullableString(o, "reason", Place.of("params")),
	};
}

export type PermissionsApproval = Pick<
	PermissionsRequestApprovalParams,
	"threadId" | "turnId" | "itemId" | "cwd" | "reason"
> & {
	/** Granted back whole when the person allows it. */
	readonly permissions: {
		readonly network: JsonValue;
		readonly fileSystem: JsonValue;
	};
};

export function permissionsApproval(
	r: Reader,
	params: unknown,
): PermissionsApproval {
	const o = r.fields(params, Place.of("params"));
	const permissions = r.fields(
		o["permissions"],
		Place.of("params.permissions"),
	);
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		itemId: r.string(o, "itemId", Place.of("params")),
		cwd: r.string(o, "cwd", Place.of("params")),
		reason: r.nullableString(o, "reason", Place.of("params")),
		permissions: {
			network: r.json(permissions, "network"),
			fileSystem: r.json(permissions, "fileSystem"),
		},
	};
}

export type UserInputRequest = Pick<
	ToolRequestUserInputParams,
	"threadId" | "turnId" | "itemId"
> & {
	readonly questions: readonly (Pick<
		ToolRequestUserInputQuestion,
		"id" | "header" | "question" | "isOther" | "isSecret"
	> & {
		readonly options: readonly ToolRequestUserInputOption[];
	})[];
};

export function userInputRequest(r: Reader, params: unknown): UserInputRequest {
	const o = r.fields(params, Place.of("params"));
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		turnId: r.string(o, "turnId", Place.of("params")),
		itemId: r.string(o, "itemId", Place.of("params")),
		questions: r.array(o, "questions", Place.of("params"), (value, path) => {
			const q = r.fields(value, path);
			return {
				id: r.string(q, "id", path),
				header: r.string(q, "header", path),
				question: r.string(q, "question", path),
				isOther: r.boolean(q, "isOther", path),
				isSecret: r.boolean(q, "isSecret", path),
				options:
					r.nullableArray(q, "options", path, (option, at) => {
						const p = r.fields(option, at);
						return {
							label: r.string(p, "label", at),
							description: r.string(p, "description", at),
						};
					}) ?? [],
			};
		}),
	};
}

/**
 * An elicitation of the modes DevHub takes: a form, or a page to visit. The
 * `openai/form` modes come only to a client that opts into them at
 * `initialize`, which DevHub does not.
 *
 * A plain confirmation (a form of no fields) may offer to remember its
 * acceptance: `_meta.persist` names how long, as one mode or a list of them
 * (`codex_protocol::mcp_approval_meta`). A mode DevHub does not know is not
 * offered, as Codex's own terminal UI does not offer it.
 */
export function elicitation(
	r: Reader,
	params: unknown,
): Pick<McpServerElicitationRequestParams, "threadId"> & {
	readonly elicitation: Elicitation;
} {
	const o = r.fields(params, Place.of("params"));
	const mode = r.oneOf(o, "mode", Place.of("params"), ["form", "url"]);
	return {
		threadId: r.string(o, "threadId", Place.of("params")),
		elicitation: elicited({
			server: r.string(o, "serverName", Place.of("params")),
			message: r.string(o, "message", Place.of("params")),
			url: mode === "url" ? r.string(o, "url", Place.of("params")) : undefined,
			fields: () =>
				formFields(r, o.requestedSchema, Place.of("params.requestedSchema")),
			remember: () => persistModes(r, o._meta),
		}),
	};
}

/** The ways of remembering an acceptance `_meta.persist` offers, in DevHub's order. */
function persistModes(r: Reader, meta: unknown): Remember[] {
	if (meta === undefined || meta === null) return [];
	const m = r.fields(meta, Place.of("params._meta"));
	const persist = m.persist;
	if (persist === undefined || persist === null) return [];
	const offered =
		typeof persist === "string"
			? [persist]
			: r.array(m, "persist", Place.of("params._meta"), r.stringItem);
	return REMEMBERS.filter((mode) => offered.includes(mode));
}
