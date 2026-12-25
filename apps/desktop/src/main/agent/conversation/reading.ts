/**
 * A GUI Agent's conversation, read: what is its status, what does it say it is
 * doing, is anything wrong with it. This reading is where an Agent's status
 * comes from, and it reaches the model each time it changes
 * (`AgentRounds.changed`).
 */

import { standingOf } from "../../../model/conversationStanding.js";
import { ongoingWork } from "../../../model/ongoingWork.js";
import {
	stoppedAt,
	turnStop,
	conversationActivity,
	conversationStatus,
	lastEnd,
	contextKey,
	isGroupTurn,
	isMaintenanceTurn,
	permissionAsk,
	questionAsk,
} from "../../../model/conversationReadings.js";
import {
	sessionRuns,
	EMPTY_TRANSCRIPT,
	turnOf,
	type ConversationFailureCode,
	type McpState,
	type Transcript,
} from "../../../model/conversation.js";
import type { LimitResumer } from "./limitResume.js";
import type { PromptCache } from "../../../model/usage.js";
import type {
	AgentFailure,
	AgentFailureCode,
} from "../../../model/agentFailure.js";
import type {
	AgentRoundReading,
	AgentStanding,
	AgentStop,
	TurnFor,
} from "../../../model/agentReading.js";
import type { AgentStatus } from "../../../model/agentStatus.js";
import type { SessionId } from "../../../model/ids.js";
import { reasonOf } from "../../../model/failure.js";
import { machineFailed, HostLinkFailure } from "./hostFailure.js";
import {
	bothRead,
	reasonIn,
	Refusal,
	type Reason,
} from "../../../model/refusal.js";

export interface ConversationObservation
	extends Omit<AgentRoundReading, "injection"> {
	readonly status: AgentStatus;
	readonly failure: AgentFailure | undefined;
}

/**
 * Whether, and how, a conversation stands stopped by a failure
 * (`AgentStop`): the one reading of "neither at work nor at its prompt,
 * waiting on someone", for every CLI. Where the line between the person's
 * and DevHub's is drawn:
 *
 * - the provider or the CLI's process — a sign-in refused (`sign_in`), a
 *   turn that failed, a CLI that refused to start, a machine that failed
 *   DevHub (followed again on Retry) — is the person's to try again
 *   (`failed`);
 * - DevHub failing on what it read — a line it could not read
 *   (`protocol_mismatch`), its own code throwing — is DevHub's (`devhub`):
 *   a bug report, never asked of the person as theirs.
 *
 * Not a stop: a usage limit (`limitStop`, its own reading and reset), a
 * lost link DevHub follows again by itself, an idle CLI it could not put
 * to sleep (the conversation goes on).
 */
export function agentStop(reading: ConversationReading): AgentStop | undefined {
	const { transcript, lost, crashed } = reading;
	if (crashed !== undefined)
		return {
			kind: followsAgain(crashed) ? "failed" : "devhub",
			reason: reasonOf(crashed),
		};
	if (lost !== undefined) return undefined;
	const { state } = transcript;
	if (state.phase === "broken")
		return {
			kind:
				state.failure.code === "not_signed_in"
					? "sign_in"
					: state.failure.code === "refused"
						? "failed"
						: "devhub",
			reason: bothRead(state.failure.detail),
		};
	const stopped = turnStop(transcript);
	return stopped === undefined
		? undefined
		: { kind: stopped.kind, reason: bothRead(stopped.detail) };
}

const FAILURE_CODES: Readonly<
	Record<ConversationFailureCode, AgentFailureCode>
> = {
	protocol_mismatch: "conversation_protocol_mismatch",
	not_signed_in: "conversation_not_signed_in",
	refused: "conversation_refused",
};

/**
 * The cache with when DevHub will compact it, the same object while neither
 * changes: the model tells an Agent's cache changed by identity.
 */
const withAutoCompact = new WeakMap<
	PromptCache,
	{ readonly at: number; readonly cache: PromptCache }
>();

function promptCacheOf(
	cache: PromptCache | undefined,
	autoCompactAt: number | undefined,
): PromptCache | undefined {
	if (cache === undefined || autoCompactAt === undefined) return cache;
	const known = withAutoCompact.get(cache);
	if (known?.at === autoCompactAt) return known.cache;
	const merged = { ...cache, autoCompactAt };
	withAutoCompact.set(cache, { at: autoCompactAt, cache: merged });
	return merged;
}

/** The step `AgentRoundReading.context` is counted in, in tokens. */
const CONTEXT_STEP = 10_000;

function contextOf(
	usage: Transcript["usage"],
): Pick<AgentRoundReading, "context"> {
	const tokens = usage?.contextTokens;
	if (tokens === undefined) return {};
	const window = usage?.contextWindow;
	return {
		context: {
			tokens: Math.floor(tokens / CONTEXT_STEP) * CONTEXT_STEP,
			...(window === undefined ? {} : { window }),
		},
	};
}

/**
 * Whether following the journal again can get past what stopped it
 * (`AgentConversation.followAgain`), which the reading offers Retry by and
 * the conversation refuses by.
 *
 * It can when the machine failed DevHub (`machineFailed`, the one rule of
 * that), or when the round gave up following a lost link again
 * (`HostGaveUp`). A machine's failure of a command the host's link ran is
 * not here at first: the link takes it as its own (`linkFailure`), and the
 * conversation is `lost`, which the round follows again by itself until it
 * gives up. One that reached the conversation by another way stopped it,
 * and Retry is the way on.
 *
 * Anything else is DevHub's own failure — a bug, met while it took a line in
 * — which can have stopped the adapter halfway through that line, and which
 * following again would meet again.
 */
export function followsAgain(crashed: Error): boolean {
	return machineFailed(crashed) || crashed instanceof HostGaveUp;
}

/**
 * Whether the round follows a lost link again by itself (`reattach`): every
 * loss but host files gone, which nothing makes again for a running host.
 */
export function followedAgainByItself(lost: HostLinkFailure): boolean {
	return lost.code !== "state_missing";
}

/**
 * A lost link the round gave up following again: the same kind of failure
 * too many times running, or for too long (`LinkLoss`).
 * It stops the conversation, and Retry (`followsAgain`) starts the count
 * again.
 */
export class HostGaveUp extends Refusal {
	constructor(
		readonly lost: HostLinkFailure,
		readonly attempts: number,
		readonly seconds: number,
	) {
		const gaveUp = `${String(seconds)} 秒のあいだに ${String(attempts)} 回、同じ失敗で追い直せなかったため、DevHub はこの会話を追うのをやめました`;
		super(`${gaveUp}: ${lost.message}`, `${gaveUp}。${lost.shown}`, {
			cause: lost,
		});
		this.name = "HostGaveUp";
	}
}

/** How the conversation stands, with what only one that stands so has. */
function standingRead(reading: ConversationReading): AgentStanding {
	const { transcript } = reading;
	const rereading =
		reading.restoring === true ? { rereading: true as const } : {};
	const stop = agentStop(reading);
	const turnFor: { readonly turnFor?: TurnFor } = isMaintenanceTurn(transcript)
		? { turnFor: "upkeep" }
		: isGroupTurn(transcript)
			? { turnFor: "group" }
			: {};
	const at = standingOf(transcript);
	switch (at) {
		case "unread":
		case "changing":
		case "held":
			return { at, ...rereading };
		case "broken":
			return { at, stop: stop!, ...rereading };
		case "asked": {
			const permission = permissionAsk(transcript);
			const question = questionAsk(transcript);
			return {
				at,
				...(permission === undefined ? {} : { permission }),
				...(question === undefined ? {} : { question }),
				...turnFor,
				...rereading,
			};
		}
		case "turn":
		case "going":
			return { at, ...turnFor, ...rereading };
		case "written":
		case "background":
		case "rest":
			return { at, ...(stop === undefined ? {} : { stop }), ...rereading };
	}
}

/**
 * Words of DevHub's own that are due are the turn they are about to start, as
 * a held message on its way is (`conversationStatus`): an Agent is not
 * finished between one turn and the next its loop or its goal brings.
 */
function goesOn(
	status: AgentStatus,
	reading: ConversationReading,
): AgentStatus {
	return status === "idle" && reading.saying === true ? "working" : status;
}

/** A conversation nobody follows, and why: it is not read at all, whatever the last thing it said was. */
export function unfollowed(reason: Reason): ConversationObservation {
	return {
		status: "unknown",
		standing: { at: "unread" },
		activity: undefined,
		failure: { code: "conversation_host_lost", reason },
	};
}

export function observeConversation(
	reading: ConversationReading,
): ConversationObservation {
	const { transcript, lost, crashed } = reading;
	if (crashed !== undefined) {
		return {
			status: "error",
			standing: { at: "unread", stop: agentStop(reading)! },
			activity: undefined,
			failure: {
				code: "conversation_failed",
				reason: reasonOf(crashed),
				...(followsAgain(crashed) ? { retryable: true as const } : {}),
			},
		};
	}
	if (lost !== undefined) {
		const next =
			lost.code === "sign_in_failed"
				? "マシンに再びサインインすれば、DevHub は止まったところから続けます。"
				: "DevHub は毎回試し直し、できるようになれば止まったところから続けます。";
		// The same words every attempt: a new reason is a new failure on the pane.
		return unfollowed(
			!followedAgainByItself(lost)
				? { message: lost.message, shown: lost.shown }
				: reasonIn(
						lost,
						(why) => `${why} ${next}`,
						(why) => `${why}${next}`,
					),
		);
	}
	const { state } = transcript;
	return {
		status: goesOn(conversationStatus(transcript), reading),
		standing: standingRead(reading),
		// Asleep, it still says what it last did: the sleep is a mark beside
		// the words (`asleep`), never the words.
		activity: conversationActivity(transcript),
		...(reading.asleep === true ? { asleep: true as const } : {}),
		contextKey: contextKey(transcript),
		...contextOf(transcript.usage),
		...(() => {
			const runs = sessionRuns(transcript.session);
			return runs === undefined ? {} : { runs };
		})(),
		...ongoingWork(transcript),
		...(() => {
			const outcome = lastEnd(transcript)?.outcome;
			if (outcome === undefined) return {};
			const stopped = stoppedAt(transcript);
			return {
				lastTurn: {
					outcome,
					...(stopped === undefined
						? {}
						: {
								stopped:
									stopped.kind === "limit"
										? { ...stopped, over: false, ...reading.limit }
										: stopped,
							}),
				},
			};
		})(),
		promptCache: promptCacheOf(
			transcript.usage?.promptCache,
			reading.autoCompactAt,
		),
		failure:
			state.phase === "broken"
				? {
						code: FAILURE_CODES[state.failure.code],
						reason: bothRead(state.failure.detail),
					}
				: reading.releaseFailure !== undefined
					? {
							code: "conversation_release_failed",
							reason: reading.releaseFailure,
						}
					: undefined,
	};
}

/**
 * What the rest of DevHub reads of a conversation between its events: the
 * round's observation (`observeConversation`), the session its CLI named, and
 * its MCP servers (what a sign-in is offered for). Small, plain data, the same
 * while the conversation says the same: it crosses from the conversation
 * engine to main when it changes, where the transcript does not.
 */
export interface ConversationFacts {
	readonly observation: ConversationObservation;
	readonly sessionId: SessionId | undefined;
	readonly mcpServers: McpState["servers"];
	/**
	 * Since when words of DevHub's have waited though nothing they wait for
	 * goes on, by the conversation's clock (`Silence`): written, untaken and
	 * nothing said since, or held while the Agent is at its prompt, or waits
	 * for the person to decide about them; the earlier. Undefined while none
	 * does.
	 */
	readonly silentSince: number | undefined;
	/**
	 * How many lines DevHub has written to the conversation's host: the
	 * length of what it wrote (`in.log`), read back with the journal after
	 * a restart of the engine, so it grows only and is the same for the same
	 * line. A write's receipt (`WriteReceipt`) is this number after it: facts
	 * at or past it have folded the write.
	 */
	readonly written: number;
	/**
	 * Whether a message DevHub wrote is not taken yet (`Transcript.sending`):
	 * written and folded, its turn not opened.
	 */
	readonly sending: boolean;
	/**
	 * The last entry while no turn runs, undefined while one does: another
	 * once another turn is over, and once something is said outside a turn (a
	 * notice), though the Agent reads the same.
	 */
	readonly lastAtRest: string | undefined;
	/** The requests open now, by id: another asked while one is open changes no status. */
	readonly asking: readonly string[];
	/**
	 * The Agent's program ended, and the person has not said a word to it
	 * since (see "Asleep"): what waited for it then is not sent by itself.
	 */
	readonly unasked: boolean;
	/** When the Agent's loop comes next by itself (`LoopKeeper.comesAt`); undefined while none does. */
	readonly loopAt: number | undefined;
	/** When DevHub goes on with it after the usage limit it stopped at (`limitResume.ts`); undefined while it stands at none. */
	readonly limitResumeAt: number | undefined;
	/**
	 * The journal has been read as far as it was on attaching: the rest of
	 * the facts are of the Agent now, not of a past the replay passes through.
	 */
	readonly journalRead: boolean;
	/**
	 * What of DevHub's own goes on with the session, as lines of its journal
	 * (`ownLines.ts`): its loop and DevHub's goal, stopped by a close. The
	 * journal of an Agent opened again on it begins with them.
	 */
	readonly carries: readonly string[];
	/**
	 * The CLI works toward its goal by itself wherever its session is opened
	 * (Codex's): it is paused before the Agent is closed.
	 */
	readonly goalGoesOnReopened: boolean;
}

/** What the engine keeps of a conversation besides its reading. */
type EngineKeeps = Pick<
	ConversationFacts,
	"silentSince" | "written" | "loopAt" | "journalRead" | "carries"
>;

/** What main reads of a conversation: `reading` as it stands, and what its engine `keeps`. */
export function conversationFacts(
	reading: ConversationReading,
	keeps: EngineKeeps,
): ConversationFacts {
	const { transcript } = reading;
	const { entries, goal, limitResume, session, state } = transcript;
	return {
		...keeps,
		observation: observeConversation(reading),
		sessionId: session.sessionId,
		mcpServers: transcript.mcp.servers,
		sending: transcript.sending.length > 0,
		lastAtRest:
			reading.restoring === true ||
			state.phase === "connecting" ||
			(turnOf(state) ?? "none") !== "none"
				? undefined
				: entries.at(-1)?.id,
		asking: transcript.requests.map((request) => request.id),
		goalGoesOnReopened:
			goal?.status === "active" &&
			session.goals?.by === "cli" &&
			session.goals.pause,
		unasked: transcript.unasked,
		limitResumeAt:
			limitResume?.kind === "scheduled" ? limitResume.at : undefined,
	};
}

/** What a conversation nobody has opened yet reads as. */
export const FIRST_FACTS: ConversationFacts = conversationFacts(
	{ transcript: EMPTY_TRANSCRIPT, lost: undefined, crashed: undefined },
	{
		silentSince: undefined,
		written: 0,
		loopAt: undefined,
		journalRead: false,
		carries: [],
	},
);

/**
 * What a command wrote (`AgentConversation.command`): the conversation's
 * `written` after its lines — the revision a reader waits for the facts to
 * reach before it reads the turn off them.
 */
export interface WriteReceipt {
	readonly written: number;
}

export interface ConversationReading {
	readonly transcript: Transcript;
	/** Why the journal is not being followed now, if it is not. */
	readonly lost: HostLinkFailure | undefined;
	/**
	 * What stopped the conversation, if something DevHub did not expect did:
	 * until Retry, if it can be retried (`followsAgain`), else for good.
	 */
	readonly crashed: Error | undefined;
	/** DevHub has something to say to the Agent by itself, now: anything but a compaction, which is no work. */
	readonly saying?: boolean;
	/** When DevHub will compact the idle conversation to beat its cache's expiry, if it will. */
	readonly autoCompactAt?: number | undefined;
	/** The usage limit it stands stopped at, by the one that knows when it is over (`LimitResumer.limit`). */
	readonly limit?: LimitResumer["limit"];
	/**
	 * The journal an earlier DevHub read is being read again (attaching after a
	 * restart of DevHub): what it shows is the past, not work happening now.
	 */
	readonly restoring?: boolean;
	/**
	 * Why the idle CLI could not be put to sleep, or not everything it started
	 * stopped: what is still running that should not be (see "Asleep").
	 */
	readonly releaseFailure?: Reason;
	/**
	 * No CLI is running, stopped as idle or its program ended (see "Asleep"):
	 * whatever needs it next starts it again.
	 */
	readonly asleep?: true;
}
