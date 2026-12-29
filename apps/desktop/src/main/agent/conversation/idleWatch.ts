/**
 * The keeper of an idle CLI: since when the Agent has been idle, the timer for
 * what is done about it next (`sleepPlan.ts` decides what and when; "Asleep"
 * in `conversation.ts` says why), and doing it: the compaction, and the sleep
 * once that has ended.
 *
 * Idle since is the moment nothing at all went on any more, which DevHub
 * records on the host, by the host's clock, with the journal offset it came
 * at. A DevHub attaching again replays the journal to that offset and counts
 * from the record, so neither a restart of DevHub nor what moved the journal
 * since starts the time again.
 *
 * It asks the conversation how it stands (`IdleState`) whenever that may have
 * changed, and keeps nothing of it but the times.
 */

import { COMPACT_COMMAND } from "../../../model/conversationReadings.js";
import { clamp } from "../../../model/clamp.js";
import {
	atRest,
	clearOf,
	standingOf,
} from "../../../model/conversationStanding.js";
import { type Transcript } from "../../../model/conversation.js";
import { failureText } from "../../../model/failure.js";
import type { Reason } from "../../../model/refusal.js";
import { HostLinkFailure } from "./hostFailure.js";
import type { CliRun } from "./cliRun.js";
import type { LastActivity } from "./hostLink.js";
import { Keeper, type KeeperPorts } from "./keeper.js";
import {
	compactsNow,
	sleepPlan,
	type SleepPlan,
	type SleepSettings,
} from "./sleepPlan.js";
import type { ConversationHost } from "./conversationHost.js";

/**
 * The longest the timer is set for: it is set again until the plan is due by
 * the clock, which counts the time the Mac slept where a timer may not.
 */
const IDLE_RECHECK_MS = 60_000;

/**
 * How the conversation stands, as far as its CLI's idling goes: of the engine's
 * alone, for what the transcript, the CLI and the other keepers say is asked of
 * them (`KeeperPorts.transcript`, `IdlePorts.cli`, `IdlePorts.comesAt`).
 */
export interface IdleState {
	/** The journal, consumed up to here. */
	readonly offset: number;
	/** Nothing at all is going on, and the CLI is up and followed. */
	readonly restful: boolean;
	/** The link to the host is lost: the idle period goes on through it, and only the watcher waits for it. */
	readonly lost: boolean;
	/** The past is still being read again: what it passes through is not now. */
	readonly restoring: boolean;
	/** The CLI is up and no turn runs. */
	readonly idle: boolean;
	/** `ConversationFacts.written`: whether anything was written since. */
	readonly written: number;
	/** The CLI is up, and the conversation follows it. */
	readonly watched: boolean;
}

/** What it is given of the conversation besides what every keeper is. */
export interface IdlePorts {
	readonly settings: () => SleepSettings;
	readonly state: () => IdleState;
	readonly cli: Pick<CliRun, "down" | "stopped">;
	/** When another keeper has something to say by itself next (`Keeper.comesAt`). */
	readonly comesAt: () => number | undefined;
	/** Record on the host that the Agent became idle at `offset`, `agoSeconds` ago. */
	readonly record: ConversationHost["markIdle"];
	/** Whether nothing follows the conversation any more: no answer comes, and a record that failed then is nobody's. */
	readonly unfollowed: () => boolean;
	/** Do `work` after whatever is being done with the conversation, if it is followed then and its CLI is not being replaced. */
	readonly inTurn: (work: () => Promise<void>) => void;
	/** Stop the CLI and what it started: why it runs on, if it does. */
	readonly sleep: () => Promise<Reason | undefined>;
	/** `failure` is another now. */
	readonly told: () => void;
	/** DevHub's own failure. */
	readonly failed: (error: unknown) => void;
}

/** Anything but rest: work, not upkeep. A CLI not there does none. */
function atWork(transcript: Transcript): boolean {
	return clearOf("broken", standingOf(transcript)) && !atRest(transcript);
}

export class IdleWatch extends Keeper {
	protected readonly origin = "auto-compact";
	protected readonly shows = undefined;
	readonly #own: IdlePorts;
	/** Since when nothing at all has gone on, while that holds. */
	#since: number | undefined;
	/**
	 * The journal offset at which this restful period began (the conversation
	 * read up to there when it became restful): the same for the DevHub that
	 * saw it live and for one that replays it, which is how the latter knows
	 * the host's `idle` record is about this period.
	 */
	#from: number | undefined;
	/** The timer, and the plan it fires for. */
	#armed: { readonly plan: SleepPlan; readonly disarm: () => void } | undefined;
	/** The host's `idle` records being written. */
	readonly #recording = new Set<Promise<void>>();
	/** Attaching again: when, and what the host said of how long the Agent had sat. */
	#found: { readonly at: number; readonly activity: LastActivity } | undefined;
	/**
	 * The prompt cache's end (`expiresAt`) the watcher last acted on: it fired
	 * for it, or the CLI fell asleep with it (read at the sleep mark, so a
	 * DevHub attaching again knows too). That end is watched only once
	 * (`sleepPlan`).
	 */
	#spent: number | undefined;

	/** Whether the Agent was idle when last looked at: becoming idle ends the compaction. */
	#idle = false;
	/** The compaction was written, or its turn has ended: then the CLI may sleep. */
	#compacted: "written" | "ended" | undefined;
	/** This idle period's sleep could not be done; it is not tried again until the next. */
	#failure: Reason | undefined;

	constructor(ports: KeeperPorts, own: IdlePorts) {
		super(ports);
		this.#own = own;
	}

	/** Why the idle CLI could not be put to sleep, and runs on. */
	get failure(): Reason | undefined {
		return this.#failure;
	}

	/** The compaction's turn went with the program. */
	override programGone(): void {
		this.#compacted = undefined;
	}

	/** What the timer is set for, if it is. */
	get armed(): SleepPlan | undefined {
		return this.#armed?.plan;
	}

	/** Attaching again, the host said how long the Agent has sat. */
	found(activity: LastActivity): void {
		this.#found = { at: this.ports.clock.now(), activity };
	}

	/** The idle period is over: the CLI is being stopped, or is. */
	over(): void {
		this.#since = undefined;
		this.disarm();
	}

	/** The cache's end `expiresAt` is acted on, and not watched again. */
	spend(expiresAt: number | undefined): void {
		this.#spent = expiresAt;
	}

	disarm(): void {
		this.#armed?.disarm();
		this.#armed = undefined;
	}

	protected halt(): void {
		this.disarm();
	}

	/**
	 * The settings may have changed: judged again now. Without it, a setting
	 * changed while a conversation sat idle would act only at its next event,
	 * which, for an idle one, may be after its cache has gone cold.
	 */
	reconsider(): void {
		this.disarm();
		this.look();
	}

	/** Settles once no record is being written: nothing of it lands in the host's directory afterwards. */
	async recorded(): Promise<void> {
		await Promise.all(this.#recording);
	}

	/**
	 * After every event, every line read and every settings change: the timer
	 * is set for what `sleepPlan` says is next — the cache's end, or the idle
	 * limit after the CLI became restful — or disarmed.
	 */
	look(): void {
		const state = this.#own.state();
		if (state.idle && !this.#idle && this.#compacted === "written")
			this.#compacted = "ended";
		this.#idle = state.idle;
		// Anything going on again is a new idle period, with its own try.
		if (!state.restful) this.#failure = undefined;
		if (state.lost) {
			this.disarm();
			return;
		}
		if (state.restful) this.#from ??= state.offset;
		else {
			this.#since = undefined;
			this.#from = undefined;
			// At work as it was found, or since, or asleep: its idle time is
			// not the host's record. (A protocol's own lines on attaching — a
			// handshake answered, a status asked — are not work.)
			if (
				this.#own.cli.down ||
				(!state.restoring && atWork(this.ports.transcript()))
			)
				this.#found = undefined;
		}
		// Restful between two turns of the past is not idle, and its cache is
		// not this one's to act on. It is judged once the journal is read as
		// far as it was.
		if (state.restoring) {
			this.disarm();
			return;
		}
		if (state.restful) this.#since ??= this.#sinceFrom(this.#from!);
		const plan = this.#plan(state);
		if (plan === undefined) {
			this.disarm();
			return;
		}
		const armed = this.#armed?.plan;
		if (
			armed?.at === plan.at &&
			armed.compact === plan.compact &&
			armed.sleep === plan.sleep
		)
			return;
		this.disarm();
		const { clock } = this.ports;
		const wait = clamp(plan.at - clock.now(), 0, IDLE_RECHECK_MS);
		this.#armed = {
			plan,
			disarm: clock.after(wait, () => {
				this.#armed = undefined;
				if (clock.now() < plan.at) this.look();
				else this.#own.inTurn(() => this.#rest());
			}),
		};
	}

	/** What is done next for the conversation as it stands (`sleepPlan`), if anything. */
	#plan(state: IdleState): SleepPlan | undefined {
		if (!state.watched) return undefined;
		return sleepPlan(this.ports.transcript(), this.#own.settings(), {
			restfulSince: state.restful ? this.#since : undefined,
			spent: this.#spent,
			sleepFailed: this.#failure !== undefined,
			sendAt: this.#own.comesAt(),
		});
	}

	/**
	 * The time has come, judged on the conversation as it is now: a context
	 * worth it is compacted (`/compact`, marked as DevHub's: `auto-compact`)
	 * while the cache is still warm, and the CLI falls asleep once that turn
	 * has ended (`lineOver`); else it falls asleep now. Either way the cache
	 * end it fired for is spent. A compaction whose write fails is let go, and
	 * the CLI put to sleep as without one.
	 */
	async #rest(): Promise<void> {
		const state = this.#own.state();
		const { clock } = this.ports;
		const plan = this.#plan(state);
		if (plan === undefined || plan.at > clock.now()) return this.look();
		if (plan.expiresAt !== undefined) this.spend(plan.expiresAt);
		const rest = () => {
			if (plan.sleep) this.#sleep();
			else this.look();
		};
		if (!compactsNow(plan, clock.now())) return rest();
		// A CLI that has ended meanwhile is not woken for it.
		const still = () => {
			const now = this.#own.state();
			return (
				!this.#own.cli.stopped &&
				now.written === state.written &&
				compactsNow(plan, clock.now())
			);
		};
		this.say({
			due: still,
			take: () => (still() ? { text: COMPACT_COMMAND } : undefined),
		}).then(
			(done) => {
				if (done) this.#compacted = "written";
				else this.look();
			},
			(failure: unknown) => {
				if (failure instanceof HostLinkFailure) rest();
			},
		);
	}

	/**
	 * A line of the CLI's is dealt with, and what it asks for in return is
	 * written: the compaction having ended, the CLI is put to sleep if nothing
	 * at all is going on and sleeping is on (`sleepIdleAfterSeconds`). Else it
	 * stays up, watched with the cache the compaction left.
	 */
	lineOver(): void {
		if (this.#compacted !== "ended") return;
		this.#compacted = undefined;
		if (this.#own.settings().sleepIdleAfterSeconds <= 0) this.look();
		else this.#sleep();
	}

	/** Stop the CLI in its turn, if nothing at all goes on still. */
	#sleep(): void {
		this.#own.inTurn(async () => {
			if (!this.#own.state().restful) return;
			this.over();
			const failure = await this.#own.sleep();
			if (failure === undefined) return;
			this.#failure = failure;
			this.#own.told();
		});
	}

	/**
	 * When the restful period that began at journal offset `from` began, by
	 * this DevHub's clock. Live, it is now, and the host is told so that a
	 * DevHub attaching later counts from it. Attaching again, it is the
	 * host's record of it when there is one for this period; else the
	 * journal's last change, which is no earlier than it was and is recorded
	 * in its place, so that what moves the journal later (the CLI's own
	 * lines, DevHub's writes on attaching) does not move it.
	 */
	#sinceFrom(from: number): number {
		const now = this.ports.clock.now();
		const found = this.#found;
		if (found === undefined) {
			this.#record(from, 0);
			return now;
		}
		const { idle, journalAgeSeconds: journalAge } = found.activity;
		if (idle !== undefined && idle.offset >= from)
			return found.at - idle.ageSeconds * 1000;
		this.#record(from, journalAge + (now - found.at) / 1000);
		return found.at - journalAge * 1000;
	}

	#record(offset: number, agoSeconds: number): void {
		const recording = this.#own
			.record(offset, agoSeconds)
			.catch((error: unknown) => {
				// Stopped meanwhile (the Agent ended, the engine went): nobody reads it.
				if (this.#own.unfollowed()) return;
				if (!(error instanceof HostLinkFailure)) {
					this.#own.failed(error);
					return;
				}
				// Said, and then lived with: a DevHub attaching again counts from
				// the journal's last change instead, which is never earlier.
				console.warn(
					`[devhub] a GUI Agent's idle time will count from its journal's last change after a restart of DevHub: ${failureText(error)}`,
				);
			});
		this.#recording.add(recording);
		void recording.finally(() => this.#recording.delete(recording));
	}
}
