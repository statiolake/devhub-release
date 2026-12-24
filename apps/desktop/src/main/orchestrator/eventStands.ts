/**
 * Whether an event that waited still needs the leader, by live state, just
 * before it goes: an agent handed over and released by DevHub meanwhile
 * needs nothing any more, nor does a row of the ledger that stands no more.
 */

import { type AgentId } from "../../model/ids.js";
import { sameCondition, type Condition } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import { escalationState } from "../../model/escalations.js";
import { raisedFor } from "../../model/forMaster.js";
import { judge } from "../../model/loop.js";
import { ROW_RULES, rowsOf } from "../../model/row.js";
import { notReadKinds } from "../../model/taskMoment.js";
import type { DirectTalk } from "./directTalk.js";
import {
	conditionsOf,
	type OrchestratorEvent,
	type ScriptLine,
} from "./events.js";
import type { TaskStates } from "./taskStates.js";
import type { TaskStore } from "./taskStore.js";

export interface EventStandsPorts {
	readonly agent: (id: AgentId) => Agent | undefined;
	readonly store: Pick<
		TaskStore,
		"rows" | "task" | "escalation" | "escalations" | "troubles"
	>;
	readonly states: Pick<TaskStates, "momentOf">;
	readonly directTalk: Pick<DirectTalk, "directTalkTasks">;
}

export function eventStands(
	event: OrchestratorEvent,
	{ agent, store, states, directTalk }: EventStandsPorts,
): boolean {
	/** Its row of the ledger, still there. */
	const stands = (given: Condition) =>
		store.rows().some((one) => sameCondition(one, given));
	switch (event.type) {
		// Handed over, and still so (it waited while off).
		case "person.manage_agent":
			return agent(event.agent.id)?.managed !== false;
		// DevHub's own turns about a task: only while what they say still
		// stands, and while the task is quiescent but for this very turn
		// (`judge`: nobody else at work on it, no talk with its member, the
		// mode on, no escalation open) — level, read off the store now,
		// whatever queue they waited in (a fork's slot, a failed fork's
		// hold). A notice turn is all of its notices: one of them gone, or
		// its condition not read now (`notReadKinds`), and its text would
		// ask what nobody read; the next pass gives what still stands.
		case "task.notice": {
			// Words for the leader standing for no row of the ledger
			// (`tellLeader`, a 困りごと to review): no state to go stale,
			// only the task they are about.
			if (event.left === true) return true;
			const task = store.task(event.task.id);
			if (event.conditions.length === 0)
				return task !== undefined && task.done === undefined;
			if (task === undefined) return false;
			const moment = states.momentOf(task);
			if (judge(moment, "leader") !== "quiescent") return false;
			const notRead = notReadKinds(moment);
			// A one-off is off the ledger once given: its condition never
			// goes stale (`KindRule.stale`).
			return event.conditions.every(
				(given) =>
					ROW_RULES[given.kind].stale === false ||
					(!notRead.has(given.kind) && stands(given)),
			);
		}
		// A line about no task that rests on GitHub (`CardRereads.#cardsUnder`): while
		// every row it says still stands. A state: the same.
		case "devhub.gate_overdue":
		case "devhub.untracked_issues":
		case "devhub.dependency_sync":
		case "gate.check":
		case "agent.untasked":
			return conditionsOf(event).every(stands);
		// A screening and a member's question are the escalation's and the
		// request's own: they go while it stands, but not into the person's
		// direct talk with the task's member.
		case "devhub.screening": {
			const one = store.escalation(event.escalationId);
			return (
				one !== undefined &&
				escalationState(one) === "screening" &&
				!directTalk.directTalkTasks().has(one.taskId)
			);
		}
		case "devhub.member_question":
			return (
				!directTalk.directTalkTasks().has(event.task.id) &&
				rowsOf(store.rows(), event.task.id).some(
					(one) =>
						one.kind === "question" &&
						!raisedFor(one, store.escalations(), store.troubles()),
				)
			);
		// What the person did, a start, a clock's, and what is said once
		// whatever comes of it: nothing of it goes stale.
		case "person.answered":
		case "person.new_request":
		case "person.instructed":
		case "person.changed_priority":
		case "devhub.init":
		case "timer.elapsed":
		case "timer.review_plan":
		case "devhub.gate_removed":
		case "devhub.workflow_reset":
		case "devhub.links_changed":
			return true;
		default:
			event satisfies ScriptLine;
			return true;
	}
}
