/**
 * How much slower DevHub's blind polls run while nobody is looking.
 *
 * Some of what DevHub shows can only be learned by asking: tmux pushes
 * nothing when an Agent's session ends (`agentReconciler.ts`) or a pane goes
 * quiet (`terminalActivityLoop.ts`), git nothing when GitHub's view of a
 * branch changes (`repositoryStatus.ts`), GitHub nothing a token may read
 * without asking (`orchestrator/githubFreshness.ts`, `githubItems.ts`'s
 * passes). Those loops ask on a clock, and the clock is a cost that buys
 * nothing while the window is behind another app, hidden, or the machine
 * has nobody at it.
 *
 * **The rule** (`stretchFactor`), one place for every such loop: in front
 * of a person ×1; DevHub not focused ×3; every window hidden or minimised,
 * or the machine idle (`IDLE_SECONDS`, or its screen locked) ×10; and twice
 * that on battery while not in front (in front is ×1 on battery too — what
 * a person is looking at is never made slower).
 *
 * **What it never stretches.** A wait that is not a blind poll: a reaction
 * to something known to have changed — an fs event, an Agent's own event
 * (`AgentReconciler.wake`), REST seeing GitHub move (`GitHubItemSource`'s
 * wake), a deadline, a rate limit's wait. Those keep their own timers;
 * only the loops' "ask again in N" goes through `after`.
 *
 * **Snapping back.** A wait is a base and the moment it was armed; when it
 * is due is decided again whenever the factor moves. So focusing DevHub or
 * coming back to the machine runs at once every poll whose *base* interval
 * has passed since it was armed, and moves the rest to where their base
 * says — never sooner than the base, so a loop is never run faster than
 * its own interval (a rate limit's wait included), and alt-tabbing back
 * and forth is not a round each time.
 */

/** What the person is doing with DevHub and the machine, as last seen. */
export interface Presence {
	/** One of DevHub's windows has the focus. */
	readonly focused: boolean;
	/** At least one of DevHub's windows is on screen (shown, not minimised). */
	readonly visible: boolean;
	/** Nobody has touched the machine for `IDLE_SECONDS`, or it is locked. */
	readonly idle: boolean;
	/** The machine runs on its battery. */
	readonly onBattery: boolean;
}

/** In front of a person, on mains: what a loop's own interval is for. */
export const PRESENT: Presence = {
	focused: true,
	visible: true,
	idle: false,
	onBattery: false,
};

/** How long without input before the machine is idle. */
export const IDLE_SECONDS = 5 * 60;

/** The multiplier on every blind poll's interval for `presence`. */
export function stretchFactor(presence: Presence): number {
	if (presence.focused && !presence.idle) return 1;
	const away = !presence.visible || presence.idle ? 10 : 3;
	return presence.onBattery ? away * 2 : away;
}

/** A wait armed with `PollPace.after`. */
export interface PollWait {
	cancel(): void;
}

/** What a polling loop waits on. */
export interface PollPace {
	/**
	 * Run `run` once, `baseMs` from now times the factor as it stands — and
	 * as it will stand: a factor that moves re-decides when this is due.
	 */
	after(baseMs: number, run: () => void): PollWait;
}

/** A pace that is never stretched: the loops' own intervals (tests, mostly). */
export const STEADY_PACE: PollPace = {
	after(baseMs, run) {
		const timer = setTimeout(run, baseMs);
		// As `SYSTEM_CLOCK`'s: a poll is never what keeps the process alive.
		timer.unref();
		return {
			cancel: () => {
				clearTimeout(timer);
			},
		};
	},
};

/** The clock a cadence runs on (a fake one in tests). */
export interface CadenceClock {
	now(): number;
	setTimeout(run: () => void, ms: number): unknown;
	clearTimeout(timer: unknown): void;
}

const SYSTEM_CLOCK: CadenceClock = {
	now: () => Date.now(),
	setTimeout: (run, ms) => {
		const timer = setTimeout(run, ms);
		// A poll's wait must never be what keeps the process alive.
		timer.unref();
		return timer;
	},
	clearTimeout: (timer) => {
		clearTimeout(timer as ReturnType<typeof setTimeout>);
	},
};

interface Armed {
	readonly baseMs: number;
	readonly armedAt: number;
	readonly run: () => void;
	timer: unknown;
}

/**
 * The one pace every blind poll in main waits on, told the person's
 * presence by `presence.ts`.
 */
export class PollCadence implements PollPace {
	#presence: Presence = PRESENT;
	#factor = 1;
	readonly #waits = new Set<Armed>();
	readonly #listeners = new Set<(factor: number) => void>();

	constructor(private readonly clock: CadenceClock = SYSTEM_CLOCK) {}

	get presence(): Presence {
		return this.#presence;
	}

	get factor(): number {
		return this.#factor;
	}

	/** The person's presence moved: every armed wait is due again by the new factor. */
	set(presence: Partial<Presence>): void {
		const next = { ...this.#presence, ...presence };
		this.#presence = next;
		const factor = stretchFactor(next);
		if (factor === this.#factor) return;
		this.#factor = factor;
		for (const wait of [...this.#waits]) this.#arm(wait);
		for (const listener of this.#listeners) listener(factor);
	}

	/** Be told when the factor moves (`devhub --metrics`, tests). */
	onChange(listener: (factor: number) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	after(baseMs: number, run: () => void): PollWait {
		const wait: Armed = {
			baseMs,
			armedAt: this.clock.now(),
			run,
			timer: undefined,
		};
		this.#waits.add(wait);
		this.#arm(wait);
		return {
			cancel: () => {
				this.#disarm(wait);
			},
		};
	}

	#arm(wait: Armed): void {
		if (wait.timer !== undefined) this.clock.clearTimeout(wait.timer);
		const due = wait.armedAt + wait.baseMs * this.#factor;
		const ms = Math.max(0, due - this.clock.now());
		wait.timer = this.clock.setTimeout(() => {
			if (!this.#waits.has(wait)) return;
			this.#waits.delete(wait);
			wait.timer = undefined;
			wait.run();
		}, ms);
	}

	#disarm(wait: Armed): void {
		if (!this.#waits.delete(wait)) return;
		if (wait.timer !== undefined) this.clock.clearTimeout(wait.timer);
		wait.timer = undefined;
	}
}

/**
 * `run` every `baseMs()` on `pace`, until cancelled: a clock that is
 * stretched with the rest. The interval is read at each arming (a remote
 * runtime's moves with its round trips).
 */
export function paceEvery(
	pace: PollPace,
	baseMs: () => number,
	run: () => void,
): PollWait {
	let wait: PollWait | undefined;
	let stopped = false;
	const arm = (): void => {
		wait = pace.after(baseMs(), () => {
			if (stopped) return;
			arm();
			run();
		});
	};
	arm();
	return {
		cancel: () => {
			stopped = true;
			wait?.cancel();
		},
	};
}
