/**
 * Going on with a GUI Agent's conversation once the usage limit that stopped
 * it has reset.
 *
 * A turn a usage limit stopped ends with the limit on its `turn-end` entry
 * (the adapter reads its CLI's own signals for it), and while that end is
 * the last thing in the conversation the conversation stands stopped at the
 * limit (`limitStop`). DevHub then writes a fixed message for the person
 * (`[agents] resume_after_limit_message`) through the conversation's one
 * send, once the limit is over (`limitOverAt`) — never sooner than
 * `SOONEST_MS` after it was set to — and says so meanwhile as one line at
 * the end of the conversation (`Transcript.limitResume`). When the window
 * resets, and whether it is over, is known here alone (`limitResetAt`: the
 * CLI's own signal, else a window used up, else the words the turn failed
 * with), and is what the conversation's reading says of the stop (`limit`) to
 * the accounts, the billing and the Orchestrator, once more when it is over.
 *
 * # One rule ends it
 *
 * The resume is for one stop, and it holds exactly while that stop stands.
 * Whatever moves the conversation on ends it: the person's words, a turn the
 * Agent starts on its own, a restart of its CLI, a rewind, another session —
 * each of them leaves the stop no longer standing, and that is the only
 * thing looked at. So is the person pressing Cancel, and the Agent going
 * away (its conversation stops, and its record goes with it).
 *
 * # Who says when
 *
 * The clock, at the reset. Or somebody who has more to weigh than that: a
 * member of an open task goes on when the Orchestrator has a place for it
 * (`LimitOthers.orchestrators`), by a held message like any other, which ends
 * the stop as such. That is asked whenever it may have changed, not decided for
 * a stop: once its task is closed, the stop is the clock's as any other. An
 * Agent moved to what the limit is not of goes on at once, whichever it was
 * (`lifted`).
 *
 * # What else waits for the limit
 *
 * A loop does (`loopWaits`): for the reset, and, where the stopped turn is to be
 * gone on with, for that first. Turned off or cancelled, the resume is nobody's to
 * wait for, and the loop goes on once the limit is over; so when that is stays
 * known of a stop, whatever was decided about the turn it stopped.
 *
 * # The program that ran the Agent ended
 *
 * Nothing goes on by itself then (`Transcript.unasked`), this no more than
 * what is held: its time is not waited for, and the line says so and how to
 * go on. What was decided stays: where somebody has a word for the Agent and
 * the stop stands still, it is due again.
 *
 * # Across a restart of DevHub
 *
 * What was decided about a stop is a line of DevHub's own in the journal
 * (`LimitResumeRecord`, `ownLines.ts`), after the stop it is about: when its
 * resume is due, or when it resets while the clock sends nobody on, and
 * whether it is over (sent, cancelled, failed). Reading the
 * journal back decides nothing until it is read up to now: a stop on the way
 * is history, and the one that stands at its end is gone on with as was
 * decided (a time that passed while DevHub was down is `SOONEST_MS` after it
 * is seen), or is new. A new stop whose reset has already passed is not
 * resumed: it ended while nobody was following, and a message nobody asked
 * for long after is not what the person set this up for.
 */

import { sameJson } from "../../../model/jsonValue.js";
import {
	limitOver,
	limitOverAt,
	limitReset,
	limitResetAt,
	limitStop,
	RESET_MARGIN_MS,
} from "../../../model/conversationReadings.js";
import {
	type EntryId,
	type LimitResume,
	type Transcript,
	isTold,
} from "../../../model/conversation.js";
import type { LoopLimit } from "../../../model/agentLoop.js";
import type { AgentLimitStop } from "../../../model/agentReading.js";
import { DueTimer } from "./dueSend.js";
import { goalMarker, type GoalMark } from "./goalKeeper.js";
import type { WrittenWords } from "./heldQueue.js";
import { sendFailureShown } from "./hostFailure.js";
import {
	RecordKeeper,
	type KeeperPorts,
	type KeptRecord,
	type DueWords,
} from "./keeper.js";
import type { OwnLine } from "./ownLines.js";

const GO_ON_BY_MESSAGE = "続けるにはメッセージを送ってください";

/** The soonest a resume is written after it was set: time to see it, and to cancel it. */
export const SOONEST_MS = 30_000;

/** Why it is not gone on with after its program ended, and what to do. */
export const PROGRAM_GONE = `エージェントのプログラムが終了しました。${GO_ON_BY_MESSAGE}`;

export interface LimitResumeSettings {
	/** `[agents] resume_after_limit`. */
	readonly enabled: boolean;
	/** `[agents] resume_after_limit_message`: what is written for the person. */
	readonly message: string;
}

/** What DevHub decided about a usage-limit stop of the Agent's. */
export interface LimitDecision {
	/** The stop's `turn-end` entry. */
	readonly entry: EntryId;
	/** When the message is due, in epoch ms. */
	readonly at?: number;
	/** When the limit resets, while no message is due: its words do not say it to the next DevHub. */
	readonly resetsAt?: number;
	/** The resume is over. So is one with none of the three. */
	readonly ended?: true;
}

/** What the rest of DevHub has to do with a stop. */
export interface LimitOthers {
	/** The Agent is a member of an open task, and the Orchestrator sends it on. */
	readonly orchestrators: () => boolean;
	/** What the reading says of the stop (`LimitResumer.limit`) changed with the time alone. */
	readonly over: () => void;
}

/** The decision as the journal keeps it (`RecordKeeper`). */
export interface LimitResumeRecord extends KeptRecord {
	readonly stop: LimitDecision | undefined;
}

/**
 * The stop standing now, as first seen. `resetsAt`: as the CLI reports it
 * (`reported`), else by the words it failed with (`limitResetAt`), else as was
 * kept of it.
 */
interface SeenStop extends Pick<AgentLimitStop, "entry" | "resetsAt"> {
	/** When it resets, as the CLI reports it (`limitReset`): kept, for the window that says so says another once it has reset. */
	readonly reported: number | undefined;
	/**
	 * When it came to stand, for one DevHub saw happen: what its words count
	 * from ("in 2 hours", "at 5 AM"). None for one read back from the journal,
	 * which says nothing of when it was.
	 */
	readonly seen: number | undefined;
}

/**
 * `text`, while the conversation stands at the turn's end it stands at now:
 * nobody has spoken since. Refused by the CLI for a turn of its own, which is
 * over then, they are still to be said while nobody has spoken; refused for
 * good, the refusal's notice is the conversation's last word.
 */
export function wordsWhileStopped(
	transcript: () => Transcript,
	text: string,
	/** The line to keep with them, asked for as they are written. */
	own?: () => OwnLine,
): DueWords {
	const { id } = goalMarker(transcript());
	const spoken = () => transcript().entries.filter(isTold).at(-1)?.id;
	const last = spoken();
	const due = () => goalMarker(transcript()).id === id;
	const said = (): WrittenWords => ({
		text,
		...(own === undefined ? {} : { own: own() }),
		refusal: {
			again: () => spoken() === last,
			stands: (why) =>
				console.error(
					"[devhub] the words that go on with a stopped turn were not sent:",
					why,
				),
		},
	});
	return { due, take: () => (due() ? said() : undefined) };
}

/** That going on after `stop` is over, with when its limit resets, if anything says. */
const endOf = ({ entry, resetsAt }: SeenStop): LimitDecision => ({
	entry,
	...(resetsAt === undefined ? {} : { resetsAt }),
	ended: true,
});

export class LimitResumer extends RecordKeeper<LimitDecision> {
	protected readonly origin = "after-limit";
	protected readonly shows = "limit-resume";
	readonly #timer: DueTimer;
	/** Armed until the limit it stands stopped at is over, whoever sends it on, or nobody. */
	readonly #lifts: DueTimer;
	#standing: SeenStop | undefined;
	#shown: LimitResume | undefined;
	/** Where the conversation stood (`goalMarker`) as its words failed: said while it stands there. */
	#failedAt: GoalMark | undefined;

	constructor(
		ports: KeeperPorts,
		private readonly settings: () => LimitResumeSettings,
		private readonly others: LimitOthers,
	) {
		super(ports);
		this.#timer = new DueTimer(ports.clock, () => this.#send());
		this.#lifts = new DueTimer(ports.clock, () => {
			this.#lifts.disarm();
			others.over();
		});
	}

	/** Its message is to come, at its time. */
	override get busy(): boolean {
		return this.#shown?.kind === "scheduled";
	}

	override get comesAt(): number | undefined {
		return this.#timer.at;
	}

	protected line(n: number, stop: LimitDecision | undefined): OwnLine {
		return { type: "devhub_limit", record: { n, stop } };
	}

	/** What is shown is of the stop that stands and its time (`look`), not of the record alone. */
	protected draw(): void {}

	/** A record of the journal's, as it is read. */
	restore({ n, stop }: LimitResumeRecord): void {
		this.read(n, stop);
	}

	look(): void {
		const transcript = this.ports.transcript();
		const stop = limitStop(transcript);
		const previous = this.#standing;
		const standing = (
			seen: number | undefined,
			known?: number,
		): SeenStop | undefined => {
			if (stop === undefined) return undefined;
			const windows = transcript.usage?.rateLimits;
			const reported = limitReset(stop, windows, seen, known);
			return {
				entry: stop.entry,
				reported,
				resetsAt:
					limitResetAt({ ...stop, resetsAt: reported }, [], seen) ??
					this.#keptReset(stop.entry),
				seen,
			};
		};
		if (stop !== undefined && stop.entry === previous?.entry) {
			const now = standing(previous.seen, previous.reported)!;
			this.#standing = now;
			// The CLI's own report, come after the end, is better than what it
			// was timed by.
			if (
				this.#timer.at !== undefined &&
				now.reported !== undefined &&
				now.reported !== previous.reported
			) {
				this.#timer.disarm();
				this.#schedule(now, now.reported);
			}
		} else {
			// The stop that stood is over, and so is anything about it.
			if (this.#timer.at !== undefined) this.#over();
			// Words that failed after a restart, which ends the stop, failed still.
			if (
				this.#shown?.kind !== "failed" ||
				goalMarker(transcript).id !== this.#failedAt
			)
				this.#display(undefined);
			this.#standing = standing(
				transcript.restoring ? undefined : this.ports.clock.now(),
			);
		}
		if (!transcript.restoring) this.#decide();
		this.#watchReset();
	}

	/** The limit it stands stopped at: when it resets, if anything says, and whether it is over now. */
	get limit(): Pick<AgentLimitStop, "resetsAt" | "over"> | undefined {
		const standing = this.#standing;
		if (standing === undefined) return undefined;
		const { resetsAt } = standing;
		return { resetsAt, over: limitOver(resetsAt, this.ports.clock.now()) };
	}

	/** What a loop that is due waits for at the limit; undefined: neither it nor going on after it is in the way. */
	get loopWaits(): LoopLimit | undefined {
		if (this.saying) return { for: "resume", at: undefined };
		const standing = this.#standing;
		if (standing === undefined) return undefined;
		if (this.#shown?.kind === "scheduled")
			return { for: "resume", at: this.#shown.at };
		if (this.#shown?.kind === "told") return { for: "orchestrator" };
		const { resetsAt } = standing;
		if (resetsAt === undefined) return { for: "word" };
		return limitOver(resetsAt, this.ports.clock.now())
			? undefined
			: { for: "reset", at: limitOverAt(resetsAt) };
	}

	/** When `entry`'s limit resets, by what was decided of it: its words count from when it was seen. */
	#keptReset(entry: EntryId): number | undefined {
		if (this.value?.entry !== entry) return undefined;
		const { at, resetsAt } = this.value;
		return resetsAt ?? (at === undefined ? undefined : at - RESET_MARGIN_MS);
	}

	#watchReset(): void {
		const resetsAt = this.followed ? this.#standing?.resetsAt : undefined;
		const at = resetsAt === undefined ? undefined : limitOverAt(resetsAt);
		if (at === undefined || at <= this.ports.clock.now()) this.#lifts.disarm();
		else if (at !== this.#lifts.at) this.#lifts.arm(at);
	}

	/**
	 * The person pressed Cancel (or Dismiss): nothing is written for this stop,
	 * now or after a restart. It goes on as it was when that cannot be kept.
	 */
	async cancel(): Promise<void> {
		const standing = this.#standing;
		const entry = standing?.entry;
		if (standing !== undefined) await this.asked(endOf(standing));
		if (this.#standing?.entry !== entry) return;
		this.#timer.disarm();
		this.#display(undefined);
	}

	/**
	 * The limit it stands stopped at is not that of what its CLI is started
	 * again on (`AgentConversation.restart`): what has its message said once
	 * the CLI is back, if it stands at one. Neither the setting nor a Cancel is
	 * asked: both are about waiting for the reset, and who moved the Agent did
	 * so for it to go on.
	 */
	lifted(): (() => void) | undefined {
		const standing = this.#standing;
		if (standing === undefined) return undefined;
		const words = this.#words(standing);
		return () => this.#have(words);
	}

	/**
	 * The message is due: written when its turn comes, while the conversation
	 * stands stopped there, or never, turned off in Settings meanwhile. Where
	 * it stands is read before a sleeping CLI is woken for it, for that ends
	 * the stop (`limitStop`). One that could not be written is said where the
	 * resume was; nothing retries it.
	 */
	#send(): void {
		const standing = this.#standing;
		this.#timer.disarm();
		if (standing !== undefined && this.#decided(standing)?.at !== undefined) {
			// On their way before the time is shown no more: a loop goes after them.
			if (this.settings().enabled) this.#have(this.#words(standing));
			else this.#over();
		}
		this.#display(undefined);
	}

	/** Have its words said; why they were not is said where the resume was. */
	#have(words: DueWords): void {
		this.say(words).catch((failure: Error) => {
			console.error(
				"[devhub] the message after a usage limit was not sent:",
				failure.message,
			);
			// Not due any more: the conversation moved on without them.
			if (!words.due()) return;
			this.#over();
			this.#failedAt = goalMarker(this.ports.transcript()).id;
			this.#display({
				kind: "failed",
				failure: sendFailureShown(failure),
			});
		});
	}

	#words(standing: SeenStop): DueWords {
		return wordsWhileStopped(
			this.ports.transcript,
			this.settings().message,
			// That it is over is kept with the message itself.
			() => this.become(endOf(standing)),
		);
	}

	/** What was decided about the stop that stands. */
	#decided({ entry }: SeenStop): LimitDecision | undefined {
		return this.value?.entry === entry ? this.value : undefined;
	}

	protected halt(): void {
		this.#timer.disarm();
		this.#lifts.disarm();
	}

	#decide(): void {
		const standing = this.#standing;
		if (standing === undefined || this.#shown?.kind === "failed") return;
		const decided = this.#decided(standing);
		const ended =
			decided !== undefined &&
			(decided.ended === true ||
				(decided.at === undefined && decided.resetsAt === undefined));
		// Kept while the clock sends nobody on.
		const keepReset = () => {
			if (!ended && resetsAt !== undefined && decided?.resetsAt !== resetsAt)
				this.decide({ entry, resetsAt });
		};
		const { entry, resetsAt } = standing;
		// Its words are on their way already, as the clock had them said.
		if (this.others.orchestrators() && resetsAt !== undefined && !this.saying) {
			this.#timer.disarm();
			keepReset();
			this.#display({ kind: "told" });
			return;
		}
		if (this.#shown?.kind === "told") this.#display(undefined);
		if (this.ports.transcript().unasked) {
			this.#timer.disarm();
			this.#display({ kind: "unscheduled", reason: PROGRAM_GONE });
			return;
		}
		if (this.saying) return;
		if (this.#timer.at !== undefined) return this.#tell(this.#timer.at);
		if (decided?.at !== undefined) return this.#arm(decided.at);
		if (ended) return;
		if (!this.settings().enabled) {
			keepReset();
			return this.#display(undefined);
		}
		if (resetsAt === undefined) {
			this.#display({
				kind: "unscheduled",
				reason: `CLI がリセット時刻を知らせていません。${GO_ON_BY_MESSAGE}`,
			});
			return;
		}
		if (limitOver(resetsAt, this.ports.clock.now())) {
			this.#display({
				kind: "unscheduled",
				reason: `DevHub が読んだときには、もうリセットされていました。${GO_ON_BY_MESSAGE}`,
			});
			return;
		}
		this.#schedule(standing, resetsAt);
	}

	#schedule(standing: SeenStop, resetsAt: number): void {
		const at = limitOverAt(resetsAt);
		this.decide({ entry: standing.entry, at });
		this.#arm(at);
	}

	#arm(due: number): void {
		if (!this.followed) return;
		const at = Math.max(due, this.ports.clock.now() + SOONEST_MS);
		this.#timer.arm(at);
		this.#tell(at);
	}

	/** What is due at `at`: nothing is, while Settings has it off (`#send`). */
	#tell(at: number): void {
		this.#display(
			this.settings().enabled ? { kind: "scheduled", at } : undefined,
		);
	}

	#over(): void {
		this.#timer.disarm();
		if (this.#standing !== undefined) this.decide(endOf(this.#standing));
	}

	#display(resume: LimitResume | undefined): void {
		if (sameJson(resume, this.#shown)) return;
		this.#shown = resume;
		this.ports.show({ type: "limit-resume", resume });
	}
}
