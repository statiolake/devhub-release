/**
 * "The orchestrator asks you" — tell the person each time an escalation
 * reaches them.
 *
 * The orchestrator's agents (its own turns, its forks, the agents it
 * manages) are not notified turn by turn (`agentNotifications.ts`): they
 * finish all the time, and watching them is the orchestrator's job. What
 * needs the person from that side is an escalation (`model/escalations.ts`:
 * a member's question, `task done`, DevHub's alarm or `devhub_bug`), so that
 * is the event: a notification and a sound, one per escalation.
 *
 * Rules, all here and all testable without Electron:
 * - Level-triggered from the board (`boardEscalations`): an escalation
 *   reaches the person when it is `open` — on their board. A draft or one
 *   waiting for the leader's screening is not there yet; it is notified when
 *   it is published (released). Answered or withdrawn ones never are.
 * - One per escalation: an id is notified at most once. A reraise is a new
 *   escalation (`reraiseRequest`, a new number), so it is notified again.
 * - Never for what is already there at first sight: the board DevHub reads
 *   at start (a restart replaying its store) is taken as seen.
 * - Debounced like the Agents' (`DEBOUNCE_MS`): it must still be open when
 *   the debounce runs out.
 * - Not when the person is already looking: window focused, the
 *   Orchestrator row selected, on that escalation's task (its page or its
 *   popover).
 *
 * Every escalation is on a task (`EscalationWire.taskId`): DevHub's own and
 * an agent's on no task are on a tracking task made for it, whose title
 * says what it tracks.
 */

import type { AppSnapshotWire } from "../../ipc/appShell.js";
import {
	boardEscalations,
	boardTasks,
	type OrchestratorBoardWire,
	type TaskWire,
} from "../../ipc/contract.js";
import {
	DEBOUNCE_MS,
	snippet,
	type NotifierSettings,
} from "./agentNotifications.js";

export interface EscalationNotification {
	readonly escalationId: number;
	readonly title: string;
	readonly body: string;
	readonly sound: boolean;
}

export interface EscalationNotifierHost {
	settings(): NotifierSettings;
	windowFocused(): boolean;
	snapshot(): AppSnapshotWire;
	board(): OrchestratorBoardWire;
	notify(notification: EscalationNotification): void;
	setTimer(fn: () => void, ms: number): unknown;
	clearTimer(handle: unknown): void;
}

/** Whether the person can already see the escalations of `task`. */
export function escalationIsOnScreen(
	snapshot: AppSnapshotWire,
	task: TaskWire,
	windowFocused: boolean,
): boolean {
	if (!windowFocused) return false;
	if (snapshot.selection.context.kind !== "orchestrator") return false;
	const view = snapshot.orchestratorView?.view;
	if (view === undefined) return false;
	return (
		(view.kind === "task" && view.id === task.id) ||
		(view.kind === "graph" && view.popover === `t${String(task.id)}`)
	);
}

export class EscalationNotifier {
	/** Every escalation seen open; undefined until the first board. */
	private shown: Set<number> | undefined;
	private readonly timers = new Map<number, unknown>();

	constructor(private readonly host: EscalationNotifierHost) {}

	observe(board: OrchestratorBoardWire): void {
		const open = boardEscalations(board).filter((one) => one.state === "open");
		if (this.shown === undefined) {
			this.shown = new Set(open.map((one) => one.id));
			return;
		}
		for (const escalation of open) {
			if (this.shown.has(escalation.id)) continue;
			this.shown.add(escalation.id);
			const id = escalation.id;
			this.timers.set(
				id,
				this.host.setTimer(() => {
					this.timers.delete(id);
					this.fire(id);
				}, DEBOUNCE_MS),
			);
		}
	}

	private fire(id: number): void {
		const settings = this.host.settings();
		if (!settings.enabled) return;
		const task = boardTasks(this.host.board()).find((one) =>
			one.escalations.some((escalation) => escalation.id === id),
		);
		const escalation = task?.escalations.find((one) => one.id === id);
		// Gone or closed within the debounce: it reached nobody.
		if (task === undefined || escalation?.state !== "open") return;
		if (
			escalationIsOnScreen(
				this.host.snapshot(),
				task,
				this.host.windowFocused(),
			)
		)
			return;
		const question = snippet(escalation.question.markdown);
		this.host.notify({
			escalationId: id,
			title: `!${String(id)} ${escalation.title}`,
			body: question === "" ? task.title : `${task.title}: ${question}`,
			sound: settings.sound,
		});
	}

	dispose(): void {
		for (const timer of this.timers.values()) this.host.clearTimer(timer);
		this.timers.clear();
	}
}
