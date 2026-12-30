/**
 * Tells the person each time an escalation reaches them
 * (`docs/orchestrator.md`, "The person is notified each time one reaches them";
 * `agentNotifications.ts` says why the orchestrator's agents are not notified
 * turn by turn).
 * - An escalation reaches the person when it is `open` and `forMaster`.
 * - One per escalation, and none for what is already there at first sight: what
 *   DevHub reads at start (a restart replaying its store) is taken as seen.
 * - Debounced like the Agents' (`NOTIFICATION_DEBOUNCE_MS`): it must still be
 *   open when the debounce runs out.
 * - Not when the person is already looking at its task
 *   (`AppModel.isTaskVisible`).
 *
 * One on no task of the person's is on a tracking task made for it
 * (`Escalation.taskId`), whose title says what it tracks.
 */

import { onBoard } from "../../model/tasks.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import { escalationLabel } from "../../model/raised.js";
import type { EscalationId } from "../../model/ids.js";
import type { EscalationNumber } from "../../model/orchestrationNumbers.js";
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
	readonly number: EscalationNumber;
}

export type EscalationRecords = Pick<
	TaskStore,
	"task" | "tasks" | "escalations" | "troubles"
>;

export interface EscalationNotifierHost {
	model(): Pick<AppModel, "isTaskVisible">;
	store(): EscalationRecords;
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
		if (task === undefined || escalation === undefined) return;
		if (this.host.model().isTaskVisible(task.id)) return;
		const question = snippet(escalation.question.markdown);
		this.host.notify({
			escalationId: id,
			number: escalation.number,
			title: escalationLabel(escalation),
			body: question === "" ? task.title : `${task.title}: ${question}`,
		});
	}

	dispose(): void {
		for (const off of this.timers.values()) off();
		this.timers.clear();
	}
}
