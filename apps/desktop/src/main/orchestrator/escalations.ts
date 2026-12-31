/**
 * What is done to an escalation until it is answered (`docs/orchestrator.md`,
 * "Escalations"): raised, amended, released by the leader's screening,
 * withdrawn, raised again. Which one stands before the person now is
 * `shownEscalations.ts`'s.
 */

import { stepless } from "../../model/escalationBrief.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { idAndName } from "../../model/taskAgents.js";
import { shortId } from "../../model/idNames.js";
import { pullKeysOf } from "../../model/cardTree.js";
import type { AgentId, EscalationId, TaskId } from "../../model/ids.js";
import { escalationRef } from "../../model/raised.js";
import {
	type EscalationNumber,
	taskMark,
} from "../../model/orchestrationNumbers.js";
import {
	ITEM_STATE_WORDS,
	gitHubItemUrl,
	isItemOpen,
	linkName,
} from "../../model/github.js";
import type { PlanReview } from "./planReview.js";
import { hasVisual, type VisualRule } from "../../model/escalationVisuals.js";
import { noVisualRefusal } from "./escalationRefusals.js";
import { TASK_MEMBER } from "../../model/taskMember.js";
import { workflowSteps } from "../../model/configTables/workflows.js";
import { EscalationError } from "../../model/escalationChecks.js";
import {
	escalationState,
	ownScreeningRefusal,
	isPending,
	isDraft,
	isHeld,
	standsForCondition,
	checkSuppression,
	STEP_NEEDED,
	type Escalation,
	type EscalationCause,
	type NewEscalation,
	type ScreenerReturn,
	isUnsettled,
	isAsked,
	isScreened,
	NOT_IN_SCREENING,
	PLAIN_QUESTION,
} from "../../model/escalations.js";
import {
	muteWords,
	sameMute,
	optionsProblem,
	problemsText,
	screenedKind,
	mutes,
	type Suppressing,
	type EscalationKind,
} from "../../model/escalationKinds.js";
import type { Task } from "../../model/tasks.js";
import { rowsOf } from "../../model/row.js";
import { RUNNING_NOTE } from "../../model/forMaster.js";
import { BOARD_IS_THE_MASTERS, CONTACT_RULE } from "../../model/ruleCards.js";
import {
	type WordsChanges,
	reattachWords,
	type Withdrawer,
	withdrawRefusal,
} from "../../model/escalationRules.js";
import type { TaskStore } from "./taskStore.js";
import { injected } from "../../model/injectedTexts.js";
import { Refusal } from "../../model/refusal.js";
import { actorOf } from "../../model/screening.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";
import type { Ledger } from "./ledger.js";
import type { LeaderLines } from "./leaderLines.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { MemberWords } from "./memberWords.js";
import { type SpelledVerb } from "../../model/verbCards.js";

const AS_A_QUESTION = `--step を外して${PLAIN_QUESTION}`;

export const RECHECK_NOTE = "一括再確認: 状況を確かめ直す";

type WithdrawnWhy =
	| { readonly kind: "running" }
	| { readonly kind: "recheck" }
	/** What it asked about is over: `fact` says what DevHub read. */
	| { readonly kind: "settled"; readonly fact: string };

/** Whether `markdown`, whose raiser owes it a visual, has none. */
function lacksVisual(
	visual: EscalationAsked["visual"],
	markdown: string,
): boolean {
	return visual === "required" && !hasVisual(markdown);
}

export interface EscalationAsked
	extends Omit<NewEscalation, "screening" | "noVisualAppropriate"> {
	/**
	 * An Agent's body, held to the rule that it shows
	 * (`model/escalationVisuals.ts`): `required`, refused with no
	 * visual; `not-appropriate`, its raiser's opt-out, recorded.
	 * Absent: not held to it (what a caller writes for itself).
	 */
	readonly visual?: VisualRule;
}

export interface EscalationsPorts
	extends Pick<OrchestratorLoop, "now" | "publish" | "observe"> {
	readonly host: Pick<OrchestratorServicePorts, "log" | "answering">;
	readonly store: Pick<
		TaskStore,
		| "escalationMark"
		| "taskMark"
		| "editDraft"
		| "escalation"
		| "escalations"
		| "nextNumbers"
		| "raisedMark"
		| "pickAgent"
		| "raise"
		| "release"
		| "requireEditableDraft"
		| "requireEscalation"
		| "returnsAnswered"
		| "requireTask"
		| "reraise"
		| "rows"
		| "setEscalationAgent"
		| "task"
		| "withdraw"
	>;
	readonly cards: TaskCards;
	readonly leaderTurns: LeaderTurns;
	readonly reviews: PlanReview;
	readonly ledger: Ledger;
	readonly memberWords: MemberWords;
	readonly lines: Pick<LeaderLines, "tellLeader">;
}

/** Every act on an escalation but its answer, with the rules each is refused by. */
export class Escalations {
	constructor(private readonly ports: EscalationsPorts) {}

	/**
	 * An agent's raise (`escalation new`, `task done`; docs/orchestrator.md,
	 * "Raising one: a draft"). Never refused for another draft.
	 */
	raise(request: EscalationAsked): Escalation {
		const { visual, ...given } = request;
		const { raisedBy } = given;
		const taskId = given.taskId;
		// Said together (`problemsText`).
		const problems: string[] = [];
		if (lacksVisual(visual, given.markdown))
			problems.push(
				noVisualRefusal(
					given.kind === "done"
						? `task done ${String(this.ports.store.requireTask(taskId).number)}`
						: ("escalation new" satisfies SpelledVerb),
				),
			);
		const step = (() => {
			if (given.step === undefined) return undefined;
			try {
				return this.#approvalStep(taskId, given.step);
			} catch (failure: unknown) {
				if (!(failure instanceof EscalationError)) throw failure;
				problems.push(failure.message);
				return undefined;
			}
		})();
		const { step: _given, ...rest } = given;
		void _given;
		const kind = given.kind;
		if (kind === "approval" && given.step === undefined)
			problems.push(STEP_NEEDED);
		const buttons = optionsProblem(kind, given.options);
		if (buttons !== undefined) problems.push(buttons);
		// None of the task's agents asked it, so none is required as its contact.
		const contact = this.#contactProblem(
			taskId,
			given.agentId,
			raisedBy !== undefined,
		);
		if (contact !== undefined) problems.push(contact);
		if (problems.length > 0) throw new EscalationError(problemsText(problems));
		const suppressed =
			given.suppress === undefined
				? undefined
				: this.#suppressSubject(taskId, given.kind, given.suppress);
		const checks = [...(given.checks ?? []), ...(suppressed?.checks ?? [])];
		const asked: NewEscalation = {
			...rest,
			kind,
			...this.#onItsWay(kind, step, raisedBy),
			...(suppressed?.notStanding === true ? { notStanding: true } : {}),
			...(checks.length === 0 ? {} : { checks }),
			...(visual === "not-appropriate"
				? { noVisualAppropriate: true as const }
				: {}),
		};
		const raised = this.ports.store.raise(asked, this.ports.now());
		this.ports.host.log(
			`[escalation] ${escalationRef(raised.number)} (${this.ports.store.taskMark(taskId)}, ${raised.kind}) raised as a draft${raisedBy === undefined ? "" : ` by ${shortId(raisedBy)}`}: shown once its raiser stops`,
		);
		this.ports.publish();
		return raised;
	}

	/** What an escalation goes up with, raised first or again. */
	#onItsWay(
		kind: EscalationKind,
		step: string | undefined,
		raisedBy: AgentId | undefined,
	) {
		return {
			...(screenedKind(kind) ? { screening: {} } : {}),
			...(step === undefined ? {} : { step }),
			...optionalCause(this.ports.leaderTurns.causeOf(raisedBy)),
		};
	}

	/**
	 * How it is written is refused (`checkSuppression`); what the task's state
	 * says of it — a pull request not the task's, an event not standing now, one
	 * muted already — is said (`checks`) and asked all the same: the screener and
	 * the master decide.
	 */
	#suppressSubject(
		taskId: TaskId,
		kind: EscalationKind,
		given: Suppressing,
	): Pick<NewEscalation, "notStanding"> & { readonly checks: string[] } {
		const checked = checkSuppression(kind, given).suppress;
		if (checked === undefined) return { checks: [] };
		const checks: string[] = [];
		const task = this.ports.store.task(taskId);
		const { cardId } = checked;
		if (
			task !== undefined &&
			cardId !== undefined &&
			!pullKeysOf(task).includes(cardId)
		)
			checks.push(
				`${given.pull!.trim()} は ${this.ports.store.taskMark(taskId)} の PR ではありません${task.pulls.length === 0 ? " (PR がありません)" : ` (${task.pulls.map(gitHubItemUrl).join(", ")})`}。止めたい通知はこのタスクのものですか？`,
			);
		const what = muteWords(checked);
		const notStanding =
			task !== undefined &&
			!rowsOf(this.ports.store.rows(), task.id).some((row) =>
				mutes(checked, row),
			);
		if (notStanding)
			checks.push(
				`${what} はいま ${this.ports.store.taskMark(taskId)} で知らせていません。止める通知が合っているか確かめてください。`,
			);
		const muted = task?.suppressed?.find((one) => sameMute(one, checked));
		if (muted !== undefined)
			checks.push(
				`${what} はすでに止めてあります (${this.ports.store.raisedMark(muted.by)})。`,
			);
		return {
			checks,
			...(notStanding ? { notStanding: true as const } : {}),
		};
	}

	/**
	 * The contact is changed while it is pending or a draft; the words, only a
	 * draft's and only by its raiser `by`.
	 */
	editEscalation(
		id: EscalationId,
		change: Omit<WordsChanges, "noVisualAppropriate"> &
			Pick<EscalationAsked, "agentId" | "visual"> & {
				/**
				 * A new body's pictures taken in (the caller's: `--attach` and
				 * the local images it names), once the draft is known to be
				 * `by`'s to amend — so a refused edit writes nothing.
				 */
				readonly place?: (markdown: string) => string;
			},
		by?: AgentId,
	): Escalation {
		const one = this.ports.store.requireEscalation(id);
		let edited = one;
		const { agentId: _agentId, visual, place, ...given } = change;
		void _agentId;
		if (given.markdown !== undefined)
			this.ports.store.requireEditableDraft(id, by);
		const words =
			given.markdown === undefined || place === undefined
				? given
				: { ...given, markdown: place(given.markdown) };
		if (words.markdown !== undefined && lacksVisual(visual, words.markdown))
			throw new EscalationError(
				noVisualRefusal(`escalation edit ${String(one.number)} --body`),
			);
		if (Object.keys(words).length > 0)
			edited = this.ports.store.editDraft(id, by, {
				...words,
				...(words.markdown !== undefined && visual === "not-appropriate"
					? { noVisualAppropriate: true }
					: {}),
			});
		if (change.agentId !== undefined) {
			if (!isUnsettled(one))
				throw new EscalationError(
					`${this.ports.store.escalationMark(id)} は閉じています。連絡先のエージェントを変えられるのは開いている問いだけです。`,
				);
			this.#checkContact(one.taskId, change.agentId);
			edited = this.ports.store.setEscalationAgent(id, change.agentId);
		}
		this.ports.publish();
		return edited;
	}

	#checkContact(
		taskId: TaskId,
		agentId: AgentId | undefined,
		required = true,
	): void {
		const problem = this.#contactProblem(taskId, agentId, required);
		if (problem !== undefined) throw new Refusal(problem);
	}

	/** `CONTACT_RULE`: what is wrong, or undefined. */
	#contactProblem(
		taskId: TaskId,
		agentId: AgentId | undefined,
		required: boolean,
	): string | undefined {
		const agents = this.ports.store.task(taskId)?.agents ?? [];
		if (agents.length === 0)
			return agentId === undefined
				? undefined
				: `${this.ports.store.taskMark(taskId)} にはエージェントがいません。--agent はタスクのエージェントを指すので、先に付けるか始めるか、--agent を外してください。`;
		if (agentId === undefined && !required) return undefined;
		const names = agents.map(idAndName).join(", ");
		if (agentId === undefined) {
			const member = this.ports.store.pickAgent(taskId)?.agent;
			return `--agent を付けてください: この問いを出し、答えを受けるエージェントで、${this.ports.store.taskMark(taskId)} の次のどれかです: ${names}。${
				member === undefined
					? "タスクに担当はいません。"
					: `${TASK_MEMBER}: ${member.agentId}。`
			}${CONTACT_RULE}。`;
		}
		if (!agents.some((one) => one.agentId === agentId))
			return `${agentId} は ${this.ports.store.taskMark(taskId)} のエージェントではありません。--agent には ${names} のどれかを渡してください。`;
		return undefined;
	}

	/**
	 * The words of an answer the person is writing are theirs to send: no command
	 * answers, withdraws or sends back that question meanwhile.
	 */
	checkNotTyping(id: EscalationId): void {
		if (this.ports.host.answering().has(id))
			throw new EscalationError(
				`${this.ports.store.escalationMark(id)} はいまマスターが答えているところです (送っていない下書き)。触らないでください。送るか消すまで開いたままです。`,
			);
	}

	/** By whoever may (`withdrawRefusal`). */
	withdraw(
		id: EscalationId,
		note: string | undefined,
		by: Withdrawer,
	): Escalation {
		const asked = this.ports.store.escalation(id);
		const refused =
			asked === undefined ? undefined : withdrawRefusal(asked, by);
		if (refused !== undefined) throw new EscalationError(refused);
		this.checkNotTyping(id);
		return this.ports.store.withdraw(id, note, this.ports.now()).escalation;
	}

	/**
	 * The leader proxy turn's release (`escalation screen N release`). Its
	 * `answer` is `answerFor`'s; sending back is the screener's alone.
	 */
	screen(
		id: EscalationId,
		{ agentId, reason }: { readonly agentId: AgentId; readonly reason: string },
	): Escalation {
		this.checkNotTyping(id);
		const store = this.ports.store;
		const asked = store.requireEscalation(id);
		// The person's re-check withdrew it: say so, and what comes of it,
		// not only its state.
		if (asked.withdrawn?.note === RECHECK_NOTE)
			throw new EscalationError(
				`${this.ports.store.escalationMark(id)} はマスターの再確認 (${RECHECK_NOTE}) で取り下げ、DevHub は上げた ${asked.origin} に見直すよう伝えました。代理判断するものはありません。まだ成り立つなら上げ直され (escalation reraise ${String(asked.number)})、そのとき改めて回ってきます。`,
			);
		if (!isScreened(asked))
			throw new EscalationError(
				`${this.ports.store.escalationMark(id)} は ${escalationState(asked)} で、${NOT_IN_SCREENING}。${BOARD_IS_THE_MASTERS}`,
			);
		const own = ownScreeningRefusal(asked);
		if (own !== undefined) throw new EscalationError(own);
		const why = reason.trim();
		// The pre-checks were the turn's to weigh (its message said them):
		// never a refusal.
		const done = store.release(id, actorOf(agentId), why, this.ports.now());
		this.ports.host.log(
			`[screen] ${this.ports.store.escalationMark(id)} (${this.ports.store.taskMark(asked.taskId)}): release by ${shortId(agentId)}: ${why}`,
		);
		this.ports.observe();
		return done;
	}

	/** The step it names, one of its task's workflow. */
	#approvalStep(taskId: TaskId, step: string): string {
		const task = this.ports.store.task(taskId);
		if (task === undefined) return step;
		const name = this.ports.store.taskMark(taskId);
		const workflow = this.ports.cards.taskWorkflow(task);
		if (workflow === undefined && this.ports.cards.issueUnread(task))
			throw new EscalationError(
				`${name} の Issue をまだ読めていないので、--step ${step} がそのワークフローの工程かが分かりません (DevHub がいま読んでいます)。少ししてからやり直してください。`,
			);
		const steps = workflowSteps(workflow?.states ?? []);
		if (steps.includes(step)) return step;
		throw new EscalationError(
			steps.length === 0
				? `${stepless(name)}なので、--step ${step} は付けられません。${AS_A_QUESTION}`
				: `--step ${step} は ${name} のワークフローの工程 (${steps.join(", ")}) ではありません。そのどれかを --step に付けるか、工程の承認でなければ ${AS_A_QUESTION}`,
		);
	}

	returnsAnswered(
		id: EscalationId,
		reply: string,
		taskId: TaskId,
	): readonly ScreenerReturn[] {
		return this.ports.store.returnsAnswered(id, reply, taskId);
	}

	/**
	 * `escalation reraise N` (docs/orchestrator.md, "Raising one: a draft"): what
	 * `task done` checks is checked again for a `done`.
	 */
	reraiseEscalation(
		id: EscalationId,
		raisedBy?: AgentId,
		reply?: string,
	): Escalation {
		const store = this.ports.store;
		const old = store.requireEscalation(id);
		const taskId = old.taskId;
		const kind = old.kind;
		store.requireTask(taskId);
		// Whatever its workflow's state is now: a done in a state without done is the
		// master's to weigh, as it was the first time.
		const step = (() => {
			if (old.step === undefined) return undefined;
			try {
				return this.#approvalStep(taskId, old.step);
			} catch (failure: unknown) {
				if (!(failure instanceof EscalationError)) throw failure;
				throw new EscalationError(
					`${this.ports.store.escalationMark(id)} は工程 ${old.step} の承認なので上げ直せません: ${failure.message} (reraise は工程を変えられません。escalation new --task ${String(store.requireTask(taskId).number)} … で上げてください)`,
				);
			}
		})();
		const raised = store.reraise(
			id,
			this.ports.now(),
			{
				...(raisedBy === undefined ? {} : { raisedBy }),
				...this.#onItsWay(kind, step, raisedBy),
			},
			reply,
		);
		this.ports.host.log(
			`[escalation] ${this.ports.store.escalationMark(id)} raised again as draft ${escalationRef(raised.number)} (${raised.kind})`,
		);
		this.ports.observe();
		return raised;
	}

	/** Escalation `id`, open: the store keeps no other. */
	byId(id: EscalationId): Escalation | undefined {
		return this.ports.store.escalation(id);
	}

	all(): readonly Escalation[] {
		return this.ports.store.escalations();
	}

	/** Its pictures' folder is named for it. */
	nextNumber(): EscalationNumber {
		return this.ports.store.nextNumbers.escalation as EscalationNumber;
	}

	/** 「一括再確認」 (docs/orchestrator.md, "Re-checking at once"). */
	recheck(): {
		readonly withdrawn: readonly EscalationId[];
		readonly reviewed: boolean;
	} {
		const now = this.ports.now();
		const store = this.ports.store;
		const withdrawn: EscalationId[] = [];
		const answering = this.ports.host.answering();
		for (const one of store.escalations()) {
			if (!isPending(one) || isDraft(one)) continue;
			if (standsForCondition(one) || answering.has(one.id)) continue;
			this.withdrawToRaiser(
				store.requireTask(one.taskId),
				one,
				{ kind: "recheck" },
				now,
			);
			withdrawn.push(one.id);
		}
		const reviewed = this.ports.reviews.announceReview(now, true);
		this.ports.observe();
		return { withdrawn, reviewed };
	}

	/**
	 * Whoever merged it. Of what an agent asks in its own words this is the one
	 * kind whose subject DevHub can read; what any other is about only its raiser
	 * knows.
	 */
	withdrawSettled(now: number): void {
		const store = this.ports.store;
		for (const one of store.escalations()) {
			if (one.shownHeads === undefined || !isAsked(one)) continue;
			const { pull } = one.shownHeads;
			const state = this.ports.cards.cardState(pull);
			if (state === undefined || isItemOpen(state)) continue;
			const fact = `PR ${linkName(pull)} は${ITEM_STATE_WORDS[state]}`;
			this.withdrawToRaiser(
				store.requireTask(one.taskId),
				one,
				{ kind: "settled", fact },
				now,
			);
		}
	}

	withdrawToRaiser(
		task: Task,
		one: Escalation,
		why: WithdrawnWhy,
		now: number,
	): void {
		this.ports.store.withdraw(
			one.id,
			why.kind === "running"
				? RUNNING_NOTE
				: why.kind === "recheck"
					? RECHECK_NOTE
					: `${why.fact}なので取り下げ`,
			now,
		);
		this.ports.host.log(
			`[escalation] ${escalationRef(one.number)} (${taskMark(task.number)}) withdrawn${isHeld(one) ? " (held)" : ""}: ${why.kind === "running" ? "its member runs" : why.kind === "recheck" ? "the person re-checks" : why.fact}`,
		);
		this.tellRaiser(
			one,
			why.kind === "settled"
				? injected("withdrawn_settled", {
						ID: String(one.number),
						TITLE: one.title,
						FACT: why.fact,
					})
				: injected(
						why.kind === "running" ? "withdrawn_moved" : "withdrawn_recheck",
						{ ID: String(one.number), TITLE: one.title },
					),
		);
	}

	/**
	 * Durably: a member by its task's `instruction`, the leader — an outside
	 * caller's is the leader's too — by a one-off (`report_withdrawn`). DevHub's
	 * own is told to nobody: its rule raises it again while its condition holds.
	 */
	tellRaiser(one: Escalation, words: string): void {
		if (one.origin === "devhub") return;
		// Appended in code, so an override of the notice's text never drops it.
		const reattach = reattachWords(
			one,
			this.ports.store.task(one.taskId)?.agents ?? [],
		);
		const told = reattach === "" ? words : `${words}\n${reattach}`;
		if (one.origin === "leader")
			this.ports.ledger.recordOnce(one.taskId, "report_withdrawn", told);
		else this.ports.memberWords.words(one.taskId, "devhub", told);
	}
}

function optionalCause(cause: EscalationCause | undefined): {
	readonly cause?: EscalationCause;
} {
	return cause === undefined ? {} : { cause };
}
