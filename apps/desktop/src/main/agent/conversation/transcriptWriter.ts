/**
 * The one writer of a GUI Agent's transcript: the bookkeeping every protocol
 * adapter needs, held by the adapter (`protocolAdapter.ts`), which only
 * translates its protocol.
 *
 * It folds each event as it is emitted, so the adapter reads its next steps
 * from what it has said (`current`). A throw leaves it spent
 * (`protocolAdapter.ts` says why).
 *
 * What differs between the protocols is a parameter
 * (`TranscriptWriterOptions`). The id of a notice is among them: journals are
 * replayed, so each protocol keeps the ids it has always given.
 */

import { cutTo } from "../../../model/cutText.js";
import type { LiveRequest } from "../../../model/tokenRequest.js";
import type { SessionId } from "../../../model/ids.js";
import { standingOf, clearOf } from "../../../model/conversationStanding.js";
import {
	isJsonObject,
	type JsonValue,
	sameJson,
} from "../../../model/jsonValue.js";
import {
	TranscriptFold,
	TranscriptInvariantError,
	withTurnEnded,
	withWorkEnded,
} from "../../../model/transcriptFold.js";
import {
	entryId,
	type ConversationEvent,
	type ConversationFailureCode,
	type ConversationState,
	type Denial,
	type EntryId,
	type NoticeEntry,
	type McpState,
	type RunningTask,
	type SessionAsk,
	type SessionFacts,
	type ToolEntry,
	type Transcript,
	type TranscriptEntry,
	type TurnEndEntry,
	type TurnStopped,
	askedIn,
	turnOf,
	isUp,
	type EntryLevel,
	type StartedWorkState,
} from "../../../model/conversation.js";
import {
	inWords,
	signInSaid,
	usageLimitSaid,
} from "../../../model/providerWords.js";
import {
	NO_USAGE,
	withRateLimits,
	type Usage,
	type UsageWindow,
} from "../../../model/usage.js";
import {
	sameRunningTasks,
	turnRuns,
	rewindTargets,
	standingEnd,
} from "../../../model/conversationReadings.js";
import {
	NOTICE_WORDS,
	noticeDetail,
	type NoticeLine,
} from "../../../model/noticeWords.js";
import {
	crashed,
	endingDetail,
	startFailed,
	startFailedWords,
	type HostEnding,
} from "./hostOver.js";
import { UnreadableMark } from "./journalMarks.js";
import type { AdapterStep } from "./protocolAdapter.js";
import type { DrawnMessages } from "./claude/drawnMessages.js";

/** The names are asked each time: a CLI names itself only once it is greeted. */
export interface TranscriptWriterOptions {
	/** The agent, as the transcript's sentences name it (`NOTICE_WORDS`). */
	readonly agent: () => string;
	/** The program with its version, as the log and a notice's detail name it. */
	readonly program: () => string;
	/** Whose adapter this is, as DevHub's own refusals name it. */
	readonly adapter: () => string;
	readonly noticeId: () => EntryId;
	/**
	 * For a protocol that tells of them: published at the end of each step, when
	 * that is news.
	 */
	readonly mcp?: () => McpState;
	/** Published at the end of each step (`Transcript.asked`), when that is news. */
	readonly asked: () => readonly SessionAsk[];
	/** Whether a message DevHub wrote waits for the end of the turn that answers it. */
	readonly waits: () => boolean;
	/** What the person does to sign it in (`signInHow`). */
	readonly signIn: () => string;
	/**
	 * As far as it says: on an API key it meets no limit of a plan's
	 * (`TurnStopped`).
	 */
	readonly onPlan: () => boolean;
	/** Asked once an event: then it is not told. */
	readonly takenBack?: DrawnMessages["takenBack"];
	/** What the protocol ends before a notice is drawn, for one whose message goes on until something else is. */
	readonly beforeNotice?: () => void;
}

export interface TurnEnded extends Omit<TurnEndEntry, "kind"> {
	/** `history`: read back from a session's past, which stops nothing now. */
	readonly when: ReadWhen;
	/** The protocol's own signal that the provider refused the turn for want of a sign-in. */
	readonly signedOut?: boolean;
}

export type ReadWhen = "live" | "history";

/** What is kept of a line that is no JSON, for the notice's detail. */
export const rawStart = (line: string): string => cutTo(line, 4_000);

export class TranscriptWriter {
	readonly fold = new TranscriptFold();
	private spent = false;
	private readonly came = new Map<string, number>();
	/** When each call was made (`callMade`), for the work it started. */
	private readonly madeAt = new Map<EntryId, number>();
	private readonly refused = new Set<EntryId>();
	/** It names the end of a turn the program's end cut (`programEnded`). */
	private endings = 0;

	/**
	 * The instant of the line being folded, in ms since the epoch
	 * (`ProtocolAdapter.sent`): the CLI's own time for it, else `at`. An instant
	 * in the transcript is taken from this and nothing else.
	 */
	lineAt: number | undefined;

	/** A restart to say once its CLI is ready (`programReplaced`). */
	private restarting = false;

	// What the current call produced.
	private events: ConversationEvent[] = [];
	private writes: string[] = [];
	private requests: LiveRequest[] = [];

	constructor(private readonly options: TranscriptWriterOptions) {}

	get agent(): string {
		return this.options.agent();
	}

	get program(): string {
		return this.options.program();
	}

	get transcript(): Transcript {
		return this.fold.snapshot();
	}

	get current(): Transcript {
		return this.fold.current;
	}

	entry(id: EntryId): TranscriptEntry | undefined {
		return this.fold.entry(id);
	}

	spawnState(entry: ToolEntry, state: StartedWorkState): void {
		if (entry.spawns === undefined || entry.spawns.state === state) return;
		this.emit({
			kind: "entry",
			entry: { ...entry, spawns: { ...entry.spawns, state } },
		});
	}

	goalGone(): void {
		if (this.current.goal !== undefined)
			this.emit({ kind: "goal", goal: undefined });
	}

	tool(id: EntryId): ToolEntry | undefined {
		const found = this.entry(id);
		return found?.kind === "tool" ? found : undefined;
	}

	get running(): boolean {
		const { state } = this.current;
		return turnOf(state) === "running";
	}

	/**
	 * Signed out, refused, or a failure the agent reported: it takes no more
	 * commands.
	 */
	get broken(): boolean {
		return this.current.state.kind === "broken";
	}

	// -------------------------------------------------------------------------
	// One call at a time.

	refuseIfSpent(): void {
		if (this.spent) {
			throw new Error(
				`this ${this.options.adapter()} adapter is spent: an earlier line broke it, and it takes nothing further`,
			);
		}
	}

	refuseUnlessRewindable(message: EntryId): void {
		if (!rewindTargets(this.current).has(message)) {
			throw new Error(
				`${message} is not a message the conversation can be rewound to now`,
			);
		}
	}

	refuseUnlessIdle(what: string): void {
		if (!clearOf("turn", standingOf(this.current))) {
			throw new Error(
				`the ${this.options.adapter()} conversation is not idle, so it cannot ${what} now`,
			);
		}
	}

	step(at: number | undefined, work: () => void): AdapterStep {
		this.refuseIfSpent();
		this.spent = true;
		this.events = [];
		this.writes = [];
		this.requests = [];
		this.lineAt = at;
		work();
		this.publishMcp();
		this.publishAsked();
		this.spent = false;
		return {
			events: this.events,
			replies: this.writes,
			...(this.requests.length === 0 ? {} : { used: this.requests }),
		};
	}

	/**
	 * A step that reads a line the CLI printed. One that cannot be taken in is
	 * skipped from there on: the conversation goes on.
	 */
	read(line: string, at: number | undefined, work: () => void): AdapterStep {
		return this.step(at, () => {
			try {
				work();
			} catch (error: unknown) {
				if (error instanceof UnreadableMark)
					this.unreadable(line, error.message);
				else if (error instanceof TranscriptInvariantError)
					this.unfolded(line, error);
				else throw error;
			}
		});
	}

	/**
	 * `encode` and `opening`: lines only. Nothing is emitted, and nothing moves
	 * but the id counters, and those only after every check has passed — so a
	 * refused command (DevHub's own bug) leaves the adapter as it was, not spent.
	 */
	lines(work: () => void): readonly string[] {
		this.refuseIfSpent();
		this.events = [];
		this.writes = [];
		work();
		if (this.events.length > 0) {
			throw new Error(
				`encoding a ${this.options.adapter()} command produced events`,
			);
		}
		return this.writes;
	}

	used(request: LiveRequest | undefined): void {
		if (request !== undefined) this.requests.push(request);
	}

	write(line: string): void {
		this.writes.push(line);
	}

	// -------------------------------------------------------------------------
	// What the transcript is told.

	emit(event: ConversationEvent): void {
		if (this.options.takenBack?.(event) === true) return;
		this.tell(event.kind === "entry" ? this.asRefused(event) : event);
	}

	private tell(event: ConversationEvent): void {
		this.fold.apply(event);
		this.events.push(event);
		for (const broke of this.fold.takeLedgerBreaks())
			this.notice(
				"error",
				NOTICE_WORDS.ledgerBroke(this.options.agent()),
				`${this.options.program()}: ${broke}`,
			);
	}

	setState(state: ConversationState): void {
		if (this.restarting && turnOf(state) !== "rewinding") {
			this.restarting = false;
			if (state.kind === "ready")
				this.notice("info", NOTICE_WORDS.restarted(), undefined);
		}
		this.emit({
			kind: "state",
			state,
			...(this.lineAt === undefined ? {} : { at: this.lineAt }),
		});
	}

	/** Until the CLI is started again. */
	breaks(code: ConversationFailureCode, detail: string): void {
		this.setState({ kind: "broken", failure: { code, detail } });
	}

	signInRefused(signal: boolean, words: string | undefined): boolean {
		return signal || signInSaid(words);
	}

	/** `words` are the CLI's own; none when it only said that it has no account. */
	notSignedIn(words: string | undefined): void {
		this.breaks(
			"not_signed_in",
			`${
				words === undefined || words === ""
					? `${this.program} はサインインしていません。`
					: `${this.program} の応答: “${inWords(words)}”。`
			}${this.options.signIn()}`,
		);
	}

	turnOpen(open: boolean): void {
		if (this.current.turnOpen !== open) this.emit({ kind: "turn-open", open });
	}

	/**
	 * A turn is under way too while a message written waits to be answered, for
	 * that is the next one, and the Agent is at no moment at rest before it.
	 */
	underWay(runs: boolean): "none" | "running" {
		return runs || this.options.waits() ? "running" : "none";
	}

	/** A conversation that stopped stays so. */
	turnNow(runs: boolean): void {
		if (this.broken) return;
		const turn = this.underWay(runs);
		const { state, turnStartedAt } = this.current;
		// Nothing recorded the start of a turn whose message was read back from
		// the log: the first line of it that carries a time is the first instant
		// known of it.
		const dated =
			turn === "running" &&
			turnStartedAt === undefined &&
			this.lineAt !== undefined;
		if (turnOf(state) !== turn || dated) this.setState({ kind: "ready", turn });
	}

	compacting(compacting: boolean): void {
		if (compacting && !this.running) return;
		if (this.current.compacting !== compacting)
			this.emit({ kind: "compacting", compacting });
	}

	session(session: SessionFacts): void {
		if (sameJson(session, this.current.session)) return;
		this.emit({ kind: "session", session });
	}

	usage(news: Partial<Usage>): void {
		const told = this.current.usage;
		const usage = { ...(told ?? NO_USAGE), ...news };
		if (!sameJson(usage, told)) this.emit({ kind: "usage", usage });
	}

	/**
	 * The CLI told of its plan's limits: each window it names, and, where it says
	 * a limit refused it, that limit's reset. True where that was about the turn
	 * that ended last, stopped at a limit the CLI had not said the reset of: then
	 * it is said on that end now.
	 */
	limits(
		windows: readonly UsageWindow[],
		refused?: { readonly resetsAt: number | undefined },
	): boolean {
		this.usage({
			rateLimits: withRateLimits(this.current.usage?.rateLimits, windows),
		});
		if (refused === undefined) return false;
		const end = standingEnd(this.current);
		if (end?.stopped?.kind !== "limit" || end.stopped.resetsAt !== undefined)
			return false;
		const { resetsAt } = refused;
		if (resetsAt !== undefined)
			this.emit({
				kind: "entry",
				entry: { ...end, stopped: { kind: "limit", resetsAt } },
			});
		return true;
	}

	/** `at` by the CLI's own clock. */
	callMade(id: EntryId, at: number): void {
		this.madeAt.set(id, at);
	}

	backgroundTasks(started: readonly Omit<RunningTask, "startedAt">[]): void {
		const tasks = started.map((task) => ({
			...task,
			startedAt:
				task.callId === undefined ? undefined : this.madeAt.get(task.callId),
		}));
		if (sameRunningTasks(tasks, this.current.backgroundTasks)) return;
		this.emit({ kind: "background-tasks", tasks });
	}

	/**
	 * A missing sign-in stops the conversation: no turn gets past it until the
	 * person signs in again.
	 */
	turnEnd({ when, signedOut = false, ...end }: TurnEnded): void {
		const failed = end.outcome === "failed" ? end.detail : undefined;
		this.emit({
			kind: "entry",
			entry: {
				...end,
				kind: "turn-end",
				stopped: this.stopOf(end, when, failed),
			},
		});
		if (when === "live" && this.signInRefused(signedOut, failed))
			this.notSignedIn(end.detail);
	}

	/**
	 * A limit is the plan's, or none; one that stopped a turn of the past is over
	 * by now, and was not this Agent's.
	 */
	private stopOf(
		{ stopped }: Pick<TurnEndEntry, "stopped">,
		when: TurnEnded["when"],
		failed: string | undefined,
	): TurnStopped | undefined {
		if (stopped !== undefined && stopped.kind !== "limit") return stopped;
		if (when === "history" || !this.options.onPlan()) return undefined;
		if (stopped !== undefined) return stopped;
		return usageLimitSaid(failed) === undefined
			? undefined
			: { kind: "limit", resetsAt: undefined };
	}

	/**
	 * The CLI's program ended with its host (`hostOver.ts`): `gone` lets go of
	 * what the adapter keeps of that CLI. A turn running, or a message written and
	 * unanswered, was cut: the turn ends there, and only the person has it gone on
	 * with. What broke the conversation before stays its last word.
	 */
	programEnded(ending: HostEnding, gone: () => void): void {
		const { state, sending } = this.current;
		const cut = sending.length > 0 || turnRuns(this.current);
		const detail = endingDetail(this.options.program(), ending);
		this.cliGone(gone);
		if (cut) {
			this.endings += 1;
			this.turnEnd({
				id: entryId(`program-ended/${String(this.endings)}`),
				outcome: "interrupted",
				detail: undefined,
				usage: undefined,
				durationMs: undefined,
				stopped: { kind: "cut" },
				when: "live",
				answers: [],
			});
			this.notice(
				"warning",
				NOTICE_WORDS.turnCut(this.options.agent()),
				detail,
			);
		}
		if (state.kind === "broken") return;
		if (startFailed(ending, isUp(state))) {
			console.warn(`[devhub] ${detail}`);
			return this.breaks(
				"refused",
				startFailedWords(this.options.agent(), ending),
			);
		}
		if (!cut && crashed(ending))
			this.notice(
				"warning",
				NOTICE_WORDS.programCrashed(this.options.agent()),
				detail,
			);
		this.setState({ kind: "ready", turn: "none" });
	}

	/**
	 * The CLI's program was replaced by another, to `why`. `gone` lets go of what
	 * the adapter keeps of the CLI that went; the new one is greeted next, by the
	 * adapter, which says what became of the conversation (`rewound`,
	 * `sessionSwitched`) once its CLI has done it. A restart is said once the new
	 * CLI is ready (`setState`): one that does not start was not started again.
	 */
	programReplaced(
		why: "restart" | "rewind" | "resume",
		gone: () => void,
	): void {
		this.cliGone(gone);
		this.restarting = why === "restart";
		this.setState({ kind: "ready", turn: "rewinding" });
	}

	private cliGone(gone: () => void): void {
		this.turnOpen(false);
		this.dropUnanswered();
		gone();
		this.emit({ kind: "restarted" });
	}

	/**
	 * Every message written that nothing has answered never will be: the CLI that
	 * had it is gone.
	 */
	dropUnanswered(): void {
		const sends = this.fold.unanswered();
		if (sends.length > 0)
			this.emit({ kind: "dropped", sends, reason: "cli_gone" });
	}

	/**
	 * The other session's past comes next: what was going in the one it left is
	 * not this one's.
	 */
	sessionSwitched(sessionId: SessionId): void {
		this.turnOpen(false);
		this.dropUnanswered();
		this.backgroundTasks([]);
		this.emit({ kind: "session-switched", sessionId });
	}

	/**
	 * For entries read back from a session's past, with no `restarted` to say that
	 * what they started is no longer running.
	 */
	workEnded(entries: readonly TranscriptEntry[] = this.current.entries): void {
		this.over(entries, (entry) =>
			entry.kind === "tool" ? withWorkEnded(entry) : entry,
		);
	}

	/**
	 * For a protocol that does not close a turn's entries itself, as Claude Code
	 * does; the adapter says which were that turn's.
	 */
	turnLeft(entries: readonly TranscriptEntry[]): void {
		this.over(entries, withTurnEnded);
	}

	/** `denial`: who refused it and why, where the CLI's own check did. */
	callRefused(id: EntryId, denial: Denial | undefined): void {
		this.refused.add(id);
		const call = this.tool(id);
		if (call !== undefined && denial !== undefined)
			this.emit({ kind: "entry", entry: { ...call, denial } });
	}

	private asRefused(
		event: Extract<ConversationEvent, { kind: "entry" }>,
	): ConversationEvent {
		const { entry } = event;
		return entry.kind === "tool" &&
			(entry.status === "failed" || entry.status === "interrupted") &&
			this.refused.has(entry.id)
			? { ...event, entry: { ...entry, status: "denied" } }
			: event;
	}

	private over(
		entries: readonly TranscriptEntry[],
		ended: (entry: TranscriptEntry) => TranscriptEntry,
	): void {
		for (const entry of entries) {
			const now = ended(entry);
			if (now !== entry) this.emit({ kind: "entry", entry: now });
		}
	}

	private publishMcp(): void {
		const mcp = this.options.mcp?.();
		if (mcp === undefined || sameJson(mcp, this.current.mcp)) return;
		this.emit({ kind: "mcp", mcp });
	}

	private publishAsked(): void {
		const asked = askedIn(this.current.state, this.options.asked());
		if (sameJson(asked, this.current.asked)) return;
		this.emit({ kind: "asked", asked });
	}

	// -------------------------------------------------------------------------
	// Notices.

	/**
	 * `said` is the program's account of it (DevHub's own, or the agent's text)
	 * and `raw` the event: the notice's detail, never drawn.
	 */
	notice(
		level: EntryLevel,
		words: NoticeLine,
		said: string | undefined,
		raw?: JsonValue,
		/** With no `parent` it is told in the conversation itself, not under a call. */
		more: Partial<Pick<NoticeEntry, "parentId" | "id" | "folded">> & {
			/** The caller logged it already, in its own words. */
			readonly logged?: boolean;
		} = {},
	): void {
		const folded = more.folded ?? [];
		if (said !== undefined && level !== "info" && more.logged !== true)
			console.warn(`[devhub] ${said}`);
		this.options.beforeNotice?.();
		this.emit({
			kind: "entry",
			entry: {
				kind: "notice",
				id: more.id ?? this.options.noticeId(),
				parentId: more.parentId ?? null,
				level,
				text: words.text,
				...(words.quoted === undefined ? {} : { quoted: words.quoted }),
				detail: noticeDetail(said, raw),
				...(folded.length === 0 ? {} : { folded }),
			},
		});
	}

	/**
	 * Once per `key` for the adapter's life: news that every message carrying it
	 * would otherwise repeat.
	 */
	noticeOnce(
		key: string,
		level: EntryLevel,
		words: NoticeLine,
		said: string | undefined,
		raw: JsonValue | undefined,
	): void {
		if (this.times(key) === 1) this.notice(level, words, said, raw);
	}

	/** `why`: when there is more to say. */
	unserved(method: string, raw: JsonValue | undefined, why?: string): void {
		this.noticeOnce(
			`unserved/${method}`,
			"warning",
			NOTICE_WORDS.requestRefused(this.agent),
			`${this.program} asked DevHub for \`${method}\`, which DevHub does not serve${why === undefined ? "" : ` (${why})`}; DevHub refused it.`,
			raw,
		);
	}

	/** Quietly: the conversation's content comes in other ways. */
	undrawn(name: string, raw: JsonValue | undefined): void {
		this.noticeOnce(
			`undrawn/${name}`,
			"info",
			NOTICE_WORDS.undrawn(this.agent),
			`${this.program} reported \`${name}\``,
			raw,
		);
	}

	/**
	 * A line of the CLI's, or part of one, that DevHub could not take: what it
	 * carried before that stands, and the rest of it is skipped. Never silent,
	 * never the conversation's end.
	 */
	lost(
		kind: string,
		words: NoticeLine,
		said: string,
		raw: JsonValue | undefined,
		/** Where DevHub's own code failed on it. */
		stack?: string,
	): void {
		const times = this.times(`lost/${kind}`);
		console.warn(
			`[devhub] ${said}${times === 1 ? "" : ` (${String(times)} of this kind so far)`}`,
			...(stack === undefined ? [] : [stack]),
		);
		if (times > 1) return;
		this.notice(
			"warning",
			words,
			`${said}. Later ones of this kind are skipped too, and only logged.`,
			raw,
			{ logged: true },
		);
	}

	unreadable(line: string, why: string): void {
		this.lost(
			"line",
			NOTICE_WORDS.unread(this.agent),
			`${this.program} printed a line DevHub cannot read (${why}); DevHub read past it`,
			rawStart(line),
		);
	}

	/** In the adapter's life, this one counted. */
	times(key: string): number {
		const times = (this.came.get(key) ?? 0) + 1;
		this.came.set(key, times);
		return times;
	}

	private unfolded(line: string, error: TranscriptInvariantError): void {
		let kind = "line";
		let raw: JsonValue | undefined = rawStart(line);
		try {
			const parsed = JSON.parse(line) as unknown;
			if (isJsonObject(parsed)) {
				raw = parsed;
				const named = parsed["method"] ?? parsed["type"];
				kind =
					typeof named === "string"
						? named
						: parsed["id"] === undefined
							? "line"
							: "reply";
			}
		} catch {
			// Not JSON: said as a line.
		}
		this.lost(
			`invariant/${kind}`,
			NOTICE_WORDS.skipped(this.agent),
			`${this.program} sent a "${kind}" line DevHub could not follow (${error.message}); DevHub skipped it`,
			raw,
		);
	}
}
