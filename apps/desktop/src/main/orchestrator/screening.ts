/**
 * Screening (`docs/orchestrator.md`, "Screening: the screener, then the
 * leader"): what is read of an escalation before it goes to the leader or to
 * the person.
 */

import { raiserOf } from "../../model/screening.js";
import { readRaised, escalationRef } from "../../model/raised.js";
import type { TaskId, EscalationId } from "../../model/orchestrationIds.js";
import { gitHubUrlKey } from "../../model/github.js";
import { returnedWords } from "./memberMessages.js";
import { reasonOf } from "../../model/failure.js";
import { pendingSteps, workflowSteps } from "../../model/projectWorkflow.js";
import { escalationState, type Escalation } from "../../model/escalations.js";
import type { Task } from "../../model/tasks.js";
import {
	cardFactsLine,
	concernsBlock,
	stepFactsLine,
	type StepFacts,
	screeningConcerns,
} from "../../model/escalationBrief.js";
import {
	SCREENER_BY,
	SCREENER_RELEASE_NOTE,
	SCREENER_FAILED_NOTE,
	screenerPrompt,
	screenerReplyOf,
	type ScreenerReply,
} from "../../model/screener.js";
import { conditionOf } from "../../model/row.js";
import { NetworkWatch } from "./networkWatch.js";
import { screenerLine } from "../../model/ruleCards.js";
import type { TaskStore } from "./taskStore.js";
import { EventDispatcher } from "./eventDispatcher.js";
import { SCREENING_EVENT } from "./events.js";
import { injected } from "../../model/injectedTexts.js";
import { bothRead, reasonIn } from "../../model/refusal.js";
import { controllingIssue } from "./taskCards.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { Escalations } from "./escalations.js";
import type { TaskCards } from "./taskCards.js";
import type { ModeSwitch } from "./modeSwitch.js";
import type { TaskActs } from "./taskActs.js";
import type { Ledger } from "./ledger.js";
import type { TaskTelling } from "./taskTelling.js";

export interface ScreeningPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "screener" | "attachmentCount"
	>;
	readonly store: Pick<
		TaskStore,
		| "escalation"
		| "escalations"
		| "release"
		| "setScreener"
		| "task"
		| "withdraw"
	>;
	readonly network: NetworkWatch;
	readonly now: () => number;
	readonly cards: TaskCards;
	readonly escalations: Escalations;
	readonly modes: ModeSwitch;
	readonly acts: TaskActs;
	readonly ledger: Ledger;
	readonly telling: TaskTelling;
	readonly events: EventDispatcher;
	readonly observe: () => void;
}

/** Each escalation waiting for screening, given to the screener, then to the leader. */
export class ScreeningRounds {
	constructor(private readonly ports: ScreeningPorts) {}

	/**
	 * The loop's `screen`: task `task`'s escalation waiting for screening
	 * (its `screening` notice, `model/notices.ts`) sent to the leader's
	 * screening turn now, and counted as given once it went (with no
	 * orchestrator running it did not: the loop sends it again). A retry
	 * says it is the second time; a turn after that is not given — the
	 * notice is exhausted and DevHub raises it (`TaskTelling.raiseExhausted`).
	 */
	screenNow(task: Task): void {
		const [due] = this.ports.telling.leaderDue(
			this.ports.ledger.taskRows(task.id),
			"screening",
		);
		if (due === undefined) return;
		const id = readRaised(due.marks, "escalation")?.id;
		const one = id === undefined ? undefined : this.ports.store.escalation(id);
		// The notice is read off the escalations this same pass.
		if (one === undefined || escalationState(one) !== "screening") {
			this.ports.acts.actFailed(task.id, "screening", {
				message: `代理判断待ちの通知 ${due.marks} が、代理判断待ちのエスカレーションを指していない`,
				shown: "代理判断を待つはずのエスカレーションが見つからない",
			});
			return;
		}
		const sent = this.ports.events.turn({
			type: SCREENING_EVENT,
			task: { id: task.id, title: task.title },
			escalationId: one.id,
			text: [
				injected("screening", {
					ID: String(one.id),
					TITLE: one.title,
					TASK: String(one.taskId),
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
			`[screen] ${escalationRef(one.id)} (%${String(task.id)}) given to the leader's screening turn`,
		);
	}

	/**
	 * What DevHub asks whoever screens escalation `one` to look at as
	 * well (`model/escalationBrief.ts`): what it noticed raising it
	 * (`Escalation.checks`) and the pre-checks of its words — a number in
	 * its title, a pointer outside it, a bare number (its task's own pull
	 * request asked about as such). Put to the screener and the leader's
	 * screening turn; never a refusal. The task's facts are said beside
	 * them, in every case (`#screeningFacts`).
	 */
	#concerns(one: Escalation): readonly string[] {
		const task = this.ports.store.task(one.taskId);
		const pulls =
			task === undefined
				? []
				: [
						...this.ports.cards.cardsOf(task).tree.prs,
						...task.pulls.flatMap((link) => gitHubUrlKey(link) ?? []),
					];
		const ownPulls = [
			...new Set(
				pulls.flatMap((key) => /\/pull\/(\d+)$/u.exec(key)?.[1] ?? []),
			),
		];
		return [
			...(one.checks ?? []),
			...screeningConcerns({
				title: one.title,
				body: one.question.markdown,
				links: one.links,
				ownPulls,
			}),
		];
	}

	/**
	 * What DevHub read of task `taskId`, one line each, for whoever screens
	 * one of its escalations: its steps (`#stepFacts`), and which of its
	 * Issue and pull requests exist (`cardFactsLine`).
	 */
	#screeningFacts(taskId: TaskId): readonly string[] {
		const task = this.ports.store.task(taskId);
		return [
			this.#stepFacts(taskId),
			...(task === undefined
				? []
				: [
						cardFactsLine(taskId, {
							issue: controllingIssue(task),
							pulls: [
								...new Set(
									task.pulls.flatMap((link) => gitHubUrlKey(link) ?? []),
								),
							],
						}),
					]),
		];
	}

	/**
	 * Task `taskId`'s step facts, for whoever screens one of its
	 * escalations (`stepFactsLine`): read
	 * from the workflow `escalation new --step` is checked against
	 * (`Escalations.#approvalStep`), so "no steps" here is "--step refused" there. Not
	 * known while its Issue or its cards are not read, never "none".
	 */
	#stepFacts(taskId: TaskId): string {
		const task = this.ports.store.task(taskId);
		const facts = ((): StepFacts => {
			if (task === undefined) return { kind: "unknown", steps: [] };
			const workflow = this.ports.cards.cardsOf(task).workflow;
			if (workflow === undefined)
				return this.ports.cards.issueUnread(task)
					? { kind: "unknown", steps: [] }
					: { kind: "none" };
			const steps = workflowSteps(workflow.states);
			if (steps.length === 0) return { kind: "none" };
			if (workflow.reading.kind === "notRead")
				return { kind: "unknown", steps };
			const pending = pendingSteps(
				workflow.states,
				workflow.reading,
				workflow.approved,
			);
			return pending.length === 0
				? { kind: "proceeded" }
				: { kind: "pending", pending };
		})();
		return stepFactsLine(taskId, facts);
	}

	/** The escalations the screener is reading now, by id (`runScreeners`). */
	readonly #screenerRunning = new Set<EscalationId>();

	/**
	 * The screener on every member's escalation waiting for screening that
	 * it has not judged yet (`docs/orchestrator.md`, "Screening: the
	 * screener, then the leader"): level-triggered, so one whose screener a
	 * restart cut off is read again. Not while the mode holds its task
	 * (`ModeSwitch.holds`): it waits, as the leader's screening does.
	 */
	runScreeners(): void {
		for (const one of this.ports.store.escalations()) {
			if (escalationState(one) !== "screening") continue;
			const on = this.ports.store.task(one.taskId);
			if (on === undefined || this.ports.modes.holds(on)) continue;
			if (one.screener !== undefined || this.#screenerRunning.has(one.id))
				continue;
			if (!this.ports.acts.actDue(on, "screening")) continue;
			this.#screenerRunning.add(one.id);
			const prompt = screenerPrompt(
				one,
				this.ports.host.attachmentCount(one.id),
				this.#screeningFacts(one.taskId),
				this.#concerns(one),
			);
			this.ports.host.log(
				`[screener] ${escalationRef(one.id)} (%${String(one.taskId)}) given to the screener`,
			);
			void this.ports.host
				.screener(prompt)
				.then(
					(reply) =>
						reply === undefined
							? {
									kind: "unreadable" as const,
									reason: bothRead(
										"スクリーナーを動かせるプロファイルがない（設定ウインドウの Orchestrator の「スクリーナーのプロファイル」と「短い問いのプロファイル」）",
									),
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
							(why) =>
								`${escalationRef(one.id)} のスクリーナーの判定を得られなかった: ${why}`,
							(why) => `スクリーナーの判定を得られなかった: ${why}`,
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
	 * The screener's reply on escalation `id`, carried out: recorded on it
	 * (`Escalation.screener`), then sent back to its raiser (`return`),
	 * released to the board (`master`), or handed to the leader (`leader`,
	 * and a reply that gave no verdict: `failed`, with why). Where `leader`
	 * and `failed` go is one level up from its raiser:
	 * a member's waits for the leader's
	 * screening; the leader's own is the leader's already, so `leader` sends
	 * it back to the leader to decide itself, and `failed` puts it on the
	 * board — the leader judged it the master's, and the failure is said on
	 * its row. One no longer waiting for screening (the leader judged it
	 * meanwhile, it was withdrawn or held) is left as it is.
	 */
	#screened(id: EscalationId, reply: ScreenerReply): void {
		const store = this.ports.store;
		const one = store.escalation(id);
		if (
			one === undefined ||
			escalationState(one) !== "screening" ||
			one.screener !== undefined
		) {
			this.ports.host.log(
				`[screener] ${escalationRef(id)}: no longer waiting for the screener (${one === undefined ? "gone" : escalationState(one)}): its verdict is not used`,
			);
			return;
		}
		const at = this.ports.now();
		// The leader's own (an outside caller's among them): one level up is
		// the master, and the leader is its raiser.
		const leaders = one.origin === "leader";
		if (reply.kind === "unreadable") {
			store.setScreener(id, { at, verdict: "failed", reason: reply.reason });
			if (leaders) store.release(id, SCREENER_BY, SCREENER_FAILED_NOTE, at);
			this.ports.host.log(
				`[screener] ${escalationRef(id)} (%${String(one.taskId)}): failed, ${leaders ? "the leader's own, to the board" : "to the leader's screening"}: ${reply.reason.message}`,
			);
			return;
		}
		const { verdict, reason, summary } = reply;
		const sendBack = (why: string, note: string) => {
			const done = store.withdraw(id, note, at).escalation;
			// Its words go to the raiser (`Escalations.tellRaiser`): DevHub's notice.
			this.ports.escalations.tellRaiser(
				done,
				returnedWords(id, done.title, why),
			);
		};
		switch (verdict) {
			case "return":
				store.setScreener(id, { at, verdict, reason }, summary);
				sendBack(reason, `スクリーナーが差し戻し: ${reason}`);
				break;
			case "leader":
				store.setScreener(id, { at, verdict, reason }, summary);
				// The leader raised it: what the leader can decide is back
				// with it, to decide itself.
				if (leaders)
					sendBack(
						`リーダーが自分で決められる (${reason})`,
						`スクリーナー: リーダーが決められる: ${reason}`,
					);
				break;
			case "master":
				// The pre-checks went to the screener with the report
				// (`#concerns`): its verdict stands, never sent back by rule.
				store.setScreener(id, { at, verdict, reason }, summary);
				// Its reason is the screener's verdict's (`screener.reason`):
				// the release names whose it was, not the reason again.
				store.release(id, SCREENER_BY, SCREENER_RELEASE_NOTE, at);
				break;
		}
		this.ports.host.log(
			`[screener] ${escalationRef(id)} (%${String(one.taskId)}): ${verdict}: ${reason}`,
		);
	}

	/** The escalations the screener is reading now. */
	running(): ReadonlySet<EscalationId> {
		return this.#screenerRunning;
	}
}
