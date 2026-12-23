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
 * **The ladder**, as a member's (`illegal_wait`): DevHub never stops the
 * work. `BACKGROUND_WAIT_MS` in `background` with no turn in between, and
 * DevHub sends the session one message (`nudgeMessage`): do not wait, end
 * the pass, hand what takes long to an agent — its background work left
 * running. `BACKGROUND_WAIT_MS` after that nudge, still (or again) in
 * `background`, and DevHub files a 困りごと saying how it waits (one per
 * session), so the master sees a wait DevHub may misjudge. A fork, whose
 * turn is over already, is then closed as any fork whose turn is over (its
 * slot freed: a slot held by a wait would hold every delivery); the main
 * leader is left as it is. One nudge per wait: the wait ends only when the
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

/** What DevHub does to one session now. */
export type BackgroundWaitAction =
	| { readonly kind: "nudge"; readonly id: AgentId; readonly since: number }
	| { readonly kind: "end"; readonly id: AgentId; readonly since: number };

interface Wait {
	/** When it was first seen in `background`, with no turn since. */
	since: number;
	/** When it was nudged; undefined: not yet. */
	nudgedAt: number | undefined;
	/** Ended by DevHub: nothing more is done to it in this wait. */
	ended: boolean;
}

export class BackgroundWaitWatch {
	readonly #waits = new Map<AgentId, Wait>();

	constructor(private readonly waitMs: number = BACKGROUND_WAIT_MS) {}

	/**
	 * The sessions as they stand at `now`: what to do to each (at most one
	 * nudge, then at most one end, per wait). A session not listed is gone,
	 * and its wait with it.
	 */
	observe(
		sessions: readonly WatchedSession[],
		now: number,
	): readonly BackgroundWaitAction[] {
		const seen = new Set(sessions.map((one) => one.id));
		for (const id of [...this.#waits.keys()])
			if (!seen.has(id)) this.#waits.delete(id);
		const actions: BackgroundWaitAction[] = [];
		for (const session of sessions) {
			const wait = this.#waits.get(session.id);
			if (session.status !== "background") {
				// At work: before a nudge, the wait starts over; after one, the
				// nudge stands (it is answering it, or ignoring it).
				if (wait === undefined) continue;
				if (session.status === "working" && wait.nudgedAt !== undefined)
					continue;
				this.#waits.delete(session.id);
				continue;
			}
			if (wait === undefined) {
				this.#waits.set(session.id, {
					since: now,
					nudgedAt: undefined,
					ended: false,
				});
				continue;
			}
			if (wait.ended) continue;
			if (wait.nudgedAt === undefined) {
				if (now - wait.since < this.waitMs) continue;
				wait.nudgedAt = now;
				actions.push({ kind: "nudge", id: session.id, since: wait.since });
				continue;
			}
			if (now - wait.nudgedAt < this.waitMs) continue;
			wait.ended = true;
			actions.push({ kind: "end", id: session.id, since: wait.since });
		}
		return actions;
	}

	/** When the next step comes due, if one will. */
	nextAt(): number | undefined {
		const due = [...this.#waits.values()]
			.filter((one) => !one.ended)
			.map((one) => (one.nudgedAt ?? one.since) + this.waitMs);
		return due.length === 0 ? undefined : Math.min(...due);
	}
}
