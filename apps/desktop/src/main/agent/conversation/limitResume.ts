/**
 * Going on with a GUI Agent's conversation once the usage limit that stopped it
 * has reset (`docs/agent-gui.md`, "Going on after a usage limit"). When the
 * limit resets, and whether it is over, is known here alone.
 *
 * The resume is for one stop, and holds exactly while that stop stands
 * (`limitStop`): nothing else is looked at. Whether the clock or the
 * Orchestrator sends the Agent on is asked whenever it may have changed, not
 * decided for a stop.
 *
 * When the limit is over stays known of a stop, whatever was decided about the
 * turn it stopped, because a loop waits for it (`loopWaits`). What was decided
 * stays also when the program ended (`Transcript.unasked`): where somebody has
 * a word for the Agent and the stop stands still, it is due again.
 *
 * Reading the journal back decides nothing until it is read up to now: a stop
 * on the way is history. A new stop whose reset has already passed is not
 * resumed: it ended while nobody was following, and a message nobody asked for
 * long after is not what the person set this up for.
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

export const PROGRAM_GONE = `エージェントのプログラムが終了しました。${GO_ON_BY_MESSAGE}`;

export interface LimitResumeSettings {
	/** `[agents] resume_after_limit`. */
	readonly enabled: boolean;
	/** `[agents] resume_after_limit_message`. */
	readonly message: string;
}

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

export interface LimitOthers {
	/** The Agent is a member of an open task, and the Orchestrator sends it on. */
	readonly orchestrators: () => boolean;
	/** What the reading says of the stop (`LimitResumer.limit`) changed with the time alone. */
	readonly over: () => void;
}

export interface LimitResumeRecord extends KeptRecord {
	readonly stop: LimitDecision | undefined;
}

/** The stop standing now, as first seen. */
interface SeenStop extends Pick<AgentLimitStop, "entry" | "resetsAt"> {
	/** What `limitReset` said of it, which it is asked with again. */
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

	get limit(): Pick<AgentLimitStop, "resetsAt" | "over"> | undefined {
		const standing = this.#standing;
		if (standing === undefined) return undefined;
		const { resetsAt } = standing;
		return { resetsAt, over: limitOver(resetsAt, this.ports.clock.now()) };
	}

	/** Undefined: neither the limit nor going on after it is in the loop's way. */
	get loopWaits(): LoopLimit | undefined {
		if (this.saying) return { kind: "resume", at: undefined };
		const standing = this.#standing;
		if (standing === undefined) return undefined;
		if (this.#shown?.kind === "scheduled")
			return { kind: "resume", at: this.#shown.at };
		if (this.#shown?.kind === "told") return { kind: "orchestrator" };
		const { resetsAt } = standing;
		if (resetsAt === undefined) return { kind: "word" };
		return limitOver(resetsAt, this.ports.clock.now())
			? undefined
			: { kind: "reset", at: limitOverAt(resetsAt) };
	}

	/** By what was decided of it: its words count from when it was seen. */
	#keptReset(entryId: EntryId): number | undefined {
		if (this.value?.entry !== entryId) return undefined;
		const { at, resetsAt } = this.value;
		return resetsAt ?? (at === undefined ? undefined : at - RESET_MARGIN_MS);
	}

	#watchReset(): void {
		const resetsAt = this.followed ? this.#standing?.resetsAt : undefined;
		const at = resetsAt === undefined ? undefined : limitOverAt(resetsAt);
		if (at === undefined || at <= this.ports.clock.now()) this.#lifts.disarm();
		else if (at !== this.#lifts.at) this.#lifts.arm(at);
	}

	/** The person pressed Cancel, or Dismiss. */
	async cancel(): Promise<void> {
		const standing = this.#standing;
		const entryId = standing?.entry;
		if (standing !== undefined) await this.asked(endOf(standing));
		if (this.#standing?.entry !== entryId) return;
		this.#timer.disarm();
		this.#display(undefined);
	}

	/**
	 * What has its message said once a CLI is back that the limit does not hold
	 * for (`RestartOptions.limitLifted`). Neither the setting nor a Cancel is
	 * asked: both are about waiting for the reset, and who moved the Agent did so
	 * for it to go on.
	 */
	lifted(): (() => void) | undefined {
		const standing = this.#standing;
		if (standing === undefined) return undefined;
		const words = this.#words(standing);
		return () => this.#have(words);
	}

	/**
	 * Where the conversation stands is read before a sleeping CLI is woken for the
	 * message, for that ends the stop (`limitStop`).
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

	#have(words: DueWords): void {
		this.say(words).catch((failure: Error) => {
			console.error(
				"[devhub] the message after a usage limit was not sent:",
				failure.message,
			);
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
		this.ports.show({ kind: "limit-resume", resume });
	}
}
