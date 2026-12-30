import { type Transcript } from "../../../model/conversation.js";
import { isMaintenanceTurn } from "../../../model/conversationReadings.js";

/**
 * `ConversationFacts.silentSince`, kept across the conversation's events; the
 * clock is its own.
 */
export class Silence {
	/** Since when what is written is untaken, with nothing new said. */
	#written: number | undefined;
	/** Since when what is held waits with nothing in its way. */
	#held: number | undefined;
	/** The entries as the last events left them. */
	#seen: { readonly count: number; readonly last: unknown } = {
		count: 0,
		last: undefined,
	};

	get since(): number | undefined {
		return this.#written === undefined || this.#held === undefined
			? (this.#written ?? this.#held)
			: Math.min(this.#written, this.#held);
	}

	/**
	 * A message written waits (`Transcript.sending`) while no turn is open (a long
	 * tool call is a turn at work) and no upkeep turn runs, from the last change
	 * of the entries.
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

	held(waits: boolean, now: number): void {
		this.#held = waits ? (this.#held ?? now) : undefined;
	}
}
