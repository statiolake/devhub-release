/**
 * A send due at a time: what DevHub has to say to an Agent later, by itself
 * (going on after a usage limit, `limitResume.ts`).
 *
 * Its user decides what is said, when it is due and what ends it, and keeps
 * that across a restart of DevHub; here is only when: the clock, and the one
 * timer a due send has. The clock decides, never the timer: one that fires
 * early is set again.
 */

import type { Clock } from "../../../model/clock.js";

/** The timer of one due send. It stands, come due too, until it is disarmed. */
export class DueTimer {
	readonly #clock: Clock;
	readonly #due: () => void;
	#armed: { readonly at: number; readonly off: () => void } | undefined;

	constructor(
		clock: Clock,
		/** The time has come. */
		due: () => void,
	) {
		this.#clock = clock;
		this.#due = due;
	}

	/** When it is due, while it is armed. */
	get at(): number | undefined {
		return this.#armed?.at;
	}

	arm(at: number): void {
		this.disarm();
		this.#armed = {
			at,
			off: this.#clock.after(at - this.#clock.now(), () => {
				if (this.#clock.now() < at) this.arm(at);
				else this.#due();
			}),
		};
	}

	disarm(): void {
		this.#armed?.off();
		this.#armed = undefined;
	}
}
