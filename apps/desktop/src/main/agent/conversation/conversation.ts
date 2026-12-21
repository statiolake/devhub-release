/**
 * One GUI Agent's conversation, as main holds it.
 *
 * It owns three things and nothing else: the protocol adapter, the true
 * `Transcript` (every event the adapter produced, folded with the same
 * `applyEvent` the page uses), and the loop that feeds the adapter from the
 * host. The reconcile round reads it, the page subscribes to it, and commands
 * go through it to the host.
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
 *   following again has not got past where it failed (`#recovered`): a
 *   machine that keeps failing reads as lost every round, never as fine for
 *   the length of each attempt. Lost, its changes of reason and its end are
 *   said in the log; the same kind of failure for too many attempts or too
 *   long is given up on (`HostGaveUp`), which stops the conversation as
 *   below, with Retry.
 * - The adapter could not read a line (`ProtocolMismatch`, or a
 *   `TranscriptInvariantError` from its own fold) and threw. No adapter
 *   does for a line whose events break the transcript's invariants: each
 *   skips the rest of that line, logs it, says so once per kind, and goes
 *   on (`ClaudeAdapter.oddity`, Codex's and OpenCode's `invariantBroken`),
 *   and an event that does not fold here is skipped the same way (`#take`).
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
 * # The person's messages, held
 *
 * The person's words (`submit`) are written at once when the Agent is idle.
 * Otherwise — a turn running, a request open, the CLI still connecting or
 * being started again — DevHub holds them (`Transcript.pending`), and the
 * person can change them, take them back, or have one written at once
 * (`sendPendingNow`), which a running turn takes in as it goes. Whenever the
 * Agent is idle, the oldest held message is written and starts the next
 * turn: judged again after every change to what decides it, in one place
 * (`#flushHeld`), not only as the Agent becomes idle, so nothing held waits
 * behind a change no event followed (one taken back, a rewind given up).
 * A held message is DevHub's alone, not in the journal, so DevHub keeps
 * it on disk itself (`heldMessages.ts`): every change to the held messages is
 * kept before it is shown, and a conversation opened again — after a restart
 * of DevHub or of its engine — holds what was kept. None is written before
 * the journal is read as far as it was on attaching (`#restored`): a turn
 * the replay passes through is the past, not the Agent now. A message is
 * marked as being written before its write and let go only after it, so one
 * read back still marked is held saying it may have been sent
 * (`MAYBE_SENT`), never written again by itself. A write of one that fails
 * leaves it held, saying why, until the person tries again. One the person
 * has open to change (`startEditingPending`) is not written, nor anything
 * behind it, until they save the change (`editPending`) or give it up
 * (`stopEditingPending`); the page that had it open going away gives it up
 * (`stopEditingAll`). That it is open is the page's, and not kept.
 *
 * # After a usage limit
 *
 * A turn a usage limit stopped is gone on with once the limit has reset: the
 * conversation's `LimitResumer` (`limitResume.ts`) watches every event, and
 * when the message it times is due the conversation writes it here, in the
 * turnstile, as the person's (`after-limit`) — or says why it could not.
 *
 * # Asleep
 *
 * A CLI left with nothing at all going on (`#restful`) is stopped to free its
 * memory: the host stops it and everything it started, and runs `sleep` in
 * its place (`ConversationHost.sleep`), with `SLEEP_MARK` in the journal,
 * which is how a replay knows. The conversation, its session and its row
 * stay. Whatever needs the CLI next starts it again on its session as
 * Restart session does (`#wake`); the person's message is held until it is
 * ready. It falls asleep at the first of:
 *
 * - DevHub's own compaction before the cache expires (`CacheKeeper`) has
 *   ended: the step before sleep for a large context, which is left small
 *   for the next message to cache again.
 * - Its prompt cache has gone cold (`Usage.promptCache.expiresAt`, Claude's
 *   main conversation), whatever the context's size: from then on the next
 *   message writes the whole prefix again whether the CLI was kept up or not,
 *   so keeping it up buys nothing. A cache already cold when it became
 *   restful (it was waiting on the person, or at work in the background) puts
 *   it to sleep at once; the one it was put to sleep with does not again
 *   (`#sleptWith`: woken for something that took no turn, it waits out the
 *   limit below).
 * - It has been restful for `sleepIdleAfterSeconds` (`[agents]
 *   sleep_idle_after_seconds`), whatever the CLI, the context's size or the
 *   cache: the rule that bounds how long an idle CLI holds its memory, and
 *   the only one for a CLI that reports no cache (Codex, OpenCode). 0 turns
 *   sleeping off altogether: neither of the above either. Idle
 *   since is the moment it became restful, which DevHub records on the host,
 *   by the host's clock, with the journal offset it became restful at
 *   (`markIdle`). A DevHub attaching again replays the journal to that
 *   offset and counts from the record (`lastActivity`), so neither a restart
 *   of DevHub nor what moved the journal since (the CLI's own lines, DevHub's
 *   writes on attaching) starts the hour again; with no record of this idle
 *   period it counts from the journal's last change, which is never earlier.
 *   Restful is judged by `Transcript.backgroundTasks` (the CLI's own account
 *   of what works in the background), never by what a call still says of a
 *   task whose end the CLI never told. The timer is set for a minute at most,
 *   and the clock decides: a Mac's timers do not count the time it slept.
 *
 * A sleep that could not be done is said on the Agent (`releaseFailure`),
 * never let go: the CLI it meant to stop is still there.
 */

import {
	TranscriptInvariantError,
	TranscriptFold,
	UNREAD_TRANSCRIPT,
	pendingId,
	rewindTargets,
	type ConversationEvent,
	type EntryId,
	type ImageRef,
	type McpSignIn,
	type McpState,
	type PendingId,
	type PendingMessage,
	type RewindOutcome,
	type Transcript,
	resumeAfterStopMessage,
	turnStop,
	type TurnStop,
} from "../../../model/conversation.js";
import { randomUUID } from "node:crypto";

import { failureText } from "../../../model/wire.js";
import { writtenSilentSince } from "../../../model/memberState.js";
import { CancellationToken } from "../../terminal/ports.js";
import { ConversationRefused, ConversationStopped } from "./failures.js";
import {
	HELD_IN_MEMORY,
	heldRecords,
	restoredHeld,
	type HeldKeeping,
} from "./heldMessages.js";
import {
	HostGaveUp,
	followedAgainByItself,
	followsAgain,
	observeConversation,
	type ConversationObservation,
} from "./reading.js";
import {
	AUTO_COMPACT_COMMAND,
	CACHE_KEEP_OFF,
	CacheKeeper,
	type CacheKeepSettings,
} from "./cacheKeeper.js";
import {
	LimitResumer,
	REAL_CLOCK,
	type LimitResumeClock,
	type LimitResumeOptions,
} from "./limitResume.js";
import {
	HostLinkFailure,
	openingFailure,
	type HostLinkFailureCode,
	type JournalLine,
	type LastActivity,
	type RestartedCli,
	type SentRecord,
} from "./hostLink.js";
import {
	ProtocolMismatch,
	type AdapterStep,
	type ConversationCommand,
	type ProtocolAdapter,
	type RewindPlan,
	type SettingName,
} from "./protocolAdapter.js";

/**
 * What the sleep mark is to the transcript: the CLI that ran its calls has
 * ended, so none of them runs now — as for any restart of the CLI, though the
 * adapter never sees this one (`SLEEP_MARK`) and learns it when it is woken.
 */
const SLEPT: AdapterStep = { events: [{ type: "restarted" }], replies: [] };

/** What a conversation needs of its host. `HostLink` is the real one. */
export interface ConversationHost {
	/** `following`: called once the stream follows the journal (`HostLink.lines`). */
	lines(
		fromOffset: number,
		cancel: CancellationToken,
		following?: () => void,
	): AsyncIterable<JournalLine>;
	write(line: string, afterOffset: number): Promise<void>;
	/**
	 * Have the host start the CLI again on the session `session` picks (the
	 * arguments that pick it; none, a new session), the lines of `mark` in the
	 * journal between the two.
	 */
	restart(session: readonly string[], mark: readonly string[]): Promise<void>;
	/** Have the host stop the CLI and wait in its place, `mark` in the journal. */
	sleep(mark: readonly string[]): Promise<void>;
	sentLog(): Promise<readonly SentRecord[]>;
	/** The journal's length now, in bytes; absent: not known (a replay is not told apart). */
	journalSize?(): Promise<number>;
	/** How long the Agent has sat, by the host's clock (`HostLink.lastActivity`). */
	lastActivity(): Promise<LastActivity | undefined>;
	/** Record that it became idle at `offset`, `agoSeconds` ago (`HostLink.markIdle`). */
	markIdle(offset: number, agoSeconds: number): Promise<void>;
}

/** What a stop of the CLI that left something running says on the Agent. */
function leftRunning(failure: HostLinkFailure): string {
	return `DevHub はこのエージェントの CLI を止めましたが、CLI が始めたものの一部はまだ動いています: ${failure.message}`;
}

/**
 * How long a lost link is followed again before it is given up on
 * (`reattach`): the same kind of failure this many times running — at a
 * round's pace, a third of a second here to a few seconds on another
 * machine, so a minute or more of a link that fails at once — …
 */
const LOST_ATTEMPTS = 60;
/**
 * … or for this long, over at least `LOST_MIN_ATTEMPTS` (a read the machine
 * does not answer takes 20 seconds an attempt), so that one failure after a
 * gap with no attempts (a Mac asleep) is not taken for five minutes of them.
 */
const LOST_FOR_MS = 5 * 60_000;
const LOST_MIN_ATTEMPTS = 5;

/** The line the host puts in the journal where it stopped the CLI to sleep. */
export const SLEEP_MARK = JSON.stringify({ type: "devhub_sleep" });

/**
 * The longest the idle sleep's timer is set for: it is set again until the
 * sleep is due by the clock, which counts the time the Mac slept where a timer
 * may not.
 */
const IDLE_RECHECK_MS = 60_000;

/**
 * Why a host is started in the place of one that could start its CLI again
 * itself: the environment the CLI is to start in now is not the running
 * host's (`hostStart.ts`).
 */
export const FRESH_HOST_WHY =
	"the environment the CLI is to start in is not the running host's: the Agent was switched to another profile or account, or the host was started by an earlier DevHub, whose environment (its PATH among it) is not this one's";

/** What the host runs while the CLI sleeps: reads nothing, waits to be stopped. */
const SLEEPER: RestartedCli = { file: "sleep", args: ["2147483647"] };

/** What a conversation's host is made of: `HostLink`, whose restart takes the CLI whole. */
export interface HostOnLink {
	/** `following`: called once the stream follows the journal (`HostLink.lines`). */
	lines(
		fromOffset: number,
		cancel: CancellationToken,
		following?: () => void,
	): AsyncIterable<JournalLine>;
	write(line: string, afterOffset: number): Promise<void>;
	restart(cli: RestartedCli, mark: readonly string[]): Promise<void>;
	sentLog(): Promise<readonly SentRecord[]>;
	journalSize(): Promise<number>;
	lastActivity(): Promise<LastActivity | undefined>;
	markIdle(offset: number, agoSeconds: number): Promise<void>;
}

/**
 * Start a host of this DevHub's in the place of one that cannot start its
 * CLI again itself, running `cli` (with its `env`) and putting `mark` in the
 * journal first; `why` is that host's own refusal, for the log. Whoever
 * owns the Agent's pane does it (`AgentWiring`, "Replacing a host" in
 * `hostScript.ts`). Rejects when no host could be started in its place.
 */
export type ReplaceHost = (
	cli: RestartedCli,
	mark: readonly string[],
	why: string,
) => Promise<void>;

/**
 * The conversation's host on `link`, whose CLI is started again as
 * `cliOn(session)`: the CLI whole, on the session a rewind or a `/resume`
 * picks, composed as the launch's was (`guiAgentCli`).
 *
 * This is the one place a start of the CLI again is decided, for every
 * reason there is to start one (a restart, a rewind, a `/resume`, a wake, a
 * sleep): the host does it itself, and where it cannot (`not_in_place`: an
 * earlier DevHub's host, which is not signalled), `replace` starts a host in
 * its place on the same argv, so the CLI goes on with the same session.
 * Every other refusal is the caller's as it is: a host that has ended, a
 * restart already under way, a CLI that could not be stopped.
 */
export function hostOn(
	link: HostOnLink,
	cliOn: (session: readonly string[]) => RestartedCli | Promise<RestartedCli>,
	replace: ReplaceHost,
): ConversationHost {
	const startAgain = async (
		cli: RestartedCli,
		mark: readonly string[],
		/** `cli` with the CLI's variables, which only a host in its place reads. */
		whole: () => RestartedCli | Promise<RestartedCli>,
	): Promise<void> => {
		try {
			await link.restart(cli, mark);
		} catch (failure: unknown) {
			if (
				!(failure instanceof HostLinkFailure && failure.code === "not_in_place")
			)
				throw failure;
			await replace(await whole(), mark, failure.message);
		}
	};
	return {
		lines: (fromOffset, cancel, following) =>
			link.lines(fromOffset, cancel, following),
		write: (line, afterOffset) => link.write(line, afterOffset),
		restart: async (session, mark) => {
			const cli = await cliOn(session);
			// Another environment (another profile's, account's or DevHub's):
			// never in place, where the host keeps the one it was started
			// with (`RestartedCli.freshHost`).
			if (cli.freshHost === true) {
				await replace(cli, mark, FRESH_HOST_WHY);
				return;
			}
			await startAgain(cli, mark, () => cli);
		},
		// The sleeper under the CLI's own variables: the host it is started
		// in keeps them for the CLI a wake starts.
		sleep: (mark) =>
			startAgain(SLEEPER, mark, async () => ({
				...(await cliOn([])),
				...SLEEPER,
			})),
		sentLog: () => link.sentLog(),
		journalSize: () => link.journalSize(),
		lastActivity: () => link.lastActivity(),
		markIdle: (offset, agoSeconds) => link.markIdle(offset, agoSeconds),
	};
}

/**
 * A host that is opened by the first call that needs it.
 *
 * Opening one asks the machine where its home is, which can fail; done here,
 * inside the conversation's own calls, the failure reaches the conversation's
 * root like every other, instead of whoever asked for the conversation. The
 * machine failing it is the link's failure (`openingFailure`), so the
 * conversation is lost until the round follows it again; DevHub's own
 * failure in opening it is handed on as it is. An opening that failed is not
 * kept as the answer: the next call that needs the host asks again.
 */
export function openedLater(
	open: () => Promise<ConversationHost>,
): ConversationHost {
	let opening: Promise<ConversationHost> | undefined;
	const host = () =>
		(opening ??= open().catch((failure: unknown) => {
			opening = undefined;
			throw openingFailure(failure);
		}));
	return {
		async *lines(fromOffset, cancel, following) {
			yield* (await host()).lines(fromOffset, cancel, following);
		},
		write: async (line, afterOffset) => (await host()).write(line, afterOffset),
		restart: async (args, mark) => (await host()).restart(args, mark),
		sleep: async (mark) => (await host()).sleep(mark),
		sentLog: async () => (await host()).sentLog(),
		journalSize: async () => (await host()).journalSize?.() ?? 0,
		lastActivity: async () => (await host()).lastActivity(),
		markIdle: async (offset, agoSeconds) =>
			(await host()).markIdle(offset, agoSeconds),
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
	readonly sessionId: string | undefined;
	readonly mcpServers: McpState["servers"];
	/**
	 * Since when a message DevHub wrote has waited untaken and silent
	 * (`writtenSilentSince`), by the conversation's clock: what the
	 * orchestrator times a silent CLI from (`memberStateOf`). Undefined
	 * while none does.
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
}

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
	/** When DevHub will compact the idle conversation to beat its cache's expiry, if it will. */
	readonly autoCompactAt?: number | undefined;
	/**
	 * The journal an earlier DevHub read is being read again (attaching after a
	 * restart of DevHub): what it shows is the past, not work happening now.
	 */
	readonly restoring?: boolean;
	/**
	 * Why the idle CLI could not be put to sleep, or not everything it started
	 * stopped: what is still running that should not be (see "Asleep").
	 */
	readonly releaseFailure?: string;
	/**
	 * The idle CLI is stopped, the host waiting in its place (see "Asleep"):
	 * whatever needs it next starts it again.
	 */
	readonly asleep?: true;
}

/** An event as the page receives it: numbered, so a gap is visible. */
export type ConversationPublish = (
	revision: number,
	event: ConversationEvent,
) => void;

/** An edit waiting for its rewind to be over. */
interface PendingRewind {
	/** The turn has been `rewinding` since the plan was carried out. */
	begun: boolean;
	readonly done: () => void;
	/** The conversation stopped first; `why`, when it broke, is what broke it. */
	readonly stopped: (why: string | undefined) => void;
}

export class AgentConversation {
	readonly #host: ConversationHost;
	readonly #adapter: ProtocolAdapter;
	readonly #publish: ConversationPublish;

	/**
	 * DevHub's fold: the adapter's events, one at a time, and DevHub's own
	 * (`pending`, `mcp-sign-in`, `limit-resume`). It is not the adapter's
	 * fold read back: what watches the conversation here — an edit's rewind,
	 * the held message, the usage-limit and cache keepers — looks at it after
	 * each event of a step, not only after the step, and DevHub's own events
	 * fold only here. Each fold costs the same small amount per event
	 * (`TranscriptFold`), however long the conversation. It keeps no account
	 * of the messages DevHub wrote: the adapter's fold keeps the one
	 * account, checks each event against it, and says when it breaks.
	 */
	readonly #fold = new TranscriptFold(UNREAD_TRANSCRIPT, { ledger: false });
	#revision = 0;
	/** `ConversationFacts.written`: lines written to the host, replayed ones too. */
	#written = 0;
	/** `ConversationFacts.silentSince`, kept across events (`writtenSilentSince`). */
	#silentSince: number | undefined;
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
	#turnstile: Promise<unknown> = Promise.resolve();

	#cancel = new CancellationToken();
	#following: Promise<void> | undefined;
	/** The loop over the journal is running (`#follow`), or still unwinding. */
	#looping = false;
	/** `stop` was called: nothing follows the journal again. */
	#stopped = false;
	#attached = false;
	#lost: HostLinkFailure | undefined;
	/**
	 * The failures of following again since it last got past where it failed:
	 * of which kind, how many running, since when (`#lostWith`).
	 */
	#lostRun:
		| {
				readonly code: HostLinkFailureCode;
				readonly attempts: number;
				readonly since: number;
		  }
		| undefined;
	#crashed: Error | undefined;
	/**
	 * The person asked to follow again after `crashed` (`followAgain`), and
	 * the round has not yet (`reattach`).
	 */
	#followAgain = false;
	/** The kinds of event already said not to fold (`#take`), each said once. */
	readonly #oddities = new Set<string>();
	#rewind: PendingRewind | undefined;
	/** Whether the Agent was idle after the last event: becoming idle ends DevHub's compaction. */
	#idle = false;
	/** A `#flushHeld` is queued in the turnstile: another is not. */
	#flushQueued = false;
	/** Where the held messages are kept across a restart of DevHub (`heldMessages.ts`). */
	readonly #heldKeeping: HeldKeeping;
	/** What was last kept of them, as written: a change that keeps the same is not written. */
	#keptHeld: string;
	/** The held message being written to the CLI now: kept marked so until its write is over. */
	#writingHeld: PendingId | undefined;
	/** The CLI is being stopped to sleep (`falling`), or is (see the module's doc). */
	#sleep: "falling" | "asleep" | undefined;
	/** Settles once the sleep mark is read, or following ends. */
	#fell:
		| { readonly promise: Promise<void>; readonly resolve: () => void }
		| undefined;
	/** The sleeping CLI is being started again: settles once it is ready. */
	#waking: Promise<void> | undefined;
	/** DevHub's compaction was written, or its turn has ended: then the CLI may sleep. */
	#compacted: "written" | "ended" | undefined;
	readonly #limits: LimitResumer;
	readonly #cacheKeeper: CacheKeeper;
	readonly #cacheKeeping: () => CacheKeepSettings;
	readonly #clock: LimitResumeClock;
	/** Since when nothing at all has gone on (`#restful`), while that holds. */
	#idleSince: number | undefined;
	/** The sleep due once it has been restful long enough. */
	#idleTimer: { readonly at: number; readonly disarm: () => void } | undefined;
	/**
	 * The journal offset at which this restful period began (the conversation
	 * read up to there when it became restful): the same for the DevHub that
	 * saw it live and for one that replays it, which is how the latter knows
	 * the host's `idle` record is about this period.
	 */
	#idleFrom: number | undefined;
	/** The host's `idle` records being written: `stop` waits for them. */
	readonly #markingIdle = new Set<Promise<void>>();
	/** Attaching again: when, and what the host said of how long the Agent had sat. */
	#found: { readonly at: number; readonly activity: LastActivity } | undefined;
	/**
	 * The prompt cache's end (`expiresAt`) the CLI last fell asleep with, read
	 * at the sleep mark: that end puts it to sleep only once (`#sleepDue`).
	 */
	#sleptWith: number | undefined;
	/** This idle period's sleep could not be done (`releaseFailure`); it is not tried again until the next. */
	#sleepFailure: string | undefined;
	/**
	 * What a stop of the CLI left running of what it started (`releaseFailure`),
	 * until a later sleep stops everything.
	 */
	#leftRunning: string | undefined;

	constructor(
		host: ConversationHost,
		adapter: ProtocolAdapter,
		publish: ConversationPublish,
		limits: LimitResumeOptions,
		cacheKeeping: {
			readonly settings: () => CacheKeepSettings;
			readonly clock?: LimitResumeClock;
		} = { settings: () => CACHE_KEEP_OFF },
		held: HeldKeeping = HELD_IN_MEMORY,
	) {
		this.#host = host;
		this.#adapter = adapter;
		this.#publish = publish;
		this.#limits = new LimitResumer(
			limits,
			(resume) => this.#apply({ type: "limit-resume", resume }),
			() => this.#resumeAfterLimit(),
		);
		this.#cacheKeeping = cacheKeeping.settings;
		this.#clock = cacheKeeping.clock ?? REAL_CLOCK;
		this.#cacheKeeper = new CacheKeeper(
			cacheKeeping.settings,
			this.#clock,
			() => this.#compactBeforeCacheExpires(),
		);
		this.#heldKeeping = held;
		this.#keptHeld = JSON.stringify(held.kept);
		// What an earlier DevHub held, held again: shown at once, written once
		// the journal is read up to now and the Agent is idle.
		if (held.kept.length > 0)
			this.#apply({ type: "pending", pending: restoredHeld(held.kept) });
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
	 * Following again after a lost link does not take `lost` away: it stands,
	 * with its reason, until the attempt gets past where it failed
	 * (`#recovered`): attaching done, the stream following the journal
	 * (`HostLink.lines`, `tail`'s own first byte), a line, or the journal read
	 * to its end. So however slowly an attempt fails, the reading stays the
	 * one lost, and is told again only when its reason changes.
	 *
	 * Lost is retried for as long as it is not plainly for good: the same
	 * kind of failure `LOST_ATTEMPTS` times running, or for `LOST_FOR_MS`
	 * over at least `LOST_MIN_ATTEMPTS`, stops it (`HostGaveUp`), and the
	 * pane offers Retry. A machine whose sign-in stands (`sign_in_failed`)
	 * is not given up on: it says so until the person signs in again, and
	 * the round's attempt then — the latch answers each one at once, asking
	 * nobody — is the one that finds the host.
	 */
	reattach(): void {
		if (this.#stopped || this.#looping) return;
		if (this.#followAgain) {
			this.#followAgain = false;
			this.#lost = undefined;
			this.#lostRun = undefined;
			this.#cancel = new CancellationToken();
			this.#limits.resume();
			this.#cacheKeeper.resume();
			this.#following = this.#follow();
			// The sleep the failure disarmed, for a conversation that sits idle
			// and so reads no line to arm it again. One never attached has no
			// idle yet.
			if (this.#attached) this.#watchIdle();
			return;
		}
		if (this.#lost === undefined || this.#cancel.isCancelled) return;
		if (!followedAgainByItself(this.#lost)) return;
		this.#following = this.#follow();
	}

	/**
	 * Following again got past where the link was lost: attaching is done,
	 * the stream follows the journal, a line came, or the journal was read to
	 * its end. Until then the reading says `lost`.
	 */
	#recovered(): void {
		const run = this.#lostRun;
		this.#lostRun = undefined;
		if (this.#lost === undefined) return;
		console.info(
			`[devhub] a GUI Agent's host is read again, after ${String(run?.attempts ?? 1)} failed attempt(s): ${this.#lost.message}`,
		);
		this.#lost = undefined;
		this.#readingChanged();
	}

	/**
	 * The link was lost (`#followJournal`): said in the log when it is new or
	 * its reason changed, and told when what the reading says changed. The
	 * same kind of failure again and again is given up on (`reattach`).
	 */
	#lostWith(failure: HostLinkFailure): void {
		const now = this.#clock.now();
		const before = this.#lost;
		const run =
			this.#lostRun?.code === failure.code
				? { ...this.#lostRun, attempts: this.#lostRun.attempts + 1 }
				: { code: failure.code, attempts: 1, since: now };
		this.#lostRun = run;
		// A sign-in that stands is not given up on: it lasts until the person
		// signs in again, which is no failure of the link's to count, and the
		// attempt that follows it then is the one that finds the host.
		if (
			failure.code !== "sign_in_failed" &&
			(run.attempts >= LOST_ATTEMPTS ||
				(run.attempts >= LOST_MIN_ATTEMPTS && now - run.since >= LOST_FOR_MS))
		) {
			this.#lost = undefined;
			this.#lostRun = undefined;
			this.#crash(
				new HostGaveUp(
					failure,
					run.attempts,
					Math.round((now - run.since) / 1000),
				),
			);
			this.#readingChanged();
			return;
		}
		this.#lost = failure;
		if (before?.message === failure.message) return;
		console.warn(
			`[devhub] a GUI Agent's host cannot be read (attempt ${String(run.attempts)}; DevHub follows it again each round): ${failure.message}`,
		);
		// Told, not only read: the engine tells main of a reading by its events.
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
					`DevHub 自身の失敗でこの会話を追うのをやめました。追い直しても同じ失敗になります: ${failureText(crashed)}`,
				),
			);
		}
		this.#crashed = undefined;
		this.#followAgain = true;
		return Promise.resolve();
	}

	reading(): ConversationReading {
		return {
			transcript: this.#fold.snapshot(),
			lost: this.#lost,
			crashed: this.#crashed,
			autoCompactAt: this.#cacheKeeper.dueAt(),
			...(this.#offset < this.#restoringUntil ? { restoring: true } : {}),
			...this.#releaseReading(),
		};
	}

	#releaseReading(): {
		readonly releaseFailure?: string;
		readonly asleep?: true;
	} {
		const said = [this.#sleepFailure, this.#leftRunning].filter(
			(each) => each !== undefined,
		);
		return {
			...(said.length === 0 ? {} : { releaseFailure: said.join(" ") }),
			...(this.#sleep === "asleep" && this.#waking === undefined
				? { asleep: true as const }
				: {}),
		};
	}

	/** When the idle CLI is due to be put to sleep, if it is (see "Asleep"). */
	sleepDueAt(): number | undefined {
		return this.#idleTimer?.at;
	}

	/** What main reads of the conversation now (`ConversationFacts`); nothing of it is kept here. */
	facts(): ConversationFacts {
		const transcript = this.#transcript;
		return {
			observation: observeConversation({
				transcript,
				lost: this.#lost,
				crashed: this.#crashed,
				autoCompactAt: this.#cacheKeeper.dueAt(),
				...(this.#offset < this.#restoringUntil ? { restoring: true } : {}),
				...this.#releaseReading(),
			}),
			sessionId: transcript.session.sessionId,
			mcpServers: transcript.mcp.servers,
			silentSince: this.#silentSince,
			written: this.#written,
			sending: transcript.sending.length > 0,
		};
	}

	/** The page's starting point: everything up to `revision`; events after it follow. */
	snapshot(): { readonly transcript: Transcript; readonly revision: number } {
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
	async command(command: ConversationCommand): Promise<WriteReceipt> {
		await this.#wake();
		return this.#serial(async () => {
			this.#refuseIfBusy();
			await this.#write(this.#adapter.encode(command));
			return { written: this.#written };
		});
	}

	/**
	 * Take the conversation back to before `message`, one of `rewindTargets`:
	 * that message and everything after it go. Refused, with the reason, when
	 * it cannot be rewound to now; `refused` when the CLI would not (the
	 * conversation says why, and nothing was dropped); rejects when the plan
	 * could not be carried out or the conversation stopped first.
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
		await rewound.over;
		return this.#fold.entry(message) !== undefined ? "refused" : "rewound";
	}

	/**
	 * The person's words to the Agent: written at once when it is idle and
	 * holds nothing of theirs, else held until it is (see the module's doc).
	 */
	submit(text: string, images: readonly ImageRef[]): Promise<void> {
		return this.#serial(async () => {
			this.#refuseIfBroken();
			await this.#wakeNow();
			if (
				this.#idleNow() &&
				this.#restored() &&
				this.#transcript.pending.length === 0
			) {
				await this.#writePersonMessage(text, images);
				return;
			}
			await this.#hold([
				...this.#transcript.pending,
				{
					id: pendingId(`held:${randomUUID()}`),
					text,
					images,
					failure: undefined,
					editing: false,
				},
			]);
		});
	}

	/**
	 * The person opened a held message to change it: it is not written until
	 * they save (`editPending`) or give the edit up (`stopEditingPending`).
	 */
	startEditingPending(id: PendingId): Promise<void> {
		return this.#serial(async () => {
			this.#held(id);
			await this.#setEditing((each) => each.id === id, true);
		});
	}

	/** Change the words of a held message, and let it be written again. */
	editPending(id: PendingId, text: string): Promise<void> {
		return this.#serial(async () => {
			this.#held(id);
			await this.#hold(
				this.#transcript.pending.map((each) =>
					each.id === id
						? { ...each, text, failure: undefined, editing: false }
						: each,
				),
			);
		});
	}

	/**
	 * The person gave up changing a held message: it is written as it was.
	 * A message no longer waiting has nothing to give up — the page lets go
	 * of an edit when it closes, and the message may have been taken back.
	 */
	stopEditingPending(id: PendingId): Promise<void> {
		return this.#serial(async () => {
			await this.#setEditing((each) => each.id === id, false);
		});
	}

	/**
	 * The page that had held messages open went away: none is being changed.
	 * Nobody waits on this, so a failure in it is the conversation's own.
	 */
	stopEditingAll(): void {
		void this.#serial(async () => {
			await this.#setEditing(() => true, false);
		}).catch((error: unknown) => this.#crash(error));
	}

	async #setEditing(
		which: (message: PendingMessage) => boolean,
		editing: boolean,
	): Promise<void> {
		const { pending } = this.#transcript;
		if (!pending.some((each) => which(each) && each.editing !== editing))
			return;
		await this.#hold(
			pending.map((each) => (which(each) ? { ...each, editing } : each)),
		);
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
		return this.#serial(async () => {
			this.#limits.cancel();
		});
	}

	/**
	 * The message that goes on after a usage limit is due: written in the
	 * turnstile, as the person's, if it still is (`LimitResumer.take`). A
	 * write that fails is said where the resume was; nothing retries it.
	 * Nobody waits on this, so a failure DevHub did not expect is the
	 * conversation's own.
	 */
	#resumeAfterLimit(): void {
		void this.#serial(async () => {
			const text = this.#limits.take();
			if (text === undefined) return;
			try {
				await this.#write(
					this.#adapter.encode({
						kind: "send",
						text,
						images: [],
						origin: "after-limit",
					}),
				);
			} catch (error: unknown) {
				if (!(error instanceof HostLinkFailure)) throw error;
				this.#limits.failed(error.message);
			}
		}).catch((error: unknown) => this.#crash(error));
	}

	/** The cache-keeping and sleep settings may have changed (`CacheKeeper.reconsider`). */
	reconsiderCacheKeeping(): void {
		this.#cacheKeeper.reconsider();
		this.#idleTimerDisarm();
		this.#watchIdle();
	}

	/**
	 * The prompt cache is about to go cold on an idle conversation: `/compact`
	 * is written, marked as DevHub's (`auto-compact`), if it still should be
	 * (`CacheKeeper.take`). A write that fails is let go: the next warm
	 * period gets its own chance.
	 */
	#compactBeforeCacheExpires(): void {
		void this.#serial(async () => {
			if (this.#cancel.isCancelled || this.#rewind !== undefined) return;
			if (this.#sleep !== undefined) return;
			if (!this.#cacheKeeper.take(this.#transcript)) return;
			try {
				await this.#write(
					this.#adapter.encode({
						kind: "send",
						text: AUTO_COMPACT_COMMAND,
						images: [],
						origin: "auto-compact",
					}),
				);
				this.#compacted = "written";
			} catch (error: unknown) {
				if (!(error instanceof HostLinkFailure)) throw error;
			}
		}).catch((error: unknown) => this.#crash(error));
	}

	/**
	 * DevHub's compaction ended: the CLI is put to sleep if nothing at all is
	 * going on (`#restful`) and sleeping is on (`sleepIdleAfterSeconds`).
	 * Else it stays up.
	 */
	#sleepIfRestful(): void {
		if (this.#compacted !== "ended") return;
		this.#compacted = undefined;
		if (this.#cacheKeeping().sleepIdleAfterSeconds <= 0) return;
		this.#fallAsleep();
	}

	/**
	 * Nothing at all is going on: no turn, request, message held or on its
	 * way, background task, subagent or teammate, MCP sign-in or usage-limit
	 * resume due, and the CLI is up and followed. A request (a permission or
	 * a question) is the person's to answer and a background task is work,
	 * so either keeps the CLI up however long it waits: the Agent reads as
	 * waiting or in the background meanwhile, never as idle.
	 */
	#restful(): boolean {
		const t = this.#transcript;
		return (
			this.#idleNow() &&
			this.#waking === undefined &&
			this.#crashed === undefined &&
			!this.#cancel.isCancelled &&
			this.#lost === undefined &&
			t.pending.length === 0 &&
			t.sending.length === 0 &&
			t.backgroundTasks.length === 0 &&
			!t.compacting &&
			t.limitResume?.kind !== "scheduled" &&
			t.mcpSignIn?.phase !== "running"
		);
	}

	/** In the turnstile: stop the CLI and what it started, if it is still restful. */
	#fallAsleep(): void {
		void this.#serial(async () => {
			if (!this.#restful()) return;
			this.#sleep = "falling";
			this.#idleSince = undefined;
			this.#idleTimerDisarm();
			let resolve = () => {};
			const promise = new Promise<void>((done) => (resolve = done));
			this.#fell = { promise, resolve };
			try {
				await this.#host.sleep([SLEEP_MARK]);
				if (this.#leftRunning !== undefined) {
					this.#leftRunning = undefined;
					this.#releaseChanged();
				}
			} catch (error: unknown) {
				if (!(error instanceof HostLinkFailure)) throw error;
				if (error.code === "left_running") {
					// The CLI is stopped and the sleeper on its way: asleep, but
					// something it started is still running.
					this.#leftRunning = leftRunning(error);
					this.#releaseChanged();
					return;
				}
				this.#sleep = undefined;
				this.#fell.resolve();
				// `not_replaced` is already a sentence for the person, whole.
				this.#sleepFailure =
					error.code === "not_replaced"
						? error.message
						: `待機中のこのエージェントの CLI を止めてメモリを空けられなかったため、CLI はまだ動いています: ${error.message}`;
				this.#releaseChanged();
			}
		}).catch((error: unknown) => this.#crash(error));
	}

	/** `releaseFailure` changed: said, and the reading told (`#readingChanged`). */
	#releaseChanged(): void {
		const said = this.#releaseReading().releaseFailure;
		if (said !== undefined)
			console.warn(`[devhub] a GUI Agent's idle CLI: ${said}`);
		this.#readingChanged();
	}

	/**
	 * Something DevHub's own, not the transcript's, changed what the
	 * conversation reads as (`releaseFailure`, `asleep`); what reads it (the
	 * round's facts, the page) is told of a change by an event: the held
	 * messages, as they are, are that event, and change nothing.
	 */
	#readingChanged(): void {
		this.#apply({ type: "pending", pending: this.#transcript.pending });
	}

	/**
	 * After every event, every line read and every settings change: the idle
	 * CLI's sleep is armed for `sleepIdleAfterSeconds` after it became
	 * restful, or disarmed.
	 */
	#watchIdle(): void {
		// The link lost is nothing going on: the idle period goes on through
		// it, and only its sleep waits for the link (`#restful`). Judged again
		// once following has recovered (`#recovered`).
		if (this.#lost !== undefined) {
			this.#idleTimerDisarm();
			return;
		}
		if (!this.#restful() || this.#sleep !== undefined) {
			this.#idleSince = undefined;
			this.#idleFrom = undefined;
			this.#idleTimerDisarm();
			// At work as it was found, or since, or asleep: its idle time is
			// not the host's record. (A protocol's own lines on attaching — a
			// handshake answered, a status asked — are not work.)
			if (
				this.#sleep !== undefined ||
				(this.#offset >= this.#restoringUntil && this.#atWork())
			)
				this.#found = undefined;
			return;
		}
		this.#idleFrom ??= this.#offset;
		// The past read again is not now: restful between two turns of it is
		// not idle. It is judged once the journal is read as far as it was.
		if (this.#offset < this.#restoringUntil) {
			this.#idleTimerDisarm();
			return;
		}
		this.#idleSince ??= this.#idleBase(this.#idleFrom);
		const seconds = this.#cacheKeeping().sleepIdleAfterSeconds;
		if (seconds <= 0 || this.#sleepFailure !== undefined) {
			this.#idleTimerDisarm();
			return;
		}
		const at = this.#sleepDue(this.#idleSince, seconds);
		if (this.#idleTimer?.at === at) return;
		this.#idleTimerDisarm();
		// Never armed for longer than a minute: a timer does not count the time
		// the Mac slept, the clock does, and the sleep is due by the clock.
		const wait = Math.min(Math.max(0, at - this.#clock.now()), IDLE_RECHECK_MS);
		this.#idleTimer = {
			at,
			disarm: this.#clock.after(wait, () => {
				this.#idleTimer = undefined;
				if (this.#clock.now() < at) this.#watchIdle();
				else this.#fallAsleep();
			}),
		};
	}

	/**
	 * When the restful CLI falls asleep: `seconds` after it became idle, or
	 * sooner, when the prompt cache it holds goes cold (`Usage.promptCache`,
	 * Claude's main conversation; Codex and OpenCode report none): past that,
	 * the next message writes the whole prefix again whether the CLI was kept
	 * up or not. Already cold, it is due at once. Not a cache it was put to
	 * sleep with (`#sleptWith`): woken for something that took no turn, it
	 * waits out the limit.
	 */
	#sleepDue(idleSince: number, seconds: number): number {
		const limit = idleSince + seconds * 1000;
		const cold = this.#transcript.usage?.promptCache?.expiresAt;
		if (cold === undefined || cold === this.#sleptWith) return limit;
		return Math.min(limit, cold);
	}

	/**
	 * When the restful period that began at journal offset `from` began, by
	 * this DevHub's clock. Live, it is now, and the host is told
	 * (`markIdle`) so that a DevHub attaching later counts from it. Attaching
	 * again, it is the host's record of it when there is one for this period;
	 * else the journal's last change, which is no earlier than it was and is
	 * recorded in its place, so that what moves the journal later (the CLI's
	 * own lines, DevHub's writes on attaching) does not move it.
	 */
	#idleBase(from: number): number {
		const now = this.#clock.now();
		const found = this.#found;
		if (found === undefined) {
			this.#markIdle(from, 0);
			return now;
		}
		const { idle, journalAge } = found.activity;
		if (idle !== undefined && idle.offset >= from)
			return found.at - idle.age * 1000;
		this.#markIdle(from, journalAge + (now - found.at) / 1000);
		return found.at - journalAge * 1000;
	}

	#markIdle(offset: number, agoSeconds: number): void {
		const marking = this.#host
			.markIdle(offset, agoSeconds)
			.catch((error: unknown) => {
				// Stopped meanwhile (the Agent ended, the engine went): nobody reads it.
				if (this.#cancel.isCancelled) return;
				if (!(error instanceof HostLinkFailure)) {
					this.#crash(error);
					return;
				}
				// Said, and then lived with: a DevHub attaching again counts from
				// the journal's last change instead, which is never earlier.
				console.warn(
					`[devhub] a GUI Agent's idle time will count from its journal's last change after a restart of DevHub: ${error.message}`,
				);
			});
		this.#markingIdle.add(marking);
		void marking.finally(() => this.#markingIdle.delete(marking));
	}

	/**
	 * A turn, a request, the person's message on its way, or DevHub at work
	 * for them (an MCP sign-in, a resume after a usage limit): work, not
	 * upkeep.
	 */
	#atWork(): boolean {
		const t = this.#transcript;
		return (
			(t.state.phase === "ready" && t.state.turn !== "none") ||
			t.requests.length > 0 ||
			t.pending.length > 0 ||
			t.sending.length > 0 ||
			t.backgroundTasks.length > 0 ||
			t.mcpSignIn?.phase === "running" ||
			t.limitResume?.kind === "scheduled"
		);
	}

	#idleTimerDisarm(): void {
		this.#idleTimer?.disarm();
		this.#idleTimer = undefined;
	}

	/** A sleeping CLI is started again, and is ready, before anything else is written to it. */
	async #wake(): Promise<void> {
		if (this.#sleep === undefined && this.#waking === undefined) return;
		// The host takes a restart only once the sleeper is in the CLI's place.
		await this.#fell?.promise;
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
		if (this.#sleep === "asleep" && this.#waking === undefined) {
			const { over } = await this.#carryOut(
				this.#adapter.restart(),
				"CLI が再び始まる",
			);
			this.#waking = over.finally(() => {
				this.#waking = undefined;
				// Woken for something that started no turn: idle from now.
				this.#watchIdle();
			});
			this.#waking.catch(() => undefined);
		}
		return { over: this.#waking ?? Promise.resolve() };
	}

	/** Take a held message back: it is never written. */
	removePending(id: PendingId): Promise<void> {
		return this.#serial(async () => {
			this.#held(id);
			await this.#hold(
				this.#transcript.pending.filter((each) => each.id !== id),
			);
		});
	}

	/**
	 * Write a held message now, without waiting for the Agent to be idle: a
	 * running turn takes it in as it goes (the adapter's `send`). Refused
	 * while the CLI cannot take a message at all.
	 */
	async sendPendingNow(id: PendingId): Promise<void> {
		await this.#wake();
		return this.#serial(async () => {
			this.#refuseIfBusy();
			if (this.#held(id).editing) {
				throw new ConversationRefused(
					"そのメッセージは編集中です。先に保存するか取り消してください。",
				);
			}
			const { state } = this.#transcript;
			if (state.phase !== "ready" || state.turn === "rewinding") {
				throw new ConversationRefused(
					"エージェントはまだメッセージを受け取れません。準備ができたら送られます。",
				);
			}
			await this.#writeHeld(id);
		});
	}

	#held(id: PendingId): PendingMessage {
		const found = this.#transcript.pending.find((each) => each.id === id);
		if (found === undefined) {
			throw new ConversationRefused(
				"そのメッセージはもう待っていません。送られたか、取り下げられました。",
			);
		}
		return found;
	}

	/**
	 * Inside the turnstile only: write a held message and let it go, or keep
	 * it held with the reason its write failed, which it shows. That is the
	 * one place a held message's failure is reported. It is kept marked as
	 * being written before the write, and let go only after it
	 * (`heldMessages.ts`): never written twice.
	 */
	async #writeHeld(id: PendingId): Promise<void> {
		const { text, images } = this.#held(id);
		this.#writingHeld = id;
		try {
			await this.#keepHeld(this.#transcript.pending);
			await this.#writePersonMessage(text, images);
		} catch (error: unknown) {
			this.#writingHeld = undefined;
			if (!(error instanceof HostLinkFailure)) throw error;
			await this.#hold(
				this.#transcript.pending.map((each) =>
					each.id === id ? { ...each, failure: error.message } : each,
				),
			);
			return;
		}
		this.#writingHeld = undefined;
		await this.#hold(this.#transcript.pending.filter((each) => each.id !== id));
	}

	#writePersonMessage(
		text: string,
		images: readonly ImageRef[],
	): Promise<void> {
		return this.#write(
			this.#adapter.encode({ kind: "send", text, images, origin: "person" }),
		);
	}

	/**
	 * Inside the turnstile only: the held messages are now `pending`, kept on
	 * disk first and shown after. A change that could not be kept rejects and
	 * is not made.
	 */
	async #hold(pending: readonly PendingMessage[]): Promise<void> {
		await this.#keepHeld(pending);
		this.#apply({ type: "pending", pending });
	}

	/** Keep `pending` as the held messages, unless that is what is kept already. */
	async #keepHeld(pending: readonly PendingMessage[]): Promise<void> {
		const records = heldRecords(pending, this.#writingHeld);
		const kept = JSON.stringify(records);
		if (kept === this.#keptHeld) return;
		await this.#heldKeeping.keep(records);
		this.#keptHeld = kept;
	}

	/**
	 * The journal has been read as far as it was on attaching: what the
	 * transcript says of the Agent is about it now, not a past turn the
	 * replay passes through. Until then no held message is written.
	 */
	#restored(): boolean {
		return this.#attached && this.#offset >= this.#restoringUntil;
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

	/** Nothing running, waiting or being taken back: a message written now starts a turn. */
	#idleNow(): boolean {
		const { state, requests } = this.#transcript;
		return (
			state.phase === "ready" &&
			state.turn === "none" &&
			requests.length === 0 &&
			this.#rewind === undefined &&
			this.#sleep === undefined
		);
	}

	/**
	 * Whether the oldest held message goes on now: it is not waiting for the
	 * person (a failed write, open to change), the journal is read up to now
	 * (`#restored`), none is being written, and the Agent is idle — or asleep,
	 * and not already being woken, which it is woken for.
	 */
	#heldMayGo(): boolean {
		const next = this.#transcript.pending[0];
		if (next === undefined || next.failure !== undefined || next.editing)
			return false;
		if (
			!this.#looping ||
			this.#crashed !== undefined ||
			this.#writingHeld !== undefined ||
			!this.#restored()
		)
			return false;
		if (this.#sleep === "asleep") return this.#waking === undefined;
		return this.#idleNow();
	}

	/**
	 * The one place a held message goes on. Judged again after everything
	 * that decides it (`#heldMayGo`) may have changed — every event folded,
	 * the journal restored, a rewind or sleep given up — never only on the
	 * Agent becoming idle: a change outside the events (a held message taken
	 * back, a rewind's plan that failed) would leave an idle Agent with a
	 * message held behind nothing. At most one is queued; it judges again in
	 * the turnstile, after whatever made it so, and writes the oldest, or
	 * wakes the sleeping CLI for it. A wake that fails is said on the message.
	 */
	#flushHeld(): void {
		if (this.#flushQueued || !this.#heldMayGo()) return;
		this.#flushQueued = true;
		void this.#serial(async () => {
			this.#flushQueued = false;
			if (!this.#heldMayGo()) return;
			const next = this.#transcript.pending[0]!;
			if (this.#sleep !== "asleep") {
				await this.#writeHeld(next.id);
				return;
			}
			try {
				await this.#wakeNow();
			} catch (error: unknown) {
				if (!(error instanceof HostLinkFailure)) throw error;
				await this.#hold(
					this.#transcript.pending.map((each) =>
						each.id === next.id
							? {
									...each,
									failure: `眠っていた CLI を起こせなかったため送れませんでした: ${error.message}`,
								}
							: each,
					),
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
		session: string,
		history: readonly string[],
	): Promise<void> {
		await this.#wake();
		const resumed = await this.#serial(async () => {
			this.#refuseIfBusy();
			const { state, requests } = this.#transcript;
			if (
				state.phase !== "ready" ||
				state.turn !== "none" ||
				requests.length > 0
			) {
				throw new ConversationRefused(
					"エージェントはターンの途中です。止めてから別のセッションに移ってください。",
				);
			}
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
	 */
	async restart(): Promise<void> {
		await this.#fell?.promise;
		let stopped: TurnStop | undefined;
		const restarted = await this.#serial(async () => {
			stopped = turnStop(this.#transcript);
			if (this.#crashed !== undefined) throw this.#crashed;
			if (this.#cancel.isCancelled) {
				const { state } = this.#transcript;
				throw new ConversationStopped(
					state.phase === "broken"
						? `DevHub がこの会話を読むのをやめたため、再び始めた CLI を追えません: ${state.failure.detail}`
						: "DevHub がこの会話を追うのをやめたため、再び始めた CLI を追えません。",
				);
			}
			if (this.#sleep === "asleep" || this.#waking !== undefined)
				return this.#wakeNow();
			this.#refuseIfUnread();
			this.#refuseIfRewinding();
			return this.#carryOut(this.#adapter.restart(), "CLI が再び始まる");
		});
		await restarted.over;
		if (stopped !== undefined) await this.#continueAfterStop(stopped);
	}

	/**
	 * In the turnstile: the turn a failure stopped is gone on with on the
	 * CLI started again (`restart`), if the conversation takes a message
	 * now. A CLI that stopped again at its start (Codex reads its account
	 * first) takes none: its stop stands, said as before.
	 */
	#continueAfterStop(stopped: TurnStop): Promise<void> {
		return this.#serial(async () => {
			const { state } = this.#transcript;
			if (
				this.#crashed !== undefined ||
				this.#cancel.isCancelled ||
				state.phase !== "ready" ||
				state.turn !== "none"
			)
				return;
			await this.#write(
				this.#adapter.encode({
					kind: "send",
					text: resumeAfterStopMessage(stopped.kind),
					images: [],
					origin: "after-stop",
				}),
			);
		});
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
		const settled = new Promise<void>((done, failed) => {
			this.#rewind = {
				begun: false,
				done,
				stopped: (why) =>
					failed(
						new ConversationStopped(
							`${awaited}前に会話が止まりました${why === undefined ? "。" : `: ${why}`}`,
						),
					),
			};
		});
		try {
			if (plan.kind === "write") await this.#write(plan.lines);
			else await this.#host.restart(plan.session, plan.mark);
		} catch (error: unknown) {
			if (error instanceof HostLinkFailure && error.code === "left_running") {
				// The CLI was stopped and the next one is on its way; what is
				// still running of the old one's is said on the Agent.
				this.#leftRunning = leftRunning(error);
				this.#releaseChanged();
				return { over: settled };
			}
			this.#rewind = undefined;
			// Nothing is being taken back after all: what is held may go on.
			this.#flushHeld();
			throw error;
		}
		return { over: settled };
	}

	#refuseRewind(message: EntryId): void {
		if (rewindTargets(this.#transcript).has(message)) return;
		const { state, session, requests, pending } = this.#transcript;
		if (!session.canRewind) {
			throw new ConversationRefused(
				"このエージェントの CLI はターンを取り消せないため、会話を巻き戻せません。",
			);
		}
		if (
			requests.length > 0 ||
			(state.phase === "ready" && state.turn !== "none")
		) {
			throw new ConversationRefused(
				"エージェントはターンの途中です。止めてから巻き戻してください。",
			);
		}
		if (pending.length > 0) {
			throw new ConversationRefused(
				"送信待ちのメッセージがあります。送るか取り除いてから巻き戻してください。",
			);
		}
		throw new ConversationRefused("そのメッセージより前には巻き戻せません。");
	}

	#refuseIfBusy(): void {
		this.#refuseIfBroken();
		this.#refuseIfUnread();
		this.#refuseIfRewinding();
		if (this.#sleep !== undefined) {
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
		const lost = this.#lost;
		// Files gone say so in their own words, and that nothing comes back.
		if (lost !== undefined && !followedAgainByItself(lost))
			throw new ConversationRefused(lost.message);
		throw new ConversationRefused(
			`DevHub はこの会話をまだホストから読めていないため、何も送れません。読み直しは毎回続けます${lost === undefined ? "。" : `: ${lost.message}`}`,
		);
	}

	#refuseIfRewinding(): void {
		if (this.#rewind !== undefined) {
			throw new ConversationRefused(
				"会話を巻き戻しています。終わるまで待ってください。",
			);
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
			this.#take(step);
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
		this.#limits.stop();
		this.#cacheKeeper.stop();
		this.#idleTimerDisarm();
		await this.#following;
		await Promise.all(this.#markingIdle);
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
			rewind?.stopped(undefined);
			this.#fell?.resolve();
		}
	}

	async #followJournal(): Promise<void> {
		try {
			// Queued before this method first awaits, so that no command can be
			// written between reading `in.log` and greeting: it would be in the
			// log and missing from the replay, or the other way round. It counts
			// as done only once it is: a greeting whose write failed is looked
			// for again, in `in.log`, by the next attach.
			if (!this.#attached) {
				await this.#serial(async () => {
					this.#replay = [...(await this.#host.sentLog())];
					this.#answeredUpTo = Math.max(
						-1,
						...this.#replay.map((each) => each.afterOffset),
					);
					if (this.#replay.length === 0)
						await this.#write(this.#adapter.opening());
					else {
						this.#restoringUntil = (await this.#host.journalSize?.()) ?? 0;
						const activity = await this.#host.lastActivity();
						if (activity !== undefined)
							this.#found = { at: this.#clock.now(), activity };
					}
					this.#feedSentUpTo(this.#offset);
					this.#attached = true;
					this.#sayRestoring();
					this.#flushHeld();
				});
				this.#recovered();
			}
			for await (const { line, offset } of this.#host.lines(
				this.#offset,
				this.#cancel,
				() => this.#recovered(),
			)) {
				this.#recovered();
				const replies = await this.#serial(async () => {
					// The sleep mark is DevHub's, not the CLI's: the adapter never sees it.
					const asleep = line === SLEEP_MARK;
					if (asleep || this.#sleep === "asleep")
						this.#sleep = asleep ? "asleep" : undefined;
					// Past what the journal held on attaching, a line is read as
					// the CLI prints it; before, when it was printed is not known.
					const live = this.#attached && offset > this.#restoringUntil;
					const step = asleep
						? SLEPT
						: this.#adapter.received(
								line,
								live ? this.#clock.now() : undefined,
							);
					this.#take(step);
					const wasRestored = this.#restored();
					this.#offset = offset;
					this.#feedSentUpTo(offset);
					// The journal read as far as it was on attaching: idle, if
					// it is, is judged now (`#watchIdle`).
					this.#watchIdle();
					if (asleep) {
						this.#sleptWith = this.#transcript.usage?.promptCache?.expiresAt;
						this.#fell?.resolve();
						this.#idleSince = undefined;
						this.#idleTimerDisarm();
						// A message held while it fell asleep is woken for
						// (`#flushHeld`), once restored.
						this.#readingChanged();
					}
					if (!wasRestored && this.#restored()) {
						this.#sayRestoring();
						this.#flushHeld();
					}
					// A line an earlier DevHub read had its replies written then;
					// they are in `in.log`, and fed back above as sent.
					return offset <= this.#answeredUpTo ? [] : step.replies;
				});
				if (replies.length > 0) await this.#serial(() => this.#write(replies));
				// After the replies, which the sleeper would leave in its pipe.
				this.#sleepIfRestful();
			}
			// The host is over and its journal read to the end; a stream that
			// was let go of (`stop`, a failure) got past nothing.
			if (!this.#cancel.isCancelled) this.#recovered();
		} catch (error: unknown) {
			if (error instanceof HostLinkFailure) {
				this.#lostWith(error);
				return;
			}
			if (
				error instanceof ProtocolMismatch ||
				error instanceof TranscriptInvariantError
			) {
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

	/** A failure DevHub did not expect stops the conversation (see the module's doc). */
	#crash(error: unknown): void {
		this.#cancel.cancel();
		this.#limits.stop();
		this.#cacheKeeper.stop();
		this.#idleTimerDisarm();
		this.#crashed = error instanceof Error ? error : new Error(String(error));
		console.error(
			"[devhub] a GUI Agent's conversation stopped on a failure DevHub did not expect:",
			this.#crashed.stack ?? this.#crashed.message,
		);
	}

	/** Feed back what DevHub wrote after the journal reached `offset`. */
	#feedSentUpTo(offset: number): void {
		while (this.#replay.length > 0 && this.#replay[0]!.afterOffset <= offset) {
			this.#sent(this.#replay.shift()!.line, undefined);
		}
	}

	/** Inside the turnstile only: write, then take each line back as sent. */
	async #write(lines: readonly string[]): Promise<void> {
		for (const line of lines) {
			await this.#host.write(line, this.#offset);
			this.#sent(line, this.#clock.now());
		}
	}

	/** A line DevHub wrote, now (`at`) or read back from `in.log` (no time): counted, then folded. */
	#sent(line: string, at: number | undefined): void {
		this.#written += 1;
		this.#take(this.#adapter.sent(line, at));
	}

	#take(step: AdapterStep): void {
		for (const event of step.events) {
			try {
				this.#apply(event);
			} catch (error: unknown) {
				// The adapter folded this event into its own transcript already,
				// so it fits the conversation as the CLI tells it; what it does
				// not fit is something DevHub added here (a held message, a
				// state of its own). One event that does not fold is skipped —
				// said once per kind — and the conversation goes on.
				if (!(error instanceof TranscriptInvariantError)) throw error;
				if (this.#oddities.has(event.type)) continue;
				this.#oddities.add(event.type);
				console.warn(
					`[devhub] a GUI Agent's conversation skipped a "${event.type}" event that does not fold into its transcript: ${error.message}`,
				);
			}
		}
	}

	#apply(event: ConversationEvent): void {
		// The entries are changed in place: what they were is read first.
		const count = this.#transcript.entries.length;
		const last = this.#transcript.entries.at(-1);
		this.#fold.apply(event);
		const { entries } = this.#transcript;
		this.#silentSince = writtenSilentSince(
			this.#silentSince,
			this.#transcript,
			entries.length !== count || entries.at(-1) !== last,
			this.#clock.now(),
		);
		this.#revision += 1;
		this.#publish(this.#revision, event);
		this.#watchRewind();
		const idle = this.#idleNow();
		if (idle && !this.#idle && this.#compacted === "written")
			this.#compacted = "ended";
		this.#idle = idle;
		this.#flushHeld();
		// What DevHub will do about a usage limit follows from the rest of
		// the conversation, never the other way round.
		if (event.type !== "limit-resume")
			this.#limits.observe(this.#transcript, this.#offset);
		this.#cacheKeeper.observe(this.#transcript);
		// Anything going on again is a new idle period, with its own try.
		if (this.#sleepFailure !== undefined && !this.#restful())
			this.#sleepFailure = undefined;
		this.#watchIdle();
	}

	/** An edit's rewind is over once the turn has been `rewinding` and is not any more. */
	#watchRewind(): void {
		const rewind = this.#rewind;
		if (rewind === undefined) return;
		const { state } = this.#transcript;
		const rewinding = state.phase === "ready" && state.turn === "rewinding";
		if (rewinding) {
			rewind.begun = true;
			return;
		}
		if (!rewind.begun) return;
		this.#rewind = undefined;
		if (state.phase === "broken") {
			rewind.stopped(state.failure.detail);
			return;
		}
		rewind.done();
	}

	/** Runs `work` after everything already queued, and before anything queued later. */
	#serial<T>(work: () => Promise<T>): Promise<T> {
		const next = this.#turnstile.then(work);
		this.#turnstile = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}
}
