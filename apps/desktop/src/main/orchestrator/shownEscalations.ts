/**
 * Which escalation stands before the person now (`docs/orchestrator.md`,
 * "What stands on a task: one, the strongest", and "The principles", "Level"):
 * read again each pass off what is true, never off what was true when it was
 * raised.
 */

import { wordsDue } from "../../model/taskMoment.js";
import { judge } from "../../model/loop.js";
import { conditionSaid } from "../../model/condition.js";
import { taskMark, type TroubleId } from "../../model/orchestrationIds.js";
import { escalationRef } from "../../model/raised.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { agentStopped } from "../../model/memberState.js";
import type { Agent } from "../../model/agent.js";
import {
	escalationState,
	isPending,
	isDraft,
	isHeld,
	standsForCondition,
	type Escalation,
} from "../../model/escalations.js";
import { mutes } from "../../model/escalationKinds.js";
import { rowsOf } from "../../model/row.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	CONDITION_GONE_NOTE,
	forMaster,
	overrideOf,
	precedes,
	standsAny,
} from "../../model/forMaster.js";
import type { TaskStore } from "./taskStore.js";
import type { CliAsks } from "./cliAsks.js";
import type { Conditions } from "./conditions.js";
import type { Escalations } from "./escalations.js";
import type { CardHeads } from "./cardHeads.js";
import type { Members } from "./members.js";
import type { MemberWords } from "./memberWords.js";
import type { TaskStates } from "./taskStates.js";

export interface ShownEscalationsPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "agents" | "log">;
	readonly store: Pick<
		TaskStore,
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
	readonly now: () => number;
	readonly escalations: Escalations;
	readonly members: Members;
	readonly conditions: Conditions;
	readonly asks: Pick<CliAsks, "promptUnraised">;
	readonly memberWords: MemberWords;
	readonly states: TaskStates;
	readonly heads: CardHeads;
	/** A report whose condition reads false: over. */
	readonly troubleOver: (id: TroubleId) => void;
}

/**
 * Of every task, the escalation that is shown: a draft shown once its task is
 * at rest, one withdrawn once its member runs or its condition reads false.
 */
export class ShownEscalations {
	constructor(private readonly ports: ShownEscalationsPorts) {}

	/**
	 * The precedence (`model/forMaster.ts`; docs/orchestrator.md, "What
	 * stands on a task: one, the strongest"): one thing is shown on a task
	 * at a time — a trouble, then a member's live request, then any other
	 * escalation. The store keeps it on every write (`applyPrecedence`):
	 * what a raise, a show or a report left outranked goes back to the
	 * task's draft, held as it was, nobody told; the draft's promotion
	 * shows it again once nothing stands there (`promoteDrafts`) — the
	 * owner: 「エスカレ外を明確化しつつこれと同じ扱いをやってほしい」. Here,
	 * level, each pass and at once when a trouble is raised: what the
	 * store held is said on the log, and
	 * - **its member running** (`agentRuns`: a turn of work — not a CLI's
	 *   prompt) overrides what stands for no condition (`standsForCondition`
	 *   false): an agent's words (`question`, `approval`, `done`), whose
	 *   premise a run changes. What stands for a condition (DevHub's live
	 *   requests, a browser handover, an agent's `--event`) is ruled by it
	 *   alone (`closeGone`): a CLI's prompt settled is read gone the same
	 *   pass; a browser ask stands through the turn that is its wait. An
	 *   escalation standing while its member runs is a contradiction:
	 *   withdrawn at once into the past, shown or held,
	 *   the person's unsent answer notwithstanding, its raiser told
	 *   (`Escalations.withdrawToRaiser`). A draft an agent raised is left alone (it
	 *   waits: `promoteDrafts`).
	 */
	watchOverridden(
		agents: readonly Agent[] = this.ports.host.agents(),
		now: number = this.ports.now(),
	): void {
		const store = this.ports.store;
		for (const line of store.takePrecedenceSaid())
			this.ports.host.log(`[escalation] ${line}`);
		for (const task of store.tasks()) {
			if (task.done !== undefined) continue;
			const shown = store
				.escalationsOf(task.id)
				.filter((one) => isPending(one) || isHeld(one));
			const running = this.ports.members.memberRunning(task, agents);
			if (shown.length === 0) continue;
			const on = {
				escalations: store.escalationsOf(task.id),
				troubles: store.troublesOf(task.id),
				running,
			};
			for (const one of shown)
				if (overrideOf(one, on)?.by === "running")
					this.ports.escalations.withdrawToRaiser(
						task,
						one,
						{ kind: "running" },
						now,
					);
		}
	}

	/**
	 * Principle 1, "Level" (docs/orchestrator.md, "The principles"), the one
	 * rule for everything raised for a condition: what stands for one — an
	 * escalation DevHub raised (`Escalation.condition`: a CLI's prompt or
	 * question, a usage limit, a browser handover), one an agent asked about
	 * an event (`Escalation.suppress`), a report DevHub raised for one
	 * (`Trouble.condition`: an event nobody on its ladder settled, a member's
	 * stop, a cleanup's hold) — is read again
	 * (`#stillStands`, `Conditions.reads`) and, read false, closed: an escalation withdrawn (`CONDITION_GONE_NOTE`), shown, in
	 * screening, a draft or held under something stronger alike, so it is
	 * never shown while false; a report handled `over`. Nobody is told: what
	 * it was about is over. Run before the drafts are shown and after the
	 * pass. Logged. Whether it closed any.
	 */
	closeGone(agents: readonly Agent[], now: number): boolean {
		const store = this.ports.store;
		let closed = false;
		for (const one of store.escalations()) {
			if (!isPending(one) && !isDraft(one)) continue;
			if (this.#stillStands(one, agents) !== false) continue;
			store.withdraw(one.id, CONDITION_GONE_NOTE, now);
			closed = true;
			this.ports.host.log(
				`[level] ${escalationRef(one.id)} (${taskMark(one.taskId)}, ${one.kind}) withdrawn: ${one.condition === undefined ? `the event it mutes (${one.suppress?.event ?? "?"}) stands no more` : `${conditionSaid(one.condition)} reads false`}`,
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
	 * Whether escalation `one` stands for what it was raised for: its
	 * condition (DevHub's) or the event it mutes (an agent's `--event`) read
	 * now; undefined: it stands for no condition (an agent's words), which
	 * its member running and the person's re-check end instead.
	 */
	#stillStands(one: Escalation, agents: readonly Agent[]): boolean | undefined {
		if (one.condition !== undefined)
			return this.ports.conditions.reads(one.condition, agents);
		const mute = one.suppress;
		// Raised while its event did not stand: it stands for no condition.
		if (mute === undefined || one.notStanding === true) return undefined;
		return rowsOf(this.ports.store.rows(), one.taskId).some((row) =>
			mutes(mute, row),
		);
	}

	/**
	 * Each draft shown (`promoteDraft`) once, level,
	 * before the pass: its task is open and shows no other escalation, its
	 * member is not busy (`Members.memberBusy`) nor about to be (`wordsDue`: the
	 * pass would send it words, which would withdraw it at once), the task
	 * is not otherwise active (`judge` with its member set aside: the
	 * person's answer on its way, a leader turn about it), no CLI's
	 * prompt of its member waits to be raised (`CliAsks.promptUnraised`: that
	 * takes the slot first), and its raiser stopped (`agentStopped`: idle or gone — a
	 * CLI's prompt waiting on the person is not stopping; a leader's turn
	 * ended). A member's goes to the leader's screening, any other to the
	 * board. Of a task's drafts, the strongest first (`precedes`: a held
	 * live request before an ask, then the older): once one is shown, the
	 * rest wait on it.
	 */
	promoteDrafts(agents: readonly Agent[], now: number): void {
		const store = this.ports.store;
		for (const one of store.escalations().filter(isDraft).sort(precedes)) {
			const task = store.task(one.taskId);
			if (task === undefined || task.done !== undefined) continue;
			// Anything standing on the task — another escalation, a trouble
			// (stronger than any) — keeps it waiting.
			if (standsAny(forMaster(task.id, store.escalations(), store.troubles())))
				continue;
			// A held one that stands for a condition (`standsForCondition`: a
			// `browser_handover`, whose turn is the wait) does not wait for its
			// member's run: the condition rules it, read true just now.
			if (
				this.ports.members.memberBusy(task, agents) &&
				!(isHeld(one) && standsForCondition(one))
			)
				continue;
			const moment = this.ports.states.momentOf(task, agents);
			if (judge(moment, "member") === "active") continue;
			if (wordsDue(moment).length > 0) continue;
			if (this.ports.asks.promptUnraised(task, agents)) continue;
			// A held one was shown before: its raiser's turn has ended since.
			const by = isHeld(one) ? undefined : one.raisedBy;
			const raiser =
				by === undefined ? undefined : agents.find((each) => each.id === by);
			if (raiser !== undefined && !agentStopped(raiser)) continue;
			const shown = store.promote(
				one.id,
				now,
				this.ports.heads.shownHeads(task),
			);
			this.ports.host.log(
				`[escalation] ${isHeld(one) ? "held" : "draft"} ${escalationRef(one.id)} (${taskMark(task.id)}, ${one.kind}) shown: ${escalationState(shown) === "screening" ? "to the leader's screening" : "on the board"}`,
			);
		}
	}
}
