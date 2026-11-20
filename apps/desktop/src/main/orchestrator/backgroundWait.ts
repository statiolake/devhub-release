/**
 * The orchestrator's side never waits on its own background work
 * (`docs/orchestrator.md`, "No waiting on background work").
 *
 * The router, a delivery's handler (a fork or a scratch session) and the
 * reviewer each run one pass and end it: a pass that started a background
 * shell, a Monitor loop or a background subagent and then sat waiting for
 * it never ends — its task stays 処理中 and the handler slot (saving has
 * one) stays taken. The rule is in the charter and the handlers' messages
 * (`NO_BACKGROUND_WAIT`); this is DevHub holding it.
 *
 * **How waiting is seen**: off the agent status DevHub already derives from
 * the session (`conversationStatus`, `model/conversation.ts`): `background`
 * is a session whose turn has ended — nothing of its own running, no
 * question open — while something it started in the background (a shell, a
 * subagent, a watcher: `Transcript.backgroundTasks`) is still listed. Any
 * CLI's adapter reports it the same way; nothing here knows a plugin. A
 * call the session runs in the foreground (a long build, a foreground
 * `agent wait`) is `working`, and never counts: the data cannot tell a
 * foreground call that waits from one that works, so DevHub leaves both
 * alone.
 *
 * **The ladder**: `BACKGROUND_WAIT_MS` in `background` with no turn in
 * between, and DevHub sends the session one message (`nudgeMessage`): stop
 * the background work now and end the pass, the work goes to an agent.
 * `BACKGROUND_WAIT_MS` after that nudge, still (or again) in `background`,
 * and DevHub ends the pass itself: a handler is closed as if its turn ended
 * (its last message its summary, its slot freed, and the service's ladder —
 * one retry, then the rule-based escalation — when nothing moved); the
 * router or reviewer has its background tasks stopped and its turn
 * interrupted. One nudge per wait: the wait ends only when the session goes
 * `idle` (its background work over) or away.
 *
 * A constant, not a setting: like the other timings of the orchestrator's
 * mechanism (`FAILED_HOLD_MS`, `ACTIVITY_EVERY_MS`), it is DevHub's, not
 * the person's.
 */

/** How long a session may sit waiting on its background work before DevHub acts, each step. */
export const BACKGROUND_WAIT_MS = 60_000;

/** The rule, as the charter and every handler's message carry it. */
export const NO_BACKGROUND_WAIT =
	"**バックグラウンドを待たない**: バックグラウンドの Bash・Monitor・until ループ・sleep やポーリング・バックグラウンドのサブエージェント・エージェントの完了を待って番を止めない。1 分以上かかりそうなことはあなたの側で始めず、エージェントに渡し (devhub --tell agent send)、番を終える。変化があれば DevHub が知らせる。バックグラウンドの作業を始めてしまったら、終える前に止める (TaskStop / kill)。DevHub は 1 分以上バックグラウンドを待っているセッションに止めるよう一度伝え、さらに 1 分待てば番を終わらせる。";

/** DevHub's one message to a session found waiting on its background work. */
export function nudgeMessage(seconds: number): string {
	return `— DevHub より: このセッションは ${String(seconds)} 秒以上、自分のバックグラウンドの作業 (シェル・Monitor・サブエージェントなど) を待っています。いますぐそのバックグラウンドの作業をすべて止め (TaskStop / kill)、この番を終えてください。時間のかかる作業はエージェントに渡します (devhub --tell agent send)。変化があれば DevHub が知らせます。あと ${String(seconds)} 秒待っていれば、DevHub がこの番を終わらせます。`;
}

/** One session on the orchestrator's side, as the watch reads it. */
export interface WatchedSession {
	readonly id: string;
	/** The agent status (`working`, `background`, `idle`, …). */
	readonly status: string;
}

/** What DevHub does to one session now. */
export type BackgroundWaitAction =
	| { readonly kind: "nudge"; readonly id: string; readonly since: number }
	| { readonly kind: "end"; readonly id: string; readonly since: number };

interface Wait {
	/** When it was first seen in `background`, with no turn since. */
	since: number;
	/** When it was nudged; undefined: not yet. */
	nudgedAt: number | undefined;
	/** Ended by DevHub: nothing more is done to it in this wait. */
	ended: boolean;
}

export class BackgroundWaitWatch {
	readonly #waits = new Map<string, Wait>();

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
