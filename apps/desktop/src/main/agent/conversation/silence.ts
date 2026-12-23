import { type Transcript } from "../../../model/conversation.js";
import { isMaintenanceTurn } from "../../../model/conversationReadings.js";

/**
 * Since when words written or held for the Agent have waited though nothing
 * they wait for goes on (`ConversationFacts.silentSince`). Kept across the
 * conversation's events; the clock is its own.
 */
export class Silence {
	/** What is written and untaken, with nothing new said since. */
	#written: number | undefined;
	/** What is held, with nothing in its way. */
	#held: number | undefined;
	/** The entries as the last events left them: whether the next say anything. */
	#seen: { readonly count: number; readonly last: unknown } = {
		count: 0,
		last: undefined,
	};

	/** The earlier of the two; undefined while nothing so waits. */
	get since(): number | undefined {
		return this.#written === undefined || this.#held === undefined
			? (this.#written ?? this.#held)
			: Math.min(this.#written, this.#held);
	}

	/**
	 * Events were folded into `transcript`: a message written waits untaken
	 * (`Transcript.sending`) while no turn is open (`turnOpen`: a long tool
	 * call is a turn at work) and no upkeep turn runs, from the last change of
	 * the entries.
	 */
	folded(transcript: Transcript, now: number): void {
		const { entries, sending, turnOpen } = transcript;
		const seen = { count: entries.length, last: entries.at(-1) };
		const grew =
			seen.count !== this.#seen.count || seen.last !== this.#seen.last;
		this.#seen = seen;
		if (sending.length === 0 || turnOpen || isMaintenanceTurn(transcript))
			this.#written = undefined;
		else if (this.#written === undefined || grew) this.#written = now;
	}

	/** Whether what is held waits now though nothing is in its way. */
	held(waits: boolean, now: number): void {
		this.#held = waits ? (this.#held ?? now) : undefined;
	}
}
