/**
 * What is done to an escalation until it is answered (`docs/orchestrator.md`,
 * "Escalations"): raised, amended, released by the leader's screening,
 * withdrawn, raised again. Which one stands before the person now is
 * `shownEscalations.ts`'s.
 */

import { shortId } from "../../model/idNames.js";
import { pullKeysOf } from "../../model/cardTree.js";
import { type AgentId } from "../../model/ids.js";
import { raisedRef, escalationRef } from "../../model/raised.js";
import {
	taskMark,
	type TaskId,
	type EscalationId,
} from "../../model/orchestrationIds.js";
import {
	gitHubUrlKey,
	linkName,
	isPullKey,
	isItemOpen,
	ITEM_STATE_WORDS,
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
	type Escalation,
	type EscalationCause,
	type NewEscalation,
	type ScreenerReturn,
} from "../../model/escalations.js";
import {
	optionsProblem,
	problemsText,
	screenedKind,
	mutes,
	type EventSuppression,
	type EscalationKind,
} from "../../model/escalationKinds.js";
import type { Task } from "../../model/tasks.js";
import { rowsOf } from "../../model/row.js";
import { RUNNING_NOTE } from "../../model/forMaster.js";
import { CONTACT_RULE } from "../../model/ruleCards.js";
import {
	type WordsChanges,
	reattachWords,
	type Withdrawer,
	withdrawRefusal,
} from "../../model/escalationRules.js";
import type { TaskStore } from "./taskStore.js";
import { injected } from "../../model/injectedTexts.js";
import { Refusal } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";
import type { Ledger } from "./ledger.js";
import type { LeaderLines } from "./leaderLines.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { MemberWords } from "./memberWords.js";

/** The note on an escalation the person's 「一括再確認」 withdrew ("Re-checking at once"). */
export const RECHECK_NOTE = "一括再確認: 状況を確かめ直す";

/** Why an agent's escalation is withdrawn and its raiser told to look again. */
type WithdrawnWhy =
	| { readonly kind: "running" }
	| { readonly kind: "recheck" }
	/** What it asked about is over: `fact` says what DevHub read. */
	| { readonly kind: "settled"; readonly fact: string };

export interface EscalationsPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log" | "answering">;
	readonly store: Pick<
		TaskStore,
		| "editDraft"
		| "escalation"
		| "escalations"
		| "nextEscalationId"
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
	readonly now: () => number;
	readonly cards: TaskCards;
	readonly leaderTurns: LeaderTurns;
	readonly reviews: PlanReview;
	readonly ledger: Ledger;
	readonly memberWords: MemberWords;
	readonly lines: Pick<LeaderLines, "tellLeader">;
	readonly publish: () => void;
	readonly observe: () => void;
}

/**
 * Every act on an escalation but its answer, with the rules each is refused
 * by; and which ones the person is typing an answer to, which no command
 * touches.
 */
export class Escalations {
	constructor(private readonly ports: EscalationsPorts) {}

	/**
	 * A question asked of the person about task `id`, already done, which has
	 * no board to show it on: never refused, its leader is given it, to decide
	 * what comes of it. `by`: who asks, in words. False: the task is open, and
	 * the question is raised on it (`raise`).
	 */
	askedOfDone(
		id: TaskId,
		asked: Pick<
			NewEscalation,
			"title" | "markdown" | "step" | "options" | "links"
		> & {
			readonly by: string;
			readonly suppress?:
				| { readonly event: string; readonly pr?: string }
				| undefined;
		},
	): boolean {
		if (this.ports.store.requireTask(id).done === undefined) return false;
		const { step, suppress, options, links = [] } = asked;
		this.ports.lines.tellLeader(
			id,
			[
				`${asked.by} が、完了した ${taskMark(id)} についてマスターへの問いを上げようとしました。続きの作業ならタスクを作り (task new)、マスターに聞くことならそのタスクで上げてください。`,
				`題: ${asked.title}`,
				...(step === undefined ? [] : [`工程: ${step}`]),
				...(suppress === undefined
					? []
					: [`止める通知: ${suppress.event} ${suppress.pr ?? ""}`.trim()]),
				...(options === undefined ? [] : [`ボタン: ${options.join("、")}`]),
				...(links.length === 0 ? [] : [`リンク: ${links.join(" ")}`]),
				"本文:",
				asked.markdown,
			].join("\n"),
		);
		return true;
	}

	/**
	 * An agent's raise (`escalation new`, `task done`): the task's draft,
	 * shown once its raiser stops, the task's member is not running and the
	 * task shows no other (`ShownEscalations.promoteDrafts`) — then held for screening on
	 * its way up one level, whoever raised it, unless its kind goes straight
	 * to the board (`screenedKind`);
	 * never refused for another draft. An `approval`
	 * names a step of the task's workflow (`#approvalStep`). On a task with
	 * agents it names its contact agent, one of them: the agent it is from,
	 * whose pill it shows, and whom the answer is for.
	 */
	raise(
		request: Omit<NewEscalation, "screening" | "noVisualAppropriate"> & {
			/**
			 * An Agent's body, held to the rule that it shows
			 * (`model/escalationVisuals.ts`): `required`, refused with no
			 * visual; `not-appropriate`, its raiser's opt-out, recorded.
			 * Absent: not held to it (what a caller writes for itself).
			 */
			readonly visual?: VisualRule;
		},
	): Escalation {
		const { visual, ...given } = request;
		const { raisedBy } = given;
		const taskId = given.taskId;
		// Every rule it breaks, said at once, so one retry is enough:
		// the visual, the step, the
		// buttons, the contact.
		const problems: string[] = [];
		if (visual === "required" && !hasVisual(given.markdown))
			problems.push(
				noVisualRefusal(
					given.kind === "done"
						? `task done ${String(taskId)}`
						: "escalation new",
				),
			);
		// A step asked about names a step of its task's workflow; one that
		// does not is refused (`#approvalStep`).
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
		const { step: _given, suppress: _suppress, ...rest } = given;
		void _given;
		void _suppress;
		const kind = given.kind;
		if (kind === "approval" && given.step === undefined)
			problems.push(
				"工程の承認には --step <工程> が要ります。工程の承認でなければ、ふつうの問いとして上げてください。",
			);
		// A kind with buttons of its own takes no others (`optionsProblem`).
		const buttons = optionsProblem(kind, given.options);
		if (buttons !== undefined) problems.push(buttons);
		// Raised by no agent (the person's terminal, an outside program):
		// none of the task's agents asked it, so none is required as its
		// contact — it is the leader's, as every answer is.
		const contact = this.#contactProblem(
			taskId,
			given.agentId,
			raisedBy !== undefined,
		);
		if (contact !== undefined) problems.push(contact);
		if (problems.length > 0) throw new EscalationError(problemsText(problems));
		// A suppress_event names one of its task's pull requests, by its key.
		const suppressed =
			given.suppress === undefined
				? undefined
				: this.#suppressSubject(taskId, given.kind, given.suppress);
		const checks = [...(given.checks ?? []), ...(suppressed?.checks ?? [])];
		const asked: NewEscalation = {
			...rest,
			kind,
			// Screened on its way up, whoever raised it (a member, the leader,
			// an outside caller), unless its kind goes straight to the board
			// (`screenedKind`): a step's approval, the step checked.
			...(screenedKind(kind) ? { screening: {} } : {}),
			...(step === undefined ? {} : { step }),
			...(suppressed === undefined ? {} : { suppress: suppressed.suppress }),
			...(suppressed?.notStanding === true ? { notStanding: true } : {}),
			...optionalCause(this.ports.leaderTurns.causeOf(raisedBy)),
			...(checks.length === 0 ? {} : { checks }),
			...(visual === "not-appropriate"
				? { noVisualAppropriate: true as const }
				: {}),
		};
		const raised = this.ports.store.raise(asked, this.ports.now());
		this.ports.host.log(
			`[escalation] ${escalationRef(raised.id)} (${taskMark(taskId)}, ${raised.kind}) raised as a draft${raisedBy === undefined ? "" : ` by ${shortId(raisedBy)}`}: shown once its raiser stops`,
		);
		this.ports.publish();
		return raised;
	}

	/**
	 * A `suppress_event`'s event and subject, checked against task
	 * `taskId`: the event a kind of the ledger (`checkSuppression`), the
	 * subject, when given, a pull request's URL as its card key (none: the
	 * kind about anything of the task). How it is written is refused; what
	 * the task's state says of it — a pull request not the task's, an event
	 * not standing now, one muted already — is said (`checks`) and asked
	 * all the same: the screener and the master decide.
	 */
	#suppressSubject(
		taskId: TaskId,
		kind: EscalationKind,
		given: EventSuppression,
	): {
		readonly suppress: EventSuppression;
		readonly checks: string[];
		readonly notStanding?: true;
	} {
		const checked = checkSuppression(kind, given).suppress;
		if (checked === undefined) return { suppress: given, checks: [] };
		const checks: string[] = [];
		const task = this.ports.store.task(taskId);
		let subject = "";
		if (checked.subject !== "") {
			const key = gitHubUrlKey(checked.subject);
			if (key === undefined || !isPullKey(key))
				throw new EscalationError(
					`--pr ${JSON.stringify(checked.subject)} は pull request の URL ではありません (https://github.com/OWNER/REPO/pull/N)。`,
				);
			subject = key;
			if (task !== undefined) {
				const pulls = pullKeysOf(task);
				if (!pulls.includes(key))
					checks.push(
						`${key} は ${taskMark(taskId)} の PR ではありません${pulls.length === 0 ? " (PR がありません)" : ` (${pulls.join(", ")})`}。止めたい通知はこのタスクのものですか？`,
					);
			}
		}
		const what = `${checked.event}${subject === "" ? "" : ` (${subject})`}`;
		const notStanding =
			task !== undefined &&
			!rowsOf(this.ports.store.rows(), task.id).some((row) =>
				mutes({ event: checked.event, subject }, row),
			);
		if (notStanding)
			checks.push(
				`${what} はいま ${taskMark(taskId)} で知らせていません。止める通知が合っているか確かめてください。`,
			);
		const muted = task?.suppressed?.find(
			(one) => one.event === checked.event && one.subject === subject,
		);
		if (muted !== undefined)
			checks.push(`${what} はすでに止めてあります (${raisedRef(muted.by)})。`);
		return {
			suppress: { ...checked, subject },
			checks,
			...(notStanding ? { notStanding: true as const } : {}),
		};
	}

	/**
	 * `escalation edit ID`: `--agent A`, another of the task's agents to
	 * contact, while it is pending or a draft; `--title` / `--body`, a
	 * draft amended by its raiser `by` (the only one that may).
	 */
	editEscalation(
		id: EscalationId,
		change: Omit<WordsChanges, "noVisualAppropriate"> & {
			readonly agentId?: AgentId;
			/** A new body's rule on a visual (`raise`); absent, not held to it. */
			readonly visual?: VisualRule;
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
		if (
			words.markdown !== undefined &&
			visual === "required" &&
			!hasVisual(words.markdown)
		)
			throw new EscalationError(
				noVisualRefusal(`escalation edit ${String(id)} --body`),
			);
		if (Object.keys(words).length > 0)
			edited = this.ports.store.editDraft(id, by, {
				...words,
				...(words.markdown !== undefined && visual === "not-appropriate"
					? { noVisualAppropriate: true }
					: {}),
			});
		if (change.agentId !== undefined) {
			if (!isPending(one) && !isDraft(one))
				throw new EscalationError(
					`${escalationRef(id)} は閉じています。連絡先のエージェントを変えられるのは開いている問いだけです。`,
				);
			this.#checkContact(one.taskId, change.agentId);
			edited = this.ports.store.setEscalationAgent(id, change.agentId);
		}
		this.ports.publish();
		return edited;
	}

	/**
	 * Contact `agentId` checked against task `taskId`'s agents: one of them,
	 * none on a task with none. `required`: an agent raised it, so on a task
	 * with agents it names the one the question is from (one raised by no
	 * agent may name none: its answer goes to the leader, as every answer).
	 */
	#checkContact(
		taskId: TaskId,
		agentId: AgentId | undefined,
		required = true,
	): void {
		const problem = this.#contactProblem(taskId, agentId, required);
		if (problem !== undefined) throw new Refusal(problem);
	}

	/** `#checkContact`'s rule (`CONTACT_RULE`): what is wrong, or undefined. */
	#contactProblem(
		taskId: TaskId,
		agentId: AgentId | undefined,
		required: boolean,
	): string | undefined {
		const agents = this.ports.store.task(taskId)?.agents ?? [];
		if (agents.length === 0)
			return agentId === undefined
				? undefined
				: `${taskMark(taskId)} にはエージェントがいません。--agent はタスクのエージェントを指すので、先に付けるか始めるか、--agent を外してください。`;
		if (agentId === undefined && !required) return undefined;
		const names = agents
			.map((one) => `${one.agentId} (${one.name})`)
			.join(", ");
		if (agentId === undefined) {
			const primary = this.ports.store.pickAgent(taskId)?.agent;
			return `--agent を付けてください: この問いを出し、答えを受けるエージェントで、${taskMark(taskId)} の次のどれかです: ${names}。${
				primary === undefined
					? "タスクに担当はいません。"
					: `${TASK_MEMBER}: ${primary.agentId}。`
			}${CONTACT_RULE}。`;
		}
		if (!agents.some((one) => one.agentId === agentId))
			return `${agentId} は ${taskMark(taskId)} のエージェントではありません。--agent には ${names} のどれかを渡してください。`;
		return undefined;
	}

	/**
	 * The words of an answer the person is writing are theirs to send: until the
	 * draft is sent or cleared, no command answers, withdraws or sends back
	 * that question.
	 */
	checkNotTyping(id: EscalationId): void {
		if (this.ports.host.answering().has(id))
			throw new EscalationError(
				`${escalationRef(id)} はいまマスターが答えているところです (送っていない下書き)。触らないでください。送るか消すまで開いたままです。`,
			);
	}

	/** `escalation withdraw`: an Agent's question ended with no answer, by whoever may (`withdrawRefusal`). */
	withdraw(
		id: EscalationId,
		note: string | undefined,
		by: Withdrawer,
	): Escalation {
		const asked = this.ports.store.escalation(id);
		const refused =
			asked === undefined
				? undefined
				: withdrawRefusal(
						asked,
						by,
						this.ports.store.task(asked.taskId)?.agents ?? [],
					);
		if (refused !== undefined) throw new EscalationError(refused);
		this.checkNotTyping(id);
		return this.ports.store.withdraw(id, note, this.ports.now()).escalation;
	}

	/**
	 * The leader proxy turn's release of a member's escalation (`escalation
	 * screen N release`, `docs/orchestrator.md`, "Screening: the screener,
	 * then the leader"): to the board as written — the pre-checks
	 * (`Screening.#concerns`, said in its message) weighed by the turn. Its `answer` is `answerFor`'s; sending back is the
	 * screener's alone (`Screening.#screened`). Logged.
	 */
	screen(
		id: EscalationId,
		given: { readonly by: string; readonly reason: string },
	): Escalation {
		this.checkNotTyping(id);
		const store = this.ports.store;
		const asked = store.requireEscalation(id);
		// The person's re-check withdrew it: say so, and what comes of it,
		// not only its state.
		if (asked.withdrawn?.note === RECHECK_NOTE)
			throw new EscalationError(
				`${escalationRef(id)} はマスターの再確認 (${RECHECK_NOTE}) で取り下げ、DevHub は上げた ${asked.origin} に見直すよう伝えました。代理判断するものはありません。まだ成り立つなら上げ直され (escalation reraise ${String(id)})、そのとき改めて回ってきます。`,
			);
		if (escalationState(asked) !== "screening")
			throw new EscalationError(
				`${escalationRef(id)} は ${escalationState(asked)} で、代理判断待ちではありません。ボードにあるものに答えるのはマスターだけです。`,
			);
		const own = ownScreeningRefusal(asked);
		if (own !== undefined) throw new EscalationError(own);
		const why = given.reason.trim();
		if (why === "")
			throw new EscalationError(
				"--reason を付けてください: なぜこの判定かです。",
			);
		// The pre-checks were the turn's to weigh (its message said them):
		// never a refusal.
		const done = store.release(id, given.by, why, this.ports.now());
		this.ports.host.log(
			`[screen] ${escalationRef(id)} (${taskMark(asked.taskId)}): release by ${shortId(given.by)}: ${why}`,
		);
		this.ports.observe();
		return done;
	}

	/**
	 * An `approval`'s step, checked against the task's workflow when it is
	 * raised: the `approval` or `exit_approval` of one of its states, only
	 * when the escalation names it (`--step`). Never implied: an escalation
	 * with no step is a plain `question`, whatever the workflow
	 * — the person's answer to it records
	 * nothing. One that is not its workflow's is refused, saying the steps
	 * it has or that it has none (asked as a
	 * plain question instead, it went through the screener as one, which
	 * sent it back for `--step` again, round in a circle). The same facts
	 * are said to whoever screens its escalations (`Screening.#stepFacts`).
	 */
	#approvalStep(taskId: TaskId, step: string): string {
		const task = this.ports.store.task(taskId);
		if (task === undefined) return step;
		const name = taskMark(taskId);
		const workflow = this.ports.cards.taskWorkflow(task);
		if (workflow === undefined && this.ports.cards.issueUnread(task))
			throw new EscalationError(
				`${name} の Issue をまだ読めていないので、--step ${step} がそのワークフローの工程かが分かりません (DevHub がいま読んでいます)。少ししてからやり直してください。`,
			);
		const steps = workflowSteps(workflow?.states ?? []);
		if (steps.includes(step)) return step;
		throw new EscalationError(
			steps.length === 0
				? `${name} は工程 (承認の段) のないタスクなので、--step ${step} は付けられません。--step を外して、ふつうの問いとして上げてください。`
				: `--step ${step} は ${name} のワークフローの工程 (${steps.join(", ")}) ではありません。そのどれかを --step に付けるか、工程の承認でなければ --step を外してふつうの問いとして上げてください。`,
		);
	}

	/** What a new escalation on `taskId` carries of the screener's returns, its raiser answering that of `id` (`--returned`, `--reply`). */
	returnsAnswered(
		id: EscalationId,
		reply: string,
		taskId: TaskId,
	): readonly ScreenerReturn[] {
		return this.ports.store.returnsAnswered(id, reply, taskId);
	}

	/**
	 * `escalation reraise N` (docs/orchestrator.md, "Raising one: a draft"):
	 * withdrawn escalation `id` raised again as it was — its title, body,
	 * kind, step, links and contact (never reworded: changed words are a new
	 * escalation, `RAISE_NEW`) — as the task's draft, like any agent's raise (never refused for another):
	 * held for screening once shown (`screenedKind`), `done` re-checked as
	 * `task done` is. One the screener sent back takes its raiser's `reply`
	 * to that (`returnsAnswered`).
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
		// Raised again as it was: its step, its workflow state whatever it
		// is now (a done in a state without done is the master's to weigh,
		// as it was the first time) — a step its workflow no longer has
		// refused, as `escalation new` refuses it (`#approvalStep`).
		const step = (() => {
			if (old.step === undefined) return undefined;
			try {
				return this.#approvalStep(taskId, old.step);
			} catch (failure: unknown) {
				if (!(failure instanceof EscalationError)) throw failure;
				throw new EscalationError(
					`${escalationRef(id)} は工程 ${old.step} の承認なので上げ直せません: ${failure.message} (reraise は工程を変えられません。escalation new --task ${String(taskId)} … で上げてください)`,
				);
			}
		})();
		const raised = store.reraise(
			id,
			this.ports.now(),
			{
				...(raisedBy === undefined ? {} : { raisedBy }),
				...optionalCause(this.ports.leaderTurns.causeOf(raisedBy)),
				...(screenedKind(kind) ? { screening: {} } : {}),
				...(step === undefined ? {} : { step }),
			},
			reply,
		);
		this.ports.host.log(
			`[escalation] ${escalationRef(id)} raised again as draft ${escalationRef(raised.id)} (${raised.kind})`,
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

	/** The id `raise` will give the next one: its pictures' folder is named for it. */
	nextEscalationId(): EscalationId {
		return this.ports.store.nextEscalationId;
	}

	/**
	 * 「一括再確認」 (docs/orchestrator.md, "Re-checking at once"): the
	 * person is back to work. Every escalation shown that an agent raised in
	 * its own words (`standsForCondition` false: what nothing can read
	 * again, and whose premise is most often settled outside DevHub while
	 * the person was away) is withdrawn into the past and its raiser told to
	 * look again (`withdrawToRaiser`), and the plan review goes now
	 * (`PlanReview.announceReview`). What stands for a condition is read every pass
	 * already, a draft waits for its raiser, a trouble is no escalation,
	 * and one the person is typing an answer to stays (`answering`). The
	 * board's status bar and `orchestrator recheck` call this; nothing else.
	 */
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
	 * Each approval shown, or held after it was, whose pull request
	 * (`Escalation.shownHeads`: open as it was shown) now reads merged or
	 * closed: there is nothing left to approve, so it is withdrawn, saying
	 * so, whoever merged it. Of what an agent asks in its own words this is
	 * the one kind whose subject DevHub can read; what any other is about
	 * only its raiser knows.
	 */
	withdrawSettled(now: number): void {
		const store = this.ports.store;
		for (const one of store.escalations()) {
			if (one.shownHeads === undefined || !(isPending(one) || isHeld(one)))
				continue;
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

	/**
	 * Escalation `one` on task `task` withdrawn: its member runs
	 * (`ShownEscalations.watchOverridden`), the person re-checks (`recheck`), or
	 * what it asked about is over (`withdrawSettled`). Its raiser
	 * is told, durably, to look again and raise it again if it still needs
	 * the master: a member by its task's `instruction` (`MemberWords.words`, sent by
	 * the loop like any), the leader by a one-off (`report_withdrawn`);
	 * DevHub's own is told to nobody — its rule raises it again while its
	 * condition holds.
	 */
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
			`[escalation] ${escalationRef(one.id)} (${taskMark(task.id)}) withdrawn${isHeld(one) ? " (held)" : ""}: ${why.kind === "running" ? "its member runs" : why.kind === "recheck" ? "the person re-checks" : why.fact}`,
		);
		if (one.origin === "devhub") return;
		this.tellRaiser(
			one,
			why.kind === "settled"
				? injected("withdrawn_settled", {
						ID: String(one.id),
						TITLE: one.title,
						FACT: why.fact,
					})
				: injected(
						why.kind === "running" ? "withdrawn_moved" : "withdrawn_recheck",
						{ ID: String(one.id), TITLE: one.title },
					),
		);
	}

	/**
	 * `words` to whoever raised escalation `one`, durably: a member by its
	 * task's `instruction` (`MemberWords.words`, sent by the loop like any), the leader
	 * — an outside caller's is the leader's too — by a one-off
	 * (`report_withdrawn`). DevHub's own is told to nobody: its rule raises
	 * it again while its condition holds.
	 */
	tellRaiser(one: Escalation, words: string): void {
		if (one.origin === "devhub") return;
		// What raising it anew takes, flags and rules, from the same facts
		// `raise` refuses by (`reattachWords`): appended in code, so an
		// override of the notice's text never drops it.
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

/** `cause`, as an escalation's optional field. */
function optionalCause(cause: EscalationCause | undefined): {
	readonly cause?: EscalationCause;
} {
	return cause === undefined ? {} : { cause };
}
