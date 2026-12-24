/**
 * The orchestrator's side never waits on its own background work
 * (`docs/orchestrator.md`, "Waiting on background work").
 *
 * The router, a delivery's leader turn (a fork) and the
 * reviewer each run one pass and end it: a pass that started a background
 * shell, a Monitor loop or a background subagent and then sat waiting for
 * it never ends — its task stays 処理中 and the leader turn slot (saving has
 * one) stays taken. The rule is in the charter and the leader turns' messages
 * (`NO_BACKGROUND_WAIT`); this is DevHub holding it.
 *
 * **How waiting is seen**: off the agent status DevHub already derives from
 * the session (`conversationStatus`, `model/conversationReadings.ts`): `background`
 * is a session whose turn has ended — nothing of its own running, no
 * question open — while something it started in the background (a shell, a
 * subagent, a watcher: `Transcript.backgroundTasks`) is still listed. Any
 * CLI's adapter reports it the same way; nothing here knows a plugin. A
 * call the session runs in the foreground (a long build, a foreground
 * `agent wait`) is `working`, and never counts: the data cannot tell a
 * foreground call that waits from one that works, so DevHub leaves both
 * alone.
 *
 * **What is done**, as for a member (`Ledger.waitFound`, which keeps that it
 * was told): DevHub never stops the work. `BACKGROUND_WAIT_MS` in
 * `background` with no turn in between, and DevHub sends the session one
 * message (`nudgeMessage`): do not wait, end the pass, hand what takes long
 * to an agent — its background work left running. `BACKGROUND_WAIT_MS` after
 * that, still (or again) in `background`, and DevHub files a 困りごと saying
 * how it waits, so the master sees a wait DevHub may misjudge: one a wait,
 * since a status, unlike a member's transcript, shows nothing new to report
 * after it. A fork, whose turn is over already, is then closed as any fork
 * whose turn is over (its slot freed: a slot held by a wait would hold every
 * delivery); the main leader is left as it is. The wait ends only when the
 * session goes `idle` (its background work over) or away.
 *
 * A constant, not a setting: like the other timings of the orchestrator's
 * mechanism (`FAILED_HOLD_MS`, `ACTIVITY_EVERY_MS`), it is DevHub's, not
 * the person's.
 */

import { timeLength } from "../../model/amounts.js";
import { injected } from "../../model/injectedTexts.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { AgentId } from "../../model/ids.js";

/** How long a session may sit waiting on its background work before DevHub acts, each step. */
export const BACKGROUND_WAIT_MS = 60_000;

/** The rule, as the charter and every handler's message carry it. */
export const NO_BACKGROUND_WAIT = `**バックグラウンドを待たない**: バックグラウンドの Bash・Monitor・sleep やポーリング・サブエージェントの完了を待って番を止めない。${timeLength(BACKGROUND_WAIT_MS)}以上かかることはエージェントに渡し (agent send)、番を終える。変化は DevHub が知らせる。${timeLength(BACKGROUND_WAIT_MS)}以上待っていると DevHub が一度伝え、それでも待てば困りごとにする (作業は止めない)。`;

/** DevHub's one message to a session found waiting on its background work. */
export function nudgeMessage(seconds: number): string {
	return injected("background_wait", { SECONDS: String(seconds) });
}

/** One session on the orchestrator's side, as the watch reads it. */
export interface WatchedSession {
	readonly id: AgentId;
	/** The agent status (`working`, `background`, `idle`, …). */
	readonly status: AgentStatus;
}

/** That a session was told of the wait it is in (`Ledger.waitTold`). */
export interface WaitTold {
	readonly since: number;
	readonly toldAt: number;
	/** The 困りごと on it was filed: nothing more is done in this wait. */
	readonly reported: boolean;
}

/** What DevHub does about one session now. */
export type BackgroundWaitAction =
	| { readonly kind: "found"; readonly id: AgentId; readonly since: number }
	| { readonly kind: "over"; readonly id: AgentId };

export class BackgroundWaitWatch {
	/** The sessions seen in `background` with no turn since, and not told yet: since when. */
	readonly #since = new Map<AgentId, number>();
	/** When each wait of the last look comes to its next step. */
	#moments: readonly number[] = [];

	/**
	 * The sessions as they stand at `now`, `told` of the wait each is in: what
	 * to do about each. A session not listed is gone, and its wait with it.
	 */
	observe(
		sessions: readonly WatchedSession[],
		now: number,
		told: (id: AgentId) => WaitTold | undefined,
	): readonly BackgroundWaitAction[] {
		const seen = new Set(sessions.map((one) => one.id));
		for (const id of [...this.#since.keys()])
			if (!seen.has(id)) this.#since.delete(id);
		const actions: BackgroundWaitAction[] = [];
		const moments: number[] = [];
		for (const { id, status } of sessions) {
			// Not read yet (a launch): nothing is known of its wait.
			if (status === "unknown") continue;
			const was = told(id);
			if (status !== "background") {
				this.#since.delete(id);
				// At work after it was told: it is answering that, or ignoring it.
				if (was !== undefined && status !== "working")
					actions.push({ kind: "over", id });
				continue;
			}
			if (was?.reported === true) continue;
			const since = was?.since ?? this.#since.get(id) ?? now;
			const next = (was?.toldAt ?? since) + BACKGROUND_WAIT_MS;
			if (now >= next) {
				this.#since.delete(id);
				actions.push({ kind: "found", id, since });
				if (was === undefined) moments.push(now + BACKGROUND_WAIT_MS);
				continue;
			}
			if (was === undefined) this.#since.set(id, since);
			moments.push(next);
		}
		this.#moments = moments;
		return actions;
	}

	/** When the next step on each wait comes due. */
	moments(): readonly number[] {
		return this.#moments;
	}
}
