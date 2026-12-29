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
 * - Level-triggered from the tasks' records: an escalation reaches the
 *   person when it is `open` and is what stands on its task (`forMaster`). A draft or one
 *   waiting for the leader's screening is not there yet; it is notified when
 *   it is published (released). Answered or withdrawn ones never are.
 * - One per escalation: an id is notified at most once. A reraise is a new
 *   escalation (`reraiseRequest`, a new number), so it is notified again.
 * - Never for what is already there at first sight: what DevHub reads at
 *   start (a restart replaying its store) is taken as seen.
 * - Debounced like the Agents' (`NOTIFICATION_DEBOUNCE_MS`): it must still be open when
 *   the debounce runs out.
 * - Not when the person is already looking at its task
 *   (`AppModel.isTaskVisible`).
 *
 * Every escalation is on a task (`Escalation.taskId`): DevHub's own and
 * an agent's on no task are on a tracking task made for it, whose title
 * says what it tracks.
 */

import { onBoard } from "../../model/tasks.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import { escalationLabel } from "../../model/raised.js";
import type { EscalationId } from "../../model/orchestrationIds.js";
import type { Clock } from "../../model/clock.js";
import type { AppModel } from "../../model/appModel.js";
import { type Escalation, isOpen } from "../../model/escalations.js";
import { forMaster } from "../../model/forMaster.js";
import {
	type NotificationWords,
	NOTIFICATION_DEBOUNCE_MS,
	snippet,
} from "./agentNotifications.js";

export interface EscalationNotification extends NotificationWords {
	readonly escalationId: EscalationId;
}

/** Of the tasks' store, what is read here. */
export type EscalationRecords = Pick<
	TaskStore,
	"task" | "tasks" | "escalations" | "troubles"
>;

export interface EscalationNotifierHost {
	model(): Pick<AppModel, "isTaskVisible">;
	/** The tasks, what is recorded on them and the open troubles. */
	store(): EscalationRecords;
	/** The person is told, where the settings have them told. */
	notify(notification: EscalationNotification): void;
	readonly clock: Pick<Clock, "after">;
}

export class EscalationNotifier {
	/** Every escalation seen open; undefined until the first look. */
	private shown: Set<EscalationId> | undefined;
	private readonly timers = new Map<EscalationId, () => void>();

	constructor(private readonly host: EscalationNotifierHost) {}

	observe(): void {
		const open = this.reached();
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
				this.host.clock.after(NOTIFICATION_DEBOUNCE_MS, () => {
					this.timers.delete(id);
					this.fire(id);
				}),
			);
		}
	}

	/** The escalations before the person now: open, and what stands on their task. */
	private reached(): readonly Escalation[] {
		const store = this.host.store();
		const escalations = store.escalations();
		const troubles = store.troubles();
		return store
			.tasks()
			.filter(onBoard)
			.flatMap((task) => forMaster(task.id, escalations, troubles).escalations)
			.filter(isOpen);
	}

	private fire(id: EscalationId): void {
		const escalation = this.reached().find((one) => one.id === id);
		const task = escalation && this.host.store().task(escalation.taskId);
		// Gone or closed within the debounce: it reached nobody.
		if (task === undefined || escalation === undefined) return;
		if (this.host.model().isTaskVisible(task.id)) return;
		const question = snippet(escalation.question.markdown);
		this.host.notify({
			escalationId: id,
			title: escalationLabel(escalation),
			body: question === "" ? task.title : `${task.title}: ${question}`,
		});
	}

	dispose(): void {
		for (const off of this.timers.values()) off();
		this.timers.clear();
	}
}
