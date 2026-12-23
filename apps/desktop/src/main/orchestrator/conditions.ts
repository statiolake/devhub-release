/**
 * Whether a condition (`model/condition.ts`) is true now, and what brings one
 * found true before the person (`docs/orchestrator.md`, "The principles",
 * "Level"): one table, a row per kind. What reads a kind and what raises it
 * stand in one row, written by the part that has their source (`CliAsks.kinds`,
 * `MemberStops.kinds`, …).
 */

import { readRaised } from "../../model/raised.js";
import type { Agent } from "../../model/agent.js";
import {
	CONDITION_KINDS,
	type Condition,
	type ConditionKind,
	ROW_KINDS,
	type RowKind,
	agentOfMarks,
} from "../../model/condition.js";
import { escalationState, isHeld } from "../../model/escalations.js";
import type { TaskStore } from "./taskStore.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { Members } from "./members.js";

/** How one kind of condition is read, and raised. */
export interface KindReading {
	/**
	 * Whether `condition`, of this kind, is true now. `once`: it says that
	 * something happened, which nothing reads again: what stands for it stands
	 * until somebody handles it.
	 */
	readonly reads:
		| "once"
		| ((condition: Condition, agents: readonly Agent[]) => boolean);
	/** It is read off the open agents' sessions: before those are read (a launch), what stands for it stands. */
	readonly sessions?: true;
	/**
	 * Each one true now put before the person, unless it is already. Absent:
	 * what meets one raises it (an act that failed, a ladder that ran out).
	 */
	readonly raise?: (agents: readonly Agent[]) => void;
}

/** The readings of `KINDS`, as the part that has their source writes them. */
export type KindReadings<KINDS extends ConditionKind = ConditionKind> =
	Readonly<Record<KINDS, KindReading>>;

export interface ConditionsPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "sessionsRead">;
	readonly store: Pick<TaskStore, "escalation" | "openTaskOf" | "rowOf">;
	readonly members: Pick<Members, "memberRunning">;
	/** Every kind the ledger's rows do not say. */
	readonly kinds: KindReadings<Exclude<ConditionKind, RowKind>> &
		KindReadings<"cleanup_leftovers" | "question" | "usage_limit">;
}

export class Conditions {
	readonly #kinds: KindReadings;

	constructor(private readonly ports: ConditionsPorts) {
		const { store } = ports;
		const rowStands = (condition: Condition) =>
			store.rowOf(condition) !== undefined;
		this.#kinds = {
			// A row kept while its source was not read stands.
			...ofRows({ reads: rowStands }),
			// Its row outlives the member's turns, for the ladder to go on from;
			// that nothing moves is untrue while one runs.
			no_progress: {
				reads: (condition, agents) => {
					const task = store.openTaskOf(condition);
					return (
						task !== undefined &&
						!ports.members.memberRunning(task, agents) &&
						rowStands(condition)
					);
				},
			},
			// Off the escalation itself: under the report on it, it is held as a
			// draft (`isHeld`), which has no row.
			screening: {
				reads: ({ marks }) => {
					const id = readRaised(marks, "escalation")?.id;
					const one = id === undefined ? undefined : store.escalation(id);
					return (
						one !== undefined &&
						(escalationState(one) === "screening" || isHeld(one))
					);
				},
			},
			...ports.kinds,
		};
	}

	/** Whether `condition` is true now; undefined: nothing reads it again (`KindReading.reads`, `once`). */
	reads(condition: Condition, agents: readonly Agent[]): boolean | undefined {
		const { reads, sessions } = this.#kinds[condition.kind];
		if (reads === "once") return undefined;
		if (sessions === true && !this.ports.host.sessionsRead()) return true;
		return reads(condition, agents);
	}

	/** Every condition true now that is raised as soon as it is read (`KindReading.raise`), kind by kind. */
	raise(agents: readonly Agent[]): void {
		for (const kind of CONDITION_KINDS) this.#kinds[kind].raise?.(agents);
	}
}

/** The agent of `agents` that `condition`'s marks name. */
export function agentOf(
	condition: Condition,
	agents: readonly Agent[],
): Agent | undefined {
	const id = agentOfMarks(condition.marks);
	return agents.find((one) => one.id === id);
}

/** Every kind of the ledger read by `reading`. */
function ofRows(reading: KindReading): KindReadings<RowKind> {
	const out: Partial<Record<RowKind, KindReading>> = {};
	for (const kind of ROW_KINDS) out[kind] = reading;
	return out as KindReadings<RowKind>;
}
