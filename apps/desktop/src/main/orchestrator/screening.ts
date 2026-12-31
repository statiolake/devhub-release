/**
 * Screening (`docs/orchestrator.md`, "Screening: the screener, then the
 * leader"): what is read of an escalation before it goes to the leader or to
 * the person.
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { noPurposeProfile } from "../../model/orchestratorPurposes.js";
import { raiserOf } from "../../model/screening.js";
import { escalationRef } from "../../model/raised.js";
import type { TaskId, EscalationId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import { returnedWords } from "./memberMessages.js";
import { reasonOf } from "../../model/failure.js";
import { pendingSteps } from "../../model/projectWorkflow.js";
import { workflowSteps } from "../../model/configTables/workflows.js";
import {
	escalationState,
	type Escalation,
	isScreened,
	awaitsScreener,
} from "../../model/escalations.js";
import { goesBackToRaiser } from "../../model/escalationRules.js";
import type { Task } from "../../model/tasks.js";
import {
	cardFactsLine,
	concernsBlock,
	stepFactsLine,
	type StepFacts,
	screeningConcerns,
} from "../../model/escalationBrief.js";
import {
	SCREENER_RELEASE_NOTE,
	SCREENER_FAILED_NOTE,
	screenerPrompt,
	screenerReplyOf,
	type ScreenerReply,
} from "../../model/screener.js";
import { conditionOf, rowsOfKind } from "../../model/row.js";
import { NetworkWatch } from "./networkWatch.js";
import { screenerLine, LEADER_DECIDES } from "../../model/ruleCards.js";
import type { TaskStore } from "./taskStore.js";
import { EventDispatcher } from "./eventDispatcher.js";
import { SCREENING_EVENT } from "./events.js";
import { injected } from "../../model/injectedTexts.js";
import { bothRead, reasonIn } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { Escalations } from "./escalations.js";
import type { TaskCards } from "./taskCards.js";
import type { ModeSwitch } from "./modeSwitch.js";
import type { TaskActs } from "./taskActs.js";
import type { Ledger } from "./ledger.js";
import type { TaskTelling } from "./taskTelling.js";

const noVerdict = (why: string): string =>
	`スクリーナーの判定を得られなかった: ${why}`;

export interface ScreeningPorts
	extends Pick<OrchestratorLoop, "now" | "observe"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "screener" | "attachmentCount"
	>;
	readonly store: Pick<
		TaskStore,
		| "escalationMark"
		| "taskMark"
		| "escalation"
		| "escalations"
		| "release"
		| "setScreener"
		| "task"
		| "withdraw"
	>;
	readonly network: NetworkWatch;
	readonly cards: TaskCards;
	readonly escalations: Escalations;
	readonly modes: ModeSwitch;
	readonly acts: TaskActs;
	readonly ledger: Ledger;
	readonly telling: TaskTelling;
	readonly events: EventDispatcher;
}

export class ScreeningRounds {
	constructor(private readonly ports: ScreeningPorts) {}

	/**
	 * Counted as given once it went. A retry says it is the second time; after
	 * that DevHub raises it (`TaskTelling.raiseExhausted`).
	 */
	screenNow(task: Task): void {
		const [due] = rowsOfKind(
			this.ports.telling.leaderDue(
				this.ports.ledger.taskRows(task.id),
				"screening",
			),
			"screening",
		);
		if (due === undefined) return;
		const one = this.ports.store.escalation(due.marks);
		// The notice is read off the escalations this same pass.
		if (one === undefined || !isScreened(one)) {
			this.ports.acts.actFailed(task.id, "screening", {
				message: `代理判断待ちの通知 ${this.ports.store.escalationMark(due.marks)} が、代理判断待ちのエスカレーションを指していない`,
				shown: "代理判断を待つはずのエスカレーションが見つからない",
			});
			return;
		}
		const sent = this.ports.events.turn({
			type: SCREENING_EVENT,
			task: { id: task.id, number: task.number, title: task.title },
			escalationId: one.id,
			text: [
				injected("screening", {
					ID: String(one.number),
					TITLE: one.title,
					TASK: String(task.number),
					BY: raiserOf(one),
					KIND: one.kind,
					SCREENER:
						one.screener === undefined
							? "スクリーナーなし"
							: screenerLine(one.screener, one.origin, "message"),
				}),
				// Outside the template: an override of its words never drops them.
				...this.#screeningFacts(one.taskId),
				concernsBlock(this.#concerns(one)),
			]
				.filter((part) => part !== "")
				.join("\n"),
			conditions: [conditionOf(due)],
		});
		if (!sent) return;
		this.ports.host.log(
			`[screen] ${escalationRef(one.number)} (${taskMark(task.number)}) given to the leader's screening turn`,
		);
	}

	/**
	 * What DevHub asks whoever screens escalation `one` to look at as well: what
	 * it noticed raising it (`Escalation.checks`) and the pre-checks of its words.
	 */
	#concerns(one: Escalation): readonly string[] {
		const task = this.ports.store.task(one.taskId);
		return [
			...(one.checks ?? []),
			...screeningConcerns({
				title: one.title,
				body: one.question.markdown,
				links: one.links,
				ownPulls: task?.pulls ?? [],
			}),
		];
	}

	/** One line each, for whoever screens one of its escalations. */
	#screeningFacts(taskId: TaskId): readonly string[] {
		const task = this.ports.store.task(taskId);
		return task === undefined
			? []
			: [this.#stepFacts(task), cardFactsLine(task)];
	}

	/**
	 * Read from the workflow `escalation new --step` is checked against
	 * (`Escalations.#approvalStep`), so "no steps" here is "--step refused" there.
	 * Not known while its Issue or its cards are not read, never "none".
	 */
	#stepFacts(task: Task): string {
		const facts = ((): StepFacts => {
			const workflow = this.ports.cards.cardsOf(task).workflow;
			if (workflow === undefined)
				return this.ports.cards.issueUnread(task)
					? { kind: "unknown", steps: [] }
					: { kind: "none" };
			const steps = workflowSteps(workflow.states);
			if (steps.length === 0) return { kind: "none" };
			if (workflow.reading.kind === "notRead")
				return { kind: "unknown", steps };
			const pending = pendingSteps(workflow);
			return pending.length === 0
				? { kind: "proceeded" }
				: { kind: "pending", pending };
		})();
		return stepFactsLine(task.number, facts);
	}

	/** By id. */
	readonly #screenerRunning = new Set<EscalationId>();

	/** Not while the mode holds its task: it waits, as the leader's screening does. */
	runScreeners(): void {
		for (const one of this.ports.store.escalations()) {
			if (!awaitsScreener(one) || this.#screenerRunning.has(one.id)) continue;
			const on = this.ports.store.task(one.taskId);
			if (on === undefined || this.ports.modes.holds(on)) continue;

			if (!this.ports.acts.actDue(on, "screening")) continue;
			this.#screenerRunning.add(one.id);
			const prompt = screenerPrompt(
				one,
				this.ports.host.attachmentCount(one.number),
				this.#screeningFacts(one.taskId),
				this.#concerns(one),
			);
			this.ports.host.log(
				`[screener] ${escalationRef(one.number)} (${this.ports.store.taskMark(one.taskId)}) given to the screener`,
			);
			void this.ports.host
				.screener(prompt)
				.then(
					(reply) =>
						reply === undefined
							? {
									kind: "unreadable" as const,
									reason: bothRead(noPurposeProfile("screener", "quick_text")),
								}
							: screenerReplyOf(reply),
					(error: unknown) => {
						// No verdict for want of a network: asked again.
						if (this.ports.network.excuses()) throw error;
						return {
							kind: "unreadable" as const,
							reason: reasonIn(
								reasonOf(error),
								(why) => `スクリーナーが失敗した: ${why}`,
							),
						};
					},
				)
				.then((reply) => {
					this.#screened(one.id, reply);
					this.ports.acts.actWorked(one.taskId, "screening");
				})
				.catch((error: unknown) => {
					this.ports.acts.actFailed(
						one.taskId,
						"screening",
						reasonIn(
							reasonOf(error),
							(why) => `${escalationRef(one.number)} の${noVerdict(why)}`,
							noVerdict,
						),
					);
				})
				.finally(() => {
					this.#screenerRunning.delete(one.id);
					this.ports.observe();
				});
		}
	}

	/**
	 * The screener's reply on escalation `id`, recorded on it and carried out
	 * (docs/orchestrator.md, "Screening: the screener, then the leader"). One no
	 * longer waiting for screening (the leader judged it meanwhile, it was
	 * withdrawn or held) is left as it is.
	 */
	#screened(id: EscalationId, reply: ScreenerReply): void {
		const store = this.ports.store;
		const one = store.escalation(id);
		if (one === undefined || !awaitsScreener(one)) {
			this.ports.host.log(
				`[screener] ${this.ports.store.escalationMark(id)}: no longer waiting for the screener (${one === undefined ? "gone" : escalationState(one)}): its verdict is not used`,
			);
			return;
		}
		const at = this.ports.now();
		// An outside caller's among them: one level up is the master.
		const leaders = one.origin === "leader";
		if (reply.kind === "unreadable") {
			store.setScreener(id, { at, verdict: "failed", reason: reply.reason });
			if (leaders)
				store.release(id, { kind: "screener" }, SCREENER_FAILED_NOTE, at);
			this.ports.host.log(
				`[screener] ${this.ports.store.escalationMark(id)} (${this.ports.store.taskMark(one.taskId)}): failed, ${leaders ? "the leader's own, to the board" : "to the leader's screening"}: ${reply.reason.message}`,
			);
			return;
		}
		const { verdict, reason, summary } = reply;
		const sendBack = (why: string, note: string) => {
			const done = store.withdraw(id, note, at).escalation;
			this.ports.escalations.tellRaiser(done, returnedWords(done, why));
		};
		store.setScreener(id, { at, verdict, reason }, summary);
		switch (verdict) {
			case "return":
				sendBack(reason, `スクリーナーが差し戻し: ${reason}`);
				break;
			case "leader":
				// What the leader can decide is back with it, to decide itself.
				if (goesBackToRaiser(one.origin, verdict))
					sendBack(
						`${LEADER_DECIDES} (${reason})`,
						`スクリーナー: ${LEADER_DECIDES}: ${reason}`,
					);
				break;
			case "master":
				// Never sent back by rule: its verdict stands.
				store.release(id, { kind: "screener" }, SCREENER_RELEASE_NOTE, at);
				break;
		}
		this.ports.host.log(
			`[screener] ${this.ports.store.escalationMark(id)} (${this.ports.store.taskMark(one.taskId)}): ${verdict}: ${reason}`,
		);
	}

	running(): ReadonlySet<EscalationId> {
		return this.#screenerRunning;
	}
}
