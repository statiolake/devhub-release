/**
 * The one writer of a GUI Agent's transcript: the bookkeeping every protocol
 * adapter needs, held by the adapter (`protocolAdapter.ts`), which only
 * translates its protocol.
 *
 * It takes one step at a time (`step`, `read`, `lines`), folds each event as
 * it is emitted, so the adapter reads its next steps from what it has said
 * (`current`), and gives the step's events and the lines to write back. A
 * throw leaves it spent: the adapter's bookkeeping may be half-updated.
 *
 * What differs between the protocols is a parameter
 * (`TranscriptWriterOptions`). The id of a notice is among them: journals are
 * replayed, so each protocol keeps the ids it has always given. What answers a
 * message, or takes it in, is the protocol's to say, and so its adapter's;
 * which are left with nothing to answer them is read here (`dropUnanswered`).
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
	type McpState,
	type RunningTask,
	type SessionAsk,
	type SessionFacts,
	type ToolEntry,
	type Transcript,
	type TranscriptEntry,
	type TurnEndEntry,
	type TurnStopped,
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

/** What differs between the protocols. The names are asked each time: a CLI names itself only once it is greeted. */
export interface TranscriptWriterOptions {
	/** The agent, as the transcript's sentences name it (`NOTICE_WORDS`). */
	readonly agent: () => string;
	/** The program with its version, as the log and a notice's detail name it. */
	readonly program: () => string;
	/** Whose adapter this is, as DevHub's own refusals name it. */
	readonly adapter: () => string;
	/** The id of the next notice that is given none of its own. */
	readonly noticeId: () => EntryId;
	/** The MCP servers as they stand, for a protocol that tells of them: published at the end of each step, when that is news. */
	readonly mcp?: () => McpState;
	/** What the CLI was asked and has not done (`Transcript.asked`), as it stands: published at the end of each step, when that is news. */
	readonly asked: () => readonly SessionAsk[];
	/** Whether a message DevHub wrote waits for the end of the turn that answers it. */
	readonly waits: () => boolean;
	/** What the person does to sign it in, after which Retry gets past a stop for it (`signInHow`). */
	readonly signIn: () => string;
	/** Whether its CLI runs on a plan, as far as it says: on an API key it meets no limit of a plan's (`TurnStopped`). */
	readonly onPlan: () => boolean;
	/** Whether the protocol took back what `event` would draw on: then it is not told. Asked once an event. */
	readonly takenBack?: (event: ConversationEvent) => boolean;
	/** What the protocol ends before a notice is drawn, for one whose message goes on until something else is. */
	readonly beforeNotice?: () => void;
}

/** A turn's end, as an adapter tells of it. */
export interface TurnEnded extends Omit<TurnEndEntry, "kind"> {
	/** `history`: read back from a session's past, which stops nothing now. */
	readonly when: ReadWhen;
	/** The protocol's own signal that the provider refused the turn for want of a sign-in. */
	readonly signedOut?: boolean;
}

/** Whether a line is heard as the CLI writes it, or read back. */
export type ReadWhen = "live" | "history";

/** What is kept of a line that is no JSON, for the notice's detail. */
export const rawStart = (line: string): string => cutTo(line, 4_000);

export class TranscriptWriter {
	/** The conversation's transcript (`ProtocolAdapter.fold`): what the adapter reads its next steps from. */
	readonly fold = new TranscriptFold();
	/** An earlier call threw; the adapter's bookkeeping may be half-updated. */
	private spent = false;
	/** How often each key came up (`times`). */
	private readonly came = new Map<string, number>();
	/** When each call was made (`callMade`), for the work it started. */
	private readonly madeAt = new Map<EntryId, number>();
	/** The calls refused (`callRefused`). */
	private readonly refused = new Set<EntryId>();
	/** How many times the program ended, which names the end of a turn it cut (`programEnded`). */
	private endings = 0;

	/**
	 * The instant of the line being folded, in ms since the epoch: the CLI's
	 * own time for it if it gave one, else when DevHub read or wrote it;
	 * undefined for a line read back that carries no time. What an instant in
	 * the transcript is taken from, and nothing else is.
	 */
	lineAt: number | undefined;

	/** A restart to say once its CLI is ready (`programReplaced`). */
	private restarting = false;

	// What the current call produced.
	private events: ConversationEvent[] = [];
	private writes: string[] = [];
	private requests: LiveRequest[] = [];

	constructor(private readonly options: TranscriptWriterOptions) {}

	/** The agent, as the transcript's sentences name it. */
	get agent(): string {
		return this.options.agent();
	}

	/** Its program and version, as notices' details and the log name it. */
	get program(): string {
		return this.options.program();
	}

	/** The transcript now, never to change again. */
	get transcript(): Transcript {
		return this.fold.snapshot();
	}

	/** The transcript now, to read at once (`TranscriptFold.current`). */
	get current(): Transcript {
		return this.fold.current;
	}

	entry(id: EntryId): TranscriptEntry | undefined {
		return this.fold.entry(id);
	}

	/** What `entry` started is in `state` now. */
	spawnState(entry: ToolEntry, state: StartedWorkState): void {
		if (entry.spawns === undefined || entry.spawns.state === state) return;
		this.emit({
			type: "entry",
			entry: { ...entry, spawns: { ...entry.spawns, state } },
		});
	}

	/** The conversation has no goal any more. */
	goalGone(): void {
		if (this.current.goal !== undefined)
			this.emit({ type: "goal", goal: undefined });
	}

	/** The call with `id`, if that entry is one. */
	tool(id: EntryId): ToolEntry | undefined {
		const found = this.entry(id);
		return found?.kind === "tool" ? found : undefined;
	}

	/** Whether a turn is running. */
	get running(): boolean {
		const { state } = this.current;
		return turnOf(state) === "running";
	}

	/** The conversation is broken (signed out, refused, or a failure the agent reported) and takes no more commands. */
	get broken(): boolean {
		return this.current.state.phase === "broken";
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

	/** What takes back the turn `message` began: refused where it stands no longer. */
	refuseUnlessRewindable(message: EntryId): void {
		if (!rewindTargets(this.current).has(message)) {
			throw new Error(
				`${message} is not a message the conversation can be rewound to now`,
			);
		}
	}

	/** What takes a conversation at rest: no turn runs, none is being taken back, and nothing asked is open. */
	refuseUnlessIdle(what: string): void {
		if (!clearOf("turn", standingOf(this.current))) {
			throw new Error(
				`the ${this.options.adapter()} conversation is not idle, so it cannot ${what} now`,
			);
		}
	}

	/** Runs one call. A throw leaves the adapter spent, since its bookkeeping may be half-updated. */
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
	 * A step that reads a line the CLI printed. One whose events do not fold
	 * into the transcript (`TranscriptInvariantError`) is skipped from there
	 * on (`unfolded`), and a mark of the host's that cannot be read is
	 * (`unreadable`): the conversation goes on.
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

	/** A request the CLI's line says was answered, if it says one. */
	used(request: LiveRequest | undefined): void {
		if (request !== undefined) this.requests.push(request);
	}

	/** A line for DevHub to write to the CLI. */
	write(line: string): void {
		this.writes.push(line);
	}

	// -------------------------------------------------------------------------
	// What the transcript is told.

	/** Every event goes through here, so the adapter's own copy is the fold's. */
	emit(event: ConversationEvent): void {
		if (this.options.takenBack?.(event) === true) return;
		this.tell(event.type === "entry" ? this.asRefused(event) : event);
	}

	private tell(event: ConversationEvent): void {
		this.fold.apply(event);
		this.events.push(event);
		// The fold's ledger broke and was rebuilt (`ledgerBreakSaying`):
		// logged and said every time.
		for (const broke of this.fold.takeLedgerBreaks())
			this.notice(
				"error",
				NOTICE_WORDS.ledgerBroke(this.options.agent()),
				`${this.options.program()}: ${broke}`,
			);
	}

	/** The conversation's state, with the instant of the line that moved it. */
	setState(state: ConversationState): void {
		if (this.restarting && turnOf(state) !== "rewinding") {
			this.restarting = false;
			if (state.phase === "ready")
				this.notice("info", NOTICE_WORDS.restarted(), undefined);
		}
		this.emit({
			type: "state",
			state,
			...(this.lineAt === undefined ? {} : { at: this.lineAt }),
		});
	}

	/** The conversation stops here, until the CLI is started again. */
	breaks(code: ConversationFailureCode, detail: string): void {
		this.setState({ phase: "broken", failure: { code, detail } });
	}

	/**
	 * Whether what the provider refused, it refused for want of a sign-in: by
	 * the protocol's own `signal`, else by its words (`signInSaid`).
	 */
	signInRefused(signal: boolean, words: string | undefined): boolean {
		return signal || signInSaid(words);
	}

	/**
	 * Stopped for want of a sign-in, which the person does and Retry gets
	 * past. `words` are the CLI's own; none when it only said that it has no
	 * account.
	 */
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

	// What follows is said on a change only.

	/** Whether this CLI process has a turn open (`Transcript.turnOpen`). */
	turnOpen(open: boolean): void {
		if (this.current.turnOpen !== open) this.emit({ type: "turn-open", open });
	}

	/**
	 * The conversation's turn, where its CLI runs one or none (`runs`): one is
	 * under way too while a message written waits to be answered, for that is
	 * the next one, and the Agent is at no moment at rest before it.
	 */
	underWay(runs: boolean): "none" | "running" {
		return runs || this.options.waits() ? "running" : "none";
	}

	/** The CLI is up, and runs a turn or none (`underWay`). A conversation that stopped stays so. */
	turnNow(runs: boolean): void {
		if (this.broken) return;
		const turn = this.underWay(runs);
		const { state, turnStartedAt } = this.current;
		// A turn whose start nothing recorded (its message read back from the
		// log): the first line of it that carries a time is the first instant
		// known of it.
		const dated =
			turn === "running" &&
			turnStartedAt === undefined &&
			this.lineAt !== undefined;
		if (turnOf(state) !== turn || dated)
			this.setState({ phase: "ready", turn });
	}

	/** Whether the CLI is compacting the conversation now, which only a turn running does. */
	compacting(compacting: boolean): void {
		if (compacting && !this.running) return;
		if (this.current.compacting !== compacting)
			this.emit({ type: "compacting", compacting });
	}

	session(session: SessionFacts): void {
		if (sameJson(session, this.current.session)) return;
		this.emit({ type: "session", session });
	}

	/** What the session has used, as it was told last, with `news`. */
	usage(news: Partial<Usage>): void {
		const told = this.current.usage;
		const usage = { ...(told ?? NO_USAGE), ...news };
		if (!sameJson(usage, told)) this.emit({ type: "usage", usage });
	}

	/**
	 * The CLI told of its plan's limits: each window it names, and, where it
	 * says a limit refused it, that limit's reset. Whether that was about the
	 * turn that ended last, stopped at a limit the CLI had not said the reset
	 * of: then it is said on that end now.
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
				type: "entry",
				entry: { ...end, stopped: { kind: "limit", resetsAt } },
			});
		return true;
	}

	/** The call `id` was made, at `at` by the CLI's own clock. */
	callMade(id: EntryId, at: number): void {
		this.madeAt.set(id, at);
	}

	/** What works in the background now: each since the call that started it was made. */
	backgroundTasks(started: readonly Omit<RunningTask, "startedAt">[]): void {
		const tasks = started.map((task) => ({
			...task,
			startedAt:
				task.call === undefined ? undefined : this.madeAt.get(task.call),
		}));
		if (sameRunningTasks(tasks, this.current.backgroundTasks)) return;
		this.emit({ type: "background-tasks", tasks });
	}

	/**
	 * A turn ended. A failure in the provider's own words of a usage limit
	 * (`usageLimitSaid`) or of a missing sign-in (`signInRefused`) is one,
	 * where no signal of the protocol said so. The second stops the
	 * conversation: no turn gets past it until the person signs in again.
	 */
	turnEnd({ when, signedOut = false, ...end }: TurnEnded): void {
		const failed = end.outcome === "failed" ? end.detail : undefined;
		this.emit({
			type: "entry",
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
	 * What stopped a turn, which `failed` in those words. A limit is the
	 * plan's, or none; one that stopped a turn of the past is over by now, and
	 * was not this Agent's.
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
	 * what the adapter keeps of that CLI, as for one stopped, and what is said
	 * of it is the same for every protocol. A turn running, or a message
	 * written and unanswered, was cut: the turn ends there, and only the
	 * person has it gone on with. A CLI that did not start is broken until it
	 * is started again; any other is at rest, and asleep. What broke the
	 * conversation before stays its last word.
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
		if (state.phase === "broken") return;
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
		this.setState({ phase: "ready", turn: "none" });
	}

	/**
	 * The CLI's program was replaced by another, to `why`: the conversation
	 * stays, and nothing the CLI that went had going goes on. `gone` lets go
	 * of what the adapter keeps of that CLI; the new one is greeted next, by
	 * the adapter, which says what became of the conversation (`rewound`,
	 * `sessionSwitched`) once its CLI has done it. A restart is said once the
	 * new CLI is ready (`setState`): one that does not start was not started
	 * again.
	 */
	programReplaced(
		why: "restart" | "rewind" | "resume",
		gone: () => void,
	): void {
		this.cliGone(gone);
		this.restarting = why === "restart";
		this.setState({ phase: "ready", turn: "rewinding" });
	}

	/** Nothing of a CLI that is gone goes on, and no message it had is answered. */
	private cliGone(gone: () => void): void {
		this.turnOpen(false);
		this.dropUnanswered();
		gone();
		this.emit({ type: "restarted" });
	}

	/** Every message written that nothing has answered never will be: the CLI that had it is gone. Named (`Transcript.dropped`). */
	dropUnanswered(): void {
		const sends = this.fold.unanswered();
		if (sends.length > 0)
			this.emit({ type: "dropped", sends, reason: "cli_gone" });
	}

	/**
	 * The CLI goes on with another session, whose past comes next: what was
	 * going in the one it left is not this one's.
	 */
	sessionSwitched(session: SessionId): void {
		this.turnOpen(false);
		this.dropUnanswered();
		this.backgroundTasks([]);
		this.emit({ type: "session-switched", session });
	}

	/**
	 * What `entries` started is no longer running (`withWorkEnded`), with no
	 * `restarted` to say so: they are read back from a session's past. How it
	 * ended nobody recorded, unless its own news says so later.
	 */
	workEnded(entries: readonly TranscriptEntry[] = this.current.entries): void {
		this.over(entries, (entry) =>
			entry.kind === "tool" ? withWorkEnded(entry) : entry,
		);
	}

	/**
	 * The turn that was running `entries` is over, and so is each still open
	 * (`withTurnEnded`). For a protocol that does not close them itself, as
	 * Claude Code does; the adapter says which were that turn's.
	 */
	turnLeft(entries: readonly TranscriptEntry[]): void {
		this.over(entries, withTurnEnded);
	}

	/**
	 * The person refused the call `id`, or the CLI's own check did, which says
	 * who and why (`denial`). However the CLI then ends it, unless it went
	 * through after all, it ends as denied.
	 */
	callRefused(id: EntryId, denial: Denial | undefined): void {
		this.refused.add(id);
		const call = this.tool(id);
		if (call !== undefined && denial !== undefined)
			this.emit({ type: "entry", entry: { ...call, denial } });
	}

	private asRefused(
		event: Extract<ConversationEvent, { type: "entry" }>,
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
			if (now !== entry) this.emit({ type: "entry", entry: now });
		}
	}

	private publishMcp(): void {
		const mcp = this.options.mcp?.();
		if (mcp === undefined || sameJson(mcp, this.current.mcp)) return;
		this.emit({ type: "mcp", mcp });
	}

	private publishAsked(): void {
		// Nothing is on its way to a CLI that is not there.
		const asked =
			this.current.state.phase === "ready" ? this.options.asked() : [];
		if (sameJson(asked, this.current.asked)) return;
		this.emit({ type: "asked", asked });
	}

	// -------------------------------------------------------------------------
	// Notices.

	/**
	 * Says `words` in the transcript. `said` is the program's account of it
	 * (DevHub's own, or the agent's text) and `raw` the event: the notice's
	 * detail, never drawn; `said` is logged unless it is only information.
	 */
	notice(
		level: EntryLevel,
		words: NoticeLine,
		said: string | undefined,
		raw?: JsonValue,
		more: {
			/** The call it is told under; the conversation itself when absent. */
			readonly parent?: EntryId | null;
			/** An id of its own, in place of the next (`noticeId`). */
			readonly id?: EntryId;
			/** What it says was taken back, kept folded in it. */
			readonly folded?: readonly TranscriptEntry[];
			/** The caller logged it already, in its own words. */
			readonly logged?: boolean;
		} = {},
	): void {
		const folded = more.folded ?? [];
		if (said !== undefined && level !== "info" && more.logged !== true)
			console.warn(`[devhub] ${said}`);
		this.options.beforeNotice?.();
		this.emit({
			type: "entry",
			entry: {
				kind: "notice",
				id: more.id ?? this.options.noticeId(),
				parent: more.parent ?? null,
				level,
				text: words.text,
				...(words.quoted === undefined ? {} : { quoted: words.quoted }),
				detail: noticeDetail(said, raw),
				...(folded.length === 0 ? {} : { folded }),
			},
		});
	}

	/**
	 * A notice said once per `key` for the adapter's life: news that every
	 * message carrying it would otherwise repeat, a flood saying one thing.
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

	/** The CLI asked DevHub for `method`, which DevHub does not do (`why`, when there is more to say): refused. */
	unserved(method: string, raw: JsonValue | undefined, why?: string): void {
		this.noticeOnce(
			`unserved/${method}`,
			"warning",
			NOTICE_WORDS.requestRefused(this.agent),
			`${this.program} asked DevHub for \`${method}\`, which DevHub does not serve${why === undefined ? "" : ` (${why})`}; DevHub refused it.`,
			raw,
		);
	}

	/**
	 * News of the CLI's DevHub draws nothing for. Quietly: the conversation's
	 * content comes in other ways.
	 */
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
	 * carried before that stands, the rest of it is skipped, and the
	 * conversation goes on. Logged every time, with how many of its `kind`
	 * have come; said in the transcript once per kind, which says that the
	 * later ones are in the log. Never silent, never the conversation's end.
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

	/** A line of the CLI's that is no message at all, read past. */
	unreadable(line: string, why: string): void {
		this.lost(
			"line",
			NOTICE_WORDS.unread(this.agent),
			`${this.program} printed a line DevHub cannot read (${why}); DevHub read past it`,
			rawStart(line),
		);
	}

	/** How many times `key` has come up in the adapter's life, this one counted. */
	times(key: string): number {
		const times = (this.came.get(key) ?? 0) + 1;
		this.came.set(key, times);
		return times;
	}

	/**
	 * A line whose events do not fold into the transcript (its invariants,
	 * `TranscriptInvariantError`): `lost`, by its kind of line.
	 */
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
