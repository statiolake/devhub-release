/**
 * How much slower DevHub's blind polls run while nobody is looking
 * (`docs/process-model.md`, "What keeps the idle cost down"): the loops whose
 * news can only be learned by asking. tmux pushes nothing when an Agent's
 * session ends or a pane goes quiet, git nothing when GitHub's view of a branch
 * changes, GitHub nothing a token may read.
 *
 * What a person is looking at is never made slower, on battery either.
 *
 * A wait is a base and the moment it was armed; when it is due is decided again
 * whenever the factor moves. So coming back runs at once every poll whose
 * *base* interval has passed, and moves the rest to where their base says —
 * never sooner than the base, so a loop is never run faster than its own
 * interval (a rate limit's wait included), and alt-tabbing back and forth is
 * not a round each time.
 */

import { Listeners } from "../../model/listeners.js";
import { SYSTEM_CLOCK, type Clock } from "../../model/clock.js";

export interface PersonPresence {
	readonly focused: boolean;
	/** At least one of DevHub's windows is on screen (shown, not minimised). */
	readonly visible: boolean;
	/** Nobody has touched the machine for `IDLE_SECONDS`, or it is locked. */
	readonly idle: boolean;
	readonly onBattery: boolean;
}

/** In front of a person, on mains: what a loop's own interval is for. */
export const PRESENT: PersonPresence = {
	focused: true,
	visible: true,
	idle: false,
	onBattery: false,
};

export const IDLE_SECONDS = 5 * 60;

export function nobodyLooking(presence: PersonPresence): boolean {
	return !presence.visible || presence.idle;
}

export function stretchFactor(presence: PersonPresence): number {
	if (presence.focused && !presence.idle) return 1;
	const away = nobodyLooking(presence) ? 10 : 3;
	return presence.onBattery ? away * 2 : away;
}

/** What a polling loop waits on. `SYSTEM_CLOCK` is one that is never stretched. */
export type PollPace = Pick<Clock, "after">;

interface Armed {
	readonly baseMs: number;
	readonly armedAt: number;
	readonly run: () => void;
	off: (() => void) | undefined;
}

export class PollCadence implements PollPace {
	#presence: PersonPresence = PRESENT;
	#factor = 1;
	readonly #waits = new Set<Armed>();
	readonly #listeners = new Listeners<(factor: number) => void>();

	constructor(private readonly clock: Clock = SYSTEM_CLOCK) {}

	get presence(): PersonPresence {
		return this.#presence;
	}

	get factor(): number {
		return this.#factor;
	}

	set(presence: Partial<PersonPresence>): void {
		const next = { ...this.#presence, ...presence };
		this.#presence = next;
		const factor = stretchFactor(next);
		if (factor === this.#factor) return;
		this.#factor = factor;
		for (const wait of [...this.#waits]) this.#arm(wait);
		this.#listeners.tell(factor);
	}

	onChange(listener: (factor: number) => void): () => void {
		return this.#listeners.add(listener);
	}

	after(baseMs: number, run: () => void): () => void {
		const wait: Armed = {
			baseMs,
			armedAt: this.clock.now(),
			run,
			off: undefined,
		};
		this.#waits.add(wait);
		this.#arm(wait);
		return () => {
			this.#disarm(wait);
		};
	}

	#arm(wait: Armed): void {
		wait.off?.();
		const due = wait.armedAt + wait.baseMs * this.#factor;
		const ms = Math.max(0, due - this.clock.now());
		wait.off = this.clock.after(ms, () => {
			if (!this.#waits.has(wait)) return;
			this.#waits.delete(wait);
			wait.off = undefined;
			wait.run();
		});
	}

	#disarm(wait: Armed): void {
		if (!this.#waits.delete(wait)) return;
		wait.off?.();
		wait.off = undefined;
	}
}

/**
 * The interval is read at each arming (a remote runtime's moves with its round
 * trips).
 */
export function paceEvery(
	pace: PollPace,
	baseMs: () => number,
	run: () => void,
): () => void {
	let disarm: (() => void) | undefined;
	let stopped = false;
	const arm = (): void => {
		disarm = pace.after(baseMs(), () => {
			if (stopped) return;
			arm();
			run();
		});
	};
	arm();
	return () => {
		stopped = true;
		disarm?.();
	};
}
