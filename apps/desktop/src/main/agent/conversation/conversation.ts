/**
 * One GUI Agent's conversation, as main holds it: what its CLI and DevHub say,
 * read into one transcript, what is written to the CLI, and the keepers of what
 * DevHub does in it by itself (`keeper.ts`).
 *
 * # One order, live or replayed
 *
 * A transcript is only reproducible if what the CLI printed (the journal) and
 * what DevHub wrote (`in.log`) reach the adapter in the same order every time.
 * So every adapter call goes through one turnstile, every write records the
 * journal offset the conversation had consumed when it was made, and attaching
 * reads the journal from 0 and feeds each written line back at the offset it
 * was written after.
 *
 * What the CLI is still owed is read from `in.log` too. It is greeted (the
 * adapter's `opening`) exactly when nothing has ever been written to it. A line
 * the last write came after had the replies a protocol demands of it (Codex's
 * handshake is made of them) when it was read, so replaying it writes nothing;
 * a line past that, printed while no DevHub was following, is answered now.
 *
 * # Failure, at the one root
 *
 * The link to the host failed (`HostLinkFailure`), a command the machine failed
 * included: the conversation is intact in the host, and is followed again from
 * where it stopped, with the same adapter (`linkLoss.ts`).
 *
 * An adapter threw for a line (`refusedLine`): the conversation is `broken`,
 * and takes no input. `protocolAdapter.ts` says when one does.
 *
 * Anything else is a bug, or a machine's failure that reached here by a way
 * other than the host's link. It stops the conversation and is read as this
 * Agent's failure (`crashed`), until Retry where following again can help
 * (`followsAgain`). It is not thrown at the round, which would fail every Agent
 * on the machine and show on none of them.
 *
 * # The messages, held
 *
 * Every message is held before anything is written, and goes on from there by
 * one path, whoever's it is: `#flushHeld`. What the person and DevHub may
 * expect of a held one is in `docs/agent-gui.md` ("Messages that wait, and
 * sending one into a turn").
 *
 * # Asleep
 *
 * An Agent whose CLI is not running is asleep, whatever became of it: DevHub
 * stopped it to free its memory (`idleWatch.ts`), or its program ended
 * (`hostOver.ts`). `docs/agent-gui.md` says what each comes to ("Asleep when
 * idle", "Its program gone"). There is one way to be without a CLI (`CliRun`)
 * and one way back: whatever needs the CLI next starts it again on its session
 * (`#wake`), in the running host or in one put in its place (`hostOn`).
 */

import { standing } from "../../standing.js";
import { earliest } from "../../../model/clockTime.js";
import type { LiveRequest } from "../../../model/tokenRequest.js";
import type { Clock } from "../../../model/clock.js";
import type { SessionId } from "../../../model/ids.js";
import { agentAtPrompt } from "../../../model/agentStatus.js";
import { AfterStop } from "./afterStop.js";
import { DueTimer } from "./dueSend.js";
import {
	standingOf,
	atRest,
	clearOf,
	type Standing,
} from "../../../model/conversationStanding.js";
import {
	failureText,
	asError,
	alreadyReported,
} from "../../../model/failure.js";
import { AsideQueue } from "./asideQueue.js";
import { CliRun } from "./cliRun.js";
import { HeldQueue, type OwnWords } from "./heldQueue.js";
import { type Keeper, type KeeperPorts } from "./keeper.js";
import { IdleWatch, type IdleState } from "./idleWatch.js";
import { LinkLoss } from "./linkLoss.js";
import {
	type ProtocolAdapter,
	type AskedCommand,
	type RewindPlan,
	refusedLine,
} from "./protocolAdapter.js";
import { HostLinkFailure, hostHasGone } from "./hostFailure.js";
import type { SentRecord } from "./hostLink.js";
import { type Reason, reasonIn, Refusal } from "../../../model/refusal.js";
import {
	standsHeld,
	underReview,
	type HeldEditor,
	type PendingId,
	type RemovedPending,
	type ConversationEvent,
	type Transcript,
	type EntryId,
	type RewindOutcome,
	type SentMessage,
	type PendingMessage,
	heldFirst,
	type HeldReceipt,
	type SentImage,
	newPendingId,
	type McpSignIn,
	type SettingName,
	type MessageWords,
	turnOf,
	isUp,
	WAITING,
	heldFailure,
	originOf,
} from "../../../model/conversation.js";
import { type ConversationHost, SLEEP_MARK } from "./conversationHost.js";
import { OldJournal } from "./oldJournal.js";
import { TranscriptFold } from "../../../model/transcriptFold.js";
import { CancellationToken } from "../../terminal/ports.js";
import { type HeldKeeping, ENDED_WRITE } from "./heldMessages.js";
import type { SubmitOutcome, RestartOptions } from "./handle.js";
import { nextOfDevhubs } from "./heldRecord.js";
import {
	ASIDE_NOTHING_YET,
	type AsidePorts,
	ASIDE_UNSUPPORTED,
} from "./aside.js";
import { LimitResumer, type LimitResumeSettings } from "./limitResume.js";
import { GoalKeeper, type GoalJudge, type GoalSettings } from "./goalKeeper.js";
import { LoopKeeper } from "./loopKeeper.js";
import { type SleepSettings } from "./sleepPlan.js";
import type {
	LoopCaps,
	LoopRequest,
	LoopSetter,
} from "../../../model/agentLoop.js";
import {
	followedAgainByItself,
	followsAgain,
	type ConversationReading,
	type ConversationFacts,
	observeConversation,
	conversationFacts,
	type WriteReceipt,
} from "./reading.js";
import { ConversationStopped, ConversationRefused } from "./failures.js";
import { refusedCommand } from "./refusedCommand.js";
import { hasItWork, type GoalRequest } from "../../../model/goal.js";
import {
	type OwnLine,
	isOwnLine,
	ownLineFor,
	ownLineOf,
	ownLineText,
} from "./ownLines.js";
import {
	type TurnStop,
	turnStop,
	rewindTargets,
	canStop,
	turnRuns,
	endedFailed,
	waitsForGoodTurn,
} from "../../../model/conversationReadings.js";
import { type HostOver, overOf } from "./hostOver.js";
import {
	awaitsAnswer,
	withAside,
	asideLeft,
	type Aside,
	type AsideOutcome,
	ASK_IT_AGAIN,
} from "../../../model/aside.js";
import { randomUUID } from "node:crypto";
import { Silence } from "./silence.js";
import type {
	ConversationSnapshot,
	ConversationEventListener,
} from "../../../ipc/conversation.js";
import { oneAtATime } from "../../../model/inTurn.js";

type Written = "now" | "read_back";

function leftRunning(failure: HostLinkFailure): Reason {
	return {
		message: `DevHub はこのエージェントの CLI を止めましたが、CLI が始めたものの一部はまだ動いています: ${failure.message}`,
		shown: failure.shown,
	};
}

export interface ConversationSettings {
	readonly limitResume: LimitResumeSettings;
	readonly sleep: SleepSettings;
	readonly goal: GoalSettings;
	readonly loop: LoopCaps;
}

export interface ConversationPorts {
	readonly host: ConversationHost;
	readonly adapter: ProtocolAdapter;
	readonly publish: ConversationEventListener;
	/** What it reads as (`facts`) may have changed by something no event says. */
	readonly changed: () => void;
	/** What each request to a model used (`AdapterStep.used`). */
	readonly used: (requests: readonly LiveRequest[]) => void;
	readonly settings: () => ConversationSettings;
	/** The Orchestrator sends the Agent on after a usage limit (`LimitOthers`). */
	readonly orchestrators: () => boolean;
	readonly clock: Clock;
	readonly held: HeldKeeping;
	readonly asides: AsidePorts;
	readonly judge: GoalJudge;
	readonly mayWrite: MayWrite;
}

/**
 * Asked before each message is written to a CLI that is up: whether what it
 * runs on may be asked for more (`AgentBilling.mayWrite`); why not, else, with
 * what the person can do. The CLI may have to be started again on something
 * else for it, which who answers does by itself, weighing what would stop.
 */
export type MayWrite = (runs: Runs) => Promise<string | undefined>;

/** What of the Agent a start of its CLI would stop: its turn, else the background tasks it set going, else nothing. */
export type Runs = "turn" | "tasks" | "nothing";

export const MAY_WRITE_AGAIN_MS = 5_000;

/**
 * A rewind, a `/resume` or a restart that was carried out and is not over
 * (`#carryOut`).
 */
interface PendingRewind {
	/** The turn has been `rewinding` since the plan was carried out. */
	begun: boolean;
	readonly done: () => void;
	/**
	 * The conversation stopped first; `why`, when it broke, is what broke it,
	 * and `said` whether the conversation shows that itself.
	 */
	readonly stopped: (why: string | undefined, said: boolean) => void;
}

type HeldNext =
	| { readonly kind: "message"; readonly id: PendingId }
	| { readonly kind: "own"; readonly words: OwnWords };

const sameHeld = (now: HeldNext | undefined, was: HeldNext): boolean =>
	now?.kind === "message"
		? was.kind === "message" && was.id === now.id
		: now?.kind === "own" && was.kind === "own" && was.words === now.words;

const NOT_READY =
	"エージェントが準備中のため、まだ受け取れません。準備ができてから、もう一度行ってください。";

export class AgentConversation {
	readonly #host: ConversationHost;
	readonly #adapter: ProtocolAdapter;
	readonly #publish: ConversationEventListener;
	readonly #used: ConversationPorts["used"];
	readonly #changed: () => void;
	readonly #mayWrite: MayWrite;
	/** A held message waits for what its CLI runs on (`#mayWrite`). */
	readonly #askAgain: DueTimer;

	/**
	 * `ProtocolAdapter.fold`: the adapter has folded a step's events in as it
	 * gives them; DevHub's own are folded here (`#apply`).
	 */
	readonly #fold: TranscriptFold;
	#revision = 0;
	/** `ConversationFacts.written`: lines written to the host, replayed ones too. */
	#written = 0;
	readonly #silence = new Silence();
	/** The journal, consumed up to here. */
	#offset = 0;
	/** Lines of `in.log` not yet fed back, in order. */
	#replay: SentRecord[] = [];
	/**
	 * How far into the journal an earlier DevHub had read when it last wrote. -1
	 * is "it never wrote".
	 */
	#answeredUpTo = -1;
	/**
	 * Attaching again (an earlier DevHub wrote to this host): the journal's
	 * length then. Until it is read that far, the conversation is restoring.
	 */
	#restoringUntil = 0;
	/**
	 * `/resume` is under way: the other session's past is being read, until
	 * the CLI has it (`resumeSession`).
	 */
	#resuming = false;
	readonly #turnstile = oneAtATime();

	#cancel = new CancellationToken();
	#following: Promise<void> | undefined;
	/** The loop over the journal is running (`#follow`), or still unwinding. */
	#looping = false;
	#stopped = false;
	#attached = false;
	readonly #lost = new LinkLoss();
	#crashed: Error | undefined;
	/**
	 * The person asked to follow again after `crashed` (`followAgain`), and
	 * the round has not yet (`reattach`).
	 */
	#followAgain = false;
	#rewind: PendingRewind | undefined;
	#flushQueued = false;
	readonly #held: HeldQueue;
	readonly #cli = new CliRun();
	/** The host was found over just now: the line that says so is still to be read (`#programEnded`). */
	#endedNow = false;
	readonly #asides: AsideQueue;
	readonly #journal = new OldJournal();
	readonly #limits: LimitResumer;
	readonly #afterStop: AfterStop;
	readonly #loops: LoopKeeper;
	readonly #goals: GoalKeeper;
	readonly #idling: IdleWatch;
	/**
	 * Every keeper of what DevHub does here by itself, in the order they look:
	 * whether a limit stopped it first, for the others wait for that; the loop
	 * before the goal (`docs/agent-gui.md` says why); the CLI's sleep last, when
	 * all the others have nothing to do.
	 */
	readonly #keepers: readonly Keeper[];
	readonly #clock: Clock;
	/**
	 * What a stop of the CLI left running of what it started (`releaseFailure`),
	 * until a later sleep stops everything.
	 */
	#leftRunning: Reason | undefined;

	constructor(ports: ConversationPorts) {
		const { host, adapter, settings, held, asides, judge, orchestrators } =
			ports;
		this.#host = host;
		this.#adapter = adapter;
		this.#fold = adapter.fold;
		this.#fold.apply({ kind: "restoring", restoring: true });
		this.#publish = ports.publish;
		this.#used = ports.used;
		this.#changed = ports.changed;
		this.#clock = ports.clock;
		this.#mayWrite = ports.mayWrite;
		this.#askAgain = new DueTimer(this.#clock, () => {
			this.#askAgain.disarm();
			this.#flushHeld();
		});
		const keeping: KeeperPorts = {
			clock: this.#clock,
			transcript: () => this.#transcript,
			live: () => this.#restored(),
			free: () => this.#free(),
			show: (event) => this.#apply(event),
			keep: (line) => this.#serial(() => this.#ownLine(line)),
			note: (line) => this.#note(line),
			say: (words) => {
				this.#held.say(words);
				this.#flushHeld();
			},
			saying: () => this.#held.saying,
		};
		this.#limits = new LimitResumer(keeping, () => settings().limitResume, {
			orchestrators,
			over: () => {
				this.#changed();
				this.#loops.look();
			},
		});
		this.#afterStop = new AfterStop(keeping);
		this.#loops = new LoopKeeper(
			keeping,
			() => settings().loop,
			() => this.#limits.loopWaits,
		);
		this.#goals = new GoalKeeper(keeping, () => settings().goal, judge);
		this.#idling = new IdleWatch(keeping, {
			settings: () => settings().sleep,
			state: () => this.#idleState(),
			cli: this.#cli,
			comesAt: () =>
				earliest(this.#keepers.flatMap(({ comesAt }) => comesAt ?? [])),
			record: (offset, agoSeconds) => host.markIdle(offset, agoSeconds),
			unfollowed: () => this.#cancel.isCancelled,
			inTurn: (work) => {
				this.#serial(async () => {
					if (!this.#cancel.isCancelled && this.#rewind === undefined)
						await work();
				}).catch((error: unknown) => this.#crash(error));
			},
			sleep: () => this.#sleep(),
			told: () => this.#releaseChanged(),
			failed: (error) => this.#crash(error),
		});
		this.#keepers = [
			this.#limits,
			this.#afterStop,
			this.#loops,
			this.#goals,
			this.#idling,
		];
		this.#held = new HeldQueue(held, {
			pending: () => this.#transcript.pending,
			show: (pending) => this.#apply({ kind: "pending", pending }),
			clear: (message) => this.#clearForHeld(message),
			write: (message) =>
				this.#writeWords({
					text: message.text,
					images: message.images,
					origin: originOf(message),
				}),
			count: () => this.#written,
			look: () => this.#flushHeld(),
			clock: this.#clock,
			clearForOwn: () => this.#free(),
			writeOwn: async ({ origin }, { text, own }) => {
				if (own !== undefined) await this.#ownLine(own);
				return this.#writeWords({ text, images: [], origin });
			},
		});
		this.#asides = new AsideQueue({
			transcript: () => this.#transcript,
			clock: this.#clock,
			unfollowed: () => this.#cancel.isCancelled,
			request: (id, message) => this.command({ kind: "aside", id, message }),
			fork: (request) => asides.fork(request),
			settle: (id, outcome) => this.#settleAside(id, outcome),
			failed: (error) => this.#crash(error),
		});
		// Shown at once, written once the journal is read up to now and the Agent is
		// idle.
		if (held.kept.length > 0)
			this.#apply({ kind: "pending", pending: held.kept });
	}

	/** Read at once, never kept: `TranscriptFold.current`. */
	get #transcript(): Transcript {
		return this.#fold.current;
	}

	start(): void {
		if (this.#following !== undefined)
			throw new Error("this conversation has already started");
		this.#following = this.#follow();
	}

	/**
	 * Once a round, and the one place that starts following again. A loop still
	 * unwinding is waited for, a round at a time: two loops would feed one
	 * adapter.
	 */
	reattach(): void {
		if (this.#stopped || this.#looping) return;
		if (this.#followAgain) {
			this.#followAgain = false;
			this.#lost.clear();
			this.#cancel = new CancellationToken();
			for (const keeper of this.#keepers) keeper.resume();
			this.#following = this.#follow();
			// The watcher the failure disarmed, for a conversation that sits idle
			// and so reads no line to arm it again. One never attached has no
			// idle yet.
			if (this.#attached) this.#idling.look();
			return;
		}
		const lost = this.#lost.failure;
		if (lost === undefined || this.#cancel.isCancelled) return;
		if (!followedAgainByItself(lost)) return;
		this.#following = this.#follow();
	}

	#recovered(): void {
		if (this.#lost.recovered()) this.#readingChanged();
	}

	#lostWith(failure: HostLinkFailure): void {
		const said = this.#lost.failed(failure, this.#clock.now());
		if (said.kind === "same") return;
		if (said.kind === "gave-up") this.#crash(said.failure);
		this.#readingChanged();
	}

	/**
	 * The person's Retry: this starts nothing itself, the round's next `reattach`
	 * does.
	 */
	followAgain(): Promise<void> {
		const crashed = this.#crashed;
		if (this.#stopped) {
			return Promise.reject(
				new ConversationStopped("DevHub はもうこの会話を追っていません。"),
			);
		}
		if (crashed === undefined) return Promise.resolve();
		if (!followsAgain(crashed)) {
			return Promise.reject(
				new ConversationRefused(
					"DevHub の中で問題が起きたため、この会話を追うのをやめました。追い直しても同じ失敗になります。",
					{ cause: crashed },
				),
			);
		}
		this.#crashed = undefined;
		this.#followAgain = true;
		return Promise.resolve();
	}

	reading(): ConversationReading {
		return this.#read(this.#fold.snapshot());
	}

	#read(transcript: Transcript): ConversationReading {
		return {
			transcript,
			lost: this.#lost.failure,
			crashed: this.#crashed,
			saying: this.#hasWords(),
			autoCompactAt: this.#autoCompactAt(),
			limit: this.#limits.limit,
			...(this.#restoring() ? { restoring: true } : {}),
			...this.#releaseReading(),
		};
	}

	#releaseReading(): Pick<ConversationReading, "releaseFailure" | "asleep"> {
		const said = [this.#idling.failure, this.#leftRunning].filter(
			(each) => each !== undefined,
		);
		return {
			...(said.length === 0
				? {}
				: {
						releaseFailure: {
							message: said.map((each) => each.message).join(" "),
							shown: said.map((each) => each.shown).join(""),
						},
					}),
			...(this.#cli.asleep && this.#transcript.state.kind !== "broken"
				? { asleep: true as const }
				: {}),
		};
	}

	/**
	 * When the watcher puts the idle CLI to sleep, if it will (see "Asleep"):
	 * after a compaction it runs first, when it does.
	 */
	sleepDueAt(): number | undefined {
		const { armed } = this.#idling;
		return armed?.sleep === true ? armed.at : undefined;
	}

	#autoCompactAt(): number | undefined {
		const { armed } = this.#idling;
		return armed?.compact === true ? armed.at : undefined;
	}

	#observation(): ConversationFacts["observation"] {
		return observeConversation(this.#read(this.#transcript));
	}

	#hasWords(): boolean {
		return this.#held.saying.some((origin) => origin !== "auto-compact");
	}

	facts(): ConversationFacts {
		return conversationFacts(this.#read(this.#transcript), {
			silentSince: this.#silence.since,
			written: this.#written,
			loopAt: this.#loops.comesAt,
			journalRead: this.#restored(),
			carries: [
				...ownLineFor("devhub_loop", this.#loops.reopened),
				...ownLineFor("devhub_goal", this.#goals.reopened),
			],
		});
	}

	snapshot(): ConversationSnapshot {
		return {
			transcript: { ...this.#fold.snapshot(), asOf: this.#clock.now() },
			revision: this.#revision,
		};
	}

	/** Rejects if it could not be carried out; a write that failed leaves no trace. */
	async command(command: AskedCommand): Promise<WriteReceipt> {
		if (
			command.kind === "goal" &&
			this.#transcript.session.goals?.by === "devhub"
		)
			return this.#goalRequest(command.request);
		// A turn that ended as the person pressed Stop is stopped.
		const over = () =>
			command.kind === "interrupt" &&
			this.#takesPast("changing") &&
			!canStop(this.#transcript);
		if (over()) return { written: this.#written };
		await this.#wake();
		return this.#serial(async () => {
			this.#refuseIfBusy();
			if (over()) return { written: this.#written };
			const refused = refusedCommand(this.#transcript, command);
			if (refused !== undefined) throw new ConversationRefused(refused);
			await this.#write(this.#adapter.encode(command));
			return { written: this.#written };
		});
	}

	/**
	 * Nothing of a goal DevHub keeps is the CLI's, so nothing wakes for it but the
	 * message it leads to.
	 */
	async #goalRequest(request: GoalRequest): Promise<WriteReceipt> {
		this.#refuseIfBroken();
		this.#refuseIfUnread();
		await this.#goals.request(request);
		if (hasItWork(request)) this.#asked();
		return { written: this.#written };
	}

	/**
	 * As with DevHub's goal (`#goalRequest`), nothing wakes for a loop but its
	 * message.
	 */
	async loop(request: LoopRequest, by: LoopSetter): Promise<void> {
		this.#refuseIfUnread();
		const starts = hasItWork(request);
		if (starts) this.#refuseIfBroken();
		await this.#loops.request(request, by);
		if (starts) this.#asked();
	}

	#note(own: OwnLine): void {
		this.#serial(() => this.#ownLine(own)).catch((error: unknown) => {
			if (!(error instanceof HostLinkFailure)) return this.#crash(error);
			console.error(
				`[devhub] a GUI Agent's ${own.type} record was not kept, and a restart of DevHub goes on from the one before it:`,
				error.message,
			);
		});
	}

	#free(): boolean {
		return (
			this.#current() && !this.#transcript.unasked && this.#takesPast("written")
		);
	}

	/**
	 * `refused` when the CLI would not: the conversation says why, and nothing was
	 * dropped. A conversation that stopped first and says that itself answers by
	 * what is in it: whether the message is gone.
	 */
	async rewind(message: EntryId): Promise<RewindOutcome> {
		await this.#wake();
		const rewound = await this.#serial(async () => {
			this.#refuseIfBusy();
			this.#refuseRewind(message);
			return this.#carryOut(
				this.#adapter.rewind(message),
				"CLI がターンを取り消す",
			);
		});
		await rewound.over.catch((error: unknown) => {
			// One failure is said once: the conversation is where it is.
			if (!(error instanceof ConversationStopped && alreadyReported(error)))
				throw error;
		});
		return this.#fold.entry(message) !== undefined ? "refused" : "rewound";
	}

	/**
	 * Resolves once the message is held, on disk and shown, at a revision no later
	 * than the one answered. Rejects, holding nothing, when it could not be kept
	 * or nothing will ever write it.
	 */
	send({ id, text, images }: SentMessage): Promise<HeldReceipt> {
		return this.#held.take(
			{ id, text, images, state: WAITING },
			() => {
				// Their words stay with them when nothing here will write them.
				this.#refuseIfBroken();
				this.#asked();
			},
			() => ({ revision: this.#revision }),
		);
	}

	/**
	 * DevHub's words are held while the conversation is broken too, for it to be
	 * mended. They are a word for an Agent whose program ended once their wording
	 * is agreed to.
	 */
	given(message: PendingMessage): Promise<void> {
		return this.#held.given(message, () => {
			if (!underReview(message)) this.#asked();
		});
	}

	withdraw(id: PendingId): Promise<boolean> {
		return this.#held.withdraw(id);
	}

	async agree(id: PendingId, text: string): Promise<boolean> {
		const held = await this.#held.agree(id, text);
		if (held) this.#asked();
		return held;
	}

	/**
	 * Words whose sender waits to hear what became of them (`devhub tell`):
	 * settled once written, or once they wait for the Agent. A write that failed
	 * is the caller's to say, so they are not left held: this rejects with the
	 * reason.
	 */
	async submit(
		text: string,
		images: readonly SentImage[],
	): Promise<SubmitOutcome> {
		const id = newPendingId();
		await this.send({ id, text, images });
		// Its write, if it goes now, was queued as it was held (`#flushHeld`).
		await this.#serial(() => Promise.resolve());
		const message = this.#transcript.pending.find((each) => each.id === id);
		if (message === undefined) return "written";
		const failure = heldFailure(message);
		if (failure === undefined) return "waits";
		await this.#held.drop(id);
		throw new ConversationRefused(failure);
	}

	startEditingPending(id: PendingId, by: HeldEditor): Promise<void> {
		return this.#held.startEditing(id, by);
	}

	editPending(id: PendingId, text: string): Promise<void> {
		return this.#held.edit(id, text);
	}

	stopEditingPending(id: PendingId, by: HeldEditor): Promise<void> {
		return this.#held.stopEditing(id, by);
	}

	/** Nobody waits on this, so a failure in it is the conversation's own. */
	stopEditingAll(by: HeldEditor): void {
		void this.#held
			.stopEditingAll(by)
			.catch((error: unknown) => this.#crash(error));
	}

	/**
	 * Not in the journal: a restart of DevHub forgets it along with the command it
	 * ran.
	 */
	showSignIn(signIn: McpSignIn | undefined): Promise<void> {
		return this.#serial(async () => {
			this.#apply({ kind: "mcp-sign-in", signIn });
		});
	}

	cancelLimitResume(): Promise<void> {
		return this.#limits.cancel();
	}

	/** `ConversationPorts.orchestrators` may have changed. */
	reconsiderLimit(): void {
		this.#limits.look();
	}

	settingsChanged(): void {
		this.#idling.reconsider();
		this.#limits.look();
	}

	#restful(): boolean {
		return (
			this.#cli.up &&
			this.#followed() &&
			!this.#cliChanging() &&
			atRest(this.#transcript) &&
			!this.#asides.busy &&
			!this.#hasWords() &&
			!this.#keepers.some((keeper) => keeper.busy)
		);
	}

	/** Inside the turnstile only. */
	async #sleep(): Promise<Reason | undefined> {
		this.#cli.stopping();
		try {
			await this.#host.sleep([SLEEP_MARK]);
			if (this.#leftRunning !== undefined) {
				this.#leftRunning = undefined;
				this.#releaseChanged();
			}
			return undefined;
		} catch (error: unknown) {
			if (!(error instanceof HostLinkFailure)) throw error;
			if (error.code === "left_running") {
				// The CLI is stopped and the sleeper on its way: asleep, but
				// something it started is still running.
				this.#leftRunning = leftRunning(error);
				this.#releaseChanged();
				return undefined;
			}
			this.#cli.notStopped();
			// `not_replaced` is already a sentence for the person, whole.
			return reasonIn(error, (why) =>
				error.code === "not_replaced"
					? why
					: `待機中のこのエージェントの CLI を止めてメモリを空けられなかったため、CLI はまだ動いています: ${why}`,
			);
		}
	}

	#releaseChanged(): void {
		const said = this.#releaseReading().releaseFailure;
		if (said !== undefined)
			console.warn(`[devhub] a GUI Agent's idle CLI: ${said.message}`);
		this.#readingChanged();
	}

	/**
	 * Something DevHub's own, not the transcript's, changed what the conversation
	 * reads as (`lost`, `releaseFailure`, `asleep`): no event says it.
	 */
	#readingChanged(): void {
		this.#changed();
		this.#follows();
	}

	#idleState(): IdleState {
		return {
			offset: this.#offset,
			restful: this.#restful(),
			lost: this.#lost.failure !== undefined,
			restoring: this.#restoring(),
			idle: this.#idleNow(),
			written: this.#written,
			watched: this.#cli.up && this.#goesOn(),
		};
	}

	/**
	 * One that did not start is started only by a restart: what needs it is
	 * refused with why it did not (`#refuseIfBroken`).
	 */
	async #wake(): Promise<void> {
		if (this.#cli.up) return;
		if (this.#transcript.state.kind === "broken") return;
		await this.#cli.stopOver();
		const { over } = await this.#serial(async () =>
			this.#cancel.isCancelled ? { over: undefined } : this.#wakeNow(),
		);
		await over;
	}

	/** Inside the turnstile only. `over` settles when the CLI is ready. */
	async #wakeNow(): Promise<{ readonly over: Promise<void> }> {
		this.#asked();
		if (this.#cli.asleep) {
			const { over } = await this.#restart();
			// Woken for something that started no turn: idle from now.
			this.#cli.starting(over, () => {
				this.#flushHeld();
				this.#idling.look();
			});
		}
		return { over: this.#cli.start ?? Promise.resolve() };
	}

	/** Somebody has a word for the Agent: what waited for one goes with it (`Transcript.unasked`). */
	#asked(): void {
		if (this.#transcript.unasked)
			this.#apply({ kind: "unasked", unasked: false });
	}

	removePending(id: PendingId): Promise<RemovedPending> {
		return this.#held.remove(id);
	}

	putBackPending(removed: RemovedPending): Promise<void> {
		return this.#held.putBack(removed);
	}

	sendPendingNow(id: PendingId): Promise<void> {
		return this.#held.now(id, (tried) => this.#sendNow(id, tried));
	}

	async #sendNow(id: PendingId, tried: () => boolean): Promise<void> {
		await this.#wake();
		return this.#serial(async () => {
			if (tried()) return;
			const refuseNow = (): void => {
				this.#refuseIfOver();
				this.#refuseIfBusy();
				this.#held.refuseNow(id);
				if (!isUp(this.#transcript.state)) {
					throw new ConversationRefused(
						"エージェントはまだメッセージを受け取れません。準備ができたら送られます。",
					);
				}
			};
			const refused = standing(refuseNow).after(await this.#refusedNow());
			if (refused !== undefined)
				throw new ConversationRefused(
					`まだ送っていません: ${refused}。メッセージはここに残っていて、送れるようになると自動で送ります。`,
				);
			await this.#held.write(id);
		});
	}

	async #refusedNow(): Promise<string | undefined> {
		const withheld = await this.#mayNotWrite();
		if (withheld !== this.#transcript.withheld)
			this.#apply({ kind: "withheld", withheld });
		return withheld;
	}

	async #mayNotWrite(): Promise<string | undefined> {
		try {
			return await this.#mayWrite(
				turnRuns(this.#transcript)
					? "turn"
					: this.#transcript.backgroundTasks.length > 0
						? "tasks"
						: "nothing",
			);
		} catch (error: unknown) {
			const why = failureText(error);
			console.error(
				`[devhub] whether what a GUI Agent's CLI runs on may be used could not be asked; its message waits, and it is asked again: ${why}`,
			);
			return "エージェントの支払い元を使ってよいか確かめられませんでした";
		}
	}

	#followed(): boolean {
		return this.#goesOn() && this.#lost.failure === undefined;
	}

	#goesOn(): boolean {
		return this.#crashed === undefined && !this.#cancel.isCancelled;
	}

	#restoring(): boolean {
		return this.#offset < this.#restoringUntil;
	}

	#current(): boolean {
		return this.#followed() && this.#restored();
	}

	/** `ConversationFacts.journalRead`. */
	#restored(): boolean {
		return this.#attached && !this.#restoring();
	}

	#sayRestoring(): void {
		const restoring = !this.#restored() || this.#resuming;
		if (restoring !== this.#transcript.restoring)
			this.#apply({ kind: "restoring", restoring });
	}

	/**
	 * DevHub is stopping the CLI, starting it, or taking its conversation
	 * elsewhere: it takes nothing now, however the conversation stands
	 * (`standingOf`). Of the CLI alone, so nobody else reads it: a failure or
	 * a limit the conversation stands at stands through it.
	 */
	#cliChanging(): boolean {
		return (
			this.#rewind !== undefined ||
			this.#resuming ||
			!(this.#cli.up || this.#cli.asleep)
		);
	}

	/** Whether the CLI takes something now that `rung` and all before it would be in the way of. */
	#takesPast(rung: Standing): boolean {
		return !this.#cliChanging() && clearOf(rung, standingOf(this.#transcript));
	}

	#idleNow(): boolean {
		return this.#cli.up && this.#takesPast("turn");
	}

	/**
	 * A CLI that is asleep, falling asleep or being woken is in the way of
	 * nothing: it is woken for the message. DevHub's wait for more: a turn that
	 * failed is the person's to read, and what DevHub had to say was not said to
	 * an Agent stopped there.
	 */
	#clearForHeld(message: PendingMessage): boolean {
		if (
			!this.#current() ||
			this.#transcript.unasked ||
			this.#transcript.state.kind === "broken" ||
			waitsForGoodTurn(message, endedFailed(this.#transcript))
		)
			return false;
		return !this.#cli.up || this.#idleNow();
	}

	#heldToGo(): HeldNext | undefined {
		if (!this.#cli.asleep && !this.#idleNow()) return undefined;
		const id = this.#held.next;
		if (id !== undefined) return { kind: "message", id };
		const words = this.#held.nextOwn;
		return words === undefined ? undefined : { kind: "own", words };
	}

	/**
	 * The one place a held message, or what DevHub says by itself, goes on. Judged
	 * again after every change to what decides it, not only as the Agent becomes
	 * idle: what is held must not wait behind a change no event followed (one
	 * taken back, a rewind given up). It is judged once more in the turnstile,
	 * after whatever made it so.
	 */
	#flushHeld(): void {
		this.#held.sayOnItsWay();
		if (this.#transcript.state.kind === "broken")
			this.#held.failOwn(
				new ConversationRefused("エージェントの CLI が始まりませんでした。"),
			);
		if (this.#flushQueued || this.#heldToGo() === undefined) return;
		this.#flushQueued = true;
		void this.#serial(async () => {
			this.#flushQueued = false;
			const next = this.#heldToGo();
			if (next === undefined) return;
			if (next.kind === "own" && !next.words.due()) {
				this.#held.letGo(next.words);
				this.#flushHeld();
				return;
			}
			if (!this.#cli.stopped) {
				// Held as it is meanwhile: a start on something else, or the time,
				// has it judged again.
				if ((await this.#refusedNow()) !== undefined) {
					this.#askAgain.arm(this.#clock.now() + MAY_WRITE_AGAIN_MS);
					return;
				}
				// Asking took a while: the conversation may have been stopped, or
				// another come before it.
				if (!sameHeld(this.#heldToGo(), next)) return this.#flushHeld();
				if (next.kind === "message") return this.#held.write(next.id);
				await this.#held.writeOwn(next.words);
				// Not written after all: what is behind it goes.
				this.#flushHeld();
				return;
			}
			try {
				await this.#wakeNow();
			} catch (error: unknown) {
				if (!(error instanceof HostLinkFailure)) throw error;
				if (next.kind === "own") return this.#held.letGo(next.words, error);
				await this.#held.fail(
					next.id,
					`眠っていた CLI を起こせなかったため送れませんでした。${error.shown}`,
					error,
					error.code !== "start_refused",
				);
			}
		}).catch((error: unknown) => this.#crash(error));
	}

	async resumeSession(
		sessionId: SessionId,
		history: readonly string[],
	): Promise<void> {
		await this.#wake();
		const resumed = await this.#serial(async () => {
			this.#refuseIfBusy();
			this.#refuseInTurn("別のセッションに移ってください");
			this.#resuming = true;
			this.#sayRestoring();
			try {
				return await this.#carryOut(
					this.#adapter.resumeSession(sessionId, history),
					`セッション ${sessionId} に移る`,
				);
			} catch (error: unknown) {
				this.#resumed();
				throw error;
			}
		});
		try {
			await resumed.over;
		} finally {
			this.#resumed();
		}
	}

	#resumed(): void {
		this.#resuming = false;
		this.#sayRestoring();
	}

	/**
	 * Taken whatever the Agent is doing: whether to ask first is the coordinator's
	 * (`askAbout`).
	 *
	 * A turn a failure stopped (`turnStop`) is gone on with once the new CLI is
	 * ready (`resumeAfterStopMessage`): that is a fresh process, reading the
	 * sign-in the person made since. One a usage limit stopped is the resumer's
	 * (`limitResume.ts`), and stands stopped after a restart as before it, but
	 * where the CLI comes back on what the limit is not of (`limitLifted`). This
	 * is over once the CLI is back, whatever becomes of the resumer's words: it
	 * says so itself.
	 */
	async restart({ limitLifted }: RestartOptions = {}): Promise<void> {
		await this.#cli.stopOver();
		let stopped: TurnStop | undefined;
		let goOn: (() => void) | undefined;
		const restarted = await this.#serial(async () => {
			stopped = turnStop(this.#transcript);
			// Taken before the restart, which ends the stop.
			goOn = limitLifted === true ? this.#limits.lifted() : undefined;
			if (this.#crashed !== undefined) throw this.#crashed;
			this.#refuseIfOver();
			if (this.#cli.stopped || this.#cli.start !== undefined)
				return this.#wakeNow();
			this.#refuseIfUnread();
			this.#refuseIfRewinding();
			return this.#restart();
		});
		await restarted.over;
		goOn?.();
		if (stopped !== undefined)
			await this.#afterStop.goOn(stopped, () =>
				this.#serial(() => Promise.resolve()),
			);
	}

	#refuseIfOver(): void {
		if (!this.#cancel.isCancelled) return;
		const { state } = this.#transcript;
		throw new ConversationStopped(
			`DevHub がこの会話を追うのをやめたため、CLI のこの先を追えません${state.kind === "broken" ? `: ${state.failure.detail}` : "。"}`,
		);
	}

	#restart() {
		return this.#carryOut(this.#adapter.restart(), "CLI が再び始まる");
	}

	/**
	 * Inside the turnstile only. `over` settles when the adapter says the switch
	 * is done (`#rewind`). Wrapped: returned bare, the turnstile would wait for
	 * `over`, and the lines that settle it could never be read. `awaited` is what
	 * the switch is, as a conversation that stops first says it stopped before.
	 */
	async #carryOut(
		plan: RewindPlan,
		awaited: string,
	): Promise<{ readonly over: Promise<void> }> {
		this.#refuseIfOver();
		const settled = new Promise<void>((done, failed) => {
			this.#rewind = {
				begun: false,
				done,
				stopped: (why, said) => {
					failed(
						new ConversationStopped(
							`${awaited}前に会話が止まりました${why === undefined ? "。" : `: ${why}`}`,
							{ reported: said || undefined },
						),
					);
				},
			};
		});
		try {
			if (plan.kind === "write") await this.#write(plan.lines);
			else await this.#host.restart(plan.session, plan.mark);
		} catch (error: unknown) {
			if (error instanceof HostLinkFailure && error.code === "left_running") {
				// The CLI was stopped and the next one is on its way; what is
				// still running of the old one's is said on the Agent.
				this.#cli.hostSettled();
				this.#leftRunning = leftRunning(error);
				this.#releaseChanged();
				return { over: settled };
			}
			this.#rewind = undefined;
			// Nothing is being taken back after all: what is held may go on.
			this.#flushHeld();
			throw error;
		}
		this.#cli.hostSettled();
		return { over: settled };
	}

	#refuseRewind(message: EntryId): void {
		if (rewindTargets(this.#transcript).has(message)) return;
		const { session, pending } = this.#transcript;
		if (!session.canRewind) {
			throw new ConversationRefused(
				"このエージェントの CLI はターンを取り消せないため、会話を巻き戻せません。",
			);
		}
		this.#refuseInTurn("巻き戻してください");
		if (heldFirst(pending)) {
			throw new ConversationRefused(
				"送信待ちのメッセージがあります。送るか取り除いてから巻き戻してください。",
			);
		}
		throw new ConversationRefused("そのメッセージより前には巻き戻せません。");
	}

	#refuseInTurn(then: string): void {
		if (this.#takesPast("turn")) return;
		const standing = standingOf(this.#transcript);
		throw new ConversationRefused(
			standing === "unread" ||
			(clearOf("asked", standing) &&
				(standing === "changing" || this.#cliChanging()))
				? NOT_READY
				: `エージェントはターンの途中です。止めてから${then}。`,
		);
	}

	#refuseIfBusy(): void {
		this.#refuseIfBroken();
		this.#refuseIfUnread();
		this.#refuseIfRewinding();
		if (this.#cli.down) {
			throw new ConversationRefused(
				"待機中だったエージェントの CLI を止めています。少ししてからもう一度試してください。",
			);
		}
	}

	/**
	 * Nothing is written before attaching has read what was written before
	 * (`#followJournal`): a line written first would be in `in.log` and not in
	 * the replay. Only a conversation whose attaching failed gets here so, and
	 * it is `lost` until the round attaches again.
	 */
	#refuseIfUnread(): void {
		if (this.#attached) return;
		const lost = this.#lost.failure;
		// Files gone say so in their own words, and that nothing comes back.
		if (lost !== undefined && !followedAgainByItself(lost))
			throw new ConversationRefused(lost);
		const unread =
			"DevHub はこの会話をまだホストから読めていないため、何も送れません。読み直しは毎回続けます";
		throw new ConversationRefused(
			lost === undefined
				? `${unread}。`
				: reasonIn(lost, (why) => `${unread}: ${why}`),
		);
	}

	#refuseIfRewinding(): void {
		if (this.#rewind !== undefined) {
			throw new ConversationRefused(NOT_READY);
		}
	}

	#refuseIfBroken(): void {
		if (this.#crashed !== undefined) throw this.#crashed;
		const { state } = this.#transcript;
		if (state.kind === "broken") {
			throw new ConversationStopped(
				`この会話はもう入力を受け付けません: ${state.failure.detail}`,
			);
		}
	}

	async configure(which: SettingName, id: string): Promise<void> {
		await this.#wake();
		return this.#serial(async () => {
			this.#refuseIfBusy();
			const step = this.#adapter.configure(which, id);
			this.#take(step.events);
			await this.#write(step.replies);
		});
	}

	/** The host and its CLI are untouched. */
	async stop(): Promise<void> {
		this.#stopped = true;
		this.#followAgain = false;
		this.#cancel.cancel();
		this.#cli.hostSettled();
		this.#held.end();
		this.#askAgain.disarm();
		for (const keeper of this.#keepers) keeper.stop();
		this.#asides.look();
		await this.#following;
		await this.#idling.recorded();
	}

	async #follow(): Promise<void> {
		this.#looping = true;
		try {
			await this.#followJournal();
		} finally {
			this.#looping = false;
			// However following ended, a rewind waiting on the CLI will not hear from it
			// now.
			const rewind = this.#rewind;
			this.#rewind = undefined;
			rewind?.stopped(undefined, false);
			this.#cli.stopSettled();
		}
	}

	/**
	 * In the turnstile, so no start of the CLI is half carried out: whether
	 * the host is over (`HostLink.over`), and what follows from finding it so
	 * (see "Asleep"). Nothing goes on by itself from here (`unasked`) but what
	 * is a word given now: a message held for an idle one was only just sent,
	 * and one whose sender keeps it in here is said by a sender who is there.
	 * Any other was sent into something else: the program was at work as it
	 * ended, or, on attaching, it may have been long ago.
	 */
	async #findOver(): Promise<HostOver> {
		const idle = this.#attached && this.#idleNow();
		const over = await this.#host.over(this.#rewind !== undefined);
		if (over === "said") this.#endedNow = true;
		if (over === "said" || (over === "known" && !this.#attached)) {
			const unasked = !this.#transcript.pending.some(
				(each) => idle || (each.devhub?.owned === true && !underReview(each)),
			);
			if (unasked !== this.#transcript.unasked)
				this.#apply({ kind: "unasked", unasked });
		}
		return over;
	}

	/**
	 * Before the journal is followed, and each time its stream has ended:
	 * nothing to follow while the host is over with all of it read, which is
	 * until a host is in its place (`CliRun.hosted`). `found` is what attaching
	 * found.
	 */
	async #hosted(found: HostOver | undefined): Promise<void> {
		await this.#serial(async () => {
			const over = found ?? (await this.#findOver());
			// One said just now is still to be read, and so is all a CLI being
			// started said.
			if (
				over !== "known" ||
				!this.#cli.stopped ||
				this.#rewind !== undefined ||
				this.#cancel.isCancelled
			)
				return;
			this.#cli.hostOver();
			this.#recovered();
		});
		await this.#cli.hosted();
	}

	/**
	 * The journal says the program ended (see "Asleep"). A start of the CLI
	 * under way came to nothing: that is settled first, or the conversation
	 * coming to rest would read as it having been done.
	 */
	async #programEnded(line: string, offset: number): Promise<void> {
		const now = this.#endedNow && offset >= this.#restoringUntil;
		if (now) this.#endedNow = false;
		const unanswered = now
			? this.#transcript.sending.filter((each) => each.origin === "person")
			: [];
		const starting = this.#rewind;
		const lastSaid = this.#transcript.entries.at(-1);
		this.#rewind = undefined;
		for (const keeper of this.#keepers) keeper.programGone();
		this.#take(
			this.#adapter.received(
				line,
				offset > this.#restoringUntil ? this.#clock.now() : undefined,
			).events,
		);
		const { state } = this.#transcript;
		starting?.stopped(
			state.kind === "broken"
				? state.failure.detail
				: "CLI のプログラムが終了しました。",
			state.kind === "broken" || this.#transcript.entries.at(-1) !== lastSaid,
		);
		if (unanswered.length === 0) return;
		await this.#held.takeBack(
			unanswered.map(({ text, images }) => ({
				id: newPendingId(),
				text,
				images,
				state: { kind: "stands" as const, failure: ENDED_WRITE },
			})),
		);
	}

	async #followJournal(): Promise<void> {
		try {
			let found: HostOver | undefined;
			// Queued before this method first awaits, so that no command can be
			// written between reading `in.log` and greeting: it would be in the
			// log and missing from the replay, or the other way round. It counts
			// as done only once it is: a greeting whose write failed is looked
			// for again, in `in.log`, by the next attach.
			if (!this.#attached) {
				await this.#serial(async () => {
					found = await this.#findOver();
					this.#replay = [...(await this.#host.sentLog())];
					// What was written to the CLI: a line of DevHub's own neither
					// greeted it nor followed the answers it was owed.
					const toCli = this.#replay.filter((each) => !isOwnLine(each.line));
					this.#answeredUpTo = Math.max(
						-1,
						...toCli.map((each) => each.afterOffset),
					);
					let greeted = false;
					if (toCli.length === 0 && found === "running") {
						const gone = await this.#greet();
						greeted = gone === undefined;
						// It ended between the look and the greeting, as a CLI that
						// dies at its start does: found so, as if it had been before.
						if (gone !== undefined) {
							found = await this.#findOver();
							if (found === "running") throw gone;
						}
					}
					if (!greeted) {
						this.#restoringUntil = await this.#host.journalSize();
						const activity = await this.#host.lastActivity();
						if (activity !== undefined) this.#idling.found(activity);
					}
					this.#feedSentUpTo(this.#offset);
					this.#attached = true;
					this.#sayRestoring();
					// With nothing to read back it is read already (`journalRead`).
					this.#changed();
					this.#flushHeld();
				});
				this.#recovered();
			}
			const over = found === "known";
			while (!this.#cancel.isCancelled) {
				await this.#hosted(found);
				found = undefined;
				if (this.#cancel.isCancelled) return;
				for await (const { line, offset } of this.#host.lines(
					this.#offset,
					this.#cancel,
					() => this.#recovered(),
				)) {
					this.#recovered();
					await this.#serial(async () => {
						// The sleep mark is DevHub's, not the CLI's: the adapter never sees it,
						// and learns that its CLI ended when it is woken. The calls that CLI ran
						// are ended below.
						const slept = line === SLEEP_MARK;
						const ended = overOf(line) !== undefined;
						const asleep = slept || ended;
						if (asleep) {
							this.#cli.ended();
							this.#journal.cliGone();
						} else this.#cli.printed();
						let replies: readonly string[] = [];
						if (ended) await this.#programEnded(line, offset);
						else {
							// Past what the journal held on attaching, a line is read as
							// the CLI prints it; before, when it was printed is not known.
							const live = this.#attached && offset > this.#restoringUntil;
							if (slept) {
								// What it had not taken went with it.
								const { sending } = this.#transcript;
								if (sending.length > 0)
									this.#apply({
										kind: "dropped",
										sends: sending.map(({ id }) => id),
										reason: "cli_gone",
									});
								this.#apply({ kind: "restarted" });
							} else {
								const step = this.#adapter.received(
									this.#journal.received(line),
									live ? this.#clock.now() : undefined,
								);
								this.#take(step.events);
								if (step.used !== undefined) this.#used(step.used);
								replies = step.replies;
							}
						}
						const wasRestored = this.#restored();
						this.#offset = offset;
						this.#feedSentUpTo(offset);
						this.#idling.look();
						if (asleep) {
							this.#idling.spend(
								this.#transcript.usage?.promptCache?.expiresAt,
							);
							this.#cli.stopSettled();
							this.#idling.over();
							// A message held while it fell asleep is woken for
							// (`#flushHeld`), once restored.
							this.#readingChanged();
						}
						if (!wasRestored && this.#restored()) {
							// Gone while the CLI slept, the journal does not say so.
							if (slept && over)
								for (const keeper of this.#keepers) keeper.programGone();
							this.#sayRestoring();
							this.#flushHeld();
						}
						if (offset > this.#answeredUpTo) await this.#reply(replies);
					});
					// After the replies, which the sleeper would leave in its pipe.
					this.#idling.lineOver();
				}
				// The host is over and its journal read to the end; a stream that
				// was let go of (`stop`, a failure) got past nothing.
				if (!this.#cancel.isCancelled) this.#recovered();
			}
		} catch (error: unknown) {
			if (error instanceof HostLinkFailure) {
				this.#lostWith(error);
				return;
			}
			// Let go of while it waited for its host, which never started: the
			// wait ends refused (`AgentStarts.close`), and that is no failure.
			if (this.#cancel.isCancelled && error instanceof Refusal) return;
			if (refusedLine(error)) {
				this.#cancel.cancel();
				this.#apply({
					kind: "state",
					state: {
						kind: "broken",
						failure: { code: "protocol_mismatch", detail: error.message },
					},
				});
				return;
			}
			this.#crash(error);
		}
	}

	/**
	 * What a line of the CLI's demands back, in the turnstile with the line:
	 * before any message the line let go, whenever that one was held. A host
	 * gone by then has nobody to tell: the end of its journal says so.
	 */
	async #reply(replies: readonly string[]): Promise<void> {
		try {
			await this.#write(replies);
		} catch (error: unknown) {
			if (!hostHasGone(error)) throw error;
		}
	}

	/** Inside the turnstile only: greet the CLI; the failure, when its host is gone. */
	async #greet(): Promise<HostLinkFailure | undefined> {
		try {
			await this.#write(this.#adapter.opening());
			return undefined;
		} catch (error: unknown) {
			if (hostHasGone(error)) return error;
			throw error;
		}
	}

	#crash(error: unknown): void {
		this.#cancel.cancel();
		this.#cli.hostSettled();
		this.#held.stop();
		for (const keeper of this.#keepers) keeper.stop();
		this.#crashed = asError(error);
		console.error(
			"[devhub] a GUI Agent's conversation stopped on a failure DevHub did not expect:",
			this.#crashed.stack ?? this.#crashed.message,
		);
		this.#held.sayOnItsWay();
		this.#asides.look();
	}

	#feedSentUpTo(offset: number): void {
		while (this.#replay.length > 0 && this.#replay[0]!.afterOffset <= offset) {
			const { line, at } = this.#replay.shift()!;
			this.#sent(line, at, "read_back");
		}
	}

	/** Inside the turnstile only. */
	async #write(lines: readonly string[]): Promise<void> {
		for (const line of lines) {
			const at = this.#clock.now();
			await this.#host.write(line, this.#offset, at);
			this.#sent(line, at, "now");
		}
	}

	/** Inside the turnstile only (`HeldPorts.write`). */
	async #writeWords(words: MessageWords): Promise<string | undefined> {
		const before = new Set(this.#transcript.sending.map(({ id }) => id));
		await this.#write(this.#adapter.encode({ kind: "send", ...words }));
		return this.#transcript.sending.find(({ id }) => !before.has(id))?.id;
	}

	#sent(line: string, at: number | undefined, when: Written): void {
		this.#written += 1;
		let own: OwnLine | undefined;
		try {
			own = ownLineOf(this.#journal.own(line));
		} catch (error: unknown) {
			console.error(
				`[devhub] a line DevHub kept for itself in the journal cannot be read, skipped; the conversation goes on without what it said: ${failureText(error)}: ${line.slice(0, 200)}`,
			);
			return;
		}
		if (own === undefined)
			this.#take(this.#adapter.sent(this.#journal.sent(line), at).events);
		else this.#ownTake(own, when);
	}

	/**
	 * Inside the turnstile only: the one writer of DevHub's own lines
	 * (`ownLines.ts`), taking each in as a replay will. A write that failed
	 * rejects and changes nothing.
	 */
	async #ownLine(own: OwnLine): Promise<void> {
		const line = ownLineText(own);
		const at = this.#clock.now();
		await this.#host.keep(line, this.#offset, at);
		this.#sent(line, at, "now");
	}

	#ownTake(own: OwnLine, when: Written): void {
		switch (own.type) {
			case "devhub_aside": {
				const { aside } = own;
				this.#apply({
					kind: "asides",
					asides:
						aside === null
							? []
							: withAside(
									this.#transcript.asides,
									// Read back, whoever waited for its answer is gone;
									// one that came is a later line's.
									when === "read_back" ? asideLeft(aside) : aside,
								),
				});
				return;
			}
			case "devhub_goal":
				this.#goals.restore(own.record);
				return;
			case "devhub_loop":
				this.#loops.restore(own.record);
				return;
			case "devhub_limit":
				this.#limits.restore(own.record);
				return;
		}
	}

	aside(question: string, by?: string): Promise<string> {
		return this.#serial(async () => {
			this.#refuseIfBroken();
			this.#refuseIfUnread();
			const { session, state } = this.#transcript;
			if (state.kind === "connecting")
				throw new ConversationRefused(
					`エージェントに接続しています。つながってから、${ASK_IT_AGAIN}`,
				);
			if (session.aside === undefined)
				throw new ConversationRefused(ASIDE_UNSUPPORTED);
			if (session.sessionId === undefined)
				throw new ConversationRefused(ASIDE_NOTHING_YET);
			const aside: Aside = {
				id: randomUUID(),
				question,
				by,
				at: this.#clock.now(),
				outcome: undefined,
			};
			await this.#ownLine({ type: "devhub_aside", aside });
			this.#asides.add(aside.id);
			return aside.id;
		});
	}

	asideOutcome(id: string): Promise<AsideOutcome> {
		return this.#asides.outcome(id);
	}

	async #settleAside(id: string, outcome: AsideOutcome): Promise<void> {
		if (this.#stopped) return;
		await this.#serial(async () => {
			const now = this.#transcript.asides.find((each) => each.id === id);
			if (now !== undefined && awaitsAnswer(now)) {
				const over = { ...now, outcome };
				try {
					await this.#ownLine({ type: "devhub_aside", aside: over });
				} catch (error: unknown) {
					if (!(error instanceof HostLinkFailure)) throw error;
					// Its answer is here all the same; a restart of DevHub will
					// find it unanswered.
					console.warn(
						`[devhub] a side question's answer was not kept: ${failureText(error)}`,
					);
					this.#apply({
						kind: "asides",
						asides: withAside(this.#transcript.asides, over),
					});
				}
			}
			this.#idling.look();
		});
	}

	clearAsides(): Promise<void> {
		return this.#serial(async () => {
			this.#refuseIfUnread();
			if (this.#transcript.asides.length > 0)
				await this.#ownLine({ type: "devhub_aside", aside: null });
		});
	}

	#apply(event: ConversationEvent): void {
		this.#fold.apply(event);
		this.#take([event]);
	}

	/** `events` are in the transcript, all that one line came to or one of DevHub's own: pass them on, and do what follows. */
	#take(events: readonly ConversationEvent[]): void {
		this.#silence.folded(this.#transcript, this.#clock.now());
		for (const event of events) {
			this.#revision += 1;
			this.#publish(this.#revision, event);
		}
		this.#watchRewind(events);
		this.#tellHeld(events);
		this.#follows(events);
	}

	/** What follows from the conversation as it is now, after `events`, or a change no event says. */
	#follows(events: readonly ConversationEvent[] = []): void {
		this.#asides.look();
		this.#flushHeld();
		for (const keeper of this.#keepers) keeper.follow(events);
		this.#watchDevhubs();
	}

	/**
	 * Whether DevHub's next words wait though nothing they wait for goes on:
	 * the Agent is at its prompt, or waits for the person to decide about them
	 * (one that stands). Those that wait for somebody's next word do not.
	 */
	#watchDevhubs(): void {
		const next = nextOfDevhubs(this.#transcript.pending);
		const waits = () => {
			const { status } = this.#observation();
			return standsHeld(next!)
				? status === "waiting"
				: !this.#transcript.unasked && agentAtPrompt(status);
		};
		this.#silence.held(next !== undefined && waits(), this.#clock.now());
	}

	#tellHeld(events: readonly ConversationEvent[]): void {
		for (const event of events)
			if (event.kind === "entry" && event.entry.kind === "turn-end")
				this.#held.turnEnded();
			else if (event.kind === "dropped" && event.refused !== undefined)
				this.#held
					.refused(event.sends, event.refused)
					.catch((error: unknown) => this.#crash(error));
		if (
			events.some(
				(event) =>
					event.kind === "sending" ||
					(event.kind === "dropped" && event.refused === undefined),
			)
		)
			this.#held.stillSending(this.#transcript.sending);
	}

	#watchRewind(events: readonly ConversationEvent[]): void {
		const rewind = this.#rewind;
		if (rewind === undefined) return;
		const { state } = this.#transcript;
		// It may have begun and ended within one line's events.
		rewind.begun ||=
			turnOf(state) === "rewinding" ||
			events.some(
				(event) =>
					event.kind === "state" && turnOf(event.state) === "rewinding",
			);
		if (!rewind.begun || turnOf(state) === "rewinding") return;
		this.#rewind = undefined;
		if (state.kind === "broken") {
			rewind.stopped(state.failure.detail, true);
			return;
		}
		rewind.done();
	}

	#serial<T>(work: () => Promise<T>): Promise<T> {
		return this.#turnstile(work);
	}
}
