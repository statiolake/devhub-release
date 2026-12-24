import { type TaskStates } from "./taskStates.js";
import { actStands } from "../../model/taskMoment.js";
import type { Agent } from "../../model/agent.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import type { Task } from "../../model/tasks.js";
import { NetworkWatch } from "./networkWatch.js";
import {
	failedAct,
	type FailureOf,
	needsNetwork,
	needsPerson,
	networkBack,
	withFailure,
	withoutFailures,
	type FailedAct,
	type TaskAct,
} from "../../model/failedAct.js";
import type { TaskStore } from "./taskStore.js";
import type { Reason } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

export interface TaskActsPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log" | "sessionsRead">;
	readonly store: Pick<
		TaskStore,
		"requireTask" | "setFailures" | "task" | "tasks"
	>;
	readonly network: NetworkWatch;
	readonly now: () => number;
	readonly orchestratorAgentId: () => string | undefined;
	readonly states: () => TaskStates;
	readonly schedule: (now: number) => void;
	readonly observe: () => void;
}

/**
 * What DevHub does for a task and failed at (`Task.failedActs`,
 * docs/orchestrator.md, "A step that failed is tried again"): whether an act
 * may be tried now, and what a failed one leaves.
 */
export class TaskActs {
	constructor(private readonly ports: TaskActsPorts) {
		this.#ableSince = ports.now();
	}

	/**
	 * Since when what a task needs can be carried out: this service's start, or
	 * the network's last return. A failure of before is tried again at once
	 * (`actDue`), and no silence of before is anyone's.
	 */
	#ableSince: number;

	/** What waits for the network to be back, past the tasks' own acts (`OrchestratorService.#networkBack`). */
	readonly #onNetwork: (() => void)[] = [];

	/**
	 * Act `act` for task `id` failed, for `reason`: kept on the task
	 * (`Task.failedActs`, docs/orchestrator.md, "A step that failed is tried
	 * again") before anything else goes on, so no pass runs it again before
	 * its time (`of`: when something else carries it on, the card it was on).
	 * What the network's absence did is not counted (`NetworkWatch.excuses`);
	 * the person's words reach no further than this computer. The caller has
	 * the loop look again.
	 */
	actFailed(
		id: TaskId,
		act: TaskAct,
		reason: Reason,
		of: Pick<FailureOf, "next" | "card"> = {},
	): void {
		const store = this.ports.store;
		const task = store.task(id);
		if (task === undefined || task.done !== undefined) return;
		const now = this.ports.now();
		const before = failedAct(task.failedActs, act);
		const counted = act === "words" || !this.ports.network.excuses();
		const failedActs = withFailure(task.failedActs, act, reason, now, {
			...of,
			counted,
		});
		store.setFailures(id, () => failedActs);
		const one = failedAct(failedActs, act)!;
		this.ports.host.log(
			`[retry] ${taskMark(id)}: ${act} failed (${counted ? `${String(one.tries)} in a row` : "the network away or just back: not counted"}), tried again at ${new Date(one.next).toISOString()}: ${reason.message.replaceAll("\n", "; ")}`,
		);
		this.ports.schedule(now);
		// The person is needed from now on: a pass right after this says so.
		// Once, so a failure made in a pass never sets off the next for good.
		if (needsPerson(one) && (before === undefined || !needsPerson(before)))
			queueMicrotask(() => {
				this.ports.observe();
			});
	}

	/**
	 * Whether act `act` may be run for task `task` now: it did not fail, or
	 * its time to be tried again has come. A failure of before this launch, or
	 * before the network came back, is tried at once (what it failed on may be
	 * what changed), and the person's words as soon as a leader runs to take
	 * them. Nothing that needs the network, while there is none.
	 */
	actDue(task: Pick<Task, "failedActs"> | undefined, act: TaskAct): boolean {
		if (this.ports.network.away && needsNetwork(act)) return false;
		const failed = failedAct(task?.failedActs, act);
		return (
			failed === undefined ||
			failed.at < this.#ableSince ||
			this.ports.now() >= failed.next ||
			(act === "words" && this.ports.orchestratorAgentId() !== undefined)
		);
	}

	/** When each act that failed is tried next (`DuePart`). */
	moments(): readonly number[] {
		return this.ports.store
			.tasks()
			.filter((task) => task.done === undefined)
			.flatMap((task) => (task.failedActs ?? []).map((one) => one.next));
	}

	/** Act `act` for task `id` worked: its failure is over, and the report on it closes (`ShownEscalations.closeGone`). */
	actWorked(id: TaskId, act: TaskAct): void {
		this.endFailures(id, (one) => one.act === act, "worked");
	}

	/** Task `id`'s failures `over` picks taken off it, `how` in the log. */
	endFailures(
		id: TaskId,
		over: (one: FailedAct) => boolean,
		how: string,
	): void {
		const store = this.ports.store;
		const gone = (store.task(id)?.failedActs ?? []).filter(over);
		if (gone.length === 0) return;
		store.setFailures(id, (failed) => withoutFailures(failed, over));
		this.ports.host.log(
			`[retry] ${taskMark(id)}: ${gone.map((one) => one.act).join(", ")}: ${how}`,
		);
	}

	/**
	 * Open task `id`'s failures whose act is its no more, taken off it (level,
	 * each pass): the member's question answered, the event settled, the task
	 * ended. Not before the open agents' sessions are read: nothing of a
	 * member is known then.
	 */
	actsOver(id: TaskId, agents: readonly Agent[]): void {
		const task = this.ports.store.requireTask(id);
		if (task.failedActs === undefined || !this.ports.host.sessionsRead())
			return;
		const moment = this.ports.states().momentOf(task, agents);
		this.endFailures(
			id,
			(one) => !actStands(moment, one.act),
			"not needed any more",
		);
	}

	/** Whether `backAt`, the network's last return, is one its failures were not told of yet (`networkBack`). */
	isBack(backAt: number): boolean {
		return backAt !== this.#ableSince;
	}

	/** The network is back at `now`: every act of a task's that failed is tried now. */
	networkBack(now: number): void {
		this.#ableSince = now;
		const store = this.ports.store;
		for (const task of store.tasks()) {
			const failed = task.failedActs;
			if (task.done !== undefined || failed === undefined) continue;
			store.setFailures(task.id, () =>
				failed.map((one) => networkBack(one, now)),
			);
		}
	}

	/** `run` when the network is back. */
	whenBack(run: () => void): void {
		this.#onNetwork.push(run);
	}

	/** What waited for the network, run now. */
	runWaiting(): void {
		for (const run of this.#onNetwork.splice(0)) run();
	}
}
