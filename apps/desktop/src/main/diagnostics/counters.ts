/**
 * What DevHub did, counted where it happens: one `record` where a child process
 * is spawned, one where a loop completes a round. From the outside it cannot be
 * seen: the processes DevHub starts live for milliseconds, so a `ps` that
 * samples at thirty hertz reports an app that is doing nothing while it forks
 * ten times a second.
 *
 * Reading resets nothing. Two readings and the time between them are a rate,
 * and a `read` that reset the counters would make the answer depend on who
 * asked last.
 */
import { byName } from "../../model/nameOrder.js";

export interface CounterReading {
	readonly name: string;
	readonly total: number;
	readonly perMinuteSinceStart: number;
}

export interface CountersReading {
	readonly elapsedMs: number;
	/** Those that have fired at least once, by name. */
	readonly counters: readonly CounterReading[];
}

/**
 * Every name DevHub records: one spelled at its call site is a typo away from
 * being a second counter nobody adds up.
 */
export const COUNTER = {
	/** A child process DevHub started, by program: `process.tmux`, `.git`, `.gh`. */
	process: (program: string): string => `process.${program}`,
	agentReconcileRound: "agent.reconcile.round",
	/** One `list-panes -a`. */
	terminalActivityRound: "terminal.activity.round",
	/** On the Agent socket. */
	tmuxListSessions: "tmux.list-sessions",
	/** The slow round: git status and GitHub. */
	repositoryStatusRound: "repository.status.round",
	/** The fast round: which branch is checked out. */
	repositoryBranchRound: "repository.branch.round",
	repositoryHeadWatch: "repository.head.watch",
	/**
	 * A checkout DevHub could not watch and only polls, whose branch is then a
	 * minute stale on that row and nowhere else.
	 */
	repositoryHeadWatchFailed: "repository.head.watch.failed",
	/**
	 * A command the ssh ControlMaster refused, run on its own connection: the
	 * host's `MaxSessions` is lower than DevHub's own limit, which nothing else
	 * says.
	 */
	sshMuxFallback: "ssh.mux.fallback",
} as const;

export class ActivityCounters {
	readonly #totals = new Map<string, number>();
	readonly #clock: () => number;
	#startedAt: number;

	constructor(clock: () => number = Date.now) {
		this.#clock = clock;
		this.#startedAt = clock();
	}

	record(name: string): void {
		this.#totals.set(name, (this.#totals.get(name) ?? 0) + 1);
	}

	read(): CountersReading {
		// A reading taken in the same millisecond the process started has no rate
		// yet, and says zero rather than infinity.
		const elapsedMs = Math.max(0, this.#clock() - this.#startedAt);
		const minutes = elapsedMs / 60_000;
		const counters = [...this.#totals]
			.map(([name, total]) => ({
				name,
				total,
				perMinuteSinceStart: minutes === 0 ? 0 : total / minutes,
			}))
			.sort((left, right) => byName(left.name, right.name));
		return { elapsedMs, counters };
	}
}

/**
 * The process's one registry. A module-level value rather than something passed
 * down: what records is `spawn` call sites three layers below anything that
 * could hand them a dependency.
 */
export const activityCounters = new ActivityCounters();
