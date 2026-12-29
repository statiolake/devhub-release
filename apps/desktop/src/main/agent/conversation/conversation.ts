/**
 * One GUI Agent's conversation, as main holds it.
 *
 * It owns the protocol adapter, the true `Transcript` (every event the adapter
 * produced, folded with the same `applyEvent` the page uses), and the loop that
 * feeds the adapter from the host. What DevHub does in it by itself has a keeper
 * each, which it asks and tells: the held messages (`HeldQueue`), side
 * questions (`AsideQueue`), a goal (`GoalKeeper`), a loop (`LoopKeeper`), going
 * on after a usage limit (`LimitResumer`) and sleep (`IdleWatch`). The reconcile
 * round reads it, the page subscribes to it, and commands go through it to the
 * host.
 *
 * # One order, live or replayed
 *
 * The adapter sees two kinds of line: what the CLI printed (the journal) and
 * what DevHub wrote (`in.log`). A transcript is only reproducible if the two
 * reach the adapter in the same order every time, so every adapter call goes
 * through one turnstile, and every write records the journal offset the
 * conversation had consumed when it was made. Attaching — the first time or
 * after a restart of DevHub — reads the journal from 0 and feeds each written
 * line back at the offset it was written after. That is the same sequence of
 * calls the live conversation made, so it folds to the same transcript.
 *
 * The CLI is greeted (the adapter's `opening`) exactly when nothing has ever
 * been written to it, which is a fact `in.log` states: a restart finds the
 * greeting there and does not greet again. The same fact settles the replies
 * a protocol demands of a line (Codex's handshake is made of them): a line
 * the last write came after was answered when it was read, so replaying it
 * writes nothing, and a line past that — printed while no DevHub was
 * following — is answered now.
 *
 * # Failure, at the one root
 *
 * The loop is the root the design names (§6.2), and it tells two families
 * apart:
 *
 * - The link to the host failed (`HostLinkFailure`). The conversation is
 *   intact in the host, so this is recoverable: the reading carries it as
 *   `lost` for the round to show, and `reattach` — once a round — follows the
 *   journal again from where it stopped, with the same adapter. A command
 *   the machine failed is one of these, read or write alike — opening the
 *   host, reading its input log or the journal's size or age on attaching,
 *   the journal's end at the host's exit — because the link takes it as its
 *   own (`linkFailure`): the machine is out of reach for now, which following
 *   again gets past. It stays `lost`, with its reason, for as long as
 *   following again has not got past where it failed (`linkLoss.ts`): a
 *   machine that keeps failing reads as lost every round, never as fine for
 *   the length of each attempt. Lost, its changes of reason and its end are
 *   said in the log; the same kind of failure for too many attempts or too
 *   long is given up on (`HostGaveUp`), which stops the conversation as
 *   below, with Retry.
 * - The adapter could not read a line (`ProtocolMismatch`, or a
 *   `TranscriptInvariantError` from the fold) and threw. No adapter
 *   does for a line whose events break the transcript's invariants: each
 *   skips the rest of that line, logs it, says so once per kind, and goes
 *   on (`ClaudeAdapter.oddity`, Codex's and OpenCode's `invariantBroken`).
 *   What still throws (a shape an adapter cannot step past, a line of
 *   DevHub's own) turns the conversation `broken`, and it takes no input.
 *
 * Anything else is not turned into either: a bug, or a machine's failure
 * that reached here by a way other than the host's link. It stops the
 * conversation, goes to the log with its stack, and is read as this Agent's
 * failure (`crashed`): on its pane and its row, where its subject is. It is
 * not thrown at the round, which would fail every Agent on the machine and
 * show on none of them — the spinner that never ends.
 *
 * It stops it until the person asks to follow it again (`followAgain`, the
 * pane's Retry), which only a machine's failure can be (`followsAgain`): the
 * failure is cleared, and the round's `reattach` follows the journal again
 * from where it stopped, as it does after a lost link. Following that fails
 * again is a new `crashed`, read on the pane again. DevHub's own failure is
 * for good: it may have stopped the adapter halfway through a line.
 *
 * # Rewinding
 *
 * `rewind` takes the conversation back to before one of the person's
 * messages: the adapter's plan is carried out (lines written, or the CLI
 * started again by its host), and the adapter reports the turn `rewinding`
 * until the CLI has done it. Nothing else may be written meanwhile. The
 * rewind itself is in the journal (a request and its answer, or the host's
 * mark between two CLIs), so a replay rebuilds the rewound transcript like
 * everything else.
 *
 * # The messages, held
 *
 * Every message is held first (`send`, `hold`, `Transcript.pending`),
 * whatever the Agent is doing: it is the conversation's, on disk and shown,
 * before anything is written, so sending waits for no host, and there is one
 * path from there to the CLI. Whenever the Agent is idle, the oldest held
 * message is written and starts the next turn: judged again after every
 * change to what decides it, in one place (`#flushHeld`), not only as the
 * Agent becomes idle, so nothing held waits behind a change no event followed
 * (one taken back, a rewind given up). An idle Agent's is written at once; a
 * sleeping one's CLI is woken for it. Which one is on its way is part of what
 * is shown (`HeldState` `going`), said in the same event as
 * the message. The others wait — a turn running, a request open, the CLI
 * still connecting or being started again — and the person can change them,
 * take them back, or have one written at once (`sendPendingNow`), which a
 * running turn takes in as it goes.
 *
 * A held message is DevHub's alone, not in the journal, so DevHub keeps
 * it on disk itself (`heldMessages.ts`): every change to the held messages is
 * kept before it is shown, and a conversation opened again — after a restart
 * of DevHub or of its engine — holds what was kept. None is written before
 * the journal is read as far as it was on attaching (`#restored`): a turn
 * the replay passes through is the past, not the Agent now. A message is
 * marked as being written before its write and let go only after it, so one
 * read back still marked is held saying it may have been sent
 * (`MAYBE_SENT`), never written again by itself. A write of one that fails
 * leaves it held, saying why, until the person tries again; a write that was
 * not answered says that it may have been sent. One the CLI answered with a
 * refusal did not arrive: it is held again in its place, and goes by itself
 * (`HeldQueue.refused`). Whoever sends a message names
 * it (`PendingId`), and one sent again under its id is the same message.
 * What keeps, changes and writes them is `heldQueue.ts`: a change waits for
 * neither a write nor a wake. One being written can be neither changed nor taken back. One the person
 * has open to change (`startEditingPending`) is not written, nor anything
 * behind it, until they save the change (`editPending`) or give it up
 * (`stopEditingPending`). It names who has it open (`HeldEditor`), and that
 * one going away, no other, gives it up (`stopEditingAll`). That it is open is
 * the page's, and not kept.
 *
 * DevHub's own words for the Agent (`say`, `PendingMessage.devhub`: the
 * Orchestrator's, a template's, an extension's) wait in the same list, behind
 * the person's, and go by the same rules, one in each turn. Three things
 * differ. They answer nothing the person has to: after a turn that failed
 * they wait until one has ended well, while the person's go at once
 * (`#clearForHeld`). A write of one that was refused is tried again by itself
 * (`HeldState` `again`), as nobody watches it; one that was not answered is
 * held as the person's is, for telling the Agent twice is no better from
 * DevHub. And whoever had one said may take it back (`withdraw`), and is told
 * when it was written (`LetGo.written`).
 *
 * # What DevHub says by itself
 *
 * Going on after a usage limit has reset (`limitResume.ts`) and after a stop
 * the person mended (`restart`), a goal's next words (`goalKeeper.ts`, for a
 * CLI with no goal of its own), a loop's (`loopKeeper.ts`), the compaction
 * before the prompt cache goes cold (below): each has a keeper that looks at
 * every event and decides what is due (`keeper.ts`), and none of them writes.
 * What is due is put behind the held messages (`KeeperPorts.say`,
 * `OwnWords`), in the order it came to be so, one in each turn, and goes by
 * the same rule, written in the same place (`#flushHeld`): the CLI woken for
 * it, its keeper asked again as it is written, and its record kept in the journal just before (`ownLines.ts`). The
 * keeper keeps what it is across a restart, so nothing of it is on disk here.
 *
 * # Asleep
 *
 * An Agent whose CLI is not running is asleep, whatever became of it: DevHub
 * stopped it, or its program ended (`hostOver.ts`: the machine restarted, the
 * tmux server was killed, the CLI exited or crashed). There is one way to be
 * without a CLI and one way back: whatever needs the CLI next starts it again
 * on its session (`#wake`), in the running host or in one put in its place
 * (`hostOn`).
 *
 * A program that ended is found by the host being over (`#findOver`):
 * before the journal is followed, on attaching too, and each time its stream
 * ends. It is said in the journal once, so a replay reads the same, and the
 * adapter says what it cut. Nothing goes on by itself then
 * (`Transcript.unasked`), however it ended and whatever it was at: neither a
 * message held nor DevHub's own words are said (`#free`) before somebody has a
 * word for the Agent, so attaching to a machine that restarted starts no CLI; one written and not seen to be
 * taken is held again saying it may have been sent (`ENDED_WRITE`); and a CLI
 * that ended before it was ready is broken, never woken by itself, until it
 * is started again (Restart session).
 *
 * A CLI left with nothing at all going on (`#restful`) is stopped to free its
 * memory: the host stops it and everything it started, and runs `sleep` in
 * its place (`ConversationHost.sleep`), with `SLEEP_MARK` in the journal,
 * which is how a replay knows. The conversation, its session and its row
 * stay. Whatever needs the CLI next starts it again on its session as
 * Restart session does (`#wake`); the person's message is held until it is
 * ready.
 *
 * One watcher decides when (`idleWatch.ts`, its plan from `sleepPlan.ts`), and
 * it watches one fact: the prompt cache's end (`Usage.promptCache.expiresAt`,
 * Claude's main conversation). Past that, the next message writes the whole
 * prefix again whether the CLI was kept up or not, so keeping it up buys
 * nothing. `auto_compact_lead_seconds` before the end, while the cache is
 * still warm, it fires (`IdleWatch`):
 *
 * 1. a context of at least `auto_compact_min_tokens` is compacted first
 *    (DevHub's `/compact`, when `auto_compact_before_cache_expiry` is on),
 *    which leaves it small for the next message to cache again;
 * 2. then the CLI falls asleep: once the compaction's turn has ended
 *    (`IdleWatch.lineOver`), or at once below the threshold.
 *
 * A cache already cold when the Agent became restful (it went cold during a
 * turn, or while the Agent waited on the person or worked in the background)
 * fires it at once, too late to compact: it just sleeps. A cache end the
 * watcher acted on is spent (also read at the sleep mark): woken
 * for something that took no turn, the CLI has no cache end to watch.
 *
 * With no cache end to watch — a CLI that reports none (Codex, OpenCode), a
 * Claude yet to take a turn, one woken on a spent end — it falls asleep once
 * it has been restful for `sleepIdleAfterSeconds` (`[agents]
 * sleep_idle_after_seconds`) instead. 0 turns sleeping off altogether, the
 * cache's end included; the compaction is its own setting and still runs.
 * Idle since is the moment it became restful, across restarts of DevHub too.
 *
 * Restful is judged by `Transcript.backgroundTasks` (the CLI's own account of
 * what works in the background), never by what a call still says of a task
 * whose end the CLI never told; the compaction asks less (no background work
 * or MCP sign-in is in its way). The timer is set for a minute at most, and
 * the clock decides: a Mac's timers do not count the time it slept.
 *
 * A sleep that could not be done is said on the Agent (`releaseFailure`),
 * never let go: the CLI it meant to stop is still there.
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
import { failureText, asError } from "../../../model/failure.js";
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

/**
 * What the sleep mark is to the transcript: the CLI that ran its calls has
 * ended, so none of them runs now — as for any restart of the CLI, though the
 * adapter never sees this one (`SLEEP_MARK`) and learns it when it is woken.
 */

/** Whether a line of DevHub's is written now or is an earlier DevHub's, read back from `in.log`. */
type Written = "now" | "read_back";

/** What a stop of the CLI that left something running says on the Agent. */
function leftRunning(failure: HostLinkFailure): Reason {
	return {
		message: `DevHub はこのエージェントの CLI を止めましたが、CLI が始めたものの一部はまだ動いています: ${failure.message}`,
		shown: failure.shown,
	};
}

/** The settings every conversation runs on, as they are when asked. */
export interface ConversationSettings {
	readonly limitResume: LimitResumeSettings;
	readonly sleep: SleepSettings;
	readonly goal: GoalSettings;
	readonly loop: LoopCaps;
}

/** What a conversation is made of: its Agent's host and CLI, and what the rest of DevHub does for it. */
export interface ConversationPorts {
	readonly host: ConversationHost;
	readonly adapter: ProtocolAdapter;
	readonly publish: ConversationEventListener;
	/** What it reads as (`facts`) may have changed by something no event says. */
	readonly changed: () => void;
	/** Its CLI was answered: what each request used (`AdapterStep.used`). */
	readonly used: (requests: readonly LiveRequest[]) => void;
	readonly settings: () => ConversationSettings;
	/** The Orchestrator sends the Agent on after a usage limit (`LimitOthers`). */
	readonly orchestrators: () => boolean;
	readonly clock: Clock;
	/** Where it keeps what it holds. */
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

/** How soon it is asked again for a message that waits for it. */
export const MAY_WRITE_AGAIN_MS = 5_000;

/** An edit waiting for its rewind to be over. */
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

/** Said to whoever asks something of a CLI that is being started, or has not greeted yet. */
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

	/** The conversation's transcript (`ProtocolAdapter.fold`): the adapter has folded a step's events in as it gives them; DevHub's own are folded here (`#apply`). */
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
	 * How far into the journal an earlier DevHub had read when it last wrote.
	 * It answered every line up to here already, so a reply a replayed line
	 * demands again is not written again. -1 is "it never wrote".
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
	/** `stop` was called: nothing follows the journal again. */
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
	/** A `#flushHeld` is queued in the turnstile: another is not. */
	#flushQueued = false;
	/** The messages waiting to be written. */
	readonly #held: HeldQueue;
	/** Whether the CLI is running (see "Asleep"). */
	readonly #cli = new CliRun();
	/** The host was found over just now: the line that says so is still to be read (`#programEnded`). */
	#endedNow = false;
	/** The side questions being answered (`aside`). */
	readonly #asides: AsideQueue;
	/** The journal's lines in today's shapes. */
	readonly #journal = new OldJournal();
	readonly #limits: LimitResumer;
	/** Going on with a turn a failure stopped, once the person mended it. */
	readonly #afterStop: AfterStop;
	/** What DevHub sends the Agent again and again. */
	readonly #loops: LoopKeeper;
	/** The goal DevHub keeps for a CLI that has none. */
	readonly #goals: GoalKeeper;
	/** The idle CLI's compaction and sleep. */
	readonly #idling: IdleWatch;
	/**
	 * Every keeper of what DevHub does here by itself, in the order they look:
	 * whether a limit stopped it first, for the others wait for that; the loop
	 * before the goal, so that one that came due during a turn goes at its
	 * end, also while a goal goes on, and the goal is judged by the turn it
	 * leads to; the CLI's sleep last, when all the others have nothing to do.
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
		this.#fold.apply({ type: "restoring", restoring: true });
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
			show: (pending) => this.#apply({ type: "pending", pending }),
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
		// What an earlier DevHub held, held again: shown at once, written once
		// the journal is read up to now and the Agent is idle.
		if (held.kept.length > 0)
			this.#apply({ type: "pending", pending: held.kept });
	}

	/** The transcript now, to read at once, never to keep (`TranscriptFold.current`). */
	get #transcript(): Transcript {
		return this.#fold.current;
	}

	/** Start following the host. Once; `reattach` is how it starts again. */
	start(): void {
		if (this.#following !== undefined)
			throw new Error("this conversation has already started");
		this.#following = this.#follow();
	}

	/**
	 * Follow the journal again, from where it stopped, after the link was lost
	 * or the person asked to (`followAgain`). The round calls it once per
	 * round, and it is the one place that starts following again. A
	 * conversation that is neither is left alone, and so is one whose host
	 * files are gone: nothing makes them again for a running host, so
	 * following again would find them gone again (`stateMissing` in
	 * `hostLink.ts`). A loop still unwinding is waited for, a round at a time:
	 * two loops would feed one adapter.
	 *
	 * How long a lost link is followed again, and what ends it, is
	 * `linkLoss.ts`'s; given up on, the conversation stops (`HostGaveUp`) and
	 * the pane offers Retry.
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

	/**
	 * Following again got past where the link was lost: attaching is done,
	 * the stream follows the journal, a line came, or the journal was read to
	 * its end. Until then the reading says `lost`.
	 */
	#recovered(): void {
		if (this.#lost.recovered()) this.#readingChanged();
	}

	/** The link was lost (`#followJournal`); told when what the reading says changed. */
	#lostWith(failure: HostLinkFailure): void {
		const said = this.#lost.failed(failure, this.#clock.now());
		if (said === "same") return;
		if (said !== "changed") this.#crash(said);
		this.#readingChanged();
	}

	/**
	 * The person's Retry on a conversation a machine's failure stopped
	 * (`crashed`, `followsAgain`): the failure is cleared, and the round's
	 * next `reattach` follows the journal again — this starts nothing itself.
	 * A conversation nothing stopped has nothing to retry; one DevHub's own
	 * failure stopped is refused, saying so.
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
			...(this.#cli.asleep && this.#transcript.state.phase !== "broken"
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

	/** When the watcher compacts the idle conversation to beat its cache's end, if it will. */
	#autoCompactAt(): number | undefined {
		const { armed } = this.#idling;
		return armed?.compact === true ? armed.at : undefined;
	}

	#observation(): ConversationFacts["observation"] {
		return observeConversation(this.#read(this.#transcript));
	}

	/** Whether DevHub is to say something of its own: its compaction is upkeep, and says nothing. */
	#hasWords(): boolean {
		return this.#held.saying.some((origin) => origin !== "auto-compact");
	}

	/** What main reads of the conversation now (`conversationFacts`); nothing of it is kept here. */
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

	/** The page's starting point: everything up to `revision`; events after it follow. */
	snapshot(): ConversationSnapshot {
		return {
			transcript: { ...this.#fold.snapshot(), asOf: this.#clock.now() },
			revision: this.#revision,
		};
	}

	/**
	 * Carry out one command: its lines written to the host, then taken back as
	 * sent: its receipt. Rejects if it could not be — a write that failed
	 * leaves no trace.
	 */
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
	 * What the person asks of the goal DevHub keeps for the Agent
	 * (`goalKeeper.ts`): nothing of it is the CLI's, so nothing wakes for it
	 * but the message it leads to.
	 */
	async #goalRequest(request: GoalRequest): Promise<WriteReceipt> {
		this.#refuseIfBroken();
		this.#refuseIfUnread();
		await this.#goals.request(request);
		if (hasItWork(request)) this.#asked();
		return { written: this.#written };
	}

	/**
	 * What the person or an Agent asks of the Agent's loop (`loopKeeper.ts`):
	 * nothing of it is the CLI's, so nothing wakes for it but its message.
	 */
	async loop(request: LoopRequest, by: LoopSetter): Promise<void> {
		this.#refuseIfUnread();
		const starts = hasItWork(request);
		if (starts) this.#refuseIfBroken();
		await this.#loops.request(request, by);
		if (starts) this.#asked();
	}

	/**
	 * Keep a record nobody waits for. One that cannot be kept stops nothing
	 * here: what it says stands, and a restart of DevHub goes on from the one
	 * before it.
	 */
	#note(own: OwnLine): void {
		this.#serial(() => this.#ownLine(own)).catch((error: unknown) => {
			if (!(error instanceof HostLinkFailure)) return this.#crash(error);
			console.error(
				`[devhub] a GUI Agent's ${own.type} record was not kept, and a restart of DevHub goes on from the one before it:`,
				error.message,
			);
		});
	}

	/**
	 * What DevHub says by itself, written now, would start a turn: the past is
	 * read, the CLI is followed, no message comes first, and its program did
	 * not end with nobody having spoken since (`Transcript.unasked`).
	 */
	#free(): boolean {
		return (
			this.#current() && !this.#transcript.unasked && this.#takesPast("written")
		);
	}

	/**
	 * Take the conversation back to before `message`, one of `rewindTargets`:
	 * that message and everything after it go. Refused, with the reason, when
	 * it cannot be rewound to now; `refused` when the CLI would not (the
	 * conversation says why, and nothing was dropped). A conversation that
	 * stopped first and says that itself answers by what is in it: whether the
	 * message is gone. Rejects when the plan could not be carried out or the
	 * conversation stopped with nothing said of it.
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
			if (!(error instanceof ConversationStopped && error.wire.reported))
				throw error;
		});
		return this.#fold.entry(message) !== undefined ? "refused" : "rewound";
	}

	/**
	 * The person's message to the Agent: held, on disk and shown, once this
	 * resolves, at a revision no later than the one answered. It goes as every
	 * held message does (see the module's doc), and what becomes of it is said
	 * on it. Rejects, holding nothing, when it could not be kept or nothing
	 * will ever write it. One already taken under its id is not taken again.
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
	 * DevHub's words to the Agent, by somebody's leave, which main holds
	 * already (`HeldRecord.say`): held as the person's are, behind them, and
	 * also while the conversation is broken, for it to be mended. They are a
	 * word for an Agent whose program ended, once their wording is agreed to.
	 */
	given(message: PendingMessage): Promise<void> {
		return this.#held.given(message, () => {
			if (!underReview(message)) this.#asked();
		});
	}

	/** Whoever had words of DevHub's said takes them back: whether they were still held (`HeldQueue.withdraw`). */
	withdraw(id: PendingId): Promise<boolean> {
		return this.#held.withdraw(id);
	}

	/** The person agreed to the wording of DevHub's words under review: whether they were still held. */
	async agree(id: PendingId, text: string): Promise<boolean> {
		const held = await this.#held.agree(id, text);
		if (held) this.#asked();
		return held;
	}

	/**
	 * Words sent for somebody who waits to hear what became of them
	 * (`devhub tell`): sent as every message is, and settled once it is
	 * written, or once it waits for the Agent. One whose write failed is the
	 * caller's to say, so it is not left held: this rejects with the reason.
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

	/**
	 * The person opened a held message to change it: it is not written until
	 * they save (`editPending`) or give the edit up (`stopEditingPending`).
	 */
	startEditingPending(id: PendingId, by: HeldEditor): Promise<void> {
		return this.#held.startEditing(id, by);
	}

	/** Change the words of a held message, and let it be written again. */
	editPending(id: PendingId, text: string): Promise<void> {
		return this.#held.edit(id, text);
	}

	/**
	 * The person gave up changing a held message: it is written as it was.
	 * A message no longer waiting has nothing to give up — the page lets go
	 * of an edit when it closes, and the message may have been taken back.
	 */
	stopEditingPending(id: PendingId, by: HeldEditor): Promise<void> {
		return this.#held.stopEditing(id, by);
	}

	/**
	 * `by` went away: none of the held messages is being changed by it.
	 * Nobody waits on this, so a failure in it is the conversation's own.
	 */
	stopEditingAll(by: HeldEditor): void {
		void this.#held
			.stopEditingAll(by)
			.catch((error: unknown) => this.#crash(error));
	}

	/**
	 * How the MCP sign-in DevHub runs for this Agent stands now
	 * (`Transcript.mcpSignIn`), or none. DevHub's own, like the held
	 * messages: it is not in the journal, and a restart of DevHub forgets it
	 * along with the command it ran.
	 */
	showSignIn(signIn: McpSignIn | undefined): Promise<void> {
		return this.#serial(async () => {
			this.#apply({ type: "mcp-sign-in", signIn });
		});
	}

	/**
	 * The person does not want the Agent gone on with after the usage limit
	 * it stopped at (Cancel), or has read why that failed (Dismiss).
	 */
	cancelLimitResume(): Promise<void> {
		return this.#limits.cancel();
	}

	/** Who sends the Agent on after a usage limit may have changed (`ConversationPorts.orchestrators`). */
	reconsiderLimit(): void {
		this.#limits.look();
	}

	/** The settings may have changed: what goes by them while nothing happens is judged again. */
	settingsChanged(): void {
		this.#idling.reconsider();
		this.#limits.look();
	}

	/**
	 * Nothing at all is going on: the conversation is at rest (`atRest`), no
	 * side question is out, DevHub has nothing to say
	 * and no keeper is about to, and the CLI
	 * is up and followed. A request (a permission or
	 * a question) is the person's to answer and a background task is work,
	 * so either keeps the CLI up however long it waits: the Agent reads as
	 * waiting or in the background meanwhile, never as idle.
	 */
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

	/** Inside the turnstile only: stop the CLI and what it started; why it runs on, if it does. */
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

	/** `releaseFailure` changed: said, and the reading told (`#readingChanged`). */
	#releaseChanged(): void {
		const said = this.#releaseReading().releaseFailure;
		if (said !== undefined)
			console.warn(`[devhub] a GUI Agent's idle CLI: ${said.message}`);
		this.#readingChanged();
	}

	/**
	 * Something DevHub's own, not the transcript's, changed what the
	 * conversation reads as (`lost`, `releaseFailure`, `asleep`): told, and
	 * followed by all that follows an event.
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
	 * A sleeping CLI is started again, and is ready, before anything else is
	 * written to it. One that did not start is started only by a restart:
	 * what needs it is refused with why it did not (`#refuseIfBroken`).
	 */
	async #wake(): Promise<void> {
		if (this.#cli.up) return;
		if (this.#transcript.state.phase === "broken") return;
		// The host takes a restart only once the sleeper is in the CLI's place.
		await this.#cli.stopOver();
		const { over } = await this.#serial(async () =>
			this.#cancel.isCancelled ? { over: undefined } : this.#wakeNow(),
		);
		await over;
	}

	/**
	 * Inside the turnstile only: start the sleeping CLI again on its session,
	 * once; `over` settles when it is ready. A held message waits for it.
	 */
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
			this.#apply({ type: "unasked", unasked: false });
	}

	/** Take a held message back: it is never written. What it was, to put it back. */
	removePending(id: PendingId): Promise<RemovedPending> {
		return this.#held.remove(id);
	}

	/** A message taken back is held again, where it stood (`HeldQueue.putBack`). */
	putBackPending(removed: RemovedPending): Promise<void> {
		return this.#held.putBack(removed);
	}

	/**
	 * Write a held message now, without waiting for the Agent to be idle: a
	 * running turn takes it in as it goes (the adapter's `send`). Refused
	 * while the CLI cannot take a message at all. It is on its way, and shown
	 * so, from here on; asked again meanwhile, it is the same sending.
	 */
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

	/** Why nothing may be asked of what the CLI runs on now (`MayWrite`); nor may it while nobody can say. */
	async #refusedNow(): Promise<string | undefined> {
		const withheld = await this.#mayNotWrite();
		if (withheld !== this.#transcript.withheld)
			this.#apply({ type: "withheld", withheld });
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

	/** What the CLI prints is read as it comes: neither lost, stopped by a failure, nor over. */
	#followed(): boolean {
		return this.#goesOn() && this.#lost.failure === undefined;
	}

	/** Neither stopped by a failure nor over. */
	#goesOn(): boolean {
		return this.#crashed === undefined && !this.#cancel.isCancelled;
	}

	/** The journal is not read yet as far as it was on attaching. */
	#restoring(): boolean {
		return this.#offset < this.#restoringUntil;
	}

	/** What the transcript says is about the Agent now, and what it does next is read. */
	#current(): boolean {
		return this.#followed() && this.#restored();
	}

	/**
	 * The journal has been read as far as it was on attaching: what the
	 * transcript says of the Agent is about it now, not a past turn the
	 * replay passes through. Until then no held message is written.
	 */
	#restored(): boolean {
		return this.#attached && !this.#restoring();
	}

	/**
	 * Say whether the past is still being read (`Transcript.restoring`), each
	 * time what decides it may have changed: until the conversation is
	 * restored, and while `/resume` reads another session's.
	 */
	#sayRestoring(): void {
		const restoring = !this.#restored() || this.#resuming;
		if (restoring !== this.#transcript.restoring)
			this.#apply({ type: "restoring", restoring });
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

	/** The CLI is up, and a message written now starts a turn. */
	#idleNow(): boolean {
		return this.#cli.up && this.#takesPast("turn");
	}

	/**
	 * Whether nothing of the conversation's is in the way of a held
	 * message (`HeldPorts.clear`): the journal is read up to now (`#restored`)
	 * and its link not lost, it does not wait for the person's next word
	 * (`unasked`: a program that ended while it waited), and the Agent is idle
	 * — or its CLI is asleep, falling asleep or being woken, which is woken
	 * for it. DevHub's wait for more: a turn that failed is the person's to
	 * read, and what DevHub had to say was not said to an Agent stopped there.
	 */
	#clearForHeld(message: PendingMessage): boolean {
		if (
			!this.#current() ||
			this.#transcript.unasked ||
			this.#transcript.state.phase === "broken" ||
			waitsForGoodTurn(message, endedFailed(this.#transcript))
		)
			return false;
		return !this.#cli.up || this.#idleNow();
	}

	/** Which held message is written, else which of DevHub's own words, or its CLI woken for, now: the CLI is up and idle, or asleep and not already being woken. */
	#heldToGo(): PendingId | OwnWords | undefined {
		const next = this.#held.next ?? this.#held.nextOwn;
		if (next === undefined) return undefined;
		return this.#cli.asleep || this.#idleNow() ? next : undefined;
	}

	/**
	 * The one place a held message goes on. Judged again after everything
	 * that decides it (`#clearForHeld`) may have changed — every event folded,
	 * the journal restored, a rewind or sleep given up — never only on the
	 * Agent becoming idle: a change outside the events (a held message taken
	 * back, a rewind's plan that failed) would leave an idle Agent with a
	 * message held behind nothing. Which is on its way is said first. At most
	 * one is queued; it judges again in the turnstile, after whatever made it
	 * so, and writes the oldest, or wakes the sleeping CLI for it. A wake that
	 * fails is said on the message.
	 */
	#flushHeld(): void {
		this.#held.sayOnItsWay();
		if (this.#transcript.state.phase === "broken")
			this.#held.failOwn(
				new ConversationRefused("エージェントの CLI が始まりませんでした。"),
			);
		if (this.#flushQueued || this.#heldToGo() === undefined) return;
		this.#flushQueued = true;
		void this.#serial(async () => {
			this.#flushQueued = false;
			const next = this.#heldToGo();
			if (next === undefined) return;
			const [held, own] =
				typeof next === "string" ? [next, undefined] : [undefined, next];
			// The CLI is not woken for what is not due any more.
			if (own !== undefined && !own.due()) {
				this.#held.letGo(own);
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
				if (this.#heldToGo() !== next) return this.#flushHeld();
				if (held !== undefined) return this.#held.write(held);
				await this.#held.writeOwn(own);
				// Not written after all: what is behind it goes.
				this.#flushHeld();
				return;
			}
			try {
				await this.#wakeNow();
			} catch (error: unknown) {
				if (!(error instanceof HostLinkFailure)) throw error;
				if (held === undefined) return this.#held.letGo(own, error);
				await this.#held.fail(
					held,
					`眠っていた CLI を起こせなかったため送れませんでした。${error.shown}`,
					error,
					error.code !== "start_refused",
				);
			}
		}).catch((error: unknown) => this.#crash(error));
	}

	/**
	 * Go on with another session of the CLI, `session` (`/resume`), in place
	 * of this one: the adapter's plan is carried out as an edit's is, and this
	 * resolves once the CLI has the other session (the adapter emitted
	 * `session-switched` and the turn is no longer `rewinding`). `history` is
	 * that session's past, for a protocol whose CLI prints none of it. The
	 * switch is in the journal like a rewind, so a replay draws the same.
	 * Refused while a turn runs, a request is open or an edit is under way.
	 */
	async resumeSession(
		session: SessionId,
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
					this.#adapter.resumeSession(session, history),
					`セッション ${session} に移る`,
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

	/** `/resume` is over, done or not: the other session's past is all there is. */
	#resumed(): void {
		this.#resuming = false;
		this.#sayRestoring();
	}

	/**
	 * Stop the CLI and start it again on the session it is on (Restart
	 * session), carried out as a rewind's plan is: resolves once the new CLI
	 * is ready. Taken whatever the Agent is doing — whether to ask first is
	 * the coordinator's (`askAbout`) — so a running turn, a question it is
	 * waiting on and what it started in the background stop with the CLI.
	 * The messages DevHub holds for it stay held, and go to the new CLI.
	 *
	 * A conversation its CLI stopped (signed out, refusing to start) is the
	 * case it is most for: DevHub still reads the journal, and the new CLI's
	 * start lifts the stop. One whose journal DevHub stopped reading is
	 * refused — nothing would read what the new CLI said.
	 *
	 * A conversation whose turn a failure stopped (`turnStop`: the provider
	 * said it is not signed in, or the turn failed) loses nothing: once the
	 * new CLI — a fresh process, reading the sign-in the person made since —
	 * is ready, DevHub writes `resumeAfterStopMessage` for the person
	 * (`after-stop`), so the stopped turn is gone on with from where it
	 * stopped. Failing again (still not signed in, the provider still
	 * refusing), the conversation stands stopped as before, said again: the
	 * condition is read afresh, never remembered as cleared.
	 *
	 * One a usage limit stopped is the resumer's (`limitResume.ts`), and stands
	 * stopped after a restart as before it, but where the CLI comes back on
	 * what the limit is not of (`limitLifted`). This is over once the CLI is
	 * back, whatever becomes of the resumer's words: it says so itself.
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

	/** Refused once DevHub no longer follows it: nothing would hear what the CLI came to. */
	#refuseIfOver(): void {
		if (!this.#cancel.isCancelled) return;
		const { state } = this.#transcript;
		throw new ConversationStopped(
			`DevHub がこの会話を追うのをやめたため、CLI のこの先を追えません${state.phase === "broken" ? `: ${state.failure.detail}` : "。"}`,
		);
	}

	#restart() {
		return this.#carryOut(this.#adapter.restart(), "CLI が再び始まる");
	}

	/**
	 * Inside the turnstile only: carry out the adapter's plan for a rewind, a
	 * `/resume` or a restart — its lines written, or the CLI started again — and hand
	 * back `over`, which settles when the adapter says the switch is done
	 * (`#rewind`). A plan that could not be carried out leaves nothing under
	 * way. Wrapped: returned bare, the turnstile would wait for `over`, and
	 * the lines that settle it could never be read. `awaited` is what the
	 * switch is, as a conversation that stops first says it stopped before.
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

	/** What takes the conversation somewhere else waits until it takes a message; `then` is what to do then. */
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
		if (state.phase === "broken") {
			throw new ConversationStopped(
				`この会話はもう入力を受け付けません: ${state.failure.detail}`,
			);
		}
	}

	/**
	 * Choose a setting. Whatever lines the protocol sets it with are written
	 * and taken back as sent, like a command's; a protocol that carries it on
	 * the next turn instead has already said so in the step's events.
	 */
	async configure(which: SettingName, id: string): Promise<void> {
		await this.#wake();
		return this.#serial(async () => {
			this.#refuseIfBusy();
			const step = this.#adapter.configure(which, id);
			this.#take(step.events);
			await this.#write(step.replies);
		});
	}

	/**
	 * Stop following. The host and its CLI are untouched, and an `idle`
	 * record this conversation began writing is written (or failed, within
	 * its own time limit) by the time it returns: nothing of it lands in the
	 * host's directory afterwards.
	 */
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
			// However following ended, an edit waiting on the CLI will not hear
			// from it now.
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
				this.#apply({ type: "unasked", unasked });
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
			state.phase === "broken"
				? state.failure.detail
				: "CLI のプログラムが終了しました。",
			state.phase === "broken" || this.#transcript.entries.at(-1) !== lastSaid,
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
						// The sleep mark is DevHub's, not the CLI's: the adapter never sees it.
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
										type: "dropped",
										sends: sending.map(({ id }) => id),
										reason: "cli_gone",
									});
								this.#apply({ type: "restarted" });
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
						// The journal read as far as it was on attaching: idle, if
						// it is, is judged now.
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
						// A line an earlier DevHub read had its replies written then;
						// they are in `in.log`, and fed back above as sent.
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
					type: "state",
					state: {
						phase: "broken",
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

	/** A failure DevHub did not expect stops the conversation (see the module's doc). */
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
		// Nothing held is on its way any more.
		this.#held.sayOnItsWay();
		this.#asides.look();
	}

	/** Feed back what DevHub wrote after the journal reached `offset`. */
	#feedSentUpTo(offset: number): void {
		while (this.#replay.length > 0 && this.#replay[0]!.afterOffset <= offset) {
			const { line, at } = this.#replay.shift()!;
			this.#sent(line, at, "read_back");
		}
	}

	/** Inside the turnstile only: write, then take each line back as sent. */
	async #write(lines: readonly string[]): Promise<void> {
		for (const line of lines) {
			const at = this.#clock.now();
			await this.#host.write(line, this.#offset, at);
			this.#sent(line, at, "now");
		}
	}

	/** Inside the turnstile only: write a message, and what it is sending as, unless the CLI took it at once. */
	async #writeWords(words: MessageWords): Promise<string | undefined> {
		const before = new Set(this.#transcript.sending.map(({ id }) => id));
		await this.#write(this.#adapter.encode({ kind: "send", ...words }));
		return this.#transcript.sending.find(({ id }) => !before.has(id))?.id;
	}

	/** A line DevHub wrote at `at`, now or read back from `in.log`: counted, then folded. */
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
	 * Inside the turnstile only: write a line of DevHub's own (`ownLines.ts`)
	 * and take it in, as a replay will. The one writer of them; a write that
	 * failed rejects and changes nothing.
	 */
	async #ownLine(own: OwnLine): Promise<void> {
		const line = ownLineText(own);
		const at = this.#clock.now();
		await this.#host.keep(line, this.#offset, at);
		this.#sent(line, at, "now");
	}

	/** What a line of DevHub's own makes of the conversation. */
	#ownTake(own: OwnLine, when: Written): void {
		switch (own.type) {
			case "devhub_aside": {
				const { aside } = own;
				this.#apply({
					type: "asides",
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

	/**
	 * Ask a question on the side (`model/aside.ts`): its id, once it is among
	 * `Transcript.asides`; what comes of it is its `outcome` there
	 * (`asideOutcome`). The conversation goes on as if it were not asked.
	 * Refused, with the reason, when nothing could answer it.
	 */
	aside(question: string, by?: string): Promise<string> {
		return this.#serial(async () => {
			this.#refuseIfBroken();
			this.#refuseIfUnread();
			const { session, state } = this.#transcript;
			if (state.phase === "connecting")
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

	/** What became of a side question, once something has. */
	asideOutcome(id: string): Promise<AsideOutcome> {
		return this.#asides.outcome(id);
	}

	/** A side question came to `outcome`: kept as the question was, unless it has one or was taken away. */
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
						type: "asides",
						asides: withAside(this.#transcript.asides, over),
					});
				}
			}
			this.#idling.look();
		});
	}

	/** The person takes the side questions and their answers away. */
	clearAsides(): Promise<void> {
		return this.#serial(async () => {
			this.#refuseIfUnread();
			if (this.#transcript.asides.length > 0)
				await this.#ownLine({ type: "devhub_aside", aside: null });
		});
	}

	/** Something DevHub adds to the conversation. */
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

	/** What `events` say of the messages written, and of when one refused may go. */
	#tellHeld(events: readonly ConversationEvent[]): void {
		for (const event of events)
			if (event.type === "entry" && event.entry.kind === "turn-end")
				this.#held.turnEnded();
			else if (event.type === "dropped" && event.refused !== undefined)
				this.#held
					.refused(event.sends, event.refused)
					.catch((error: unknown) => this.#crash(error));
		if (
			events.some(
				(event) =>
					event.type === "sending" ||
					(event.type === "dropped" && event.refused === undefined),
			)
		)
			this.#held.stillSending(this.#transcript.sending);
	}

	/** An edit's rewind is over once the turn has been `rewinding` and is not any more. */
	#watchRewind(events: readonly ConversationEvent[]): void {
		const rewind = this.#rewind;
		if (rewind === undefined) return;
		const { state } = this.#transcript;
		// It may have begun and ended within one line's events.
		rewind.begun ||=
			turnOf(state) === "rewinding" ||
			events.some(
				(event) =>
					event.type === "state" && turnOf(event.state) === "rewinding",
			);
		if (!rewind.begun || turnOf(state) === "rewinding") return;
		this.#rewind = undefined;
		if (state.phase === "broken") {
			rewind.stopped(state.failure.detail, true);
			return;
		}
		rewind.done();
	}

	/** Runs `work` after everything already queued, and before anything queued later. */
	#serial<T>(work: () => Promise<T>): Promise<T> {
		return this.#turnstile(work);
	}
}
