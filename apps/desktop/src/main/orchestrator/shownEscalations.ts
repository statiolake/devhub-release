/**
 * Which escalation stands before the person now (`docs/orchestrator.md`,
 * "What stands on a task: one, the strongest", and "The principles", "Level"):
 * read again each pass off what is true, never off what was true when it was
 * raised.
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { draftMayShow } from "../../model/drafts.js";
import { conditionSaid } from "../../model/condition.js";
import type { TroubleId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import { escalationRef } from "../../model/raised.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { Agent } from "../../model/agent.js";
import {
	isDraft,
	isHeld,
	type Escalation,
	isUnsettled,
	isAsked,
	isScreened,
} from "../../model/escalations.js";
import { mutedStands } from "../../model/row.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	CONDITION_GONE_NOTE,
	overrideOf,
	precedes,
} from "../../model/forMaster.js";
import type { TaskStore } from "./taskStore.js";
import type { CliAsks } from "./cliAsks.js";
import type { Conditions } from "./conditions.js";
import type { Escalations } from "./escalations.js";
import type { CardHeads } from "./cardHeads.js";
import type { Members } from "./members.js";
import type { MemberWords } from "./memberWords.js";
import type { TaskStates } from "./taskStates.js";

export interface ShownEscalationsPorts extends Pick<OrchestratorLoop, "now"> {
	readonly host: Pick<OrchestratorServicePorts, "agents" | "log">;
	readonly store: Pick<
		TaskStore,
		| "taskMark"
		| "escalations"
		| "escalationsOf"
		| "promote"
		| "rows"
		| "takePrecedenceSaid"
		| "task"
		| "tasks"
		| "troubles"
		| "troublesOf"
		| "withdraw"
	>;
	readonly escalations: Escalations;
	readonly members: Members;
	readonly conditions: Conditions;
	readonly asks: Pick<CliAsks, "promptUnraised">;
	readonly memberWords: MemberWords;
	readonly states: TaskStates;
	readonly heads: CardHeads;
	readonly troubleOver: (id: TroubleId) => void;
}

export class ShownEscalations {
	constructor(private readonly ports: ShownEscalationsPorts) {}

	/**
	 * What an escalation no longer stands over (`overrideOf`), level: each pass,
	 * and at once when a trouble is raised. What the store held is said on the
	 * log. A member at a turn of work (`agentRuns`) while its agent's words stand
	 * is a contradiction: they are withdrawn at once, shown or held, the person's
	 * unsent answer notwithstanding, its raiser told.
	 */
	watchOverridden(
		agents: readonly Agent[] = this.ports.host.agents(),
		now: number = this.ports.now(),
	): void {
		const store = this.ports.store;
		for (const line of store.takePrecedenceSaid())
			this.ports.host.log(`[escalation] ${line}`);
		for (const task of store.tasks()) {
			const shown = store.escalationsOf(task.id).filter(isAsked);
			const running = this.ports.members.memberRunning(task, agents);
			if (shown.length === 0) continue;
			const on = {
				escalations: store.escalationsOf(task.id),
				troubles: store.troublesOf(task.id),
				running,
			};
			for (const one of shown)
				if (overrideOf(one, on)?.kind === "running")
					this.ports.escalations.withdrawToRaiser(
						task,
						one,
						{ kind: "running" },
						now,
					);
		}
	}

	/**
	 * Principle 1, "Level", the one rule: all that stands for a condition is read
	 * again and, read false, closed. Nobody is told: what it was about is over.
	 * Run before the drafts are shown and after the pass. Whether it closed any.
	 */
	closeGone(agents: readonly Agent[], now: number): boolean {
		const store = this.ports.store;
		let closed = false;
		for (const one of store.escalations()) {
			if (!isUnsettled(one)) continue;
			if (this.#stillStands(one, agents) !== false) continue;
			store.withdraw(one.id, CONDITION_GONE_NOTE, now);
			closed = true;
			this.ports.host.log(
				`[level] ${escalationRef(one.number)} (${this.ports.store.taskMark(one.taskId)}, ${one.kind}) withdrawn: ${one.condition === undefined ? `the event it mutes (${one.suppress?.event ?? "?"}) stands no more` : `${conditionSaid(one.condition)} reads false`}`,
			);
		}
		for (const one of store.troubles()) {
			if (!troubleOpen(one) || one.condition === undefined) continue;
			if (this.ports.conditions.reads(one.condition, agents) !== false)
				continue;
			this.ports.troubleOver(one.id);
			closed = true;
		}
		return closed;
	}

	/**
	 * Whether what escalation `one` was raised for reads true now; undefined: it
	 * stands for no condition (an agent's words).
	 */
	#stillStands(one: Escalation, agents: readonly Agent[]): boolean | undefined {
		if (one.condition !== undefined)
			return this.ports.conditions.reads(one.condition, agents);
		const mute = one.suppress;
		if (mute === undefined || one.notStanding === true) return undefined;
		return mutedStands(this.ports.store.rows(), one.taskId, mute);
	}

	/**
	 * Each draft that may be shown now (`draftMayShow`), one per task: the
	 * strongest first (`precedes`), the rest waiting on it. Run before the pass.
	 */
	promoteDrafts(agents: readonly Agent[], now: number): void {
		const store = this.ports.store;
		for (const one of store.escalations().filter(isDraft).sort(precedes)) {
			const task = store.task(one.taskId);
			if (task === undefined) continue;
			if (
				!draftMayShow(one, this.ports.states.momentOf(task, agents), {
					memberBusy: this.ports.members.memberBusy(task, agents),
					promptWaits: this.ports.asks.promptUnraised(task, agents),
				})
			)
				continue;
			const shown = store.promote(
				one.id,
				now,
				this.ports.heads.shownHeads(task),
			);
			this.ports.host.log(
				`[escalation] ${isHeld(one) ? "held" : "draft"} ${escalationRef(one.number)} (${taskMark(task.number)}, ${one.kind}) shown: ${isScreened(shown) ? "to the leader's screening" : "on the board"}`,
			);
		}
	}
}
