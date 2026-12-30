/**
 * How often each machine is being reconciled, counted where the loop runs.
 * `activityCounters` counts rounds for the process as a whole, which answers
 * nothing once two machines are on different links.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { MachineId } from "../../model/machineId.js";
import { MINUTE_MS } from "../../model/clock.js";
import { RollingTally } from "./rollingTally.js";

export class ReconcileRounds {
	readonly #rounds: RollingTally;

	constructor(clock: () => number = Date.now) {
		this.#rounds = new RollingTally(MINUTE_MS, undefined, clock);
	}

	record(id: MachineId): void {
		this.#rounds.record(id);
	}

	lastMinute(id: MachineId): number {
		return this.#rounds.count(id);
	}
}

export const reconcileRounds = new ReconcileRounds();

/**
 * What made a repository round happen: the minute's clock, git writing `HEAD`
 * under a checkout, the window coming back to the front, or the refresh chord.
 */
export type RepositoryRoundTrigger = "poll" | "head" | "focus" | "manual";

export interface WorkspaceRepositoryRound {
	readonly workspaceId: WorkspaceId;
	readonly lastRepositoryRound: {
		readonly at: string;
		readonly trigger: RepositoryRoundTrigger;
	};
}
