/**
 * Whether what fails now says anything about what was tried
 * (docs/orchestrator.md, "The network away"). While this machine has no
 * network, and just after it is back or woke from a sleep, it does not: a
 * request made before is still ending then. So the Orchestrator tries nothing
 * past this machine while the network is away, counts nothing that fails until
 * it has settled, and tries everything at once when it is back.
 *
 * The network's own state is `online`, the one the runtimes of remote machines
 * read (`SshRuntimeOptions.online`); a sleep is told (`woke`) by the one watch
 * on the machine's wake, as it is to them.
 */

import type { SetTimer } from "./heldTimers.js";

/** How often the network is looked at while it is away. */
export const AWAY_LOOK_MS = 2_000;

/** How long after the network is back what fails is not counted: what was asked before it went ends within it. */
export const SETTLING_MS = 60_000;

export interface NetworkWatchPorts {
	/** Whether this computer has a network now. */
	readonly online: () => boolean;
	readonly now: () => number;
	readonly setTimer: SetTimer;
	/** It went, came back, or the machine woke: read again by the caller, not in this call. */
	readonly changed: () => void;
	readonly log: (line: string) => void;
}

export class NetworkWatch {
	#away = false;
	#backAt: number | undefined;
	#timer: { cancel(): void } | undefined;

	constructor(private readonly ports: NetworkWatchPorts) {}

	/** Whether the network is away, as last looked at. */
	get away(): boolean {
		return this.#away;
	}

	/** When it last came back, or the machine last woke with one; undefined: neither yet. */
	get backAt(): number | undefined {
		return this.#backAt;
	}

	/** Look at the network now, and tell of its going or coming back. */
	look(): void {
		const away = !this.ports.online();
		if (away !== this.#away) {
			this.#away = away;
			this.ports.log(
				`[network] ${away ? "this computer has no network: nothing past it is tried until it is back" : "back: what waited for it is tried now"}`,
			);
			if (!away) this.#backAt = this.ports.now();
			this.ports.changed();
		}
		if (away && this.#timer === undefined)
			this.#timer = this.ports.setTimer(AWAY_LOOK_MS, () => {
				this.#timer = undefined;
				this.look();
			});
	}

	/** The machine woke from a sleep: with a network, as one that is back. */
	woke(): void {
		const was = this.#away;
		this.look();
		if (this.#away || was) return;
		this.ports.log("[network] woke: what waited is tried now");
		this.#backAt = this.ports.now();
		this.ports.changed();
	}

	/**
	 * Whether what fails now is the network's doing, as far as is known: not
	 * counted. It asks the network itself, and leaves what was last looked at
	 * as it is: a pass goes by one reading (`look`) from its start to its end.
	 */
	excuses(): boolean {
		const away = !this.ports.online();
		if (away !== this.#away) this.ports.changed();
		return (
			away ||
			this.#away ||
			(this.#backAt !== undefined &&
				this.ports.now() < this.#backAt + SETTLING_MS)
		);
	}
}
