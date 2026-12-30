/**
 * Whether what fails now says anything about what was tried
 * (docs/orchestrator.md, "The network away"): a request made before the network
 * went, or a sleep, is still ending just after it.
 *
 * `online` is the one the runtimes of remote machines read
 * (`SshRuntimeOptions.online`); a sleep is told (`woke`) by the one watch on
 * the machine's wake.
 */

import type { OrchestratorServicePorts } from "./orchestratorService.js";

/** How often the network is looked at while it is away. */
export const AWAY_LOOK_MS = 2_000;

/** How long after the network is back what fails is not counted. */
export const SETTLING_MS = 60_000;

export interface NetworkWatchPorts
	extends Pick<OrchestratorServicePorts, "online" | "now" | "after" | "log"> {
	/** It went, came back, or the machine woke: read again by the caller, not in this call. */
	readonly changed: () => void;
}

export class NetworkWatch {
	#away = false;
	#backAt: number | undefined;
	#timer: (() => void) | undefined;

	constructor(private readonly ports: NetworkWatchPorts) {}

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
			this.#timer = this.ports.after(AWAY_LOOK_MS, () => {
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
