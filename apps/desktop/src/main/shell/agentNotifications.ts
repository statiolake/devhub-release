/**
 * "Your turn" — tell the person when an Agent has finished or needs them.
 *
 * Watches the model for an Agent that was working and has settled into
 * idle (its turn is over) or waiting (permission or input), and says so once.
 * The Dock badge (`windowAttention.ts`) is the standing signal; this is the
 * event: a notification and a sound.
 *
 * Rules, all here and all testable without Electron:
 * - Only at work -> idle/waiting fires. At work is `working` or `background`
 *   (`agentAtWork`): "Finished" waits until the background shells, tasks and
 *   subagents are done too and the Agent is `idle` (`agentTurnDone`) — the
 *   rule the orchestrator's invariant goes by. The first sight of an Agent, a restored
 *   Agent, and a resumed conversation replaying its history never do: an Agent
 *   must have been observed working by this run first.
 * - That wait has a bound: what never ends by itself (a dev server) would hold
 *   "Finished" back, and the CLI awake (docs/agent-gui.md, "Asleep when
 *   idle"), for good with nobody told. `background` for a whole
 *   `WAIT_CHECK_MS`, as long as a member's is let stand before it is looked
 *   at, is said once for that turn, with what is left: what runs, or what
 *   ended and the Agent has not been told of (`runningTaskWords`). "Finished"
 *   still follows once nothing is.
 * - A turn that did not end but was cut, its program gone in the middle of it
 *   (`conversation.ts`, "Asleep"), is said as that, never as finished.
 * - Debounced: the new status must hold for `NOTIFICATION_DEBOUNCE_MS`. A status that flaps
 *   idle for a moment between tool calls cancels itself.
 * - Not when the person is already looking (`AppModel.isAgentVisible`, by
 *   which it is not unread either).
 * - A maintenance turn (`isMaintenanceTurn`: a `/compact`, DevHub's keep-warm
 *   one or the person's) is not work: the Agent is read at the status it had
 *   before it (`workStatus`), so it neither arms nor ends anything. So is
 *   a group turn (`isGroupTurn`): it is read in the group's tab
 *   (`docs/group-chat.md`).
 * - Not for the orchestrator's own (`orchestratorOwns`: the orchestrator,
 *   its forks and leader turns, the agents it manages): their turns end all
 *   the time and are its to watch. What reaches the person from them is an
 *   escalation, and that is notified instead (`escalationNotifications.ts`).
 */

import { turnCut } from "../../model/agentReading.js";
import { CUT_SENTENCE } from "../../model/stoppedAgent.js";
import type { DirectOf } from "../../model/drawnOrder.js";
import { lineTo } from "../../model/cutText.js";
import type { Clock } from "../../model/clock.js";
import { orchestratorOwns } from "../../model/sidebarOrder.js";
import type { AppModel } from "../../model/appModel.js";
import {
	agentStatusWord,
	type AgentStatus,
	agentAtWork,
	agentTurnDone,
} from "../../model/agentStatus.js";
import type { AgentId } from "../../model/ids.js";
import { drawnStatus } from "../../model/drawnAgent.js";
import { WAIT_CHECK_MS } from "../../model/waitVerdict.js";

export const NOTIFICATION_DEBOUNCE_MS = 1500;

export type NotifyKind = "finished" | "waiting" | "background" | "cut";

/** What the person is told in a notification of the system's. */
export interface NotificationWords {
	readonly title: string;
	readonly body: string;
}

export interface AgentNotification extends NotificationWords {
	readonly agentId: AgentId;
	readonly kind: NotifyKind;
}

export interface NotifierHost {
	model(): AppModel;
	readonly directOf: DirectOf;
	/** The person is told, where the settings have them told. */
	notify(notification: AgentNotification): void;
	readonly clock: Pick<Clock, "after">;
}

/** A short single-line excerpt, or nothing. */
export function snippet(text: string | undefined, max = 100): string {
	return lineTo(text ?? "", max);
}

/** What the notification says; `extra`: what the Agent did last, or what is left (`conversationActivity`). */
function words(kind: NotifyKind, extra: string): string {
	if (kind === "background")
		return `ターンは終わりましたが、バックグラウンドの作業が片づいていません${extra ? `: ${extra}` : ""}。片づくまで、完了の通知は出ず、スリープもしません。動いているものは、会話の入力欄の下の一覧から止められます。`;
	if (kind === "cut") return CUT_SENTENCE;
	const what = kind === "finished" ? "完了" : agentStatusWord("waiting");
	return extra ? `${what}: ${extra}` : what;
}

interface Tracked {
	armed: boolean;
	/**
	 * The status it was last read at: what it goes on being while a turn the
	 * group started runs, which is none of its own.
	 */
	status: AgentStatus | undefined;
	/** Calls its timer off, while one runs. */
	off: (() => void) | undefined;
	pending: NotifyKind | undefined;
	/** What its last turn left running was said: not again until it takes another. */
	toldBackground: boolean;
}

export class AgentNotifier {
	private readonly agents = new Map<AgentId, Tracked>();

	constructor(private readonly host: NotifierHost) {}

	/** The model moved. */
	observe(): void {
		const model = this.host.model();
		const seen = new Set<AgentId>();
		for (const workspace of model.rows) {
			for (const agent of workspace.agents) {
				seen.add(agent.id);
				let tracked = this.agents.get(agent.id);
				if (
					orchestratorOwns(model, workspace, {
						managed: agent.managed,
						direct: this.host.directOf(agent.id),
					})
				) {
					// Forgotten, not paused: put back in the person's hands,
					// it is seen afresh, and its first turn there arms it.
					if (tracked) this.cancel(tracked);
					this.agents.delete(agent.id);
					continue;
				}
				if (!tracked) {
					tracked = {
						armed: false,
						status: undefined,
						off: undefined,
						pending: undefined,
						toldBackground: false,
					};
					this.agents.set(agent.id, tracked);
				}
				const status =
					agent.turnFor === "group"
						? (tracked.status ?? "idle")
						: drawnStatus(
								{ status: agent.workStatus },
								model.childrenOf(agent.id),
							);
				tracked.status = status;
				this.step(tracked, agent.id, status);
			}
		}
		for (const [id, tracked] of this.agents) {
			if (seen.has(id)) continue;
			this.cancel(tracked);
			this.agents.delete(id);
		}
	}

	private step(tracked: Tracked, id: AgentId, status: AgentStatus): void {
		if (agentAtWork(status)) {
			tracked.armed = true;
			if (status !== "background") tracked.toldBackground = false;
			else if (!tracked.toldBackground) {
				this.after(tracked, id, "background", WAIT_CHECK_MS);
				return;
			}
			this.cancel(tracked);
			return;
		}
		if (agentTurnDone(status) || status === "waiting") {
			if (!tracked.armed) return;
			this.after(
				tracked,
				id,
				agentTurnDone(status) ? "finished" : "waiting",
				NOTIFICATION_DEBOUNCE_MS,
			);
			return;
		}
		// unknown / error: neither a finish nor a new start.
		this.cancel(tracked);
		if (status === "error") tracked.armed = false;
	}

	/** Say `kind` once it has held for `ms`: counted from its first reading. */
	private after(
		tracked: Tracked,
		id: AgentId,
		kind: NotifyKind,
		ms: number,
	): void {
		if (tracked.pending === kind) return;
		this.cancel(tracked);
		tracked.pending = kind;
		tracked.off = this.host.clock.after(ms, () => {
			tracked.off = undefined;
			tracked.pending = undefined;
			this.fire(tracked, id, kind);
		});
	}

	private cancel(tracked: Tracked): void {
		tracked.off?.();
		tracked.off = undefined;
		tracked.pending = undefined;
	}

	private fire(tracked: Tracked, id: AgentId, kind: NotifyKind): void {
		// What works in the background is still to finish: that is said too.
		if (kind === "background") tracked.toldBackground = true;
		else tracked.armed = false;
		const model = this.host.model();
		const agent = model.agent(id);
		if (agent === undefined || model.isAgentVisible(id)) return;
		const said = turnCut(agent.reading) ? "cut" : kind;
		this.host.notify({
			agentId: id,
			kind: said,
			title: `${agent.name} — ${model.workspaceLabel(agent.workspaceId)}`,
			body: words(said, snippet(agent.reading.activity)),
		});
	}

	dispose(): void {
		for (const tracked of this.agents.values()) this.cancel(tracked);
		this.agents.clear();
	}
}
